/**
 * The generation plan: which tables exist, how many rows each has, in what
 * order they are generated, which outcomes pin which columns, and whether the
 * whole thing is arithmetically possible. Building the plan *is* the
 * soundness and feasibility check; the generator refuses to run without one.
 */
import type { ConstructModel, ReferenceModel, StateMachineModel } from '../domain/model.js';
import { DomainIndex, lowerFirst, parseCardinality, NUMERIC_PRIMITIVES, TEMPORAL_PRIMITIVES, type ResolvedPath } from '../domain/index.js';
import { asEquality, parseExpr } from '../domain/expr.js';
import type { CurveOutcome, Given, MixOutcome, Period, RateOutcome, RollupOutcome, Scenario, ShareOutcome, TotalOutcome } from '../scenario/model.js';
import { isPer } from '../scenario/model.js';
import { parseDuration } from '../scenario/load.js';
import { Conflicts } from '../check/conflicts.js';
import { buildMachine, inferClock, reachableStates, type Machine } from './walk.js';
import { largestRemainder, toUnits } from './apportion.js';
import { isPeriodKey, periodRange } from './periods.js';

export interface PerSpec {
    parent: string;
    fkColumn: string;
    /** The child's own single reference back to the parent, when declared. */
    backReference?: ReferenceModel;
    /** The parent's collection reference to the child, when declared. */
    parentReference?: ReferenceModel;
    exactly?: number;
    min: number;
    max: number;
}

export interface PeriodPlan {
    by: string;
    byColumn: string;
    period: Period;
    keys: string[];
    counts: Record<string, number>;
}

export interface RollupPlan {
    parent: string;
    parentPath: string[];
    child: string;
    childPath: string[];
    source: string;
}

export interface RatePlan {
    outcome: RateOutcome;
    column: string;
    path: string[];
    /** The value rows "in" the rate take; the complement takes other members / false. */
    trueValue: string | boolean;
    otherValues: (string | boolean)[];
}

export interface SharePlan {
    outcome: ShareOutcome;
    column: string;
    path: string[];
    isBoolean: boolean;
}

export interface CurvePlan {
    outcome: CurveOutcome;
    column: string;
    path: string[];
    minUnits?: number;
    maxUnits?: number;
    alpha: number;
}

export interface TotalPlan {
    outcome: TotalOutcome;
    column: string;
    path: string[];
    minUnits?: number;
    maxUnits?: number;
    alpha: number;
}

export interface SingleRef {
    reference?: ReferenceModel;
    /** Set when the reference is an entity-typed field rather than a `references` entry. */
    fieldName?: string;
    column: string;
    target: string;
    required: boolean;
    /** Closed a reference cycle: filled once both tables exist (the optional side only). */
    deferred?: boolean;
}

export interface EntityPlan {
    name: string;
    construct: ConstructModel;
    table: string;
    isValueType: boolean;
    mode: 'count' | 'per' | 'given';
    count?: number;
    per?: PerSpec;
    given?: Given;
    identity: { name: string; type: string; synthetic: boolean };
    clock?: string;
    clockSynthetic: boolean;
    clockSource: string;
    machine?: Machine;
    machineModel?: StateMachineModel;
    stateField?: string;
    stateSynthetic: boolean;
    /** What each machine state is stored as, when the state field is an enum whose members differ from the state names (case, `= value`). */
    stateLiteral?: Record<string, string>;
    periods?: PeriodPlan;
    curves: CurvePlan[];
    totals: TotalPlan[];
    shares: SharePlan[];
    mix?: MixOutcome;
    rates: RatePlan[];
    rollupsAsParent: RollupPlan[];
    rollupAsChild?: RollupPlan;
    singleRefs: SingleRef[];
    /** uuid fields named `<Entity>Id` pointing at a planned entity; advisory FK. */
    inferredFks: { column: string; parent: string; deferred?: boolean }[];
    dependsOn: string[];
}

export interface Plan {
    order: EntityPlan[];
    byName: Map<string, EntityPlan>;
    horizon: { from: Date; to: Date };
    asOf: Date;
    decimals: number;
    alpha: number;
    nullRate: number;
    dwellMs: (entity: string, from: string, to: string) => number;
}

const DAY = 86_400_000;

function fkColumnFor(refName: string): string {
    return `${refName}_id`;
}

export function pathColumn(segments: string[]): string {
    return segments.join('_');
}

export function buildPlan(index: DomainIndex, scenario: Scenario, conflicts: Conflicts): Plan | undefined {
    const decimals = scenario.options?.decimals ?? 2;
    const alpha = scenario.options?.alpha ?? 2;
    const nullRate = scenario.options?.nullRate ?? 0.2;

    // --- time frame -----------------------------------------------------------
    let horizon: { from: Date; to: Date };
    if (scenario.horizon) {
        horizon = { from: new Date(scenario.horizon.from), to: new Date(scenario.horizon.to) };
    } else {
        horizon = { from: new Date(Date.UTC(2024, 0, 1)), to: new Date(Date.UTC(2025, 0, 1)) };
        conflicts.warning('SYN-W004', 'No horizon declared; clocks default to the calendar year 2024.', ['scenario.horizon'], {
            remedy: 'Declare horizon: { from, to } so timestamps land where you expect.',
        });
    }
    const asOf = scenario.asOf ? new Date(scenario.asOf) : new Date(horizon.to.getTime());
    if (asOf < horizon.from) {
        conflicts.error('SYN-E010', 'asOf precedes the horizon: no row could exist yet.', [`asOf = ${asOf.toISOString()}`, `horizon.from = ${horizon.from.toISOString()}`]);
    }

    // --- dwell -----------------------------------------------------------------
    const dwellTable: Record<string, number> = {};
    for (const [k, v] of Object.entries(scenario.options?.dwell ?? {})) {
        try {
            dwellTable[k] = parseDuration(v);
        } catch (e) {
            conflicts.error('SYN-E015', `Cannot parse dwell "${v}" for "${k}".`, [`options.dwell["${k}"] = "${v}"`]);
        }
    }
    let defaultDwell = DAY;
    if (scenario.options?.defaultDwell) {
        try {
            defaultDwell = parseDuration(scenario.options.defaultDwell);
        } catch {
            conflicts.error('SYN-E015', `Cannot parse defaultDwell "${scenario.options.defaultDwell}".`, ['options.defaultDwell']);
        }
    }
    const dwellMs = (entity: string, from: string, to: string) => dwellTable[`${entity}.${from}->${to}`] ?? dwellTable[`${from}->${to}`] ?? defaultDwell;

    // --- entities --------------------------------------------------------------
    const byName = new Map<string, EntityPlan>();
    const givensByEntity = new Map<string, Given>();
    for (const g of scenario.givens ?? []) {
        if (givensByEntity.has(g.entity)) conflicts.error('SYN-E014', `Entity "${g.entity}" has two givens.`, [`givens: ${g.entity}`]);
        givensByEntity.set(g.entity, g);
    }

    const makePlan = (name: string): EntityPlan | undefined => {
        const construct = index.rowSource(name);
        if (!construct) {
            conflicts.error('SYN-E001', `"${name}" is not an entity, aggregate or value type of the domain.`, [`entity: ${name}`], {
                remedy: `Known row sources: ${[...index.entities.keys(), ...index.values.keys()].join(', ')}`,
            });
            return undefined;
        }
        const isValueType = construct.kind === 'value';
        const identity = construct.identity
            ? { name: construct.identity.name, type: construct.identity.type, synthetic: false }
            : { name: 'id', type: 'uuid', synthetic: true };
        const machineModel = index.machine(construct);
        const machine = machineModel ? buildMachine(machineModel) : undefined;
        const stateBinding = machineModel ? index.stateBinding(construct, machineModel) : undefined;
        const clock = inferClock(construct, index, machine);
        const singleRefs: SingleRef[] = [];
        for (const r of index.singleReferences(construct)) {
            singleRefs.push({ reference: r, column: fkColumnFor(r.name), target: r.target, required: parseCardinality(r.cardinality).min >= 1 });
        }
        for (const f of construct.fields ?? []) {
            const t = index.typeOf(f.type);
            if (t.kind === 'entity') singleRefs.push({ fieldName: f.name, column: fkColumnFor(f.name), target: t.name, required: !index.constraintsOf(f).optional });
        }
        return {
            name,
            construct,
            table: name,
            isValueType,
            mode: 'count',
            identity,
            clock: clock.field,
            clockSynthetic: false,
            clockSource: clock.from,
            machine,
            machineModel,
            stateField: stateBinding?.field.name,
            stateSynthetic: false,
            stateLiteral: stateBinding?.literalOf,
            curves: [],
            totals: [],
            shares: [],
            rates: [],
            rollupsAsParent: [],
            singleRefs,
            inferredFks: [],
            dependsOn: [],
        };
    };

    for (const p of scenario.populations) {
        if (byName.has(p.entity)) {
            conflicts.error('SYN-E002', `Entity "${p.entity}" has two populations.`, [`populations: ${p.entity}`]);
            continue;
        }
        const ep = makePlan(p.entity);
        if (!ep) continue;
        if (isPer(p)) {
            ep.mode = 'per';
            ep.per = { parent: p.per, fkColumn: '', exactly: p.exactly, min: p.exactly ?? p.min ?? 1, max: p.exactly ?? p.max ?? Math.max(p.min ?? 1, 3) };
        } else {
            ep.mode = 'count';
            ep.count = p.count;
        }
        if (p.clock) {
            const r = index.resolve(p.clock, ep.construct);
            if (!r || r.viaReference || r.leaf.kind !== 'primitive' || !TEMPORAL_PRIMITIVES.has(r.leaf.name)) {
                conflicts.error('SYN-E006', `clock "${p.clock}" of ${p.entity} must be a date/datetime field of the entity.`, [`populations: ${p.entity}.clock = ${p.clock}`]);
            } else {
                ep.clock = p.clock;
                ep.clockSource = 'declared';
            }
        }
        const given = givensByEntity.get(p.entity);
        if (given) {
            ep.mode = 'given';
            ep.given = given;
            const n = given.rows?.length;
            if (n !== undefined && !isPer(p) && p.count !== n) {
                conflicts.error('SYN-E014', `Entity "${p.entity}" is given ${n} rows but its population declares count ${p.count}.`, [`populations: ${p.entity}.count = ${p.count}`, `givens: ${p.entity} (${n} rows)`], {
                    remedy: 'Drop the count, or make it equal to the number of given rows.',
                });
            }
            ep.count = n ?? (isPer(p) ? undefined : p.count);
        }
        byName.set(p.entity, ep);
    }
    for (const [name, g] of givensByEntity) {
        if (byName.has(name)) continue;
        const ep = makePlan(name);
        if (!ep) continue;
        ep.mode = 'given';
        ep.given = g;
        ep.count = g.rows?.length;
        byName.set(name, ep);
    }
    if (byName.size === 0) {
        const sources = [...index.entities.keys(), ...index.values.keys()];
        conflicts.warning('SYN-W009', 'The scenario declares no population; nothing will be generated.', ['scenario.populations = []'], {
            remedy: sources.length ? `Add a population for one of: ${sources.join(', ')}.` : 'The domain declares no entity, aggregate or value type to generate rows for; only logs would exist.',
        });
    }
    if (!conflicts.ok) return undefined;

    // --- per relationships -----------------------------------------------------
    for (const ep of byName.values()) {
        if (!ep.per) continue;
        const parent = byName.get(ep.per.parent);
        if (!parent) {
            conflicts.error('SYN-E003', `${ep.name} is declared per "${ep.per.parent}", which has no population or given.`, [`populations: ${ep.name}.per = ${ep.per.parent}`], {
                remedy: `Add a population for ${ep.per.parent}.`,
            });
            continue;
        }
        const back = ep.singleRefs.find(r => r.target === parent.name);
        ep.per.backReference = back?.reference;
        ep.per.fkColumn = back ? back.column : fkColumnFor(lowerFirst(parent.name));
        const parentRef = index.collectionReferences(parent.construct).find(r => r.target === ep.name);
        ep.per.parentReference = parentRef;
        if (parentRef) {
            const card = parseCardinality(parentRef.cardinality);
            if (ep.per.min < card.min) {
                conflicts.error('SYN-E003', `${parent.name}.${parentRef.name} : ${ep.name} ${card.raw} requires at least ${card.min} per parent, scenario allows ${ep.per.min}.`, [`${parent.name}.references.${parentRef.name} ${card.raw}`, `populations: ${ep.name} per ${parent.name} min ${ep.per.min}`], {
                    arithmetic: `${ep.per.min} < ${card.min}`,
                    remedy: `Set min (or exactly) to at least ${card.min}.`,
                });
            }
            if (ep.per.max > card.max) {
                conflicts.error('SYN-E003', `${parent.name}.${parentRef.name} : ${ep.name} ${card.raw} allows at most ${card.max} per parent, scenario allows ${ep.per.max}.`, [`${parent.name}.references.${parentRef.name} ${card.raw}`, `populations: ${ep.name} per ${parent.name} max ${ep.per.max}`], {
                    arithmetic: `${ep.per.max} > ${card.max}`,
                });
            }
        }
        ep.dependsOn.push(parent.name);
    }

    // --- references must have parents ------------------------------------------
    for (const ep of byName.values()) {
        for (const r of ep.singleRefs) {
            if (byName.has(r.target)) {
                if (!ep.dependsOn.includes(r.target)) ep.dependsOn.push(r.target);
                continue;
            }
            const decl = r.reference ? `${ep.name}.references.${r.reference.name} : ${r.target} ${r.reference.cardinality ?? '1..1'}` : `${ep.name}.fields.${r.fieldName} : ${r.target}`;
            if (r.required) {
                conflicts.error('SYN-E003', `${ep.name} references ${r.target}, which has no population or given: the foreign key would have nothing to point at.`, [decl], {
                    remedy: `Add a population or given for ${r.target}.`,
                });
            } else {
                conflicts.warning('SYN-W005', `${ep.name} optionally references ${r.target}, which is not generated; the column will be null.`, [decl]);
            }
        }
        for (const cr of index.collectionReferences(ep.construct)) {
            const child = byName.get(cr.target);
            const card = parseCardinality(cr.cardinality);
            if (child && child.per?.parent === ep.name) continue;
            const decl = `${ep.name}.references.${cr.name} : ${cr.target} ${card.raw}`;
            if (child) {
                conflicts.error('SYN-E003', `${cr.target} is generated but not per ${ep.name}, so ${ep.name}.${cr.name} cannot be populated.`, [decl, `populations: ${cr.target}`], {
                    remedy: `Declare ${cr.target} as { per: "${ep.name}", ... }.`,
                });
            } else if (card.min >= 1) {
                conflicts.error('SYN-E003', `${ep.name} requires at least ${card.min} ${cr.target} per row, but ${cr.target} is not generated.`, [decl], {
                    remedy: `Add { entity: "${cr.target}", per: "${ep.name}", min: ${card.min}, max: ... }.`,
                });
            } else {
                conflicts.warning('SYN-W005', `${ep.name}.${cr.name} (${card.raw}) will be empty: ${cr.target} is not generated.`, [decl]);
            }
        }
        // uuid fields named <Entity>Id: an undeclared but obvious foreign key.
        for (const f of ep.construct.fields ?? []) {
            const m = /^(.+)Id$/.exec(f.name);
            if (!m) continue;
            const t = index.typeOf(f.type);
            if (t.kind !== 'primitive' || t.primitive !== 'uuid') continue;
            const target = [...byName.keys()].find(n => n === m[1] || lowerFirst(n) === m[1]);
            if (target && target !== ep.name && !ep.singleRefs.some(r => r.column === f.name)) {
                ep.inferredFks.push({ column: f.name, parent: target });
                if (!ep.dependsOn.includes(target)) ep.dependsOn.push(target);
            }
        }
    }
    if (!conflicts.ok) return undefined;

    // --- outcomes ---------------------------------------------------------------
    const entityOf = (path: string, decl: string): EntityPlan | undefined => {
        const head = path.split('.')[0];
        const ep = byName.get(head);
        if (!ep) {
            conflicts.error(index.rowSource(head) ? 'SYN-E003' : 'SYN-E001', `"${head}" in "${path}" is not a generated entity.`, [decl], {
                remedy: index.rowSource(head) ? `Add a population for ${head}.` : undefined,
            });
        }
        return ep;
    };
    const onTablePath = (ep: EntityPlan, path: string, decl: string, want: 'numeric' | 'temporal' | 'categorical'): ResolvedPath | undefined => {
        const r = index.resolve(path);
        if (!r) {
            conflicts.error('SYN-E005', `Path "${path}" does not resolve in the domain.`, [decl]);
            return undefined;
        }
        if (r.viaReference || !r.column) {
            conflicts.error('SYN-E006', `Path "${path}" crosses a reference; an outcome must pin a column of ${ep.name}'s own table.`, [decl], {
                remedy: 'Declare the outcome on the entity that owns the column, or use a rollup.',
            });
            return undefined;
        }
        const leaf = r.leaf;
        const ok =
            want === 'numeric'
                ? leaf.kind === 'primitive' && NUMERIC_PRIMITIVES.has(leaf.name)
                : want === 'temporal'
                  ? leaf.kind === 'primitive' && TEMPORAL_PRIMITIVES.has(leaf.name)
                  : leaf.kind === 'enum' || (leaf.kind === 'primitive' && leaf.name === 'boolean');
        if (!ok) {
            conflicts.error('SYN-E006', `Path "${path}" is ${leaf.raw}; expected a ${want} field.`, [decl]);
            return undefined;
        }
        return r;
    };
    const unitsBounds = (ep: EntityPlan, relPath: string) => {
        const b = index.effectiveBounds(ep.construct, relPath, false);
        return {
            minUnits: b.min !== undefined ? Math.ceil(b.min * 10 ** decimals - 1e-9) : undefined,
            maxUnits: b.max !== undefined ? Math.floor(b.max * 10 ** decimals + 1e-9) : undefined,
            sources: b.sources,
            min: b.min,
            max: b.max,
        };
    };

    const outcomes = scenario.outcomes ?? [];
    const curveKeysByEntity = new Map<string, { by: string; period: Period; keys: string[]; counts?: Record<string, number> }>();

    outcomes.forEach((oc, i) => {
        const decl = `outcomes[${i}] (${oc.kind})`;
        switch (oc.kind) {
            case 'curve': {
                const ep = entityOf(oc.measure, `${decl}.measure = ${oc.measure}`);
                if (!ep) return;
                const m = onTablePath(ep, oc.measure, `${decl}.measure = ${oc.measure}`, 'numeric');
                const by = onTablePath(ep, oc.by, `${decl}.by = ${oc.by}`, 'temporal');
                if (!m || !by) return;
                if (ep.mode !== 'count') {
                    conflicts.error('SYN-E011', `A curve needs a count population; ${ep.name} is ${ep.mode}.`, [decl, `populations: ${ep.name}`], {
                        remedy: 'Declare the curve on the parent and a rollup to the child, or give the child a count.',
                    });
                    return;
                }
                const byField = by.segments.join('.');
                if (ep.clock && ep.clock !== byField && ep.clockSource === 'declared') {
                    conflicts.error('SYN-E006', `${ep.name} has clock ${ep.clock} but the curve is by ${byField}; one time axis per entity.`, [decl, `populations: ${ep.name}.clock`]);
                    return;
                }
                ep.clock = byField;
                ep.clockSource = `curve by ${byField}`;
                const keys = Object.keys(oc.values);
                for (const k of keys) {
                    if (!isPeriodKey(k, oc.period)) {
                        conflicts.error('SYN-E010', `"${k}" is not a ${oc.period} key.`, [`${decl}.values["${k}"]`], { remedy: 'Keys look like 2025-01 (month), 2025-Q1 (quarter), 2025-W03 (week), 2025-01-15 (day), 2025 (year).' });
                        continue;
                    }
                    const range = periodRange(k, oc.period);
                    if (range.end <= horizon.from || range.start >= horizon.to) {
                        conflicts.error('SYN-E010', `Period ${k} lies outside the horizon.`, [`${decl}.values["${k}"]`, `horizon ${horizon.from.toISOString().slice(0, 10)} .. ${horizon.to.toISOString().slice(0, 10)}`]);
                    }
                }
                const existing = curveKeysByEntity.get(ep.name);
                if (existing && (existing.by !== byField || existing.period !== oc.period || existing.keys.join() !== keys.join())) {
                    conflicts.error('SYN-E012', `Two curves on ${ep.name} disagree on by/period/keys; one period axis per entity.`, [decl]);
                    return;
                }
                if (ep.curves.some(c => c.column === m.column)) {
                    conflicts.error('SYN-E012', `Two outcomes pin ${oc.measure}.`, [decl]);
                    return;
                }
                const b = unitsBounds(ep, m.segments.join('.'));
                let counts: Record<string, number>;
                if (oc.counts) {
                    const ck = Object.keys(oc.counts);
                    if (ck.join() !== keys.join()) {
                        conflicts.error('SYN-E011', 'counts must list exactly the periods of values.', [`${decl}.counts`]);
                        return;
                    }
                    const sum = ck.reduce((s, k) => s + oc.counts![k], 0);
                    if (sum !== ep.count) {
                        conflicts.error('SYN-E011', `counts sum to ${sum}, population count is ${ep.count}.`, [`${decl}.counts`, `populations: ${ep.name}.count = ${ep.count}`], { arithmetic: `${ck.map(k => oc.counts![k]).join(' + ')} = ${sum} ≠ ${ep.count}` });
                        return;
                    }
                    counts = { ...oc.counts };
                } else if (existing?.counts) {
                    counts = existing.counts;
                } else {
                    const weights = keys.map(k => Math.max(0, oc.values[k]));
                    const alloc = largestRemainder(ep.count ?? 0, weights);
                    counts = {};
                    keys.forEach((k, j) => (counts[k] = alloc[j]));
                }
                for (const k of keys) {
                    const T = toUnits(oc.values[k], decimals);
                    const n = counts[k];
                    if (n === 0 && T !== 0) {
                        conflicts.error('SYN-E011', `Period ${k} declares ${oc.values[k]} but gets 0 rows.`, [`${decl}.values["${k}"] = ${oc.values[k]}`], { arithmetic: `0 rows × anything = 0 ≠ ${oc.values[k]}`, remedy: 'Give the period rows via counts, or raise the population count.' });
                    }
                    if (n > 0 && b.minUnits !== undefined && T < b.minUnits * n) {
                        conflicts.error('SYN-E011', `Period ${k}: ${n} rows each at least ${b.min} already sum to ${(b.minUnits * n) / 10 ** decimals}, above the declared ${oc.values[k]}.`, [`${decl}.values["${k}"] = ${oc.values[k]}`, ...b.sources], { arithmetic: `${n} × ${b.min} = ${(b.minUnits * n) / 10 ** decimals} > ${oc.values[k]}`, remedy: `Lower counts["${k}"] to at most ${Math.floor(T / b.minUnits)} or raise the value.` });
                    }
                    if (n > 0 && b.maxUnits !== undefined && T > b.maxUnits * n) {
                        conflicts.error('SYN-E011', `Period ${k}: ${n} rows each at most ${b.max} cannot reach ${oc.values[k]}.`, [`${decl}.values["${k}"] = ${oc.values[k]}`, ...b.sources], { arithmetic: `${n} × ${b.max} = ${(b.maxUnits * n) / 10 ** decimals} < ${oc.values[k]}`, remedy: `Raise counts["${k}"] to at least ${Math.ceil(T / b.maxUnits)} or lower the value.` });
                    }
                }
                const soft = index.effectiveBounds(ep.construct, m.segments.join('.'), true);
                if (soft.max !== undefined && (b.max === undefined || soft.max < b.max)) {
                    conflicts.warning('SYN-W003', `${oc.measure} has an alert-level upper bound ${soft.max}; the curve may exceed it on some rows.`, [decl, ...soft.sources]);
                }
                curveKeysByEntity.set(ep.name, { by: byField, period: oc.period, keys, counts });
                ep.periods = { by: byField, byColumn: by.column!, period: oc.period, keys, counts };
                ep.curves.push({ outcome: oc, column: m.column!, path: m.segments, minUnits: b.minUnits, maxUnits: b.maxUnits, alpha: oc.alpha ?? alpha });
                break;
            }
            case 'total': {
                const ep = entityOf(oc.measure, `${decl}.measure = ${oc.measure}`);
                if (!ep) return;
                const m = onTablePath(ep, oc.measure, `${decl}.measure = ${oc.measure}`, 'numeric');
                if (!m) return;
                if (ep.mode !== 'count') {
                    conflicts.error('SYN-E011', `A total needs a count population; ${ep.name} is ${ep.mode}.`, [decl]);
                    return;
                }
                if (ep.curves.some(c => c.column === m.column) || ep.totals.some(t => t.column === m.column)) {
                    conflicts.error('SYN-E012', `Two outcomes pin ${oc.measure}.`, [decl]);
                    return;
                }
                const b = unitsBounds(ep, m.segments.join('.'));
                const T = toUnits(oc.value, decimals);
                const n = ep.count ?? 0;
                if (b.minUnits !== undefined && T < b.minUnits * n) {
                    conflicts.error('SYN-E011', `${n} rows each at least ${b.min} exceed the declared total ${oc.value}.`, [`${decl}.value = ${oc.value}`, ...b.sources], { arithmetic: `${n} × ${b.min} > ${oc.value}` });
                }
                if (b.maxUnits !== undefined && T > b.maxUnits * n) {
                    conflicts.error('SYN-E011', `${n} rows each at most ${b.max} cannot reach ${oc.value}.`, [`${decl}.value = ${oc.value}`, ...b.sources], { arithmetic: `${n} × ${b.max} < ${oc.value}` });
                }
                ep.totals.push({ outcome: oc, column: m.column!, path: m.segments, minUnits: b.minUnits, maxUnits: b.maxUnits, alpha: oc.alpha ?? alpha });
                break;
            }
            case 'share': {
                const ep = entityOf(oc.dimension, `${decl}.dimension = ${oc.dimension}`);
                if (!ep) return;
                const d = onTablePath(ep, oc.dimension, `${decl}.dimension = ${oc.dimension}`, 'categorical');
                if (!d) return;
                const isBoolean = d.leaf.kind === 'primitive';
                const members = isBoolean ? ['true', 'false'] : index.enumMembers(d.leaf.name);
                for (const k of Object.keys(oc.values)) {
                    if (!members.includes(k)) conflicts.error('SYN-E007', `"${k}" is not a member of ${d.leaf.raw}.`, [`${decl}.values["${k}"]`], { remedy: `Members: ${members.join(', ')}` });
                }
                const sum = Object.values(oc.values).reduce((s, x) => s + x, 0);
                if (Math.abs(sum - 1) > 1e-6) {
                    conflicts.error('SYN-E007', `Shares of ${oc.dimension} sum to ${sum}, not 1.`, [decl], { arithmetic: `${Object.values(oc.values).join(' + ')} = ${sum}`, remedy: 'Make the shares sum to 1, or omit a member to leave it at 0.' });
                }
                if (ep.shares.some(s => s.column === d.column)) {
                    conflicts.error('SYN-E012', `Two shares pin ${oc.dimension}.`, [decl]);
                    return;
                }
                if (ep.stateField && d.segments.join('.') === ep.stateField) {
                    conflicts.error('SYN-E009', `${oc.dimension} is driven by the state machine ${ep.machine?.name}; declare a mix instead of a share.`, [decl], { remedy: `{ "kind": "mix", "machine": "${ep.name}", "values": {...} }` });
                    return;
                }
                ep.shares.push({ outcome: oc, column: d.column!, path: d.segments, isBoolean });
                break;
            }
            case 'mix': {
                const [entityName, machineName] = oc.machine.split('.');
                const ep = entityOf(entityName, `${decl}.machine = ${oc.machine}`);
                if (!ep) return;
                const model = index.machine(ep.construct, machineName);
                if (!model) {
                    conflicts.error('SYN-E008', `${ep.name} has no state machine${machineName ? ` named ${machineName}` : ''}.`, [decl]);
                    return;
                }
                if (ep.mix) {
                    conflicts.error('SYN-E012', `Two mixes on ${ep.name}.`, [decl]);
                    return;
                }
                const machine = buildMachine(model);
                const reach = reachableStates(machine);
                for (const k of Object.keys(oc.values)) {
                    if (!machine.states.has(k)) conflicts.error('SYN-E008', `"${k}" is not a state of ${ep.name}.${model.name}.`, [`${decl}.values["${k}"]`], { remedy: `States: ${[...machine.states.keys()].join(', ')}` });
                    else if (!reach.has(k)) conflicts.error('SYN-E008', `State "${k}" is not reachable from [*] in ${ep.name}.${model.name}.`, [`${decl}.values["${k}"]`]);
                }
                const sum = Object.values(oc.values).reduce((s, x) => s + x, 0);
                if (Math.abs(sum - 1) > 1e-6) conflicts.error('SYN-E008', `Mix of ${oc.machine} sums to ${sum}, not 1.`, [decl], { arithmetic: `${Object.values(oc.values).join(' + ')} = ${sum}` });
                ep.machineModel = model;
                ep.machine = machine;
                const binding = index.stateBinding(ep.construct, model);
                ep.stateField = binding?.field.name;
                ep.stateLiteral = binding?.literalOf;
                ep.stateSynthetic = false; // the machine-sanity pass below adds "_state" when nothing covers the states
                ep.mix = oc;
                break;
            }
            case 'rate': {
                const pm = /^\s*([A-Za-z_][\w.]*)\s*(?:=\s*(.+?))?\s*$/.exec(oc.predicate);
                if (!pm) {
                    conflicts.error('SYN-E009', `Cannot read predicate "${oc.predicate}"; use "Entity.field = value" or "Entity.booleanField".`, [decl]);
                    return;
                }
                const [, path, rawValue] = pm;
                const ep = entityOf(path, `${decl}.predicate = ${oc.predicate}`);
                if (!ep) return;
                const d = onTablePath(ep, path, `${decl}.predicate = ${oc.predicate}`, 'categorical');
                if (!d) return;
                const isBoolean = d.leaf.kind === 'primitive';
                let trueValue: string | boolean;
                let others: (string | boolean)[];
                if (isBoolean) {
                    const v = rawValue === undefined ? 'true' : rawValue.trim();
                    if (v !== 'true' && v !== 'false') {
                        conflicts.error('SYN-E009', `"${rawValue}" is not a boolean literal.`, [decl]);
                        return;
                    }
                    trueValue = v === 'true';
                    others = [!trueValue];
                } else {
                    if (rawValue === undefined) {
                        conflicts.error('SYN-E009', `Predicate on enum ${d.leaf.raw} needs "= member".`, [decl]);
                        return;
                    }
                    const member = rawValue.trim().replace(/^["']|["']$/g, '');
                    const members = index.enumMembers(d.leaf.name);
                    if (!members.includes(member)) {
                        conflicts.error('SYN-E009', `"${member}" is not a member of ${d.leaf.raw}.`, [decl], { remedy: `Members: ${members.join(', ')}` });
                        return;
                    }
                    trueValue = member;
                    others = members.filter(m => m !== member);
                }
                if (ep.stateField && d.segments.join('.') === ep.stateField) {
                    conflicts.error('SYN-E009', `${path} is driven by the state machine; declare a mix instead of a rate.`, [decl]);
                    return;
                }
                if (ep.shares.some(s => s.column === d.column) || ep.rates.some(r => r.column === d.column)) {
                    conflicts.error('SYN-E012', `Two outcomes pin ${path}.`, [decl]);
                    return;
                }
                const vals = typeof oc.values === 'number' ? { '*': oc.values } : oc.values;
                for (const [k, v] of Object.entries(vals)) {
                    if (v < 0 || v > 1) conflicts.error('SYN-E009', `Rate ${v} for ${k === '*' ? 'the population' : k} is outside [0, 1].`, [`${decl}.values${k === '*' ? '' : `["${k}"]`}`]);
                }
                if (typeof oc.values !== 'number') {
                    if (ep.mode !== 'count') {
                        conflicts.error('SYN-E011', `A per-period rate needs a count population; ${ep.name} is ${ep.mode}.`, [decl]);
                        return;
                    }
                    const by = onTablePath(ep, oc.by!, `${decl}.by = ${oc.by}`, 'temporal');
                    if (!by) return;
                    const byField = by.segments.join('.');
                    const keys = Object.keys(oc.values);
                    for (const k of keys) if (!isPeriodKey(k, oc.period!)) conflicts.error('SYN-E010', `"${k}" is not a ${oc.period} key.`, [`${decl}.values["${k}"]`]);
                    const existing = curveKeysByEntity.get(ep.name);
                    if (existing) {
                        if (existing.by !== byField || existing.period !== oc.period) {
                            conflicts.error('SYN-E012', `Rate by ${byField}/${oc.period} disagrees with the curve's ${existing.by}/${existing.period} on ${ep.name}.`, [decl]);
                            return;
                        }
                        const missing = keys.filter(k => !existing.keys.includes(k));
                        if (missing.length) conflicts.error('SYN-E012', `Rate periods ${missing.join(', ')} are not periods of the curve on ${ep.name}.`, [decl]);
                    } else {
                        if (ep.clock && ep.clock !== byField && ep.clockSource === 'declared') {
                            conflicts.error('SYN-E006', `${ep.name} has clock ${ep.clock} but the rate is by ${byField}.`, [decl]);
                            return;
                        }
                        ep.clock = byField;
                        ep.clockSource = `rate by ${byField}`;
                        const alloc = largestRemainder(ep.count ?? 0, keys.map(() => 1));
                        const counts: Record<string, number> = {};
                        keys.forEach((k, j) => (counts[k] = alloc[j]));
                        curveKeysByEntity.set(ep.name, { by: byField, period: oc.period!, keys, counts });
                        ep.periods = { by: byField, byColumn: by.column!, period: oc.period!, keys, counts };
                    }
                }
                ep.rates.push({ outcome: oc, column: d.column!, path: d.segments, trueValue, otherValues: others });
                break;
            }
            case 'rollup': {
                const parent = entityOf(oc.total, `${decl}.total = ${oc.total}`);
                const child = entityOf(oc.parts, `${decl}.parts = ${oc.parts}`);
                if (!parent || !child) return;
                const t = onTablePath(parent, oc.total, `${decl}.total = ${oc.total}`, 'numeric');
                const p = onTablePath(child, oc.parts, `${decl}.parts = ${oc.parts}`, 'numeric');
                if (!t || !p) return;
                if (child.per?.parent !== parent.name) {
                    conflicts.error('SYN-E013', `${child.name} must be declared per ${parent.name} for the rollup to hold.`, [decl, `populations: ${child.name}`]);
                    return;
                }
                if (child.rollupAsChild) {
                    conflicts.error('SYN-E012', `${child.name} already takes part in a rollup.`, [decl]);
                    return;
                }
                const rp: RollupPlan = { parent: parent.name, parentPath: t.segments, child: child.name, childPath: p.segments, source: decl };
                parent.rollupsAsParent.push(rp);
                child.rollupAsChild = rp;
                break;
            }
        }
    });

    // Roll-ups implied by domain invariants `X = sum(ref.path)`.
    for (const ep of byName.values()) {
        for (const { inv } of index.invariantsOf(ep.construct)) {
            const eq = asEquality(parseExpr(inv.expression));
            if (!eq || eq.rhs.k !== 'call' || eq.rhs.fn !== 'sum' || eq.rhs.args.length !== 1 || eq.rhs.args[0].k !== 'path') continue;
            const lhs = index.resolve(eq.lhs, ep.construct);
            const arg = eq.rhs.args[0].path.split('.');
            const ref = index.collectionReferences(ep.construct).find(r => r.name === arg[0]);
            if (!lhs || lhs.viaReference || !lhs.column || !ref) continue;
            const child = byName.get(ref.target);
            if (!child || child.per?.parent !== ep.name) continue;
            const childPath = arg.slice(1);
            const childRes = index.resolve(childPath.join('.'), child.construct);
            if (!childRes || childRes.viaReference || !childRes.column) continue;
            if (ep.rollupsAsParent.some(r => r.child === child.name && r.parentPath.join('.') === lhs.segments.join('.'))) continue;
            if (child.rollupAsChild) continue;
            const rp: RollupPlan = { parent: ep.name, parentPath: lhs.segments, child: child.name, childPath, source: `invariant ${ep.name}.${inv.name}` };
            ep.rollupsAsParent.push(rp);
            child.rollupAsChild = rp;
        }
    }

    // Machine sanity: an entity with a machine needs a place in time and a column for its state.
    for (const ep of byName.values()) {
        if (!ep.machine) continue;
        if (!ep.clock) {
            ep.clock = '_at';
            ep.clockSynthetic = true;
            conflicts.warning('SYN-W002', `${ep.name} has a state machine but no datetime field to anchor its history; a synthetic "_at" column carries the start instant.`, [`${ep.name}.states.${ep.machine.name}`]);
        }
        if (!ep.stateField) {
            ep.stateField = '_state';
            ep.stateSynthetic = true;
            ep.stateLiteral = undefined;
            conflicts.warning('SYN-W006', `${ep.name} has no enum field covering the states of ${ep.machine.name}; a synthetic "_state" column carries the final state.`, [`${ep.name}.states.${ep.machine.name}`], {
                remedy: `Give ${ep.name} a field typed by an enum whose members are ${[...ep.machine.states.keys()].join(', ')} (name or case may differ).`,
            });
        }
    }

    if (!conflicts.ok) return undefined;

    // --- generation order --------------------------------------------------------
    // Parents before children. A cycle that passes through an optional reference
    // (Loan.schedule 0..1 while Schedule.loanId points back) is broken by deferring
    // that reference: its column is filled once both tables exist. A cycle made
    // only of mandatory references has no order and is refused.
    const dependsOn = (ep: EntityPlan): string[] => {
        const out: string[] = [];
        const add = (n: string) => {
            if (n !== ep.name && byName.has(n) && !out.includes(n)) out.push(n);
        };
        if (ep.per) add(ep.per.parent);
        for (const r of ep.singleRefs) if (!r.deferred) add(r.target);
        for (const f of ep.inferredFks) if (!f.deferred) add(f.parent);
        return out;
    };
    const topo = (): { order: EntityPlan[]; stuck: string[] } => {
        const order: EntityPlan[] = [];
        const indeg = new Map<string, number>();
        for (const ep of byName.values()) indeg.set(ep.name, dependsOn(ep).length);
        const ready = [...byName.keys()].filter(n => indeg.get(n) === 0).sort();
        while (ready.length) {
            const name = ready.shift()!;
            order.push(byName.get(name)!);
            for (const other of byName.values()) {
                if (other.name === name || !dependsOn(other).includes(name)) continue;
                const d = (indeg.get(other.name) ?? 0) - 1;
                indeg.set(other.name, d);
                if (d === 0) {
                    ready.push(other.name);
                    ready.sort();
                }
            }
        }
        return { order, stuck: [...byName.keys()].filter(n => !order.some(ep => ep.name === n)).sort() };
    };
    let result = topo();
    while (result.stuck.length) {
        const stuck = new Set(result.stuck);
        let broken = false;
        for (const name of result.stuck) {
            const ep = byName.get(name)!;
            const ref = ep.singleRefs.find(r => !r.required && !r.deferred && stuck.has(r.target));
            if (ref) {
                ref.deferred = true;
                const decl = ref.reference ? `${ep.name}.references.${ref.reference.name} : ${ref.target} ${ref.reference.cardinality ?? '0..1'}` : `${ep.name}.fields.${ref.fieldName} : ${ref.target} (optional)`;
                conflicts.warning('SYN-W008', `${ep.name} and ${ref.target} reference each other; ${ep.name}.${ref.column} is filled after both tables exist, from the ${ref.target} row that points back when there is one.`, [decl], {
                    remedy: 'Expected when a parent and its child point at each other. If the cycle is unintended, drop one of the references.',
                });
                broken = true;
                break;
            }
            const fk = ep.inferredFks.find(f => !f.deferred && stuck.has(f.parent));
            if (fk) {
                fk.deferred = true;
                conflicts.warning('SYN-W008', `${ep.name}.${fk.column} looks like a foreign key to ${fk.parent}, which references ${ep.name} back; it is filled after both tables exist.`, [`${ep.name}.fields.${fk.column} : uuid`], {
                    remedy: `Declare the relationship with a reference on one side if the inferred direction is wrong.`,
                });
                broken = true;
                break;
            }
        }
        if (!broken) {
            conflicts.error('SYN-E016', `Reference cycle between ${result.stuck.join(', ')} made of mandatory references; generation order is undefined.`, result.stuck.map(n => `${n}.references`), {
                remedy: 'Make one side of the cycle optional (0..1) or generate it as a given.',
            });
            return undefined;
        }
        result = topo();
    }
    for (const ep of byName.values()) ep.dependsOn = dependsOn(ep);

    return { order: result.order, byName, horizon, asOf, decimals, alpha, nullRate, dwellMs };
}

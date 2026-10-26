/**
 * generate(domain, scenario) → Dataset
 *
 * Order of work, per entity in dependency order:
 *   givens → identities → time placement → state-machine walks → pinned outcomes
 *   (curves, totals, shares, rates) → remaining fields → references → roll-ups,
 * then a derivation pass for equality invariants that reach parents or children,
 * then event / command / transition logs, then tables and facts.
 *
 * Every random draw comes from an anchored stream named after its site, so
 * adding an outcome or a column leaves unrelated columns byte-identical.
 */
import type { DomainModel, ConstructModel, FieldModel } from '../domain/model.js';
import { DomainIndex, lowerFirst, type TypeInfo } from '../domain/index.js';
import { asEquality, parseExpr, type Node } from '../domain/expr.js';
import type { Scenario } from '../scenario/model.js';
import { Anchor } from '../rng/anchor.js';
import { digest } from '../rng/hash.js';
import type { Stream } from '../rng/stream.js';
import { check, assertFeasible, summarize } from '../check/index.js';
import type { Conflict } from '../check/conflicts.js';
import { assignCategories, exactSplit, fitWithinBounds, fromUnits, largestRemainder, toUnits, GenerationInfeasible } from './apportion.js';
import { periodRange, clampDate } from './periods.js';
import { evaluate, getPath, rowScope, setPath, type RowScopeOptions } from './eval.js';
import { genField, genValue, applyValueInvariants, type GenContext } from './values.js';
import { managedFields, pathsTo, walk, type WalkResult } from './walk.js';
import type { EntityPlan, Plan } from './plan.js';
import type { Fact, Tier } from './facts.js';
import type { Column, ColumnType, Dataset, Table } from '../emit/dataset.js';
import { coerceCell } from '../emit/csv.js';
import { quoteLiteral as lit } from '../emit/dataset.js';
import { VERSION } from '../version.js';

export interface GenerateOptions {
    seed?: string | number;
}

type Row = Record<string, unknown>;

interface EntityData {
    plan: EntityPlan;
    rows: Row[];
    ids: (string | number)[];
    byId: Map<string | number, Row>;
    parentIds: (string | number | undefined)[];
    childrenOf: Map<string | number, number[]>;
    startAt: (Date | undefined)[];
    walks: (WalkResult | undefined)[];
    pinned: Set<string>[]; // per row: top-level field names pinned by outcomes / walks
}

const EVENTS = 'synthy_events';
const COMMANDS = 'synthy_commands';
const TRANSITIONS = 'synthy_transitions';

export function generate(domain: DomainModel | DomainIndex, scenario: Scenario, opts: GenerateOptions = {}): Dataset {
    const index = domain instanceof DomainIndex ? domain : new DomainIndex(domain);
    const report = check(index, scenario);
    const plan = assertFeasible(report);
    const seed = opts.seed ?? scenario.seed ?? 0;
    const anchor = new Anchor(seed);
    const ctx: GenContext = { index, horizon: plan.horizon, asOf: plan.asOf, nullRate: plan.nullRate, decimals: plan.decimals };
    const facts: Fact[] = [];
    const warnings: Conflict[] = report.conflicts.filter(c => c.severity === 'warning');
    const store = new Map<string, EntityData>();
    const eventRows: Row[] = [];
    const commandRows: Row[] = [];
    const transitionRows: Row[] = [];

    const streamFor = (ep: EntityPlan, ...labels: (string | number)[]) => anchor.stream(ep.name, ...labels);

    for (const ep of plan.order) {
        const data = ep.mode === 'given' ? loadGiven(ep, ctx) : generateEntity(ep, plan, ctx, store, streamFor, facts);
        store.set(ep.name, data);
    }
    deferredReferences(plan, ctx, store, anchor, facts);
    derivationPass(plan, ctx, store, facts);
    materializeLogs(plan, ctx, store, anchor, eventRows, commandRows, transitionRows, facts);
    structuralFacts(plan, ctx, store, facts);

    const tables: Table[] = [];
    for (const ep of plan.order) tables.push(buildTable(ep, ctx, store.get(ep.name)!));
    tables.push(logTable(EVENTS, ['id:uuid', 'name:string', 'about:string', 'about_id:string', 'at:datetime', 'payload:json'], eventRows));
    tables.push(logTable(COMMANDS, ['id:uuid', 'name:string', 'about:string', 'about_id:string', 'at:datetime'], commandRows));
    tables.push(logTable(TRANSITIONS, ['entity:string', 'entity_id:string', 'machine:string', 'from_state:string', 'to_state:string', 'on_label:string', 'at:datetime'], transitionRows));

    const summary = summarize(plan, scenario);
    summary.seed = String(seed);
    return {
        tables,
        facts,
        warnings,
        plan: summary,
        manifest: {
            tool: 'specy-synthy',
            version: VERSION,
            seed: String(seed),
            scenarioDigest: digest(JSON.stringify(scenario)),
            domainDigest: digest(JSON.stringify(index.model)),
            asOf: plan.asOf.toISOString(),
            horizon: { from: plan.horizon.from.toISOString(), to: plan.horizon.to.toISOString() },
            tables: tables.map(t => ({ name: t.name, entity: t.entity, rows: t.rows.length, columns: t.columns.map(c => ({ name: c.name, type: c.type })) })),
            facts: facts.length,
        },
    };
}

// ---------------------------------------------------------------------------
// Givens
// ---------------------------------------------------------------------------

function loadGiven(ep: EntityPlan, ctx: GenContext): EntityData {
    const given = ep.given!;
    const rows: Row[] = [];
    const ids: (string | number)[] = [];
    const byId = new Map<string | number, Row>();
    const columns = columnsFor(ep, ctx);
    for (const [i, raw] of (given.rows ?? []).entries()) {
        const row: Row = {};
        for (const c of columns) {
            const v = raw[c.name] ?? getPath(raw, c.path);
            if (v === undefined) continue;
            setPath(row, c.path, typeof v === 'string' ? coerceCell(v, c.type) : v);
        }
        const id = row[ep.identity.name];
        if (id === undefined || id === null) {
            throw new GenerationInfeasible(`Given row ${i} of ${ep.name} has no ${ep.identity.name}.`, { entity: ep.name, row: i });
        }
        rows.push(row);
        ids.push(id as string | number);
        byId.set(id as string | number, row);
    }
    return { plan: ep, rows, ids, byId, parentIds: rows.map(() => undefined), childrenOf: new Map(), startAt: rows.map(() => undefined), walks: rows.map(() => undefined), pinned: rows.map(() => new Set<string>()) };
}

// ---------------------------------------------------------------------------
// Entity generation
// ---------------------------------------------------------------------------

function generateEntity(ep: EntityPlan, plan: Plan, ctx: GenContext, store: Map<string, EntityData>, streamFor: (ep: EntityPlan, ...l: (string | number)[]) => Stream, facts: Fact[]): EntityData {
    const { index } = ctx;
    const construct = ep.construct;
    const pinned: Set<string>[] = [];

    // --- how many rows, and under which parent ------------------------------
    const parentIds: (string | number | undefined)[] = [];
    const childrenOf = new Map<string | number, number[]>();
    let n = 0;
    if (ep.mode === 'per' && ep.per) {
        const parent = store.get(ep.per.parent)!;
        const perRng = streamFor(ep, 'per');
        const rollup = ep.rollupAsChild;
        const childBounds = rollup ? unitBounds(ctx, construct, rollup.childPath.join('.')) : undefined;
        parent.rows.forEach((prow, pi) => {
            let kMin = ep.per!.min;
            let kMax = ep.per!.max;
            if (rollup && childBounds) {
                const T = toUnits(Number(getPath(prow, rollup.parentPath) ?? 0), ctx.decimals);
                if (childBounds.max !== undefined && childBounds.max > 0) kMin = Math.max(kMin, Math.ceil(T / childBounds.max));
                if (childBounds.min !== undefined && childBounds.min > 0) kMax = Math.min(kMax, Math.floor(T / childBounds.min));
                if (kMin > kMax) {
                    throw new GenerationInfeasible(`${ep.name} per ${ep.per!.parent}: parent ${parent.ids[pi]} has ${rollup.parentPath.join('.')} = ${fromUnits(T, ctx.decimals)}, which cannot be split into ${ep.per!.min}..${ep.per!.max} parts within [${childBounds.min ?? '-∞'}, ${childBounds.max ?? '∞'}] each.`, {
                        parent: parent.ids[pi],
                        total: fromUnits(T, ctx.decimals),
                        feasibleParts: `${kMin}..${kMax}`,
                    });
                }
            }
            const k = ep.per!.exactly !== undefined && ep.per!.exactly >= kMin && ep.per!.exactly <= kMax ? ep.per!.exactly : perRng.int(kMin, kMax);
            const idxs: number[] = [];
            for (let j = 0; j < k; j++) {
                parentIds.push(parent.ids[pi]);
                idxs.push(n++);
            }
            childrenOf.set(parent.ids[pi], idxs);
        });
        facts.push({ kind: 'cardinality', parentTable: ep.per.parent, parentId: parent.plan.identity.name, childTable: ep.table, fkColumn: ep.per.fkColumn, min: ep.per.min, max: ep.per.max, source: `populations: ${ep.name} per ${ep.per.parent}` });
    } else {
        n = ep.count ?? 0;
    }
    facts.push({ kind: 'row_count', table: ep.table, count: n, source: ep.mode === 'per' ? `populations: ${ep.name} per ${ep.per?.parent} (sum of parts)` : `populations: ${ep.name}.count = ${n}` });

    // --- identities ------------------------------------------------------------
    const idRng = streamFor(ep, 'identity');
    const ids: (string | number)[] = [];
    const idType = index.typeOf(ep.identity.type);
    for (let i = 0; i < n; i++) {
        if (idType.kind === 'primitive' && (idType.primitive === 'int' || idType.primitive === 'long')) ids.push(i + 1);
        else if (idType.kind === 'primitive' && idType.primitive === 'uuid') ids.push(idRng.uuid());
        else ids.push(`${construct.name.replace(/[a-z]/g, '').slice(0, 3) || construct.name.slice(0, 3).toUpperCase()}-${String(i + 1).padStart(6, '0')}`);
    }
    const rows: Row[] = ids.map(id => ({ [ep.identity.name]: id }));
    const byId = new Map<string | number, Row>();
    ids.forEach((id, i) => byId.set(id, rows[i]));
    for (let i = 0; i < n; i++) pinned.push(new Set([ep.identity.name]));
    if (ep.per) {
        rows.forEach((r, i) => {
            r[ep.per!.fkColumn] = parentIds[i];
            pinned[i].add(ep.per!.fkColumn);
        });
        if (ep.isValueType) {
            for (const idxs of childrenOf.values()) idxs.forEach((ri, pos) => (rows[ri].position = pos + 1));
        }
        facts.push({ kind: 'fk_integrity', table: ep.table, column: ep.per.fkColumn, parentTable: ep.per.parent, parentColumn: store.get(ep.per.parent)!.plan.identity.name, tier: 'hard', source: `populations: ${ep.name} per ${ep.per.parent}` });
        facts.push({ kind: 'not_null', table: ep.table, column: ep.per.fkColumn, source: `populations: ${ep.name} per ${ep.per.parent}` });
    }

    // --- time placement ----------------------------------------------------------
    const startAt: (Date | undefined)[] = new Array(n).fill(undefined);
    const clockRng = streamFor(ep, 'clock');
    if (ep.periods) {
        const keys: string[] = [];
        for (const k of ep.periods.keys) for (let j = 0; j < ep.periods.counts[k]; j++) keys.push(k);
        const assigned = streamFor(ep, 'period').shuffle(keys);
        for (let i = 0; i < n; i++) {
            const range = periodRange(assigned[i], ep.periods.period);
            const lo = Math.max(range.start.getTime(), plan.horizon.from.getTime());
            const hi = Math.min(range.end.getTime(), plan.horizon.to.getTime(), plan.asOf.getTime() - 60_000);
            const t = lo + clockRng.uniform() * Math.max(1000, hi - lo);
            startAt[i] = new Date(Math.floor(Math.min(t, hi - 1000) / 1000) * 1000);
            rows[i].__period = assigned[i];
        }
    } else if (ep.per && store.get(ep.per.parent)!.startAt.some(d => d !== undefined)) {
        const parent = store.get(ep.per.parent)!;
        const idxOf = new Map<string | number, number>();
        parent.ids.forEach((id, i) => idxOf.set(id, i));
        for (let i = 0; i < n; i++) {
            const pStart = parent.startAt[idxOf.get(parentIds[i]!)!];
            if (!pStart) continue;
            const offset = clockRng.exponential(Math.min(plan.dwellMs(ep.name, '[*]', 'start'), 6 * 3_600_000));
            startAt[i] = clampDate(new Date(Math.floor((pStart.getTime() + offset) / 1000) * 1000), pStart, new Date(plan.asOf.getTime() - 60_000));
        }
        if (ep.clock && parent.plan.clock) {
            facts.push({ kind: 'child_after_parent', childTable: ep.table, childColumn: ep.clock, fkColumn: ep.per.fkColumn, parentTable: ep.per.parent, parentId: parent.plan.identity.name, parentColumn: parent.plan.clock, source: `temporal causality: ${ep.name}.${ep.clock} ≥ ${ep.per.parent}.${parent.plan.clock}` });
        }
    } else if (ep.clock || ep.machine) {
        const lo = plan.horizon.from.getTime();
        const hi = Math.min(plan.horizon.to.getTime(), plan.asOf.getTime() - 60_000);
        for (let i = 0; i < n; i++) startAt[i] = new Date(Math.floor((lo + clockRng.uniform() * Math.max(1000, hi - lo)) / 1000) * 1000);
    }
    if (ep.clock) {
        for (let i = 0; i < n; i++) {
            if (!startAt[i]) continue;
            const clockField = index.fieldOf(construct, ep.clock);
            const isDate = clockField ? index.typeOf(clockField.type).primitive === 'date' : false;
            rows[i][ep.clock] = isDate ? new Date(Date.UTC(startAt[i]!.getUTCFullYear(), startAt[i]!.getUTCMonth(), startAt[i]!.getUTCDate())) : startAt[i];
            pinned[i].add(ep.clock);
        }
    }

    // --- state machine walks ----------------------------------------------------
    const walks: (WalkResult | undefined)[] = new Array(n).fill(undefined);
    if (ep.machine && n > 0) {
        const machine = ep.machine;
        const reach = [...machine.states.keys()].filter(s => pathsTo(machine, s).length > 0);
        const mixValues = ep.mix?.values ?? Object.fromEntries(reach.map(s => [s, 1 / reach.length]));
        const { assignment, counts } = assignCategories(n, mixValues, streamFor(ep, 'mix'));
        const stateCol = ep.stateField!;
        const literal = (state: string) => ep.stateLiteral?.[state] ?? state;
        for (const [state, count] of Object.entries(counts)) {
            facts.push({ kind: 'category_count', table: ep.table, column: stateCol, value: literal(state), count, source: ep.mix ? `outcomes: mix ${ep.name}.${machine.name}` : `uniform mix over reachable states of ${ep.name}.${machine.name}` });
        }
        facts.push({ kind: 'allowed_values', table: ep.table, column: stateCol, values: [...machine.states.keys()].map(literal), source: `${ep.name}.states.${machine.name}` });
        const pathCache = new Map<string, ReturnType<typeof pathsTo>>();
        const walkRng = streamFor(ep, 'walk');
        const tsFields = new Set<string>();
        for (let i = 0; i < n; i++) {
            const target = assignment[i];
            let paths = pathCache.get(target);
            if (!paths) pathCache.set(target, (paths = pathsTo(machine, target)));
            if (paths.length === 0) continue;
            const path = walkRng.pick(paths);
            const start = startAt[i] ?? plan.horizon.from;
            const res = walk(construct, index, path, start, plan.asOf, walkRng, { dwellMs: t => plan.dwellMs(ep.name, t.from, t.to) });
            walks[i] = res;
            for (const [field, value] of Object.entries(res.assignments)) {
                if (field === ep.clock) continue; // the clock is the start instant, already placed
                rows[i][field] = value;
                pinned[i].add(field);
            }
            rows[i][stateCol] = literal(res.finalState);
            pinned[i].add(stateCol);
            res.timestampFields.forEach(f => tsFields.add(f));
        }
        if (ep.clock) {
            for (const f of tsFields) {
                if (f === ep.clock) continue;
                facts.push({ kind: 'temporal_order', table: ep.table, column: f, afterColumn: ep.clock, source: `walk of ${ep.name}.${machine.name}: ${f} is set by a later transition than ${ep.clock}` });
            }
        }
    }

    // --- pinned numeric outcomes -----------------------------------------------
    for (const curve of ep.curves) {
        const rng = streamFor(ep, 'curve', curve.column);
        const byKey = new Map<string, number[]>();
        rows.forEach((r, i) => {
            const k = r.__period as string;
            if (!byKey.has(k)) byKey.set(k, []);
            byKey.get(k)!.push(i);
        });
        let totalUnits = 0;
        for (const key of ep.periods!.keys) {
            const idxs = byKey.get(key) ?? [];
            const T = toUnits(curve.outcome.values[key], ctx.decimals);
            totalUnits += T;
            const split = exactSplit(T, idxs.length, rng, curve.alpha);
            const fitted = fitWithinBounds(split, curve.minUnits, curve.maxUnits);
            if (!fitted.feasible) {
                throw new GenerationInfeasible(`Curve ${curve.outcome.measure} period ${key}: ${idxs.length} rows cannot carry ${curve.outcome.values[key]} within bounds.`, { key, rows: idxs.length, value: curve.outcome.values[key] });
            }
            idxs.forEach((ri, j) => {
                setPath(rows[ri], curve.path, fromUnits(fitted.units[j], ctx.decimals));
                pinned[ri].add(curve.path[0]);
            });
            facts.push({ kind: 'curve_period', table: ep.table, column: curve.column, byColumn: ep.periods!.byColumn, period: ep.periods!.period, key, units: T, decimals: ctx.decimals, source: `outcomes: curve ${curve.outcome.measure} by ${curve.outcome.by} [${key}] = ${curve.outcome.values[key]}` });
        }
        facts.push({ kind: 'curve_total', table: ep.table, column: curve.column, units: totalUnits, decimals: ctx.decimals, source: `outcomes: curve ${curve.outcome.measure} (sum of periods)` });
    }
    for (const total of ep.totals) {
        const rng = streamFor(ep, 'total', total.column);
        const T = toUnits(total.outcome.value, ctx.decimals);
        const fitted = fitWithinBounds(exactSplit(T, n, rng, total.alpha), total.minUnits, total.maxUnits);
        if (!fitted.feasible) throw new GenerationInfeasible(`Total ${total.outcome.measure}: ${n} rows cannot carry ${total.outcome.value} within bounds.`, {});
        rows.forEach((r, i) => {
            setPath(r, total.path, fromUnits(fitted.units[i], ctx.decimals));
            pinned[i].add(total.path[0]);
        });
        facts.push({ kind: 'curve_total', table: ep.table, column: total.column, units: T, decimals: ctx.decimals, source: `outcomes: total ${total.outcome.measure} = ${total.outcome.value}` });
    }

    const data: EntityData = { plan: ep, rows, ids, byId, parentIds, childrenOf, startAt, walks, pinned };
    store.set(ep.name, data); // visible to scopes below

    for (const share of ep.shares) {
        const rng = streamFor(ep, 'share', share.column);
        const eligible = eligibilityFor(ep, share.path, ctx, store);
        const { assignment, counts } = assignCategories(n, share.outcome.values, rng, eligible);
        rows.forEach((r, i) => {
            setPath(r, share.path, share.isBoolean ? assignment[i] === 'true' : assignment[i]);
            pinned[i].add(share.path[0]);
        });
        for (const [cat, count] of Object.entries(counts)) {
            facts.push({ kind: 'category_count', table: ep.table, column: share.column, value: share.isBoolean ? cat === 'true' : cat, count, source: `outcomes: share ${share.outcome.dimension}["${cat}"] = ${share.outcome.values[cat]}` });
        }
    }
    for (const rate of ep.rates) {
        const rng = streamFor(ep, 'rate', rate.column);
        const vals = rate.outcome.values;
        const groups: { key: string; idxs: number[]; rate: number }[] = [];
        if (typeof vals === 'number') groups.push({ key: '*', idxs: rows.map((_, i) => i), rate: vals });
        else {
            const byKey = new Map<string, number[]>();
            rows.forEach((r, i) => {
                const k = r.__period as string;
                if (!byKey.has(k)) byKey.set(k, []);
                byKey.get(k)!.push(i);
            });
            for (const key of Object.keys(vals)) groups.push({ key, idxs: byKey.get(key) ?? [], rate: vals[key] });
        }
        for (const g of groups) {
            const [yes] = largestRemainder(g.idxs.length, [g.rate, 1 - g.rate]);
            const order = rng.shuffle(g.idxs);
            order.forEach((ri, j) => {
                const v = j < yes ? rate.trueValue : rate.otherValues.length === 1 ? rate.otherValues[0] : rng.pick(rate.otherValues);
                setPath(rows[ri], rate.path, v);
                pinned[ri].add(rate.path[0]);
            });
            if (g.key === '*') facts.push({ kind: 'category_count', table: ep.table, column: rate.column, value: rate.trueValue, count: yes, source: `outcomes: rate ${rate.outcome.predicate} = ${g.rate}` });
            else facts.push({ kind: 'category_count_period', table: ep.table, column: rate.column, value: rate.trueValue, byColumn: ep.periods!.byColumn, period: ep.periods!.period, key: g.key, count: yes, source: `outcomes: rate ${rate.outcome.predicate} [${g.key}] = ${g.rate}` });
        }
    }

    // --- remaining fields -------------------------------------------------------
    const fieldStreams = new Map<string, Stream>();
    const fieldRng = (name: string) => {
        let s = fieldStreams.get(name);
        if (!s) fieldStreams.set(name, (s = streamFor(ep, 'field', name)));
        return s;
    };
    const refColumns = new Set(ep.singleRefs.map(r => r.column));
    const refFieldNames = new Set(ep.singleRefs.filter(r => r.fieldName).map(r => r.fieldName!));
    const inferred = new Map(ep.inferredFks.map(f => [f.column, f.parent]));
    const uniqueSeen = new Map<string, Set<string>>();
    // Fields the lifecycle owns stay null when a row's walk never set them:
    // informative missingness, derived from the spec rather than declared.
    const walkManaged = ep.machine ? managedFields(construct, index, ep.machine) : new Set<string>();
    for (const field of construct.fields ?? []) {
        if (refFieldNames.has(field.name)) continue;
        const t = index.typeOf(field.type);
        if (t.kind === 'collection' && t.element && (t.element.kind === 'value' || t.element.kind === 'entity')) continue;
        if (inferred.has(field.name)) continue;
        const rng = fieldRng(field.name);
        const c = index.constraintsOf(field);
        for (let i = 0; i < n; i++) {
            const existing = rows[i][field.name];
            if (t.kind === 'value' && existing !== null && typeof existing === 'object') {
                // An outcome pinned part of this value type (e.g. Money.amount); fill the rest around it.
                const vt = index.values.get(t.name);
                if (vt) rows[i][field.name] = genValue(vt, rng, ctx, existing as Record<string, unknown>);
                continue;
            }
            if (pinned[i].has(field.name) || existing !== undefined) continue;
            if (walkManaged.has(field.name) && walks[i] && field.name !== ep.clock) continue;
            if (c.immutable && t.kind === 'primitive' && (t.primitive === 'datetime' || t.primitive === 'date') && startAt[i]) {
                rows[i][field.name] = t.primitive === 'date' ? new Date(Date.UTC(startAt[i]!.getUTCFullYear(), startAt[i]!.getUTCMonth(), startAt[i]!.getUTCDate())) : startAt[i];
                continue;
            }
            let v = genField(field, construct, rng, ctx);
            if (c.unique && v !== null && v !== undefined) {
                const seen = uniqueSeen.get(field.name) ?? new Set<string>();
                uniqueSeen.set(field.name, seen);
                let key = JSON.stringify(v);
                for (let attempt = 0; seen.has(key) && attempt < 50; attempt++) {
                    v = genField(field, construct, rng, ctx);
                    key = JSON.stringify(v);
                }
                if (seen.has(key)) throw new GenerationInfeasible(`Cannot draw ${n} distinct values for unique field ${ep.name}.${field.name}.`, { field: field.name });
                seen.add(key);
            }
            if (v !== undefined) rows[i][field.name] = v;
        }
        if (c.unique) {
            const r = index.resolve(field.name, construct);
            const cols = r && r.leaf.kind === 'value' ? columnsFor(ep, ctx).filter(col => col.path[0] === field.name).map(col => col.name) : r?.column ? [r.column] : [];
            if (cols.length) {
                const tuple = cols.map(cn => `"${cn}"`).join(', ');
                facts.push({ kind: 'sql', description: `${ep.name}.${field.name} is unique`, sql: `SELECT COUNT(*) - COUNT(DISTINCT (${tuple})) FROM "${ep.table}" WHERE ${cols.map(cn => `"${cn}" IS NOT NULL`).join(' AND ')}`, expected: 0, tier: 'hard', source: `${ep.name}.${field.name} unique` });
            }
        }
    }

    // --- references --------------------------------------------------------------
    for (const ref of ep.singleRefs) {
        if (ep.per && ref.column === ep.per.fkColumn) continue;
        if (ref.deferred) continue; // the target does not exist yet: deferredReferences fills it
        const parent = store.get(ref.target);
        const rng = streamFor(ep, 'ref', ref.column);
        for (let i = 0; i < n; i++) {
            if (rows[i][ref.column] !== undefined) continue;
            if (!parent || parent.ids.length === 0) {
                rows[i][ref.column] = null;
                continue;
            }
            if (!ref.required && rng.boolean(ctx.nullRate)) {
                rows[i][ref.column] = null;
                continue;
            }
            rows[i][ref.column] = rng.pick(parent.ids);
        }
        if (parent) {
            facts.push({ kind: 'fk_integrity', table: ep.table, column: ref.column, parentTable: ref.target, parentColumn: parent.plan.identity.name, tier: 'hard', source: ref.reference ? `${ep.name}.references.${ref.reference.name} : ${ref.target} ${ref.reference.cardinality ?? ''}` : `${ep.name}.fields.${ref.fieldName} : ${ref.target}` });
            if (ref.required) facts.push({ kind: 'not_null', table: ep.table, column: ref.column, source: `${ep.name} → ${ref.target} is mandatory` });
        }
    }
    for (const fk of ep.inferredFks) {
        if (fk.deferred) continue;
        const parent = store.get(fk.parent);
        if (!parent) continue;
        const rng = streamFor(ep, 'ref', fk.column);
        for (let i = 0; i < n; i++) if (rows[i][fk.column] === undefined) rows[i][fk.column] = parent.ids.length ? rng.pick(parent.ids) : null;
        facts.push({ kind: 'fk_integrity', table: ep.table, column: fk.column, parentTable: fk.parent, parentColumn: parent.plan.identity.name, tier: 'advisory', source: `inferred from field name ${ep.name}.${fk.column}` });
    }
    refColumns.forEach(() => undefined);

    // --- roll-up as child ---------------------------------------------------------
    if (ep.rollupAsChild && ep.per) {
        const ru = ep.rollupAsChild;
        const parent = store.get(ru.parent)!;
        const rng = streamFor(ep, 'rollup', ru.childPath.join('_'));
        const bounds = unitBounds(ctx, construct, ru.childPath.join('.'));
        parent.rows.forEach((prow, pi) => {
            const idxs = childrenOf.get(parent.ids[pi]) ?? [];
            const T = toUnits(Number(getPath(prow, ru.parentPath) ?? 0), ctx.decimals);
            const fitted = fitWithinBounds(exactSplit(T, idxs.length, rng, plan.alpha), bounds.min, bounds.max);
            if (!fitted.feasible) throw new GenerationInfeasible(`Rollup ${ru.parent}.${ru.parentPath.join('.')} = Σ ${ru.child}.${ru.childPath.join('.')}: parent ${parent.ids[pi]} cannot split ${fromUnits(T, ctx.decimals)} over ${idxs.length} rows within bounds.`, {});
            idxs.forEach((ri, j) => {
                setPath(rows[ri], ru.childPath, fromUnits(fitted.units[j], ctx.decimals));
                pinned[ri].add(ru.childPath[0]);
            });
        });
        facts.push({ kind: 'rollup', parentTable: ru.parent, parentId: parent.plan.identity.name, parentColumn: ru.parentPath.join('_'), childTable: ep.table, fkColumn: ep.per.fkColumn, childColumn: ru.childPath.join('_'), decimals: ctx.decimals, source: ru.source });
    }

    // --- own invariants: derive equalities, clip bounds, solve products ---------
    for (let i = 0; i < n; i++) {
        const pinnedTop: Row = {};
        for (const f of pinned[i]) pinnedTop[f] = rows[i][f];
        applyValueInvariants(construct, rows[i], ctx, pinnedTop);
    }
    for (const inv of construct.invariants ?? []) {
        const eq = asEquality(parseExpr(inv.expression));
        if (eq && eq.rhs.k === 'bin' && eq.rhs.op === '*' && eq.rhs.left.k === 'path' && eq.rhs.right.k === 'path') {
            const lhs = index.resolve(eq.lhs, construct);
            const a = index.resolve(eq.rhs.left.path, construct);
            const b = index.resolve(eq.rhs.right.path, construct);
            if (lhs?.column && a?.column && b?.column) {
                facts.push({ kind: 'product_equality', table: ep.table, column: lhs.column, factorA: a.column, factorB: b.column, decimals: ctx.decimals, source: `invariant ${ep.name}.${inv.name}` });
            }
        }
    }

    return data;
}

function unitBounds(ctx: GenContext, construct: ConstructModel, path: string): { min?: number; max?: number } {
    const b = ctx.index.effectiveBounds(construct, path, false);
    return {
        min: b.min !== undefined ? Math.ceil(b.min * 10 ** ctx.decimals - 1e-9) : undefined,
        max: b.max !== undefined ? Math.floor(b.max * 10 ** ctx.decimals + 1e-9) : undefined,
    };
}

/** Eligibility from conditional invariants `if <dimension> = X { body }`: a row may take X only if body holds for it. */
function eligibilityFor(ep: EntityPlan, path: string[], ctx: GenContext, store: Map<string, EntityData>): ((row: number, category: string) => boolean) | undefined {
    const rules: { category: string; body: Node; params: string[] }[] = [];
    const rel = path.join('.');
    for (const { inv } of ctx.index.invariantsOf(ep.construct)) {
        const node = parseExpr(inv.expression);
        if (node.k !== 'if' || !node.body || node.condition.k !== 'bin' || node.condition.op !== '=') continue;
        const { left, right } = node.condition;
        const binders = (inv.params ?? []).map(p => p.split(':')[0].trim());
        const strip = (p: string) => {
            const s = p.split('.');
            return binders.includes(s[0]) || s[0] === ep.name || s[0] === lowerFirst(ep.name) ? s.slice(1).join('.') : p;
        };
        let cat: string | undefined;
        if (left.k === 'path' && strip(left.path) === rel && (right.k === 'lit' || right.k === 'path')) cat = right.k === 'lit' ? String(right.value) : right.path;
        else if (right.k === 'path' && strip(right.path) === rel && (left.k === 'lit' || left.k === 'path')) cat = left.k === 'lit' ? String(left.value) : left.path;
        if (cat !== undefined) rules.push({ category: cat, body: node.body, params: inv.params ?? [] });
    }
    if (rules.length === 0) return undefined;
    const data = store.get(ep.name)!;
    return (i, category) => {
        for (const r of rules) {
            if (r.category !== category) continue;
            const v = evaluate(r.body, scopeFor(ep, data, i, ctx, store, r.params), ctx.asOf);
            if (v === false) return false;
        }
        return true;
    };
}

/** A row scope that sees parents through single references, children through per-populations, and invariant params. */
function scopeFor(ep: EntityPlan, data: EntityData, i: number, ctx: GenContext, store: Map<string, EntityData>, params: string[] = []) {
    const row = data.rows[i];
    const parents: Record<string, Row | undefined> = {};
    for (const ref of ep.singleRefs) {
        const p = store.get(ref.target);
        const id = row[ref.column] as string | number | null | undefined;
        if (p && id !== null && id !== undefined) {
            const prow = p.byId.get(id);
            parents[ref.reference?.name ?? ref.fieldName!] = prow;
            if (!(ref.target in parents)) parents[ref.target] = prow;
        }
    }
    if (ep.per) {
        const p = store.get(ep.per.parent);
        const id = row[ep.per.fkColumn] as string | number | undefined;
        if (p && id !== undefined) {
            const prow = p.byId.get(id);
            parents[ep.per.backReference?.name ?? lowerFirst(ep.per.parent)] = prow;
            if (!(ep.per.parent in parents)) parents[ep.per.parent] = prow;
        }
    }
    const children: Record<string, Row[]> = {};
    for (const cr of ctx.index.collectionReferences(ep.construct)) {
        const c = store.get(cr.target);
        if (!c) continue;
        const idxs = c.childrenOf.get(data.ids[i]) ?? [];
        children[cr.name] = idxs.map(k => c.rows[k]);
    }
    const roots: Record<string, unknown> = {};
    for (const p of params) {
        const [name, type] = p.split(':').map(s => s.trim());
        if (!type) continue;
        if (type === ep.name) roots[name] = row;
        else {
            const viaRef = ep.singleRefs.find(r => r.target === type);
            if (viaRef) roots[name] = parents[viaRef.reference?.name ?? viaRef.fieldName!];
            else if (ep.per?.parent === type) roots[name] = parents[ep.per.backReference?.name ?? lowerFirst(ep.per.parent)];
            else {
                const cr = ctx.index.collectionReferences(ep.construct).find(r => r.target === type);
                if (cr) roots[name] = children[cr.name];
            }
        }
    }
    const opts: RowScopeOptions = { entity: ep.name, parents, children, roots };
    return rowScope(row, opts);
}

// ---------------------------------------------------------------------------
// Deferred references: the optional side of a reference cycle, filled once both
// tables exist. When the target points back (Schedule.loanId → Loan), the column
// takes exactly that inverse row, or null when none points here; otherwise a
// random target, null at the usual rate.
// ---------------------------------------------------------------------------

function deferredReferences(plan: Plan, ctx: GenContext, store: Map<string, EntityData>, anchor: Anchor, facts: Fact[]): void {
    for (const ep of plan.order) {
        if (ep.mode === 'given') continue;
        const data = store.get(ep.name)!;
        const pending: { column: string; target: string; required: boolean; tier: Tier; source: string }[] = [];
        for (const r of ep.singleRefs) {
            if (r.deferred) pending.push({ column: r.column, target: r.target, required: r.required, tier: 'hard', source: r.reference ? `${ep.name}.references.${r.reference.name} : ${r.target} ${r.reference.cardinality ?? ''}` : `${ep.name}.fields.${r.fieldName} : ${r.target}` });
        }
        for (const f of ep.inferredFks) {
            if (f.deferred) pending.push({ column: f.column, target: f.parent, required: false, tier: 'advisory', source: `inferred from field name ${ep.name}.${f.column}` });
        }
        for (const p of pending) {
            const target = store.get(p.target);
            if (!target) continue;
            const rng = anchor.stream(ep.name, 'ref', p.column);
            const inverse = inverseColumn(target.plan, ep.name);
            if (inverse) {
                const pointingHere = new Map<string, (string | number)[]>();
                target.rows.forEach((trow, ti) => {
                    const v = trow[inverse.column];
                    if (v === null || v === undefined) return;
                    const k = String(v);
                    if (!pointingHere.has(k)) pointingHere.set(k, []);
                    pointingHere.get(k)!.push(target.ids[ti]);
                });
                for (let i = 0; i < data.rows.length; i++) {
                    const mine = pointingHere.get(String(data.ids[i]));
                    data.rows[i][p.column] = mine && mine.length ? (mine.length === 1 ? mine[0] : rng.pick(mine)) : null;
                }
                facts.push({
                    kind: 'sql',
                    description: `${ep.table}.${p.column} points at a ${p.target} whose ${inverse.column} points back`,
                    sql: `SELECT COUNT(*) FROM "${ep.table}" p JOIN "${p.target}" c ON CAST(p."${p.column}" AS VARCHAR) = CAST(c."${target.plan.identity.name}" AS VARCHAR) WHERE CAST(c."${inverse.column}" AS VARCHAR) <> CAST(p."${ep.identity.name}" AS VARCHAR)`,
                    expected: 0,
                    tier: p.tier === 'hard' && inverse.tier === 'hard' ? 'hard' : 'advisory',
                    source: `${p.source}; inverse ${inverse.source}`,
                });
            } else {
                for (let i = 0; i < data.rows.length; i++) {
                    if (data.rows[i][p.column] !== undefined) continue;
                    data.rows[i][p.column] = target.ids.length && (p.required || !rng.boolean(ctx.nullRate)) ? rng.pick(target.ids) : null;
                }
            }
            facts.push({ kind: 'fk_integrity', table: ep.table, column: p.column, parentTable: p.target, parentColumn: target.plan.identity.name, tier: p.tier, source: `${p.source} (filled after both tables exist)` });
        }
    }
}

/** A column of `target` holding ids of `entity`: its per-parent key, a single reference, or an inferred key. */
function inverseColumn(target: EntityPlan, entity: string): { column: string; tier: Tier; source: string } | undefined {
    if (target.per?.parent === entity) return { column: target.per.fkColumn, tier: 'hard', source: `${target.name} per ${entity}` };
    const ref = target.singleRefs.find(r => r.target === entity && !r.deferred);
    if (ref) return { column: ref.column, tier: 'hard', source: `${target.name}.${ref.reference?.name ?? ref.fieldName}` };
    const fk = target.inferredFks.find(f => f.parent === entity && !f.deferred);
    if (fk) return { column: fk.column, tier: 'advisory', source: `${target.name}.${fk.column} (inferred)` };
    return undefined;
}

// ---------------------------------------------------------------------------
// Derivation pass: equalities that reach parents or children
// ---------------------------------------------------------------------------

function derivationPass(plan: Plan, ctx: GenContext, store: Map<string, EntityData>, facts: Fact[]): void {
    for (const ep of plan.order) {
        const data = store.get(ep.name)!;
        if (ep.mode === 'given') continue;
        for (const { inv } of ctx.index.invariantsOf(ep.construct)) {
            const node = parseExpr(inv.expression);
            const eq = asEquality(node);
            if (!eq) continue;
            const binders = (inv.params ?? []).map(p => p.split(':')[0].trim());
            const lhsSegs = eq.lhs.split('.');
            const lhsRel = binders.includes(lhsSegs[0]) || lhsSegs[0] === ep.name || lhsSegs[0] === lowerFirst(ep.name) ? lhsSegs.slice(1) : lhsSegs;
            const lhsRes = ctx.index.resolve(lhsRel.join('.'), ep.construct);
            if (!lhsRes || lhsRes.viaReference || !lhsRes.column) continue;
            // Skip if an outcome pinned the left-hand side for every row.
            if (data.pinned.length && data.pinned.every(p => p.has(lhsRel[0]))) continue;
            let derived = 0;
            for (let i = 0; i < data.rows.length; i++) {
                if (data.pinned[i].has(lhsRel[0])) continue;
                const v = evaluate(eq.rhs, scopeFor(ep, data, i, ctx, store, inv.params ?? []), ctx.asOf);
                if (v === undefined) continue;
                setPath(data.rows[i], lhsRel, typeof v === 'number' ? Number(v.toFixed(ctx.decimals + 2)) : v);
                derived++;
            }
            if (derived === 0) continue;
            // Fact when the right-hand side is a path through a single reference.
            if (eq.rhs.k === 'path') {
                const segs = eq.rhs.path.split('.');
                const head = binders.includes(segs[0]) ? resolveBinder(ep, inv.params ?? [], segs[0]) : segs[0];
                const ref = ep.singleRefs.find(r => (r.reference?.name ?? r.fieldName) === head) ?? (ep.per && (ep.per.backReference?.name === head || lowerFirst(ep.per.parent) === head) ? { column: ep.per.fkColumn, target: ep.per.parent } : undefined);
                if (ref) {
                    const parent = store.get(ref.target);
                    const pres = parent ? ctx.index.resolve(segs.slice(1).join('.'), parent.plan.construct) : undefined;
                    if (parent && pres?.column) {
                        facts.push({ kind: 'equality_via_parent', table: ep.table, column: lhsRes.column, fkColumn: ref.column, parentTable: ref.target, parentId: parent.plan.identity.name, parentColumn: pres.column, decimals: ctx.decimals, source: `invariant ${ep.name}.${inv.name}` });
                    }
                }
            }
        }
    }
}

function resolveBinder(ep: EntityPlan, params: string[], binder: string): string {
    for (const p of params) {
        const [name, type] = p.split(':').map(s => s.trim());
        if (name !== binder) continue;
        const ref = ep.singleRefs.find(r => r.target === type);
        if (ref) return ref.reference?.name ?? ref.fieldName!;
        if (ep.per?.parent === type) return ep.per.backReference?.name ?? lowerFirst(ep.per.parent);
    }
    return binder;
}

// ---------------------------------------------------------------------------
// Logs: events, commands, transitions
// ---------------------------------------------------------------------------

function materializeLogs(plan: Plan, ctx: GenContext, store: Map<string, EntityData>, anchor: Anchor, events: Row[], commands: Row[], transitions: Row[], facts: Fact[]): void {
    const eventCounts = new Map<string, number>();
    const commandCounts = new Map<string, number>();
    for (const ep of plan.order) {
        const data = store.get(ep.name)!;
        if (!ep.machine) continue;
        const idRng = anchor.stream(ep.name, 'events');
        for (let i = 0; i < data.rows.length; i++) {
            const w = data.walks[i];
            if (!w) continue;
            const id = data.ids[i];
            const scope = w.events.length ? scopeFor(ep, data, i, ctx, store) : undefined;
            for (const s of w.steps) {
                transitions.push({ entity: ep.name, entity_id: String(id), machine: ep.machine.name, from_state: s.from, to_state: s.to, on_label: s.on, at: s.at });
                if (s.command) {
                    commands.push({ id: idRng.uuid(), name: s.command, about: ep.name, about_id: String(id), at: s.at });
                    commandCounts.set(s.command, (commandCounts.get(s.command) ?? 0) + 1);
                }
            }
            for (const e of w.events) {
                const payload: Row = {};
                for (const [field, node] of Object.entries(e.assignments)) {
                    const v = evaluate(node, scope!, e.at);
                    payload[field] = v === undefined ? null : v instanceof Date ? v.toISOString() : v;
                }
                events.push({ id: idRng.uuid(), name: e.name, about: ep.name, about_id: String(id), at: e.at, payload });
                eventCounts.set(e.name, (eventCounts.get(e.name) ?? 0) + 1);
            }
        }
        if (data.walks.some(Boolean)) {
            // the row's state column may store an enum literal that differs from the machine's state name
            const renamed = ep.stateLiteral && Object.entries(ep.stateLiteral).some(([s, l]) => s !== l);
            const stateTail = renamed
                ? `JOIN (VALUES ${Object.entries(ep.stateLiteral!).map(([s, l]) => `(${lit(s)}, ${lit(l)})`).join(', ')}) m("state", "literal") ON m."state" = s.last_state WHERE CAST(t."${ep.stateField}" AS VARCHAR) <> m."literal"`
                : `WHERE CAST(t."${ep.stateField}" AS VARCHAR) <> s.last_state`;
            facts.push({ kind: 'sql', description: `every ${EVENTS} row about ${ep.name} points at an existing row`, sql: `SELECT COUNT(*) FROM "${EVENTS}" e LEFT JOIN "${ep.table}" t ON e."about" = '${ep.name}' AND e."about_id" = CAST(t."${ep.identity.name}" AS VARCHAR) WHERE e."about" = '${ep.name}' AND t."${ep.identity.name}" IS NULL`, expected: 0, tier: 'hard', source: `walk of ${ep.name}.${ep.machine.name}` });
            facts.push({ kind: 'sql', description: `${TRANSITIONS} of ${ep.name} end in the state its row carries`, sql: `SELECT COUNT(*) FROM "${ep.table}" t JOIN (SELECT entity_id, arg_max("to_state", "at") AS last_state FROM "${TRANSITIONS}" WHERE "entity" = '${ep.name}' GROUP BY "entity_id") s ON CAST(t."${ep.identity.name}" AS VARCHAR) = s."entity_id" ${stateTail}`, expected: 0, tier: 'hard', source: `walk of ${ep.name}.${ep.machine.name}` });
        }
    }
    const byTime = (a: Row, b: Row) => (a.at as Date).getTime() - (b.at as Date).getTime() || String(a.about_id ?? a.entity_id).localeCompare(String(b.about_id ?? b.entity_id));
    events.sort(byTime);
    commands.sort(byTime);
    transitions.sort(byTime);
    for (const [name, count] of eventCounts) facts.push({ kind: 'category_count', table: EVENTS, column: 'name', value: name, count, source: `emits ${name} along the walked transitions` });
    for (const [name, count] of commandCounts) facts.push({ kind: 'category_count', table: COMMANDS, column: 'name', value: name, count, source: `command ${name} triggers walked transitions` });
}

// ---------------------------------------------------------------------------
// Structural facts: bounds and enum domains, hard for rejection, advisory for alert
// ---------------------------------------------------------------------------

function structuralFacts(plan: Plan, ctx: GenContext, store: Map<string, EntityData>, facts: Fact[]): void {
    for (const ep of plan.order) {
        const columns = columnsFor(ep, ctx);
        for (const col of columns) {
            if (col.role === 'identity' || col.role === 'fk' || col.role === 'synthetic') continue;
            const rel = col.path.join('.');
            if (col.type === 'int' || col.type === 'decimal') {
                const hard = ctx.index.effectiveBounds(ep.construct, rel, false);
                if (hard.min !== undefined || hard.max !== undefined) facts.push({ kind: 'bounds', table: ep.table, column: col.name, min: hard.min, max: hard.max, tier: 'hard', source: hard.sources.join('; ') });
                const soft = ctx.index.effectiveBounds(ep.construct, rel, true);
                if ((soft.min !== undefined && soft.min !== hard.min) || (soft.max !== undefined && soft.max !== hard.max)) {
                    facts.push({ kind: 'bounds', table: ep.table, column: col.name, min: soft.min, max: soft.max, tier: 'advisory', source: soft.sources.filter(s => !hard.sources.includes(s)).join('; ') });
                }
            }
            const r = ctx.index.resolve(rel, ep.construct);
            if (r && r.leaf.kind === 'enum' && col.role !== 'state') {
                facts.push({ kind: 'allowed_values', table: ep.table, column: col.name, values: ctx.index.enumMembers(r.leaf.name).map(m => ctx.index.enumLiteral(r.leaf.name, m)), source: `enum ${r.leaf.name}` });
            }
            const last = r?.hops[r.hops.length - 1];
            if (last?.field && !last.field.optional && ctx.index.constraintsOf(last.field).required) {
                facts.push({ kind: 'not_null', table: ep.table, column: col.name, source: `${ep.name}.${rel} required` });
            }
        }
        if (ep.clock && !ep.clockSynthetic) facts.push({ kind: 'not_null', table: ep.table, column: ep.clock, source: `clock of ${ep.name}` });
        void store;
    }
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

function columnType(t: TypeInfo): ColumnType {
    if (t.kind === 'enum') return 'string';
    if (t.kind === 'collection' || t.kind === 'map') return 'json';
    if (t.kind !== 'primitive') return 'string';
    switch (t.primitive) {
        case 'int':
        case 'long':
            return 'int';
        case 'decimal':
        case 'double':
        case 'float':
        case 'number':
            return 'decimal';
        case 'boolean':
            return 'boolean';
        case 'uuid':
            return 'uuid';
        case 'date':
            return 'date';
        case 'datetime':
            return 'datetime';
        default:
            return 'string';
    }
}

export function columnsFor(ep: EntityPlan, ctx: GenContext): Column[] {
    const { index } = ctx;
    const cols: Column[] = [];
    const idType = index.typeOf(ep.identity.type);
    cols.push({ name: ep.identity.name, type: columnType(idType), path: [ep.identity.name], nullable: false, role: 'identity' });
    if (ep.per) cols.push({ name: ep.per.fkColumn, type: columnType(index.typeOf(ctx.index.rowSource(ep.per.parent)?.identity?.type ?? 'uuid')), path: [ep.per.fkColumn], nullable: false, role: 'fk' });
    if (ep.per && ep.isValueType) cols.push({ name: 'position', type: 'int', path: ['position'], nullable: false, role: 'synthetic' });
    const refFieldNames = new Set(ep.singleRefs.filter(r => r.fieldName).map(r => r.fieldName!));
    const addFields = (owner: ConstructModel, prefix: string[], depth: number) => {
        for (const f of owner.fields ?? []) {
            if (prefix.length === 0 && refFieldNames.has(f.name)) continue;
            const t = index.typeOf(f.type);
            const path = [...prefix, f.name];
            if (t.kind === 'value' && depth < 4) {
                const vt = index.values.get(t.name);
                if (vt) addFields(vt, path, depth + 1);
                continue;
            }
            if (t.kind === 'collection' && t.element && (t.element.kind === 'value' || t.element.kind === 'entity')) continue;
            if (t.kind === 'entity') continue;
            const c = index.constraintsOf(f);
            const role: Column['role'] = prefix.length === 0 && f.name === ep.stateField ? 'state' : prefix.length === 0 && f.name === ep.clock ? 'clock' : 'field';
            cols.push({ name: path.join('_'), type: columnType(t), path, nullable: !!c.optional && !c.required, role });
        }
    };
    addFields(ep.construct, [], 0);
    for (const r of ep.singleRefs) {
        if (ep.per && r.column === ep.per.fkColumn) continue;
        const target = index.rowSource(r.target);
        cols.push({ name: r.column, type: columnType(index.typeOf(target?.identity?.type ?? 'uuid')), path: [r.column], nullable: !r.required, role: 'fk' });
    }
    if (ep.stateSynthetic && ep.stateField) cols.push({ name: ep.stateField, type: 'string', path: [ep.stateField], nullable: false, role: 'state' });
    if (ep.clockSynthetic && ep.clock) cols.push({ name: ep.clock, type: 'datetime', path: [ep.clock], nullable: false, role: 'clock' });
    return cols;
}

function buildTable(ep: EntityPlan, ctx: GenContext, data: EntityData): Table {
    const columns = columnsFor(ep, ctx);
    const rows = data.rows.map(r => {
        const flat: Row = {};
        for (const c of columns) {
            const v = getPath(r, c.path);
            flat[c.name] = v === undefined ? null : v;
        }
        return flat;
    });
    return { name: ep.table, entity: ep.name, columns, rows };
}

function logTable(name: string, spec: string[], rows: Row[]): Table {
    const columns: Column[] = spec.map(s => {
        const [n, t] = s.split(':') as [string, ColumnType];
        return { name: n, type: t, path: [n], nullable: t === 'json' };
    });
    const names = columns.map(c => c.name);
    const out: Row[] = new Array(rows.length);
    for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const o: Row = {};
        for (const n of names) {
            const v = r[n];
            o[n] = v === undefined ? null : v;
        }
        out[i] = o;
    }
    return { name, columns, rows: out };
}

export { GenerationInfeasible };
export type { FieldModel };

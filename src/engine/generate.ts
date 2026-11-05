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
import type { Distribution, Scenario } from '../scenario/model.js';
import { Anchor } from '../rng/anchor.js';
import { digest } from '../rng/hash.js';
import type { Stream } from '../rng/stream.js';
import { check, assertFeasible, summarize } from '../check/index.js';
import type { Conflict } from '../check/conflicts.js';
import { assignCategories, assignWithin, exactSplit, fitWithinBounds, fromUnits, largestRemainder, toUnits, GenerationInfeasible, type SplitShape } from './apportion.js';
import { periodKey, periodRange, clampDate, sqlPeriodExpr } from './periods.js';
import { evalPredicate, renderPredicate, type Predicate } from '../scenario/predicate.js';
import { evaluate, getPath, rowScope, setPath, type RowScopeOptions } from './eval.js';
import { genField, genValue, applyValueInvariants, ruleAt, type FieldSite, type GenContext } from './values.js';
import { Vocabulary, type Persona } from '../vocab/index.js';
import { applyPath, managedFields, stepEffect, walk, type WalkResult } from './walk.js';
import type { EntityPlan, PeriodPlan, Plan } from './plan.js';
import type { WalkSpec } from './coupling.js';
import { managedOf, rulesFor, type Conjunct } from './conditions.js';
import { parseCron, occurrences as cronOccurrences } from './cron.js';
import { causalFacts } from './causalfacts.js';
import type { Scope } from './eval.js';
import { CREATING, enumerateOptions, holds, interleavingHolds, pathKey, rowSnaps, type Option, type Snap } from './joint.js';
import { Stn, naturalPick } from './stn.js';
import { REJECTIONS, violationsSql } from './condsql.js';
import { REJECTION_COLUMNS, rejectionProbes } from './rejections.js';
import { invariantHolds, pinValue, repairRow } from './repair.js';
import { invariantFacts } from './invfacts.js';
import { FollowTarget, Precedence } from './precedence.js';
import { codeFieldOf, givenFacts } from './givens.js';
import { plausibilityFacts } from './plausibility.js';
import type { TransitionModel } from '../domain/model.js';
import type { Fact, Tier } from './facts.js';
import { patternGenerator, RegexUnsupported } from '../kinds/regex.js';
import { CHECKED_KINDS, type CheckedKind } from '../verify/checksql.js';
import type { Column, ColumnType, Dataset, Table } from '../emit/dataset.js';
import { coerceCell } from '../emit/csv.js';
import { manifestColumn, quoteIdent, quoteLiteral as lit, type ManifestColumn } from '../emit/dataset.js';
import { MANIFEST_SCHEMA_ID } from '../emit/formats.js';
import { columnsFor } from './columns.js';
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
    /** Given rows: the columns the given supplied. */
    supplied?: Set<string>;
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
    const ctx: GenContext = { index, horizon: plan.horizon, asOf: plan.asOf, nullRate: plan.nullRate, decimals: plan.decimals, vocabulary: plan.vocabulary ?? Vocabulary.resolve(), words: plan.words, hints: plan.hints, rules: plan.rules, grammars: plan.grammars, typed: plan.typed };
    const facts: Fact[] = [];
    const warnings: Conflict[] = report.conflicts.filter(c => c.severity === 'warning');
    const store = new Map<string, EntityData>();
    const eventRows: Row[] = [];
    const commandRows: Row[] = [];
    const transitionRows: Row[] = [];

    const streamFor = (ep: EntityPlan, ...labels: (string | number)[]) => anchor.stream(ep.name, ...labels);
    ctx.instances = enumInstances(plan, ctx, anchor);

    for (const ep of plan.order) {
        const data = generateEntity(ep, plan, ctx, store, streamFor, facts);
        store.set(ep.name, data);
    }
    for (const ep of plan.order) if (ep.supplied) givenFacts(ep, index, store.get(ep.name)!.rows, facts);
    deferredReferences(plan, ctx, store, anchor, facts);
    derivationPass(plan, ctx, store, facts);
    materializeLogs(plan, ctx, store, anchor, eventRows, commandRows, transitionRows, facts);
    structuralFacts(plan, ctx, store, facts);
    conditionFacts(plan, ctx, store, facts);
    invariantFacts(plan, ctx, facts);
    const rejectionRows = rejectionProbes(plan, ctx, store, anchor, plan.rejections, facts);
    const stepsOf = new Map<string, number>();
    for (const t of transitionRows) if (t.from_state !== '[*]') stepsOf.set(t.entity as string, (stepsOf.get(t.entity as string) ?? 0) + 1);
    plausibilityFacts(plan, index, new Map([...store].map(([name, d]) => [name, { plan: d.plan, rows: d.rows.length }])), stepsOf, facts, ctx.expected);

    const tables: Table[] = [];
    for (const ep of plan.order) tables.push(buildTable(ep, ctx, store.get(ep.name)!));
    tables.push(logTable(EVENTS, ['id:uuid', 'name:string', 'about:string?', 'about_id:string?', 'at:datetime', 'payload:json', 'caused_by:uuid?'], eventRows));
    tables.push(logTable(COMMANDS, ['id:uuid', 'name:string', 'about:string?', 'about_id:string?', 'at:datetime', 'caused_by:uuid?'], commandRows));
    tables.push(logTable(TRANSITIONS, ['entity:string', 'entity_id:string', 'machine:string', 'from_state:string', 'to_state:string', 'on_label:string', 'at:datetime'], transitionRows));
    tables.push(logTable(REJECTIONS, REJECTION_COLUMNS, rejectionRows));

    const summary = summarize(plan, scenario);
    summary.seed = String(seed);
    // the members an enum or a machine allows, for a reader of the manifest (and the advisory report's coverage)
    const allowed = new Map<string, string[]>();
    for (const f of facts) if (f.kind === 'allowed_values') allowed.set(`${f.table}.${f.column}`, f.values);
    return {
        tables,
        facts,
        warnings,
        plan: summary,
        manifest: {
            $schema: MANIFEST_SCHEMA_ID,
            tool: 'specy-synthy',
            version: VERSION,
            seed: String(seed),
            scenarioDigest: digest(JSON.stringify(scenario)),
            domainDigest: digest(JSON.stringify(index.model)),
            asOf: plan.asOf.toISOString(),
            horizon: { from: plan.horizon.from.toISOString(), to: plan.horizon.to.toISOString() },
            tables: tables.map(t => ({ name: t.name, entity: t.entity, rows: t.rows.length, columns: t.columns.map(c => withValues(manifestColumn(c), allowed.get(`${t.name}.${c.name}`))) })),
            facts: facts.length,
        },
    };
}

const withValues = (c: ManifestColumn, values: string[] | undefined): ManifestColumn => (values ? { ...c, values } : c);

// ---------------------------------------------------------------------------
// Instances of `enum X of ValueType`
// ---------------------------------------------------------------------------

/**
 * A field typed by a value type that an enum enumerates (`currency : Currency`
 * with `enum Currencies of Currency`) holds one of the enum's values, never an
 * invented one: the given instances, or one per member whose code is the member
 * and whose other fields are generated once, from a stream of their own.
 */
function enumInstances(plan: Plan, ctx: GenContext, anchor: Anchor): Map<string, Row[]> {
    const out = new Map<string, Row[]>();
    for (const [vtName, t] of plan.instances) out.set(vtName, t.rows.map(r => r.value));
    for (const e of ctx.index.enums.values()) {
        const vtName = e.valueType as string | undefined;
        if (!vtName || out.has(vtName)) continue;
        const vt = ctx.index.values.get(vtName);
        const code = vt ? codeFieldOf(ctx.index, vt) : undefined;
        if (!vt || !code) continue;
        out.set(vtName, ctx.index.enumMembers(e.name).map(m => genValue(vt, anchor.stream('instance', e.name, m), ctx, { [code]: ctx.index.enumLiteral(e.name, m) })));
    }
    return out;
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
            const need = childrenNeeded(plan, ep, parent, pi);
            kMin = Math.max(kMin, need.min);
            if (need.none) kMax = 0;
            if (kMin > kMax) {
                throw new GenerationInfeasible(need.none
                    ? `${ep.per!.parent} ${parent.ids[pi]} walked ${need.walked}; no ${ep.name} walk can follow it, yet ${ep.name} per ${ep.per!.parent} needs at least ${kMin}.`
                    : `${ep.name} per ${ep.per!.parent}: parent ${parent.ids[pi]} needs at least ${kMin} ${ep.name} but at most ${kMax} fit.`, { parent: parent.ids[pi], min: kMin, max: kMax });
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
    const given = ep.mode === 'given' ? ep.givenRows ?? [] : undefined;
    if (given) n = given.length;
    facts.push({ kind: 'row_count', table: ep.table, count: n, source: given ? `givens: ${ep.name} (${ep.givenOrigin}, ${n} rows)` : ep.mode === 'per' ? `populations: ${ep.name} per ${ep.per?.parent} (sum of parts)` : `populations: ${ep.name}.count = ${n}` });

    // --- identities ------------------------------------------------------------
    const idRng = streamFor(ep, 'identity');
    const ids: (string | number)[] = [];
    const idType = index.typeOf(ep.identity.type);
    const givenIds = given && ep.supplied?.has(ep.identity.name);
    for (let i = 0; i < n; i++) {
        if (givenIds) ids.push(given![i][ep.identity.name] as string | number);
        else if (idType.kind === 'primitive' && (idType.primitive === 'int' || idType.primitive === 'long')) ids.push(i + 1);
        else if (idType.kind === 'primitive' && idType.primitive === 'uuid') ids.push(idRng.uuid());
        else ids.push(`${construct.name.replace(/[a-z]/g, '').slice(0, 3) || construct.name.slice(0, 3).toUpperCase()}-${String(i + 1).padStart(6, '0')}`);
    }
    const rows: Row[] = ids.map(id => ({ [ep.identity.name]: id }));
    const byId = new Map<string | number, Row>();
    ids.forEach((id, i) => byId.set(id, rows[i]));
    for (let i = 0; i < n; i++) pinned.push(new Set([ep.identity.name]));
    // given rows: what the file supplies is fixed; the rest is generated around it
    if (given) {
        for (let i = 0; i < n; i++) {
            for (const [k, v] of Object.entries(given[i])) {
                rows[i][k] = v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v) ? structuredClone(v) : v;
                pinned[i].add(k);
            }
        }
    }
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
    } else if (given && ep.clock && ep.supplied?.has(ep.clock)) {
        // the given dates its rows
        for (let i = 0; i < n; i++) {
            const v = rows[i][ep.clock];
            startAt[i] = v instanceof Date ? v : undefined;
        }
    } else if (ep.clock || ep.machine) {
        const lo = (ep.since ?? plan.horizon.from).getTime();
        const hi = Math.min(plan.horizon.to.getTime(), plan.asOf.getTime() - 60_000);
        for (let i = 0; i < n; i++) startAt[i] = new Date(Math.floor((lo + clockRng.uniform() * Math.max(1000, hi - lo)) / 1000) * 1000);
    }
    // --- other time axes: fields the walk does not set, placed in their declared periods
    for (const axis of ep.axes) {
        const keys: string[] = [];
        for (const k of axis.keys) for (let j = 0; j < (axis.counts[k] ?? 0); j++) keys.push(k);
        const assigned = streamFor(ep, 'period', axis.by).shuffle(keys);
        const rng = streamFor(ep, 'axis', axis.by);
        const field = index.resolve(axis.by, construct);
        const isDate = field?.leaf.kind === 'primitive' && field.leaf.primitive === 'date';
        const segs = axis.by.split('.');
        for (let i = 0; i < n; i++) {
            const key = assigned[i];
            if (key === undefined) continue;
            const range = periodRange(key, axis.period);
            const lo = Math.max(range.start.getTime(), plan.horizon.from.getTime());
            const hi = Math.min(range.end.getTime(), plan.horizon.to.getTime());
            const d = new Date(Math.floor((lo + rng.uniform() * Math.max(0, hi - lo - 1000)) / 1000) * 1000);
            setPath(rows[i], segs, isDate ? new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())) : d);
            pinned[i].add(segs[0]);
            ((rows[i].__axes ??= {}) as Record<string, string>)[axis.by] = key;
        }
    }
    // the period a row falls in on an axis: its own, or its parent's on the parent's field
    const parentData = ep.per ? store.get(ep.per.parent) : undefined;
    const parentId = parentData?.plan.identity.name ?? 'id';
    const keyOn = (axis: PeriodPlan, i: number): string | undefined => {
        if (axis.source === 'own') return axis.clock ? (rows[i].__period as string | undefined) : (rows[i].__axes as Record<string, string> | undefined)?.[axis.by];
        const prow = parentData?.byId.get(parentIds[i]!);
        const v = prow ? getPath(prow, axis.by.split('.')) : undefined;
        return v instanceof Date ? periodKey(v, axis.period) : undefined;
    };
    const groupBy = (axis: PeriodPlan) => {
        const byKey = new Map<string, number[]>();
        for (let i = 0; i < n; i++) {
            const k = keyOn(axis, i);
            if (k === undefined) continue;
            if (!byKey.has(k)) byKey.set(k, []);
            byKey.get(k)!.push(i);
        }
        return byKey;
    };
    const placeClock = () => {
        if (!ep.clock) return;
        const clockField = index.fieldOf(construct, ep.clock);
        const isDate = clockField ? index.typeOf(clockField.type).primitive === 'date' : false;
        for (let i = 0; i < n; i++) {
            if (!startAt[i] || (given && ep.supplied?.has(ep.clock))) continue;
            rows[i][ep.clock] = isDate ? new Date(Date.UTC(startAt[i]!.getUTCFullYear(), startAt[i]!.getUTCMonth(), startAt[i]!.getUTCDate())) : startAt[i];
            pinned[i].add(ep.clock);
        }
    };
    placeClock();

    // --- state machine walks ----------------------------------------------------
    const walks: (WalkResult | undefined)[] = new Array(n).fill(undefined);
    const walkPinned: (Map<string, unknown> | undefined)[] = new Array(n).fill(undefined);
    if (ep.machine && n > 0 && !given) {
        const machine = ep.machine;
        const spec = plan.coupling.walks.get(ep.name)!;
        const stateCol = ep.stateField!;
        const literal = (state: string) => ep.stateLiteral?.[state] ?? state;
        const walkRng = streamFor(ep, 'walk');
        if (spec.asChild || spec.options) {
            const { counts } = walkConstrained(ep, spec, plan, ctx, store, { rows, ids, parentIds, startAt, walks }, streamFor, walkRng);
            const why = spec.asChild ? `walks of ${ep.name}.${machine.name}, each following its ${ep.per!.parent}` : `walks of ${ep.name}.${machine.name} under the reactions and deadlines that drive it`;
            for (const [state, count] of Object.entries(counts)) {
                facts.push({ kind: 'category_count', table: ep.table, column: stateCol, value: literal(state), count, source: ep.mix ? `outcomes: mix ${ep.name}.${machine.name}` : why, satisfies: ep.mix?.satisfies });
            }
            facts.push({ kind: 'allowed_values', table: ep.table, column: stateCol, values: [...machine.states.keys()].map(literal), source: `${ep.name}.states.${machine.name}` });
            placeClock();
        } else {
            const reach = [...machine.states.keys()].filter(s => (spec.paths.get(s) ?? []).length > 0);
            const mixValues = ep.mix?.values ?? Object.fromEntries(reach.map(s => [s, 1 / reach.length]));
            const { assignment, counts } = assignCategories(n, mixValues, streamFor(ep, 'mix'));
            for (const [state, count] of Object.entries(counts)) {
                facts.push({ kind: 'category_count', table: ep.table, column: stateCol, value: literal(state), count, source: ep.mix ? `outcomes: mix ${ep.name}.${machine.name}` : `uniform mix over reachable states of ${ep.name}.${machine.name}`, satisfies: ep.mix?.satisfies });
            }
            facts.push({ kind: 'allowed_values', table: ep.table, column: stateCol, values: [...machine.states.keys()].map(literal), source: `${ep.name}.states.${machine.name}` });
            const caused = new Map<string, typeof spec.all>();
            for (const [state, list] of spec.paths) {
                const preferred = list.filter(p => !spec.uncaused.has(p.key));
                caused.set(state, preferred.length ? preferred : list);
            }
            for (let i = 0; i < n; i++) {
                const options = caused.get(assignment[i]) ?? [];
                if (options.length === 0) continue;
                const path = walkRng.pick(options).path;
                const start = startAt[i] ?? plan.horizon.from;
                walks[i] = walk(construct, index, path, start, plan.asOf, walkRng, { dwellMs: t => plan.dwellMs(ep.name, t.from, t.to), gapSeconds: spec.gap, tailSeconds: spec.tail });
            }
        }
        const tsFields = new Set<string>();
        for (let i = 0; i < n; i++) {
            const res = walks[i];
            if (!res) continue;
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
        // fields a walked transition's precondition reads, generated here so that it holds
        const pinRng = (field: string) => streamFor(ep, 'pin', field);
        const pinStreams = new Map<string, Stream>();
        for (let i = 0; i < n; i++) {
            const res = walks[i];
            if (!res) continue;
            for (const step of res.steps) {
                for (const rule of rulesFor(spec.rules, step.transition)) {
                    for (const c of rule.conjuncts) {
                        if (c.support !== 'pin') continue;
                        for (const pin of c.pins ?? []) {
                            const key = pin.segments.join('.');
                            let rng = pinStreams.get(key);
                            if (!rng) pinStreams.set(key, (rng = pinRng(key)));
                            const v = pinValue(ep, pin, rng, ctx, walkPinned[i]?.get(key));
                            setPath(rows[i], pin.segments, v);
                            pinned[i].add(pin.segments[0]);
                            (walkPinned[i] ??= new Map()).set(key, v);
                        }
                    }
                }
            }
        }
    }

    // --- pinned numeric outcomes -----------------------------------------------
    // a distribution hint on a pinned measure shapes how its exact sum is split
    function shapeOf(owner: EntityPlan, path: string[]): SplitShape | undefined {
        const d = ctx.hints?.get(`${owner.name}.${path.join('.')}`);
        return d && d.shape !== 'among' ? (d as SplitShape) : undefined;
    }
    for (const curve of ep.curves) {
        const rng = streamFor(ep, 'curve', curve.column);
        const byKey = groupBy(curve.axis);
        let totalUnits = 0;
        for (const key of Object.keys(curve.outcome.values)) {
            const idxs = byKey.get(key) ?? [];
            const T = toUnits(curve.outcome.values[key], ctx.decimals);
            totalUnits += T;
            const split = exactSplit(T, idxs.length, rng, curve.alpha, shapeOf(ep, curve.path));
            const fitted = fitWithinBounds(split, curve.minUnits, curve.maxUnits);
            if (!fitted.feasible) {
                throw new GenerationInfeasible(`Curve ${curve.outcome.measure} period ${key}: ${idxs.length} rows cannot carry ${curve.outcome.values[key]} within bounds.`, { key, rows: idxs.length, value: curve.outcome.values[key] });
            }
            idxs.forEach((ri, j) => {
                setPath(rows[ri], curve.path, fromUnits(fitted.units[j], ctx.decimals));
                pinned[ri].add(curve.path[0]);
            });
            const source = `outcomes: curve ${curve.outcome.measure} by ${curve.outcome.by} [${key}] = ${curve.outcome.values[key]}`;
            if (curve.axis.source === 'own') facts.push({ kind: 'curve_period', table: ep.table, column: curve.column, byColumn: curve.axis.byColumn, period: curve.axis.period, key, units: T, decimals: ctx.decimals, source, satisfies: curve.outcome.satisfies });
            else facts.push({ kind: 'sql', description: `SUM(${ep.table}.${curve.column}) for ${curve.axis.period} ${key} of ${curve.axis.parent}.${curve.axis.by} = ${curve.outcome.values[key]}`, sql: `SELECT COALESCE(CAST(ROUND(SUM(c.${quoteIdent(curve.column)}) * POWER(10, ${ctx.decimals})) AS BIGINT), 0) FROM ${quoteIdent(ep.table)} c ${parentJoin(ep, parentId)} WHERE ${sqlPeriodExpr(`p.${quoteIdent(curve.axis.byColumn)}`, curve.axis.period)} = ${lit(key)}`, expected: T, tier: 'hard', source, satisfies: curve.outcome.satisfies });
            // `over n rows`: the period holds exactly the rows declared
            const declared = curve.outcome.counts?.[key];
            if (declared !== undefined && curve.axis.source === 'own') {
                facts.push({ kind: 'sql', description: `${ep.table} has ${declared} rows in ${curve.axis.period} ${key} of ${curve.axis.byColumn}`, sql: `SELECT COUNT(*) FROM ${quoteIdent(ep.table)} WHERE ${sqlPeriodExpr(quoteIdent(curve.axis.byColumn), curve.axis.period)} = ${lit(key)}`, expected: declared, tier: 'hard', source: `outcomes: curve ${curve.outcome.measure} by ${curve.outcome.by} [${key}] over ${declared} rows`, satisfies: curve.outcome.satisfies });
            }
        }
        if (curve.axis.source === 'own') facts.push({ kind: 'curve_total', table: ep.table, column: curve.column, units: totalUnits, decimals: ctx.decimals, source: `outcomes: curve ${curve.outcome.measure} (sum of periods)`, satisfies: curve.outcome.satisfies });
    }
    for (const total of ep.totals) {
        const rng = streamFor(ep, 'total', total.column);
        const T = toUnits(total.outcome.value, ctx.decimals);
        const fitted = fitWithinBounds(exactSplit(T, n, rng, total.alpha, shapeOf(ep, total.path)), total.minUnits, total.maxUnits);
        if (!fitted.feasible) throw new GenerationInfeasible(`Total ${total.outcome.measure}: ${n} rows cannot carry ${total.outcome.value} within bounds.`, {});
        rows.forEach((r, i) => {
            setPath(r, total.path, fromUnits(fitted.units[i], ctx.decimals));
            pinned[i].add(total.path[0]);
        });
        facts.push({ kind: 'curve_total', table: ep.table, column: total.column, units: T, decimals: ctx.decimals, source: `outcomes: total ${total.outcome.measure} = ${total.outcome.value}`, satisfies: total.outcome.satisfies });
    }

    const data: EntityData = { plan: ep, rows, ids, byId, parentIds, childrenOf, startAt, walks, pinned, supplied: ep.supplied ? new Set(ep.supplied.keys()) : undefined };
    store.set(ep.name, data); // visible to scopes below

    // shares given another column come after the shares that set it
    for (const share of [...ep.shares.filter(x => !x.given), ...ep.shares.filter(x => x.given)]) {
        const rng = streamFor(ep, 'share', share.column);
        const fromInvariants = eligibilityFor(ep, share.path, ctx, store);
        const key = share.path.join('.');
        const pinnedHere = walkPinned.some(m => m?.has(key));
        const eligible = pinnedHere || fromInvariants
            ? (i: number, cat: string) => {
                  const v = walkPinned[i]?.get(key);
                  if (v !== undefined && String(v) !== cat) return false;
                  return fromInvariants ? fromInvariants(i, cat) : true;
              }
            : undefined;
        if (share.given) {
            const g = share.given;
            for (const [group, split] of Object.entries(g.groups)) {
                const members = rows.map((_, i) => i).filter(i => String(getPath(rows[i], g.path)) === String(g.literalOf[group]));
                const { assignment, counts } = assignCategories(members.length, split, rng, eligible ? (j: number, cat: string) => eligible(members[j], cat) : undefined);
                members.forEach((ri, j) => {
                    setPath(rows[ri], share.path, share.isBoolean ? assignment[j] === 'true' : assignment[j]);
                    pinned[ri].add(share.path[0]);
                });
                for (const [cat, count] of Object.entries(counts)) {
                    const value = share.isBoolean ? cat === 'true' : cat;
                    facts.push({ kind: 'sql', description: `${ep.table}.${share.column} = ${cat} on ${count} of the rows where ${g.path.join('.')} = ${group}`, sql: `SELECT COUNT(*) FROM ${quoteIdent(ep.table)} WHERE ${quoteIdent(share.column)} IS NOT DISTINCT FROM ${lit(value)} AND CAST(${quoteIdent(g.column)} AS VARCHAR) = ${lit(String(g.literalOf[group]))}`, expected: count, tier: 'hard', source: `outcomes: share ${share.outcome.dimension} given ${share.outcome.given}["${group}"]["${cat}"] = ${split[cat]}`, satisfies: share.outcome.satisfies });
                }
            }
            continue;
        }
        const values = share.outcome.values as Record<string, number>;
        const { assignment, counts } = assignCategories(n, values, rng, eligible);
        rows.forEach((r, i) => {
            setPath(r, share.path, share.isBoolean ? assignment[i] === 'true' : assignment[i]);
            pinned[i].add(share.path[0]);
        });
        for (const [cat, count] of Object.entries(counts)) {
            facts.push({ kind: 'category_count', table: ep.table, column: share.column, value: share.isBoolean ? cat === 'true' : cat, count, source: `outcomes: share ${share.outcome.dimension}["${cat}"] = ${values[cat]}`, satisfies: share.outcome.satisfies });
        }
    }
    for (const rate of ep.rates) {
        const rng = streamFor(ep, 'rate', rate.column);
        const vals = rate.outcome.values;
        const groups: { key: string; idxs: number[]; rate: number }[] = [];
        if (typeof vals === 'number') groups.push({ key: '*', idxs: rows.map((_, i) => i), rate: vals });
        else {
            const byKey = groupBy(rate.axis!);
            for (const key of Object.keys(vals)) groups.push({ key, idxs: byKey.get(key) ?? [], rate: vals[key] });
        }
        if (rate.compound) {
            compoundRate(ep, rate, groups, rows, rng, pinned, walkPinned, facts, ctx, parentId);
            continue;
        }
        const rateKey = rate.path.join('.');
        for (const g of groups) {
            const [yes] = largestRemainder(g.idxs.length, [g.rate, 1 - g.rate]);
            const shuffled = rng.shuffle(g.idxs);
            // rows a walked precondition pinned go first or last, the rest keep their shuffled order
            const forced = (ri: number) => {
                const v = walkPinned[ri]?.get(rateKey);
                return v === undefined ? 0 : String(v) === String(rate.trueValue) ? -1 : 1;
            };
            const order = shuffled.some(ri => forced(ri) !== 0) ? [...shuffled].sort((a, b) => forced(a) - forced(b)) : shuffled;
            const mustYes = order.filter(ri => forced(ri) < 0).length;
            const mustNo = order.filter(ri => forced(ri) > 0).length;
            if (mustYes > yes || mustNo > order.length - yes) {
                throw new GenerationInfeasible(`Rate ${rate.outcome.predicate}${g.key === '*' ? '' : ` [${g.key}]`}: ${yes} rows must satisfy it, but walked preconditions force ${mustYes} to and ${mustNo} not to.`, { yes, mustYes, mustNo });
            }
            order.forEach((ri, j) => {
                const pinnedValue = walkPinned[ri]?.get(rateKey);
                const v = pinnedValue !== undefined ? pinnedValue : j < yes ? rate.trueValue : rate.otherValues.length === 1 ? rate.otherValues[0] : rng.pick(rate.otherValues);
                setPath(rows[ri], rate.path, v);
                pinned[ri].add(rate.path[0]);
            });
            if (g.key === '*') facts.push({ kind: 'category_count', table: ep.table, column: rate.column, value: rate.trueValue, count: yes, source: `outcomes: rate ${rate.outcome.predicate} = ${g.rate}`, satisfies: rate.outcome.satisfies });
            else if (rate.axis!.source === 'own') facts.push({ kind: 'category_count_period', table: ep.table, column: rate.column, value: rate.trueValue, byColumn: rate.axis!.byColumn, period: rate.axis!.period, key: g.key, count: yes, source: `outcomes: rate ${rate.outcome.predicate} [${g.key}] = ${g.rate}`, satisfies: rate.outcome.satisfies });
            else facts.push({ kind: 'sql', description: `${ep.table}.${rate.column} = ${String(rate.trueValue)} on ${yes} rows in ${rate.axis!.period} ${g.key} of ${rate.axis!.parent}.${rate.axis!.by}`, sql: `SELECT COUNT(*) FROM ${quoteIdent(ep.table)} c ${parentJoin(ep, parentId)} WHERE c.${quoteIdent(rate.column)} IS NOT DISTINCT FROM ${lit(rate.trueValue)} AND ${sqlPeriodExpr(`p.${quoteIdent(rate.axis!.byColumn)}`, rate.axis!.period)} = ${lit(g.key)}`, expected: yes, tier: 'hard', source: `outcomes: rate ${rate.outcome.predicate} [${g.key}] = ${g.rate}`, satisfies: rate.outcome.satisfies });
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
    // one person and place per row, drawn from its own stream the first time a field needs it
    const vocabulary = ctx.vocabulary!;
    const personas = new Map<number, Persona>();
    const personaOf = (i: number) => {
        let p = personas.get(i);
        if (!p) personas.set(i, (p = vocabulary.persona(streamFor(ep, 'persona', i))));
        return p;
    };
    // a conditional rule or a grammar's `by` reads the row as drawn so far, or its per parent's row
    let parentRowById: Map<string | number, Row> | undefined;
    const parentRowOf = (i: number): Row | undefined => {
        if (!ep.per) return undefined;
        if (!parentRowById) {
            const parent = store.get(ep.per.parent)!;
            parentRowById = new Map(parent.ids.map((id, k) => [id, parent.rows[k]]));
        }
        const id = parentIds[i];
        return id === undefined ? undefined : parentRowById.get(id);
    };
    // a late field reads the rows the references chose: the target's row by the id in the reference's column
    const refByName = new Map(ep.singleRefs.map(r => [r.reference?.name ?? r.fieldName ?? r.column, r]));
    const linkedRowOf = (i: number, reference: string): Row | undefined => {
        const ref = refByName.get(reference);
        const id = ref ? rows[i][ref.column] : undefined;
        return id === null || id === undefined ? undefined : store.get(ref!.target)?.byId.get(id as string | number);
    };
    // the parent's references were chosen with the parent: a condition may read through them from the start
    const parentRefByName = ep.per ? new Map(store.get(ep.per.parent)!.plan.singleRefs.map(r => [r.reference?.name ?? r.fieldName ?? r.column, r])) : undefined;
    const parentLinkedRowOf = (i: number, reference: string): Row | undefined => {
        const ref = parentRefByName?.get(reference);
        const prow = ref ? parentRowOf(i) : undefined;
        const id = prow ? prow[ref!.column] : undefined;
        return id === null || id === undefined ? undefined : store.get(ref!.target)?.byId.get(id as string | number);
    };
    const siteOf = (i: number, prefix: string[] = []): FieldSite => ({ entity: ep.name, prefix, persona: () => personaOf(i), defaults: !!given, row: () => rows[i], parent: () => parentRowOf(i), linked: name => linkedRowOf(i, name), parentLinked: name => parentLinkedRowOf(i, name) });
    // the model wins over the scenario's rules: a walked precondition that pins a field, an invariant the repair
    // pass makes hold. The certificate is told on how many rows each ruled field took the model's value instead.
    const ruleFields = [...(ctx.rules?.keys() ?? [])].filter(p => p.startsWith(`${ep.name}.`)).map(path => ({ path, key: path.slice(ep.name.length + 1), segments: path.slice(ep.name.length + 1).split('.') }));
    const overridden = new Map<string, number>();
    for (const f of ruleFields) overridden.set(f.path, walkPinned.filter(m => m?.has(f.key)).length);
    // the fields in the order the scenario's rules need: a field after the ones its rules read (declaration order otherwise)
    const order = plan.fieldOrder.get(ep.name);
    const fields = order ? order.map(name => (construct.fields ?? []).find(f => f.name === name)!).filter(Boolean) : construct.fields ?? [];
    // late fields read through a reference, or are copied through one: drawn after the references are chosen
    const late = plan.lateFields.get(ep.name);
    const drawnHere = (field: FieldModel): boolean => {
        if (refFieldNames.has(field.name) || inferred.has(field.name)) return false;
        const t = index.typeOf(field.type);
        return !(t.kind === 'collection' && t.element && (t.element.kind === 'value' || t.element.kind === 'entity'));
    };
    /** One column, every row: from the field's own stream, around what is pinned, distinct when unique; the unique fact. */
    const drawColumn = (field: FieldModel) => {
        const t = index.typeOf(field.type);
        const rng = fieldRng(field.name);
        const c = index.constraintsOf(field);
        // the copies into this field (a late field only); the referenced value they would take on a row
        const copyPaths = late?.has(field.name) ? ruleFields.filter(f => f.segments[0] === field.name && [...ctx.rules!.get(f.path)!.when, ctx.rules!.get(f.path)!.default].some(r => r?.copy)) : [];
        const copiedValue = (i: number, f: (typeof copyPaths)[number]): unknown => {
            const copy = ruleAt(ctx, siteOf(i, f.segments.slice(0, -1)), f.segments[f.segments.length - 1])?.copy;
            const linked = copy ? linkedRowOf(i, copy.via.reference) : undefined;
            const v = linked ? getPath(linked, copy!.segments) : undefined;
            return v === null ? undefined : v;
        };
        // a row that keeps the model's value: the copies it would have taken are counted for the certificate
        const keepsModel = (i: number) => {
            for (const f of copyPaths) if (!walkPinned[i]?.has(f.key) && copiedValue(i, f) !== undefined) overridden.set(f.path, (overridden.get(f.path) ?? 0) + 1);
        };
        for (let i = 0; i < n; i++) {
            const existing = rows[i][field.name];
            if (t.kind === 'value' && existing !== null && typeof existing === 'object') {
                // An outcome pinned part of this value type (e.g. Money.amount); fill the rest around it.
                const vt = index.values.get(t.name);
                if (vt) rows[i][field.name] = genValue(vt, rng, ctx, existing as Record<string, unknown>, siteOf(i, [field.name]));
                keepsModel(i);
                continue;
            }
            if (pinned[i].has(field.name) || existing !== undefined) {
                keepsModel(i);
                continue;
            }
            if (walkManaged.has(field.name) && walks[i] && field.name !== ep.clock) {
                keepsModel(i);
                continue;
            }
            if (c.immutable && t.kind === 'primitive' && (t.primitive === 'datetime' || t.primitive === 'date') && startAt[i]) {
                rows[i][field.name] = t.primitive === 'date' ? new Date(Date.UTC(startAt[i]!.getUTCFullYear(), startAt[i]!.getUTCMonth(), startAt[i]!.getUTCDate())) : startAt[i];
                continue;
            }
            let v = genField(field, construct, rng, ctx, siteOf(i));
            if (c.unique && v !== null && v !== undefined) {
                const seen = uniqueSeen.get(field.name) ?? new Set<string>();
                uniqueSeen.set(field.name, seen);
                let key = JSON.stringify(v);
                let attempt = 0;
                for (; seen.has(key) && attempt < 50; attempt++) {
                    // a retry draws a fresh persona (the row's own would give the same text again) and no copy (the same again)
                    v = genField(field, construct, rng, ctx, { ...siteOf(i), persona: undefined, linked: undefined });
                    key = JSON.stringify(v);
                }
                if (seen.has(key)) throw new GenerationInfeasible(`Cannot draw ${n} distinct values for unique field ${ep.name}.${field.name}.`, { field: field.name });
                seen.add(key);
                if (attempt > 0) keepsModel(i);
            }
            if (v !== undefined) rows[i][field.name] = v;
        }
        if (c.unique) {
            const r = index.resolve(field.name, construct);
            const cols = r && r.leaf.kind === 'value' ? columnsFor(ep, ctx.index).filter(col => col.path[0] === field.name).map(col => col.name) : r?.column ? [r.column] : [];
            if (cols.length) {
                const tuple = cols.map(cn => `"${cn}"`).join(', ');
                facts.push({ kind: 'sql', description: `${ep.name}.${field.name} is unique`, sql: `SELECT COUNT(*) - COUNT(DISTINCT (${tuple})) FROM "${ep.table}" WHERE ${cols.map(cn => `"${cn}" IS NOT NULL`).join(' AND ')}`, expected: 0, tier: 'hard', source: `${ep.name}.${field.name} unique` });
            }
        }
    };
    for (const field of fields) if (drawnHere(field) && !late?.has(field.name)) drawColumn(field);

    // --- references --------------------------------------------------------------
    // a row that had to reference a later row moves after it, when its own clock is free
    const follow = new FollowTarget({ plan: ep, rows, ids, startAt, walks, supplied: ep.supplied ? new Set(ep.supplied.keys()) : undefined }, plan, index, Math.min(plan.horizon.to.getTime(), plan.asOf.getTime() - 60_000));
    const followRng = streamFor(ep, 'follow');
    const settle = (i: number, target: Precedence | undefined, id: unknown) => {
        if (!target || id === null || id === undefined || !follow.free) return;
        follow.after(i, target.startOf(id as string | number), followRng);
    };
    for (const ref of ep.singleRefs) {
        if (ep.per && ref.column === ep.per.fkColumn) continue;
        if (ref.deferred) continue; // the target does not exist yet: deferredReferences fills it
        const parent = store.get(ref.target);
        const rng = streamFor(ep, 'ref', ref.column);
        const before = parent && parent.ids.length ? precedenceOf(parent, plan, ctx) : undefined;
        const hint = ctx.hints?.get(`${ep.name}.${ref.reference?.name ?? ref.fieldName}`);
        const popular = hint?.shape === 'zipf' ? hint : undefined;
        // an optional reference to a row that names this one back points at a follow-up, created later
        const back = plan.byName.get(ref.target);
        const backPointer = !ref.required && !!back && (back.singleRefs.some(r => r.target === ep.name) || back.inferredFks.some(f => f.parent === ep.name));
        const chooser = parent ? referenceChooser(ep, ref, plan, ctx, store, { rows, walks, parentIds, startAt, before, popular, ranking: () => streamFor(parent.plan, 'popularity') }) : undefined;
        before?.resetHead();
        for (let i = 0; i < n; i++) {
            const known = rows[i][ref.column];
            if (known !== undefined) {
                // a given row names its target: it must exist
                if (known !== null && given && parent && !parent.byId.has(known as string | number)) {
                    throw new GenerationInfeasible(`Given ${ep.name} (${ep.givenOrigin}) row ${i + 1}: ${ref.column} = ${JSON.stringify(known)} names no ${ref.target}.`, { entity: ep.name, row: i + 1, column: ref.column });
                }
                continue;
            }
            if (!parent || parent.ids.length === 0) {
                rows[i][ref.column] = null;
                continue;
            }
            const needs = chooser?.needs(i);
            if (needs?.length) {
                rows[i][ref.column] = chooser!.pick(i, needs, rng);
                settle(i, before, rows[i][ref.column]);
                continue;
            }
            if (!ref.required && rng.boolean(ctx.nullRate)) {
                rows[i][ref.column] = null;
                continue;
            }
            if (backPointer) {
                rows[i][ref.column] = before!.chooseLater(startAt[i]?.getTime(), rng);
                continue;
            }
            rows[i][ref.column] = popular ? before!.chooseZipf(startAt[i]?.getTime(), rng, popular.exponent ?? 1, () => streamFor(parent.plan, 'popularity')) : before!.choose(startAt[i]?.getTime(), rng);
            settle(i, before, rows[i][ref.column]);
        }
        const head = popular ? before?.expectedHead() : undefined;
        if (head !== undefined) (ctx.expected ??= new Map()).set(`${ep.name}.${ref.reference?.name ?? ref.fieldName}`, head);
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
        const before = parent.ids.length ? precedenceOf(parent, plan, ctx) : undefined;
        const hint = ctx.hints?.get(`${ep.name}.${fk.column}`);
        before?.resetHead();
        for (let i = 0; i < n; i++) {
            if (rows[i][fk.column] !== undefined) continue;
            if (!before) rows[i][fk.column] = null;
            else rows[i][fk.column] = hint?.shape === 'zipf' ? before.chooseZipf(startAt[i]?.getTime(), rng, hint.exponent ?? 1, () => streamFor(parent.plan, 'popularity')) : before.choose(startAt[i]?.getTime(), rng);
            settle(i, before, rows[i][fk.column]);
        }
        const head = hint?.shape === 'zipf' ? before?.expectedHead() : undefined;
        if (head !== undefined) (ctx.expected ??= new Map()).set(`${ep.name}.${fk.column}`, head);
        facts.push({ kind: 'fk_integrity', table: ep.table, column: fk.column, parentTable: fk.parent, parentColumn: parent.plan.identity.name, tier: 'advisory', source: `inferred from field name ${ep.name}.${fk.column}` });
    }
    refColumns.forEach(() => undefined);

    // --- late fields: through the references just chosen, in the same order ------------
    if (late?.size) for (const field of fields) if (drawnHere(field) && late.has(field.name)) drawColumn(field);

    // --- roll-up as child ---------------------------------------------------------
    if (ep.rollupAsChild && ep.per) {
        const ru = ep.rollupAsChild;
        const parent = store.get(ru.parent)!;
        const rng = streamFor(ep, 'rollup', ru.childPath.join('_'));
        const bounds = unitBounds(ctx, construct, ru.childPath.join('.'));
        parent.rows.forEach((prow, pi) => {
            const idxs = childrenOf.get(parent.ids[pi]) ?? [];
            const T = toUnits(Number(getPath(prow, ru.parentPath) ?? 0), ctx.decimals);
            const fitted = fitWithinBounds(exactSplit(T, idxs.length, rng, plan.alpha, shapeOf(ep, ru.childPath)), bounds.min, bounds.max);
            if (!fitted.feasible) throw new GenerationInfeasible(`Rollup ${ru.parent}.${ru.parentPath.join('.')} = Σ ${ru.child}.${ru.childPath.join('.')}: parent ${parent.ids[pi]} cannot split ${fromUnits(T, ctx.decimals)} over ${idxs.length} rows within bounds.`, {});
            idxs.forEach((ri, j) => {
                setPath(rows[ri], ru.childPath, fromUnits(fitted.units[j], ctx.decimals));
                pinned[ri].add(ru.childPath[0]);
            });
        });
        facts.push({ kind: 'rollup', parentTable: ru.parent, parentId: parent.plan.identity.name, parentColumn: ru.parentPath.join('_'), childTable: ep.table, fkColumn: ep.per.fkColumn, childColumn: ru.childPath.join('_'), decimals: ctx.decimals, source: ru.source, satisfies: ru.satisfies });
    }

    // --- own invariants: derive equalities, clip bounds, solve products ---------
    for (let i = 0; i < n; i++) {
        const pinnedTop: Row = {};
        for (const f of pinned[i]) pinnedTop[f] = rows[i][f];
        applyValueInvariants(construct, rows[i], ctx, pinnedTop);
    }
    // invariants the row repairs: fields nothing else pinned take values that make them true
    const repairs = (plan.invariants.rows.get(ep.name) ?? []).filter(x => x.kind === 'repair');
    if (repairs.length && n > 0) {
        const rng = streamFor(ep, 'repair');
        const managedHere = ep.machine ? managedOf(ep, index) : new Set<string>();
        const fixed = new Set<string>([ep.identity.name, ...(ep.clock ? [ep.clock] : []), ...(ep.stateField ? [ep.stateField] : []), ...ep.singleRefs.map(r => r.column), ...(ep.per ? [ep.per.fkColumn] : [])]);
        const stateOfRow = (i: number) => {
            if (walks[i]) return walks[i]!.finalState;
            const v = ep.stateField ? rows[i][ep.stateField] : undefined;
            const named = Object.entries(ep.stateLiteral ?? {}).find(([, l]) => l === v);
            return named ? named[0] : v === undefined || v === null ? undefined : String(v);
        };
        for (let i = 0; i < n; i++) {
            const final = stateOfRow(i);
            const free = (field: string) => !fixed.has(field) && !pinned[i].has(field) && !(managedHere.has(field) && walks[i]);
            const before = ruleFields.map(f => JSON.stringify(getPath(rows[i], f.segments)));
            repairRowPasses(i, final, free);
            ruleFields.forEach((f, k) => {
                if (JSON.stringify(getPath(rows[i], f.segments)) !== before[k]) overridden.set(f.path, (overridden.get(f.path) ?? 0) + 1);
            });
        }
        function repairRowPasses(i: number, final: string | undefined, free: (field: string) => boolean): void {
            for (let pass = 0; pass < 3; pass++) {
                let changed = false;
                for (const inv of repairs) {
                    if (inv.state && inv.state !== final) continue;
                    let parents: Map<string, Row | undefined> | undefined;
                    for (const b of inv.bindings.values()) {
                        if (b.role !== 'parent' || parents?.has(b.entity!)) continue;
                        const other = store.get(b.entity!);
                        const id = b.via === 'per' ? parentIds[i] : rows[i][b.fkColumn!];
                        (parents ??= new Map()).set(b.entity!, other && id !== null && id !== undefined ? other.byId.get(id as string | number) : undefined);
                    }
                    if (invariantHolds(inv, rows[i], ctx, parents)) continue;
                    if (!repairRow(inv, rows[i], { ep, ctx, rng, free, parents })) {
                        throw new GenerationInfeasible(`${ep.name} ${String(ids[i])}: invariant ${inv.name} (${inv.text}) is false and no field it may change can make it true${inv.state ? ` in state ${inv.state}` : ''}.`, { entity: ep.name, row: ids[i], invariant: inv.name });
                    }
                    changed = true;
                }
                if (!changed) break;
            }
        }
    }
    for (const [path, count] of overridden) if (count) (ctx.expected ??= new Map()).set(`${path}#model`, count);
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
// Coupled walks: a child walked against its parent's history
// ---------------------------------------------------------------------------

/** How many children of `child` a parent row needs, from the path its walk took: one when a step reads them, `none` when no child walk can follow it. */
function childrenNeeded(plan: Plan, child: EntityPlan, parent: EntityData, pi: number): { min: number; none: boolean; walked: string } {
    const pw = parent.walks[pi];
    const key = pw ? pathKey(pw.steps) : '';
    const walked = pw ? pw.steps.map(s => s.to).join(' → ') : 'nothing';
    const spec = plan.coupling.walks.get(parent.plan.name);
    let min = pw && spec?.needs.get(child.name)?.has(key) ? 1 : 0;
    for (const step of pw?.steps ?? []) {
        for (const r of rulesFor(spec?.rules, step.transition)) {
            for (const c of r.conjuncts) {
                if (c.support === 'children' && c.minChildren && c.minChildren.entity === child.name && !c.minChildren.implied) min = Math.max(min, c.minChildren.min);
            }
        }
    }
    const cs = plan.coupling.walks.get(child.name)?.asChild;
    const none = !!cs && pw !== undefined && (cs.options.get(key) ?? []).length === 0;
    return { min, none, walked };
}

interface Track {
    key: string;
    path: TransitionModel[];
    /** The parent's step instants, whole seconds. */
    at: number[];
    /** A parent without a walk: the instant it exists from. */
    base?: number;
    options: Option[];
}

/**
 * Walk rows whose transitions depend on more than their own dwell: a child
 * walked against its parent's history, or a row whose reactions and deadlines
 * force some of its steps. Per row, the options its context allows are placed
 * in time by a temporal network; final states follow the declared mix exactly
 * (a max flow over what each row allows) or, without one, what each row allows,
 * preferring options that leave nothing in flight at as-of and that give the
 * parent's reaction-driven transitions their cause.
 */
function walkConstrained(
    ep: EntityPlan,
    spec: WalkSpec,
    plan: Plan,
    ctx: GenContext,
    store: Map<string, EntityData>,
    data: { rows: Row[]; ids: (string | number)[]; parentIds: (string | number | undefined)[]; startAt: (Date | undefined)[]; walks: (WalkResult | undefined)[] },
    streamFor: (ep: EntityPlan, ...l: (string | number)[]) => Stream,
    walkRng: Stream,
): { counts: Record<string, number> } {
    const cs = spec.asChild;
    const machine = ep.machine!;
    const asOfS = Math.floor(plan.asOf.getTime() / 1000);
    const fromS = Math.floor(plan.horizon.from.getTime() / 1000);
    const latency = plan.coupling.causality.latencySeconds;
    const parent = cs ? store.get(ep.per!.parent)! : undefined;
    const pidx = new Map<string | number, number>();
    parent?.ids.forEach((id, i) => pidx.set(id, i));
    const managedParent = parent ? managedOf(parent.plan, ctx.index) : new Set<string>();
    const tracks = new Map<number, Track>();
    const staticOptions = new Map<string, Option[]>();
    const trackOf = (pi: number): Track => {
        const hit = tracks.get(pi);
        if (hit) return hit;
        const p = parent!;
        const pw = p.walks[pi];
        const path = pw ? pw.steps.map(s => s.transition) : [];
        const key = pw ? pathKey(pw.steps) : '';
        let options = cs!.options.get(key);
        if (!pw && !options) {
            // a parent with a machine but no walk (a given row): its fields as they stand
            const snaps: Snap[] = [{ exists: true, row: p.rows[pi] }];
            const sk = JSON.stringify(p.rows[pi]);
            options = staticOptions.get(sk);
            if (!options) {
                options = [];
                spec.all.forEach((cp, ci) => {
                    const il = cp.path.map(() => 0);
                    if (interleavingHolds(cs!.pair, [], snaps, cp.path, cp.snaps, il)) options!.push(...enumerateOptions({ latency, own: { ep, behavior: spec.behavior, path: cp.path, snaps: cp.snaps, index: ci, final: cp.final }, parent: { pair: cs!.pair, behavior: cs!.parentBehavior, path: [], snaps }, interleavings: [il] }));
                });
                staticOptions.set(sk, options);
            }
        } else if (options && cs!.readsParentFields) {
            const snaps = pw ? rowSnaps(p.plan, p.rows[pi], pw.steps, managedParent) : [{ exists: true, row: p.rows[pi] }];
            options = options.filter(o => interleavingHolds(cs!.pair, path, snaps, spec.all[o.path].path, spec.all[o.path].snaps, o.il));
        }
        const start = p.startAt[pi];
        const tr: Track = { key, path, at: pw ? pw.steps.map(s => Math.floor(s.at.getTime() / 1000)) : [], base: !pw && start ? Math.floor(start.getTime() / 1000) : undefined, options: options ?? [] };
        tracks.set(pi, tr);
        return tr;
    };
    const tailHi = asOfS - 1 - spec.tail;
    const stnOf = (o: Option, tr: Track | undefined, start: number): Stn | undefined => {
        const path = spec.all[o.path].path;
        const stn = new Stn(path.length);
        const J = tr?.at.length ?? 0;
        for (let k = 1; k <= path.length; k++) {
            if (tr) {
                const pos = o.il[k - 1];
                const lo = pos >= 1 ? tr.at[pos - 1] + (o.causeSteps.includes(k) ? 2 : 1) : tr.base !== undefined ? tr.base + 1 : fromS;
                const hi = pos < J ? tr.at[pos] - 1 : tailHi;
                stn.within(k, lo, hi);
            } else if (k === 1) {
                stn.within(1, start, start);
            } else {
                stn.within(k, start + 1, tailHi);
            }
            if (k > 1) stn.between(k - 1, k, Math.max(spec.gap, o.causeSteps.includes(k) ? 2 : 1), Number.POSITIVE_INFINITY);
        }
        for (const b of o.bounds) {
            if (!tr || b.j > J) return undefined;
            stn.within(b.k, tr.at[b.j - 1] + b.lo, tr.at[b.j - 1] + b.hi);
        }
        for (const d of o.diffs) stn.between(d.i, d.k, d.lo, d.hi);
        for (const a of o.asOf) stn.within(a.k, asOfS + a.lo, Number.POSITIVE_INFINITY);
        for (const pa of o.parentAsOf) if (!tr || tr.at[pa.j - 1] - asOfS < pa.lo) return undefined;
        return stn.solve() ? stn : undefined;
    };

    const n = data.rows.length;
    const feasible: { o: Option; stn: Stn }[][] = new Array(n);
    const finals: string[][] = new Array(n);
    // the finals a row reaches with nothing in flight at as-of: an ending that needs an
    // effect still pending at the snapshot is placed in the latency's last seconds, so it
    // is used only when the mix cannot be met without it
    const settled: string[][] = new Array(n);
    for (let i = 0; i < n; i++) {
        const tr = cs ? trackOf(pidx.get(data.parentIds[i]!)!) : undefined;
        const start = Math.floor((data.startAt[i] ?? plan.horizon.from).getTime() / 1000);
        const list: { o: Option; stn: Stn }[] = [];
        for (const o of tr ? tr.options : spec.options!) {
            const stn = stnOf(o, tr, start);
            if (stn) list.push({ o, stn });
        }
        if (!list.length) {
            if (tr) {
                const pi = pidx.get(data.parentIds[i]!)!;
                const walked = tr.path.length ? tr.path.map(t => t.to).join(' → ') : 'no walk';
                throw new GenerationInfeasible(`${ep.name} ${data.ids[i]} of ${parent!.plan.name} ${parent!.ids[pi]}: no walk of ${ep.name}.${machine.name} fits that ${parent!.plan.name}'s history (${walked}), its transitions' preconditions and the reactions between them.`, { child: data.ids[i], parent: parent!.ids[pi] });
            }
            throw new GenerationInfeasible(`${ep.name} ${data.ids[i]}: no walk of ${ep.name}.${machine.name} fits between its start and as-of under its reactions and deadlines.`, { row: data.ids[i] });
        }
        feasible[i] = list;
        finals[i] = [...new Set(list.map(x => x.o.final))];
        const calm = [...new Set(list.filter(x => x.o.inflight === 0).map(x => x.o.final))];
        settled[i] = calm.length ? calm : finals[i];
    }

    const score = (o: Option) => o.attributed - o.inflight;
    const best = (list: { o: Option; stn: Stn }[]) => {
        const top = Math.max(...list.map(x => score(x.o)));
        return list.filter(x => score(x.o) === top);
    };
    const mixRng = streamFor(ep, 'mix');
    let assignment: string[];
    let counts: Record<string, number>;
    const declared = ep.mix?.values;
    const restful = cs ? undefined : [...machine.states.keys()].filter(s => spec.restful?.has(s));
    if (declared || (restful && restful.length)) {
        const shares = declared ?? Object.fromEntries(restful!.map(s => [s, 1 / restful!.length]));
        try {
            try {
                ({ assignment, counts } = assignWithin(n, shares, settled, mixRng));
            } catch (e) {
                if (!(e instanceof GenerationInfeasible)) throw e;
                ({ assignment, counts } = assignWithin(n, shares, finals, streamFor(ep, 'mix', 'in flight')));
            }
        } catch (e) {
            if (!(e instanceof GenerationInfeasible)) throw e;
            if (declared) throw new GenerationInfeasible(`mix ${ep.name}.${machine.name}: ${e.message} Each ${ep.name} can only end where ${cs ? `its ${parent!.plan.name}'s history` : 'its start and its reactions'} let it.`, e.details);
            assignment = finals.map(f => mixRng.pick(f));
            counts = {};
            for (const s of assignment) counts[s] = (counts[s] ?? 0) + 1;
        }
    } else {
        assignment = feasible.map(list => mixRng.pick([...new Set(best(list).map(x => x.o.final))]));
        counts = {};
        for (const s of machine.states.keys()) if ((spec.paths.get(s) ?? []).length) counts[s] = 0;
        for (const s of assignment) counts[s] = (counts[s] ?? 0) + 1;
    }

    const first = 6 * 3_600_000;
    for (let i = 0; i < n; i++) {
        // a child without a declared mix follows its parent's story; otherwise the path is drawn first, then its best option
        const ending = feasible[i].filter(x => x.o.final === assignment[i]);
        const calm = ending.filter(x => x.o.inflight === 0);
        const pool = cs && !declared ? best(ending) : calm.length ? calm : ending;
        const chosen = walkRng.pick([...new Set(pool.map(x => x.o.path))]);
        const pick = walkRng.pick(best(pool.filter(x => x.o.path === chosen)));
        const path = spec.all[pick.o.path].path;
        const mean = (k: number) => (k === 1 ? Math.min(plan.dwellMs(ep.name, '[*]', path[0].to), first) : plan.dwellMs(ep.name, path[k - 1].from, path[k - 1].to)) / 1000;
        const secs = pick.stn.place((k, lo, hi, prev) => naturalPick(walkRng, mean(k), lo, hi, k === 1 ? lo - 1 : prev));
        const res = applyPath(ep.construct, ctx.index, path, secs.map(x => new Date(x * 1000)));
        data.walks[i] = res;
        caused.set(res, pick.o);
        data.startAt[i] = new Date(secs[0] * 1000);
    }
    return { counts };
}

/** One precedence index per referenced entity, shared by every reference to it, so moved clocks stay moved. */
const precedences = new WeakMap<EntityData, Precedence>();
function precedenceOf(target: EntityData, plan: Plan, ctx: GenContext): Precedence {
    let p = precedences.get(target);
    if (!p) precedences.set(target, (p = new Precedence(target, plan, ctx.index)));
    return p;
}

/** The option a constrained walk took: which steps a deadline drove, which record a cause. */
const caused = new WeakMap<WalkResult, Option>();

/** A row as it stood at instant `at` (ms): absent before its walk began, its walk's fields as set by then. */
function snapshotAt(data: EntityData, ti: number, at: number, cache: Map<number, Snap[]>, managed: Set<string>): Snap {
    const w = data.walks[ti];
    if (!w) return { exists: true, row: data.rows[ti] };
    let snaps = cache.get(ti);
    if (!snaps) cache.set(ti, (snaps = rowSnaps(data.plan, data.rows[ti], w.steps, managed)));
    let c = 0;
    while (c < w.steps.length && w.steps[c].at.getTime() < at) c++;
    return snaps[c];
}

/**
 * Which rows a reference may point at when a walked transition's precondition
 * reads the referenced row (`Customer.status = active` when an order is
 * placed): only those for which it holds at the instant of that step.
 */
function referenceChooser(ep: EntityPlan, ref: EntityPlan['singleRefs'][number], plan: Plan, ctx: GenContext, store: Map<string, EntityData>, own: { rows: Row[]; walks: (WalkResult | undefined)[]; parentIds: (string | number | undefined)[]; startAt: (Date | undefined)[]; before?: Precedence; popular?: Distribution; ranking: () => Stream }) {
    const rules = plan.coupling.walks.get(ep.name)?.rules;
    const reads = (c: Conjunct) => c.support === 'eligibility' && c.ref?.column === ref.column;
    if (!rules?.rules.some(r => r.conjuncts.some(reads))) return undefined;
    const target = store.get(ref.target)!;
    const targetIndex = new Map<string | number, number>();
    target.ids.forEach((id, ti) => targetIndex.set(id, ti));
    const targetManaged = managedOf(target.plan, ctx.index);
    const targetSnaps = new Map<number, Snap[]>();
    const perParent = ep.per ? store.get(ep.per.parent) : undefined;
    const perIndex = new Map<string | number, number>();
    perParent?.ids.forEach((id, pi) => perIndex.set(id, pi));
    const perManaged = perParent ? managedOf(perParent.plan, ctx.index) : new Set<string>();
    const perSnaps = new Map<number, Snap[]>();
    const ownManaged = managedOf(ep, ctx.index);
    const timeless = !target.walks.some(Boolean);
    const staticPools = new Map<Conjunct, Set<string | number>>();
    const staticLists = new Map<string, (string | number)[]>();
    const staticness = new Map<Conjunct, boolean>();
    const isStatic = (c: Conjunct) => {
        let v = staticness.get(c);
        if (v === undefined) staticness.set(c, (v = timeless && [...c.bindings.values()].every(b => b.role === 'literal' || (b.role === 'parent' && b.entity === ref.target && b.fkColumn === ref.column))));
        return v;
    };
    const conjunctIds = new Map<Conjunct, number>();
    return {
        needs(i: number): { at: number; k: number; c: Conjunct }[] {
            const w = own.walks[i];
            if (!w) return [];
            const out: { at: number; k: number; c: Conjunct }[] = [];
            w.steps.forEach((s, k) => {
                for (const r of rulesFor(rules, s.transition)) for (const c of r.conjuncts) if (reads(c)) out.push({ at: s.at.getTime(), k, c });
            });
            return out;
        },
        pick(i: number, needs: { at: number; k: number; c: Conjunct }[], rng: Stream): string | number {
            const statics: Conjunct[] = [];
            const dynamic: typeof needs = [];
            for (const nd of needs) {
                if (!isStatic(nd.c)) dynamic.push(nd);
                else if (!statics.includes(nd.c)) statics.push(nd.c);
            }
            // the targets every static condition admits, computed once per set of conditions
            let candidates = target.ids;
            let key = 'all';
            if (statics.length) {
                key = statics.map(c => {
                    let n = conjunctIds.get(c);
                    if (n === undefined) conjunctIds.set(c, (n = conjunctIds.size));
                    return n;
                }).sort((a, b) => a - b).join(',');
                let list = staticLists.get(key);
                if (!list) {
                    const pools = statics.map(c => {
                        let ok = staticPools.get(c);
                        if (!ok) {
                            ok = new Set(target.ids.filter((_, ti) => holds(c, { self: CREATING, parents: new Map([[ref.target, { exists: true, row: target.rows[ti] }]]) })));
                            staticPools.set(c, ok);
                        }
                        return ok;
                    });
                    list = target.ids.filter(id => pools.every(p => p.has(id)));
                    staticLists.set(key, list);
                }
                candidates = list;
            }
            const fail = () => new GenerationInfeasible(`${ep.name} ${String(own.rows[i][ep.identity.name])}: no ${ref.target} satisfies ${needs.map(nd => nd.c.text).join(' and ')} when it takes "${own.walks[i]!.steps[needs[0].k].on}".`, { entity: ep.name, target: ref.target });
            const t = own.startAt[i]?.getTime();
            if (!dynamic.length) {
                if (!candidates.length) throw fail();
                if (own.before && own.popular) return own.before.chooseZipf(t, rng, own.popular.exponent ?? 1, own.ranking, candidates, key);
                return own.before ? own.before.choose(t, rng, candidates, key) : rng.pick(candidates);
            }
            const selfSnaps = rowSnaps(ep, own.rows[i], own.walks[i]!.steps, ownManaged);
            const pi = perParent ? perIndex.get(own.parentIds[i]!) : undefined;
            const ok = (id: string | number) => {
                const ti = targetIndex.get(id)!;
                return dynamic.every(nd => {
                    const parents = new Map<string, Snap>([[ref.target, snapshotAt(target, ti, nd.at, targetSnaps, targetManaged)]]);
                    if (perParent && pi !== undefined) parents.set(perParent.plan.name, snapshotAt(perParent, pi, nd.at, perSnaps, perManaged));
                    return holds(nd.c, { self: nd.k === 0 ? CREATING : selfSnaps[nd.k], parents });
                });
            };
            const exists = (id: string | number) => !own.before || own.before.admits(id, t);
            for (let attempt = 0; attempt < 24 && candidates.length; attempt++) {
                const id = rng.pick(candidates);
                if (exists(id) && ok(id)) return id;
            }
            const all = candidates.filter(ok);
            if (!all.length) throw fail();
            const older = all.filter(exists);
            return rng.pick(older.length ? older : all);
        },
    };
}

/** One question per precondition the generator enforces: it held at every transition it guards. */
function conditionFacts(plan: Plan, ctx: GenContext, store: Map<string, EntityData>, facts: Fact[]): void {
    for (const ep of plan.order) {
        if (ep.mode === 'given') continue;
        const data = store.get(ep.name)!;
        if (!data.walks.some(Boolean)) continue;
        for (const rule of plan.coupling.walks.get(ep.name)?.rules?.rules ?? []) {
            for (const c of rule.conjuncts) {
                if (c.support === 'argument' || c.support === 'reported') continue;
                const sql = violationsSql(rule, c, { index: ctx.index, byName: plan.byName });
                if (!sql) continue;
                const where = rule.scope === 'transition' && rule.transition ? ` on ${rule.transition.from} → ${rule.transition.to}` : '';
                facts.push({ kind: 'sql', description: `${ep.name} "${rule.label}"${where}: ${rule.name} held when it fired (${c.text})`, sql, expected: 0, tier: 'hard', source: `precondition ${ep.name}.${rule.name}${rule.reason ? ` rejects "${rule.reason}"` : ''}`, satisfies: rule.satisfies });
            }
        }
    }
}

function parentJoin(ep: EntityPlan, parentId: string): string {
    return `JOIN ${quoteIdent(ep.per!.parent)} p ON c.${quoteIdent(ep.per!.fkColumn)} = p.${quoteIdent(parentId)}`;
}

/**
 * A rate over several atoms: per group, exactly the declared share of rows takes a
 * combination of the atoms' values that makes the predicate true, the rest one
 * that makes it false, each drawn uniformly among those the row's fixed values
 * (its state, a value a walked precondition pinned) allow.
 */
function compoundRate(ep: EntityPlan, rate: EntityPlan['rates'][number], groups: { key: string; idxs: number[]; rate: number }[], rows: Row[], rng: Stream, pinned: Set<string>[], walkPinned: (Map<string, unknown> | undefined)[], facts: Fact[], ctx: GenContext, parentId: string): void {
    const comp = rate.compound!;
    const free = comp.atoms.filter(a => !a.fixed);
    const combos: (string | boolean)[][] = [[]];
    for (const a of free) {
        const next: (string | boolean)[][] = [];
        for (const c of combos) for (const v of a.domain) next.push([...c, v]);
        combos.splice(0, combos.length, ...next);
    }
    const freeIndex = new Map(free.map((a, k) => [a.column, k]));
    const truth = (value: (column: string) => unknown) =>
        evalPredicate(comp.predicate, atom => {
            const v = value(comp.columnOfPath.get(atom.path)!);
            if (atom.op === undefined) return v === true;
            return atom.op === '=' ? String(v) === String(atom.value) : String(v) !== String(atom.value);
        });
    const cache = new Map<string, { yes: number[]; no: number[] }>();
    const optionsFor = (i: number) => {
        const fixed: Record<string, unknown> = {};
        for (const a of comp.atoms) {
            const pinnedValue = walkPinned[i]?.get(a.path.join('.'));
            if (a.fixed) fixed[a.column] = getPath(rows[i], a.path);
            else if (pinnedValue !== undefined) fixed[a.column] = pinnedValue;
        }
        const sig = JSON.stringify(fixed);
        let hit = cache.get(sig);
        if (!hit) {
            hit = { yes: [], no: [] };
            combos.forEach((c, ci) => {
                if (free.some((a, k) => a.column in fixed && String(fixed[a.column]) !== String(c[k]))) return;
                const ok = truth(col => (freeIndex.has(col) ? c[freeIndex.get(col)!] : fixed[col]));
                (ok ? hit!.yes : hit!.no).push(ci);
            });
            cache.set(sig, hit);
        }
        return hit;
    };
    const where = renderPredicateSql(comp, ep);
    for (const g of groups) {
        const [yes] = largestRemainder(g.idxs.length, [g.rate, 1 - g.rate]);
        const order = rng.shuffle(g.idxs);
        const mustYes = order.filter(i => optionsFor(i).no.length === 0);
        const mustNo = order.filter(i => optionsFor(i).yes.length === 0);
        const none = order.filter(i => optionsFor(i).yes.length === 0 && optionsFor(i).no.length === 0);
        if (none.length || mustYes.length > yes || mustNo.length > order.length - yes) {
            throw new GenerationInfeasible(`Rate ${rate.outcome.predicate}${g.key === '*' ? '' : ` [${g.key}]`}: ${yes} rows must satisfy it, but the rows' states and pinned values force ${mustYes.length} to and ${mustNo.length} not to.`, { yes, mustYes: mustYes.length, mustNo: mustNo.length });
        }
        const flexible = order.filter(i => optionsFor(i).yes.length && optionsFor(i).no.length);
        const inRate = new Set([...mustYes, ...flexible.slice(0, yes - mustYes.length)]);
        for (const i of order) {
            const o = optionsFor(i);
            const ci = rng.pick(inRate.has(i) ? o.yes : o.no);
            free.forEach((a, k) => {
                setPath(rows[i], a.path, combos[ci][k]);
                pinned[i].add(a.path[0]);
            });
        }
        const period = g.key === '*' || !rate.axis ? '' : rate.axis.source === 'own' ? ` AND ${sqlPeriodExpr(quoteIdent(rate.axis.byColumn), rate.axis.period)} = ${lit(g.key)}` : '';
        const sql = rate.axis?.source === 'parent' && g.key !== '*'
            ? `SELECT COUNT(*) FROM ${quoteIdent(ep.table)} c ${parentJoin(ep, parentId)} WHERE ${where.replace(/__T__\./g, 'c.')} AND ${sqlPeriodExpr(`p.${quoteIdent(rate.axis.byColumn)}`, rate.axis.period)} = ${lit(g.key)}`
            : `SELECT COUNT(*) FROM ${quoteIdent(ep.table)} WHERE ${where.replace(/__T__\./g, '')}${period}`;
        facts.push({ kind: 'sql', description: `${ep.table}: ${renderPredicate(comp.predicate)} on ${yes} rows${g.key === '*' ? '' : ` in ${g.key}`}`, sql, expected: yes, tier: 'hard', source: `outcomes: rate ${rate.outcome.predicate}${g.key === '*' ? '' : ` [${g.key}]`} = ${g.rate}`, satisfies: rate.outcome.satisfies });
    }
    void ctx;
}

function renderPredicateSql(comp: NonNullable<EntityPlan['rates'][number]['compound']>, ep: EntityPlan): string {
    const go = (p: Predicate): string => {
        switch (p.k) {
            case 'atom': {
                const col = `__T__.${quoteIdent(comp.columnOfPath.get(p.path)!)}`;
                if (p.op === undefined) return `(${col} IS TRUE)`;
                const v = typeof p.value === 'boolean' ? (p.value ? 'TRUE' : 'FALSE') : lit(String(p.value));
                const lhs = typeof p.value === 'boolean' ? col : `CAST(${col} AS VARCHAR)`;
                return p.op === '=' ? `(${lhs} IS NOT DISTINCT FROM ${v})` : `(${lhs} IS DISTINCT FROM ${v})`;
            }
            case 'not':
                return `(NOT ${go(p.operand)})`;
            case 'and':
            case 'or':
                return `(${go(p.left)} ${p.k.toUpperCase()} ${go(p.right)})`;
        }
    };
    void ep;
    return go(comp.predicate);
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

interface Occurrence {
    id: string;
    name: string;
    about?: string;
    aboutId?: string | number;
    data?: EntityData;
    row?: number;
    at: Date;
    payload: Row;
    depth: number;
}

function materializeLogs(plan: Plan, ctx: GenContext, store: Map<string, EntityData>, anchor: Anchor, events: Row[], commands: Row[], transitions: Row[], facts: Fact[]): void {
    const causality = plan.coupling.causality;
    const latencyMs = causality.latencySeconds * 1000;
    const asOfMs = plan.asOf.getTime();
    const eventCounts = new Map<string, number>();
    const commandCounts = new Map<string, number>();
    const occurrences: Occurrence[] = [];
    const byRow = new Map<string, Occurrence[]>();
    const rowKey = (entity: string, id: string | number) => `${entity}\u0000${String(id)}`;
    // only events a reaction-driven transition can be attributed to are indexed by row
    const attributable = new Set(causality.reactions.filter(r => r.drivesTransition).flatMap(r => r.triggers));
    const issuing = new Map<string, typeof causality.reactions>();
    for (const r of causality.reactions) if (r.drivesTransition && r.owner) issuing.set(`${r.owner}\u0000${r.command}`, [...(issuing.get(`${r.owner}\u0000${r.command}`) ?? []), r]);
    const addEvent = (o: Occurrence, causedBy: string | null) => {
        occurrences.push(o);
        events.push({ id: o.id, name: o.name, about: o.about ?? null, about_id: o.aboutId === undefined ? null : String(o.aboutId), at: o.at, payload: o.payload, caused_by: causedBy });
        eventCounts.set(o.name, (eventCounts.get(o.name) ?? 0) + 1);
        if (o.about !== undefined && o.aboutId !== undefined && attributable.has(o.name)) {
            const k = rowKey(o.about, o.aboutId);
            const list = byRow.get(k) ?? [];
            list.push(o);
            byRow.set(k, list);
        }
        return o;
    };
    const addCommand = (c: Row) => {
        commands.push(c);
        commandCounts.set(String(c.name), (commandCounts.get(String(c.name)) ?? 0) + 1);
        return c;
    };
    const stepCommands: { ep: EntityPlan; data: EntityData; i: number; at: Date; cmd: Row }[] = [];

    // the walks: transitions, their commands, the events they emit, the causes they record, deadlines that pass
    for (const ep of plan.order) {
        const data = store.get(ep.name)!;
        if (!ep.machine) continue;
        const idRng = anchor.stream(ep.name, 'events');
        const b = causality.behaviors.get(ep.name);
        const managed = managedOf(ep, ctx.index);
        for (let i = 0; i < data.rows.length; i++) {
            const w = data.walks[i];
            if (!w) continue;
            const id = data.ids[i];
            const scope = w.events.length ? scopeFor(ep, data, i, ctx, store) : undefined;
            const emittedAt: Occurrence[][] = w.steps.map(() => []);
            const byDeadline = new Set((caused.get(w)?.deadlineSteps ?? []).map(d => d.k - 1));
            w.steps.forEach((s, k) => {
                transitions.push({ entity: ep.name, entity_id: String(id), machine: ep.machine!.name, from_state: s.from, to_state: s.to, on_label: s.on, at: s.at });
                let cause: Occurrence | undefined;
                // a step a deadline drove has that deadline for cause; others record the trigger no walk emits
                for (const e of byDeadline.has(k) ? [] : b?.causes.get(s.on) ?? []) {
                    const at = new Date(s.at.getTime() - 1000);
                    cause = addEvent({ id: idRng.uuid(), name: e, about: ep.name, aboutId: id, data, row: i, at, payload: declaredPayload(ctx, e, ep, data, i, at), depth: 0 }, null);
                }
                let cmd: Row | undefined;
                if (s.command) {
                    cmd = addCommand({ id: idRng.uuid(), name: s.command, about: ep.name, about_id: String(id), at: s.at, caused_by: cause?.id ?? null });
                    stepCommands.push({ ep, data, i, at: s.at, cmd });
                }
                for (const e of w.events) {
                    if (e.step !== k) continue;
                    const payload: Row = {};
                    for (const [field, node] of Object.entries(e.assignments)) {
                        const v = evaluate(node, scope!, e.at);
                        payload[field] = v === undefined ? null : v instanceof Date ? v.toISOString() : v;
                    }
                    emittedAt[k].push(addEvent({ id: idRng.uuid(), name: e.name, about: ep.name, aboutId: id, data, row: i, at: e.at, payload, depth: 0 }, (cmd?.id as string | undefined) ?? null));
                }
            });
            // deadlines: a temporal event fires when its offset has passed and its guard holds then
            for (const d of b?.deadlines ?? []) {
                const temporal = causality.temporal.get(d.temporal);
                const refEvent = (temporal?.anchor as { reference?: string } | undefined)?.reference;
                w.steps.forEach((s, j) => {
                    if (!d.refLabels.has(s.on)) return;
                    const at = s.at.getTime() + d.offsetSeconds * 1000;
                    if (at >= asOfMs) return;
                    if (d.guard) {
                        const snaps = rowSnaps(ep, data.rows[i], w.steps, managed);
                        let c = 0;
                        while (c < w.steps.length && w.steps[c].at.getTime() < at) c++;
                        if (!holds(d.guard, { self: snaps[c] })) return;
                    }
                    const ref = refEvent ? emittedAt[j].find(o => o.name === refEvent) : undefined;
                    addEvent({ id: idRng.uuid(), name: d.temporal, about: ep.name, aboutId: id, data, row: i, at: new Date(at), payload: declaredPayload(ctx, d.temporal, ep, data, i, new Date(at)), depth: 0 }, ref?.id ?? null);
                });
            }
        }
        if (data.walks.some(Boolean)) {
            // the row's state column may store an enum literal that differs from the machine's state name
            const renamed = ep.stateLiteral && Object.entries(ep.stateLiteral).some(([st, l]) => st !== l);
            const stateTail = renamed
                ? `JOIN (VALUES ${Object.entries(ep.stateLiteral!).map(([st, l]) => `(${lit(st)}, ${lit(l)})`).join(', ')}) m("state", "literal") ON m."state" = s.last_state WHERE CAST(t."${ep.stateField}" AS VARCHAR) <> m."literal"`
                : `WHERE CAST(t."${ep.stateField}" AS VARCHAR) <> s.last_state`;
            facts.push({ kind: 'sql', description: `every ${EVENTS} row about ${ep.name} points at an existing row`, sql: `SELECT COUNT(*) FROM "${EVENTS}" e LEFT JOIN "${ep.table}" t ON e."about" = '${ep.name}' AND e."about_id" = CAST(t."${ep.identity.name}" AS VARCHAR) WHERE e."about" = '${ep.name}' AND t."${ep.identity.name}" IS NULL`, expected: 0, tier: 'hard', source: `walk of ${ep.name}.${ep.machine.name}` });
            facts.push({ kind: 'sql', description: `${TRANSITIONS} of ${ep.name} end in the state its row carries`, sql: `SELECT COUNT(*) FROM "${ep.table}" t JOIN (SELECT entity_id, arg_max("to_state", "at") AS last_state FROM "${TRANSITIONS}" WHERE "entity" = '${ep.name}' GROUP BY "entity_id") s ON CAST(t."${ep.identity.name}" AS VARCHAR) = s."entity_id" ${stateTail}`, expected: 0, tier: 'hard', source: `walk of ${ep.name}.${ep.machine.name}` });
        }
    }

    // recurring temporal events, on their schedule
    for (const [name, ev] of causality.temporal) {
        const anchorSpec = (ev.anchor ?? {}) as { kind?: string; schedule?: string };
        if (anchorSpec.kind !== 'recurring' || !anchorSpec.schedule) continue;
        const cron = parseCron(anchorSpec.schedule);
        if (!cron) continue;
        const rng = anchor.stream('temporal', name);
        for (const at of cronOccurrences(cron, plan.horizon.from, new Date(Math.min(plan.horizon.to.getTime(), asOfMs)), 20_000)) {
            addEvent({ id: rng.uuid(), name, at, payload: {}, depth: 0 }, null);
        }
    }

    // a transition a reaction can issue: attributed to the latest trigger within the latency on the rows it reaches
    for (const sc of stepCommands) {
        if (sc.cmd.caused_by) continue;
        const reactions = issuing.get(`${sc.ep.name}\u0000${String(sc.cmd.name)}`);
        if (!reactions) continue;
        const triggers = new Set(reactions.flatMap(r => r.triggers));
        const rows: string[] = [rowKey(sc.ep.name, sc.data.ids[sc.i])];
        if (sc.ep.per && sc.data.parentIds[sc.i] !== undefined) rows.push(rowKey(sc.ep.per.parent, sc.data.parentIds[sc.i]!));
        for (const child of plan.order) {
            if (child.per?.parent !== sc.ep.name) continue;
            const cd = store.get(child.name)!;
            for (const ci of cd.childrenOf.get(sc.data.ids[sc.i]) ?? []) rows.push(rowKey(child.name, cd.ids[ci]));
        }
        let best: Occurrence | undefined;
        for (const k of rows) {
            for (const o of byRow.get(k) ?? []) {
                if (!triggers.has(o.name)) continue;
                const dt = sc.at.getTime() - o.at.getTime();
                if (dt <= 0 || dt > latencyMs) continue;
                if (!best || o.at > best.at) best = o;
            }
        }
        if (best) sc.cmd.caused_by = best.id;
    }

    // reactions that run an operation outside a machine: the command and the events it emits are logged
    const reactionRng = anchor.stream('reactions');
    const queue = occurrences.filter(o => causality.byTrigger.has(o.name)).sort((a, b) => a.at.getTime() - b.at.getTime() || a.id.localeCompare(b.id));
    const logged = new Map<string, number>();
    const positions = new Map<EntityData, Map<string, number>>();
    const scopes = new Map<EntityData, Map<number, Scope>>();
    for (let head = 0; head < queue.length; head++) {
        const occ = queue[head];
        for (const r of causality.byTrigger.get(occ.name) ?? []) {
            if (r.drivesTransition) continue;
            // a command no operation of this model handles goes to another context: it is issued, its effects are elsewhere
            const targets = r.owner ? reactionTargets(plan, ctx, store, r.owner, occ, positions) : [{ about: undefined as unknown as string }];
            for (const target of targets) {
                if (r.guard) {
                    const v = evaluate(r.guard, guardScope(ctx, store, target, occ), occ.at);
                    if (v !== true) continue;
                }
                const at = new Date(occ.at.getTime() + 1000 * reactionRng.int(1, Math.max(1, causality.latencySeconds)));
                if (at.getTime() >= asOfMs) continue;
                const cmd = addCommand({ id: reactionRng.uuid(), name: r.command, about: target.about ?? null, about_id: target.id === undefined ? null : String(target.id), at, caused_by: occ.id });
                logged.set(r.name, (logged.get(r.name) ?? 0) + 1);
                if (target.id === undefined || occ.depth >= 4 || !r.operation || !r.owner) continue;
                const owner = ctx.index.construct(r.owner)!;
                let scope: Scope | undefined;
                if (target.data) {
                    let rowsScopes = scopes.get(target.data);
                    if (!rowsScopes) scopes.set(target.data, (rowsScopes = new Map()));
                    scope = rowsScopes.get(target.row!);
                    if (!scope) rowsScopes.set(target.row!, (scope = scopeFor(target.data.plan, target.data, target.row!, ctx, store)));
                }
                for (const e of stepEffect(owner, ctx.index, r.operation.name).emits) {
                    const payload: Row = {};
                    for (const [field, node] of Object.entries(e.payload)) {
                        const v = scope ? evaluate(node, scope, at) : undefined;
                        payload[field] = v === undefined ? null : v instanceof Date ? v.toISOString() : v;
                    }
                    const next = addEvent({ id: reactionRng.uuid(), name: e.event, about: target.about, aboutId: target.id, data: target.data, row: target.row, at, payload, depth: occ.depth + 1 }, cmd.id as string);
                    queue.push(next);
                }
            }
        }
    }

    const byTime = (a: Row, b: Row) => (a.at as Date).getTime() - (b.at as Date).getTime() || String(a.about_id ?? a.entity_id ?? '').localeCompare(String(b.about_id ?? b.entity_id ?? '')) || String(a.id ?? '').localeCompare(String(b.id ?? ''));
    events.sort(byTime);
    commands.sort(byTime);
    transitions.sort(byTime);
    for (const [name, count] of eventCounts) facts.push({ kind: 'category_count', table: EVENTS, column: 'name', value: name, count, source: `${name}: emitted along the walked transitions, recorded as a cause, or fired by time` });
    for (const [name, count] of commandCounts) facts.push({ kind: 'category_count', table: COMMANDS, column: 'name', value: name, count, source: `command ${name}: triggers walked transitions or is issued by a reaction` });
    causalFacts(plan, ctx, facts, logged);
}

/** The rows a reaction's command reaches from an event: the same row, the row it belongs to or references, its children, or a service. */
function reactionTargets(plan: Plan, ctx: GenContext, store: Map<string, EntityData>, owner: string, occ: Occurrence, positions: Map<EntityData, Map<string, number>>): { about: string; id?: string | number; data?: EntityData; row?: number }[] {
    const target = plan.byName.get(owner);
    if (!target) return ctx.index.services.has(owner) ? [{ about: owner }] : [];
    if (!occ.data || occ.row === undefined) return [{ about: owner }];
    const src = occ.data;
    const own = store.get(owner)!;
    let pos = positions.get(own);
    if (!pos) {
        const built = new Map<string, number>();
        own.ids.forEach((x, i) => built.set(String(x), i));
        positions.set(own, (pos = built));
    }
    const at = (id: unknown) => {
        if (id === null || id === undefined) return [];
        const row = pos!.get(String(id));
        return row === undefined ? [] : [{ about: owner, id: own.ids[row], data: own, row }];
    };
    if (src.plan.name === owner) return [{ about: owner, id: src.ids[occ.row], data: src, row: occ.row }];
    if (src.plan.per?.parent === owner) return at(src.parentIds[occ.row]);
    const ref = src.plan.singleRefs.find(r => r.target === owner);
    if (ref) return at(src.rows[occ.row][ref.column]);
    if (target.per?.parent === src.plan.name) return (own.childrenOf.get(src.ids[occ.row]) ?? []).map(ci => ({ about: owner, id: own.ids[ci], data: own, row: ci }));
    return [];
}

/** A reaction guard reads the event's payload (`event.x`, `EventName.x`), the target row and the source row. */
function guardScope(ctx: GenContext, store: Map<string, EntityData>, target: { about: string; data?: EntityData; row?: number }, occ: Occurrence): Scope {
    const base = target.data && target.row !== undefined ? scopeFor(target.data.plan, target.data, target.row, ctx, store) : undefined;
    const source = occ.data && occ.row !== undefined ? occ.data.rows[occ.row] : undefined;
    const roots: Record<string, unknown> = { event: occ.payload, [occ.name]: occ.payload };
    if (occ.about && source) {
        roots[occ.about] = source;
        roots[lowerFirst(occ.about)] = source;
    }
    const self: Scope = {
        get(path: string): unknown {
            const segs = path.split('.');
            if (segs[0] in roots) return getPath(roots[segs[0]], segs.slice(1));
            return base ? base.get(path) : undefined;
        },
        bind(variable: string, value: unknown): Scope {
            return { get: (p: string) => (p.split('.')[0] === variable ? getPath(value, p.split('.').slice(1)) : self.get(p)), bind: self.bind };
        },
    };
    return self;
}

/** The payload of an event no operation assigns: its declared fields that name the row, its references, or the instant. */
function declaredPayload(ctx: GenContext, eventName: string, ep: EntityPlan, data: EntityData, i: number, at: Date): Row {
    const ev = ctx.index.events.get(eventName);
    const row = data.rows[i];
    const payload: Row = {};
    for (const f of ev?.fields ?? []) {
        const t = ctx.index.typeOf(f.type);
        let v: unknown = null;
        if (f.name === `${lowerFirst(ep.name)}Id` || f.name === ep.identity.name) v = data.ids[i];
        else if (ep.per && f.name === `${lowerFirst(ep.per.parent)}Id`) v = data.parentIds[i] ?? null;
        else {
            const ref = ep.singleRefs.find(r => `${r.reference?.name ?? r.fieldName}Id` === f.name || `${lowerFirst(r.target)}Id` === f.name);
            if (ref) v = row[ref.column] ?? null;
            else if (t.kind === 'primitive' && (t.primitive === 'datetime' || t.primitive === 'date')) v = at.toISOString();
            else if (row[f.name] !== undefined && (t.kind === 'primitive' || t.kind === 'enum')) v = row[f.name];
        }
        payload[f.name] = v instanceof Date ? v.toISOString() : (v as Row[string]);
    }
    return payload;
}

// ---------------------------------------------------------------------------
// Structural facts: bounds and enum domains, hard for rejection, advisory for alert
// ---------------------------------------------------------------------------

function structuralFacts(plan: Plan, ctx: GenContext, store: Map<string, EntityData>, facts: Fact[]): void {
    for (const ep of plan.order) {
        const columns = columnsFor(ep, ctx.index);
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
            if (col.type === 'string' && last?.field && r && !r.viaReference) textFacts(ep, col.name, rel, last.owner.name, last.field, ctx, facts);
        }
        if (ep.clock && !ep.clockSynthetic) facts.push({ kind: 'not_null', table: ep.table, column: ep.clock, source: `clock of ${ep.name}` });
        void store;
    }
}

/**
 * What the domain declares about a text column, asked of every row: its pattern
 * (when DuckDB reads it as JavaScript does, see SYN-W016), its lengths, and the
 * check digit of its kind.
 */
function textFacts(ep: EntityPlan, column: string, rel: string, owner: string, field: FieldModel, ctx: GenContext, facts: Fact[]): void {
    const c = ctx.index.constraintsOf(field);
    const where = `${owner}.${field.name}`;
    if (c.pattern && !(patternGenerator(c.pattern) instanceof RegexUnsupported)) {
        facts.push({ kind: 'pattern', table: ep.table, column, pattern: c.pattern, source: `${where} pattern(${c.pattern})` });
    }
    if (c.minLength !== undefined || c.maxLength !== undefined) {
        facts.push({ kind: 'length', table: ep.table, column, min: c.minLength, max: c.maxLength, source: `${where} ${[c.minLength !== undefined ? `minLength(${c.minLength})` : '', c.maxLength !== undefined ? `maxLength(${c.maxLength})` : ''].filter(Boolean).join(' ')}` });
    }
    const t = ctx.typed?.of(owner, field, `${ep.name}.${rel}`);
    if (t?.kind?.check && (CHECKED_KINDS as readonly string[]).includes(t.kind.name)) {
        facts.push({ kind: 'check_digit', table: ep.table, column, valueKind: t.kind.name as CheckedKind, source: `${where} as ${t.kind.name}${t.by === 'binding' ? ' (vocabulary)' : ' (by its name)'}` });
    }
}

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

function buildTable(ep: EntityPlan, ctx: GenContext, data: EntityData): Table {
    const columns = columnsFor(ep, ctx.index);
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
        const [n, raw] = s.split(':');
        const t = raw.replace(/\?$/, '') as ColumnType;
        return { name: n, type: t, path: [n], nullable: t === 'json' || raw.endsWith('?') };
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

export { GenerationInfeasible, columnsFor };
export type { FieldModel };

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
import type { DomainModel, ConstructModel, FieldModel, StateMachineModel } from '../domain/model.js';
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
import { getPath, setPath } from './eval.js';
import { evaluateIn, RowWorld, type Bound } from './world.js';
import { genField, genValue, applyValueInvariants, ruleAt, type FieldSite, type GenContext } from './values.js';
import { Vocabulary, type Persona } from '../vocab/index.js';
import { applyPath, certainSets, managedFields, namesOperation, ownPath, ownTransitions, START, stepEffect, walk, type WalkResult } from './walk.js';
import type { EntityPlan, PeriodPlan, Plan } from './plan.js';
import type { WalkSpec } from './coupling.js';
import { managedInitialOf, managedOf, rulesFor, type Conjunct } from './conditions.js';
import { parseCron, occurrences as cronOccurrences } from './cron.js';
import { causalFacts } from './causalfacts.js';
import { CREATING, enumerateOptions, holds, interleavingHolds, pathKey, rowSnaps, type Option, type Snap } from './joint.js';
import { Stn, naturalPick } from './stn.js';
import { machineFilter, REJECTIONS, violationsSql } from './condsql.js';
import { createsOwner } from '../interpreter/model.js';
import { pinHolds, REJECTION_COLUMNS, rejectionProbes } from './rejections.js';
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
import { finishCopy, finishReentry, prepareCopy, prepareReentry, projectionPins, type CopyData, type CopyLink, type RefreshRun } from './copies.js';
import { VERSION } from '../version.js';
import { addCalendar } from '../core/expr.js';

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
    /** The row of each pin of the row source, in the order of its pins. */
    pinRows?: number[];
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

    const refreshes: RefreshRun[] = [];
    const copies: CopyLink[] = [];
    const copyPinned: NonNullable<Dataset['pins']> = [];
    for (const ep of plan.order) {
        // a projection: its rows are its source's, copied at each run of its schedule
        if (ep.copy) prepareCopy(ep, plan, index, store as Map<string, CopyData>, plan.asOf, (field, row) => streamFor(ep, 'drift', field, row));
        // a re-entry: its rows are typed again from its source's, once, after a delay
        if (ep.reentry) prepareReentry(ep, plan, index, store as Map<string, CopyData>, streamFor(ep, 'reentry'), field => streamFor(ep, 'drift', field));
        const data = generateEntity(ep, plan, ctx, store, streamFor, facts);
        if (ep.copy) {
            finishCopy(ep, data as CopyData, index, refreshes, facts as { kind: string; table?: string; count?: number }[], copies, store.get(ep.copy.source) as CopyData);
            const named = projectionPins(ep, copies, store.get(ep.copy.source) as CopyData);
            copyPinned.push(...named);
            if (named.length) {
                const m = copyPinIds.get(plan) ?? new Map<string, string | number>();
                for (const x of named) m.set(x.key, x.id);
                copyPinIds.set(plan, m);
            }
        }
        if (ep.reentry) finishReentry(ep, data as CopyData, copies, store.get(ep.reentry.source) as CopyData);
        store.set(ep.name, data);
    }
    const pinned = [...pinsAfter(plan, store), ...copyPinned];
    const linkTables = associationPass(plan, store, anchor, facts, warnings);
    for (const ep of plan.order) if (ep.supplied) givenFacts(ep, index, store.get(ep.name)!.rows, facts);
    deferredReferences(plan, ctx, store, anchor, facts);
    derivationPass(plan, ctx, store, facts);
    materializeLogs(plan, ctx, store, anchor, eventRows, commandRows, transitionRows, facts);
    otherMachinesPass(plan, ctx, store, commandRows, transitionRows, warnings, anchor, facts);
    structuralFacts(plan, ctx, store, facts);
    conditionFacts(plan, ctx, store, facts);
    invariantFacts(plan, ctx, facts);
    const rejectionRows = rejectionProbes(plan, ctx, store, anchor, plan.rejections, facts, new Set(pinned.map(p => `${p.entity}\u0000${String(p.id)}`)));
    const stepsOf = new Map<string, number>();
    for (const t of transitionRows) if (t.from_state !== '[*]') stepsOf.set(t.entity as string, (stepsOf.get(t.entity as string) ?? 0) + 1);
    plausibilityFacts(plan, index, new Map([...store].map(([name, d]) => [name, { plan: d.plan, rows: d.rows.length }])), stepsOf, facts, ctx.expected);

    const tables: Table[] = [];
    for (const ep of plan.order) tables.push(buildTable(ep, ctx, store.get(ep.name)!));
    tables.push(...linkTables);
    tables.push(logTable(EVENTS, ['id:uuid', 'name:string', 'about:string?', 'about_id:string?', 'at:datetime', 'payload:json', 'caused_by:uuid?'], eventRows));
    tables.push(logTable(COMMANDS, ['id:uuid', 'name:string', 'about:string?', 'about_id:string?', 'at:datetime', 'caused_by:uuid?'], commandRows));
    tables.push(logTable(TRANSITIONS, ['entity:string', 'entity_id:string', 'machine:string', 'from_state:string', 'to_state:string', 'on_label:string', 'at:datetime'], transitionRows));
    tables.push(logTable(REJECTIONS, REJECTION_COLUMNS, rejectionRows));

    // invariants of value types the generator could not make hold on every value: said, so a reader knows why a check fails
    if (ctx.unmet?.size) {
        const items = [...ctx.unmet.values()];
        const text = items.slice(0, 6).map(u => `${u.valueType}.${u.invariant} (${u.text}; false on ${u.count} value${u.count === 1 ? '' : 's'} of ${[...u.heldBy].sort().join(', ')})`);
        warnings.push({
            code: 'SYN-W012',
            severity: 'warning',
            message: `Invariants of value types the generator could not make hold on every value: ${text.join('; ')}${items.length > 6 ? `; … (${items.length} in all)` : ''}.`,
            declarations: items.map(u => `${u.valueType}.invariants.${u.invariant}`),
            remedy: 'Pinned parts of the value (an outcome, a given, a step) leave nothing to change, or the form is one the generator does not solve; the data breaks these on the values counted.',
        });
    }

    const summary = summarize(plan, scenario);
    summary.seed = String(seed);
    // the members an enum or a machine allows, for a reader of the manifest (and the advisory report's coverage)
    const allowed = new Map<string, string[]>();
    for (const f of facts) if (f.kind === 'allowed_values') allowed.set(`${f.table}.${f.column}`, f.values);
    return {
        tables,
        facts,
        warnings,
        ...(refreshes.length ? { refreshes } : {}),
        ...(copies.length ? { copies } : {}),
        ...(pinned.length ? { pins: pinned } : {}),
        ...(plan.inferences.length ? { inferences: plan.inferences } : {}),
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
    // the row of each pin: the first rows of a counted row source, a pinned owner's first children of a `per` one
    const pinRowOf: number[] = (ep.pins ?? []).map((_, j) => j);
    if (ep.mode === 'per' && ep.per) {
        const parent = store.get(ep.per.parent)!;
        const perRng = streamFor(ep, 'per');
        const rollup = ep.rollupAsChild;
        const childBounds = rollup ? unitBounds(ctx, construct, rollup.childPath.join('.')) : undefined;
        // the pins placed in a pinned owner: that owner has room for them, and they are its first children
        const pinsIn = new Map<number, number[]>();
        (ep.pins ?? []).forEach((p, j) => {
            if (!p.owner) return;
            const k = (parent.plan.pins ?? []).findIndex(x => x.key === p.owner);
            const row = k >= 0 ? parent.pinRows?.[k] : undefined;
            if (row === undefined) throw new GenerationInfeasible(`Pin ${p.key} is in ${p.owner}, which is not a pin of ${ep.per!.parent}.`, { pin: p.key });
            pinsIn.set(row, [...(pinsIn.get(row) ?? []), j]);
        });
        parent.rows.forEach((prow, pi) => {
            let kMin = Math.max(ep.per!.min, pinsIn.get(pi)?.length ?? 0);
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
            (pinsIn.get(pi) ?? []).forEach((j, m) => (pinRowOf[j] = idxs[m]));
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
    // an identity typed by a value of one member that states a pattern (`id : Ulid`, `slug : Slug`): a text the
    // pattern accepts, each once, since a command that names the instance is checked against it (R2.4); a label
    // (`S-000012`) made every command of the planned history malformed
    const idMember = idType.kind === 'value' ? (index.values.get(idType.name)?.fields ?? []) : [];
    const idConstraints = idMember.length === 1 ? index.constraintsOf(idMember[0]) : undefined;
    const idPattern = idConstraints?.pattern ? patternGenerator(idConstraints.pattern) : undefined;
    const patterned = new Set<string>();
    const fromPattern = (): string | undefined => {
        if (!idPattern || idPattern instanceof RegexUnsupported) return undefined;
        for (let attempt = 0; attempt < 50; attempt++) {
            const s = idPattern.generate(idRng, { minLength: idConstraints!.minLength, maxLength: idConstraints!.maxLength });
            if (s !== undefined && !patterned.has(s)) {
                patterned.add(s);
                return s;
            }
        }
        return undefined;
    };
    for (let i = 0; i < n; i++) {
        const drawn = givenIds ? undefined : fromPattern();
        if (givenIds) ids.push(given![i][ep.identity.name] as string | number);
        else if (idType.kind === 'primitive' && (idType.primitive === 'int' || idType.primitive === 'long')) ids.push(i + 1);
        else if (idType.kind === 'primitive' && idType.primitive === 'uuid') ids.push(idRng.uuid());
        else if (drawn !== undefined) ids.push(drawn);
        else ids.push(`${construct.name.replace(/[a-z]/g, '').slice(0, 3) || construct.name.slice(0, 3).toUpperCase()}-${String(i + 1).padStart(6, '0')}`);
    }
    // pins: the first rows, with the identity they state; a drawn identity never takes one a pin states
    const pins = ep.pins ?? [];
    if (pins.length) {
        const stated = new Set<string>();
        const pinRowSet = new Set(pinRowOf);
        pins.forEach((p, j) => {
            const i = pinRowOf[j];
            if (p.id !== undefined && i < n) {
                ids[i] = p.id;
                stated.add(String(p.id));
            }
        });
        let next = Math.max(0, ...ids.map(Number).filter(Number.isFinite)) + 1;
        for (let i = 0; i < n; i++) {
            if (pinRowSet.has(i) || !stated.has(String(ids[i]))) continue;
            if (typeof ids[i] === 'number') ids[i] = next++;
            else if (idType.kind === 'primitive' && idType.primitive === 'uuid') ids[i] = idRng.uuid();
            else ids[i] = `${String(ids[i])}-${i + 1}`;
        }
    }
    const rows: Row[] = ids.map(id => ({ [ep.identity.name]: id }));
    const byId = new Map<string | number, Row>();
    ids.forEach((id, i) => byId.set(id, rows[i]));
    for (let i = 0; i < n; i++) pinned.push(new Set([ep.identity.name]));
    // a pin's values and links are fixed, as a given row's are
    pins.forEach((p, j) => {
        const i = pinRowOf[j];
        if (i >= n) return;
        for (const [k, v] of Object.entries(p.values)) {
            rows[i][k] = v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v) ? structuredClone(v) : v;
            pinned[i].add(k);
        }
        for (const f of p.fixed) pinned[i].add(f);
        for (const l of p.links) {
            rows[i][l.column] = l.key === null ? null : pinIdOf(plan, store, l.key, ep, ids, pinRowOf);
            pinned[i].add(l.column);
        }
    });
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
    // a pin with a history starts at its first instant
    (ep.pins ?? []).forEach((p, j) => {
        if (pinRowOf[j] >= n) return;
        if (p.history) startAt[pinRowOf[j]] = p.history.at[0];
        else if (p.startAt) startAt[pinRowOf[j]] = p.startAt;
    });
    // a reference to an asynchronous projection points at a copy its context holds: the row exists only once that copy does
    for (const ref of ep.singleRefs) {
        const target = store.get(ref.target);
        if (!target?.plan.copy || (ep.per && ref.column === ep.per.fkColumn)) continue;
        const created = target.startAt.map(d => d?.getTime() ?? Number.NEGATIVE_INFINITY);
        const order = created.map((_, k) => k).sort((a, b) => created[a] - created[b]);
        const rng = streamFor(ep, 'copy-ref', ref.column);
        const hi = Math.min(plan.horizon.to.getTime(), plan.asOf.getTime() - 60_000);
        const isPin = new Set(pinRowOf.slice(0, Math.min(pins.length, n)));
        for (let i = 0; i < n; i++) {
            const known = rows[i][ref.column];
            if (known !== undefined) {
                // a pin's link: its copy must be there before the row begins
                const k = known === null ? -1 : target.ids.indexOf(known as string | number);
                if (k >= 0 && startAt[i] && created[k] > startAt[i]!.getTime()) {
                    const pin = pins[pinRowOf.indexOf(i)];
                    throw new GenerationInfeasible(`${pin ? `Pin ${pin.key}` : `${ep.name} row ${i + 1}`} begins at ${startAt[i]!.toISOString()}, before the copy of ${ref.target} it references exists (${new Date(created[k]).toISOString()}): a row of ${ep.name} exists only once that copy does.`, { entity: ep.name });
                }
                continue;
            }
            if (!target.ids.length) continue;
            if (!ref.required && rng.boolean(ctx.nullRate)) {
                rows[i][ref.column] = null;
                continue;
            }
            const t = startAt[i]?.getTime();
            let fit = t === undefined ? order.length : order.findIndex(k => created[k] > t);
            if (fit < 0) fit = order.length;
            if (fit === 0) {
                // no copy yet when the row begins: the row begins later, after a copy it then references
                const free = !isPin.has(i) && !ep.periods && !ep.per && !given;
                const k = order[rng.int(0, order.length - 1)];
                if (free && created[k] < hi) {
                    startAt[i] = new Date(Math.floor((created[k] + rng.uniform() * (hi - created[k])) / 1000) * 1000);
                    rows[i][ref.column] = target.ids[k];
                    continue;
                }
                rows[i][ref.column] = target.ids[order[0]];
                continue;
            }
            rows[i][ref.column] = target.ids[order[rng.int(0, fit - 1)]];
        }
    }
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
        const stateOnly = (ep.pins ?? []).some(p => !p.history && p.state);
        if (stateOnly && (spec.asChild || spec.options)) {
            throw new GenerationInfeasible(`${ep.name}: a pin's state without a history is not generated when the walks of ${machine.name} follow a parent or reactions (this version of synthy): give it a history.`, { entity: ep.name });
        }
        if (spec.asChild || spec.options) {
            const { counts } = walkConstrained(ep, spec, plan, ctx, store, { rows, ids, parentIds, startAt, walks }, streamFor, walkRng);
            // a pin's history is its walk, at its instants, whatever its parent or the reactions drew: the author states it
            (ep.pins ?? []).forEach((p, j) => {
                const i = pinRowOf[j];
                if (!p.history || i >= n) return;
                const before = walks[i]?.finalState;
                walks[i] = applyPath(construct, index, p.history.path, p.history.at);
                startAt[i] = p.history.at[0];
                const after = walks[i]!.finalState;
                if (before === after) return;
                if (before !== undefined && counts[before]) {
                    counts[before]--;
                    if (!counts[before]) delete counts[before];
                }
                counts[after] = (counts[after] ?? 0) + 1;
            });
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
            // a pin ends where it says: its history's last state, or the state it states (the planner refuses a mix with pins)
            (ep.pins ?? []).forEach((p, j) => {
                const i = pinRowOf[j];
                const end = p.history ? p.history.path[p.history.path.length - 1].to : p.state;
                if (!end || i >= n || assignment[i] === end) return;
                counts[assignment[i]] = (counts[assignment[i]] ?? 1) - 1;
                if (!counts[assignment[i]]) delete counts[assignment[i]];
                counts[end] = (counts[end] ?? 0) + 1;
                assignment[i] = end;
            });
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
            // a pin's history is its walk, at its instants
            (ep.pins ?? []).forEach((p, j) => {
                if (p.history && pinRowOf[j] < n) walks[pinRowOf[j]] = applyPath(construct, index, p.history.path, p.history.at);
            });
        }
        const tsFields = new Set<string>();
        // what a pin states stays as it states it, whatever its steps assign (`approval = command.approval`)
        const statedBy: (Set<string> | undefined)[] = new Array(n).fill(undefined);
        (ep.pins ?? []).forEach((p, j) => {
            if (pinRowOf[j] < n) statedBy[pinRowOf[j]] = p.fixed;
        });
        for (let i = 0; i < n; i++) {
            const res = walks[i];
            if (!res) continue;
            for (const [field, value] of Object.entries(res.assignments)) {
                if (field === ep.clock) continue; // the clock is the start instant, already placed
                if (statedBy[i]?.has(field)) continue;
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
                            // a value the scenario's pin states is the author's, even where a precondition reads it
                            if (statedBy[i]?.has(pin.segments[0])) continue;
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
    // the parent's preconditions on these rows' fields (childPin): the children of a parent row that walks the
    // transition get values that satisfy them, every child, or the first for `exists`
    if (ep.per && !ep.machine && !given) {
        const parentData = store.get(ep.per.parent);
        const pspec = plan.coupling.walks.get(ep.per.parent);
        // what a pin of the story states is the author's
        const statedBy: (Set<string> | undefined)[] = new Array(n).fill(undefined);
        (ep.pins ?? []).forEach((p, j) => {
            if (pinRowOf[j] < n) statedBy[pinRowOf[j]] = p.fixed;
        });
        if (parentData && pspec?.rules) {
            const parentRow = new Map(parentData.ids.map((id, k) => [String(id), k]));
            const kids = new Map<number, number[]>();
            for (let i = 0; i < n; i++) {
                const k = parentRow.get(String(parentIds[i]));
                if (k !== undefined) kids.set(k, [...(kids.get(k) ?? []), i]);
            }
            const childPinRng = new Map<string, Stream>();
            for (const [k, list] of kids) {
                const w = parentData.walks[k];
                if (!w) continue;
                for (const step of w.steps) {
                    for (const rule of rulesFor(pspec.rules, step.transition)) {
                        for (const c of rule.conjuncts) {
                            if (c.support !== 'childPin' || c.child !== ep.name) continue;
                            for (const i of c.quantifier === 'exists' ? list.slice(0, 1) : list) {
                                for (const pin of c.pins ?? []) {
                                    if (statedBy[i]?.has(pin.segments[0])) continue;
                                    const key = pin.segments.join('.');
                                    let rng = childPinRng.get(key);
                                    if (!rng) childPinRng.set(key, (rng = streamFor(ep, 'childPin', key)));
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
            const T = toUnits(curve.outcome.values[key], curve.decimals);
            totalUnits += T;
            const split = exactSplit(T, idxs.length, rng, curve.alpha, shapeOf(ep, curve.path));
            const fitted = fitWithinBounds(split, curve.minUnits, curve.maxUnits);
            if (!fitted.feasible) {
                throw new GenerationInfeasible(`Curve ${curve.outcome.measure} period ${key}: ${idxs.length} rows cannot carry ${curve.outcome.values[key]} within bounds.`, { key, rows: idxs.length, value: curve.outcome.values[key] });
            }
            idxs.forEach((ri, j) => {
                setPath(rows[ri], curve.path, fromUnits(fitted.units[j], curve.decimals));
                pinned[ri].add(curve.path[0]);
            });
            const source = `outcomes: curve ${curve.outcome.measure} by ${curve.outcome.by} [${key}] = ${curve.outcome.values[key]}`;
            if (curve.axis.source === 'own') facts.push({ kind: 'curve_period', table: ep.table, column: curve.column, byColumn: curve.axis.byColumn, period: curve.axis.period, key, units: T, decimals: curve.decimals, source, satisfies: curve.outcome.satisfies });
            else facts.push({ kind: 'sql', description: `SUM(${ep.table}.${curve.column}) for ${curve.axis.period} ${key} of ${curve.axis.parent}.${curve.axis.by} = ${curve.outcome.values[key]}`, sql: `SELECT COALESCE(CAST(ROUND(SUM(c.${quoteIdent(curve.column)}) * POWER(10, ${curve.decimals})) AS BIGINT), 0) FROM ${quoteIdent(ep.table)} c ${parentJoin(ep, parentId)} WHERE ${sqlPeriodExpr(`p.${quoteIdent(curve.axis.byColumn)}`, curve.axis.period)} = ${lit(key)}`, expected: T, tier: 'hard', source, satisfies: curve.outcome.satisfies });
            // `over n rows`: the period holds exactly the rows declared
            const declared = curve.outcome.counts?.[key];
            if (declared !== undefined && curve.axis.source === 'own') {
                facts.push({ kind: 'sql', description: `${ep.table} has ${declared} rows in ${curve.axis.period} ${key} of ${curve.axis.byColumn}`, sql: `SELECT COUNT(*) FROM ${quoteIdent(ep.table)} WHERE ${sqlPeriodExpr(quoteIdent(curve.axis.byColumn), curve.axis.period)} = ${lit(key)}`, expected: declared, tier: 'hard', source: `outcomes: curve ${curve.outcome.measure} by ${curve.outcome.by} [${key}] over ${declared} rows`, satisfies: curve.outcome.satisfies });
            }
        }
        if (curve.axis.source === 'own') facts.push({ kind: 'curve_total', table: ep.table, column: curve.column, units: totalUnits, decimals: curve.decimals, source: `outcomes: curve ${curve.outcome.measure} (sum of periods)`, satisfies: curve.outcome.satisfies });
    }
    for (const total of ep.totals) {
        const rng = streamFor(ep, 'total', total.column);
        const T = toUnits(total.outcome.value, total.decimals);
        const fitted = fitWithinBounds(exactSplit(T, n, rng, total.alpha, shapeOf(ep, total.path)), total.minUnits, total.maxUnits);
        if (!fitted.feasible) throw new GenerationInfeasible(`Total ${total.outcome.measure}: ${n} rows cannot carry ${total.outcome.value} within bounds.`, {});
        rows.forEach((r, i) => {
            setPath(r, total.path, fromUnits(fitted.units[i], total.decimals));
            pinned[i].add(total.path[0]);
        });
        facts.push({ kind: 'curve_total', table: ep.table, column: total.column, units: T, decimals: total.decimals, source: `outcomes: total ${total.outcome.measure} = ${total.outcome.value}`, satisfies: total.outcome.satisfies });
    }

    const data: EntityData = { plan: ep, rows, ids, byId, parentIds, childrenOf, startAt, walks, pinned, supplied: ep.supplied ? new Set(ep.supplied.keys()) : undefined, ...(pins.length ? { pinRows: pinRowOf } : {}) };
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
    // Fields the lifecycle owns stay null when a row's walk never set them (informative
    // missingness, derived from the spec rather than declared)...
    const walkManaged = ep.machine ? managedFields(construct, index, ep.machine) : new Set<string>();
    // ... except those with a declared default: they hold it from the row's creation until a step sets them
    const managedInitial = managedInitialOf(ep, index);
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
    // a field the model also declares as the identity (`identity username` and `fields { username … }`) is the identity
    const fields = (order ? order.map(name => (construct.fields ?? []).find(f => f.name === name)!).filter(Boolean) : construct.fields ?? []).filter(f => f.name !== ep.identity.name);
    // late fields read through a reference, or are copied through one: drawn after the references are chosen
    const late = plan.lateFields.get(ep.name);
    /** The rows that are the scenario's pins (a re-entry's own rows are not). */
    const pinRows = new Set((ep.pins ?? []).flatMap((p, j) => (p.order !== undefined && pinRowOf[j] < n ? [pinRowOf[j]] : [])));
    /** The members of a value a pin states in part: the default, else null when optional; nested values alike. */
    const unstatedMembers = (vt: ConstructModel, value: Record<string, unknown>): void => {
        for (const m of vt.fields ?? []) {
            const mt = index.typeOf(m.type);
            const v = value[m.name];
            if (v !== undefined) {
                if (mt.kind === 'value' && v && typeof v === 'object' && !Array.isArray(v)) {
                    const inner = index.values.get(mt.name);
                    if (inner) unstatedMembers(inner, v as Record<string, unknown>);
                }
                continue;
            }
            const d = index.defaultOf(m);
            if (d !== undefined) value[m.name] = d;
            else if (index.constraintsOf(m).optional) value[m.name] = null;
        }
    };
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
                // a value a pin states in part: the members it leaves out take their default, else stay empty when optional
                if (vt && pinRows.has(i)) unstatedMembers(vt, existing as Record<string, unknown>);
                if (vt) rows[i][field.name] = genValue(vt, rng, ctx, existing as Record<string, unknown>, siteOf(i, [field.name]));
                keepsModel(i);
                continue;
            }
            if (pinned[i].has(field.name) || existing !== undefined) {
                keepsModel(i);
                continue;
            }
            if (walkManaged.has(field.name) && walks[i] && field.name !== ep.clock && !walks[i]!.opaque.includes(field.name)) {
                // the walk did not set it: the row still holds what it was created with, its declared default (null without one)
                const initial = managedInitial.get(field.name);
                if (initial !== undefined) {
                    rows[i][field.name] = initial;
                    pinned[i].add(field.name);
                } else {
                    // null, not undefined: an invariant read before the row is written must see it absent
                    // (undefined reads as "not known yet" and lets `paidAt is defined or amount = 0` pass unrepaired)
                    rows[i][field.name] = null;
                }
                keepsModel(i);
                continue;
            }
            // a slot a pin does not state takes the model's default, else stays empty when optional (no null rate):
            // what the author leaves out of a story is what the model gives it (SYNTH-METAMODEL.md, Pin, Not stated)
            if (pinRows.has(i) && !walks[i]?.opaque.includes(field.name) && !(c.immutable && startAt[i] && t.kind === 'primitive' && (t.primitive === 'datetime' || t.primitive === 'date'))) {
                const d = index.defaultOf(field);
                if (d !== undefined) {
                    rows[i][field.name] = d;
                    pinned[i].add(field.name);
                    keepsModel(i);
                    continue;
                }
                if (c.optional) {
                    rows[i][field.name] = null;
                    keepsModel(i);
                    continue;
                }
            }
            // a field the walk last assigned from what it cannot evaluate (`amount = command.amount`) is drawn as an
            // ordinary field of its type and constraints: the step gave it a value, synthy does not know which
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

    // --- a path a copy takes as its target's identity is unique, as an identity is: a repeat drawn again ------
    for (const path of ep.uniquePaths ?? []) {
        const segs = path.split('.');
        const seen = new Set<string>();
        const repeats: number[] = [];
        // the pinned rows keep theirs, and are seen first
        const order = [...rows.keys()].sort((a, b) => Number(pinned[b].has(segs[0])) - Number(pinned[a].has(segs[0])));
        for (const i of order) {
            const v = getPath(rows[i], segs);
            if (v === undefined || v === null) continue;
            if (seen.has(String(v))) repeats.push(i);
            else seen.add(String(v));
        }
        // a number takes the first free one from the smallest drawn (the gaps first, so its bounds mostly hold)
        let next = Math.min(...[...seen].map(Number).filter(Number.isFinite), Number.POSITIVE_INFINITY);
        if (!Number.isFinite(next)) next = 1;
        for (const i of repeats) {
            const v = getPath(rows[i], segs);
            let fresh: unknown;
            if (typeof v === 'number') {
                while (seen.has(String(next))) next++;
                fresh = next++;
            } else {
                let k = 2;
                while (seen.has(`${String(v)}-${k}`)) k++;
                fresh = `${String(v)}-${k}`;
            }
            seen.add(String(fresh));
            setPath(rows[i], segs, fresh);
        }
    }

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
            const free = (field: string) => !fixed.has(field) && !pinned[i].has(field) && !(managedHere.has(field) && walks[i] && !walks[i]!.opaque.includes(field));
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
    const world = new RowWorld(ctx.index, store);
    return (i, category) => {
        for (const r of rules) {
            if (r.category !== category) continue;
            const v = evaluateIn(ctx.index, r.body, ep.construct, world.view(data, data.rows[i]), ctx.asOf, { params: r.params, world });
            if (v === false) return false;
        }
        return true;
    };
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
                if ((c.support === 'children' || c.support === 'childPin') && c.minChildren && c.minChildren.entity === child.name && !c.minChildren.implied) min = Math.max(min, c.minChildren.min);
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
            const snaps = pw ? rowSnaps(p.plan, p.rows[pi], pw.steps, managedParent, managedInitialOf(p.plan, ctx.index)) : [{ exists: true, row: p.rows[pi] }];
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
function snapshotAt(data: EntityData, ti: number, at: number, cache: Map<number, Snap[]>, managed: Set<string>, initial: ReadonlyMap<string, unknown>): Snap {
    const w = data.walks[ti];
    if (!w) return { exists: true, row: data.rows[ti] };
    let snaps = cache.get(ti);
    if (!snaps) cache.set(ti, (snaps = rowSnaps(data.plan, data.rows[ti], w.steps, managed, initial)));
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
    // the invariants the row's target alone must satisfy (`every line in lines { line.product.available = true }`):
    // read on the target as it ends, they narrow the candidates for every row, walked or not
    const invariantNeeds: Conjunct[] = (plan.invariants.rows.get(ep.name) ?? []).filter(x => x.kind === 'reference' && x.ref?.column === ref.column).map(x => ({ expr: x.expr, text: x.text, bindings: x.bindings, support: 'eligibility' as const, ref }));
    if (!rules?.rules.some(r => r.conjuncts.some(reads)) && !invariantNeeds.length) return undefined;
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
            const out: { at: number; k: number; c: Conjunct }[] = invariantNeeds.map(c => ({ at: own.startAt[i]?.getTime() ?? 0, k: -1, c }));
            if (!w || !rules) return out;
            w.steps.forEach((s, k) => {
                for (const r of rulesFor(rules, s.transition)) for (const c of r.conjuncts) if (reads(c)) out.push({ at: s.at.getTime(), k, c });
            });
            return out;
        },
        pick(i: number, needs: { at: number; k: number; c: Conjunct }[], rng: Stream): string | number {
            const statics: Conjunct[] = [];
            const dynamic: typeof needs = [];
            for (const nd of needs) {
                // an invariant's need is read on the target's final row, as the invariant is about the end
                if (nd.k >= 0 && !isStatic(nd.c)) dynamic.push(nd);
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
            const step = needs.find(nd => nd.k >= 0);
            const fail = () => new GenerationInfeasible(`${ep.name} ${String(own.rows[i][ep.identity.name])}: no ${ref.target} satisfies ${needs.map(nd => nd.c.text).join(' and ')}${step ? ` when it takes "${own.walks[i]!.steps[step.k].on}"` : ''}.`, { entity: ep.name, target: ref.target });
            const t = own.startAt[i]?.getTime();
            if (!dynamic.length) {
                if (!candidates.length) throw fail();
                if (own.before && own.popular) return own.before.chooseZipf(t, rng, own.popular.exponent ?? 1, own.ranking, candidates, key);
                return own.before ? own.before.choose(t, rng, candidates, key) : rng.pick(candidates);
            }
            const selfSnaps = rowSnaps(ep, own.rows[i], own.walks[i]!.steps, ownManaged, managedInitialOf(ep, ctx.index));
            const pi = perParent ? perIndex.get(own.parentIds[i]!) : undefined;
            const ok = (id: string | number) => {
                const ti = targetIndex.get(id)!;
                return dynamic.every(nd => {
                    const parents = new Map<string, Snap>([[ref.target, snapshotAt(target, ti, nd.at, targetSnaps, targetManaged, managedInitialOf(target.plan, ctx.index))]]);
                    if (perParent && pi !== undefined) parents.set(perParent.plan.name, snapshotAt(perParent, pi, nd.at, perSnaps, perManaged, managedInitialOf(perParent.plan, ctx.index)));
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
                facts.push({ kind: 'sql', description: `${ep.name} "${rule.label}"${where}: ${rule.name} held when it fired (${c.text})`, sql, expected: 0, tier: unmetLinks.get(c) ? 'advisory' : 'hard', source: `precondition ${ep.name}.${rule.name}${rule.reason ? ` rejects "${rule.reason}"` : ''}`, satisfies: rule.satisfies });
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
            const world = new RowWorld(ctx.index, store);
            for (let i = 0; i < data.rows.length; i++) {
                if (data.pinned[i].has(lhsRel[0])) continue;
                const v = evaluateIn(ctx.index, eq.rhs, ep.construct, world.view(data, data.rows[i]), ctx.asOf, { params: inv.params ?? [], world });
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

/**
 * The other machines of an entity with several (docs/OPERATION_SEMANTICS.md R4.3, R4.8): carried through every step the
 * log holds on each row, in time order, the walked machine's and the commands that take part in another machine
 * only (a reaction's `NotifyOrderConfirmation` on a notification machine). Each takes that machine's transition from
 * the state it is in, the first in declaration order; the row's state field ends in the state it leaves. A step the
 * machine has no candidate for is one the interpreter refuses: the rows where the generator logged one are said
 * (SYN-W022), as the walk could not see a command a reaction adds.
 */
function otherMachinesPass(plan: Plan, ctx: GenContext, store: Map<string, EntityData>, commands: Row[], transitions: Row[], warnings: Conflict[], anchor?: Anchor, facts: Fact[] = []): void {
    const index = ctx.index;
    const asOfMs = plan.asOf.getTime();
    // a command the pass adds counts in the certificate's question on the commands' names
    const counted = (name: string) => {
        const f = facts.find(x => x.kind === 'category_count' && (x as { table?: string }).table === COMMANDS && (x as { value?: unknown }).value === name) as { count: number } | undefined;
        if (f) f.count++;
        else facts.push({ kind: 'category_count', table: COMMANDS, column: 'name', value: name, count: 1, source: `command ${name}: an own operation of a second machine, walked (SYN-W022)` } as Fact);
    };
    for (const ep of plan.order) {
        const c = ep.construct;
        const machines = c.stateMachines ?? [];
        if (!ep.machine || machines.length < 2) continue;
        const data = store.get(ep.name)!;
        const walked = ep.machine.transitions;
        const inWalked = (label: string) => walked.some(t => namesOperation(c, index, t.on, label));
        const others = machines.filter(sm => sm.name !== ep.machine!.name).map(sm => ({ sm, binding: index.stateBinding(c, sm) }));
        const takesPart = (sm: StateMachineModel, label: string) => (sm.transitions ?? []).some(t => namesOperation(c, index, t.on, label));
        // the steps of each row: the walked machine's transitions, and the commands of operations outside it
        const timeline = new Map<string, { label: string; at: number; walked: boolean }[]>();
        const push = (id: string, x: { label: string; at: number; walked: boolean }) => {
            const list = timeline.get(id);
            if (list) list.push(x);
            else timeline.set(id, [x]);
        };
        for (const t of transitions) if (t.entity === ep.name && t.machine === ep.machine.name) push(String(t.entity_id), { label: String(t.on_label), at: (t.at as Date).getTime(), walked: true });
        for (const cmd of commands) {
            if (cmd.about !== ep.name || cmd.about_id === null || cmd.about_id === undefined) continue;
            const op = (c.operations ?? []).find(o => o.on === cmd.name);
            if (!op || inWalked(op.name) || !others.some(o => takesPart(o.sm, op.name))) continue;
            push(String(cmd.about_id), { label: op.name, at: (cmd.at as Date).getTime(), walked: false });
        }
        const refused = new Map<string, number>();
        data.rows.forEach((row, i) => {
            const id = String(data.ids[i]);
            const steps = (timeline.get(id) ?? []).sort((a, b) => a.at - b.at || Number(b.walked) - Number(a.walked));
            if (!steps.length) return;
            for (const { sm, binding } of others) {
                const stateOf = (literal: unknown) => (sm.states ?? []).map(s => s.name).find(s => (binding?.literalOf[s] ?? s) === literal);
                let state = START;
                const own = ownTransitions(c, index, sm, ep.machineModel ?? index.machine(c));
                const rng = anchor?.stream(ep.name, 'own', sm.name, id);
                // an own operation of the machine, as a step of the row at `at`: its command and its transition (SYN-W022)
                const takeOwn = (x: TransitionModel, at: number) => {
                    transitions.push({ entity: ep.name, entity_id: id, machine: sm.name, from_state: state, to_state: x.to, on_label: x.on, at: new Date(at) });
                    const op = index.operationByLabel(c, x.on);
                    if (op?.on && rng) {
                        commands.push({ id: rng.uuid(), name: op.on, about: ep.name, about_id: id, at: new Date(at), caused_by: null });
                        counted(op.on);
                    }
                    state = x.to;
                };
                // instants for n steps strictly between two, whole seconds apart; none when there is no room
                const between = (lo: number, hi: number, n: number): number[] | undefined => {
                    const out: number[] = [];
                    for (let j = 1; j <= n; j++) out.push(Math.floor((lo + (j * (hi - lo)) / (n + 1)) / 1000) * 1000);
                    return out.every((x, j) => x > lo && x < hi && (j === 0 || x > out[j - 1])) ? out : undefined;
                };
                let prevAt = steps[0].at;
                steps.forEach((s, k) => {
                    if (takesPart(sm, s.label)) {
                        // the machine's own operations it needs to take this step, between the row's step before and this one
                        if (state !== START && rng) {
                            const run = ownPath(own, state, st => (sm.transitions ?? []).some(x => x.from === st && namesOperation(c, index, x.on, s.label)));
                            const at = run?.length ? between(prevAt, s.at, run.length) : undefined;
                            if (run?.length && at) run.forEach((x, j) => takeOwn(x, at[j]));
                        }
                        const t = (sm.transitions ?? []).find(x => x.from === state && namesOperation(c, index, x.on, s.label));
                        if (!t) {
                            refused.set(sm.name, (refused.get(sm.name) ?? 0) + 1);
                            return;
                        }
                        transitions.push({ entity: ep.name, entity_id: id, machine: sm.name, from_state: state, to_state: t.to, on_label: t.on, at: new Date(s.at) });
                        state = t.to;
                    } else if (k === 0 && state === START && binding) {
                        // a creation that names no start transition of this machine: the state its field is created with (R4.3)
                        state = stateOf(certainSets(c, index, s.label, new Date(s.at))[binding.field.name] ?? index.defaultOf(binding.field)) ?? START;
                    }
                    prevAt = s.at;
                });
                // then a few of its own operations after the row's last step, so that the states they alone reach appear
                if (rng && state !== START && own.length) {
                    const n = rng.int(0, 2);
                    const at = n ? between(prevAt, asOfMs, n) : undefined;
                    for (let j = 0; at && j < n; j++) {
                        const can = own.filter(x => x.from === state);
                        if (!can.length) break;
                        takeOwn(can[rng.int(0, can.length - 1)], at[j]);
                    }
                }
                if (binding && state !== START) row[binding.field.name] = binding.literalOf[state] ?? state;
            }
        });
        for (const [name, n] of refused) {
            warnings.push({
                code: 'SYN-W022',
                severity: 'warning',
                message: `${c.name}.${name}: ${n} step${n === 1 ? '' : 's'} the log holds on ${c.name} rows ${n === 1 ? 'takes' : 'take'} part in ${name} where it has no transition for ${n === 1 ? 'it' : 'them'}: the interpreter refuses ${n === 1 ? 'that step' : 'those steps'} (R4.8); a command a reaction adds is not seen by the walk.`,
                declarations: [`${c.name}.stateMachines.${name}`],
            });
        }
    }
}

function materializeLogs(plan: Plan, ctx: GenContext, store: Map<string, EntityData>, anchor: Anchor, events: Row[], commands: Row[], transitions: Row[], facts: Fact[]): void {
    const causality = plan.coupling.causality;
    // the rows as the semantic core reads them, for payloads and guards
    const logWorld = new RowWorld(ctx.index, store);
    const latencyMs = causality.latencySeconds * 1000;
    const asOfMs = plan.asOf.getTime();
    const eventCounts = new Map<string, number>();
    /** The occurrences of recurring temporal events, by id. */
    const recurring = new Set<string>();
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
            const self = w.events.length ? logWorld.view(data, data.rows[i]) : undefined;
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
                    for (const [field, node] of Object.entries(e.assignments)) payload[field] = payloadValue(evaluateIn(ctx.index, node, ep.construct, self, e.at, { world: logWorld, bound: commandBound(ctx, s.command) }));
                    emittedAt[k].push(addEvent({ id: idRng.uuid(), name: e.name, about: ep.name, aboutId: id, data, row: i, at: e.at, payload, depth: 0 }, (cmd?.id as string | undefined) ?? null));
                }
            });
            // deadlines: a temporal event fires when its offset has passed and its guard holds then
            for (const d of b?.deadlines ?? []) {
                const temporal = causality.temporal.get(d.temporal);
                const refEvent = (temporal?.anchor as { reference?: string } | undefined)?.reference;
                w.steps.forEach((s, j) => {
                    if (!d.refLabels.has(s.on)) return;
                    // a month, a year, a business day: on the calendar, as the interpreter's agenda places it (R7.2)
                    const at = d.calendar ? addCalendar(s.at.getTime(), d.calendar.amount, d.calendar.unit)! : s.at.getTime() + d.offsetSeconds * 1000;
                    if (at >= asOfMs) return;
                    if (d.guard) {
                        const snaps = rowSnaps(ep, data.rows[i], w.steps, managed, managedInitialOf(ep, ctx.index));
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
            facts.push({ kind: 'sql', description: `${TRANSITIONS} of ${ep.name} end in the state its row carries`, sql: `SELECT COUNT(*) FROM "${ep.table}" t JOIN (SELECT entity_id, arg_max("to_state", "at") AS last_state FROM "${TRANSITIONS}" WHERE "entity" = '${ep.name}'${machineFilter(ep, quoteIdent(TRANSITIONS))} GROUP BY "entity_id") s ON CAST(t."${ep.identity.name}" AS VARCHAR) = s."entity_id" ${stateTail}`, expected: 0, tier: 'hard', source: `walk of ${ep.name}.${ep.machine.name}` });
        }
    }

    // recurring temporal events, on their schedule
    for (const [name, ev] of causality.temporal) {
        const anchorSpec = (ev.anchor ?? {}) as { kind?: string; schedule?: string };
        if (anchorSpec.kind !== 'recurring' || !anchorSpec.schedule) continue;
        const cron = parseCron(anchorSpec.schedule);
        if (!cron) continue;
        const rng = anchor.stream('temporal', name);
        // at a tick, an event about E is raised once for each instance of E whose guard holds, in creation order; one
        // without `about` once, when its guard holds (docs/OPERATION_SEMANTICS.md R7.4, R7.5; Q11). The guard reads the
        // instance as it stands at the tick: a walked row as its walk left it by then (its state, the fields its steps
        // set), the steps at that very instant not yet taken, as a deadline's guard reads it
        const about = typeof ev.about === 'string' ? ev.about : undefined;
        const of = about ? store.get(about) : undefined;
        const guard = ev.guard ? parseExpr(ev.guard) : undefined;
        const order = of ? of.rows.map((_r, i) => i).sort((a, b) => (of.startAt[a]?.getTime() ?? 0) - (of.startAt[b]?.getTime() ?? 0) || a - b) : [];
        const managedAbout = of?.plan.machine ? managedOf(of.plan, ctx.index) : undefined;
        const initialAbout = of?.plan.machine ? managedInitialOf(of.plan, ctx.index) : undefined;
        const snapsOf = new Map<number, Snap[]>();
        const rowAt = (i: number, at: Date): Row | undefined => {
            const w = of!.walks[i];
            if (!guard || !w || !managedAbout) return of!.rows[i];
            let snaps = snapsOf.get(i);
            if (!snaps) snapsOf.set(i, (snaps = rowSnaps(of!.plan, of!.rows[i], w.steps, managedAbout, initialAbout)));
            let c = 0;
            while (c < w.steps.length && w.steps[c].at.getTime() < at.getTime()) c++;
            return snaps[c].exists ? snaps[c].row : undefined;
        };
        for (const at of cronOccurrences(cron, plan.horizon.from, new Date(Math.min(plan.horizon.to.getTime(), asOfMs)), 20_000)) {
            if (of) {
                for (const i of order) {
                    if ((of.startAt[i]?.getTime() ?? 0) > at.getTime()) continue;
                    const row = rowAt(i, at);
                    if (!row) continue;
                    if (guard && evaluateIn(ctx.index, guard, of.plan.construct, logWorld.view(of, row), at, { world: logWorld }) !== true) continue;
                    recurring.add(addEvent({ id: rng.uuid(), name, about, aboutId: of.ids[i], data: of, row: i, at, payload: declaredPayload(ctx, name, of.plan, of, i, at), depth: 0 }, null).id);
                }
                continue;
            }
            if (guard && evaluateIn(ctx.index, guard, ev, {}, at, { world: logWorld }) !== true) continue;
            recurring.add(addEvent({ id: rng.uuid(), name, at, payload: {}, depth: 0 }, null).id);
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
    for (let head = 0; head < queue.length; head++) {
        const occ = queue[head];
        for (const r of causality.byTrigger.get(occ.name) ?? []) {
            if (r.drivesTransition) continue;
            // a command no operation of this model handles goes to another context: it is issued, its effects are elsewhere
            const creating = !!r.operation && !!r.owner && createsOwner(r.operation, ctx.index.construct(r.owner)!);
            const targets = r.owner ? reactionTargets(plan, ctx, store, r.owner, occ, positions, creating) : [{ about: undefined as unknown as string }];
            for (const target of targets) {
                if (r.guard && guardValue(ctx, logWorld, r.guard, r.owner, target, occ) !== true) continue;
                const at = new Date(occ.at.getTime() + 1000 * reactionRng.int(1, Math.max(1, causality.latencySeconds)));
                if (at.getTime() >= asOfMs) continue;
                const cmd = addCommand({ id: reactionRng.uuid(), name: r.command, about: target.about ?? null, about_id: target.id === undefined ? null : String(target.id), at, caused_by: occ.id });
                logged.set(r.name, (logged.get(r.name) ?? 0) + 1);
                if (target.id === undefined || occ.depth >= 4 || !r.operation || !r.owner) continue;
                const owner = ctx.index.construct(r.owner)!;
                const self = target.data ? logWorld.view(target.data, target.data.rows[target.row!]) : undefined;
                for (const e of stepEffect(owner, ctx.index, r.operation.name).emits) {
                    const payload: Row = {};
                    for (const [field, node] of Object.entries(e.payload)) payload[field] = self ? payloadValue(evaluateIn(ctx.index, node, owner, self, at, { world: logWorld, bound: commandBound(ctx, r.command) })) : null;
                    const next = addEvent({ id: reactionRng.uuid(), name: e.event, about: target.about, aboutId: target.id, data: target.data, row: target.row, at, payload, depth: occ.depth + 1 }, cmd.id as string);
                    queue.push(next);
                }
            }
        }
    }

    // `recurring-events with-effects`: an occurrence that causes no step the document holds (no command a reaction
    // issues, no event it counts from) is left out, so that a story is not crowded with occurrences that change nothing
    if (plan.recurringEvents === 'with-effects' && recurring.size) {
        const causes = new Set<string>();
        for (const c of commands) if (c.caused_by) causes.add(String(c.caused_by));
        for (const e of events) if (e.caused_by) causes.add(String(e.caused_by));
        for (let i = events.length - 1; i >= 0; i--) {
            const e = events[i];
            if (!recurring.has(String(e.id)) || causes.has(String(e.id))) continue;
            events.splice(i, 1);
            const left = (eventCounts.get(String(e.name)) ?? 1) - 1;
            if (left) eventCounts.set(String(e.name), left);
            else eventCounts.delete(String(e.name));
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
function reactionTargets(plan: Plan, ctx: GenContext, store: Map<string, EntityData>, owner: string, occ: Occurrence, positions: Map<EntityData, Map<string, number>>, creating = false): { about: string; id?: string | number; data?: EntityData; row?: number }[] {
    const target = plan.byName.get(owner);
    if (!target) return ctx.index.services.has(owner) ? [{ about: owner }] : [];
    // an event about no instance names no instance of the owner: a command that creates one needs none, any other
    // would name none and is not run (SYN-W011)
    if (!occ.data || occ.row === undefined) return creating ? [{ about: owner }] : [];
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
/**
 * A reaction's guard, on the state after the step that raised the event (R6.5): the target as the instance, the
 * event by `event` and by its name, the instance it is about by its class's name.
 */
function guardValue(ctx: GenContext, world: RowWorld, guard: Node, owner: string | undefined, target: { about: string; data?: EntityData; row?: number }, occ: Occurrence): unknown {
    const eventType = { k: 'record' as const, name: occ.name };
    const bound: Bound[] = [{ name: 'event', type: eventType, value: occ.payload }];
    if (occ.name !== 'event') bound.push({ name: occ.name, type: eventType, value: occ.payload }, { name: lowerFirst(occ.name), type: eventType, value: occ.payload });
    const source = occ.data && occ.row !== undefined ? world.view(occ.data, occ.data.rows[occ.row]) : undefined;
    const c = (owner ? ctx.index.construct(owner) : undefined) ?? ctx.index.events.get(occ.name);
    if (occ.about && source && occ.about !== c?.name) bound.push({ name: occ.about, type: { k: 'entity', name: occ.about }, value: source }, { name: lowerFirst(occ.about), type: { k: 'entity', name: occ.about }, value: source });
    if (!c) return undefined;
    const self = target.data && target.row !== undefined ? world.view(target.data, target.data.rows[target.row]) : c === ctx.index.events.get(occ.name) ? occ.payload : undefined;
    return evaluateIn(ctx.index, guard, c, self, occ.at, { world, bound });
}

/** A step's command, by `command` and by its name with a lower-case initial: the generator draws no arguments, so its fields read null. */
function commandBound(ctx: GenContext, command: string | undefined): Bound[] {
    if (!command || !ctx.index.commands.has(command)) return [];
    const type = { k: 'record' as const, name: command };
    return [{ name: 'command', type, value: {} }, { name: lowerFirst(command), type, value: {} }];
}

/** A value as an event's payload holds it: an instant in ISO 8601, a reference or an instance by its identity, a list item by item. */
function payloadValue(v: unknown): Row[string] {
    if (v === undefined || v === null) return null;
    if (v instanceof Date) return v.toISOString();
    if (Array.isArray(v)) return v.map(payloadValue) as Row[string];
    if (typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if ('$entity' in o) return o.$id as Row[string];
        if ('$ref' in o) return o.id as Row[string];
        // a value, member by member
        return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, payloadValue(x)])) as Row[string];
    }
    return v as Row[string];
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
            // a member of an optional value is empty whenever the value is (the column says so)
            if (last?.field && !last.field.optional && ctx.index.constraintsOf(last.field).required && !col.nullable) {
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

/** The identity of a pin, by its key: in the row source being generated, or in one generated before it. */
/** A projection's pins (`copy of`), by key: the copy each names, once the projection is generated. */
const copyPinIds = new WeakMap<Plan, Map<string, string | number>>();

function pinIdOf(plan: Plan, store: Map<string, EntityData>, key: string, current: EntityPlan, currentIds: (string | number)[], currentRows: number[]): string | number | null {
    const copied = copyPinIds.get(plan)?.get(key);
    if (copied !== undefined) return copied;
    for (const ep of plan.order) {
        const k = (ep.pins ?? []).findIndex(p => p.key === key);
        if (k < 0) continue;
        if (ep === current) return currentIds[currentRows[k]] ?? null;
        const data = store.get(ep.name);
        if (!data) throw new GenerationInfeasible(`Pin ${key} of ${ep.name} is linked before ${ep.name} is generated.`, { pin: key });
        return data.ids[data.pinRows?.[k] ?? k] ?? null;
    }
    return null;
}

/**
 * References that take several targets generated on their own (AssociationPlan): one link table per reference,
 * `<table>__<reference>` (owner, target, position). A pin's rows hold the pins it links, in the order written; a drawn
 * row a number of distinct targets drawn within the cardinality (at most three beyond its minimum).
 */
/** The `links` preconditions some walked rows could not be linked to satisfy (said in SYN-W007): their question is advisory. */
const unmetLinks = new WeakMap<Conjunct, number>();

function associationPass(plan: Plan, store: Map<string, EntityData>, anchor: Anchor, facts: Fact[], warnings: Conflict[] = []): Table[] {
    const tables: Table[] = [];
    const where = new Map<string, { ep: EntityPlan; k: number }>();
    for (const ep of plan.order) (ep.pins ?? []).forEach((p, j) => where.set(p.key, { ep, k: store.get(ep.name)?.pinRows?.[j] ?? j }));
    const columnType = (ep: EntityPlan): ColumnType => {
        const t = ep.identity.type;
        return t === 'uuid' ? 'uuid' : t === 'int' || t === 'long' ? 'int' : 'string';
    };
    for (const ep of plan.order) {
        const data = store.get(ep.name);
        if (!data || !ep.associations?.length) continue;
        for (const a of ep.associations) {
            const target = store.get(a.target);
            if (!target) continue;
            const rng = anchor.stream(ep.name, 'association', a.name);
            const stated = new Map<number, string[]>();
            (ep.pins ?? []).forEach((p, j) => {
                const m = p.many?.find(x => x.slot === a.name);
                if (m) stated.set(data.pinRows?.[j] ?? j, m.keys);
            });
            const rows: Row[] = [];
            const upper = Math.min(a.max, Math.max(a.min, 3));
            // a quantifier over the list in a walked transition's precondition (links): the targets it may link
            const rules = plan.coupling.walks.get(ep.name)?.rules;
            const demands = (i: number): Conjunct[] => {
                const w = data.walks[i];
                if (!w || !rules) return [];
                const out = new Set<Conjunct>();
                for (const s of w.steps) for (const r of rulesFor(rules, s.transition)) for (const c of r.conjuncts) if (c.support === 'links' && c.association?.name === a.name) out.add(c);
                return [...out];
            };
            const pools = new Map<Conjunct, Set<number>>();
            const eligible = (c: Conjunct) => {
                let pool = pools.get(c);
                if (!pool) {
                    pool = new Set(target.rows.map((_, x) => x).filter(x => (c.pins ?? []).every(pin => pinHolds(pin, pin.segments.reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), target.rows[x])))));
                    pools.set(c, pool);
                }
                return pool;
            };
            const unmet = new Map<Conjunct, number>();
            for (let i = 0; i < data.rows.length; i++) {
                let ids: (string | number)[];
                const keys = stated.get(i);
                const needs = keys ? [] : demands(i);
                if (keys) {
                    ids = keys.map(k => {
                        const w = where.get(k);
                        const id = w ? store.get(w.ep.name)?.ids[w.k] : copyPinIds.get(plan)?.get(k);
                        if (id === undefined) throw new GenerationInfeasible(`${ep.name}.${a.name} links ${k}, which has no row.`, { pin: k });
                        return id;
                    });
                } else if (needs.length) {
                    // every target satisfies each `every`; one at least each `exists`
                    let pool = target.ids.map((_, x) => x);
                    for (const c of needs) if (c.quantifier !== 'exists') pool = pool.filter(x => eligible(c).has(x));
                    const exists = needs.filter(c => c.quantifier === 'exists');
                    const lo = Math.max(a.min, exists.length ? 1 : 0);
                    if (pool.length < lo) {
                        for (const c of needs) unmet.set(c, (unmet.get(c) ?? 0) + 1);
                        pool = target.ids.map((_, x) => x);
                    }
                    const n = Math.min(pool.length, Math.max(lo, a.min + Math.floor(rng.uniform() * (upper - a.min + 1))));
                    const picked = rng.shuffle(pool).slice(0, n);
                    for (const c of exists) {
                        if (picked.some(x => eligible(c).has(x))) continue;
                        const can = pool.filter(x => eligible(c).has(x) && !picked.includes(x));
                        if (can.length && picked.length) picked[0] = can[rng.int(0, can.length - 1)];
                        else if (can.length) picked.push(can[0]);
                        else unmet.set(c, (unmet.get(c) ?? 0) + 1);
                    }
                    ids = picked.map(x => target.ids[x]);
                } else {
                    const n = Math.min(target.ids.length, a.min + Math.floor(rng.uniform() * (upper - a.min + 1)));
                    if (n < a.min) throw new GenerationInfeasible(`${ep.name}.${a.name} takes at least ${a.min} ${a.target}, and ${target.ids.length} are generated.`, {});
                    ids = rng.shuffle(target.ids.map((_, x) => x)).slice(0, n).map(x => target.ids[x]);
                }
                ids.forEach((id, pos) => rows.push({ owner: data.ids[i], target: id, position: pos + 1 }));
            }
            for (const [c, n] of unmet) {
                unmetLinks.set(c, n);
                warnings.push({ code: 'SYN-W007', severity: 'warning', message: `${ep.name}: ${n} row${n === 1 ? '' : 's'} walking a transition whose precondition ${c.text} reads ${a.name} could not link ${a.target} that satisfy it: too few of them do.`, declarations: [`${ep.name}.${a.name}`] });
            }
            const ownerType = columnType(ep);
            const targetType = columnType(target.plan);
            tables.push({
                name: a.table,
                columns: [
                    { name: 'owner', type: ownerType, path: ['owner'], nullable: false, role: 'fk', target: ep.name },
                    { name: 'target', type: targetType, path: ['target'], nullable: false, role: 'fk', target: a.target },
                    { name: 'position', type: 'int', path: ['position'], nullable: false },
                ],
                rows,
            });
            facts.push({ kind: 'fk_integrity', table: a.table, column: 'owner', parentTable: ep.table, parentColumn: ep.identity.name, tier: 'hard', source: a.decl });
            facts.push({ kind: 'fk_integrity', table: a.table, column: 'target', parentTable: target.plan.table, parentColumn: target.plan.identity.name, tier: 'hard', source: a.decl });
            const outside = [a.min > 0 ? `COALESCE(l.n, 0) < ${a.min}` : '', Number.isFinite(a.max) ? `COALESCE(l.n, 0) > ${a.max}` : ''].filter(Boolean).join(' OR ');
            if (outside) facts.push({ kind: 'sql', description: `every ${ep.table} holds ${a.min}..${Number.isFinite(a.max) ? a.max : 'n'} ${a.target} in ${a.name}`, sql: `SELECT COUNT(*) FROM ${quoteIdent(ep.table)} o LEFT JOIN (SELECT "owner", COUNT(*) AS n FROM ${quoteIdent(a.table)} GROUP BY "owner") l ON l."owner" = o.${quoteIdent(ep.identity.name)} WHERE ${outside}`, expected: 0, tier: 'hard', source: a.decl });
        }
    }
    return tables;
}

/** Values a pin takes from another pin (`{ "$pin": "key.path" }`), once both exist; and the pins as the generation writes them. */
function pinsAfter(plan: Plan, store: Map<string, EntityData>): NonNullable<Dataset['pins']> {
    const out: NonNullable<Dataset['pins']> = [];
    const where = new Map<string, { ep: EntityPlan; k: number }>();
    for (const ep of plan.order) (ep.pins ?? []).forEach((p, j) => where.set(p.key, { ep, k: store.get(ep.name)?.pinRows?.[j] ?? j }));
    // values taken from another pin, until none moves: a value may be taken from one taken in turn (a race number
    // copied to the timing's competitor, then to the classification line)
    const takes: { row: Row; path: string[]; from: () => unknown }[] = [];
    for (const ep of plan.order) {
        const data = store.get(ep.name);
        (ep.pins ?? []).forEach((p, j) => {
            const k = data?.pinRows?.[j] ?? j;
            if (!data || k >= data.rows.length) return;
            for (const t of p.taken) {
                // the pin's own identity was taken when it was planned (an identity never moves once rows reference it)
                if (t.path === ep.identity.name) continue;
                const from = where.get(t.key);
                const src = from ? store.get(from.ep.name)?.rows[from.k] : undefined;
                // the source's identity is its row's identity column, under the identity's name
                if (src) takes.push({ row: data.rows[k], path: t.path.split('.'), from: () => getPath(src, t.fromPath.split('.')) });
            }
        });
    }
    for (let pass = 0; pass <= takes.length; pass++) {
        let moved = false;
        for (const t of takes) {
            const v = t.from();
            if (v === undefined || JSON.stringify(getPath(t.row, t.path)) === JSON.stringify(v)) continue;
            setPath(t.row, t.path, v && typeof v === 'object' && !(v instanceof Date) ? structuredClone(v) : v);
            moved = true;
        }
        if (!moved) break;
    }
    for (const ep of plan.order) {
        const data = store.get(ep.name);
        (ep.pins ?? []).forEach((p, j) => {
            const k = data?.pinRows?.[j] ?? j;
            if (!data || k >= data.rows.length) return;
            // a re-entry's own rows stand as pins to be placed, and say nothing: only a pin of the scenario is reported
            if (p.key.includes('#') && p.label === undefined && p.description === undefined && !p.notes.length && !p.taken.length) return;
            out.push({
                key: p.key,
                ...(p.order !== undefined ? { order: p.order } : {}),
                entity: ep.name,
                id: data.ids[k],
                ...(p.label !== undefined ? { label: p.label } : {}),
                ...(p.description !== undefined ? { description: p.description } : {}),
                notes: p.notes,
                taken: p.taken.map(t => ({ path: t.path, key: t.key, entity: where.get(t.key)!.ep.name, id: store.get(where.get(t.key)!.ep.name)!.ids[where.get(t.key)!.k], fromPath: t.fromPath, ...(t.description !== undefined ? { description: t.description } : {}) })),
                // what the pin states of a slot no table holds (a list of values: a track's sectors)
                ...(p.lists ? { stated: p.lists } : {}),
            });
        });
    }
    return out;
}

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

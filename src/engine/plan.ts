/**
 * The generation plan: which tables exist, how many rows each has, in what
 * order they are generated, which outcomes pin which columns, and whether the
 * whole thing is arithmetically possible. Building the plan *is* the
 * soundness and feasibility check; the generator refuses to run without one.
 */
import { planInferences, type InferPlan } from '../infer/plan.js';
import type { ConstructModel, ReferenceModel, StateMachineModel, TransitionModel } from '../domain/model.js';
import { DomainIndex, lowerFirst, parseCardinality, NUMERIC_PRIMITIVES, TEMPORAL_PRIMITIVES, type ResolvedPath } from '../domain/index.js';
import { asEquality, parseExpr } from '../domain/expr.js';
import { sourceOf, type SourceOf } from '../domain/sources.js';
import type { Copy, CurveOutcome, Given, MixOutcome, Period, RateOutcome, Scenario, ShareOutcome, TotalOutcome } from '../scenario/model.js';
import { isPer } from '../scenario/model.js';
import { atomsOf, evalPredicate, parsePredicate, renderPredicate, type Predicate } from '../scenario/predicate.js';
import { getPath } from './eval.js';
import { managedOf } from './conditions.js';
import { instantMs, parseDuration, scenarioSchemaMajor, SCENARIO_SCHEMA_ID, SCENARIO_SCHEMA_MAJOR } from '../scenario/load.js';
import { Conflicts } from '../check/conflicts.js';
import { buildMachine, inferClock, reachableStates, type Machine } from './walk.js';
import { largestRemainder, toUnits } from './apportion.js';
import { isPeriodKey, periodRange } from './periods.js';
import { planCoupling, type Coupling } from './coupling.js';
import { DEFAULT_LATENCY_SECONDS } from './causality.js';
import { DEFAULT_REJECTIONS } from './rejections.js';
import { planInvariants } from './invariants.js';
import { planRealism, vocabularyOf, type ColumnOwner, type FieldRules, type GrammarPlan } from './realism.js';
import { planTyped, type TypedFields } from './typed.js';
import { planGiven, planInstances, type InstanceTable } from './givens.js';
import { acceptsOf, ownedCollectionName } from '../edits/slots.js';
import type { Vocabulary } from '../vocab/index.js';
import type { Distribution } from '../scenario/model.js';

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
    /** Rows per period; empty for an axis keyed by the parent's field, where the parents' periods decide. */
    counts: Record<string, number>;
    /** `own`: a field of the row places it; `parent`: rows take the period of their per parent's field. */
    source: 'own' | 'parent';
    /** The row's clock: the axis its walk starts on. A second own axis places a field the walk does not set. */
    clock: boolean;
    /** `parent` axes: the parent entity. */
    parent?: string;
}

export interface RollupPlan {
    parent: string;
    parentPath: string[];
    child: string;
    childPath: string[];
    source: string;
    /** Requirement ids of the declaring outcome, carried onto the rollup fact. */
    satisfies?: string[];
}

export interface RateAtom {
    path: string[];
    column: string;
    /** Members (enum literals) or true/false. */
    domain: (string | boolean)[];
    /** Driven by the walk (the state column): read, never set by the rate. */
    fixed: boolean;
}

export interface RatePlan {
    outcome: RateOutcome;
    column: string;
    path: string[];
    /** The value rows "in" the rate take; the complement takes other members / false. */
    trueValue: string | boolean;
    otherValues: (string | boolean)[];
    /** Per-period rates: the time axis the periods are read on. */
    axis?: PeriodPlan;
    /** A predicate over several atoms: rows in the rate take a combination that makes it true. */
    compound?: { predicate: Predicate; atoms: RateAtom[]; atomOf: Map<string, number>; columnOfPath: Map<string, string> };
    /** Every column the rate sets. */
    columns: string[];
}

export interface SharePlan {
    outcome: ShareOutcome;
    column: string;
    path: string[];
    isBoolean: boolean;
    /** `given`: one split per value of another column of the row. */
    given?: { column: string; path: string[]; groups: Record<string, Record<string, number>>; literalOf: Record<string, string | boolean> };
}

export interface CurvePlan {
    outcome: CurveOutcome;
    column: string;
    path: string[];
    /** The decimals its sum is split in: none for an integer measure, the scenario's otherwise. */
    decimals: number;
    minUnits?: number;
    maxUnits?: number;
    alpha: number;
    axis: PeriodPlan;
}

export interface TotalPlan {
    outcome: TotalOutcome;
    column: string;
    path: string[];
    /** The decimals its sum is split in: none for an integer measure, the scenario's otherwise. */
    decimals: number;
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
    /** The clock's period axis, when an outcome is declared per period of it. */
    periods?: PeriodPlan;
    /** Other own period axes: fields the walk does not set, placed in their declared periods. */
    axes: PeriodPlan[];
    curves: CurvePlan[];
    totals: TotalPlan[];
    shares: SharePlan[];
    mix?: MixOutcome;
    rates: RatePlan[];
    rollupsAsParent: RollupPlan[];
    rollupAsChild?: RollupPlan;
    singleRefs: SingleRef[];
    /** Rows whose clocks fall in [since, horizon end): they existed before the window. */
    since?: Date;
    /** Given rows: the table columns the given supplies, each with the file column it comes from. */
    supplied?: Map<string, string>;
    /** Given rows, read and checked against the model (values nested by path, typed). */
    givenRows?: Record<string, unknown>[];
    /** The file the given rows came from, or `rows`. */
    givenOrigin?: string;
    /** uuid fields named `<Entity>Id` pointing at a planned entity; advisory FK. */
    inferredFks: { column: string; parent: string; deferred?: boolean }[];
    dependsOn: string[];
    /** A projection (SYNTH-METAMODEL.md, Copy): its rows are copies of its source's, made at each run of its schedule. */
    copy?: CopyPlan;
    /** The pins of this row source (SYNTH-METAMODEL.md, Pin): its first rows, in the scenario's order. */
    pins?: PinPlan[];
    /** A re-entry (SYNTH-METAMODEL.md, Copy): its rows are typed again from its source's, once, after a delay. */
    reentry?: ReentryPlan;
    /** Pins of a copy's target (`copy of <key>`): the copy of a pinned source row, with what the pin states. */
    copyPins?: CopyPinPlan[];
    /** References that take several targets generated on their own (not per this row source): kept in a link table. */
    associations?: AssociationPlan[];
    /** Paths a copy maps to its target's identity: drawn unique, as an identity must be (`code.code`). */
    uniquePaths?: string[];
}

/**
 * A reference that takes several targets of a row source generated on its own (`seasons : Season 0..n`):
 * the pairs live in a link table `<table>__<reference>` (owner, target, position), drawn for each row within the
 * cardinality, stated for a pin.
 */
export interface AssociationPlan {
    name: string;
    target: string;
    min: number;
    max: number;
    table: string;
    decl: string;
}

/**
 * A pin of a copy's target (SYNTH-METAMODEL.md, Pin, copy of): the copy of the pinned source row `of` names. On a
 * re-entry its values replace what the copy would write (drift included), its other copied fields are copied without
 * drift; on a projection it carries a label, a description and notes only.
 */
export interface CopyPinPlan {
    key: string;
    order: number;
    /** The key of the pinned source row it copies. */
    of: string;
    /** A re-entry's values, nested by path as stated (typed with the row); null states an absent value. */
    values: Record<string, unknown>;
    id?: string | number;
    label?: string;
    description?: string;
    notes: { path?: string; label: string; detail?: string; holds?: boolean }[];
    decl: string;
}

/** A re-entry: the source it is typed from, which rows, the delay, the fields and their drift. */
export interface ReentryPlan {
    source: string;
    where?: Predicate;
    minMs: number;
    maxMs: number;
    fields: { field: string; from?: string; drift?: { kind: 'retyped' | 'mistyped' | 'omitted'; rate?: number } }[];
    /** The copy's description: the label of the same values it writes. */
    description?: string;
    decl: string;
}

/** A pin, read against the model: its fixed values (typed, nested by path), its links, its history, its notes. */
export interface PinPlan {
    key: string;
    /** Its place among the scenario's pins (absent for a re-entry's own rows). */
    order?: number;
    /** The identity, typed; drawn when absent. */
    id?: string | number;
    values: Record<string, unknown>;
    /** The top-level slots the pin fixes. */
    fixed: Set<string>;
    /** A reference's column and the pin it points at (null: none). */
    links: { column: string; key: string | null }[];
    /** A reference that takes several targets: the pins it points at (written on the individual; no table holds it). */
    many?: { slot: string; keys: string[] }[];
    /** Lists of values the pin states, as stated (no table holds them; the document does). */
    lists?: Record<string, unknown>;
    /** Values read on another pin once both exist: `{ path, from: key, fromPath }`. */
    taken: { path: string; key: string; fromPath: string; description?: string }[];
    /** The states it went through: the transitions taken, each at its instant (the first from `[*]`). */
    history?: { path: TransitionModel[]; at: Date[] };
    /** The state it ends in, when the pin states it without a history: the walk is drawn to it. */
    state?: string;
    /** An owned part: the key of the pin it is placed in (its row source is generated `per` that pin's). */
    owner?: string;
    /** The instant the row begins (a re-entry's: when it is typed in). */
    startAt?: Date;
    label?: string;
    description?: string;
    notes: { path?: string; label: string; detail?: string; holds?: boolean }[];
    decl: string;
}

/** A projection: the source it copies, which rows, which fields, when it runs, and the adapter that runs it. */
export interface CopyPlan {
    source: string;
    where?: Predicate;
    /** The runs: every `everyMs` from the horizon's start, at `atMinutes` after midnight UTC when given; none: at each change. */
    everyMs?: number;
    atMinutes?: number;
    fields: { field: string; from?: string; drift?: { kind: 'retyped' | 'mistyped' | 'omitted'; rate?: number } }[];
    /** The `projected-by` service. */
    operation?: string;
    /** The copy's description: the label of the same values it writes. */
    description?: string;
    decl: string;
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
    /** Walkable paths per machine and the joint walks of coupled rows. */
    coupling: Coupling;
    /** Rejected commands to generate per precondition. */
    rejections: number;
    /** Which occurrences of a recurring temporal event the log keeps: all, or those that cause a step. */
    recurringEvents: 'all' | 'with-effects';
    /** What the generator does with each invariant and agreement. */
    invariants: ReturnType<typeof planInvariants>;
    /** The vocabulary pack text columns draw from. */
    vocabulary: Vocabulary;
    /** Word lists by field path. */
    words: Map<string, string[]>;
    /** Unconditional distribution hints by field path (uniform, lognormal, zipf). */
    hints: Map<string, Distribution>;
    /** Every distribution rule by field path, conditional or not (src/engine/realism.ts). */
    rules: Map<string, FieldRules>;
    /** Grammars by field path. */
    grammars: Map<string, GrammarPlan>;
    /** Per entity whose rules read its own fields, or with late fields: its top-level fields in generation order. */
    fieldOrder: Map<string, string[]>;
    /** Per entity: the top-level fields drawn after the references are chosen (src/engine/realism.ts). */
    lateFields: Map<string, Set<string>>;
    /** Given instances of enums of a value type, by value type. */
    instances: Map<string, InstanceTable>;
    /** Which kind, pattern or heuristic makes each text field (src/engine/typed.ts). */
    typed: TypedFields;
    /** The text fields a language model writes after the run (src/infer/plan.ts); the run gives each its fallback. */
    inferences: InferPlan[];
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

    // --- the document and its options (the same rules, codes and words as the .synth editor) ---
    const schemaVersion = scenarioSchemaMajor(scenario.$schema);
    if (schemaVersion !== undefined && schemaVersion !== SCENARIO_SCHEMA_MAJOR) {
        conflicts.warning('SYN-W010', `$schema names ${scenario.$schema}; this synthy reads synth-scenario ${SCENARIO_SCHEMA_MAJOR} and reads the document as such.`, [`$schema = ${scenario.$schema}`], {
            remedy: `Use $schema ${SCENARIO_SCHEMA_ID}, or a synthy that reads that version.`,
        });
    }
    if (scenario.options?.alpha !== undefined && !(scenario.options.alpha > 0)) conflicts.error('SYN-E015', 'alpha must be positive.', [`options.alpha = ${scenario.options.alpha}`]);
    if (scenario.options?.decimals !== undefined && !(Number.isInteger(decimals) && decimals >= 0 && decimals <= 9)) conflicts.error('SYN-E015', 'decimals must be an integer from 0 to 9.', [`options.decimals = ${scenario.options.decimals}`]);
    if (scenario.options?.nullRate !== undefined && !(nullRate >= 0 && nullRate <= 1)) conflicts.error('SYN-E015', 'nullRate is a probability in [0, 1].', [`options.nullRate = ${scenario.options.nullRate}`]);

    // --- time frame -----------------------------------------------------------
    // ISO dates and date-times; one without an offset is UTC, never the machine's zone
    const instant = (text: string) => new Date(instantMs(text) ?? Date.parse(text));
    let horizon: { from: Date; to: Date };
    if (scenario.horizon) {
        horizon = { from: instant(scenario.horizon.from), to: instant(scenario.horizon.to) };
    } else {
        horizon = { from: new Date(Date.UTC(2024, 0, 1)), to: new Date(Date.UTC(2025, 0, 1)) };
        conflicts.warning('SYN-W004', 'No horizon declared; clocks default to the calendar year 2024.', ['scenario.horizon'], {
            remedy: 'Declare horizon: { from, to } so timestamps land where you expect.',
        });
    }
    const asOf = scenario.asOf ? instant(scenario.asOf) : new Date(horizon.to.getTime());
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
    let latencySeconds = DEFAULT_LATENCY_SECONDS;
    if (scenario.options?.reactionLatency !== undefined) {
        try {
            latencySeconds = Math.round(parseDuration(scenario.options.reactionLatency) / 1000);
            if (latencySeconds < 1) conflicts.error('SYN-E015', 'reactionLatency must be at least one second.', [`options.reactionLatency = ${scenario.options.reactionLatency}`]);
        } catch {
            conflicts.error('SYN-E015', `Cannot parse reactionLatency "${scenario.options.reactionLatency}".`, ['options.reactionLatency']);
        }
    }
    const rejections = scenario.options?.rejections ?? DEFAULT_REJECTIONS;
    if (!(Number.isInteger(rejections) && rejections >= 0 && rejections <= 1000)) conflicts.error('SYN-E015', 'rejections must be an integer from 0 to 1000.', [`options.rejections = ${scenario.options?.rejections}`]);

    // --- entities --------------------------------------------------------------
    const byName = new Map<string, EntityPlan>();
    const givensByEntity = new Map<string, Given>();
    const instances = new Map<string, InstanceTable>();
    for (const g of scenario.givens ?? []) {
        if (givensByEntity.has(g.entity) || [...instances.values()].some(t => t.enumName === g.entity)) {
            conflicts.error('SYN-E014', `Entity "${g.entity}" has two givens.`, [`givens: ${g.entity}`]);
            continue;
        }
        const e = index.enums.get(g.entity);
        if (e && !index.rowSource(g.entity)) {
            if (!e.valueType) {
                conflicts.error('SYN-E023', `${g.entity} is an enum of plain members; its members are in the domain and cannot be given.`, [`givens: ${g.entity}`], { remedy: 'Givens supply rows of entities, read-only entities and value types, or the instances of an `enum X of ValueType`.' });
                continue;
            }
            if (scenario.populations.some(p => p.entity === g.entity)) conflicts.error('SYN-E014', `${g.entity} is an enum: its instances are given, it has no population.`, [`populations: ${g.entity}`]);
            const t = planInstances(index, g.entity, g, conflicts, asOf);
            if (t) instances.set(t.valueType, t);
            continue;
        }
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
            axes: [],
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
            if (p.since !== undefined) {
                const ms = instantMs(p.since);
                if (ms === undefined || ms >= horizon.to.getTime()) {
                    conflicts.error('SYN-E010', `since ${p.since} of ${p.entity} must be a date before the horizon's end.`, [`populations: ${p.entity} since ${p.since}`, `horizon ${scenario.horizon?.from ?? ''} .. ${scenario.horizon?.to ?? ''}`]);
                } else ep.since = new Date(ms);
            }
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
            if (isPer(p)) {
                conflicts.error('SYN-E014', `${p.entity} is given, so its rows are not generated per ${p.per}.`, [`populations: ${p.entity} per ${p.per}`, `givens: ${p.entity}`], {
                    remedy: `Drop the population and supply the key of each row's ${p.per} in the given.`,
                });
                continue;
            }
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
    // copies: a projection is a row source made from its source's rows; a read-only entity read by synchronous query keeps none,
    // and every reference to a projected entity points at its source (a generation's reference accepts the source of truth)
    const redirect = new Map<string, string>();
    planCopies(index, scenario, byName, makePlan, redirect, conflicts);
    // typed values: the scenario's bindings, and the kinds names call for, before the givens that are checked against them
    const typed = planTyped(index, scenario, vocabularyOf(scenario), byName, conflicts);
    // given rows, read and checked against the tables they fill
    for (const ep of byName.values()) {
        if (ep.mode !== 'given' || !ep.given || ep.copy) continue;
        const t = planGiven(index, ep, ep.given, conflicts, asOf, typed);
        if (!t) continue;
        ep.givenRows = t.rows;
        ep.supplied = t.supplied;
        ep.givenOrigin = t.origin;
        ep.count = t.rows.length;
    }
    // pins: rows the scenario states, among the drawn ones
    planPins(index, scenario, byName, makePlan, conflicts, asOf, typed, redirect);
    copyPinsAgainstHistories(byName, horizon, asOf, conflicts);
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
    for (const ep of byName.values()) if (ep.copy && !ep.dependsOn.includes(ep.copy.source)) ep.dependsOn.push(ep.copy.source);
    for (const ep of byName.values()) if (ep.reentry && !ep.dependsOn.includes(ep.reentry.source)) ep.dependsOn.push(ep.reentry.source);

    // --- references must have parents ------------------------------------------
    for (const ep of byName.values()) {
        for (const r of ep.singleRefs) if (redirect.has(r.target)) r.target = redirect.get(r.target)!;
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
            const target = redirect.get(cr.target) ?? cr.target;
            const child = byName.get(target);
            const card = parseCardinality(cr.cardinality);
            if (child && child.per?.parent === ep.name) continue;
            const decl = `${ep.name}.references.${cr.name} : ${cr.target} ${card.raw}`;
            if (child && !(ep.construct.entities ?? []).includes(cr.target)) {
                // generated on its own: an association, its pairs in a link table, drawn after both row sources exist
                (ep.associations ??= []).push({ name: cr.name, target, min: card.min, max: card.max, table: `${ep.table}__${cr.name}`, decl });
            } else if (child) {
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
    // an integer measure is split in whole units; another in the scenario's decimals
    const decimalsOf = (ep: EntityPlan, relPath: string) => {
        const leaf = index.resolve(relPath, ep.construct)?.leaf;
        return leaf?.kind === "primitive" && (leaf.name === "int" || leaf.name === "long") ? 0 : decimals;
    };
    const unitsBounds = (ep: EntityPlan, relPath: string) => {
        const b = index.effectiveBounds(ep.construct, relPath, false);
        const decimals = decimalsOf(ep, relPath);
        return {
            decimals,
            minUnits: b.min !== undefined ? Math.ceil(b.min * 10 ** decimals - 1e-9) : undefined,
            maxUnits: b.max !== undefined ? Math.floor(b.max * 10 ** decimals + 1e-9) : undefined,
            sources: b.sources,
            min: b.min,
            max: b.max,
        };
    };

    const outcomes = scenario.outcomes ?? [];
    const axes = new Map<string, PeriodPlan>();
    /** Columns of each entity an outcome sets, and which outcome. */
    const setBy = new Map<string, Map<string, string>>();
    const claim = (ep: EntityPlan, column: string, by: string, decl: string): boolean => {
        let m = setBy.get(ep.name);
        if (!m) setBy.set(ep.name, (m = new Map()));
        const prev = m.get(column);
        if (prev) {
            conflicts.error('SYN-E012', `Two outcomes set ${ep.name}.${column}: ${prev} and ${by}.`, [decl]);
            return false;
        }
        m.set(column, by);
        return true;
    };

    /**
     * The period axis an outcome is declared on: a temporal field of the row
     * itself, or of its per parent (rows take their parent's period). The first
     * own axis of an entity is its clock unless one is declared; a second own
     * axis must be a field the walk does not set.
     */
    const axisFor = (ep: EntityPlan, byPath: string, period: Period, keys: string[], decl: string, create: (axis: PeriodPlan) => void): PeriodPlan | undefined => {
        const head = byPath.split('.')[0];
        if (head !== ep.name && ep.per && head === ep.per.parent) {
            const parent = byName.get(ep.per.parent)!;
            const by = onTablePath(parent, byPath, decl, 'temporal');
            if (!by) return undefined;
            const byField = by.segments.join('.');
            const key = `${ep.name}|${parent.name}.${byField}|${period}`;
            const hit = axes.get(key);
            if (hit) return hit;
            const axis: PeriodPlan = { by: byField, byColumn: by.column!, period, keys, counts: {}, source: 'parent', clock: false, parent: parent.name };
            axes.set(key, axis);
            return axis;
        }
        if (head !== ep.name) {
            conflicts.error('SYN-E006', `"${byPath}" is not a field of ${ep.name}${ep.per ? ` nor of its parent ${ep.per.parent}` : ''}.`, [decl], {
                remedy: ep.per ? `Key it by a date field of ${ep.name} or of ${ep.per.parent}.` : `Key it by a date field of ${ep.name}.`,
            });
            return undefined;
        }
        const by = onTablePath(ep, byPath, decl, 'temporal');
        if (!by) return undefined;
        const byField = by.segments.join('.');
        const hit = [ep.periods, ...ep.axes].find(a => a?.by === byField);
        if (hit) {
            if (hit.period !== period) {
                conflicts.error('SYN-E012', `Outcomes on ${ep.name} by ${byField} disagree on the period: ${hit.period} and ${period}.`, [decl]);
                return undefined;
            }
            return hit;
        }
        // the clock is a field of the row itself (the instant its walk starts): a date inside a value type is placed
        // in its periods as any other axis, and never becomes the clock
        const isClock = by.segments.length === 1 && (ep.clockSource === 'declared' ? ep.clock === byField : !ep.periods);
        if (!isClock) {
            const managed = ep.machine ? managedOf(ep, index) : new Set<string>();
            if (managed.has(by.segments[0]) || byField === ep.stateField) {
                conflicts.error('SYN-E006', `${ep.name}.${byField} is set by the walk of ${ep.machine?.name}; a second time axis must be a field the walk does not set.`, [decl], {
                    remedy: ep.periods ? `Declare it by ${ep.periods.by}, the clock of ${ep.name}.` : undefined,
                });
                return undefined;
            }
            if (byField === ep.clock) {
                conflicts.error('SYN-E006', `${ep.name}.${byField} is the clock; its periods are already declared by ${ep.periods?.by}.`, [decl]);
                return undefined;
            }
        }
        const axis: PeriodPlan = { by: byField, byColumn: by.column!, period, keys, counts: {}, source: 'own', clock: isClock };
        create(axis);
        if (isClock) {
            ep.clock = byField;
            ep.clockSource = ep.clockSource === 'declared' ? 'declared' : `${decl.includes('curve') ? 'curve' : 'rate'} by ${byField}`;
            ep.periods = axis;
        } else ep.axes.push(axis);
        return axis;
    };
    const checkKeys = (keys: string[], period: Period, decl: string) => {
        for (const k of keys) {
            if (!isPeriodKey(k, period)) {
                conflicts.error('SYN-E010', `"${k}" is not a ${period} key.`, [`${decl}["${k}"]`], { remedy: 'Keys look like 2025-01 (month), 2025-Q1 (quarter), 2025-W03 (week), 2025-01-15 (day), 2025 (year).' });
                continue;
            }
            const range = periodRange(k, period);
            if (range.end <= horizon.from || range.start >= horizon.to) {
                conflicts.error('SYN-E010', `Period ${k} lies outside the horizon.`, [`${decl}["${k}"]`, `horizon ${horizon.from.toISOString().slice(0, 10)} .. ${horizon.to.toISOString().slice(0, 10)}`]);
            }
        }
    };
    const conditionedShares: { ep: EntityPlan; share: SharePlan; decl: string; givenPath: string }[] = [];

    outcomes.forEach((oc, i) => {
        const decl = `outcomes[${i}] (${oc.kind})`;
        switch (oc.kind) {
            case 'curve': {
                if (oc.alpha !== undefined && !(oc.alpha > 0)) conflicts.error('SYN-E011', 'alpha must be positive.', [`${decl}.alpha = ${oc.alpha}`]);
                const ep = entityOf(oc.measure, `${decl}.measure = ${oc.measure}`);
                if (!ep) return;
                const m = onTablePath(ep, oc.measure, `${decl}.measure = ${oc.measure}`, 'numeric');
                if (!m) return;
                const keys = Object.keys(oc.values);
                const ownAxis = oc.by.split('.')[0] === ep.name;
                if (ownAxis && ep.mode !== 'count') {
                    conflicts.error('SYN-E011', `A curve by a field of ${ep.name} needs a count population; ${ep.name} is ${ep.mode}.`, [decl, `populations: ${ep.name}`], {
                        remedy: ep.per ? `Key it by the parent's clock (by ${ep.per.parent}.<date field>), declare it on ${ep.per.parent} with a rollup, or give ${ep.name} a count.` : 'Declare the curve on the parent and a rollup to the child, or give the child a count.',
                    });
                    return;
                }
                checkKeys(keys, oc.period, `${decl}.values`);
                if (!claim(ep, m.column!, `curve ${oc.measure}`, decl)) return;
                const b = unitsBounds(ep, m.segments.join('.'));
                let counts: Record<string, number> | undefined;
                const axis = axisFor(ep, oc.by, oc.period, keys, decl, created => {
                    if (oc.counts) return;
                    const weights = keys.map(k => Math.max(0, oc.values[k]));
                    const alloc = largestRemainder(ep.count ?? 0, weights);
                    created.counts = {};
                    keys.forEach((k, j) => (created.counts[k] = alloc[j]));
                });
                if (!axis) return;
                if (axis.source === 'own') {
                    if (axis.keys.join() !== keys.join() && Object.keys(axis.counts).length) {
                        conflicts.error('SYN-E012', `Two curves on ${ep.name} by ${axis.by} disagree on their periods; one set of periods per axis.`, [decl]);
                        return;
                    }
                    if (oc.counts) {
                        const ck = Object.keys(oc.counts);
                        if (ck.join() !== keys.join()) {
                            conflicts.error('SYN-E011', 'counts must list exactly the periods of values.', [`${decl}.counts`]);
                            return;
                        }
                        const sum = ck.reduce((acc, k) => acc + oc.counts![k], 0);
                        if (sum !== ep.count) {
                            conflicts.error('SYN-E011', `counts sum to ${sum}, population count is ${ep.count}.`, [`${decl}.counts`, `populations: ${ep.name}.count = ${ep.count}`], { arithmetic: `${ck.map(k => oc.counts![k]).join(' + ')} = ${sum} ≠ ${ep.count}` });
                            return;
                        }
                        axis.counts = { ...oc.counts };
                        axis.keys = keys;
                    }
                    counts = axis.counts;
                    const decimals = b.decimals;
                    for (const k of keys) {
                        if (decimals === 0 && !Number.isInteger(oc.values[k])) conflicts.error('SYN-E011', `Period ${k}: ${oc.measure} is an integer, and ${oc.values[k]} is not one.`, [`${decl}.values["${k}"] = ${oc.values[k]}`]);
                        const T = toUnits(oc.values[k], decimals);
                        const n = counts[k] ?? 0;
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
                } else if (oc.counts) {
                    conflicts.error('SYN-E011', `counts cannot be declared on a curve keyed by ${ep.per!.parent}'s periods: each period has the ${ep.name} rows its ${ep.per!.parent} rows have.`, [`${decl}.counts`]);
                    return;
                }
                const soft = index.effectiveBounds(ep.construct, m.segments.join('.'), true);
                // a row can pass the alert bound only in a period whose sum does; otherwise the warning is noise
                const biggest = Math.max(0, ...Object.values(oc.values).map(Number).filter(Number.isFinite));
                if (soft.max !== undefined && (b.max === undefined || soft.max < b.max) && biggest > soft.max) {
                    conflicts.warning('SYN-W003', `${oc.measure} has an alert-level upper bound ${soft.max}; the curve may exceed it on some rows.`, [decl, ...soft.sources]);
                }
                ep.curves.push({ outcome: oc, column: m.column!, path: m.segments, decimals: b.decimals, minUnits: b.minUnits, maxUnits: b.maxUnits, alpha: oc.alpha ?? alpha, axis });
                break;
            }
            case 'total': {
                if (oc.alpha !== undefined && !(oc.alpha > 0)) conflicts.error('SYN-E011', 'alpha must be positive.', [`${decl}.alpha = ${oc.alpha}`]);
                const ep = entityOf(oc.measure, `${decl}.measure = ${oc.measure}`);
                if (!ep) return;
                const m = onTablePath(ep, oc.measure, `${decl}.measure = ${oc.measure}`, 'numeric');
                if (!m) return;
                if (ep.mode !== 'count') {
                    conflicts.error('SYN-E011', `A total needs a count population; ${ep.name} is ${ep.mode}.`, [decl]);
                    return;
                }
                if (!claim(ep, m.column!, `total ${oc.measure}`, decl)) return;
                const b = unitsBounds(ep, m.segments.join('.'));
                if (b.decimals === 0 && !Number.isInteger(oc.value)) conflicts.error('SYN-E011', `${oc.measure} is an integer, and the total ${oc.value} is not one.`, [`${decl}.value = ${oc.value}`]);
                const T = toUnits(oc.value, b.decimals);
                const n = ep.count ?? 0;
                if (b.minUnits !== undefined && T < b.minUnits * n) {
                    conflicts.error('SYN-E011', `${n} rows each at least ${b.min} exceed the declared total ${oc.value}.`, [`${decl}.value = ${oc.value}`, ...b.sources], { arithmetic: `${n} × ${b.min} > ${oc.value}` });
                }
                if (b.maxUnits !== undefined && T > b.maxUnits * n) {
                    conflicts.error('SYN-E011', `${n} rows each at most ${b.max} cannot reach ${oc.value}.`, [`${decl}.value = ${oc.value}`, ...b.sources], { arithmetic: `${n} × ${b.max} < ${oc.value}` });
                }
                ep.totals.push({ outcome: oc, column: m.column!, path: m.segments, decimals: b.decimals, minUnits: b.minUnits, maxUnits: b.maxUnits, alpha: oc.alpha ?? alpha });
                break;
            }
            case 'share': {
                const ep = entityOf(oc.dimension, `${decl}.dimension = ${oc.dimension}`);
                if (!ep) return;
                const d = onTablePath(ep, oc.dimension, `${decl}.dimension = ${oc.dimension}`, 'categorical');
                if (!d) return;
                const isBoolean = d.leaf.kind === 'primitive';
                const members = isBoolean ? ['true', 'false'] : index.enumMembers(d.leaf.name);
                const split = (values: Record<string, number>, where: string) => {
                    for (const k of Object.keys(values)) {
                        if (!members.includes(k)) conflicts.error('SYN-E007', `"${k}" is not a member of ${d.leaf.raw}.`, [`${where}["${k}"]`], { remedy: `Members: ${members.join(', ')}` });
                    }
                    for (const [k, v] of Object.entries(values)) {
                        if (!(v >= 0 && v <= 1)) conflicts.error('SYN-E007', `${v} is outside [0, 1].`, [`${where}["${k}"] = ${v}`]);
                    }
                    const sum = Object.values(values).reduce((acc, x) => acc + x, 0);
                    if (Math.abs(sum - 1) > 1e-6) {
                        conflicts.error('SYN-E007', `Shares of ${oc.dimension}${where.includes('["') ? ` ${where.slice(where.indexOf('['))}` : ''} sum to ${sum}, not 1.`, [where], { arithmetic: `${Object.values(values).join(' + ')} = ${sum}`, remedy: 'Make the shares sum to 1, or omit a member to leave it at 0.' });
                    }
                };
                if (ep.stateField && d.segments.join('.') === ep.stateField) {
                    conflicts.error('SYN-E009', `${oc.dimension} is driven by the state machine ${ep.machine?.name}; declare a mix instead of a share.`, [decl], { remedy: `{ "kind": "mix", "machine": "${ep.name}", "values": {...} }` });
                    return;
                }
                if (!claim(ep, d.column!, `share ${oc.dimension}`, decl)) return;
                const share: SharePlan = { outcome: oc, column: d.column!, path: d.segments, isBoolean };
                if (oc.given) {
                    const groups = oc.values as Record<string, Record<string, number>>;
                    for (const [g, values] of Object.entries(groups)) {
                        if (typeof values !== 'object' || values === null) {
                            conflicts.error('SYN-E007', `With "given", each value of ${oc.given} maps to a split of ${oc.dimension}.`, [`${decl}.values["${g}"]`]);
                            return;
                        }
                        split(values, `${decl}.values["${g}"]`);
                    }
                    conditionedShares.push({ ep, share, decl, givenPath: oc.given });
                } else {
                    split(oc.values as Record<string, number>, `${decl}.values`);
                }
                ep.shares.push(share);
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
                for (const [k, v] of Object.entries(oc.values)) {
                    if (!(v >= 0 && v <= 1)) conflicts.error('SYN-E008', `${v} is outside [0, 1].`, [`${decl}.values["${k}"] = ${v}`]);
                }
                const sum = Object.values(oc.values).reduce((acc, x) => acc + x, 0);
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
                let predicate: Predicate;
                try {
                    predicate = parsePredicate(oc.predicate);
                } catch (e) {
                    conflicts.error('SYN-E009', `Cannot read predicate "${oc.predicate}": ${(e as Error).message}.`, [decl], { remedy: 'Write "Entity.field = member", "Entity.booleanField", combined with and, or, not and parentheses.' });
                    return;
                }
                const atoms = atomsOf(predicate);
                const heads = new Set(atoms.map(a => a.path.split('.')[0]));
                if (heads.size !== 1) {
                    conflicts.error('SYN-E009', `A rate's predicate reads one entity; "${oc.predicate}" reads ${[...heads].join(' and ')}.`, [decl]);
                    return;
                }
                const ep = entityOf(atoms[0].path, `${decl}.predicate = ${oc.predicate}`);
                if (!ep) return;
                const resolved: RateAtom[] = [];
                const atomOf = new Map<string, number>();
                const columnOfPath = new Map<string, string>();
                for (const a of atoms) {
                    const d = onTablePath(ep, a.path, `${decl}.predicate = ${oc.predicate}`, 'categorical');
                    if (!d) return;
                    const isBoolean = d.leaf.kind === 'primitive';
                    const fixed = !!ep.stateField && d.segments.join('.') === ep.stateField;
                    const domain: (string | boolean)[] = isBoolean ? [true, false] : index.enumMembers(d.leaf.name).map(mm => index.enumLiteral(d.leaf.name, mm));
                    if (a.op === undefined && !isBoolean) {
                        conflicts.error('SYN-E009', `Predicate on enum ${d.leaf.raw} needs "= member".`, [decl]);
                        return;
                    }
                    if (a.op !== undefined) {
                        if (isBoolean && typeof a.value !== 'boolean') {
                            conflicts.error('SYN-E009', `"${String(a.value)}" is not a boolean literal.`, [decl]);
                            return;
                        }
                        if (!isBoolean) {
                            const members = index.enumMembers(d.leaf.name);
                            if (!members.includes(String(a.value))) {
                                conflicts.error('SYN-E009', `"${String(a.value)}" is not a member of ${d.leaf.raw}.`, [decl], { remedy: `Members: ${members.join(', ')}` });
                                return;
                            }
                            a.value = index.enumLiteral(d.leaf.name, String(a.value));
                        }
                    }
                    const key = d.column!;
                    columnOfPath.set(a.path, key);
                    if (!atomOf.has(key)) {
                        atomOf.set(key, resolved.length);
                        resolved.push({ path: d.segments, column: d.column!, domain, fixed });
                    }
                }
                const simple = atoms.length === 1 && predicate.k === 'atom' && predicate.op !== '!=';
                const first = resolved[0];
                if (simple && first.fixed) {
                    conflicts.error('SYN-E009', `${atoms[0].path} is driven by the state machine; declare a mix instead of a rate.`, [decl]);
                    return;
                }
                const free = resolved.filter(a => !a.fixed);
                if (!free.length) {
                    conflicts.error('SYN-E009', `Every column "${oc.predicate}" reads is driven by the state machine; declare a mix instead.`, [decl]);
                    return;
                }
                const combinations = free.reduce((acc, a) => acc * a.domain.length, 1);
                if (combinations > 4096) {
                    conflicts.error('SYN-E009', `"${oc.predicate}" combines ${combinations} values of ${free.map(a => a.column).join(', ')}; synthy splits at most 4096.`, [decl]);
                    return;
                }
                for (const a of free) if (!claim(ep, a.column, `rate ${renderPredicate(predicate)}`, decl)) return;
                let trueValue: string | boolean = true;
                let others: (string | boolean)[] = [false];
                if (simple) {
                    const a = atoms[0];
                    trueValue = a.op === undefined ? true : (a.value as string | boolean);
                    others = first.domain.filter(v => String(v) !== String(trueValue));
                }
                const vals = typeof oc.values === 'number' ? { '*': oc.values } : oc.values;
                for (const [k, v] of Object.entries(vals)) {
                    if (v < 0 || v > 1) conflicts.error('SYN-E009', `Rate ${v} for ${k === '*' ? 'the population' : k} is outside [0, 1].`, [`${decl}.values${k === '*' ? '' : `["${k}"]`}`]);
                }
                let axis: PeriodPlan | undefined;
                if (typeof oc.values !== 'number') {
                    const keys = Object.keys(oc.values);
                    checkKeys(keys, oc.period!, `${decl}.values`);
                    const ownAxis = oc.by!.split('.')[0] === ep.name;
                    if (ownAxis && ep.mode !== 'count') {
                        conflicts.error('SYN-E011', `A per-period rate by a field of ${ep.name} needs a count population; ${ep.name} is ${ep.mode}.`, [decl], { remedy: ep.per ? `Key it by ${ep.per.parent}'s clock: by ${ep.per.parent}.<date field>.` : undefined });
                        return;
                    }
                    axis = axisFor(ep, oc.by!, oc.period!, keys, decl, created => {
                        const alloc = largestRemainder(ep.count ?? 0, keys.map(() => 1));
                        created.counts = {};
                        keys.forEach((k, j) => (created.counts[k] = alloc[j]));
                    });
                    if (!axis) return;
                    if (axis.source === 'own') {
                        const missing = keys.filter(k => !axis!.keys.includes(k));
                        if (missing.length) conflicts.error('SYN-E012', `Rate periods ${missing.join(', ')} are not periods of ${ep.name} by ${axis.by}.`, [decl]);
                    }
                }
                ep.rates.push({ outcome: oc, column: first.column, path: first.path, trueValue, otherValues: others, axis, compound: simple ? undefined : { predicate, atoms: resolved, atomOf, columnOfPath }, columns: free.map(a => a.column) });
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
                if (!claim(child, p.column!, `rollup from ${oc.parts}`, decl)) return;
                const rp: RollupPlan = { parent: parent.name, parentPath: t.segments, child: child.name, childPath: p.segments, source: decl, satisfies: oc.satisfies };
                parent.rollupsAsParent.push(rp);
                child.rollupAsChild = rp;
                break;
            }
        }
    });

    // Conditioned shares: the column they are given must be known before them, the state or another share's.
    for (const { ep, share, decl, givenPath } of conditionedShares) {
        const g = onTablePath(ep, givenPath, `${decl}.given = ${givenPath}`, 'categorical');
        if (!g) continue;
        const isState = !!ep.stateField && g.segments.join('.') === ep.stateField;
        const source = ep.shares.find(x => x.column === g.column && !x.given);
        if (!isState && !source) {
            conflicts.error('SYN-E012', `${ep.name}.${g.segments.join('.')} is generated after the outcomes; a share given it needs it set first.`, [decl], {
                remedy: `Declare a share on ${givenPath}, or give the share the state of ${ep.name}.`,
            });
            continue;
        }
        if (g.column === share.column) {
            conflicts.error('SYN-E012', `A share of ${share.outcome.dimension} cannot be given itself.`, [decl]);
            continue;
        }
        const isBoolean = g.leaf.kind === 'primitive';
        const members = isBoolean ? ['true', 'false'] : index.enumMembers(g.leaf.name);
        const literalOf: Record<string, string | boolean> = {};
        for (const k of Object.keys(share.outcome.values)) {
            if (!members.includes(k)) conflicts.error('SYN-E007', `"${k}" is not a value of ${givenPath} (${g.leaf.raw}).`, [`${decl}.values["${k}"]`], { remedy: `Values: ${members.join(', ')}` });
            literalOf[k] = isBoolean ? k === 'true' : index.enumLiteral(g.leaf.name, k);
        }
        share.given = { column: g.column!, path: g.segments, groups: share.outcome.values as Record<string, Record<string, number>>, literalOf };
    }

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

    // --- since: a wider window for clocks no outcome places --------------------------
    for (const ep of byName.values()) {
        if (!ep.since) continue;
        if (ep.periods) conflicts.error('SYN-E010', `${ep.name}'s clock is placed in periods by an outcome; since does not apply to it.`, [`populations: ${ep.name} since ${ep.since.toISOString().slice(0, 10)}`, `outcomes per ${ep.periods.period} of ${ep.periods.by}`], { remedy: 'Drop since, or key the outcome by another date field.' });
        if (!ep.clock && !ep.machine) conflicts.warning('SYN-W013', `since on ${ep.name} never applies: it has no clock (no date field places its rows in time).`, [`populations: ${ep.name} since ${ep.since.toISOString().slice(0, 10)}`]);
    }

    // --- what a given supplies, no outcome sets ----------------------------------------
    for (const ep of byName.values()) {
        if (!ep.supplied) continue;
        const clash = (column: string, what: string) => {
            const header = ep.supplied!.get(column);
            if (header !== undefined) conflicts.error('SYN-E014', `${what} sets ${ep.name}.${column}, which the given supplies (column "${header}" of ${ep.givenOrigin}).`, [what, `givens: ${ep.name}`], {
                remedy: 'Drop the outcome, or stop supplying the column and let synthy generate it.',
            });
        };
        for (const x of ep.shares) clash(x.column, `share ${x.outcome.dimension}`);
        for (const x of ep.rates) for (const c of x.columns) clash(c, `rate ${x.outcome.predicate}`);
        for (const x of ep.curves) clash(x.column, `curve ${x.outcome.measure}`);
        for (const x of ep.totals) clash(x.column, `total ${x.outcome.measure}`);
        if (ep.rollupAsChild) clash(pathColumn(ep.rollupAsChild.childPath), ep.rollupAsChild.source);
        if (ep.periods && ep.clock) clash(ep.clock, `outcomes per ${ep.periods.period} of ${ep.periods.by}`);
        for (const a of ep.axes) clash(a.byColumn, `outcomes per ${a.period} of ${a.by}`);
        if (ep.mix) conflicts.error('SYN-E014', `mix ${ep.mix.machine} sets the state of ${ep.name}, whose given rows supply it.`, [`mix ${ep.mix.machine}`, `givens: ${ep.name}`]);
    }

    // --- vocabulary and distributions ----------------------------------------------
    // columns an equality invariant computes: `x = expr` sets x; `t = a × b` with t summed by an
    // outcome solves the decimal factor (the integer one is drawn, then fitted)
    const derivedOf = (ep: EntityPlan, column: string): string | undefined => {
        for (const { inv } of index.invariantsOf(ep.construct)) {
            let eq;
            try {
                eq = asEquality(parseExpr(inv.expression));
            } catch {
                continue;
            }
            if (!eq) continue;
            const own = (path: string) => {
                const segs = path.split('.');
                const param = (inv.params ?? []).map(x => x.split(':').map(y => y.trim())).find(([n]) => n === segs[0]);
                const rel = param ? (param[1] === ep.name ? segs.slice(1) : undefined) : segs[0] === ep.name || segs[0] === lowerFirst(ep.name) ? segs.slice(1) : segs;
                const r = rel?.length ? index.resolve(rel.join('.'), ep.construct) : undefined;
                return r && !r.viaReference ? r.column : undefined;
            };
            const lhs = own(eq.lhs);
            if (lhs === column) return `invariant ${ep.name}.${inv.name} computes it (${eq.lhs} = …)`;
            if (lhs && eq.rhs.k === 'bin' && eq.rhs.op === '*' && eq.rhs.left.k === 'path' && eq.rhs.right.k === 'path') {
                const summed = ep.curves.some(c => c.column === lhs) || ep.totals.some(c => c.column === lhs) || (ep.rollupAsChild && pathColumn(ep.rollupAsChild.childPath) === lhs);
                for (const f of [eq.rhs.left.path, eq.rhs.right.path]) {
                    if (own(f) !== column || !summed) continue;
                    const r = index.resolve(f.split('.').slice(f.split('.')[0] === ep.name ? 1 : 0).join('.'), ep.construct);
                    const integer = r?.leaf.kind === 'primitive' && (r.leaf.name === 'int' || r.leaf.name === 'long');
                    if (!integer) return `invariant ${ep.name}.${inv.name} solves it from ${eq.lhs}, which an outcome sums`;
                }
            }
        }
        return undefined;
    };
    const ownerOf = (ep: EntityPlan, column: string): ColumnOwner => {
        const own: ColumnOwner = {};
        const derived = derivedOf(ep, column);
        if (derived) own.derived = derived;
        const share = ep.shares.find(x => x.column === column);
        if (share) own.exact = `share ${share.outcome.dimension}`;
        const rate = ep.rates.find(x => x.columns.includes(column));
        if (rate) own.exact = `rate ${rate.outcome.predicate}`;
        if (ep.machine && column === ep.stateField) own.exact = ep.mix ? `mix ${ep.mix.machine}` : `the walk of ${ep.name}.${ep.machine.name}`;
        const curve = ep.curves.find(x => x.column === column);
        if (curve) own.sum = `curve ${curve.outcome.measure}`;
        const total = ep.totals.find(x => x.column === column);
        if (total) own.sum = `total ${total.outcome.measure}`;
        if (ep.rollupAsChild && pathColumn(ep.rollupAsChild.childPath) === column) own.sum = ep.rollupAsChild.source;
        const supplied = ep.supplied?.get(column);
        if (supplied) own.given = `givens: ${ep.name} column ${supplied}`;
        return own;
    };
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
        // a projection, or a re-entry, is made from its source's rows
        if (ep.copy) add(ep.copy.source);
        if (ep.reentry) add(ep.reentry.source);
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

    // after the order: a copy or a condition through a reference the cycle defers (SYN-W008) is refused
    const realism = planRealism(index, scenario, byName, conflicts, ownerOf);
    if (!conflicts.ok) return undefined;

    // the text fields a language model writes (M15): leaves no rule reads, checked here, written after the run
    const inferences = planInferences(index, scenario, byName, conflicts, (ep, column) => ownerOf(ep, column).given);
    if (!conflicts.ok) return undefined;

    const coupling = planCoupling(index, byName, result.order, conflicts, latencySeconds);
    if (!conflicts.ok) return undefined;

    const invariants = planInvariants(index, byName);
    pinsAgainstOutcomes(byName, conflicts);
    if (!conflicts.ok) return undefined;
    return { order: result.order, byName, horizon, asOf, decimals, alpha, nullRate, dwellMs, coupling, rejections, recurringEvents: scenario.options?.recurringEvents ?? 'all', invariants, inferences, ...realism, instances, typed };
}

/** A cron schedule of minutes and hours as runs every `everyMs` from `atMinutes` after midnight UTC, else undefined. */
function cronSchedule(cron: string): { everyMs: number; atMinutes: number } | undefined {
    const f = cron.trim().split(/\s+/);
    if (f.length !== 5 || f.slice(2).some(x => x !== '*') || !/^\d+$/.test(f[0])) return undefined;
    const m = Number(f[0]);
    if (/^\d+$/.test(f[1])) return { everyMs: 86_400_000, atMinutes: Number(f[1]) * 60 + m };
    if (f[1] === '*') return { everyMs: 3_600_000, atMinutes: m };
    const step = /^\*\/(\d+)$/.exec(f[1]);
    return step && 24 % Number(step[1]) === 0 ? { everyMs: Number(step[1]) * 3_600_000, atMinutes: m } : undefined;
}

/**
 * The fields of a copy, with what the model's read-only entity says (SYNTH-METAMODEL.md, Copy): when it names its
 * source entity, each slot it maps (its map, else the source field of its name) is copied, with the drift the copy
 * gives it; a field the copy writes with another path is refused, and so is one written with its drift alone that
 * the model does not map. When it names none, the copy's fields as written.
 */
function projectionFields(t: ConstructModel, c: Copy, model: SourceOf | undefined, refuse: (message: string) => void): Copy['fields'] {
    const declared = model?.named ? model : undefined;
    const written = c.fields;
    for (const f of written) {
        if (f.from === undefined && f.drift && f.drift.kind !== 'omitted' && !declared?.fieldOf(f.field)) {
            refuse(`${t.name}.${f.field} ${f.drift.kind}: the model maps no source field to ${f.field}${declared ? '' : ` (${t.name} names no source entity)`}; say which, ${f.field} = <path> ${f.drift.kind}.`);
        }
        const mapped = declared?.fieldOf(f.field);
        if (declared && f.from !== undefined && mapped !== undefined && f.from !== mapped) refuse(`The model maps ${t.name}.${f.field} to ${declared.context}.${declared.entity.name}.${mapped}, not ${f.from}: write ${f.field} = ${mapped}, or ${f.field} alone.`);
    }
    if (!declared) return written;
    const out: Copy['fields'] = [];
    // a copy has its source's identity (R8.4: the source of a copy is the source instance with the same identity)
    const sid = declared.entity.identity;
    if (t.identity && sid && t.identity.type === sid.type && !written.some(x => x.field === t.identity!.name)) out.push({ field: t.identity.name, from: sid.name });
    for (const f of t.fields ?? []) {
        if (f.name === t.identity?.name) continue;
        const from = declared.fieldOf(f.name);
        const w = written.find(x => x.field === f.name);
        if (w && w.from === undefined && w.drift?.kind === 'omitted') {
            out.push(w);
            continue;
        }
        if (from !== undefined) out.push({ field: f.name, from, ...(w?.drift ? { drift: w.drift } : {}) });
        else if (w) out.push(w);
    }
    for (const w of written) if (!out.some(x => x.field === w.field)) out.push(w);
    return out;
}

/** The scenario's copies, read against the model (SYNTH-METAMODEL.md, Copy; SYN-E029, SYN-W019). */
function planCopies(
    index: DomainIndex,
    scenario: Scenario,
    byName: Map<string, EntityPlan>,
    makePlan: (name: string) => EntityPlan | undefined,
    redirect: Map<string, string>,
    conflicts: Conflicts,
): void {
    const nameOf = (e: string | { entity: string; context?: string }) => (typeof e === 'string' ? e : e.entity);
    (scenario.copies ?? []).forEach((c0, i) => {
        const target = index.rowSource(nameOf(c0.target));
        // what the model's read-only entity says of its projection (parser 2.1.0, D10): the source entity it names, the
        // field each slot copies, when it is refreshed; the copy keeps only what the model does not say
        const model = target?.kind === 'read-only-entity' ? sourceOf(index, target) : undefined;
        const declared = model?.named ? model : undefined;
        const sourceName = c0.source !== undefined ? nameOf(c0.source) : declared?.entity.name;
        const decl = `copies[${i}]: ${nameOf(c0.target)} from ${sourceName ?? '<Entity>'}`;
        const refuse = (message: string, remedy?: string) => conflicts.error('SYN-E029', message, [decl], remedy ? { remedy } : {});
        const t = target;
        if (!t || t.kind === 'value') return refuse(`The copy's target "${nameOf(c0.target)}" is not an entity of the model.`);
        if (sourceName === undefined) return refuse(`${t.name} from <Entity>: say which entity ${t.name} copies, or let the model say it, sourced-from <Context>.<Entity> on ${t.name}.`);
        if (c0.source !== undefined && declared && nameOf(c0.source) !== declared.entity.name) return refuse(`The model sources ${t.name} from ${declared.context}.${declared.entity.name}, not ${nameOf(c0.source)}: write ${t.name} from ${declared.entity.name}, or leave from out.`);
        const src = declared && c0.source === undefined ? declared.entity : index.rowSource(sourceName);
        if (!src || src.kind === 'value' || src.kind === 'read-only-entity') return refuse(`The copy's source "${sourceName}" is not an entity or aggregate of the model.`);
        const readOnly = t.kind === 'read-only-entity';
        const sync = readOnly && t.syncedVia === 'synchronous-query';
        // the fields: those the model maps (with the drift the copy gives them), then those the copy adds
        const c = { ...c0, source: sourceName, fields: projectionFields(t, c0, model, refuse) } as Copy & { source: string };
        const modelRefresh = (t as { refresh?: { mode?: string; schedule?: string } }).refresh;
        if (modelRefresh && c0.refresh) return refuse(`The model refreshes ${t.name} ${modelRefresh.mode === 'every' ? `every ${JSON.stringify(modelRefresh.schedule)}` : 'on change'}: the copy keeps its drift, and the schedule is the model's.`, 'Drop refreshed … from the copy.');
        if (c.after !== undefined) {
            if (readOnly) return refuse(`${t.name} is a read-only entity: nobody types its rows again, so it is not a re-entry.`, `Give it a schedule (refresh), or copy into a writable entity.`);
            return planReentry(index, c, t, src, byName, makePlan, conflicts, decl);
        }
        if (!readOnly) return refuse(`${t.name} is not a read-only entity: a projection follows its source for a read-only entity; a row someone types again is a re-entry (after …).`);
        if (t.sourcedFrom && !index.classesOfContext.get(t.sourcedFrom)?.has(src.name)) return refuse(`${t.name} is sourced from ${t.sourcedFrom}, and ${src.name} is not one of its classes.`);
        if (sync && c.refresh) return refuse(`${t.name} is read by synchronous query: it keeps no copy, so it has no schedule.`, 'Drop refresh: its references point at the source.');
        if (byName.has(t.name)) return refuse(`${t.name}'s rows are its source's copies: it has no population or given of its own.`, `Drop the population or given of ${t.name}.`);
        // the fields: a field of the target, read from a path on the source (one reference at most)
        for (const f of c.fields) {
            const tf = index.resolve(f.field, t);
            if (!tf || tf.viaReference) refuse(`${t.name} has no field ${f.field}.`);
            if (f.from !== undefined) {
                const sf = index.resolve(f.from, src);
                if (!sf) refuse(`"${f.from}" does not resolve on ${src.name}.`);
            }
        }
        // the source rows that have a copy: a predicate over the source row's own fields and state
        let where: Predicate | undefined;
        if (c.where !== undefined) {
            try {
                where = parsePredicate(c.where);
                for (const a of atomsOf(where)) if (!index.resolve(a.path, src)) refuse(`"${a.path}" in where does not resolve on ${src.name}.`);
            } catch (e) {
                refuse(`where "${c.where}": ${(e as Error).message}`);
            }
        }
        // a path the copy maps to the target's identity identifies the copy: its source draws it unique
        const idFrom = c.fields.find(f => f.field === t.identity?.name)?.from;
        if (!sync && idFrom && idFrom !== src.identity?.name) {
            const se = byName.get(src.name);
            if (se && !(se.uniquePaths ?? []).includes(idFrom)) (se.uniquePaths ??= []).push(idFrom);
        }
        // a synchronous query keeps no rows: a reference to it points at its source; a reference to an asynchronous
        // projection points at the copy, which its context holds
        if (sync) {
            redirect.set(t.name, src.name);
            return;
        }
        // the schedule: the copy's, else the model's (`every "M H * * *"` daily, `"M * * * *"` hourly, `"M */k * * *"`)
        let every = c.refresh ? parseDuration(c.refresh.every) : undefined;
        let at = c.refresh?.at ? Number(c.refresh.at.slice(0, 2)) * 60 + Number(c.refresh.at.slice(3, 5)) : undefined;
        if (modelRefresh?.mode === 'every') {
            const cron = cronSchedule(String(modelRefresh.schedule ?? ''));
            if (!cron) return refuse(`The model refreshes ${t.name} every ${JSON.stringify(modelRefresh.schedule)}: synthy reads a schedule of minutes and hours only ("0 2 * * *", "30 * * * *", "0 */6 * * *").`);
            every = cron.everyMs;
            at = cron.atMinutes;
        }
        if (!c.refresh && !modelRefresh) conflicts.warning('SYN-W019', `${t.name} is an asynchronous projection without a schedule: it is copied at each change of ${src.name}, with no lag.`, [decl], { remedy: 'Give it the schedule its adapter runs on: refreshed daily at 02:00, every 6h.' });
        const ep = makePlan(t.name);
        if (!ep) return;
        ep.mode = 'given';
        ep.given = { entity: t.name, rows: [] };
        ep.givenOrigin = `copy of ${src.name}`;
        ep.copy = {
            source: src.name,
            ...(where ? { where } : {}),
            ...(every !== undefined ? { everyMs: every } : {}),
            ...(at !== undefined ? { atMinutes: at } : {}),
            fields: c.fields.map(f => ({ field: f.field, ...(f.from !== undefined ? { from: f.from } : {}), ...(f.drift ? { drift: f.drift } : {}) })),
            ...(typeof t.projectedBy === 'string' ? { operation: t.projectedBy } : {}),
            ...(c.description ? { description: c.description } : {}),
            decl,
        };
        byName.set(t.name, ep);
    });
}


/** The scenario's pins, read against the model (SYNTH-METAMODEL.md, Pin; SYN-E027, SYN-E028, SYN-W018). */
function planPins(
    index: DomainIndex,
    scenario: Scenario,
    byName: Map<string, EntityPlan>,
    makePlan: (name: string) => EntityPlan | undefined,
    conflicts: Conflicts,
    asOf: Date,
    typed: TypedFields,
    redirect: Map<string, string> = new Map(),
): void {
    const redirectOf = (n: string) => redirect.get(n) ?? n;
    // a list of values (a track's sectors, a lap's split times), which the given reading does not keep: as stated
    const listsOf = (values: Record<string, unknown> | undefined) => {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(values ?? {})) {
            if (Array.isArray(v) && v.some(x => x && typeof x === 'object' && !('$pin' in (x as object)))) out[k] = v;
            // `none` on a whole slot: written absent, though its columns could read as a value of nulls
            else if (v === null && !k.includes('.')) out[k] = null;
        }
        return Object.keys(out).length ? out : undefined;
    };
    const all = scenario.pins ?? [];
    if (!all.length) return;
    planCopyPins(index, all, new Set((scenario.copies ?? []).map(c => (typeof c.target === 'string' ? c.target : c.target.entity))), byName, conflicts);
    // a pin of a copy's target is read with its copy; the others are rows of their own row source
    const pins = all.filter(p => p.copyOf === undefined);
    // a copy's pin is linked like any other: its row is the copy of the source row it names
    const copyClassOf = new Map(all.filter(p => p.copyOf !== undefined).map(p => [p.key, p.entity]));
    const classOf = new Map(pins.map(p => [p.key, p.entity]));
    const statedIdOf = new Map(pins.map(p => [p.key, p.id]));
    const pinByKey = new Map(pins.map(p => [p.key, p]));
    // a pin of a row source generated per a parent that holds no collection of it: its parent, named by its link
    const ownerByLink = new Map<string, string>();
    const byEntity = new Map<string, NonNullable<Scenario['pins']>>();
    for (const p of pins) byEntity.set(p.entity, [...(byEntity.get(p.entity) ?? []), p]);
    for (const [entity, list] of byEntity) {
        const decl = (k: string) => `pins: ${k} = ${entity}`;
        const construct = index.rowSource(entity);
        if (!construct || construct.kind === 'value') {
            for (const p of list) conflicts.error('SYN-E027', `Pin ${p.key}: "${entity}" is not an entity, aggregate or read-only entity of the model.`, [decl(p.key)]);
            continue;
        }
        let ep = byName.get(entity);
        if (ep?.reentry) {
            for (const p of list) conflicts.error('SYN-E028', `Pin ${p.key}: ${entity}'s rows are typed again from ${ep.reentry.source}: a pin of it is the copy of a pinned ${ep.reentry.source}.`, [decl(p.key), ep.reentry.decl], { remedy: `Pin the ${ep.reentry.source} it copies, and write ${p.key} = ${entity} copy of <that pin>.` });
            continue;
        }
        if (ep?.copy) {
            for (const p of list) conflicts.error('SYN-E028', `Pin ${p.key}: ${entity} is a projection, whose rows are its source's copies: a pin of it is the copy of a pinned ${ep.copy.source}.`, [decl(p.key), ep.copy.decl], { remedy: `Pin the ${ep.copy.source} it copies, and write ${p.key} = ${entity} copy of <that pin>.` });
            continue;
        }
        if (ep && ep.mode === 'given') {
            for (const p of list) conflicts.error('SYN-E028', `Pin ${p.key}: ${entity} is given: pins on a given row source are not generated by this version of synthy yet.`, [decl(p.key)]);
            continue;
        }
        if (ep?.mode === 'per') {
            // an owned part: in a pin of the row source it is generated per, in a collection that holds it
            let ok = true;
            const perOwner = new Map<string, number>();
            for (const p of list) {
                if (!p.in) {
                    // a parent that holds no collection of it: the pin names its parent by its own reference back to it
                    const parentConstruct = index.rowSource(ep.per!.parent);
                    const held = !!parentConstruct && ((parentConstruct.entities ?? []).includes(entity) || index.collectionReferences(parentConstruct).some(r => r.target === entity));
                    const back = ep!.singleRefs.find(r => r.target === ep!.per!.parent && r.reference)?.reference?.name;
                    const linked = back ? p.links?.[back] : undefined;
                    if (!held && typeof linked === 'string' && classOf.get(linked) === ep.per!.parent) {
                        perOwner.set(linked, (perOwner.get(linked) ?? 0) + 1);
                        ownerByLink.set(p.key, linked);
                        continue;
                    }
                    if (!held && typeof linked === 'string') {
                        // a link to no pin, or to a pin of another class, is refused as any link is (SYN-E027)
                        const cls = classOf.get(linked);
                        conflicts.error('SYN-E027', cls ? `Pin ${p.key}: ${back} accepts ${ep.per!.parent}, not ${cls} (${linked}).` : `Pin ${p.key}: ${back} -> ${linked}, which names no pin.`, [decl(p.key)]);
                        ok = false;
                        continue;
                    }
                    conflicts.error('SYN-E028', `Pin ${p.key}: ${entity} is generated per ${ep.per!.parent}, so a pin of it is placed in its owner: ${held || !back ? 'in <pin>.<collection>' : `by its link ${back} -> <pin>`}.`, [decl(p.key)]);
                    ok = false;
                    continue;
                }
                const [ownerKey, slot] = p.in.split('.');
                const ownerEntity = classOf.get(ownerKey);
                if (!ownerEntity) {
                    conflicts.error('SYN-E027', `Pin ${p.key}: in ${p.in}, which names no pin.`, [decl(p.key)]);
                    ok = false;
                    continue;
                }
                if (ownerEntity !== ep.per!.parent) {
                    conflicts.error('SYN-E028', `Pin ${p.key}: ${entity} is generated per ${ep.per!.parent}, and ${ownerKey} is a ${ownerEntity}.`, [decl(p.key)]);
                    ok = false;
                    continue;
                }
                const owner = index.rowSource(ownerEntity)!;
                const holds = (owner.references ?? []).some(r => r.name === slot && r.target === entity) || (owner.fields ?? []).some(f => f.name === slot) || ((owner.entities ?? []).includes(entity) && ownedCollectionName(index, owner, entity) === slot);
                if (!holds) {
                    conflicts.error('SYN-E027', `Pin ${p.key}: ${ownerEntity} holds ${entity} in ${ownedCollectionName(index, owner, entity)}, not ${slot}.`, [decl(p.key)]);
                    ok = false;
                    continue;
                }
                perOwner.set(ownerKey, (perOwner.get(ownerKey) ?? 0) + 1);
            }
            for (const [o, k] of perOwner) {
                if (k > ep.per!.max) {
                    conflicts.error('SYN-E028', `${k} pins of ${entity} are in ${o}, and ${entity} per ${ep.per!.parent} allows ${ep.per!.max}.`, list.filter(p => p.in?.startsWith(`${o}.`)).map(p => decl(p.key)), { arithmetic: `${k} > ${ep.per!.max}` });
                    ok = false;
                }
            }
            if (!ok) continue;
        } else if (list.some(p => p.in)) {
            for (const p of list.filter(x => x.in)) conflicts.error('SYN-E028', `Pin ${p.key}: in places a pin in its owner, and ${entity} is not generated per another row source.`, [decl(p.key)]);
            continue;
        }
        if (!ep) {
            ep = makePlan(entity);
            if (!ep) continue;
            ep.mode = 'count';
            ep.count = 0;
            byName.set(entity, ep);
        }
        if (ep.mode === 'count' && (ep.count ?? 0) > 0 && (ep.count ?? 0) < list.length) {
            conflicts.error('SYN-E028', `${entity} has ${list.length} pins but its population counts ${ep.count} rows.`, list.map(p => decl(p.key)), { arithmetic: `${ep.count} < ${list.length}`, remedy: `Count at least the pins: ${entity} count ${list.length}.` });
            continue;
        }
        if (ep.mode === 'count' && (ep.count ?? 0) === 0) ep.count = list.length;
        // the values, read as given rows are: what does not fit the structure is refused, what breaks a rule is said
        const rows: Record<string, unknown>[] = [];
        const taken: PinPlan['taken'][] = [];
        for (const p of list) {
            const row: Record<string, unknown> = {};
            const from: PinPlan['taken'] = [];
            for (const [k, v] of Object.entries(p.values ?? {})) {
                if (!index.resolve(k, construct)) {
                    conflicts.error('SYN-E027', `Pin ${p.key}: ${entity} has no slot ${k}.`, [decl(p.key)]);
                    continue;
                }
                if (v && typeof v === 'object' && !Array.isArray(v) && typeof (v as Record<string, unknown>).$pin === 'string') {
                    const [key, ...path] = String((v as Record<string, unknown>).$pin).split('.');
                    if (!classOf.has(key) || !path.length) conflicts.error('SYN-E027', `Pin ${p.key}: ${k} takes the value of "${String((v as Record<string, unknown>).$pin)}", which names no pin and slot.`, [decl(p.key)]);
                    else {
                        const description = (v as Record<string, unknown>).description;
                        from.push({ path: k, key, fromPath: path.join('.'), ...(typeof description === 'string' ? { description } : {}) });
                    }
                    continue;
                }
                const segs = k.split('.');
                let cur = row;
                for (const seg of segs.slice(0, -1)) cur = (cur[seg] ??= {}) as Record<string, unknown>;
                cur[segs[segs.length - 1]] = v;
            }
            rows.push(row);
            taken.push(from);
        }
        const local = new Conflicts();
        const t = planGiven(index, ep, { entity, rows, description: 'pins' }, local, asOf, typed, {
            partial: true,
            rules: problem => conflicts.warning('SYN-W018', `Pin ${list[Number(/row (\d+)/.exec(problem)?.[1] ?? 1) - 1]?.key ?? '?'} of ${entity}: ${problem.replace(/^row \d+: /, '')}; kept as stated, the generation's check of that rule shows it broken.`, [`pins of ${entity}`]),
        });
        for (const e of local.errors) conflicts.error('SYN-E027', e.message.replace(/^Given (\S+) \(rows\): row (\d+)/, (_m, en: string, r: string) => `Pin ${list[Number(r) - 1]?.key ?? '?'} of ${en}`), [`pins of ${entity}`]);
        if (!t) continue;
        // the identity, typed as the class types it; never one another pin of the class holds
        const idType = index.typeOf(ep.identity.type);
        const seenIds = new Set<string>();
        ep.pins = list.map((p, i) => {
            let id: string | number | undefined;
            if (p.id !== undefined) {
                if (idType.kind === 'primitive' && (idType.primitive === 'int' || idType.primitive === 'long')) {
                    if (!Number.isInteger(Number(p.id))) conflicts.error('SYN-E027', `Pin ${p.key}: the identity of ${entity} is an integer, not ${JSON.stringify(p.id)}.`, [decl(p.key)]);
                    id = Number(p.id);
                } else if (idType.kind === 'primitive' && idType.primitive === 'uuid' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(p.id))) {
                    conflicts.error('SYN-E027', `Pin ${p.key}: the identity of ${entity} is a uuid, not ${JSON.stringify(p.id)}.`, [decl(p.key)]);
                } else id = String(p.id);
            }
            // the identity taken from another pin (a same value either side of which may be an identity,
            // GENERATION-METAMODEL.md, Same value), known before any row is drawn: what that pin states, its `id` for
            // its identity, the value it gives the slot otherwise (SYNTH-METAMODEL.md, Pin)
            for (const t of taken[i].filter(x => x.path === ep!.identity.name)) {
                const source = pinByKey.get(t.key);
                const sourceIdentity = source ? index.rowSource(source.entity)?.identity?.name : undefined;
                const ofIdentity = t.fromPath === sourceIdentity;
                let other: unknown = ofIdentity ? statedIdOf.get(t.key) : undefined;
                if (!ofIdentity && source) {
                    // a value the pin states itself, not one it takes in turn
                    let cur: unknown = source.values ?? {};
                    const flat = (source.values ?? {})[t.fromPath];
                    if (flat !== undefined) cur = flat;
                    else for (const seg of t.fromPath.split('.')) cur = cur && typeof cur === 'object' && !Array.isArray(cur) ? (cur as Record<string, unknown>)[seg] : undefined;
                    other = cur === null || (cur && typeof cur === 'object') ? undefined : cur;
                }
                if (other === undefined) {
                    conflicts.error('SYN-E027', `Pin ${p.key}: its identity ${t.path} takes ${t.key}.${t.fromPath}, which ${t.key} does not state: give ${t.key} ${ofIdentity ? 'its id' : `a value for ${t.fromPath}`}.`, [decl(p.key)]);
                    continue;
                }
                const typed = idType.kind === 'primitive' && (idType.primitive === 'int' || idType.primitive === 'long') ? Number(other) : String(other);
                if (id !== undefined && String(id) !== String(typed)) conflicts.error('SYN-E027', ofIdentity ? `Pin ${p.key}: its id ${JSON.stringify(id)} and the identity it takes from ${t.key} (${JSON.stringify(typed)}) differ.` : `Pin ${p.key}: its id ${JSON.stringify(id)} and the value it takes from ${t.key}.${t.fromPath} (${JSON.stringify(typed)}) differ.`, [decl(p.key)]);
                else id = typed;
            }
            if (id !== undefined) {
                if (seenIds.has(String(id))) conflicts.error('SYN-E027', `Pin ${p.key}: the identity ${JSON.stringify(id)} is another pin's of ${entity}.`, [decl(p.key)]);
                seenIds.add(String(id));
            }
            // links: a reference of the class, to a pin of a class it accepts
            const links: PinPlan['links'] = [];
            const many: NonNullable<PinPlan['many']> = [];
            for (const [name, to] of Object.entries(p.links ?? {})) {
                const ref = ep!.singleRefs.find(r => (r.reference?.name ?? r.fieldName) === name);
                if (!ref) {
                    const several = (construct.references ?? []).find(r => r.name === name);
                    if (!several) {
                        conflicts.error('SYN-E027', `Pin ${p.key}: ${entity} has no reference ${name}.`, [decl(p.key)]);
                        continue;
                    }
                    // a reference that takes several targets: a list of pins, each of a class it accepts, within its cardinality
                    const card = parseCardinality(several.cardinality);
                    const target = redirectOf(several.target);
                    if ((construct.entities ?? []).includes(several.target) || byName.get(several.target)?.per?.parent === entity) {
                        conflicts.error('SYN-E028', `Pin ${p.key}: ${name} holds the ${several.target} rows generated in ${entity}: a pin of them is placed with in ${p.key}.${name}.`, [decl(p.key)]);
                        continue;
                    }
                    const keys = to === null ? [] : Array.isArray(to) ? to : [to];
                    if (!Array.isArray(to) && to !== null) {
                        conflicts.error('SYN-E027', `Pin ${p.key}: ${name} takes several references: write a list, [ ${to} ].`, [decl(p.key)]);
                        continue;
                    }
                    if (keys.length < card.min || keys.length > card.max) {
                        conflicts.error('SYN-E027', `Pin ${p.key}: ${name} takes ${card.raw} ${several.target}, not ${keys.length}.`, [decl(p.key)]);
                        continue;
                    }
                    let ok = true;
                    for (const k of keys) {
                        const cls = classOf.get(k) ?? copyClassOf.get(k);
                        if (!cls) conflicts.error('SYN-E027', `Pin ${p.key}: ${name} -> ${k}, which names no pin.`, [decl(p.key)]);
                        else if (!acceptsOf(index, target).accepts.includes(cls) && !acceptsOf(index, several.target).accepts.includes(cls)) conflicts.error('SYN-E027', `Pin ${p.key}: ${name} accepts ${acceptsOf(index, several.target).accepts.join(' or ')}, not ${cls} (${k}).`, [decl(p.key)]);
                        else continue;
                        ok = false;
                    }
                    if (new Set(keys).size !== keys.length) {
                        conflicts.error('SYN-E027', `Pin ${p.key}: ${name} names one pin twice.`, [decl(p.key)]);
                        ok = false;
                    }
                    if (ok) many.push({ slot: name, keys });
                    continue;
                }
                if (Array.isArray(to)) {
                    conflicts.error('SYN-E027', `Pin ${p.key}: ${name} takes one reference, not a list.`, [decl(p.key)]);
                    continue;
                }
                if (to !== null) {
                    const target = classOf.get(to) ?? copyClassOf.get(to);
                    if (!target) {
                        conflicts.error('SYN-E027', `Pin ${p.key}: ${name} -> ${to}, which names no pin.`, [decl(p.key)]);
                        continue;
                    }
                    if (!acceptsOf(index, ref.target).accepts.includes(target)) {
                        conflicts.error('SYN-E027', `Pin ${p.key}: ${name} accepts ${acceptsOf(index, ref.target).accepts.join(' or ')}, not ${target} (${to}).`, [decl(p.key)]);
                        continue;
                    }
                }
                links.push({ column: ref.column, key: to });
            }
            const values = t.rows[i] ?? {};
            // `none`: a value the pin states absent, which the given reading leaves out
            for (const [k, v] of Object.entries(p.values ?? {})) {
                if (v !== null) continue;
                const segs = k.split('.');
                let cur = values;
                for (const seg of segs.slice(0, -1)) cur = (cur[seg] ??= {}) as Record<string, unknown>;
                cur[segs[segs.length - 1]] = null;
            }
            // the history: states joined by transitions of the machine, at increasing instants
            let history: PinPlan['history'];
            let state: string | undefined;
            const machine = ep!.machine;
            const stateField = ep!.stateField;
            if (p.history?.length) {
                if (!machine) conflicts.error('SYN-E027', `Pin ${p.key}: ${entity} has no state machine, so no history.`, [decl(p.key)]);
                else {
                    const path: TransitionModel[] = [];
                    const at: Date[] = [];
                    let from = '[*]';
                    for (const [j, raw] of p.history.entries()) {
                        const ms = instantMs(raw.at);
                        if (ms === undefined) continue;
                        // `Machine.state` names the machine; synthy walks the class's first one
                        const dot = raw.state.indexOf('.');
                        const h = dot > 0 ? { ...raw, state: raw.state.slice(dot + 1) } : raw;
                        if (dot > 0 && raw.state.slice(0, dot) !== machine.name) {
                            conflicts.error('SYN-E027', `Pin ${p.key}: history ${raw.state}: synthy walks ${machine.name}, the first machine of ${entity}; ${raw.state.slice(0, dot)} is not walked.`, [decl(p.key)]);
                            break;
                        }
                        // a history may begin before the horizon (the instance has a past); nothing happens after as-of
                        if (ms > asOf.getTime()) conflicts.error('SYN-E027', `Pin ${p.key}: history ${h.state} at ${raw.at} is after as-of (${asOf.toISOString().replace('.000Z', 'Z')}): nothing has happened yet at the snapshot.`, [decl(p.key)]);
                        // in order: two states may be reached at the same instant (a PDF dropped and published at once)
                        if (at.length && ms < at[at.length - 1].getTime()) conflicts.error('SYN-E027', `Pin ${p.key}: history ${h.state} at ${raw.at} is before the state before it.`, [decl(p.key)]);
                        const joins = machine.transitions.filter(x => x.from === from && x.to === h.state && (h.on === undefined || x.on === h.on || index.operationByLabel(construct, x.on)?.on === h.on));
                        if (!joins.length) {
                            conflicts.error('SYN-E027', `Pin ${p.key}: no transition of ${machine.name} goes from ${from} to ${h.state}${h.on ? ` on "${h.on}"` : ''} (history[${j}]).`, [decl(p.key)]);
                            break;
                        }
                        if (joins.length > 1) conflicts.error('SYN-E027', `Pin ${p.key}: ${joins.length} transitions go from ${from} to ${h.state}: name one with on (${joins.map(x => `"${x.on}"`).join(', ')}).`, [decl(p.key)]);
                        path.push(joins[0]);
                        at.push(new Date(ms));
                        from = h.state;
                    }
                    if (path.length === p.history.length) history = { path, at };
                }
                if (stateField && stateField in values) {
                    const lastRaw = p.history[p.history.length - 1].state;
                    const last = lastRaw.includes('.') ? lastRaw.slice(lastRaw.indexOf('.') + 1) : lastRaw;
                    if (values[stateField] !== (ep!.stateLiteral?.[last] ?? last)) conflicts.error('SYN-E027', `Pin ${p.key}: ${stateField} = ${String(values[stateField])}, and its history ends in ${last}.`, [decl(p.key)]);
                }
            } else if (machine && stateField && stateField in values) {
                const literal = String(values[stateField]);
                state = [...machine.states.keys()].find(st => st === literal || ep!.stateLiteral?.[st] === literal);
            }
            return {
                key: p.key,
                order: all.indexOf(p),
                ...(history ? { history } : {}),
                ...(state ? { state } : {}),
                ...(p.in ? { owner: p.in.split('.')[0] } : ownerByLink.has(p.key) ? { owner: ownerByLink.get(p.key)! } : {}),
                ...(listsOf(p.values) ? { lists: listsOf(p.values)! } : {}),
                ...(id !== undefined ? { id } : {}),
                values,
                fixed: new Set([...Object.keys(values), ...taken[i].map(x => x.path.split('.')[0])]),
                links,
                ...(many.length ? { many } : {}),
                taken: taken[i],
                ...(p.label !== undefined ? { label: p.label } : {}),
                ...(p.description !== undefined ? { description: p.description } : {}),
                notes: p.notes ?? [],
                decl: decl(p.key),
            };
        });
        // a linked pin is generated before the pin that links it, as the reference it fills already orders them
    }
}

/**
 * A pin is a fixed point of the outcomes on its row source; this version of synthy does not plan outcomes around fixed
 * points yet, so a pin that fixes what an outcome sets is refused (SYN-E028), naming both.
 */
function pinsAgainstOutcomes(byName: Map<string, EntityPlan>, conflicts: Conflicts): void {
    for (const ep of byName.values()) {
        for (const p of ep.pins ?? []) {
            const sets = (column: string) => [...p.fixed].some(f => column === f || column.startsWith(`${f}_`));
            const clash: string[] = [];
            if (ep.mix && (p.history || p.state)) clash.push(`the mix on ${ep.mix.machine}`);
            for (const x of ep.shares) if (sets(x.column)) clash.push(`the share on ${x.column}`);
            for (const x of ep.rates) if (sets(x.column)) clash.push(`the rate on ${x.column}`);
            for (const x of ep.curves) if (sets(x.column)) clash.push(`the curve on ${x.column}`);
            for (const x of ep.totals) if (sets(x.column)) clash.push(`the total on ${x.column}`);
            if (clash.length) conflicts.error('SYN-E028', `Pin ${p.key} fixes what ${clash.join(', ')} sets: outcomes are not planned around pins in this version of synthy.`, [p.decl], { remedy: 'Leave that slot to the outcome, or drop the outcome.' });
        }
    }
}

/**
 * Pins of a copy's target (`copy of <key>`): each names a pinned row of the copy's source and says how its copy
 * differs (a re-entry) or what it is called (a projection). SYN-E027 for a key that names no pin or a slot the class
 * lacks; SYN-E028 for what the copy decides and the pin cannot (SYNTH-METAMODEL.md, Pin).
 */
function planCopyPins(index: DomainIndex, all: NonNullable<Scenario['pins']>, declaredTargets: Set<string>, byName: Map<string, EntityPlan>, conflicts: Conflicts): void {
    const sources = new Map(all.filter(p => p.copyOf === undefined).map(p => [p.key, p]));
    const seen = new Set<string>();
    for (const p of all) {
        if (p.copyOf === undefined) continue;
        const decl = `pins: ${p.key} = ${p.entity} copy of ${p.copyOf}`;
        const no = (code: 'SYN-E027' | 'SYN-E028', message: string, remedy?: string) => conflicts.error(code, `Pin ${p.key}: ${message}`, [decl], remedy ? { remedy } : {});
        const construct = index.rowSource(p.entity);
        if (!construct || construct.kind === 'value') {
            no('SYN-E027', `"${p.entity}" is not an entity, aggregate or read-only entity of the model.`);
            continue;
        }
        const ep = byName.get(p.entity);
        const copy = ep?.copy ?? ep?.reentry;
        if (!ep || !copy) {
            // a copy refused already (SYN-E029) says enough
            if (!declaredTargets.has(p.entity)) no('SYN-E028', `${p.entity} is no copy's target: copy of names the source row a copy's row mirrors.`, `Declare the copy of ${p.entity} under copies, or drop copy of.`);
            continue;
        }
        const source = sources.get(p.copyOf);
        if (!source) {
            no('SYN-E027', all.some(x => x.key === p.copyOf) ? `copy of ${p.copyOf}, itself a copy's pin: a copy of a copy is not generated by this version of synthy yet.` : `copy of ${p.copyOf}, which names no pin.`);
            continue;
        }
        if (source.entity !== copy.source) {
            no('SYN-E028', `copy of ${p.copyOf}, a ${source.entity}: ${p.entity} copies ${copy.source}.`);
            continue;
        }
        if (seen.has(`${p.entity}\u0000${p.copyOf}`)) {
            no('SYN-E028', `another pin of ${p.entity} is already the copy of ${p.copyOf}: a source row has one copy.`);
            continue;
        }
        seen.add(`${p.entity}\u0000${p.copyOf}`);
        if (p.in !== undefined) no('SYN-E028', `a copy's row is placed by its copy, not in another pin.`);
        if (p.history?.length) no('SYN-E028', `a copy's row begins at its copy's instant: it takes no history.`);
        const projection = !!ep.copy;
        if (projection && ((p.values && Object.keys(p.values).length) || (p.links && Object.keys(p.links).length))) {
            no('SYN-E028', `${p.entity} is a projection, which follows its source: a pin of it gives a label, a description and notes only.`, `State the values on ${p.copyOf}, the row it copies.`);
            continue;
        }
        if (p.links && Object.keys(p.links).length) no('SYN-E028', `links of a copy's pin are not generated by this version of synthy yet.`);
        if (p.id !== undefined) {
            const mapped = (projection ? ep.copy!.fields : ep.reentry!.fields).some(f => f.field === construct.identity?.name);
            if (projection || mapped) no('SYN-E028', `the copy gives ${p.entity} its identity: the pin states none.`);
        }
        const values: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(p.values ?? {})) {
            const r = index.resolve(k, construct);
            if (!r || r.viaReference) {
                no('SYN-E027', `${p.entity} has no slot ${k}.`);
                continue;
            }
            if (v && typeof v === 'object' && !Array.isArray(v) && '$pin' in v) {
                no('SYN-E028', `${k} takes another pin's value: a copy's pin states its own values.`);
                continue;
            }
            const segs = k.split('.');
            let cur = values;
            for (const seg of segs.slice(0, -1)) cur = (cur[seg] ??= {}) as Record<string, unknown>;
            cur[segs[segs.length - 1]] = v;
        }
        (ep.copyPins ??= []).push({
            key: p.key,
            order: all.indexOf(p),
            of: p.copyOf,
            values,
            ...(p.id !== undefined && !projection ? { id: p.id } : {}),
            ...(p.label !== undefined ? { label: p.label } : {}),
            ...(p.description !== undefined ? { description: p.description } : {}),
            notes: p.notes ?? [],
            decl,
        });
    }
}

/**
 * A pin of a copy's target whose source pin states its history: whether the copy exists can be read now. A
 * projection holds its copy at the end only when its last run before as-of selects the source row; a re-entry types
 * one only when the `where` comes to hold, early enough for the delay to end by as-of. Decided only when the `where`
 * reads the state and the values the source pin states; otherwise the generation decides.
 */
function copyPinsAgainstHistories(byName: Map<string, EntityPlan>, horizon: { from: Date; to: Date }, asOf: Date, conflicts: Conflicts): void {
    const iso = (ms: number) => new Date(ms).toISOString().replace(':00.000Z', 'Z');
    const until = Math.min(asOf.getTime(), horizon.to.getTime());
    for (const ep of byName.values()) {
        const copy = ep.copy ?? ep.reentry;
        if (!copy || !ep.copyPins?.length) continue;
        const src = byName.get(copy.source);
        for (const cp of ep.copyPins) {
            const pin = src?.pins?.find(p => p.key === cp.of);
            if (!src || !pin?.history) continue;
            const field = src.stateField;
            // the source row at an instant: the state its history stands in then (none before its first instant), its stated values
            const stateAt = (t: number) => {
                let st: string | undefined;
                pin.history!.path.forEach((tr, k) => {
                    if (pin.history!.at[k].getTime() <= t) st = tr.to;
                });
                return st;
            };
            const decidable = !copy.where || atomsOf(copy.where).every(a => a.path === field || a.path.split('.')[0] in pin.values);
            if (!decidable) continue;
            const holds = (t: number) => {
                const st = stateAt(t);
                if (st === undefined) return false;
                if (!copy.where) return true;
                const row: Record<string, unknown> = { ...pin.values, ...(field ? { [field]: src.stateLiteral?.[st] ?? st } : {}) };
                return evalPredicate(copy.where, a => {
                    const v = getPath(row, a.path.split('.'));
                    return a.op === undefined ? v === true : (String(v) === String(a.value)) === (a.op === '=');
                });
            };
            const where = copy.where ? ` (where ${renderPredicate(copy.where)})` : '';
            if (ep.copy) {
                if (ep.copy.everyMs === undefined) continue;
                let first = horizon.from.getTime();
                if (ep.copy.atMinutes !== undefined) {
                    const d = new Date(first);
                    first = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) + ep.copy.atMinutes * 60_000;
                    while (first < horizon.from.getTime()) first += 86_400_000;
                }
                if (first > until) continue;
                const last = first + Math.floor((until - first) / ep.copy.everyMs) * ep.copy.everyMs;
                if (!holds(last)) {
                    const st = stateAt(last);
                    conflicts.error('SYN-E028', `Pin ${cp.key}: ${ep.name} holds no copy of ${cp.of} at the end: its last run before as-of, at ${iso(last)}, finds ${cp.of} ${st ?? 'not yet created'}${where}.`, [cp.decl, ep.copy.decl], { remedy: `Make the where select ${cp.of} at that run, or move ${cp.of}'s history so it stands in a selected state then.` });
                }
            } else {
                const times = pin.history.at.map(d => d.getTime()).filter(t => t <= until);
                const sel = times.find(t => holds(t));
                if (sel === undefined) conflicts.error('SYN-E028', `Pin ${cp.key}: ${cp.of} never stands where the copy of ${ep.name} selects it${where}, so it has no copy.`, [cp.decl, ep.reentry!.decl]);
                else if (sel + ep.reentry!.minMs > until) conflicts.error('SYN-E028', `Pin ${cp.key}: ${cp.of} is selected at ${iso(sel)}, and its copy, typed at the earliest ${iso(sel + ep.reentry!.minMs)}, falls after as-of.`, [cp.decl, ep.reentry!.decl]);
            }
        }
    }
}

/** A re-entry (SYNTH-METAMODEL.md, Copy, Re-entry): a writable entity whose rows someone types again from another context's. */
function planReentry(
    index: DomainIndex,
    c: NonNullable<Scenario['copies']>[number],
    t: ConstructModel,
    src: ConstructModel,
    byName: Map<string, EntityPlan>,
    makePlan: (name: string) => EntityPlan | undefined,
    conflicts: Conflicts,
    decl: string,
): void {
    const refuse = (message: string, remedy?: string) => conflicts.error('SYN-E029', message, [decl], remedy ? { remedy } : {});
    if (byName.has(t.name)) return refuse(`${t.name}'s rows are typed again from ${src.name}: it has no population or given of its own.`, `Drop the population or given of ${t.name}.`);
    let where: Predicate | undefined;
    if (c.where !== undefined) {
        try {
            where = parsePredicate(c.where);
            for (const a of atomsOf(where)) if (!index.resolve(a.path, src)) refuse(`"${a.path}" in where does not resolve on ${src.name}.`);
        } catch (e) {
            refuse(`where "${c.where}": ${(e as Error).message}`);
        }
    }
    for (const f of c.fields) {
        const tf = index.resolve(f.field, t);
        if (!tf || tf.viaReference) refuse(`${t.name} has no field ${f.field}.`);
        if (f.from !== undefined && !index.resolve(f.from, src)) refuse(`"${f.from}" does not resolve on ${src.name}.`);
        const prim = tf?.leaf.kind === 'primitive' ? tf.leaf.name : undefined;
        const text = prim === 'string' || prim === 'text';
        const number = !!prim && NUMERIC_PRIMITIVES.has(prim);
        if ((f.drift?.kind === 'retyped' || f.drift?.kind === 'mistyped') && !text && !number) refuse(`${f.drift.kind} is for a text or a number: ${t.name}.${f.field} is neither.`);
        if (f.drift?.rate !== undefined && !(f.drift.rate > 0 && f.drift.rate <= 1)) refuse(`${t.name}.${f.field} ${f.drift.kind} ${Math.round(f.drift.rate * 1000) / 10}%: a drift's rate lies in (0, 100%].`);
    }
    const ep = makePlan(t.name);
    if (!ep) return;
    ep.mode = 'count';
    ep.count = 0;
    ep.reentry = {
        source: src.name,
        ...(where ? { where } : {}),
        minMs: parseDuration(c.after!.min),
        maxMs: parseDuration(c.after!.max ?? c.after!.min),
        fields: c.fields.map(f => ({ field: f.field, ...(f.from !== undefined ? { from: f.from } : {}), ...(f.drift ? { drift: f.drift } : {}) })),
        ...(c.description ? { description: c.description } : {}),
        decl,
    };
    byName.set(t.name, ep);
}

/**
 * State-machine walks. The machine declared in the `.domain` is the program that
 * generates an entity's history: every row reaches its state through a valid
 * path from `[*]`, each transition fires the operation named on it, and the
 * operation's `sets` / `creates` / `emits` clauses produce field values, events
 * and commands with timestamps.
 */
import type { ConstructModel, OperationModel, StateMachineModel, TransitionModel } from '../domain/model.js';
import { DomainIndex } from '../domain/index.js';
import { parseExpr, type Node } from '../domain/expr.js';
import type { Stream } from '../rng/stream.js';
import { evaluateIn } from './world.js';

export const START = '[*]';

export interface Machine {
    name: string;
    states: Map<string, { final: boolean }>;
    transitions: TransitionModel[];
    start: TransitionModel[];
}

export function buildMachine(sm: StateMachineModel): Machine {
    const states = new Map<string, { final: boolean }>();
    for (const s of sm.states ?? []) states.set(s.name, { final: s.kind === 'final' });
    const transitions = sm.transitions ?? [];
    for (const t of transitions) {
        if (t.from !== START && !states.has(t.from)) states.set(t.from, { final: false });
        if (!states.has(t.to)) states.set(t.to, { final: false });
    }
    return { name: sm.name, states, transitions, start: transitions.filter(t => t.from === START) };
}

export function reachableStates(m: Machine): Set<string> {
    const seen = new Set<string>();
    const queue = m.start.map(t => t.to);
    while (queue.length) {
        const s = queue.shift()!;
        if (seen.has(s)) continue;
        seen.add(s);
        for (const t of m.transitions) if (t.from === s && !seen.has(t.to)) queue.push(t.to);
    }
    return seen;
}

/** Simple paths (no repeated state) from `[*]` to `target`, bounded in length. */
export function pathsTo(m: Machine, target: string, maxLen = 16): TransitionModel[][] {
    const out: TransitionModel[][] = [];
    const visit = (state: string, path: TransitionModel[], visited: Set<string>) => {
        if (path.length > maxLen || out.length > 256) return;
        if (state === target && path.length > 0) {
            out.push(path.slice());
            return;
        }
        for (const t of m.transitions) {
            if (t.from !== state || visited.has(t.to)) continue;
            visited.add(t.to);
            path.push(t);
            visit(t.to, path, visited);
            path.pop();
            visited.delete(t.to);
        }
    };
    visit(START, [], new Set([START]));
    return out;
}

export interface WalkStep {
    from: string;
    to: string;
    on: string;
    at: Date;
    operation?: OperationModel;
    command?: string;
    /** Values this step's `sets` / `creates` clauses give the row's own fields. */
    sets: Record<string, unknown>;
    /** Fields this step assigns from what the walk cannot evaluate (a command argument, a service call). */
    opaque?: string[];
    transition: TransitionModel;
}

/** A transition of another machine of the entity, taken by a step of the walked one. */
export interface OtherTransition {
    machine: string;
    from: string;
    to: string;
    on: string;
}

/** The machine a path walks: the one holding its transitions, by identity, else by their from, to and on. */
export function walkedMachine(entity: ConstructModel, path: readonly { from: string; to: string; on: string }[]): StateMachineModel | undefined {
    const machines = entity.stateMachines ?? [];
    return (
        machines.find(sm => (sm.transitions ?? []).some(x => path.includes(x as never))) ??
        machines.find(sm => path.length > 0 && path.every(p => (sm.transitions ?? []).some(x => x.from === p.from && x.to === p.to && x.on === p.on))) ??
        machines[0]
    );
}

/** Whether a transition's `on` names the operation a walked step's label names (R4.1: a label, a name or a command). */
export function namesOperation(entity: ConstructModel, index: DomainIndex, on: string, label: string): boolean {
    if (on === label) return true;
    const a = index.operationByLabel(entity, on);
    return !!a && a === index.operationByLabel(entity, label);
}

/**
 * The own transitions of another machine the generator walks (SYN-W022): their operation takes part in no transition
 * of the walked machine, no reaction issues it (those move the machine by their reactions), and neither it nor the
 * transition has a precondition, which the generator could not check there.
 */
export function ownTransitions(entity: ConstructModel, index: DomainIndex, sm: StateMachineModel, walked: StateMachineModel | undefined): TransitionModel[] {
    const issued = new Set(index.reactions.map(r => (r as { effects?: unknown }).effects).filter((e): e is string => typeof e === 'string'));
    return (sm.transitions ?? []).filter(t => {
        if (t.from === START) return false;
        if ((walked?.transitions ?? []).some(w => namesOperation(entity, index, w.on, t.on))) return false;
        const op = index.operationByLabel(entity, t.on);
        if (!op || (op.on && issued.has(op.on))) return false;
        if ((op.detail ?? []).some(c => (c as { kind?: string }).kind === 'precondition')) return false;
        const tp = t as { preconditions?: unknown[]; guard?: unknown };
        return !tp.preconditions?.length && tp.guard === undefined;
    });
}

/** The shortest run of own transitions from a state to one where `ok` holds: [] when it already does, undefined when none. */
export function ownPath(own: readonly TransitionModel[], from: string, ok: (state: string) => boolean): TransitionModel[] | undefined {
    if (ok(from)) return [];
    const seen = new Set([from]);
    let frontier: { state: string; path: TransitionModel[] }[] = [{ state: from, path: [] }];
    while (frontier.length) {
        const next: typeof frontier = [];
        for (const { state, path } of frontier) {
            for (const t of own) {
                if (t.from !== state || seen.has(t.to)) continue;
                const p = [...path, t];
                if (ok(t.to)) return p;
                seen.add(t.to);
                next.push({ state: t.to, path: p });
            }
        }
        frontier = next;
    }
    return undefined;
}

export interface Threaded {
    /** For each step of the path, the transitions it takes in the other machines. */
    steps: OtherTransition[][];
    /** The state each other machine is in after each step (`[*]` before any), by machine. */
    states: Map<string, string[]>;
    /** The first step the interpreter would refuse because another machine has no candidate for it (R4.8). */
    broken?: string;
}

/**
 * The entity's other machines, carried along a walk of one (docs/OPERATION_SEMANTICS.md R4.3, R4.8): a step whose
 * operation takes part in another machine takes that machine's transition on it from the state it is in, the first
 * in declaration order; a creating step that names no start transition of a machine leaves it in the state its
 * state field gets from the operation's assignment or the field's default. A step whose operation takes part in a
 * machine with no candidate from its state is one the interpreter refuses: `broken` says which.
 */
export function threadOthers(entity: ConstructModel, index: DomainIndex, path: readonly { from: string; to: string; on: string }[], walked?: StateMachineModel): Threaded {
    const steps: OtherTransition[][] = path.map(() => []);
    const states = new Map<string, string[]>();
    let broken: string | undefined;
    const machine = walked ?? walkedMachine(entity, path);
    for (const sm of entity.stateMachines ?? []) {
        if (sm === machine || sm.name === machine?.name) continue;
        const binding = index.stateBinding(entity, sm);
        const stateOf = (literal: unknown) => (sm.states ?? []).map(s => s.name).find(s => (binding?.literalOf[s] ?? s) === literal);
        let state = START;
        const trail: string[] = [];
        const own = ownTransitions(entity, index, sm, machine);
        path.forEach((t, i) => {
            const takesPart = (sm.transitions ?? []).some(x => namesOperation(entity, index, x.on, t.on));
            if (takesPart) {
                // the machine's own operations, walked before the step where it needs them (SYN-W022)
                if (state !== START) {
                    const before = ownPath(own, state, s => (sm.transitions ?? []).some(x => x.from === s && namesOperation(entity, index, x.on, t.on)));
                    if (before?.length) state = before[before.length - 1].to;
                }
                const c = (sm.transitions ?? []).find(x => x.from === state && namesOperation(entity, index, x.on, t.on));
                if (c) {
                    steps[i].push({ machine: sm.name, from: state, to: c.to, on: c.on });
                    state = c.to;
                } else {
                    broken ??= `"${t.on}" takes part in ${sm.name}, which has no transition on it from ${state}: the interpreter refuses that step (R4.8)`;
                }
            } else if (i === 0 && state === START && binding) {
                // a creation that names no start transition of this machine: the state its field is created with (R4.3)
                const assigned = stepEffect(entity, index, t.on).assigns.find(a => a.field === binding.field.name);
                const applied = assigned ? applyAssignment(entity, index, binding.field.name, assigned.value, new Date(0)) : undefined;
                const literal = applied && applied.kind === 'value' ? applied.value : index.defaultOf(binding.field);
                state = stateOf(literal) ?? START;
            }
            trail.push(state);
        });
        states.set(sm.name, trail);
    }
    return { steps, states, ...(broken ? { broken } : {}) };
}

export interface PendingEvent {
    name: string;
    at: Date;
    /** Unresolved payload expressions; the generator evaluates them against the finished row. */
    assignments: Record<string, Node>;
    /** Index of the step that emitted it. */
    step: number;
}

export interface WalkResult {
    finalState: string;
    steps: WalkStep[];
    /** Field assignments made by `sets` / `creates` clauses along the path: the value each field holds at the end. */
    assignments: Record<string, unknown>;
    /**
     * Fields whose last assignment along the path is one the walk cannot evaluate (`amount = command.amount`):
     * their value at the end is not the walk's to give, and the generator draws them as ordinary fields.
     */
    opaque: string[];
    events: PendingEvent[];
    /** Fields assigned from `now()` / `today()`: the certificate checks their ordering. */
    timestampFields: string[];
}

export interface WalkOptions {
    /** Mean dwell in ms before a transition fires. */
    dwellMs: (t: TransitionModel) => number;
    /** Least whole seconds between two steps (default 1): room for the steps of coupled children. */
    gapSeconds?: number;
    /** Whole seconds kept free before as-of after the last step (default 0). */
    tailSeconds?: number;
}

/**
 * Walk `path` starting at `startAt`. Dwell times are exponential around the
 * declared mean; if the path would overrun `asOf`, dwells are compressed so the
 * whole history fits — exactness of the declared end-state mix beats dwell realism.
 */
export function walk(entity: ConstructModel, index: DomainIndex, path: TransitionModel[], startAt: Date, asOf: Date, rng: Stream, opts: WalkOptions): WalkResult {
    const gap = Math.max(1, opts.gapSeconds ?? 1) * 1000;
    const reserve = gap > 1000 || opts.tailSeconds ? (path.length * (gap - 1000) + (opts.tailSeconds ?? 0) * 1000) : 0;
    const dwells = path.map((t, i) => (i === 0 ? 0 : rng.exponential(Math.max(1000, opts.dwellMs(t)))));
    const total = dwells.reduce((s, x) => s + x, 0);
    const budget = Math.max(0, Math.max(0, asOf.getTime() - startAt.getTime()) * 0.95 - reserve);
    const scale = total > budget && total > 0 ? budget / total : 1;

    const instants: Date[] = [];
    let clock = startAt.getTime();
    let lastAt = Number.NEGATIVE_INFINITY;
    path.forEach((_, i) => {
        clock += dwells[i] * scale;
        // Strictly increasing, whole seconds: two transitions never share an instant.
        let atMs = Math.floor(clock / 1000) * 1000;
        if (atMs < lastAt + gap) atMs = lastAt + gap;
        lastAt = atMs;
        instants.push(new Date(atMs));
    });
    return applyPath(entity, index, path, instants);
}

interface StepEffect {
    op?: OperationModel;
    assigns: { field: string; value: Node }[];
    emits: { event: string; payload: Record<string, Node> }[];
}

const effectCache = new WeakMap<ConstructModel, Map<string, StepEffect>>();

/** What firing a transition does to its row: the operation, the fields it sets, the events it emits. */
export function stepEffect(entity: ConstructModel, index: DomainIndex, label: string): StepEffect {
    let byLabel = effectCache.get(entity);
    if (!byLabel) effectCache.set(entity, (byLabel = new Map()));
    const hit = byLabel.get(label);
    if (hit) return hit;
    const op = index.operationByLabel(entity, label);
    const effect: StepEffect = { op, assigns: [], emits: [] };
    for (const clause of op?.detail ?? []) {
        const kind = clause.kind as string | undefined;
        const isAssign = kind === 'sets' || kind === 'creates' || (kind === undefined && 'assignments' in clause && 'type' in clause);
        if (isAssign && (clause.type === entity.name || clause.type === undefined)) {
            for (const a of (clause.assignments as { field: string; value: unknown }[]) ?? []) effect.assigns.push({ field: a.field, value: parseExpr(a.value) });
        }
        const isEmit = kind === 'emits' || (kind === undefined && 'event' in clause);
        if (isEmit) {
            const payload: Record<string, Node> = {};
            for (const a of (clause.assignments as { field: string; value: unknown }[]) ?? []) payload[a.field] = parseExpr(a.value);
            effect.emits.push({ event: String(clause.event), payload });
        }
    }
    byLabel.set(label, effect);
    return effect;
}

/**
 * Fire `path` at the given instants: the steps, the fields they set, the events they emit. An assignment is
 * evaluated against what the walk knows by then (a literal, now(), the fields it set earlier, the declared
 * defaults of the fields the lifecycle owns: `contractVersion = contractVersion + 1`); one it cannot evaluate
 * makes the field opaque until a later step sets it again.
 */
export function applyPath(entity: ConstructModel, index: DomainIndex, path: TransitionModel[], instants: Date[]): WalkResult {
    const steps: WalkStep[] = [];
    const assignments: Record<string, unknown> = {};
    const events: PendingEvent[] = [];
    const timestampFields: string[] = [];
    const known: Record<string, unknown> = { ...initialValues(entity, index) };
    // a list of plain values starts empty, as a creation leaves it (R3.5): `append(stateHistory, …)` is then known
    for (const f of entity.fields ?? []) {
        if (f.name in known) continue;
        const t = index.typeOf(f.type);
        if (t.kind === 'collection' && t.element?.kind === 'primitive') known[f.name] = [];
    }
    const opaque = new Set<string>();
    // the state field of the walked machine: what an assignment reads of it is the state before the step (R3.2)
    const machine = walkedMachine(entity, path);
    const binding = machine ? index.stateBinding(entity, machine) : undefined;
    // the other machines, carried along (R4.8): their state fields change only by their transitions (R4.4)
    const others = (entity.stateMachines ?? []).length > 1 ? threadOthers(entity, index, path, machine) : undefined;
    const otherFields = new Map<string, { field: string; literalOf: Record<string, string> }>();
    for (const sm of entity.stateMachines ?? []) {
        if (!others || sm.name === machine?.name) continue;
        const b = index.stateBinding(entity, sm);
        if (b) otherFields.set(sm.name, { field: b.field.name, literalOf: b.literalOf });
    }
    const otherField = new Set([...otherFields.values()].map(b => b.field));
    let state = START;
    path.forEach((t, i) => {
        const at = instants[i];
        const effect = stepEffect(entity, index, t.on);
        const sets: Record<string, unknown> = {};
        const step: WalkStep = { from: state, to: t.to, on: t.on, at, operation: effect.op, command: effect.op?.on, sets, transition: t };
        steps.push(step);
        // every right-hand side is read on the state before the step, before any slot is written (R3.2)
        const before: Record<string, unknown> = { ...known };
        if (binding && state !== START && !(binding.field.name in before)) before[binding.field.name] = binding.literalOf[state] ?? state;
        state = t.to;
        // the other machines' state fields, as their transitions (or a creation's, R4.3) leave them: what the
        // walk's preconditions read of them; the log's transitions are the pass after the log's (`otherMachinesPass`)
        for (const [name, b] of others ? otherFields : []) {
            const taken = others!.steps[i].some(o => o.machine === name);
            const now = others!.states.get(name)![i];
            if (now === START || (!taken && i > 0)) continue;
            assignments[b.field] = sets[b.field] = known[b.field] = b.literalOf[now] ?? now;
        }
        if (!effect.op) return;
        for (const a of effect.assigns) {
            if (otherField.has(a.field)) continue;
            const applied = applyAssignment(entity, index, a.field, a.value, at, before);
            if (applied.kind === 'skip') {
                if (!index.fieldOf(entity, a.field)) continue;
                delete assignments[a.field];
                delete sets[a.field];
                delete known[a.field];
                opaque.add(a.field);
                (step.opaque ??= []).push(a.field);
                continue;
            }
            assignments[a.field] = sets[a.field] = known[a.field] = applied.value;
            opaque.delete(a.field);
            if (applied.kind === 'timestamp' && !timestampFields.includes(a.field)) timestampFields.push(a.field);
        }
        for (const e of effect.emits) events.push({ name: e.event, at, assignments: e.payload, step: i });
    });

    // Fallback: a machine with no `sets` on its state field still marks the state.
    return { finalState: state, steps, assignments, opaque: [...opaque], events, timestampFields };
}

const initialCache = new WeakMap<ConstructModel, Record<string, unknown>>();

/**
 * What a field a walked step assigns holds before the step: its declared default, so that an assignment that reads
 * it (`version = version + 1`, `version : int default(1)`) starts from there, as the interpreter's creation does
 * (R3.5); for a field the lifecycle owns, `conditions.managedInitialOf` per plan.
 */
function initialValues(entity: ConstructModel, index: DomainIndex): Record<string, unknown> {
    let hit = initialCache.get(entity);
    if (!hit) {
        hit = {};
        for (const sm of entity.stateMachines ?? []) {
            const assigned = new Set(managedFields(entity, index, buildMachine(sm)));
            for (const t of sm.transitions ?? []) for (const a of stepEffect(entity, index, t.on).assigns) assigned.add(a.field);
            for (const f of assigned) {
                const field = index.fieldOf(entity, f);
                const d = field ? index.defaultOf(field) : undefined;
                if (d !== undefined) hit[f] = d;
            }
        }
        initialCache.set(entity, hit);
    }
    return hit;
}

type Applied = { kind: 'value'; value: unknown } | { kind: 'timestamp'; value: Date } | { kind: 'skip' };

/**
 * What a step's assignment of `field` stores, independent of the instant: a
 * literal, the step's instant (`now()`), its date (`today()`), or nothing the
 * walk can produce.
 */
export function assignmentOf(entity: ConstructModel, index: DomainIndex, label: string, field: string): { kind: 'value'; value: unknown } | { kind: 'now' | 'today' } | undefined {
    const a = stepEffect(entity, index, label).assigns.find(x => x.field === field);
    if (!a) return undefined;
    const v = a.value;
    if (v.k === 'call' && (v.fn === 'now' || v.fn.endsWith('.now'))) return { kind: 'now' };
    if (v.k === 'call' && (v.fn === 'today' || v.fn.endsWith('.today'))) return { kind: 'today' };
    const applied = applyAssignment(entity, index, field, v, new Date(0));
    return applied.kind === 'value' ? { kind: 'value', value: applied.value } : undefined;
}

/**
 * Fields the lifecycle owns: those some transition assigns a value the walk can
 * produce (a literal, an enum member, now()/today()). A row whose walk never
 * reached that transition keeps its declared default (`managedInitialOf`), or null
 * when the field declares none. Fields assigned from command data
 * (`shippingAddress = placeOrder.shippingAddress`) are not owned: the walk
 * cannot produce them, so the generator fills them.
 */
export function managedFields(entity: ConstructModel, index: DomainIndex, machine: Machine): Set<string> {
    const out = new Set<string>();
    const probe = new Date(0);
    for (const t of machine.transitions) {
        const op = index.operationByLabel(entity, t.on);
        for (const clause of op?.detail ?? []) {
            const kind = clause.kind as string | undefined;
            const isAssign = kind === 'sets' || kind === 'creates' || (kind === undefined && 'assignments' in clause && 'type' in clause);
            if (!isAssign || (clause.type !== entity.name && clause.type !== undefined)) continue;
            for (const a of (clause.assignments as { field: string; value: unknown }[]) ?? []) {
                if (!index.fieldOf(entity, a.field)) continue;
                if (applyAssignment(entity, index, a.field, parseExpr(a.value), probe).kind !== 'skip') out.add(a.field);
            }
        }
    }
    return out;
}

/**
 * What a transition's operation stores for certain, whatever the row: the fields it assigns a literal, an enum
 * member, `now()` or `today()` (at `at`). What a state invariant reads of the step it is checked after.
 */
export function certainSets(entity: ConstructModel, index: DomainIndex, label: string, at: Date): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const a of stepEffect(entity, index, label).assigns) {
        const r = applyAssignment(entity, index, a.field, a.value, at);
        if (r.kind !== 'skip') out[a.field] = r.value;
    }
    return out;
}

/**
 * What an assignment stores: a literal, the step's instant (`now()`), its date (`today()`), an enum member, and,
 * when `known` holds what the walk knows so far, a field it set or arithmetic over them; otherwise nothing.
 */
function applyAssignment(entity: ConstructModel, index: DomainIndex, field: string, value: Node, at: Date, known?: Record<string, unknown>): Applied {
    const f = index.fieldOf(entity, field);
    if (value.k === 'call' && (value.fn === 'now' || value.fn.endsWith('.now'))) return { kind: 'timestamp', value: at };
    if (value.k === 'call' && (value.fn === 'today' || value.fn.endsWith('.today'))) {
        return { kind: 'timestamp', value: new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate())) };
    }
    if (value.k === 'lit') return { kind: 'value', value: value.value };
    if (value.k === 'path' && !value.path.includes('.') && f) {
        const t = index.typeOf(f.type);
        if (t.kind === 'enum' && index.enumMembers(t.name).includes(value.path)) return { kind: 'value', value: value.path };
        if (t.kind === 'primitive' && t.primitive === 'boolean' && (value.path === 'true' || value.path === 'false')) return { kind: 'value', value: value.path === 'true' };
    }
    if (known) {
        const v = arithmetic(value, known);
        if (v !== undefined) return { kind: 'value', value: v };
        // anything else the semantic core reads on what the walk knows (`now() + 2 businessDays`, a measure, a
        // function): calendar durations, three truth values; a slot the walk does not know leaves it opaque
        const r = evaluateIn(index, value, entity, known, at);
        if (r !== undefined && r !== null && typeof r !== 'object') return { kind: 'value', value: r };
        if (r instanceof Date) return { kind: 'value', value: r };
        // a list of plain values the core computed (`append(stateHistory, "submitted")`)
        if (Array.isArray(r) && r.every(x => x === null || ['string', 'number', 'boolean'].includes(typeof x))) return { kind: 'value', value: r };
    }
    return { kind: 'skip' };
}

/** A number from literals and the fields the walk knows, through + - * /; undefined when any operand is unknown. */
function arithmetic(n: Node, known: Record<string, unknown>): number | undefined {
    if (n.k === 'lit') return typeof n.value === 'number' ? n.value : undefined;
    if (n.k === 'path') {
        const v = n.path.includes('.') ? undefined : known[n.path];
        return typeof v === 'number' ? v : undefined;
    }
    if (n.k === 'bin' && ['+', '-', '*', '/'].includes(n.op)) {
        const a = arithmetic(n.left, known);
        const b = arithmetic(n.right, known);
        if (a === undefined || b === undefined) return undefined;
        const r = n.op === '+' ? a + b : n.op === '-' ? a - b : n.op === '*' ? a * b : b === 0 ? undefined : a / b;
        return r === undefined || !Number.isFinite(r) ? undefined : r;
    }
    return undefined;
}

/** The clock field: the one a start transition assigns `now()` to, else a sensible fallback. */
export function inferClock(entity: ConstructModel, index: DomainIndex, machine?: Machine): { field?: string; inferred: boolean; from: string } {
    if (machine) {
        for (const t of machine.start) {
            const op = index.operationByLabel(entity, t.on);
            for (const clause of op?.detail ?? []) {
                const kind = clause.kind as string | undefined;
                const isAssign = kind === 'sets' || kind === 'creates' || (kind === undefined && 'assignments' in clause && 'type' in clause);
                if (!isAssign) continue;
                for (const a of (clause.assignments as { field: string; value: unknown }[]) ?? []) {
                    const v = parseExpr(a.value);
                    if (v.k === 'call' && (v.fn === 'now' || v.fn === 'today')) {
                        const f = index.fieldOf(entity, a.field);
                        if (f) return { field: a.field, inferred: true, from: `start transition "${t.on}" sets ${a.field} = ${v.fn}()` };
                    }
                }
            }
        }
    }
    const temporal = (entity.fields ?? []).filter(f => {
        const t = index.typeOf(f.type);
        return t.kind === 'primitive' && (t.primitive === 'datetime' || t.primitive === 'date');
    });
    const immutable = temporal.find(f => index.constraintsOf(f).immutable);
    if (immutable) return { field: immutable.name, inferred: true, from: `immutable temporal field ${immutable.name}` };
    const created = temporal.find(f => /^(created|placed|opened|registered|started)(at|on)?$/i.test(f.name));
    if (created) return { field: created.name, inferred: true, from: `field named ${created.name}` };
    return { field: undefined, inferred: true, from: 'no temporal field' };
}

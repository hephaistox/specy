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
    transition: TransitionModel;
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
    /** Field assignments made by `sets` / `creates` clauses along the path. */
    assignments: Record<string, unknown>;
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

/** Fire `path` at the given instants: the steps, the fields they set, the events they emit. */
export function applyPath(entity: ConstructModel, index: DomainIndex, path: TransitionModel[], instants: Date[]): WalkResult {
    const steps: WalkStep[] = [];
    const assignments: Record<string, unknown> = {};
    const events: PendingEvent[] = [];
    const timestampFields: string[] = [];
    let state = START;
    path.forEach((t, i) => {
        const at = instants[i];
        const effect = stepEffect(entity, index, t.on);
        const sets: Record<string, unknown> = {};
        steps.push({ from: state, to: t.to, on: t.on, at, operation: effect.op, command: effect.op?.on, sets, transition: t });
        state = t.to;
        if (!effect.op) return;
        for (const a of effect.assigns) {
            const applied = applyAssignment(entity, index, a.field, a.value, at);
            if (applied.kind === 'value') assignments[a.field] = sets[a.field] = applied.value;
            if (applied.kind === 'timestamp') {
                assignments[a.field] = sets[a.field] = applied.value;
                if (!timestampFields.includes(a.field)) timestampFields.push(a.field);
            }
        }
        for (const e of effect.emits) events.push({ name: e.event, at, assignments: e.payload, step: i });
    });

    // Fallback: a machine with no `sets` on its state field still marks the state.
    return { finalState: state, steps, assignments, events, timestampFields };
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
 * reached that transition keeps them null. Fields assigned from command data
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

function applyAssignment(entity: ConstructModel, index: DomainIndex, field: string, value: Node, at: Date): Applied {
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
    return { kind: 'skip' };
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

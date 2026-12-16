/**
 * What a refusal offers (R2.15) and what a broken agreement offers (R9.3): the operations that could make the rule
 * hold, from the model alone. Advice only; nothing runs.
 *
 * For an atom `X.f = v`, `X.f in {…}` or `X.f is defined` of a failing precondition: when `X` was unresolved, the
 * operations that create an `X`; otherwise those that take `X` to state `v` by a transition (when `f` is a state
 * field) or assign `f` such a value in a `creates X` or `sets X`. The operations of `X`'s own class that act on an
 * existing instance come first, then declaration order.
 */
import { parseExpr, type Node } from '../domain/expr.js';
import { DomainIndex, lowerFirst } from '../domain/index.js';
import type { ConstructModel, OperationModel } from '../domain/model.js';
import type { GenerationRef, GenerationStep } from '../emit/generation.js';
import { clausesOf, commandOf, createsOwner, designates, fieldsOf, handlersOf, names, scopeOf, type Clause, type Handler } from './model.js';

/**
 * An offered operation as an action the reader can invoke (R2.19): the operation and its command, the instance it
 * acts on (absent for a creation), the arguments already filled, the required fields still missing.
 */
export interface OfferAction {
    operation: string;
    command: string;
    about: GenerationRef | null;
    arguments: Record<string, unknown>;
    missing: string[];
    /** The command's identity that designates no entity: drawn when invoked (R2.20). */
    generated?: string[];
}

export interface PreconditionOffer {
    precondition: string;
    operations: string[];
    actions?: OfferAction[];
}

export interface AgreementOffer {
    agreement: string;
    operations: string[];
    actions?: OfferAction[];
}

/**
 * An offered operation as an action (R2.19): a field of its command that designates an entity takes the instance of
 * that entity in the refusal's scope (the failing atom's subject when resolved, else the refused step's target, else
 * its bindings in textual order); a field named as one of the refused command's is carried over; an identity that
 * designates no entity is drawn; the other required fields are missing.
 */
function actionOf(index: DomainIndex, h: Handler, scope: GenerationRef[], carried: Record<string, unknown>): OfferAction {
    const command = commandOf(h.op)!;
    const cmd = index.view(h.context).commands.get(command) ?? index.commands.get(command);
    const args: Record<string, unknown> = {};
    const missing: string[] = [];
    const generated: string[] = [];
    let about: GenerationRef | null = null;
    const creates = hasCreates(h.op, h.owner.name) || createsOwner(h.op, h.owner);
    for (const f of fieldsOf(cmd)) {
        const target = [...index.entities.values()].find(e => designates(index, f, e, scopeOf(index, cmd, h.op)));
        const inScope = target ? scope.find(r => r.$ref === target.name) : undefined;
        if (inScope) {
            args[f.name] = inScope.id;
            if (!creates && target!.name === h.owner.name) about = inScope;
            continue;
        }
        if (f.name in carried && carried[f.name] !== undefined && carried[f.name] !== null) {
            args[f.name] = carried[f.name];
            continue;
        }
        if (f.name === cmd?.identity?.name && !target) {
            generated.push(f.name);
            continue;
        }
        if (!f.optional) missing.push(f.name);
    }
    return { operation: h.op.name, command, about, arguments: args, missing, ...(generated.length ? { generated } : {}) };
}

interface Atom {
    entity: string;
    field: string;
    values?: string[];
}

/** Every operation of the model with a body, in declaration order. */
function operations(index: DomainIndex): Handler[] {
    const out: Handler[] = [];
    for (const { construct: owner, context } of index.declared) {
        if (!['entity', 'aggregate', 'read-only-entity', 'value', 'domain-service', 'application-service'].includes(String(owner.kind))) continue;
        for (const op of owner.operations ?? []) if (clausesOf(op).length) out.push({ owner, op, ...(context !== undefined ? { context } : {}) });
    }
    return out;
}

function visit(cs: Clause[], f: (c: Clause) => void): void {
    for (const c of cs) {
        f(c);
        if (c.kind === 'foreach') visit((c.body as Clause[]) ?? [], f);
    }
}

/** The atoms of a condition: `X.f = v`, `X.f in {…}`, `X.f is defined`, through `and`. */
function atoms(n: Node, self: string, out: Atom[] = []): Atom[] {
    const split = (path: string): Atom | undefined => {
        const segs = path.split('.');
        if (segs[0] === 'command' || /^[a-z]/.test(segs[0]) && segs.length > 1 && segs[0] !== lowerFirst(self)) return undefined;
        if (segs.length === 1) return { entity: self, field: segs[0] };
        const entity = /^[a-z]/.test(segs[0]) ? self : segs[0];
        return { entity, field: segs.slice(1).join('.') };
    };
    const literal = (x: Node): string | undefined => (x.k === 'path' && !x.path.includes('.') ? x.path : x.k === 'lit' && (typeof x.value === 'string' || typeof x.value === 'number' || typeof x.value === 'boolean') ? String(x.value) : undefined);
    switch (n.k) {
        case 'bin':
            if (n.op === 'and') {
                atoms(n.left, self, out);
                atoms(n.right, self, out);
            } else if (n.op === '=' && n.left.k === 'path') {
                const a = split(n.left.path);
                const v = literal(n.right);
                if (a && v !== undefined) out.push({ ...a, values: [v] });
            } else if (n.op === 'in' && n.left.k === 'path') {
                const a = split(n.left.path);
                const set = n.right as Node & { items?: Node[] };
                const values = (set.items ?? []).map(literal).filter((x): x is string => x !== undefined);
                if (a && values.length) out.push({ ...a, values });
            }
            break;
        case 'isDefined': {
            const a = split((n as { path: string }).path);
            if (a) out.push(a);
            break;
        }
        default:
            break;
    }
    return out;
}

/** The operations that could make one atom hold. */
function offersFor(index: DomainIndex, atom: Atom, unresolved: boolean): Handler[] {
    const all = operations(index);
    if (unresolved) return all.filter(h => commandOf(h.op) !== undefined && hasCreates(h.op, atom.entity));
    const c = index.rowSource(atom.entity);
    const out: Handler[] = [];
    for (const h of all) {
        if (!commandOf(h.op)) continue;
        let ok = false;
        // by a transition, when the field is a machine's state field
        for (const sm of c?.stateMachines ?? []) {
            const b = index.stateBinding(c!, sm);
            if (!b || b.field.name !== atom.field || h.owner.name !== c!.name) continue;
            const states = (atom.values ?? []).map(v => Object.entries(b.literalOf).find(([, l]) => l === v)?.[0] ?? v);
            if ((sm.transitions ?? []).some(t => t.from !== '[*]' && names(t, h.op) && (atom.values === undefined || states.includes(t.to)))) ok = true;
        }
        // by an assignment in a creates or a sets of the entity
        visit(clausesOf(h.op), cl => {
            if ((cl.kind !== 'creates' && cl.kind !== 'sets') || cl.type !== atom.entity) return;
            for (const a of (cl.assignments as { field: string; value: unknown }[]) ?? []) {
                if (a.field !== atom.field) continue;
                const n = parseExpr(a.value);
                const v = n.k === 'path' && !n.path.includes('.') ? n.path : n.k === 'lit' ? String(n.value) : undefined;
                if (atom.values === undefined ? v !== 'null' : v !== undefined && atom.values.includes(v)) ok = true;
            }
        });
        if (ok) out.push(h);
    }
    // the operations on the same instance first
    return [...out.filter(h => h.owner.name === atom.entity && !createsOwner(h.op, h.owner)), ...out.filter(h => !(h.owner.name === atom.entity && !createsOwner(h.op, h.owner)))];
}

function hasCreates(op: OperationModel, entity: string): boolean {
    let hit = false;
    visit(clausesOf(op), c => {
        if (c.kind === 'creates' && c.type === entity) hit = true;
    });
    return hit;
}

/** The precondition clauses of an operation and of its transitions, by name. */
function preconditionsOf(owner: ConstructModel, op: OperationModel): Map<string, unknown[]> {
    const out = new Map<string, unknown[]>();
    const exprs = (c: Clause) => (((c.exprs as unknown[] | undefined) ?? []).length ? (c.exprs as unknown[]) : c.expression !== undefined ? [c.expression] : []);
    for (const c of clausesOf(op)) if (c.kind === 'precondition' && c.name) out.set(String(c.name), exprs(c));
    for (const sm of owner.stateMachines ?? []) for (const t of sm.transitions ?? []) if (names(t, op)) for (const c of (t.conditions ?? []) as Clause[]) if (c.name) out.set(String(c.name), exprs(c));
    return out;
}

/** What a rejected step offers, for each failing precondition (R2.15), each offered operation as an action (R2.19). */
export function rejectionOffers(index: DomainIndex, step: GenerationStep, bindings: { name: string; ref: GenerationRef }[] = []): PreconditionOffer[] {
    const r = step.rejection;
    if (!step.command || !r || (r.kind !== 'precondition' && r.kind !== 'transition-precondition')) return [];
    const h = handlersOf(index, step.command.name).find(x => !step.operation || x.op.name === step.operation);
    if (!h) return [];
    const view = index.view(h.context);
    const pre = preconditionsOf(h.owner, h.op);
    const failing = [{ precondition: r.precondition, unresolved: r.unresolved }, ...((r.also ?? []) as { precondition?: string; unresolved?: string[] }[])];
    const out: PreconditionOffer[] = [];
    for (const f of failing) {
        if (!f.precondition) continue;
        const labels: string[] = [];
        const offered: Handler[] = [];
        const subjects: string[] = [];
        for (const x of pre.get(f.precondition) ?? []) {
            for (const atom of atoms(parseExpr(x), h.owner.name)) {
                const unresolved = (f.unresolved ?? []).some(u => u === atom.entity || u === lowerFirst(atom.entity));
                if (!unresolved) subjects.push(atom.entity);
                for (const o of offersFor(view, atom, unresolved)) {
                    if (labels.includes(o.op.name) || o.op === h.op) continue;
                    labels.push(o.op.name);
                    offered.push(o);
                }
            }
        }
        // the refusal's scope: the failing atom's subject when resolved, the refused step's target, its bindings
        const scope: GenerationRef[] = [];
        const push = (r: GenerationRef | undefined) => {
            if (r && !scope.some(x => x.$ref === r.$ref)) scope.push(r);
        };
        for (const sub of subjects) push(bindings.find(b => b.name === sub)?.ref);
        push(step.about);
        for (const b of bindings) push(b.ref);
        const carried = (step.command?.arguments ?? {}) as Record<string, unknown>;
        out.push({ precondition: f.precondition, operations: labels, actions: offered.map(o => actionOf(view, o, scope, carried)) });
    }
    return out;
}

/**
 * What the broken agreements offer (R9.3): their reconciliation's compensating commands, by their operations, each
 * as an action per instance a failing check is about (R2.19).
 */
export function agreementOffers(index: DomainIndex, broken: Map<string, GenerationRef[]> | Set<string>): AgreementOffer[] {
    const out: AgreementOffer[] = [];
    const failing = (name: string): GenerationRef[] | undefined => (broken instanceof Map ? broken.get(name) : broken.has(name) ? [] : undefined);
    for (const { construct: a } of index.declared) {
        const about = a.kind === 'agreement' ? failing(a.name) : undefined;
        if (!about) continue;
        const rec = (a as { reconciliation?: { compensation?: string[] } }).reconciliation;
        const handlers = (rec?.compensation ?? []).flatMap(command => handlersOf(index, command));
        if (!handlers.length) continue;
        const actions = about.flatMap(ref => handlers.map(h => actionOf(index, h, [ref], {})));
        out.push({ agreement: a.name, operations: handlers.map(h => h.op.name), ...(actions.length ? { actions } : {}) });
    }
    return out;
}

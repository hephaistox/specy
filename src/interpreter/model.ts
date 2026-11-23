/**
 * What the interpreter reads of the model besides expressions: which operation handles a command (R2.3), the
 * machines an operation takes part in (R4.1), the fields that designate an entity (R2.5), the events and the
 * reactions they trigger (§6).
 */
import { DomainIndex, lowerFirst } from '../domain/index.js';
import type { ConstructModel, OperationModel, StateMachineModel, TransitionModel } from '../domain/model.js';

export interface Handler {
    owner: ConstructModel;
    op: OperationModel;
    /** The bounded context that declares the owner, when the model has contexts. */
    context?: string;
}

const OWNER_KINDS = new Set(['entity', 'aggregate', 'read-only-entity', 'value', 'domain-service', 'application-service', 'infrastructure-service']);

/** A clause of an operation's body, as the parsed form writes it. */
export type Clause = Record<string, unknown> & { kind?: string };

export function clausesOf(op: OperationModel): Clause[] {
    return ((op as { detail?: Clause[] }).detail ?? []) as Clause[];
}

/** The constructs that own operations: entities, aggregates, read-only entities, value types and services. */
export function owners(index: DomainIndex): ConstructModel[] {
    return [...index.entities.values(), ...index.values.values(), ...index.services.values()];
}

/**
 * The operations that name the command with `"Label" on Command` (R2.3), in every bounded context: those of a
 * construct another context's same name hides included.
 */
/** The handlers of every command of a model, found in one pass (the model never changes once indexed). */
const handlersByIndex = new WeakMap<DomainIndex, Map<string, readonly Handler[]>>();

export function handlersOf(index: DomainIndex, command: string): readonly Handler[] {
    let all = handlersByIndex.get(index);
    if (!all) {
        const found = new Map<string, Handler[]>();
        for (const { construct: owner, context } of index.declared) {
            if (!OWNER_KINDS.has(String(owner.kind))) continue;
            for (const op of owner.operations ?? []) {
                const c = commandOf(op);
                if (c === undefined) continue;
                const list = found.get(c) ?? [];
                list.push({ owner, op, ...(context !== undefined ? { context } : {}) });
                found.set(c, list);
            }
        }
        handlersByIndex.set(index, (all = found));
    }
    return all.get(command) ?? NO_HANDLERS;
}
const NO_HANDLERS: readonly Handler[] = Object.freeze([]);

/** The command an operation handles, if it handles one. */
export function commandOf(op: OperationModel): string | undefined {
    return (op as { trigger?: { command?: string } }).trigger?.command ?? (op as { on?: string }).on;
}

/** Does a transition name the operation: by its label (or name), or by its command's name (R4.1, OPS-W11)? */
export function names(t: TransitionModel, op: OperationModel): boolean {
    return t.on === op.name || (commandOf(op) !== undefined && t.on === commandOf(op));
}

/** The machines of a class an operation takes part in. */
export function machinesOf(owner: ConstructModel, op: OperationModel): StateMachineModel[] {
    return (owner.stateMachines ?? []).filter(sm => (sm.transitions ?? []).some(t => names(t, op)));
}

/**
 * Does a field designate entity `E` (R2.5)? Its type is the type of E's identity and its name is `<e>Id`, or is the
 * name of E's identity when that name is not `id`.
 */
/**
 * Who asks whether a command's field designates an entity (R2.5): the bounded context of the field's command, whose
 * entities alone it may designate, and the operation and command whose `resolves E from <command>.<field>` clause
 * says that the field identifies `E`.
 */
export interface DesignationScope {
    context?: string;
    op?: OperationModel;
    command?: string;
}

/** The scope of a command's fields, for an operation that handles it. */
export function scopeOf(index: DomainIndex, cmd: ConstructModel | undefined, op?: OperationModel): DesignationScope {
    const context = cmd ? index.contextOf(cmd) : undefined;
    return { ...(context !== undefined ? { context } : {}), ...(op ? { op } : {}), ...(cmd ? { command: cmd.name } : {}) };
}

/**
 * Does a field designate an entity (R2.5, revised 2026-11-23)? Of the identity's type, an entity of the field's own
 * context, and named `eId` or `e` followed by the identity's name (`orderId`, `clubCode` for a `Club` identified by
 * `code`); or named as the identity, not `id`, when the identity is typed by a value no other entity of the context
 * is identified by under that name (`code : StructureCode`; never `name : string`); or the field a clause of the
 * operation resolves the entity from. An event's field named as its `about` entity's identity is the caller's (R6.2).
 */
export function designates(index: DomainIndex, field: { name: string; type?: string }, entity: ConstructModel, scope: DesignationScope = {}): boolean {
    const id = entity.identity;
    if (!id) return false;
    if (scope.context !== undefined) {
        const ec = index.contextOf(entity);
        if (ec !== undefined && ec !== scope.context) return false;
    }
    const sameType = !field.type || field.type === id.type || (index.typeOf(field.type).kind === 'primitive' && index.typeOf(field.type).name === index.typeOf(id.type).name);
    if (!sameType) return false;
    const e = lowerFirst(entity.name);
    if (field.name === `${e}Id` || field.name === `${e}${id.name.charAt(0).toUpperCase()}${id.name.slice(1)}`) return true;
    if (id.name !== 'id' && field.name === id.name && index.typeOf(id.type).kind === 'value' && soleIdentity(index, entity, scope.context)) return true;
    if (scope.op && scope.command) {
        const reads = new Set([`${lowerFirst(scope.command)}.${field.name}`, `command.${field.name}`]);
        if (clausesOf(scope.op).some(c => c.kind === 'resolves' && c.type === entity.name && typeof (c.source as { path?: unknown })?.path === 'string' && reads.has((c.source as { path: string }).path))) return true;
        if (clausesOf(scope.op).some(c => c.kind === 'resolves' && c.type === entity.name && typeof c.source === 'string' && reads.has(c.source))) return true;
    }
    return false;
}

/** Is the entity the only one of its context identified by its identity's name and type? */
function soleIdentity(index: DomainIndex, entity: ConstructModel, context?: string): boolean {
    const id = entity.identity!;
    const ctx = context ?? index.contextOf(entity);
    return ![...index.entities.values()].some(o => o !== entity && o.identity?.name === id.name && o.identity?.type === id.type && (ctx === undefined || index.contextOf(o) === undefined || index.contextOf(o) === ctx));
}

/** The fields of a command or an event, its identity first. */
export function fieldsOf(m: ConstructModel | undefined): { name: string; type?: string; optional: boolean }[] {
    if (!m) return [];
    const out: { name: string; type?: string; optional: boolean }[] = [];
    if (m.identity) out.push({ name: m.identity.name, type: m.identity.type, optional: false });
    for (const f of m.fields ?? []) out.push({ name: f.name, type: f.type, optional: (f.constraints ?? []).some(c => String(c).trim() === 'optional') || (f as { optional?: boolean }).optional === true });
    return out;
}

/** Does the body create its owner outside any `foreach` (R2.6)? */
export function createsOwner(op: OperationModel, owner: ConstructModel): boolean {
    return clausesOf(op).some(c => c.kind === 'creates' && c.type === owner.name);
}

/** Does the operation name a start transition of one of the owner's machines (R2.6)? */
export function namesStart(owner: ConstructModel, op: OperationModel): boolean {
    return (owner.stateMachines ?? []).some(sm => (sm.transitions ?? []).some(t => t.from === '[*]' && names(t, op)));
}

/**
 * The reactions an event triggers, in declaration order (R6.4, R6.8): with a context, those that context declares
 * only, an event raised in another one reaching it only as a delivered external event (R8.2).
 */
const reactionsByIndex = new WeakMap<DomainIndex, Map<string, readonly ConstructModel[]>>();

export function reactionsTo(index: DomainIndex, event: string, context?: string): readonly ConstructModel[] {
    let memo = reactionsByIndex.get(index);
    if (!memo) reactionsByIndex.set(index, (memo = new Map()));
    const key = `${event}\u0000${context ?? ''}`;
    let hit = memo.get(key);
    if (!hit) memo.set(key, (hit = reactionsMatching(index, event, context)));
    return hit;
}

function reactionsMatching(index: DomainIndex, event: string, context?: string): ConstructModel[] {
    return index.reactions.filter(r => {
        if (context !== undefined && index.contextOf(r) !== undefined && index.contextOf(r) !== context) return false;
        const t = (r as { triggeredBy?: unknown; triggers?: unknown; trigger?: unknown }).triggeredBy ?? (r as { triggers?: unknown }).triggers ?? (r as { trigger?: unknown }).trigger;
        const list = Array.isArray(t) ? t : [t];
        return list.some(x => x === event || (x && typeof x === 'object' && ((x as { event?: string }).event === event || (x as { name?: string }).name === event)));
    });
}

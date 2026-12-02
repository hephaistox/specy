/**
 * What a card lists (docs/OPERATION_SEMANTICS.md R2.17) and trying a command (R2.18). For a card, every operation a reader
 * may invoke on the instance, each tried without being applied (`applyCommand` is functional: the try is
 * discarded): accepted, with what it would do; refused, with its rejection and what would unblock it (R2.15, R2.19);
 * or not executable, with the report's codes (§10). For each, the command's fields as a form needs them, with what
 * the card or the model fills and what the reader must give.
 *
 * An instance's card lists, in this order:
 * 1. the command operations of its entity that act on an existing instance, from the card (R2.5 item 1);
 * 2. the command operations of other entities and of services whose command has a field designating the card's
 *    entity in the command's own bounded context, that field filled with the instance's identity;
 * 3. its entity's safe operations that handle no command and have no effects, to evaluate (R2.14), with their value
 *    when they take no parameter;
 * 4. the creating command operations of its entity (R2.6), the class's "new" actions.
 * A class lists its "new" actions alone. A command with several handlers is listed in each place, not executable,
 * its handlers named (OPS-N02). An operation the model also issues (a reaction, a compensation, a call) says what
 * issues it. A read-only entity's card never lists an operation that writes it (OPS-N07).
 *
 * Tried so, a command leaves the fields the reader has not given yet undecided (`Invocation.trial`): the rules that
 * read one are listed in `undecided`, the outcome is the others'.
 */
import { DomainIndex } from '../domain/index.js';
import type { ConstructModel, DomainModel, OperationModel } from '../domain/model.js';
import type { Generation, GenerationRef, GenerationStep } from '../emit/generation.js';
import { describeFields, type SlotDescription } from '../edits/slots.js';
import { compile, Duration, Miss, Unreadable } from '../core/expr.js';
import { parseExpr } from '../domain/expr.js';
import { clausesOf, commandOf, createsOwner, designates, fieldsOf, handlersOf, namesStart, scopeOf, type Clause } from './model.js';
import { executabilityReport, operationElement, type ReportClass, type ReportEntry } from './report.js';
import { rejectionOffers, type PreconditionOffer } from './offers.js';
import { applyOne } from './step.js';
import { State } from './state.js';
import { agendaOf, type AgendaItem } from './agenda.js';
import type { StubHost } from './stubs.js';

export interface OperationField extends SlotDescription {
    /** Whether the command needs a value for it (a field not declared `optional`). */
    required: boolean;
    /**
     * Who fills it, when the reader need not: `card`, the instance's identity (a field designating its class);
     * `generated`, a value drawn when invoked (a command's identity that designates no entity, R2.20); `default`, the
     * value the model declares. Absent: the reader gives it.
     */
    filled?: { by: 'card' | 'generated' | 'default'; value?: unknown };
    /** A field designating another entity (R2.5): the class whose instance the reader picks. */
    designates?: string;
    /** The value the instance holds in a slot of the same name: a starting point for the form. */
    suggested?: unknown;
}

export interface OperationChoice {
    /** The operation's label (its name for an evaluation), as a transition and the log name it. */
    operation: string;
    /** The class or service that declares it. */
    owner: string;
    /** Its command; null for an evaluation (a safe operation that handles none). */
    command: string | null;
    context?: string;
    /** Invoked on the instance (its card, or with a field designating it), or creating a new instance of its class. */
    on: 'instance' | 'new';
    /** The card's instance, when the operation acts on it; null otherwise. */
    from: GenerationRef | null;
    /** The arguments the card fills: what an invocation starts from. */
    arguments: Record<string, unknown>;
    /** The required fields neither the card nor the model fills, in declaration order. */
    missing: string[];
    /** The fields the model fills with a drawn identity (R2.20). */
    generated: string[];
    /**
     * `undecided`: the operation acts on an instance the reader names and has not named yet (a field that designates
     * the owner, not given): nothing can be tried until it is; `undecided` lists that field (R2.17).
     */
    outcome: 'accepted' | 'rejected' | 'not-executable' | 'undecided';
    /** Accepted: what it would do, as the step it would append says. */
    effect?: Pick<GenerationStep, 'transition' | 'transitions' | 'created' | 'changes' | 'events' | 'alerts' | 'defects'>;
    /** Refused: the rejection the step would record. */
    rejection?: GenerationStep['rejection'];
    /** Refused on a precondition: the operations that could make it hold, as actions (R2.15, R2.19). */
    offers?: PreconditionOffer[];
    /** The rules that read a field the reader has not given yet: decided when invoked. */
    undecided?: string[];
    /** The report's class and codes for the operation (§10). */
    class?: ReportClass;
    codes: string[];
    report?: { class?: ReportClass; codes: string[]; messages: { code: string; message: string }[] };
    /** A command with several handlers (OPS-N02): each, as the report names operations. */
    handlers?: string[];
    /** What else issues the command: a reaction, a compensation, a call; null when nothing does. */
    issuedBy: ({ reaction: string } | { compensation: string } | { call: string })[] | null;
    /** An evaluation's value, when it takes no parameter. */
    value?: unknown;
    fields: OperationField[];
}

export interface OperationsOnResult {
    instance?: GenerationRef;
    entity: string;
    operations: OperationChoice[];
}

const reports = new WeakMap<DomainIndex, Map<string, ReportEntry>>();
const indexes = new WeakMap<object, DomainIndex>();

function indexOf(model: DomainModel | DomainIndex): DomainIndex {
    if (model instanceof DomainIndex) return model;
    let hit = indexes.get(model);
    if (!hit) indexes.set(model, (hit = new DomainIndex(model)));
    return hit;
}

const withStubs = new WeakMap<DomainIndex, Map<string, Map<string, ReportEntry>>>();
function reportOf(index: DomainIndex, written?: readonly { operation: string; author: string }[]): Map<string, ReportEntry> {
    // with written stubs, the report as they make it (an operation a stub answers runs); without, kept per model
    if (written?.length) {
        const key = JSON.stringify(written.map(w => [w.operation, w.author]));
        if (!withStubs.has(index)) withStubs.set(index, new Map());
        const cached = withStubs.get(index)!;
        let r = cached.get(key);
        if (!r) cached.set(key, (r = new Map(executabilityReport(index, { written: new Map(written.map(w => [w.operation, w.author])) }).map(e => [e.element, e]))));
        return r;
    }
    let hit = reports.get(index);
    if (!hit) reports.set(index, (hit = new Map(executabilityReport(index).map(e => [e.element, e]))));
    return hit;
}

const issuers = new WeakMap<DomainIndex, Map<string, OperationChoice['issuedBy']>>();

/** What issues each command besides a reader: reactions, invariants' compensations, calls. */
function issuersOf(index: DomainIndex): Map<string, OperationChoice['issuedBy']> {
    let hit = issuers.get(index);
    if (hit) return hit;
    hit = new Map();
    const add = (command: string, by: NonNullable<OperationChoice['issuedBy']>[number]) => {
        const list = hit!.get(command) ?? [];
        list.push(by);
        hit!.set(command, list);
    };
    for (const r of index.reactions) {
        const command = String((r as { effects?: unknown }).effects ?? '');
        if (command) add(command, { reaction: r.name });
    }
    const compensation = (e: string | undefined) => (e ? /^compensation\s*\(?\s*([A-Za-z_][\w.]*)/.exec(e)?.[1] : undefined);
    // every class as declared (another context's of the same name included), each invariant once, by its name
    const seen = new Set<unknown>();
    for (const { construct: c, context } of index.declared) {
        if (!['entity', 'aggregate', 'read-only-entity', 'value'].includes(String(c.kind))) continue;
        for (const { inv } of index.view(context).invariantsOf(c)) {
            const command = compensation(inv.enforcement);
            const key = `${inv.name}\u0000${command}`;
            if (!command || seen.has(key)) continue;
            seen.add(key);
            add(command, { compensation: inv.name });
        }
    }
    for (const { construct: owner } of index.declared) {
        for (const op of owner.operations ?? []) {
            const visit = (cs: Clause[]) => {
                for (const c of cs) {
                    if (c.kind === 'foreach') visit((c.body as Clause[]) ?? []);
                    if (c.kind !== 'serviceCall') continue;
                    const name = String(c.path).split('.').pop()!;
                    if (index.commands.has(name)) add(name, { call: commandOf(op) ? `${owner.name}."${op.name}"` : `${owner.name}.${op.name}` });
                }
            };
            visit(clausesOf(op));
        }
    }
    issuers.set(index, hit);
    return hit;
}

/** Does an operation change anything (creates, sets, emits, calls)? */
function hasEffects(op: OperationModel): boolean {
    const visit = (cs: Clause[]): boolean => cs.some(c => ['creates', 'sets', 'emits', 'serviceCall'].includes(String(c.kind)) || (c.kind === 'foreach' && visit((c.body as Clause[]) ?? [])));
    return visit(clausesOf(op));
}

/**
 * What a card (a reference with an identity) or a class (`{ $ref, $context? }` without one) lists, each operation
 * tried without being applied (R2.17).
 */
/**
 * @param env.host the written stubs' host, as the run's (`RunEnv.stubs`, or the one reading `dir`): each trial step
 * calls the stubs a run would, so that a card offers what invoking it would do; a host's suspend throw leaves here.
 */
export function operationsOn(model: DomainModel | DomainIndex, generation: Generation, ref: GenerationRef | { $ref: string; id?: undefined; $context?: string }, env: { clock?: string; built?: string[]; host?: StubHost; written?: readonly { operation: string; author: string }[] } = {}): OperationsOnResult {
    const index = indexOf(model);
    const individuals = generation.individuals ?? [];
    const isClass = ref.id === undefined || ref.id === null;
    let ind: (Record<string, unknown> & { $entity: string; $id: unknown; $context?: string }) | undefined;
    if (!isClass) {
        const lookup = new State(index.view(ref.$context), individuals, ref.$context);
        ind = lookup.get(ref as GenerationRef) as typeof ind;
        if (!ind) throw new Error(`the generation holds no ${ref.$ref} ${String(ref.id)}`);
    }
    const context = ind?.$context ?? ref.$context;
    const view = index.view(context);
    const c = view.inContext(context, ind?.$entity ?? ref.$ref) ?? view.rowSource(ind?.$entity ?? ref.$ref);
    if (!c) throw new Error(`the model declares no class ${ref.$ref}`);
    const cContext = index.contextOf(c);
    const instance: GenerationRef | undefined = ind ? ({ $ref: ind.$entity, id: ind.$id, ...(ind.$context !== undefined ? { $context: ind.$context } : {}) } as GenerationRef) : undefined;
    const at = env.clock ?? generation.log?.at(-1)?.at ?? generation.recipe?.asOf ?? generation.createdAt;
    const number = (generation.log?.length ?? 0) + 1;
    const seed = String(generation.recipe?.seed ?? '0');
    const report = reportOf(index, env.written);
    const issued = issuersOf(index);
    const readOnly = c.kind === 'read-only-entity';
    const out: OperationChoice[] = [];

    const consider = (owner: ConstructModel, op: OperationModel, opContext: string | undefined, on: 'instance' | 'new', fromCard: boolean) => {
        const command = commandOf(op)!;
        const opView = index.view(opContext);
        const cmd = opView.commands.get(command) ?? index.commands.get(command);
        const args: Record<string, unknown> = {};
        const scope = scopeOf(opView, cmd, op);
        if (on === 'instance' && ind) for (const f of fieldsOf(cmd)) if (designates(opView, f, c, scope)) args[f.name] = cardValue(opView, f, c, ind);
        const entry = report.get(operationElement(index, owner, op));
        if (readOnly && entry?.codes.includes('OPS-N07')) return;
        const fields = fieldsFor(opView, cmd, c, on === 'instance' ? ind : undefined, op);
        const handlers = handlersOf(index, command);
        const choice: OperationChoice = {
            operation: op.name,
            owner: owner.name,
            command,
            ...(opContext !== undefined ? { context: opContext } : {}),
            on,
            from: fromCard && instance ? instance : null,
            arguments: args,
            missing: fields.filter(f => f.required && !f.filled).map(f => f.name),
            generated: fields.filter(f => f.filled?.by === 'generated').map(f => f.name),
            outcome: 'accepted',
            ...(entry?.class ? { class: entry.class } : {}),
            codes: entry?.codes ?? [],
            ...(entry ? { report: { ...(entry.class ? { class: entry.class } : {}), codes: entry.codes, messages: entry.messages } } : {}),
            ...(handlers.length > 1 ? { handlers: handlers.map(h => `${h.owner.name}."${h.op.name}"`) } : {}),
            issuedBy: issued.get(command) ?? null,
            fields,
        };
        if (entry?.class === 'not executable' || handlers.length > 1) {
            choice.outcome = 'not-executable';
            out.push(choice);
            return;
        }
        const r = applyOne(individuals, { command, arguments: args, operation: op.name, ...(choice.from ? { from: choice.from } : {}), at, trial: true }, { index, number, seed, log: generation.log ?? [], ...(env.host ? { stubs: env.host } : {}) });
        if (r.error || !r.step) {
            choice.outcome = 'not-executable';
            if (!choice.codes.length) choice.codes = [r.error?.code ?? 'OPS-N01'];
        } else if (r.step.outcome === 'rejected' && r.step.rejection?.kind === 'no-target' && !choice.from && targetFields(opView, cmd, owner, op, args).length) {
            // the target is the reader's to name: undecided until it is
            choice.outcome = 'undecided';
            choice.undecided = targetFields(opView, cmd, owner, op, args);
        } else if (r.step.outcome === 'rejected') {
            choice.outcome = 'rejected';
            choice.rejection = r.step.rejection;
            const offers = rejectionOffers(index, r.step, r.bindings);
            if (offers.length) choice.offers = offers;
        } else {
            const s = r.step;
            choice.effect = {
                ...(s.transition ? { transition: s.transition } : {}),
                ...(s.transitions ? { transitions: s.transitions } : {}),
                ...(s.created ? { created: s.created } : {}),
                ...(s.changes ? { changes: s.changes } : {}),
                ...(s.events?.length ? { events: s.events } : {}),
                ...((s.alerts as unknown[] | undefined)?.length ? { alerts: s.alerts } : {}),
                ...((s.defects as unknown[] | undefined)?.length ? { defects: s.defects } : {}),
            };
        }
        if (r.undecided?.length) choice.undecided = r.undecided;
        out.push(choice);
    };

    const creating = (op: OperationModel) => {
        if (createsOwner(op, c)) return true;
        const cmd = view.commands.get(commandOf(op)!);
        return namesStart(c, op) && !fieldsOf(cmd).some(f => designates(view, f, c, scopeOf(view, cmd, op))) && !clausesOf(op).some(x => x.kind === 'resolves' && x.type === c.name);
    };

    if (!isClass) {
        // 1. the entity's command operations that act on an existing instance, from the card
        for (const op of c.operations ?? []) if (commandOf(op) && !creating(op)) consider(c, op, cContext, 'instance', true);
        // 2. other entities' and services' command operations whose command designates the entity in its own context
        for (const { construct: owner, context: opContext } of index.declared) {
            if (owner === c) continue;
            if (cContext !== undefined && opContext !== undefined && opContext !== cContext) continue;
            for (const op of owner.operations ?? []) {
                const command = commandOf(op);
                if (!command) continue;
                const cmd = index.view(opContext).commands.get(command);
                if (!fieldsOf(cmd).some(f => designates(view, f, c, scopeOf(index.view(opContext), cmd, op)))) continue;
                consider(owner, op, opContext, 'instance', false);
            }
        }
        // 3. the entity's safe operations that handle no command and have no effects: evaluations
        for (const op of c.operations ?? []) {
            if (commandOf(op) || (op as { safety?: string }).safety !== 'safe' || hasEffects(op)) continue;
            out.push(evaluation(view, c, op, ind!, instance!, generation, at, report));
        }
    }
    // 4. the entity's creating command operations: the class's "new"
    for (const op of c.operations ?? []) if (commandOf(op) && creating(op)) consider(c, op, cContext, 'new', false);
    return { ...(instance ? { instance } : {}), entity: c.name, operations: out };
}

/** An evaluation entry (R2.17 item 3): a safe query of the instance, with its value when it takes no parameter. */
function evaluation(index: DomainIndex, c: ConstructModel, op: OperationModel, ind: Record<string, unknown>, instance: GenerationRef, generation: Generation, at: string, report: Map<string, ReportEntry>): OperationChoice {
    const params = (op as { accepts?: string[] }).accepts ?? [];
    const entry = report.get(operationElement(index, c, op));
    const choice: OperationChoice = {
        operation: op.name,
        owner: c.name,
        command: null,
        ...(index.contextOf(c) !== undefined ? { context: index.contextOf(c) } : {}),
        on: 'instance',
        from: instance,
        arguments: {},
        missing: params.map(p => String(p).split(':')[0].trim()),
        generated: [],
        outcome: entry?.class === 'not executable' ? 'not-executable' : 'accepted',
        ...(entry?.class ? { class: entry.class } : {}),
        codes: entry?.codes ?? [],
        issuedBy: null,
        fields: [],
    };
    const ret = clausesOf(op).find(x => x.kind === 'returns');
    if (!params.length && ret && choice.outcome !== 'not-executable') {
        try {
            const compiled = compile(parseExpr(ret.value), { index, self: c });
            const state = new State(index, generation.individuals ?? [], index.contextOf(c));
            const v = compiled.run({ self: state.get(instance) ?? ind, vars: new Map(), now: new Date(at), world: state });
            choice.value = v instanceof Miss || v === undefined ? null : v instanceof Date ? v.toISOString().replace('.000Z', 'Z') : v instanceof Duration ? v.ms : v;
        } catch (e) {
            if (!(e instanceof Unreadable)) throw e;
            choice.outcome = 'not-executable';
        }
    }
    return choice;
}

/** The fields of a command that name its owner's instance and are not given: what the reader must name for it to run. */
function targetFields(index: DomainIndex, cmd: ConstructModel | undefined, owner: ConstructModel, op: OperationModel, args: Record<string, unknown>): string[] {
    const scope = scopeOf(index, cmd, op);
    return fieldsOf(cmd).filter(f => designates(index, f, owner, scope) && (args[f.name] === undefined || args[f.name] === null)).map(f => f.name);
}

/**
 * What the card gives a field that designates its instance: the instance's identity as the field's type holds it, a
 * value of one member for an identity typed by a value (`{ code: "284613" }`, whose compact text is the `$id`).
 */
function cardValue(index: DomainIndex, f: { type?: string }, c: ConstructModel, ind: Record<string, unknown>): unknown {
    const idName = c.identity?.name;
    if (idName && ind[idName] !== undefined && ind[idName] !== null) return ind[idName];
    const t = f.type ? index.typeOf(f.type) : undefined;
    const members = t?.kind === 'value' ? index.values.get(t.name)?.fields ?? [] : [];
    return members.length === 1 ? { [members[0].name]: ind.$id } : ind.$id;
}

/** The command's fields as a form needs them, with what the card or the model fills. */
function fieldsFor(index: DomainIndex, cmd: ConstructModel | undefined, c: ConstructModel, ind: Record<string, unknown> | undefined, op?: OperationModel): OperationField[] {
    if (!cmd) return [];
    const declared = new Map(fieldsOf(cmd).map(f => [f.name, f]));
    // a field designates an entity of the command's own context (R2.5, R2.17): `nom : string` names no entity of another
    const scope = scopeOf(index, cmd, op);
    const context = scope.context;
    const ofContext = [...index.entities.values()].filter(e => context === undefined || index.contextOf(e) === undefined || index.contextOf(e) === context);
    return describeFields(index, cmd.name).map(d => {
        const f = declared.get(d.name);
        const required = !(f?.optional ?? d.optional);
        const out: OperationField = { ...d, required };
        if (f && ind && designates(index, f, c, scope)) out.filled = { by: 'card', value: cardValue(index, f, c, ind) };
        else if (f) {
            const target = ofContext.find(e => designates(index, f, e, scope));
            if (target) out.designates = target.name;
            else if (d.identity) out.filled = { by: 'generated' };
            const fm = (cmd.fields ?? []).find(x => x.name === d.name);
            const dv = fm ? index.defaultOf(fm) : undefined;
            if (!out.filled && dv !== undefined) out.filled = { by: 'default', value: dv };
        }
        if (!out.filled && ind && d.name in ind && !d.name.startsWith('$')) out.suggested = ind[d.name];
        return out;
    });
}

/**
 * Trying a command (R2.18): what applying it would do, as of the cursor when one is given, changing nothing: the
 * step it would append, the agenda items its commit would add, and when it is refused, its offers.
 */
export function tryCommand(
    model: DomainModel | DomainIndex,
    generation: Generation,
    invocation: { command: string; arguments?: Record<string, unknown>; operation?: string; from?: GenerationRef; at?: string },
    env: { clock?: string; cursor?: number; built?: string[] } = {},
    apply: (g: Generation, inv: typeof invocation, env: { clock?: string }) => { generation: Generation; error?: { code: string; message: string }; offers?: PreconditionOffer[] },
    forkAt: (g: Generation, step: number) => Generation,
): { step?: GenerationStep; agenda: AgendaItem[]; offers?: PreconditionOffer[]; error?: { code: string; message: string } } {
    const index = indexOf(model);
    const base = env.cursor !== undefined && env.cursor < (generation.log?.length ?? 0) ? forkAt(generation, env.cursor) : generation;
    const r = apply(base, invocation, env);
    if (r.error) return { agenda: [], error: r.error };
    const step = r.generation.log?.at(-1);
    if (!step || r.generation.log!.length === (base.log?.length ?? 0)) return { agenda: [] };
    const items = agendaOf(index, r.generation, step.at).filter(it => it.causedBy?.step === step.step || it.origin?.step === step.step);
    return { step, agenda: items, ...(r.offers?.length ? { offers: r.offers } : {}) };
}

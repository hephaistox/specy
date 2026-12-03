/**
 * One command applied to one state (docs/OPERATION_SEMANTICS.md §2 to §5): the handler, the arguments, the target, the
 * bindings, the machines' admission, the preconditions, the effects, the transitions, the constraints and the
 * invariants, the postconditions, the events, and the step that records it, accepted or rejected (R2.2). Pure:
 * the state it is given is not changed; the new one is returned with the step.
 */
import { parseExpr, pathsOf, render, type Node } from '../domain/expr.js';
import { DomainIndex, lowerFirst, parseCardinality } from '../domain/index.js';
import type { ConstructModel, FieldModel, OperationModel, StateMachineModel, TransitionModel } from '../domain/model.js';
import type { GenerationEvent, GenerationRef, GenerationStep } from '../emit/generation.js';
import { compile, Duration, Miss, Unreadable, type Compiled, type Env, type StaticType, type Value, type World } from '../core/expr.js';
import { Anchor } from '../rng/anchor.js';
import type { Stream } from '../rng/stream.js';
import { clausesOf, commandOf, createsOwner, designates, fieldsOf, handlersOf, machinesOf, names, namesStart, scopeOf, type Clause } from './model.js';
import { idText, keyOf, refOf, State, type BaseSweep, type Ind } from './state.js';
import { childNamedBy, ownedCollectionName } from '../edits/slots.js';
import { promptAnswer, stubName, type StubCallContext, type StubHost } from './stubs.js';
import { standsForStub } from './report.js';

type Obj = Record<string, unknown>;

export interface Invocation {
    command: string;
    arguments?: Obj;
    /** The operation's label, when the reader names it. */
    operation?: string;
    /** The instance the command is invoked from (an instance card, R2.1). */
    from?: GenerationRef;
    /** The step's instant. */
    at: string;
    causedBy?: { step: number; event?: string };
    /**
     * A logged step replayed without its arguments, as a generator writes them (R12.8): run on its `about` instance;
     * the preconditions and the assignments that read the command are left out; a creation takes the identity and
     * the slots the log gives the instance after the step (`after`), the interpreter computing the rest.
     */
    /**
     * The identities of the instances the step creates, in order, by entity: a re-executed step creates them with the
     * identities its log records (R12.8), where no command field gives one.
     */
    identities?: readonly GenerationRef[];
    replay?: {
        about?: GenerationRef;
        after?: readonly Ind[];
        /** The log's state after the step on a sweep's index, in place of `after` (a replay's, step by step). */
        afterOn?: (index: DomainIndex, context: string | undefined) => State;
        transitions?: readonly { machine: string; from: string; to: string }[];
        /** The instances the log says the step created, in order: a replayed creation takes their identities. */
        created?: readonly GenerationRef[];
        /**
         * An inexact log (R12.7): by entity, the slots it holds exactly at every step (state fields, the fields its
         * steps set); a rule that reads another slot is not decided, the log holding its final value only.
         */
        exact?: ReadonlyMap<string, ReadonlySet<string>>;
    };
    /**
     * A try, not applied (what a card offers, R2.15): the command's fields the reader has not given yet are left
     * undecided. A precondition that reads one is not evaluated (it is listed in `undecided`), an assignment from one
     * is not made, and a missing required field is not a refusal; everything else runs as for an invocation.
     */
    trial?: boolean;
}

export interface StepContext {
    index: DomainIndex;
    /** The number the step takes in the log. */
    number: number;
    seed: string;
    inlineCallDepth?: number;
    /** The log before the step (idempotence is checked against it, R2.14). */
    log?: readonly GenerationStep[];
    /** The written stubs, run by the caller's host (§11); a call without one takes the default stub (R11.6). */
    stubs?: StubHost;
    /** The state before the step on a sweep's index, which holds exactly `state0` (a replay's, step by step). */
    sweep?: BaseSweep;
    /** What the step draws, taken from a record instead (a re-execution draws nothing, R12.9). */
    recorded?: Recorded;
}

/**
 * The record a re-executed step takes what it draws from (R12.9), in the order it draws: the identities of the
 * instances it creates, its events' identifiers, its command's filled identity, the values a creation's defaults
 * take (`changes[].by: "default"`), a default stub's results. `slot` gives a value for a creation's slot nothing
 * assigns when the step's record holds none (a generator's drawn value, phase 9).
 */
export interface Recorded {
    step?: GenerationStep;
    /**
     * The operations whose default stub the generation lists (R11.7): a recorded call to one of them without a
     * `stubSha256` was the default's, and keeps its recorded result on replay and re-execution, whatever written stub
     * the folder holds now.
     */
    defaults?: ReadonlySet<string>;
    slot?: (entity: string, id: unknown, field: string) => unknown;
    /**
     * The stubs a prompt answered, as the generation lists them (author `inferred`): each `operation\u0000sha256`. A
     * recorded call one of them answered keeps its recorded result (R11.5).
     */
    inferred?: ReadonlySet<string>;
}

/** What one command does: the step (accepted or rejected), the state after it, or a refusal with no step. */
export interface Applied {
    step?: GenerationStep;
    individuals?: Ind[];
    /** A refusal of the invocation itself, before any step (R2.3: no handler, or several). */
    error?: { code: string; message: string };
    /** Commands put on the agenda by calls (R3.11) and compensations (R5.6). */
    issued: { command: string; arguments: Obj; context?: string; kind: 'call' | 'compensation' }[];
    /** The default stubs that acted (R11.7). */
    stubs?: string[];
    /** The written stubs that acted. */
    written?: string[];
    /** On a replay without arguments: the slots left out because the command gives them (`Entity.field`). */
    skipped?: string[];
    /** On a try: the preconditions that read a field the reader has not given yet, decided when it is invoked. */
    undecided?: string[];
    /** On a refusal: the instances the step had bound, by name, in textual order (what an offer fills, R2.19). */
    bindings?: { name: string; ref: GenerationRef }[];
}

/** A rejection: its kind, the reason, and for a precondition its name, condition and companions (R2.8, R2.9). */
class Rejection extends Error {
    constructor(readonly rejection: NonNullable<GenerationStep['rejection']>) {
        super(rejection.reason ?? rejection.kind);
    }
}

interface Bound {
    type: StaticType;
    value: unknown;
}

const DEFAULT_INLINE_DEPTH = 32;

export function applyOne(state0: readonly Ind[], inv: Invocation, sc: StepContext): Applied {
    const index = sc.index;
    const handlers = handlersOf(index, inv.command).filter(h => !inv.operation || h.op.name === inv.operation);
    if (!handlers.length) return { error: { code: 'OPS-N01', message: `No operation handles ${inv.command}` }, issued: [] };
    if (handlers.length > 1) return { error: { code: 'OPS-N02', message: `${handlers.length} operations handle ${inv.command}: ${handlers.map(h => `${h.owner.name}."${h.op.name}"`).join(', ')}` }, issued: [] };
    const { owner, op, context } = handlers[0];
    // the step runs in its operation's context, which sees its own constructs first (R8.1)
    const run = new StepRun(index.view(context), state0, inv, sc, owner, op, context);
    const r = run.apply();
    // a refused step keeps no change, so the generator's values it was given leave no trace in the log: a step they
    // helped refuse is decided again without them, on what its record keeps (the identities, the events' identifiers),
    // as a re-execution decides it (R12.9)
    if (sc.recorded?.slot && r.step?.outcome === 'rejected') {
        const again = new StepRun(index.view(context), state0, inv, { ...sc, recorded: { step: sc.recorded.step ?? r.step } }, owner, op, context).apply();
        if (again.step) return again;
    }
    return r;
}

class StepRun {
    private readonly before: State;
    private readonly state: State;
    private readonly vars = new Map<string, Bound>();
    private readonly events: GenerationEvent[] = [];
    private readonly calls: NonNullable<GenerationStep['calls']> = [];
    private readonly defects: { code: string; message: string }[] = [];
    private readonly alerts: { invariant: string; about: GenerationRef; description?: string }[] = [];
    private readonly taken: { machine: string; from: string; to: string; ind: Ind; owner: ConstructModel }[] = [];
    private readonly stateWrites: { ind: Ind; field: string; value: unknown }[] = [];
    private readonly issued: Applied['issued'] = [];
    /** The default stubs that acted in the step, by the operation they stand for (R11.7). */
    readonly stubs = new Set<string>();
    /** The written stubs that acted in the step. */
    readonly written = new Set<string>();
    private readonly rng: Stream;
    private readonly now: Date;
    private target?: Ind;
    private returned: unknown;
    private depth = 0;
    /** A replay without arguments (R12.8), and the slots it leaves out because the command gives them. */
    private readonly lenient: boolean;
    /** A try (what a card offers): the fields the reader has not given are undecided. */
    private readonly trial: boolean;
    private readonly undecided: string[] = [];
    /** On a try: the bindings a `resolves` makes from a field the reader has not given yet, unknown until then. */
    private readonly pendingBindings = new Set<string>();
    private readonly skipped = new Set<string>();
    /** The state the log gives after the step, read lazily (a replayed creation's slots). */
    private loggedAfter?: State;
    private get afterView(): State | undefined {
        if (!this.loggedAfter && this.inv.replay?.afterOn) this.loggedAfter = this.inv.replay.afterOn(this.index, this.context);
        if (!this.loggedAfter && this.inv.replay?.after) this.loggedAfter = new State(this.index, this.inv.replay.after, this.context);
        return this.loggedAfter;
    }
    /** The instance the log says the step is about, after the step. */
    private get logged(): Ind | undefined {
        return this.lenient && this.inv.replay?.about ? this.afterView?.get(this.inv.replay.about) : undefined;
    }

    constructor(
        private readonly index: DomainIndex,
        state0: readonly Ind[],
        private readonly inv: Invocation,
        private readonly sc: StepContext,
        private readonly owner: ConstructModel,
        private readonly op: OperationModel,
        private readonly context?: string,
    ) {
        this.before = sc.sweep ? State.on(index, sc.sweep, context) : new State(index, state0, context);
        this.state = sc.sweep ? State.on(index, sc.sweep, context) : new State(index, state0, context);
        this.rng = new Anchor(sc.seed).stream('step', sc.number);
        this.now = new Date(inv.at);
        this.lenient = !!inv.replay && Object.keys(inv.arguments ?? {}).length === 0;
        this.trial = !!inv.trial;
        if (this.lenient && inv.replay?.about) {
            // an instance that exists before the step is the one the step runs on, as from its card (R2.1)
            if (this.before.get(inv.replay.about)) (this.inv as { from?: GenerationRef }).from = inv.replay.about;
        }
    }

    /**
     * On a bare replay of an inexact log: does a rule read a slot the log does not hold exactly (R12.7)? Each path is
     * followed from the class it starts on, through references (which a log holds exactly) and child collections.
     */
    private readsInexact(expr: unknown, self?: ConstructModel): boolean {
        const exact = this.lenient ? this.inv.replay?.exact : undefined;
        // a bare replay of an inexact log, or a try (whose slots the reader's fields give are not known yet)
        if (!exact && !this.trial) return false;
        const owner = self ?? (this.target ? this.index.rowSource(this.target.$entity) : this.owner);
        const heads = new Set(['command', lowerFirst(this.inv.command), ...this.params(this.op).map(p => p.name)]);
        for (const p of pathsOf(toNode(expr))) {
            const segs = p.split('.');
            if (heads.has(segs[0])) continue;
            let c: ConstructModel | undefined = owner;
            let i = 0;
            const bound = this.vars.get(segs[0]);
            if (bound && bound.type.k === 'entity') {
                c = this.index.rowSource(bound.type.name);
                i = 1;
            } else if (this.index.entities.has(segs[0]) && segs.length > 1 && !(owner?.fields ?? []).some(f => f.name === segs[0])) {
                c = this.index.rowSource(segs[0]);
                i = 1;
            }
            for (; c && i < segs.length; i++) {
                const name = segs[i];
                if (name === c.identity?.name) break;
                const f = (c.fields ?? []).find(x => x.name === name);
                // a slot this step leaves out because the command gives it is not known after it
                if (f && this.skipped.has(`${c.name}.${name}`)) return true;
                if (f) {
                    if (exact && !(exact.get(c.name)?.has(name) ?? false)) return true;
                    break;
                }
                const r = (c.references ?? []).find(x => x.name === name);
                if (r && this.skipped.has(`${c.name}.${name}`)) return true;
                if (r) {
                    c = this.index.rowSource(r.target);
                    continue;
                }
                const child = childNamedBy(this.index, c, name);
                if (child) {
                    c = this.index.rowSource(child);
                    continue;
                }
                break;
            }
        }
        return false;
    }

    /** The instances the step has bound, by their type names, in the order they were bound (an offer's scope, R2.19). */
    private boundInstances(): { name: string; ref: GenerationRef }[] {
        const out: { name: string; ref: GenerationRef }[] = [];
        for (const [name, b] of this.vars) {
            if (b.type.k !== 'entity' || !/^[A-Z]/.test(name)) continue;
            const v = b.value as Ind | null | undefined;
            if (v && typeof v === 'object' && '$entity' in v) out.push({ name, ref: refOf(v) });
        }
        return out;
    }

    /**
     * On a bare replay, what the interpreter cannot compute: an expression that reads the command (`command`, its
     * type name, the operation's parameters), or one it cannot read at all (OPS-N03, R12.8).
     */
    private readsCommand(expr: unknown, expectEnum?: string): boolean {
        if (this.trial && !this.lenient) {
            // on a try, what reads a field the reader has not given yet
            const args = this.inv.arguments ?? {};
            const missing = (f: string | undefined) => f !== undefined && (args[f] === undefined || args[f] === null);
            const records = new Set(['command', lowerFirst(this.inv.command)]);
            const params = new Set(this.params(this.op).map(p => p.name));
            return pathsOf(toNode(expr)).some(p => {
                const [head, field] = p.split('.');
                return (records.has(head) && missing(field)) || (params.has(head) && missing(head)) || this.pendingBindings.has(head);
            });
        }
        if (!this.lenient) return false;
        const heads = new Set(['command', lowerFirst(this.inv.command), ...this.params(this.op).map(p => p.name)]);
        if (pathsOf(toNode(expr)).some(p => heads.has(p.split('.')[0]))) return true;
        try {
            this.compiled(toNode(expr), expectEnum ? { expectEnum } : {});
            return false;
        } catch (e) {
            if (e instanceof Unreadable) return true;
            throw e;
        }
    }

    /** A bare replay, or a try with a field of its command the reader has not given yet: what fills a collection may be undecided. */
    private fillsUndecided(): boolean {
        if (this.lenient) return true;
        if (!this.trial) return false;
        const args = this.inv.arguments ?? {};
        return fieldsOf(this.index.commands.get(this.inv.command)).some(f => args[f.name] === undefined || args[f.name] === null);
    }

    private readonly usedCreated = new Set<string>();

    /** On a bare replay, the instance the log says this creation made: the about one for the owner, else the next of its class. */
    private loggedCreation(typeName: string): Ind | undefined {
        if (!this.lenient) return undefined;
        if (typeName === this.owner.name && this.logged && this.logged.$entity === typeName && !this.usedCreated.has(keyOf(this.logged))) {
            this.usedCreated.add(keyOf(this.logged));
            return this.logged;
        }
        const view = this.afterView;
        if (!view) return undefined;
        for (const r of this.inv.replay?.created ?? []) {
            if (r.$ref !== typeName) continue;
            const ind = view.get(r);
            if (!ind || this.usedCreated.has(keyOf(ind))) continue;
            this.usedCreated.add(keyOf(ind));
            return ind;
        }
        return undefined;
    }

    /** On a replay without arguments, the identities the about instance gives the command's designating fields. */
    private replayArguments(cmd: ConstructModel | undefined): Obj {
        const out: Obj = {};
        const about = (this.inv.replay?.about ? this.before.get(this.inv.replay.about) : undefined) ?? this.logged;
        if (!about) return out;
        const c = this.index.rowSource(about.$entity);
        const scope = scopeOf(this.index, cmd, this.op);
        for (const f of fieldsOf(cmd)) {
            if (c && designates(this.index, f, c, scope)) out[f.name] = about.$id;
            else {
                const e = [...this.index.entities.values()].find(x => designates(this.index, f, x, scope));
                const refs = e && c ? (c.references ?? []).filter(r => r.target === e.name && parseCardinality(r.cardinality).single) : [];
                const r = refs.length === 1 ? (about[refs[0].name] as { id?: unknown } | null | undefined) : undefined;
                if (r && r.id !== undefined) out[f.name] = r.id;
            }
        }
        return out;
    }

    apply(): Applied {
        const cmd = this.index.commands.get(this.inv.command);
        const args = { ...(this.lenient ? this.replayArguments(this.index.commands.get(this.inv.command)) : {}), ...(this.inv.arguments ?? {}) };
        // a command's identity that designates no entity, not given, is drawn from the step's stream and recorded (R2.20)
        const idf = cmd?.identity;
        const scope = scopeOf(this.index, cmd, this.op);
        if (!this.lenient && idf && (args[idf.name] === undefined || args[idf.name] === null) && ![...this.index.entities.values()].some(e => designates(this.index, { name: idf.name, type: idf.type }, e, scope))) {
            const t = this.index.typeOf(idf.type);
            const stream = new Anchor(this.sc.seed).stream('step', this.sc.number, 'command-identity');
            const recorded = this.sc.recorded?.step?.command?.arguments?.[idf.name];
            args[idf.name] = recorded !== undefined && recorded !== null ? recorded : t.kind === 'primitive' && ['int', 'long', 'integer'].includes(t.name) ? stream.int(1, 2 ** 31 - 1) : stream.uuid();
        }
        // from a card, a field that designates the card's entity is filled with its identity (R2.1)
        if (this.inv.from && this.isEntity(this.owner) && this.inv.from.$ref === this.owner.name) {
            for (const f of fieldsOf(cmd)) if (designates(this.index, f, this.owner, scope) && (args[f.name] === undefined || args[f.name] === null)) args[f.name] = this.inv.from.id;
        }
        (this.inv as { arguments?: Obj }).arguments = args;
        const base: GenerationStep = { step: this.sc.number, at: this.inv.at, kind: 'command' };
        const command = { name: this.inv.command, ...(Object.keys(args).length ? { arguments: args } : {}) } as GenerationStep['command'];
        try {
            // 2. arguments (R2.4); a replay without them checks none (R12.8)
            if (!this.lenient) this.checkArguments(cmd, args, this.trial);
            // an optional field the command leaves out is null, not a value the state does not hold (R2.4): a rule
            // asks `command.slug is not defined` of it. A try and a replay keep what they were given: there a field
            // left out is one the reader has not given yet (R2.18), or arguments the log does not record (R12.8).
            const read: Obj = this.trial || this.lenient ? args : { ...Object.fromEntries(fieldsOf(cmd).filter(f => f.optional && args[f.name] === undefined).map(f => [f.name, null])), ...args };
            this.vars.set('command', { type: { k: 'record', name: this.inv.command }, value: read });
            this.vars.set(lowerFirst(this.inv.command), { type: { k: 'record', name: this.inv.command }, value: read });
            for (const p of this.params(this.op)) if (p.name in args) this.vars.set(p.name, { type: p.type, value: args[p.name] });
            // 3. target (R2.5, R2.6)
            const creation = this.lenient && this.inv.replay?.about && this.isEntity(this.owner) ? !this.before.get(this.inv.replay.about) && (createsOwner(this.op, this.owner) || namesStart(this.owner, this.op)) : this.isCreation(args);
            if (!creation && this.isEntity(this.owner)) this.findTarget(cmd, args);
            // 4. bindings (R2.7), on the state before
            const clauses = clausesOf(this.op);
            for (const c of clauses) if (c.kind === 'resolves' && !this.resolvedEarly?.has(c)) this.resolve(c, this.before);
            // 5. admission by the machines, 6. preconditions (R4.2, R2.8)
            const candidates = this.admission(creation);
            this.preconditions(candidates);
            const transitions = this.select(candidates);
            // 7. effects; a creation by a start transition alone creates its instance first (R2.6)
            if (creation && !createsOwner(this.op, this.owner)) this.creates({ kind: 'creates', type: this.owner.name, assignments: [] });
            // a written operation stub stands in for the effect clauses, and only for them (R11.1)
            const opStub = this.operationStubOf(this.owner, this.op);
            if (opStub) this.operationStub(opStub, this.owner, this.op, this.target, args);
            else this.effects(clauses.filter(c => !['resolves', 'precondition', 'postcondition', 'returns'].includes(String(c.kind))));
            // 8. transitions
            this.applyTransitions(transitions);
            // 9. constraints and invariants
            this.rules();
            // 10. postconditions
            this.postconditions(clauses);
            // 11. events, then returns
            this.emits(clauses);
            const ret = clauses.find(c => c.kind === 'returns');
            if (ret) this.returned = this.value(ret.value as unknown, this.state);
        } catch (e) {
            if (!(e instanceof Rejection)) throw e;
            const about = this.target ? refOf(this.target) : undefined;
            const step: GenerationStep = { ...base, outcome: 'rejected', ...(about ? { about } : {}), operation: this.op.name, command, rejection: e.rejection };
            const readSet = this.readsOf();
            if (readSet) step.reads = readSet;
            // the calls made before the refusal, a stub's that refused included (R11.7)
            if (this.calls.length) (step as { calls?: unknown }).calls = this.calls;
            const ev = this.errorEvent(e.rejection);
            if (ev) {
                step.events = [ev];
                step.rejection = { ...step.rejection, errorEvent: ev.name };
            }
            if (this.inv.causedBy) step.causedBy = this.inv.causedBy;
            return { step, individuals: this.before.individuals(), issued: [], stubs: [...this.stubs], written: [...this.written], ...(this.trial ? { undecided: [...this.undecided] } : {}), bindings: this.boundInstances() };
        }
        const about = this.target ? refOf(this.target) : this.state.created[0] ?? undefined;
        const step: GenerationStep = { ...base, outcome: 'accepted', ...(about ? { about } : {}), operation: this.op.name, command };
        if (this.taken.length === 1 && keyOf(this.taken[0].ind) === keyOf(this.target ?? this.taken[0].ind)) {
            const t = this.taken[0];
            step.transition = { machine: t.machine, from: t.from, to: t.to };
        } else if (this.taken.length) {
            (step as { transitions?: unknown[] }).transitions = this.taken.map(t => ({ machine: t.machine, from: t.from, to: t.to, ...(this.target && keyOf(t.ind) === keyOf(this.target) ? {} : { about: refOf(t.ind) }) }));
        }
        const readSet = this.readsOf();
        if (readSet) step.reads = readSet;
        if (this.state.created.length) step.created = [...this.state.created];
        // what the step took out (a repository's `remove`, a child a stub leaves out), as a refresh records it
        if (this.state.removed.length) step.removed = [...this.state.removed] as GenerationStep['removed'];
        // a value the model did not compute is labelled (R3.5): the default a creation gives a required slot
        const changes = this.state.changes().map(ch => (this.defaulted.has(ch.path) && this.state.isCreated(ch.target) ? { ...ch, by: 'default' } : ch));
        if (changes.length) step.changes = changes;
        step.exact = true;
        step.events = this.events;
        (step as { calls?: unknown }).calls = this.calls;
        (step as { defects?: unknown }).defects = this.defects;
        (step as { alerts?: unknown }).alerts = this.alerts;
        if (this.returned !== undefined) (step as { returned?: unknown }).returned = plain(this.returned);
        // an idempotent operation applied again with the same arguments changes a slot (R2.14, OPS-D11)
        if ((this.op as { idempotent?: boolean }).idempotent && changes.length && about) {
            const last = [...(this.sc.log ?? [])].reverse().find(x => x.outcome === 'accepted' && x.operation === this.op.name && x.about && keyOf(x.about) === keyOf(about));
            if (last && JSON.stringify(last.command?.arguments ?? {}) === JSON.stringify(command?.arguments ?? {})) this.defects.push({ code: 'OPS-D11', message: `"${this.op.name}" is declared idempotent, and applied again with the same arguments it changes ${changes.map(c => c.path).join(', ')}` });
        }
        if (this.inv.causedBy) step.causedBy = this.inv.causedBy;
        return { step, individuals: this.state.individuals(), issued: this.issued, stubs: [...this.stubs], written: [...this.written], ...(this.lenient || this.trial ? { skipped: [...this.skipped] } : {}), ...(this.trial ? { undecided: [...this.undecided] } : {}) };
    }

    // --- 2. arguments -----------------------------------------------------------------------------------------------

    private checkArguments(cmd: ConstructModel | undefined, args: Obj, given = false): void {
        for (const f of fieldsOf(cmd)) {
            const v = args[f.name];
            // a try checks what is given: a field the reader has not given yet is no refusal
            if (given && (v === undefined || v === null)) continue;
            if ((v === undefined || v === null) && !f.optional) throw new Rejection({ kind: 'malformed', field: f.name, constraint: 'required', reason: `${this.inv.command}.${f.name} is required` } as never);
            if (v === undefined || v === null || !f.type) continue;
            // a field that designates an entity by a value of one member takes its compact text too: one identity
            // (GENERATION-METAMODEL.md, Individual); it is read as the value
            const one = this.oneMember(f.type);
            // so does a field typed as an identity is, whether or not it designates (`id : Ulid`, the identity an
            // operation creates under): a generator hands every identity over as its text
            if (one && (typeof v === 'string' || typeof v === 'number') && [...this.index.entities.values()].some(e => designates(this.index, f, e, scopeOf(this.index, cmd, this.op)) || e.identity?.type === f.type)) {
                args[f.name] = { [one]: v };
                const why1 = this.typeProblem(f.type, args[f.name]);
                if (why1) throw new Rejection({ kind: 'malformed', field: f.name, reason: `${this.inv.command}.${f.name}: ${why1}` } as never);
                const vt1 = this.index.values.get(this.index.typeOf(f.type).name);
                if (vt1) this.valueInvariants(vt1, args[f.name] as Obj, `${this.inv.command}.${f.name}`);
                continue;
            }
            const why = this.typeProblem(f.type, v);
            if (why) throw new Rejection({ kind: 'malformed', field: f.name, reason: `${this.inv.command}.${f.name}: ${why}` } as never);
            const broken = this.brokenConstraint(cmd!, f.name, v);
            if (broken) throw new Rejection({ kind: 'malformed', field: f.name, constraint: broken, reason: `${this.inv.command}.${f.name} breaks ${broken}` } as never);
            // a value of a value type keeps its invariants (R2.4)
            const t = this.index.typeOf(f.type);
            const items = t.kind === 'collection' ? (Array.isArray(v) ? v : []) : [v];
            const vt = t.kind === 'value' ? this.index.values.get(t.name) : t.kind === 'collection' && t.element?.kind === 'value' ? this.index.values.get(t.element.name) : undefined;
            if (vt) for (const item of items) this.valueInvariants(vt, item as Obj, `${this.inv.command}.${f.name}`);
        }
    }

    /** The one member of a value type of one member, else undefined. */
    private oneMember(type: string): string | undefined {
        const t = this.index.typeOf(type);
        const fields = t.kind === 'value' ? this.index.values.get(t.name)?.fields ?? [] : [];
        return fields.length === 1 ? fields[0].name : undefined;
    }

    /** The constraint of a command's field a value breaks (`maxLength(500)`), as written, or undefined. */
    private brokenConstraint(cmd: ConstructModel, field: string, v: unknown): string | undefined {
        const f = (cmd.fields ?? []).find(x => x.name === field);
        if (!f) return undefined;
        const c = this.index.constraintsOf(f);
        const raw = (f.constraints ?? []).map(x => String(x).trim());
        const find = (name: string) => raw.find(x => x.startsWith(`${name}(`)) ?? name;
        if (typeof v === 'string') {
            if (c.maxLength !== undefined && v.length > c.maxLength) return find('maxLength');
            if (c.minLength !== undefined && v.length < c.minLength) return find('minLength');
            if (c.pattern && !new RegExp(`^(?:${c.pattern})$`).test(v)) return find('pattern');
        }
        if (typeof v === 'number') {
            if (c.min !== undefined && v < c.min - 5e-7) return raw.find(x => x.startsWith('min(') || x.startsWith('range(')) ?? 'min';
            if (c.max !== undefined && v > c.max + 5e-7) return raw.find(x => x.startsWith('max(') || x.startsWith('range(')) ?? 'max';
        }
        return undefined;
    }

    /** Why a value is not of a type, or undefined. */
    private typeProblem(type: string, v: unknown): string | undefined {
        const t = this.index.typeOf(type);
        switch (t.kind) {
            case 'primitive': {
                const p = t.name;
                if (['int', 'long'].includes(p)) return typeof v === 'number' && Number.isInteger(v) ? undefined : `${JSON.stringify(v)} is not an integer`;
                if (['decimal', 'double', 'float', 'number'].includes(p)) return typeof v === 'number' ? undefined : `${JSON.stringify(v)} is not a number`;
                if (p === 'boolean') return typeof v === 'boolean' ? undefined : `${JSON.stringify(v)} is not a boolean`;
                if (p === 'uuid') return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? undefined : `${JSON.stringify(v)} is not a uuid`;
                if (p === 'date') return typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? undefined : `${JSON.stringify(v)} is not a date`;
                if (p === 'datetime') return typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? undefined : `${JSON.stringify(v)} is not an instant`;
                if (p === 'string' || p === 'text') return typeof v === 'string' ? undefined : `${JSON.stringify(v)} is not a text`;
                return undefined;
            }
            case 'enum':
                return typeof v === 'string' && (this.index.enumMembers(t.name).includes(v) || this.index.enumMembers(t.name).some(m => this.index.enumLiteral(t.name, m) === v)) ? undefined : `${JSON.stringify(v)} is not a member of ${t.name}`;
            case 'value': {
                if (!v || typeof v !== 'object' || Array.isArray(v)) return `${JSON.stringify(v)} is not a ${t.name}`;
                const vt = this.index.values.get(t.name);
                for (const f of vt?.fields ?? []) {
                    const m = (v as Obj)[f.name];
                    const c = this.index.constraintsOf(f);
                    if ((m === undefined || m === null) && !c.optional) return `${t.name}.${f.name} is required`;
                    if (m !== undefined && m !== null) {
                        const why = this.typeProblem(f.type, m);
                        if (why) return `${t.name}.${f.name}: ${why}`;
                        // a member keeps the constraints its value type states (R2.4): a `Code` whose text breaks
                        // the pattern of `Code.value` is not a `Code`
                        const broken = vt ? this.brokenConstraint(vt, f.name, m) : undefined;
                        if (broken) return `${t.name}.${f.name} breaks ${broken}`;
                    }
                }
                return undefined;
            }
            case 'collection':
                if (!Array.isArray(v)) return `${JSON.stringify(v)} is not a list`;
                for (const x of v) {
                    const why = t.element ? this.typeProblem(t.element.name, x) : undefined;
                    if (why) return why;
                }
                return undefined;
            default:
                return undefined;
        }
    }

    private valueInvariants(vt: ConstructModel, value: Obj, where: string): void {
        for (const { inv } of this.index.invariantsOf(vt)) {
            const r = this.run(parseExpr(inv.expression), this.before, { self: vt, selfValue: value, params: inv.params });
            if (r === false) throw new Rejection({ kind: 'invariant', invariant: inv.name, reason: inv.description ?? inv.name } as never);
            void where;
        }
    }

    // --- 3. target ------------------------------------------------------------------------------------------------

    private isEntity(c: ConstructModel): boolean {
        return this.index.entities.has(c.name);
    }

    private isCreation(args: Obj): boolean {
        if (!this.isEntity(this.owner)) return false;
        if (createsOwner(this.op, this.owner)) return true;
        if (!namesStart(this.owner, this.op)) return false;
        if (this.inv.from) return false;
        const cmd = this.index.commands.get(this.inv.command);
        return !fieldsOf(cmd).some(f => designates(this.index, f, this.owner, scopeOf(this.index, cmd, this.op)) && args[f.name] !== undefined && args[f.name] !== null);
    }

    /**
     * The `resolves` clauses up to the first that binds the owner, evaluated in their order (R2.5 item 2, R2.7): the
     * chain through which an operation reaches its target (`resolves Policy from …` then `resolves Holder from
     * Policy`). Undefined when no clause binds the owner. Stage 4 does not evaluate them again.
     */
    private ownerChain(): Clause[] | undefined {
        const clauses = clausesOf(this.op);
        const at = clauses.findIndex(c => c.kind === 'resolves' && c.type === this.owner.name);
        if (at < 0) return undefined;
        const chain = clauses.slice(0, at + 1).filter(c => c.kind === 'resolves');
        for (const c of chain) this.resolve(c, this.before);
        this.resolvedEarly = new Set(chain);
        return chain;
    }

    /** The clauses `ownerChain` evaluated before the target was known. */
    private resolvedEarly?: Set<Clause>;

    /** Why a chain found no target: the first of its bindings that found nothing, by the identity it read, else by what it read (R2.5). */
    private chainMiss(chain: Clause[]): Rejection {
        for (const c of chain) {
            const b = this.vars.get(String(c.type));
            if (b?.value) continue;
            const v = this.value(c.source, this.before);
            const id = v instanceof Miss ? v.info.holder?.id : v;
            if (id !== undefined && id !== null && typeof id !== 'object') return new Rejection({ kind: 'not-found', reason: `No ${String(c.type)} with identity ${String(id)}` });
            return new Rejection({ kind: 'not-found', reason: `No ${String(c.type)} from ${render(parseExpr(c.source))}` });
        }
        return new Rejection({ kind: 'not-found', reason: `No ${this.owner.name}` });
    }

    private findTarget(cmd: ConstructModel | undefined, args: Obj): void {
        const designating = fieldsOf(cmd).filter(f => designates(this.index, f, this.owner, scopeOf(this.index, cmd, this.op)));
        if (this.inv.from) {
            const ind = this.before.get(this.inv.from);
            if (!ind) throw new Rejection({ kind: 'not-found', reason: `No ${this.inv.from.$ref} with identity ${String(this.inv.from.id)}` });
            for (const f of designating) {
                const v = args[f.name];
                if (v !== undefined && v !== null && idText(v) !== idText(ind.$id)) throw new Rejection({ kind: 'malformed', field: f.name, reason: `${this.inv.command}.${f.name} names ${idText(v)}, another ${this.owner.name} than the one it is invoked from (${idText(ind.$id)})` });
            }
            // the chain that resolves the owner, naming another instance than the card's, makes the command malformed
            if (this.ownerChain()) {
                const named = this.vars.get(this.owner.name)?.value as Ind | null | undefined;
                if (named && keyOf(named) !== keyOf(ind)) throw new Rejection({ kind: 'malformed', reason: `${this.inv.command} resolves ${this.owner.name} ${String(named.$id)}, another ${this.owner.name} than the one it is invoked from (${String(ind.$id)})` });
            }
            this.bindTarget(ind);
            return;
        }
        const chain = this.ownerChain();
        if (chain) {
            const ind = this.vars.get(this.owner.name)?.value as Ind | null | undefined;
            if (!ind) throw this.chainMiss(chain);
            this.bindTarget(ind);
            return;
        }
        const ordered = [...designating.filter(f => f.name === cmd?.identity?.name), ...designating.filter(f => f.name !== cmd?.identity?.name)];
        const f = ordered.find(x => args[x.name] !== undefined && args[x.name] !== null);
        if (!f) throw new Rejection({ kind: 'no-target', reason: `${this.inv.command} designates no ${this.owner.name}` });
        const ind = this.before.get({ $ref: this.owner.name, id: args[f.name] });
        if (!ind) throw new Rejection({ kind: 'not-found', reason: `No ${this.owner.name} with identity ${idText(args[f.name])}` });
        this.bindTarget(ind);
    }

    private bindTarget(ind: Ind): void {
        this.noteRead(ind);
        this.target = this.state.get(ind) ?? ind;
        this.bind(this.owner.name, this.target);
    }

    private bind(name: string, value: unknown, type: StaticType = { k: 'entity', name }): void {
        const entityName = type.k === 'entity' ? type.name : name;
        this.vars.set(name, { type, value });
        if (lowerFirst(name) !== name) this.vars.set(lowerFirst(name), { type, value });
        void entityName;
    }

    // --- 4. bindings ----------------------------------------------------------------------------------------------

    /** `resolves X from e` (R2.7): an instance, an identity, an instance of another entity reached through one reference, a list. */
    private resolve(c: Clause, on: State): void {
        const x = String(c.type);
        // on a try, a binding from a field the reader has not given yet is unknown until it is given
        if (this.trial && this.readsCommand(c.source)) {
            this.pendingBindings.add(x);
            this.pendingBindings.add(lowerFirst(x));
        }
        const raw = this.value(c.source as unknown, on);
        const resolveOne = (v: unknown): Ind | undefined => {
            if (v === null || v === undefined || v instanceof Miss) return undefined;
            if (typeof v === 'object' && !Array.isArray(v)) {
                const o = v as Obj;
                const ref = '$entity' in o ? { $ref: String(o.$entity), id: o.$id } : '$ref' in o ? { $ref: String(o.$ref), id: o.id } : undefined;
                // neither an instance nor a reference: an identity value whose type is a value type (`slug : Slug`)
                if (!ref) return on.get({ $ref: x, id: v });
                if (ref.$ref === x) return on.get(ref);
                const other = on.get(ref);
                const e = this.index.rowSource(ref.$ref);
                if (!other || !e) return undefined;
                const there = (e.references ?? []).filter(r => r.target === x && parseCardinality(r.cardinality).single);
                if (there.length === 1) {
                    const r = other[there[0].name] as { $ref: string; id: unknown } | null;
                    return r ? on.get(r) : undefined;
                }
                const xc = this.index.rowSource(x);
                const back = (xc?.references ?? []).filter(r => r.target === ref.$ref && parseCardinality(r.cardinality).single);
                if (back.length === 1) {
                    // the instances pointing at one: the class read whole, even when none is found (R12.10)
                    this.noteAll(x);
                    const hits = (on.all(x) as Ind[]).filter(i => {
                        const r = i[back[0].name] as { id?: unknown } | null;
                        return r && idText(r.id) === idText(ref.id);
                    });
                    return hits[hits.length - 1];
                }
                return undefined;
            }
            return on.get({ $ref: x, id: v });
        };
        const value = Array.isArray(raw) ? raw.map(resolveOne).filter(Boolean) : resolveOne(raw) ?? null;
        for (const v of Array.isArray(value) ? value : value ? [value] : []) this.noteRead(v as Ind);
        this.bind(x, value, Array.isArray(raw) ? { k: 'list', of: { k: 'entity', name: x } } : { k: 'entity', name: x });
        if (value === null) {
            // a reference to an instance the state does not hold reads as not held: its identity is the reference's
            const id = raw instanceof Miss ? raw.info.holder?.id : raw && typeof raw === 'object' && !Array.isArray(raw) ? ((raw as Obj).id ?? (raw as Obj).$id) : raw;
            this.unresolvedIds.set(x, id);
        } else this.unresolvedIds.delete(x);
    }

    private readonly unresolvedIds = new Map<string, unknown>();

    // --- 5, 6. machines and preconditions ---------------------------------------------------------------------------

    private admission(creation: boolean): { sm: StateMachineModel; from: string; candidates: TransitionModel[] }[] {
        const out: { sm: StateMachineModel; from: string; candidates: TransitionModel[] }[] = [];
        if (!this.isEntity(this.owner)) return out;
        for (const sm of machinesOf(this.owner, this.op)) {
            const from = creation ? '[*]' : this.target ? this.before.stateIn(this.owner, sm.name, this.before.get(this.target) ?? this.target) : undefined;
            const leaving = (sm.transitions ?? []).filter(t => names(t, this.op));
            // the machine that refuses and the states the operation leaves from in it: what a reader words the refusal from
            const states = [...new Set(leaving.map(t => t.from))];
            if (from === undefined) throw new Rejection({ kind: 'not-in-state', machine: sm.name, from: states, reason: `${this.owner.name} ${String(this.target?.$id)} is outside ${sm.name}: "${this.op.name}" is not possible` });
            const candidates = leaving.filter(t => t.from === from);
            if (!candidates.length) {
                if (creation) continue;
                throw new Rejection({ kind: 'not-in-state', state: from, machine: sm.name, from: states, reason: `${this.op.name} is not possible from ${from}; it is from ${states.join(', ')}` });
            }
            out.push({ sm, from, candidates });
        }
        return out;
    }

    private preconditions(machines: { sm: StateMachineModel; candidates: TransitionModel[] }[]): void {
        const failing: NonNullable<GenerationStep['rejection']>[] = [];
        for (const c of clausesOf(this.op)) {
            if (c.kind !== 'precondition') continue;
            if (this.lenient && ((c.exprs as unknown[] | undefined) ?? []).some(x => this.readsCommand(x) || this.readsInexact(x))) continue;
            if (this.trial && ((c.exprs as unknown[] | undefined) ?? []).some(x => this.readsCommand(x))) {
                this.undecided.push(String(c.name ?? 'precondition'));
                continue;
            }
            const f = this.precondition(c);
            if (f) failing.push(f);
        }
        if (failing.length) {
            const [first, ...also] = failing;
            throw new Rejection({ kind: 'precondition', ...first, ...(also.length ? { also: also.map(a => ({ precondition: a.precondition!, ...(a.condition ? { condition: a.condition } : {}), ...(a.reason ? { reason: a.reason } : {}), ...(a.unknown ? { unknown: true } : {}), ...(a.unresolved?.length ? { unresolved: a.unresolved } : {}) })) } : {}) });
        }
        // the candidates' own preconditions select among them; every candidate failing rejects
        for (const m of machines) {
            const holding: TransitionModel[] = [];
            const fails: NonNullable<GenerationStep['rejection']>[] = [];
            for (const t of m.candidates) {
                const conds = ((t as { conditions?: Clause[] }).conditions ?? []).filter(c => {
                    if (c.kind !== 'precondition') return false;
                    const exprs = (c.exprs as unknown[] | undefined) ?? [];
                    if (this.lenient && exprs.some(x => this.readsCommand(x) || this.readsInexact(x))) return false;
                    if (this.trial && exprs.some(x => this.readsCommand(x))) {
                        if (!this.undecided.includes(String(c.name))) this.undecided.push(String(c.name ?? 'precondition'));
                        return false;
                    }
                    return true;
                });
                const f = conds.map(c => this.precondition(c)).find(Boolean);
                if (f) fails.push(f);
                else holding.push(t);
            }
            (m as { holding?: TransitionModel[] }).holding = holding;
            if (!holding.length) throw new Rejection({ kind: 'transition-precondition', ...fails[0] });
        }
    }

    /** A precondition on the state before: undefined when it holds, else what the rejection says of it. */
    private precondition(c: Clause): Omit<NonNullable<GenerationStep['rejection']>, 'kind'> | undefined {
        const exprs = (c.exprs as unknown[] | undefined) ?? [];
        const tree = exprs.slice(1).reduce((left: unknown, right) => ({ left, op: 'and', right }), exprs[0]);
        const node = parseExpr(tree);
        const r = this.run(node, this.before, {});
        if (r === true) return undefined;
        // a replay without arguments refuses only on what it can decide: an unknown precondition held, the log says (R12.8)
        if (this.lenient && r !== false) return undefined;
        const name = String(c.name ?? 'precondition');
        const unresolved = [...this.vars.entries()].filter(([k, b]) => b.value === null && /^[A-Z]/.test(k) && pathsOf(node).some(p => p.split('.')[0] === k || p.split('.')[0] === lowerFirst(k))).map(([k]) => k);
        const unknown = r !== false;
        // the paths the precondition reads that the state does not hold (R2.8, R3.4)
        const notHeld = r instanceof Miss ? pathsOf(node).filter((p, i, all) => all.indexOf(p) === i && this.run({ k: 'path', path: p }, this.before, {}) instanceof Miss) : [];
        return { precondition: name, condition: renderCondition(exprs), ...(c.reason ? { reason: String(c.reason) } : {}), unknown, ...(unknown && unresolved.length ? { unresolved } : {}), ...(notHeld.length ? { notHeld } : {}) };
    }

    private select(machines: { sm: StateMachineModel; from: string; candidates: TransitionModel[] }[]): { sm: StateMachineModel; t: TransitionModel }[] {
        const out: { sm: StateMachineModel; t: TransitionModel }[] = [];
        for (const m of machines) {
            const holding = (m as { holding?: TransitionModel[] }).holding ?? m.candidates;
            if (holding.length === 1) {
                out.push({ sm: m.sm, t: holding[0] });
                continue;
            }
            // a replay without arguments leaves out the conditions that read the command: the log says which (R12.8)
            const logged = this.lenient ? holding.find(t => this.inv.replay?.transitions?.some(x => x.machine === m.sm.name && x.from === t.from && x.to === t.to)) : undefined;
            if (logged) {
                out.push({ sm: m.sm, t: logged });
                continue;
            }
            // the one whose target the operation assigns to the state field as a literal, if exactly one
            const b = this.index.stateBinding(this.owner, m.sm);
            const assigned = b ? this.assignedLiterals(b.field.name) : [];
            const chosen = holding.filter(t => assigned.includes(t.to));
            if (chosen.length === 1) out.push({ sm: m.sm, t: chosen[0] });
            else {
                out.push({ sm: m.sm, t: holding[0] });
                this.defects.push({ code: 'OPS-D07', message: `"${this.op.name}" may take ${holding.length} transitions of ${m.sm.name} from ${m.from}: the first declared is taken` });
            }
        }
        return out;
    }

    private assignedLiterals(field: string): string[] {
        const out: string[] = [];
        const visit = (cs: Clause[]) => {
            for (const c of cs) {
                if ((c.kind === 'sets' || c.kind === 'creates') && c.type === this.owner.name) for (const a of (c.assignments as { field: string; value: { path?: string } }[]) ?? []) if (a.field === field && a.value?.path) out.push(a.value.path.split('.').pop()!);
                if (c.kind === 'foreach') visit((c.body as Clause[]) ?? []);
            }
        };
        visit(clausesOf(this.op));
        return out;
    }

    // --- 7. effects -----------------------------------------------------------------------------------------------

    private effects(clauses: Clause[]): void {
        for (const c of clauses) {
            switch (c.kind) {
                case 'creates':
                    this.creates(c);
                    break;
                case 'sets':
                    this.sets(c);
                    break;
                case 'foreach': {
                    if (this.readsCommand(c.collection)) break;
                    const items = this.value(c.collection, this.state);
                    // a collection not held (R1.3), which a generation read rather than built leaves out, cannot be iterated:
                    // the step is refused, not found and unknown (R3.7); an instance a run created holds its collections (R3.5)
                    if (items instanceof Miss) {
                        const at = render(parseExpr(c.collection));
                        throw new Rejection({ kind: 'not-found', unknown: true, notHeld: [at], reason: `${at}, which the step iterates, is not held: ${items.reason}` } as never);
                    }
                    const list = Array.isArray(items) ? items : items === null || items === undefined ? [] : [items];
                    const variable = String(c.variable);
                    const type = this.typeOf(c.collection);
                    for (const item of list) {
                        this.vars.set(variable, { type: type.k === 'list' ? type.of : { k: 'any' }, value: item });
                        this.effects((c.body as Clause[]) ?? []);
                    }
                    this.vars.delete(variable);
                    break;
                }
                case 'serviceCall':
                    if ((((c.args as { args?: unknown[] } | undefined)?.args ?? []) as unknown[]).some(a => this.readsCommand(a))) break;
                    this.call(c);
                    break;
                case 'resolves':
                    this.resolve(c, this.state);
                    break;
                case 'emits':
                    // raised in the order of the clauses, its payload evaluated after the transitions (R3.2, R6.1)
                    this.pendingEmits.push({ clause: c, vars: new Map(this.vars) });
                    break;
                default:
                    break;
            }
        }
    }

    /** The events to raise: an emit clause with the bindings it ran with, or an event an operation stub returned, as data. */
    private readonly pendingEmits: ({ clause: Clause; vars: Map<string, Bound> } | { data: { event: string; payload: Obj } })[] = [];
    /** The events the transitions taken declare (D14), raised after the operation's own. */
    private readonly transitionEmits: { clause: Clause; vars: Map<string, Bound> }[] = [];

    private creates(c: Clause): void {
        const typeName = String(c.type);
        const t = this.index.entities.get(typeName);
        if (!t) throw new Rejection({ kind: 'malformed', reason: `${typeName} is no entity of the model` });
        const all = (c.assignments as { field: string; value: unknown }[]) ?? [];
        const assignments = all.filter(a => !this.readsCommand(a.value, this.enumOf(t, a.field)));
        for (const a of all) if (!assignments.includes(a)) this.skipped.add(`${typeName}.${a.field}`);
        // every right-hand side before any slot is written (R3.2)
        const values = assignments.map(a => ({ field: a.field, value: this.value(a.value, this.state, false, this.enumOf(t, a.field)) }));
        this.createWith(t, values);
    }

    /** A creation with its values computed (R3.5): its identity, its owner, its slots, the defaults of the others. */
    private createWith(t: ConstructModel, values: { field: string; value: unknown }[]): void {
        const typeName = t.name;
        const idName = t.identity?.name;
        const given = values.find(v => v.field === idName);
        const cmd = this.index.commands.get(this.inv.command);
        const fromCommand = idName && fieldsOf(cmd).some(f => f.name === idName) ? (this.inv.arguments ?? {})[idName] : undefined;
        const logged = this.loggedCreation(typeName);
        const id = logged ? logged.$id : (given?.value ?? fromCommand ?? this.recordedIdentity(typeName) ?? this.newIdentity(t));
        // a child entity is created inside the aggregate bound in the body (R3.5)
        const aggregate = [...this.index.entities.values()].find(a => (a.entities ?? []).includes(typeName));
        const owner = aggregate ? ((this.vars.get(aggregate.name)?.value as Ind | undefined) ?? undefined) : undefined;
        const ind = this.state.create(typeName, id, owner ? this.state.get(owner) ?? owner : undefined, this.contextOf(typeName));
        // a replayed creation: the slots the log gives the instance, but its state fields, which its transitions set
        if (logged) {
            const stateFields = new Set((t.stateMachines ?? []).map(sm => this.index.stateBinding(t, sm)?.field.name).filter((x): x is string => !!x));
            for (const [k, v] of Object.entries(logged)) if (!k.startsWith('$') && k !== idName && !stateFields.has(k) && !values.some(x => x.field === k)) this.state.write(ind, k, structuredClone(v));
            this.state.indexChildren(ind);
        }
        for (const v of values) if (v.field !== idName) this.assign(t, ind, v.field, v.value, true);
        for (const f of t.fields ?? []) {
            if (f.name === idName || values.some(v => v.field === f.name) || (logged && f.name in logged)) continue;
            const ft = this.index.typeOf(f.type);
            // a creation holds its collections, empty until something adds to them (R3.5); in a try that leaves the
            // reader's fields undecided, what fills them may be undecided too: they stay unknown
            if (ft.kind === 'collection') {
                if (!this.fillsUndecided()) this.state.write(ind, f.name, []);
                continue;
            }
            const d = this.index.defaultOf(f);
            const cons = this.index.constraintsOf(f);
            // a value the record holds for a slot nothing assigns: a drawn one, labelled a default (R3.5, R12.9)
            const kept = this.recordedDefault(typeName, id, f.name);
            if (d !== undefined) this.state.write(ind, f.name, d);
            else if (kept !== undefined && (cons.optional ? this.recordedOptional(typeName, id, f.name) : true)) {
                this.defaulted.add(f.name);
                this.state.write(ind, f.name, structuredClone(kept));
            } else if (cons.optional) this.state.write(ind, f.name, null);
            else this.state.write(ind, f.name, this.labelledDefault(f));
        }
        for (const r of t.references ?? []) {
            if (values.some(v => v.field === r.name) || (logged && r.name in logged)) continue;
            const card = parseCardinality(r.cardinality);
            if (!card.single) {
                if (!this.fillsUndecided()) this.state.write(ind, r.name, []);
                continue;
            }
            // a required reference nothing assigns: the instance the record names, labelled a default (R3.5, R12.9)
            const kept = card.min > 0 ? this.recordedDefault(typeName, id, r.name) : undefined;
            if (kept && typeof kept === 'object' && '$ref' in (kept as object)) {
                this.defaulted.add(r.name);
                this.state.write(ind, r.name, structuredClone(kept));
            } else this.state.write(ind, r.name, null);
        }
        // an aggregate's child entities no slot names (`entities { Shipment }`): their collection, empty (R3.5)
        for (const child of t.entities ?? []) {
            if ((t.references ?? []).some(r => r.target === child) || (t.fields ?? []).some(f => this.index.typeOf(f.type).kind === 'collection' && (this.index.typeOf(f.type) as { element?: { name?: string } }).element?.name === child)) continue;
            const name = ownedCollectionName(this.index, t, child);
            if (!this.fillsUndecided() && !(name in ind)) this.state.write(ind, name, []);
        }
        this.bind(typeName, ind);
        if (!this.target && typeName === this.owner.name) this.target = ind;
        // an instance created besides the handler's own (a service's creation, one a turn of a `foreach`) enters its
        // machines by the start transitions that name the operation (R3.5, R4.3); the handler's own enters with step 8
        else {
            for (const sm of machinesOf(t, this.op)) {
                const start = (sm.transitions ?? []).find(x => x.from === '[*]' && names(x, this.op));
                if (!start) continue;
                this.state.setState(t, sm.name, ind, start.to);
                this.taken.push({ machine: sm.name, from: '[*]', to: start.to, ind, owner: t });
            }
        }
    }

    /** The value the record gives a creation's slot nothing assigns: the step's `by: default` change, else the given slot. */
    private recordedDefault(entity: string, id: unknown, field: string): unknown {
        const ch = (this.sc.recorded?.step?.changes ?? []).find(c => c.path === field && (c as { by?: string }).by === 'default' && (c.target as GenerationRef).$ref === entity && String((c.target as GenerationRef).id) === String(id));
        if (ch) return ch.to;
        const v = this.sc.recorded?.slot?.(entity, id, field);
        return v === null ? undefined : v;
    }

    /** An optional slot takes a recorded value only when the step records it as a default, or the record names it (a scenario's). */
    private recordedOptional(entity: string, id: unknown, field: string): boolean {
        if ((this.sc.recorded?.step?.changes ?? []).some(c => c.path === field && (c as { by?: string }).by === 'default' && (c.target as GenerationRef).$ref === entity && String((c.target as GenerationRef).id) === String(id))) return true;
        return this.sc.recorded?.slot?.(entity, id, `?${field}`) === true;
    }

    /** The value a creation gives a required field it does not assign (R3.5): the step's instant, its date, a drawn value. */
    private labelledDefault(f: FieldModel): unknown {
        const t = this.index.typeOf(f.type);
        this.defaulted.add(f.name);
        if (t.kind === 'primitive') {
            if (t.name === 'datetime') return this.inv.at;
            if (t.name === 'date') return this.inv.at.slice(0, 10);
            if (t.name === 'boolean') return false;
            if (['int', 'long', 'decimal', 'double', 'float', 'number'].includes(t.name)) return 0;
            if (t.name === 'uuid') return this.rng.uuid();
            return '';
        }
        if (t.kind === 'enum') return this.index.enumLiteral(t.name, this.index.enumMembers(t.name)[0]);
        return null;
    }

    private readonly defaulted = new Set<string>();

    /** The next identity the log records for a creation of `entity` (R12.8), on a re-execution. */
    private recordedIdentity(entity: string): unknown {
        const list = (this.sc.recorded?.step?.created ?? this.inv.identities ?? []).filter(r => r.$ref === entity);
        const k = this.identitiesUsed.get(entity) ?? 0;
        if (k >= list.length) return undefined;
        this.identitiesUsed.set(entity, k + 1);
        return list[k].id;
    }
    private readonly identitiesUsed = new Map<string, number>();

    private newIdentity(t: ConstructModel): unknown {
        const type = t.identity ? this.index.typeOf(t.identity.type) : undefined;
        if (type?.kind === 'primitive' && (type.name === 'int' || type.name === 'long')) {
            const used = (this.state.all(t.name) as Ind[]).map(i => Number(i.$id)).filter(Number.isFinite);
            return (used.length ? Math.max(...used) : 0) + 1;
        }
        return this.rng.uuid();
    }

    /** The context a new instance belongs to: the step's (R8.1), when the model has contexts. */
    private contextOf(entity: string): string | undefined {
        if (this.context !== undefined) return this.context;
        const contexts = [...this.index.classesOfContext.entries()].filter(([, set]) => set.has(entity)).map(([c]) => c);
        return contexts.length > 1 ? this.index.moduleOf.get(entity) : undefined;
    }

    private sets(c: Clause): void {
        const typeName = String(c.type);
        const bound = this.vars.get(typeName)?.value as Ind | null | undefined;
        const ind = bound ? this.state.get(bound) : undefined;
        if (!ind) throw new Rejection({ kind: 'not-found', reason: this.unresolvedIds.has(typeName) ? `No ${typeName} with identity ${String(this.unresolvedIds.get(typeName))}` : `No ${typeName} to set (${typeName} is unresolved)` });
        const t = this.index.rowSource(ind.$entity)!;
        const all = (c.assignments as { field: string; value: unknown }[]) ?? [];
        const assignments = all.filter(a => !this.readsCommand(a.value, this.enumOf(t, a.field)));
        for (const a of all) if (!assignments.includes(a)) this.skipped.add(`${typeName}.${a.field}`);
        const values = assignments.map(a => ({ field: a.field, value: this.value(a.value, this.state, false, this.enumOf(t, a.field)) }));
        for (const v of values) this.assign(t, ind, v.field, v.value, this.state.isCreated(ind));
    }

    /** One assignment: a state field waits for the transitions (R4.4); a value is rounded to six decimals; a reference stores a reference. */
    private assign(t: ConstructModel, ind: Ind, field: string, v: unknown, fresh: boolean): void {
        const sm = (t.stateMachines ?? []).find(m => this.index.stateBinding(t, m)?.field.name === field);
        if (sm) {
            this.stateWrites.push({ ind, field, value: plain(v) });
            if (fresh) this.state.write(ind, field, plain(v));
            return;
        }
        const f = this.index.fieldOf(t, field);
        const r = this.index.referenceOf(t, field);
        if (f && !fresh && this.index.constraintsOf(f).immutable) throw new Rejection({ kind: 'constraint', field, constraint: 'immutable', reason: `${t.name}.${field} is immutable` });
        if (r) {
            // a reference to a value type is an owned collection of values: the values themselves, plain objects
            if (this.index.values.has(r.target) && !this.index.entities.has(r.target)) {
                const many = !parseCardinality(r.cardinality).single;
                const list = (Array.isArray(v) ? v : v === null || v === undefined || v instanceof Miss ? [] : [v]).map(x => (x instanceof Miss ? null : plain(x)));
                this.state.write(ind, field, many ? list : (list[0] ?? null));
                return;
            }
            this.state.write(ind, field, this.asReference(r.target, v, !parseCardinality(r.cardinality).single));
            return;
        }
        const ft = f ? this.index.typeOf(f.type) : undefined;
        if (ft?.kind === 'entity') {
            this.state.write(ind, field, this.asReference(ft.name, v, false));
            return;
        }
        // a decimal is rounded to its scale: `scale(n)`, else six (R3.4, D24)
        const scale = Number(/^scale\((\d+)\)$/.exec((f?.constraints ?? []).map(x => String(x).trim()).find(x => /^scale\(\d+\)$/.test(x)) ?? '')?.[1] ?? 6);
        this.state.write(ind, field, typed(roundDecimals(plain(v), ft?.kind === 'primitive' && ['decimal', 'double', 'float', 'number'].includes(ft.name), scale), ft));
    }

    private asReference(target: string, v: unknown, many: boolean): unknown {
        const one = (x: unknown): unknown => {
            if (x === null || x === undefined || x instanceof Miss) return null;
            if (typeof x === 'object') {
                const o = x as Obj;
                if ('$entity' in o) return { $ref: String(o.$entity), id: o.$id };
                if ('$ref' in o) return { $ref: String(o.$ref), id: o.id };
                return null;
            }
            return { $ref: target, id: x };
        };
        if (many) return (Array.isArray(v) ? v : v === null || v === undefined ? [] : [v]).map(one);
        return one(Array.isArray(v) ? v[0] : v);
    }

    // --- calls ------------------------------------------------------------------------------------------------------

    private call(c: Clause): void {
        const path = String(c.path);
        const rawArgs = ((c.args as { args?: unknown[] } | undefined)?.args ?? []) as unknown[];
        const [head, name] = path.includes('.') ? [path.slice(0, path.lastIndexOf('.')), path.slice(path.lastIndexOf('.') + 1)] : [undefined, path];
        const argNodes = rawArgs.map(a => parseExpr(a));
        // an operation of the instance bound to the head, or of the target when the head is its type
        const bound = head ? (this.vars.get(head)?.value as Ind | Ind[] | null | undefined) : undefined;
        if (head && bound !== undefined) {
            if (bound === null) throw new Rejection({ kind: 'not-found', reason: `No ${head} with identity ${String(this.unresolvedIds.get(head) ?? '')}`.trimEnd() });
            const insts = (Array.isArray(bound) ? bound : bound ? [bound] : []) as Ind[];
            for (const ind of insts) {
                const t = this.index.rowSource(ind.$entity);
                const op = t?.operations?.find(o => o.name === name);
                if (!t || !op) throw new Rejection({ kind: 'callee', reason: `${ind.$entity} has no operation ${name}` });
                this.inline(t, op, ind, argNodes);
            }
            return;
        }
        const service = head ? this.index.services.get(head) : undefined;
        const sop = service?.operations?.find(o => o.name === name);
        if (service && sop) {
            if (service.kind === 'repository' && !standsForStub(service, sop)) {
                this.repository(service, name, argNodes);
                return;
            }
            if (clausesOf(sop).length && service.kind !== 'infrastructure-service') {
                this.inline(service, sop, undefined, argNodes);
                return;
            }
            // no body: a stub, written or default; the default one of a void operation does nothing and records the call (§11)
            this.stubCall(path, sop, this.argumentsOf(sop, argNodes));
            return;
        }
        // a command of the model: after the commit, on the agenda (R3.11)
        const cmdName = name && this.index.commands.has(name) ? name : undefined;
        if (cmdName) {
            const values: Obj = {};
            const called = this.index.commands.get(cmdName);
            argNodes.forEach(a => {
                if (a.k === 'named') values[a.name] = plain(this.value(a.value, this.state, true, this.enumOf(called, a.name)));
                else if (a.k === 'bin' && a.op === '=' && a.left.k === 'path') values[a.left.path] = plain(this.value(a.right, this.state, true, this.enumOf(called, a.left.path)));
            });
            this.issued.push({ command: cmdName, arguments: values, kind: 'call' });
            this.calls.push({ target: path, arguments: values } as never);
            return;
        }
        // a function the model does not declare, which a written stub stands in for (R11.1); its result is dropped
        if (!head && this.sc.stubs?.has(name)) {
            this.functionStub(name, argNodes.map(a => plain(this.value(a.k === 'named' ? a.value : a, this.state, true))));
            return;
        }
        // a name the model does not declare: the call is recorded, and nothing happens (OPS-S02)
        const named = argNodes.length > 0 && argNodes.every(a => a.k === 'named' || (a.k === 'bin' && a.op === '=' && a.left.k === 'path' && !a.left.path.includes('.')));
        const values = named ? Object.fromEntries(argNodes.map(a => (a.k === 'named' ? [a.name, plain(this.value(a.value, this.state, true))] : [(a as { left: { path: string } }).left.path, plain(this.value((a as { right: Node }).right, this.state, true))]))) : argNodes.map(a => plain(this.value(a, this.state, true)));
        this.calls.push({ target: path, arguments: values });
    }

    /**
     * A call a stub answers (R3.9, §11): the written one through the host, else the default one of R11.6. The call is
     * recorded with its arguments, its result and the stub; a stub that fails on purpose rejects the step with kind
     * `service-failure` (R11.4), one that breaks its contract with `stub-error` (R11.5).
     */
    private stubCall(path: string, sop: OperationModel, args: Obj): unknown {
        const returns = (sop as { returns?: string }).returns;
        const typed = returns !== undefined && returns !== 'void';
        const rng = new Anchor(this.sc.seed).stream('stub', this.sc.number, this.calls.length);
        const host = this.sc.stubs;
        const recordedCall = this.sc.recorded?.step?.calls?.[this.calls.length];
        // a call the default answered keeps the default (R11.7): its recorded result stands, a written stub that the
        // folder holds now answers only the steps appended after it
        const byDefault = !!recordedCall && recordedCall.target === path && recordedCall.stub === path && recordedCall.stubSha256 === undefined && !!this.sc.recorded?.defaults?.has(path);
        // a call a prompt answered keeps the answer its step records (R11.5): a re-execution asks no model, and needs
        // neither the prompt nor a host
        const byInference = !!recordedCall && recordedCall.target === path && recordedCall.stub === path && !byDefault && !!this.sc.recorded?.inferred?.has(`${path}\u0000${(recordedCall as { stubSha256?: string }).stubSha256 ?? ''}`);
        if (byInference) {
            const sha = (recordedCall as { stubSha256?: string }).stubSha256;
            this.calls.push({ target: path, arguments: args, ...('result' in recordedCall! ? { result: recordedCall!.result } : {}), stub: path, ...(sha !== undefined ? { stubSha256: sha } : {}) } as never);
            return typed ? recordedCall!.result : undefined;
        }
        if (host?.has(path) && !byDefault) {
            if (host.inferred?.(path)) return this.promptCall(path, args, returns, typed);
            return this.hostCall(path, path, args, args, v => {
                const wrong = typed ? this.wrongType(returns!, v) : v !== undefined && v !== null ? 'a value' : undefined;
                return wrong ? `${wrong}, not ${typed ? `a ${returns}` : 'nothing'}` : undefined;
            }, typed);
        }
        // a default stub's result: the record's, else drawn (R11.6, R12.9)
        const value = typed ? (recordedCall && recordedCall.target === path && 'result' in recordedCall ? recordedCall.result : this.defaultValue(returns!, args, rng)) : undefined;
        this.calls.push({ target: path, arguments: args, ...(typed ? { result: plain(value) } : {}), stub: path });
        this.stubs.add(path);
        return value;
    }

    /**
     * A stub a prompt answers (R11.1): the host gives the text a language model wrote for this call, or suspends
     * until it has one. The text is the result where the operation returns a text or an enum, the one member of the
     * value it returns, and for an operation that returns nothing, what the service said: the call records it, and
     * no rule reads it. A text that is not one of the enum's values rejects the step (`stub-error`).
     */
    private promptCall(path: string, args: Obj, returns: string | undefined, typed: boolean): unknown {
        const rng = new Anchor(this.sc.seed).stream('stub', this.sc.number, this.calls.length);
        this.written.add(path);
        const out = this.sc.stubs!.call(path, args, this.stubContext(rng));
        if (!out.ok) {
            this.calls.push({ target: path, arguments: args, stub: path });
            throw new Rejection({ kind: out.kind, reason: out.reason } as never);
        }
        const text = typeof out.value === 'string' ? out.value.trim() : out.value;
        const answer = promptAnswer(this.index, returns);
        let why: string | undefined;
        if (typeof text !== 'string' || !text) why = 'no text';
        else if ('reason' in answer) why = `a text, and ${answer.reason}`;
        else if (answer.values && !answer.values.includes(text)) why = `${JSON.stringify(text)}, which is none of ${answer.values.join(', ')}`;
        if (why) {
            this.calls.push({ target: path, arguments: args, stub: path });
            throw new Rejection({ kind: 'stub-error', reason: `the model that answers ${path} wrote ${why}` } as never);
        }
        const value = !('reason' in answer) && answer.member ? { [answer.member]: text } : text;
        this.calls.push({ target: path, arguments: args, result: plain(value), stub: path });
        return typed ? value : undefined;
    }

    /** What a written stub receives besides its arguments (R11.3): the step's instant, its number, its command, a random source, the state. */
    private stubContext(rng: Stream): StubCallContext {
        return {
            now: this.inv.at,
            today: this.inv.at.slice(0, 10),
            step: this.sc.number,
            command: { name: this.inv.command, arguments: this.inv.arguments ?? {} },
            random: { number: () => rng.uniform(), int: (lo, hi) => rng.int(lo, hi), uuid: () => rng.uuid() },
            state: (() => {
                const v = stubStateView(this.sc.index, this.state);
                return {
                    get: (name, id) => {
                        const hit = v.get(name, id);
                        this.noteRead(hit as Ind | undefined);
                        return hit;
                    },
                    all: name => {
                        const dot = String(name).indexOf('.');
                        const ctx = dot > 0 && this.sc.index.classesOfContext.has(String(name).slice(0, dot)) ? String(name).slice(0, dot) : undefined;
                        this.noteAll(ctx ? String(name).slice(dot + 1) : String(name), ctx);
                        return v.all(name);
                    },
                };
            })(),
        };
    }

    /**
     * A written stub's call through the host (R11.4, R11.5): its value, the call recorded with what it was given and
     * what it returned; a stub that fails on purpose rejects the step with kind `service-failure`, one that breaks its
     * contract or returns what `wrong` refuses with kind `stub-error`, the call recorded all the same.
     */
    private hostCall(name: string, target: string, args: Obj | unknown[], recorded: unknown, wrong: (v: unknown) => string | undefined, withResult = true): unknown {
        const rng = new Anchor(this.sc.seed).stream('stub', this.sc.number, this.calls.length);
        this.written.add(name);
        const out = this.sc.stubs!.call(name, args, this.stubContext(rng));
        if (!out.ok) {
            this.calls.push({ target, arguments: recorded, stub: name });
            throw new Rejection({ kind: out.kind, reason: out.reason, ...(out.kind === 'service-failure' && out.errorEvent ? { errorEvent: out.errorEvent } : {}) } as never);
        }
        const why = wrong(out.value);
        if (why) {
            this.calls.push({ target, arguments: recorded, stub: name });
            throw new Rejection({ kind: 'stub-error', reason: `the stub of ${name} returns ${why}` } as never);
        }
        this.calls.push({ target, arguments: recorded, ...(withResult ? { result: plain(out.value === undefined ? null : out.value) } : {}), stub: name });
        return out.value;
    }

    /** A function the model calls and does not declare, which a written stub answers (R11.1): its arguments in order. */
    private functionStub(name: string, args: unknown[]): unknown {
        return this.hostCall(name, name, args, args, () => undefined);
    }

    /** The stub name of an operation's effects, when a written stub stands in for them (R11.9). */
    private operationStubOf(t: ConstructModel, op: OperationModel): string | undefined {
        if (!this.sc.stubs || !['entity', 'aggregate', 'read-only-entity'].includes(String(t.kind))) return undefined;
        const name = stubName(this.sc.index, t, commandOf(op) ?? op.name);
        return this.sc.stubs.has(name) ? name : undefined;
    }

    /**
     * A written stub in place of an operation's effect clauses (R11.1): it receives the command (an internal
     * operation's arguments), the target and the bindings, and returns the effects as data, which are applied here:
     * the instances it creates, the slots it sets, the events it raises, each of which its operation or one of its
     * transitions must declare (R11.5). The target, the bindings and the preconditions came before it; the
     * transitions, the rules, the postconditions and the events come after it, as for any operation (R2.2).
     */
    private operationStub(name: string, t: ConstructModel, op: OperationModel, ind: Ind | undefined, args: Obj): void {
        const bindings: Obj = {};
        for (const c of clausesOf(op)) {
            if (c.kind !== 'resolves') continue;
            const v = this.vars.get(String(c.type))?.value;
            bindings[String(c.type)] = v === undefined || v === null || v instanceof Miss ? null : asData(Array.isArray(v) ? v.map(x => this.state.get(x as Ind) ?? x) : this.state.get(v as Ind) ?? v);
        }
        const target = ind ? asData(this.state.get(ind) ?? ind) : null;
        const allowed = new Set<string>(declaredEmits(op));
        for (const sm of t.stateMachines ?? []) for (const tr of sm.transitions ?? []) if (names(tr, op)) for (const e of (tr as { emits?: { event?: string }[] }).emits ?? []) if (e.event) allowed.add(String(e.event));
        const effects = this.hostCall(name, name, { command: args, target, bindings }, args, v => this.wrongEffects(v, allowed)) as Effects | null | undefined;
        for (const c of effects?.creates ?? []) {
            const ct = this.index.entities.get(c.entity)!;
            const values = Object.entries(c.slots ?? {}).map(([field, value]) => ({ field, value }));
            for (const v of values) this.stubSlot(name, ct, v.field, v.value);
            this.createWith(ct, values);
        }
        for (const s of effects?.sets ?? []) {
            const at = this.state.get({ $ref: String(s.target.$ref), id: s.target.id } as GenerationRef);
            if (!at) throw new Rejection({ kind: 'stub-error', reason: `the stub of ${name} returns a change of ${String(s.target.$ref)} ${String(s.target.id)}, which the state does not hold` } as never);
            const st = this.index.rowSource(at.$entity)!;
            for (const [field, value] of Object.entries(s.slots ?? {})) {
                // the collection of an aggregate's own children: those the stub returns stay, the others are taken out
                // (a child is created by `creates`, never by a change)
                const held = ((this.state.get(at) ?? at) as Obj)[field];
                if (Array.isArray(held) && held.length && held.every(x => x && typeof x === 'object' && '$entity' in (x as object)) && Array.isArray(value)) {
                    const kept = new Set(value.map(x => idText(((x ?? {}) as Obj).$id ?? ((x ?? {}) as Obj).id)));
                    for (const child of held as Ind[]) if (!kept.has(idText(child.$id))) this.state.removeChild(this.state.get(at) ?? at, field, child);
                    continue;
                }
                this.stubSlot(name, st, field, value);
                this.assign(st, at, field, value, this.state.isCreated(at));
            }
        }
        for (const e of effects?.emits ?? []) this.pendingEmits.push({ data: { event: e.event, payload: (e.payload ?? {}) as Obj } });
    }

    /** Why an operation stub's effects are not effects its operation may have (R11.5), else undefined. */
    private wrongEffects(v: unknown, allowed: ReadonlySet<string>): string | undefined {
        if (v === undefined || v === null) return undefined;
        if (typeof v !== 'object' || Array.isArray(v)) return `${JSON.stringify(v)}, not the effects of an operation ({ creates, sets, emits })`;
        const e = v as Effects;
        for (const k of Object.keys(e)) if (!['creates', 'sets', 'emits'].includes(k)) return `an effect ${k}, not one of creates, sets and emits`;
        for (const c of e.creates ?? []) if (!c || typeof c.entity !== 'string' || !this.index.entities.has(c.entity)) return `a creation of ${JSON.stringify(c?.entity ?? c)}, not an entity of the model`;
        for (const s of e.sets ?? []) if (!s?.target || typeof s.target !== 'object' || s.target.$ref === undefined || s.target.id === undefined) return `a change of ${JSON.stringify(s?.target ?? s)}, not a reference { $ref, id }`;
        for (const x of e.emits ?? []) if (!x || !allowed.has(String(x.event))) return `the event ${JSON.stringify(x?.event ?? x)}, not an event its operation declares${allowed.size ? ` (${[...allowed].join(', ')})` : ''}`;
        return undefined;
    }

    /** A slot an operation stub writes: a field or a reference of the entity, of the field's type. */
    private stubSlot(name: string, t: ConstructModel, field: string, value: unknown): void {
        const f = this.index.fieldOf(t, field);
        if (!f && !this.index.referenceOf(t, field)) throw new Rejection({ kind: 'stub-error', reason: `the stub of ${name} returns a slot ${field}, not a field or a reference of ${t.name}` } as never);
        const why = f && value !== null && value !== undefined ? this.typeProblem(f.type, value) : undefined;
        if (why) throw new Rejection({ kind: 'stub-error', reason: `the stub of ${name} returns ${t.name}.${field} = ${JSON.stringify(value)}, not a ${f!.type}: ${why}` } as never);
    }

    /** Why a stub's result is not of its declared type, else undefined. */
    private wrongType(type: string, v: unknown): string | undefined {
        const t = this.index.typeOf(type);
        const shown = v === null || v === undefined ? 'null' : Array.isArray(v) ? 'a list' : typeof v === 'object' ? 'an object' : JSON.stringify(v);
        if (v === null || v === undefined) return t.kind === 'entity' || /optional/.test(type) ? undefined : shown;
        switch (t.kind) {
            case 'primitive':
                if (t.name === 'boolean') return typeof v === 'boolean' ? undefined : shown;
                if (['int', 'long', 'integer', 'decimal', 'double', 'float', 'number'].includes(t.name)) return typeof v === 'number' ? undefined : shown;
                return typeof v === 'string' ? undefined : shown;
            case 'enum':
                return typeof v === 'string' ? undefined : shown;
            case 'collection':
                return Array.isArray(v) || typeof v === 'object' ? undefined : shown;
            default:
                return undefined;
        }
    }

    /** The default stub's value of a declared return type (R11.6). */
    private defaultValue(type: string, args: Obj, rng: { boolean(p?: number): boolean; int(lo: number, hi: number): number; uuid(): string }): unknown {
        const t = this.index.typeOf(type);
        switch (t.kind) {
            case 'primitive':
                if (t.name === 'boolean') return rng.boolean();
                if (['int', 'long', 'integer'].includes(t.name)) return rng.int(0, 100);
                if (['decimal', 'double', 'float', 'number'].includes(t.name)) return rng.int(0, 10000) / 100;
                if (t.name === 'uuid') return rng.uuid();
                if (t.name === 'date') return this.inv.at.slice(0, 10);
                if (t.name === 'datetime') return this.inv.at;
                if (t.name === 'time') return '00:00:00';
                if (t.name === 'duration') return 'PT0S';
                return `value-${rng.int(1, 9999)}`;
            case 'enum': {
                const members = (this.index.enums.get(t.name)?.values ?? []) as unknown[];
                const names = members.map(m => (m && typeof m === 'object' ? String((m as { name?: string }).name) : String(m)));
                return names.length ? names[rng.int(0, names.length - 1)] : null;
            }
            case 'entity': {
                const c = this.index.rowSource(t.name);
                const idType = c?.identity?.type;
                for (const v of Object.values(args)) {
                    const hit = idType && (typeof v === 'string' || typeof v === 'number') ? this.state.get({ $ref: t.name, id: v }) : undefined;
                    if (hit) return hit;
                }
                return null;
            }
            case 'collection':
                return [];
            default:
                return null;
        }
    }

    private argumentsOf(op: OperationModel, argNodes: Node[]): Obj {
        const params = this.params(op);
        const out: Obj = {};
        // a bare enum member passed to a parameter of that enum reads as one (R3.1 item 8)
        const enumOf = (p: { type: StaticType } | undefined) => (p?.type.k === 'enum' ? p.type.name : undefined);
        argNodes.forEach((a, i) => {
            if (a.k === 'named') out[a.name] = plain(this.value(a.value, this.state, true, enumOf(params.find(p => p.name === a.name))));
            else if (params[i]) out[params[i].name] = plain(this.value(a, this.state, true, enumOf(params[i])));
        });
        return out;
    }

    /** An operation run inline (R3.9, R3.12): on an instance, or a service's, in the same step. */
    private inline(t: ConstructModel, op: OperationModel, ind: Ind | undefined, argNodes: Node[]): void {
        if (++this.depth > (this.sc.inlineCallDepth ?? DEFAULT_INLINE_DEPTH)) throw new Rejection({ kind: 'callee', reason: `inline calls nest beyond ${this.sc.inlineCallDepth ?? DEFAULT_INLINE_DEPTH}` });
        const params = this.params(op);
        const saved = new Map(this.vars);
        argNodes.forEach((a, i) => {
            const p = a.k === 'named' ? params.find(x => x.name === a.name) : params[i];
            if (p) this.vars.set(p.name, { type: p.type, value: this.value(a.k === 'named' ? a.value : a, this.state) });
        });
        const savedTarget = this.target;
        const savedOwner = this.selfOwner;
        if (ind) {
            this.bind(t.name, ind);
            this.selfOwner = { c: t, ind };
        } else this.selfOwner = undefined;
        try {
            for (const c of clausesOf(op)) {
                if (c.kind !== 'precondition') continue;
                const f = this.precondition(c);
                if (f) throw new Rejection({ kind: 'callee', reason: `${t.name}.${op.name}: ${f.reason ?? f.precondition}` });
            }
            const opStub = this.operationStubOf(t, op);
            if (opStub) {
                const given: Obj = {};
                for (const p of params) if (this.vars.has(p.name)) given[p.name] = plain(this.vars.get(p.name)!.value);
                this.operationStub(opStub, t, op, ind, given);
            } else this.effects(clausesOf(op).filter(c => !['precondition', 'postcondition', 'returns'].includes(String(c.kind))));
            if (ind) {
                for (const sm of machinesOf(t, op)) {
                    const from = this.state.stateIn(t, sm.name, ind) ?? '';
                    const tr = (sm.transitions ?? []).find(x => x.from === from && names(x, op));
                    if (!tr) throw new Rejection({ kind: 'callee', reason: `${t.name}.${op.name} is not possible from ${from}` });
                    this.state.setState(t, sm.name, ind, tr.to);
                    this.taken.push({ machine: sm.name, from, to: tr.to, ind, owner: t });
                }
            }
        } finally {
            this.vars.clear();
            for (const [k, v] of saved) this.vars.set(k, v);
            this.target = savedTarget;
            this.selfOwner = savedOwner;
            this.depth--;
        }
    }

    private selfOwner?: { c: ConstructModel; ind: Ind };

    /** A repository's derived operations (R3.9): `store` does nothing, `remove` deletes. */
    private repository(repo: ConstructModel, name: string, argNodes: Node[]): void {
        if (name === 'remove') {
            const v = this.value(argNodes[0], this.state);
            const ref = v && typeof v === 'object' ? ((v as Obj).$entity ? { $ref: String((v as Obj).$entity), id: (v as Obj).$id } : (v as GenerationRef)) : undefined;
            const ind = ref ? this.state.get(ref) : undefined;
            if (ind) this.state.remove(ind);
        }
        void repo;
    }

    private params(op: OperationModel): { name: string; type: StaticType }[] {
        return ((op as { accepts?: string[] }).accepts ?? []).map(a => {
            const [name, type] = String(a).split(':').map(s => s.trim());
            return { name, type: type ? this.staticType(type) : { k: 'any' } };
        });
    }

    private staticType(type: string): StaticType {
        const t = this.index.typeOf(type);
        const of = (x: typeof t): StaticType => {
            switch (x.kind) {
                case 'entity':
                    return { k: 'entity', name: x.name };
                case 'value':
                    return { k: 'value', name: x.name };
                case 'enum':
                    return { k: 'enum', name: x.name };
                case 'collection':
                    return { k: 'list', of: x.element ? of(x.element) : { k: 'any' } };
                case 'primitive':
                    return { k: 'prim', name: ['int', 'long', 'decimal', 'double', 'float', 'number'].includes(x.name) ? 'number' : x.name === 'date' || x.name === 'datetime' || x.name === 'boolean' || x.name === 'duration' ? (x.name as 'date') : 'string' };
                default:
                    return { k: 'any' };
            }
        };
        return of(t);
    }

    // --- 8. transitions -----------------------------------------------------------------------------------------------

    private applyTransitions(selected: { sm: StateMachineModel; t: TransitionModel }[]): void {
        const ind = this.target;
        // the handler's transitions first, in the order of its machines, then those of its inline callees
        const own: typeof this.taken = [];
        if (ind) {
            for (const { sm, t } of selected) {
                const b = this.index.stateBinding(this.owner, sm);
                const writes = b ? this.stateWrites.filter(w => keyOf(w.ind) === keyOf(ind) && w.field === b.field.name) : [];
                const literal = b ? (b.literalOf[t.to] ?? t.to) : t.to;
                if (writes.some(w => String(w.value) !== literal && String(w.value) !== t.to)) this.defects.push({ code: 'OPS-D01', message: `"${this.op.name}" assigns ${b!.field.name} = ${String(writes[0].value)}, and its transition of ${sm.name} goes to ${t.to}: the transition wins` });
                this.state.setState(this.owner, sm.name, ind, t.to);
                own.push({ machine: sm.name, from: t.from, to: t.to, ind, owner: this.owner });
                // the events the transition declares (D14), after the operation's own (R6.1)
                for (const e of ((t as { emits?: Clause[] }).emits ?? []) as Clause[]) this.transitionEmits.push({ clause: e, vars: new Map(this.vars) });
            }
        }
        this.taken.unshift(...own);
        // a state field assigned with no transition of its machine taken: not applied (R4.4, OPS-D02)
        for (const w of this.stateWrites) {
            const c = this.index.rowSource(w.ind.$entity)!;
            const sm = (c.stateMachines ?? []).find(m => this.index.stateBinding(c, m)?.field.name === w.field)!;
            if (this.taken.some(t => keyOf(t.ind) === keyOf(w.ind) && t.machine === sm.name)) continue;
            if (this.state.isCreated(w.ind)) {
                this.defects.push({ code: 'OPS-D05', message: `"${this.op.name}" creates a ${c.name} without a start transition of ${sm.name}` });
                continue;
            }
            this.defects.push({ code: 'OPS-D02', message: `"${this.op.name}" assigns ${w.field} of ${c.name}, and takes no transition of ${sm.name}: not applied` });
        }
    }

    // --- 9. constraints and invariants --------------------------------------------------------------------------------

    private rules(): void {
        for (const ind of this.state.affected()) {
            const c = this.index.rowSource(ind.$entity);
            if (!c) continue;
            this.constraints(c, ind);
            for (const { inv, scope } of this.index.invariantsOf(c)) {
                if (scope !== undefined && this.state.stateIn(c, (c.stateMachines ?? [])[0]?.name ?? '', ind) !== scope) continue;
                this.invariant(c, ind, inv.name, inv.expression, inv.params, inv.enforcement, inv.description);
            }
            for (const sm of c.stateMachines ?? []) {
                const now = this.state.stateIn(c, sm.name, ind);
                const st = (sm.states ?? []).find(s => s.name === now);
                for (const inv of st?.invariants ?? []) this.invariant(c, ind, inv.name, inv.expression, inv.params, inv.enforcement, inv.description, `${now}.${inv.name}`);
            }
        }
    }

    private invariant(c: ConstructModel, ind: Ind, name: string, expression: unknown, params: string[] | undefined, enforcement: string | undefined, description: string | undefined, qualified = name): void {
        if (this.readsInexact(expression, c)) return;
        const r = this.run(parseExpr(expression), this.state, { self: c, selfValue: ind, params });
        if (r !== false) return;
        const level = enforcement ?? 'rejection';
        if (level === 'alert') {
            this.alerts.push({ invariant: `${c.name}.${qualified}`, about: refOf(ind), ...(description ? { description } : {}) });
            return;
        }
        if (level.startsWith('compensation')) {
            const command = /^compensation\s*\(?\s*([A-Za-z_][\w.]*)/.exec(level)?.[1];
            if (command) this.issued.push({ command, arguments: { [`${lowerFirst(c.name)}Id`]: ind.$id }, kind: 'compensation' });
            return;
        }
        throw new Rejection({ kind: 'invariant', invariant: name, reason: description ?? name } as never);
    }

    private constraints(c: ConstructModel, ind: Ind): void {
        const created = this.state.isCreated(ind);
        const changed = new Set(this.state.changes().filter(ch => keyOf(ch.target as never) === keyOf(ind)).map(ch => ch.path.split('.')[0]));
        const bad = (field: string, constraint: string, reason: string): never => {
            throw new Rejection({ kind: 'constraint', field, constraint, reason: `${c.name}.${field} ${reason}` });
        };
        const exact = this.lenient ? this.inv.replay?.exact?.get(c.name) : undefined;
        for (const f of c.fields ?? []) {
            if (!created && !changed.has(f.name)) continue;
            if (f.name === c.identity?.name) continue;
            // a bare replay of an inexact log decides no constraint on a slot it does not hold exactly, nor on one the command gives
            if (this.lenient && ((this.inv.replay?.exact && !exact?.has(f.name)) || this.skipped.has(`${c.name}.${f.name}`))) continue;
            // a try decides no constraint on a slot the reader's fields will give
            if (this.trial && this.skipped.has(`${c.name}.${f.name}`)) continue;
            const cons = this.index.constraintsOf(f);
            const raw = (f.constraints ?? []).map(x => String(x).trim());
            const named = (name: string) => raw.find(x => x === name || x.startsWith(`${name}(`)) ?? name;
            const v = ind[f.name];
            if ((v === null || v === undefined) && !cons.optional) {
                const t = this.index.typeOf(f.type);
                if (t.kind !== 'collection') bad(f.name, 'required', 'is required');
            }
            if (v === null || v === undefined) continue;
            if (typeof v === 'number') {
                if (cons.min !== undefined && v < cons.min - 5e-7) bad(f.name, raw.find(x => x.startsWith('min(') || x.startsWith('range(')) ?? 'min', `= ${v} is below ${cons.min}`);
                if (cons.max !== undefined && v > cons.max + 5e-7) bad(f.name, raw.find(x => x.startsWith('max(') || x.startsWith('range(')) ?? 'max', `= ${v} is above ${cons.max}`);
            }
            if (typeof v === 'string') {
                if (cons.minLength !== undefined && v.length < cons.minLength) bad(f.name, named('minLength'), `is shorter than ${cons.minLength}`);
                if (cons.maxLength !== undefined && v.length > cons.maxLength) bad(f.name, named('maxLength'), `is longer than ${cons.maxLength}`);
                if (cons.pattern && !new RegExp(`^(?:${cons.pattern})$`).test(v)) bad(f.name, named('pattern'), `does not match ${cons.pattern}`);
                const t = this.index.typeOf(f.type);
                if (t.kind === 'primitive' && (t.name === 'date' || t.name === 'datetime')) {
                    const at = Date.parse(t.name === 'date' ? `${v}T00:00:00Z` : v);
                    const clock = t.name === 'date' ? Date.parse(`${this.inv.at.slice(0, 10)}T00:00:00Z`) : this.now.getTime();
                    if (raw.includes('past') && !(at < clock)) bad(f.name, 'past', 'must be in the past');
                    if (raw.includes('future') && !(at > clock)) bad(f.name, 'future', 'must be in the future');
                    if (raw.includes('pastOrPresent') && !(at <= clock)) bad(f.name, 'pastOrPresent', 'must not be in the future');
                    if (raw.includes('futureOrPresent') && !(at >= clock)) bad(f.name, 'futureOrPresent', 'must not be in the past');
                }
            }
            if (raw.includes('unique')) {
                const others = (this.state.all(c.name) as Ind[]).filter(o => keyOf(o) !== keyOf(ind) && JSON.stringify(o[f.name]) === JSON.stringify(v));
                if (others.length) bad(f.name, 'unique', `= ${JSON.stringify(v)} is not unique`);
            }
        }
        for (const r of c.references ?? []) {
            if (!created && !changed.has(r.name)) continue;
            // a reference a try or a bare replay leaves to what the command gives is not decided
            if ((this.trial || this.lenient) && this.skipped.has(`${c.name}.${r.name}`)) continue;
            const card = parseCardinality(r.cardinality);
            const v = ind[r.name];
            const n = Array.isArray(v) ? v.length : v === null || v === undefined ? 0 : 1;
            if (card.single && card.min >= 1 && n === 0) bad(r.name, 'required', 'is required');
        }
    }

    // --- 10. postconditions -------------------------------------------------------------------------------------------

    private postconditions(clauses: Clause[]): void {
        for (const c of clauses) {
            if (c.kind !== 'postcondition') continue;
            const exprs = (c.exprs as unknown[] | undefined) ?? [];
            const tree = exprs.slice(1).reduce((left: unknown, right) => ({ left, op: 'and', right }), exprs[0]);
            const r = this.run(parseExpr(tree), this.state, { postcondition: true });
            if (r === false) this.defects.push({ code: 'OPS-D10', message: `postcondition ${String(c.name ?? '')} of "${this.op.name}" does not hold` });
        }
    }

    // --- 11. events ---------------------------------------------------------------------------------------------------

    private emits(clauses: Clause[]): void {
        void clauses;
        // the clauses that raise events, in the order they ran: the operation's own, a foreach's, an inline callee's;
        // then the transitions', in the order the transitions were taken (R6.1, D14)
        for (const pending of [...this.pendingEmits, ...this.transitionEmits]) {
            if ('data' in pending) {
                this.events.push(this.event(pending.data.event, [], pending.data.payload));
                continue;
            }
            const { clause, vars } = pending;
            const saved = new Map(this.vars);
            this.vars.clear();
            for (const [k, v] of vars) this.vars.set(k, v);
            try {
                this.events.push(this.event(String(clause.event), (clause.assignments as { field: string; value: unknown }[]) ?? []));
            } finally {
                this.vars.clear();
                for (const [k, v] of saved) this.vars.set(k, v);
            }
        }
    }

    /** The error event a precondition of the operation or of one of its transitions names (`rejects "…" raising E`, D3). */
    private raisingOf(name: string | undefined): string | undefined {
        if (!name) return undefined;
        const own = clausesOf(this.op).find(c => c.kind === 'precondition' && c.name === name);
        if (own) return (own as { raising?: string }).raising;
        for (const sm of this.owner.stateMachines ?? []) {
            for (const t of sm.transitions ?? []) {
                if (!names(t, this.op)) continue;
                const c = ((t.conditions ?? []) as Clause[]).find(x => x.kind === 'precondition' && x.name === name);
                if (c) return (c as { raising?: string }).raising;
            }
        }
        return undefined;
    }

    /** An event: its payload evaluated on the state after the transitions, then completed (R6.2). */
    private event(name: string, assignments: { field: string; value: unknown }[], given: Obj = {}): GenerationEvent {
        const ev = this.index.events.get(name);
        const payload: Obj = { ...structuredClone(given) };
        for (const a of assignments) payload[a.field] = plain(this.value(a.value, this.state, true, this.enumOf(ev, a.field)));
        const about = this.aboutOf(ev);
        for (const f of fieldsOf(ev)) {
            if (f.name in payload) continue;
            const args = this.inv.arguments ?? {};
            if (about && aboutField(this.index, f, about)) payload[f.name] = about.$id;
            else if (f.name in args) payload[f.name] = args[f.name];
            else if (about && f.name in about) payload[f.name] = plain(about[f.name]);
            else payload[f.name] = null;
        }
        return { id: this.nextEventId(name) ?? this.rng.uuid(), name, payload };
    }

    /** The next event identifier the record gives (R12.9), in the order the step raises its events, for an event of that name. */
    private nextEventId(name: string): string | undefined {
        const ev = this.sc.recorded?.step?.events?.[this.eventsRaised++];
        return ev && ev.name === name ? ev.id : undefined;
    }
    private eventsRaised = 0;

    private aboutOf(ev: ConstructModel | undefined): Ind | undefined {
        const about = (ev as { about?: string } | undefined)?.about;
        if (!about) return undefined;
        const b = this.vars.get(about)?.value as Ind | null | undefined;
        if (b && !Array.isArray(b)) return this.state.get(b) ?? undefined;
        if (this.target && this.target.$entity === about) return this.state.get(this.target);
        return undefined;
    }

    /** The error event a refusal raises (R2.11, until `raising`): the one declared `caused-by` the command. */
    private errorEvent(rejection: NonNullable<GenerationStep['rejection']>): GenerationEvent | undefined {
        // a stub's failure raises the error event it names, else none (R11.4); a precondition's refusal, the one the
        // precondition names (`raising E`, R2.11, D3); any other refusal, none
        const named = rejection.kind === 'precondition' || rejection.kind === 'transition-precondition' ? this.raisingOf(rejection.precondition) : (rejection as { errorEvent?: string }).errorEvent;
        if (!named) return undefined;
        const declared = this.index.events.get(named);
        if (!declared) return undefined;
        const payload: Obj = {};
        const about = this.target;
        for (const f of fieldsOf(declared)) {
            const args = this.inv.arguments ?? {};
            if (about && aboutField(this.index, f, about)) payload[f.name] = about.$id;
            else if (f.name in args) payload[f.name] = args[f.name];
            else if (about && f.name in about) payload[f.name] = plain(about[f.name]);
            else if (f.name === 'reason' && f.type === 'string') payload[f.name] = rejection.reason ?? null;
            else if (f.type === 'datetime') payload[f.name] = this.inv.at;
            else payload[f.name] = null;
        }
        return { id: this.nextEventId(declared.name) ?? this.rng.uuid(), name: declared.name, payload };
    }

    // --- expressions --------------------------------------------------------------------------------------------------

    /** The value of an expression on a state, with the step's names in scope (R3.1). */
    /** @param expectEnum the enum of the field the value is assigned to: a bare member of it reads as one (R3.1). */
    value(expr: unknown, on: State, quiet = false, expectEnum?: string): Value {
        const node = toNode(expr);
        const v = this.run(node, on, expectEnum ? { expectEnum } : {});
        void quiet;
        return v;
    }

    /** The enum a field of a class, a command or an event is of, if it is one. */
    private enumOf(c: ConstructModel | undefined, field: string): string | undefined {
        const f = c?.fields?.find(x => x.name === field);
        const t = f ? this.index.typeOf(f.type) : undefined;
        return t?.kind === 'enum' ? t.name : undefined;
    }

    private typeOf(expr: unknown): StaticType {
        try {
            return this.compiled(parseExpr(expr), {}).type;
        } catch {
            return { k: 'any' };
        }
    }

    private compiled(node: Node, opts: { self?: ConstructModel; params?: string[]; postcondition?: boolean; expectEnum?: string }): Compiled {
        const self = opts.self ?? (this.selfOwner?.c ?? (this.target ? this.index.rowSource(this.target.$entity) : undefined));
        const vars = new Map<string, StaticType>();
        for (const [k, b] of this.vars) vars.set(k, b.type);
        if (opts.postcondition && self) {
            vars.set('state_before', { k: 'entity', name: self.name });
            vars.set('state_after', { k: 'entity', name: self.name });
        }
        const aliases = new Map<string, string[]>();
        for (const p of opts.params ?? []) {
            const [name, type] = p.split(':').map(s => s.trim());
            if (self && type === self.name) aliases.set(name, []);
        }
        return compile(node, { index: this.index, self, aliases, vars, ...(opts.expectEnum ? { expectEnum: opts.expectEnum } : {}), resolveCall: (fn, args, arg) => this.callInExpression(fn, args, arg) });
    }

    /** A rule or a clause evaluated: true, false, unknown (undefined), or a value. */
    run(node: Node, on: State, opts: { self?: ConstructModel; selfValue?: unknown; params?: string[]; postcondition?: boolean; expectEnum?: string }): Value {
        let c: Compiled;
        try {
            c = this.compiled(node, opts);
        } catch (e) {
            if (e instanceof Unreadable) return undefined;
            throw e;
        }
        const vars = new Map<string, unknown>();
        for (const [k, b] of this.vars) vars.set(k, b.value instanceof Object && '$entity' in (b.value as object) ? on.get(b.value as Ind) ?? b.value : b.value);
        if (opts.postcondition) {
            const t = this.target;
            vars.set('state_before', t ? this.before.get(t) : undefined);
            vars.set('state_after', t ? this.state.get(t) : undefined);
        }
        const self = opts.selfValue ?? (this.selfOwner ? on.get(this.selfOwner.ind) ?? this.selfOwner.ind : this.target ? on.get(this.target) ?? this.target : undefined);
        const env: Env = { self, vars, now: this.now, world: this.watched(on) };
        return c.run(env);
    }

    // --- what the step read (R12.10) ----------------------------------------------------------------------------------

    private readonly readList: ({ $ref: string; id: unknown; $context?: string } | { all: string; $context?: string })[] = [];
    private readonly readSeen = new Set<string>();

    /** An instance the step read: its target, a binding, one a path or a rule reached; not one the step creates. */
    private noteRead(ind: Ind | undefined): void {
        if (!ind || this.state.isCreated(ind)) return;
        const k = keyOf(ind);
        if (this.readSeen.has(k)) return;
        this.readSeen.add(k);
        this.readList.push({ $ref: ind.$entity, id: ind.$id, ...(ind.$context !== undefined ? { $context: ind.$context } : {}) });
    }

    /** A class the step read whole: a quantifier, a count, a population, a finder, a resolves pointing at one (R12.10). */
    private noteAll(entity: string, context?: string): void {
        const k = `\u0001${context ?? ''}\u0000${entity}`;
        if (this.readSeen.has(k)) return;
        this.readSeen.add(k);
        this.readList.push({ all: entity, ...(context !== undefined ? { $context: context } : {}) });
    }

    /** The read set, in the order first read; an instance of a class read whole is not listed apart. */
    private readsOf(): GenerationStep['reads'] {
        const whole = new Set(this.readList.filter((r): r is { all: string } => 'all' in r).map(r => r.all));
        const out = this.readList.filter(r => 'all' in r || !whole.has(r.$ref));
        return out.length ? (out as GenerationStep['reads']) : undefined;
    }

    /** A world over a state that notes what an expression reads through it. */
    private watched(on: State): State {
        const self = this;
        return new Proxy(on, {
            get(target, prop, receiver) {
                if (prop === 'resolve') return (ref: GenerationRef) => {
                    const hit = target.resolve(ref);
                    self.noteRead(hit as Ind | undefined);
                    return hit;
                };
                if (prop === 'all') return (entity: string) => {
                    self.noteAll(entity);
                    return target.all(entity);
                };
                // a lookup by a slot reads the entity's instances, as `all` filtered would (the step's reads, R3.10)
                if (prop === 'findBy') return (entity: string, field: string, value: unknown, same: (x: unknown) => boolean) => {
                    self.noteAll(entity);
                    return target.findBy(entity, field, value, same);
                };
                const v = Reflect.get(target, prop, receiver);
                return typeof v === 'function' ? v.bind(target) : v;
            },
        });
    }

    /** A repository's derived finders (R3.9): `getById`, `findBy<Field>`, `search`. */
    private finder(repo: ConstructModel, name: string, args: Node[], arg: (n: Node) => { type: StaticType; run: (env: Env) => Value }): { type: StaticType; run: (env: Env) => Value } | undefined {
        const entity = String((repo as { for?: string }).for ?? '');
        const c = this.index.rowSource(entity);
        if (!c) return undefined;
        const parts = args.map(a => arg(a.k === 'named' ? a.value : a));
        if (name === 'getById') return { type: { k: 'entity', name: entity }, run: env => env.world.resolve({ $ref: entity, id: parts[0]?.run(env) }) ?? null };
        if (name === 'search') return { type: { k: 'list', of: { k: 'entity', name: entity } }, run: env => env.world.all(entity) };
        const m = /^findBy([A-Z]\w*)$/.exec(name);
        if (!m) return undefined;
        const field = lowerFirst(m[1]);
        return {
            type: { k: 'list', of: { k: 'entity', name: entity } },
            run: env => {
                const v = parts[0]?.run(env);
                if (v instanceof Miss) return v;
                const text = JSON.stringify(v);
                const same = (x: unknown) => JSON.stringify(x) === text || sameIdentity(x, v);
                // a state looks the instances up by the slot (the index of its field); any other world is read whole
                const world = env.world as World & { findBy?: State['findBy'] };
                if (typeof world.findBy === 'function') return world.findBy(entity, field, v, same);
                return env.world.all(entity).filter(i => {
                    const x = (i as Obj)[field];
                    return x !== undefined && same(x);
                });
            },
        };
    }

    /** A value type's operation (R3.8): pure, its preconditions on the value and the arguments, then its returns. */
    private valueOperation(vt: ConstructModel, op: OperationModel, target: { type: StaticType; run: (env: Env) => Value }, args: Node[], arg: (n: Node) => { type: StaticType; run: (env: Env) => Value }): { type: StaticType; run: (env: Env) => Value } {
        const params = this.params(op);
        const parts = args.map((a, i) => ({ p: a.k === 'named' ? params.find(x => x.name === a.name) : params[i], part: arg(a.k === 'named' ? a.value : a) }));
        const vars = new Map<string, StaticType>(parts.filter(x => x.p).map(x => [x.p!.name, x.p!.type]));
        const pre = clausesOf(op).filter(c => c.kind === 'precondition').map(c => {
            const exprs = (c.exprs as unknown[] | undefined) ?? [];
            const tree = exprs.slice(1).reduce((left: unknown, right) => ({ left, op: 'and', right }), exprs[0]);
            return { c, compiled: compile(parseExpr(tree), { index: this.index, self: vt, vars }) };
        });
        const ret = clausesOf(op).find(c => c.kind === 'returns');
        const body = ret ? compile(parseExpr(ret.value), { index: this.index, self: vt, vars }) : undefined;
        return {
            type: body?.type ?? { k: 'any' },
            run: env => {
                const self = target.run(env);
                if (self instanceof Miss) return self;
                const inner = new Map<string, unknown>();
                for (const x of parts) if (x.p) inner.set(x.p.name, x.part.run(env));
                const e: Env = { ...env, self, vars: inner };
                for (const p of pre) {
                    if (p.compiled.run(e) !== true) throw new Rejection({ kind: 'callee', reason: `${vt.name}.${op.name}: ${String(p.c.reason ?? p.c.name)}` });
                }
                return body ? body.run(e) : null;
            },
        };
    }

    /** A service's operation inside an expression (`PricingCalculator.computeTotal(placeOrder.lines)`): its `returns`. */
    private callInExpression(fn: string, args: Node[], arg: (n: Node) => { type: StaticType; run: (env: Env) => Value }): { type: StaticType; run: (env: Env) => Value } | undefined {
        const dot = fn.lastIndexOf('.');
        // a function the model does not declare, which a written stub answers (R11.1), its arguments in order
        if (dot < 0) {
            if (!this.sc.stubs?.has(fn)) return undefined;
            const parts = args.map(a => arg(a.k === 'named' ? a.value : a));
            return { type: { k: 'any' }, run: env => (this.functionStub(fn, parts.map(p => plain(p.run(env)))) ?? null) as Value };
        }
        const head = fn.slice(0, dot);
        const name = fn.slice(dot + 1);
        const repo = this.index.services.get(head);
        // a derived repository operation (R3.9); one the repository does not derive is a stub's, below
        if (repo?.kind === 'repository' && !standsForStub(repo, repo.operations?.find(o => o.name === name))) return this.finder(repo, name, args, arg);
        // an operation of a value type, on the value the head names (R3.8): its preconditions, then its returns
        if (!this.index.services.has(head)) {
            let target: { type: StaticType; run: (env: Env) => Value } | undefined;
            try {
                target = arg({ k: 'path', path: head });
            } catch {
                target = undefined;
            }
            const vt = target?.type.k === 'value' ? this.index.values.get(target.type.name) : undefined;
            const vop = vt?.operations?.find(o => o.name === name);
            if (vt && vop && target) return this.valueOperation(vt, vop, target, args, arg);
        }
        // a service, or the port a rule calls it through (`IdGenerator.ulid()`): an SPI interface's operation is a stub's too
        const port = this.index.inContext(undefined, head);
        const service = this.index.services.get(head) ?? (port?.kind === 'interface' ? port : undefined);
        const op = service?.operations?.find(o => o.name === fn.slice(dot + 1));
        // an operation a stub stands in for: a stub answers, written or default (R3.9, §11)
        if (service && op && standsForStub(service, op)) {
            const params = this.params(op);
            const parts = args.map((a, i) => ({ name: a.k === 'named' ? a.name : params[i]?.name, part: arg(a.k === 'named' ? a.value : a) }));
            const returns = (op as { returns?: string }).returns;
            return {
                type: returns ? this.staticType(returns) : { k: 'any' },
                run: env => {
                    const values: Obj = {};
                    for (const x of parts) if (x.name) values[x.name] = plain(x.part.run(env));
                    const v = this.stubCall(fn, op, values);
                    return (v === undefined ? null : v) as Value;
                },
            };
        }
        const ret = op ? clausesOf(op).find(c => c.kind === 'returns') : undefined;
        if (!service || !op || !ret) return undefined;
        const params = this.params(op);
        const parts = args.map((a, i) => ({ p: a.k === 'named' ? params.find(x => x.name === a.name) : params[i], part: arg(a.k === 'named' ? a.value : a) }));
        const vars = new Map<string, StaticType>(parts.filter(x => x.p).map(x => [x.p!.name, x.p!.type]));
        const body = compile(parseExpr(ret.value), { index: this.index, vars });
        return {
            type: body.type,
            run: env => {
                const inner = new Map<string, unknown>();
                for (const x of parts) if (x.p) inner.set(x.p.name, x.part.run(env));
                return body.run({ ...env, vars: inner });
            },
        };
    }
}

/**
 * What a stub reads of the state (R11.3): the whole state, every context's, as of the call; an entity two contexts
 * declare is named `Context.Entity`.
 */
export function stubStateView(index: DomainIndex, state: State): StubCallContext['state'] {
    const split = (name: string): { entity: string; context?: string } => {
        const dot = name.indexOf('.');
        return dot > 0 && index.classesOfContext.has(name.slice(0, dot)) ? { context: name.slice(0, dot), entity: name.slice(dot + 1) } : { entity: name };
    };
    return {
        get: (name, id) => {
            const { entity, context } = split(String(name));
            return state.get({ $ref: entity, id, ...(context !== undefined ? { $context: context } : {}) }) ?? null;
        },
        all: name => {
            const { entity, context } = split(String(name));
            return state.allAcross(entity, context);
        },
    };
}

/** The effects an operation stub returns (R11.1, R11.8). */
interface Effects {
    creates?: { entity: string; slots?: Obj }[];
    sets?: { target: { $ref: unknown; id: unknown }; slots?: Obj }[];
    emits?: { event: string; payload?: Obj }[];
}

/** The events an operation declares it raises: its emit clauses, nested ones included, and its `emits` list. */
function declaredEmits(op: OperationModel): string[] {
    const out = new Set<string>(((op as { emits?: string[] }).emits ?? []).map(String));
    const visit = (cs: Clause[]) => {
        for (const c of cs) {
            if (c.kind === 'emits' && c.event) out.add(String(c.event));
            if (Array.isArray(c.body)) visit(c.body as Clause[]);
        }
    };
    visit(clausesOf(op));
    return [...out];
}

/** An expression as the parsed form writes it, or a node already parsed. */
function toNode(expr: unknown): Node {
    return expr && typeof expr === 'object' && 'k' in (expr as object) ? (expr as Node) : parseExpr(expr);
}

/** An instance, a reference or an identity value name the same instance. A value that is none of these (an
 *  `EmailAddress`, a `Money`) has no identity: two of them are the same only when they are equal, which the
 *  caller has already asked. */
function sameIdentity(a: unknown, b: unknown): boolean {
    const named = (x: unknown): boolean => !!x && typeof x === 'object' && !Array.isArray(x) && ('$entity' in x || '$ref' in x);
    if (!named(a) && !named(b)) return false;
    const id = (x: unknown) => (named(x) ? ((x as Obj).$id ?? (x as Obj).id) : x);
    return idText(id(a)) === idText(id(b));
}

function aboutField(index: DomainIndex, f: { name: string; type?: string }, about: Ind): boolean {
    const c = index.rowSource(about.$entity);
    return !!c && (designates(index, f, c) || f.name === c.identity?.name);
}

function renderCondition(exprs: unknown[]): string {
    return exprs.map(e => renderNode(parseExpr(e))).join(' and ');
}

function renderNode(n: Node): string {
    switch (n.k) {
        case 'path':
            return n.path;
        case 'lit':
            return typeof n.value === 'string' ? `"${n.value}"` : String(n.value);
        case 'bin':
            return `${renderNode(n.left)} ${n.op} ${renderNode(n.right)}`;
        case 'not':
            return `not ${renderNode(n.operand)}`;
        case 'isDefined':
        case 'isNotNull':
            return `${n.path} is defined`;
        case 'isNotDefined':
        case 'isNull':
            return `${n.path} is null`;
        case 'call':
            return `${n.fn}(${n.args.map(renderNode).join(', ')})`;
        case 'in':
            return `${n.path} in { ${n.values.join(', ')} }`;
        case 'notIn':
            return `${n.path} not in { ${n.values.join(', ')} }`;
        case 'every':
            return `every ${n.variable} in ${n.collection} { ${renderNode(n.body)} }`;
        case 'exists':
            return `exists ${n.variable} in ${n.collection}${n.predicate ? ` where ${renderNode(n.predicate)}` : ''}`;
        case 'forall':
            return `forall ${n.variable} in ${n.collection}${n.predicate ? ` where ${renderNode(n.predicate)}` : ''}`;
        case 'named':
            return `${n.name} = ${renderNode(n.value)}`;
        case 'duration':
            return `${n.amount} ${n.unit}`;
        default:
            return '…';
    }
}

/** A value as the generation holds it: an instant in ISO 8601, an instance by reference, a duration in milliseconds. */
/** An instance, or any value, as data a stub receives (R11.2): an instance whole, with its slots and its children. */
function asData(v: unknown): unknown {
    if (v instanceof Miss || v === undefined) return null;
    if (v instanceof Date) return v.toISOString().replace('.000Z', 'Z');
    if (v instanceof Duration) return v.ms;
    if (Array.isArray(v)) return v.map(asData);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Obj).map(([k, x]) => [k, asData(x)]));
    return v;
}

export function plain(v: unknown): unknown {
    if (v instanceof Miss || v === undefined) return null;
    if (v instanceof Date) return v.toISOString().replace('.000Z', 'Z');
    if (v instanceof Duration) return v.ms;
    if (Array.isArray(v)) return v.map(plain);
    if (v && typeof v === 'object') {
        const o = v as Obj;
        if ('$entity' in o && '$id' in o) return { $ref: o.$entity, id: o.$id };
        return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, plain(x)]));
    }
    return v;
}

/** A value as its slot's type writes it: a date as `YYYY-MM-DD`, an instant in ISO 8601 with its offset. */
function typed(v: unknown, t: { kind: string; name?: string } | undefined): unknown {
    if (t?.kind === 'primitive' && t.name === 'date' && typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v)) return v.slice(0, 10);
    return v;
}

/** A decimal assigned is rounded to six decimals, half away from zero (R3.4). */
function roundDecimals(v: unknown, decimal: boolean, scale = 6): unknown {
    if (typeof v === 'number' && decimal && !Number.isInteger(v)) {
        const f = 10 ** scale;
        return Math.sign(v) * Math.round(Math.abs(v) * f + 1e-9) / f;
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) return Object.fromEntries(Object.entries(v as Obj).map(([k, x]) => [k, typeof x === 'number' && !Number.isInteger(x) ? roundDecimals(x, true) : x]));
    return v;
}

export { commandOf };

/**
 * The timeline of a generation (GENERATION-METAMODEL.md, "State as of a step", "Exactness", "Cursor"; decision
 * 17 of the model-to-instances plan): the generation as of any step, and what each step did.
 *
 *   const t = timeline(generation, domain)
 *   t.length                      → the number of steps (the cursor runs from 0, before the first, to it)
 *   t.at(k)                       → the individuals as of step k (after it; at 0, before the first step)
 *   t.asAtEnd(k, ref)             → the slots of an instance that show their final value at step k, not exact
 *   t.checksAt(k, { about })      → the rules evaluated on the state at k, `now` the step's instant
 *   t.sameValuesAt(k)             → the same values that hold at k
 *   t.describe(k)                 → what step k did, for the pane to show and the converter to mark
 *   t.inexactAt(k)                → for every instance, the slots that show their final value at k (by key)
 *   t.absentAt(k)                 → the instances that do not exist yet at k, and those no longer there
 *   t.generationAt(k)             → the generation as of k as one document: the whole log, `view.cursor` at k
 *
 * The state at k does not depend on how the reader got there: it is the generation's individuals with the steps
 * after k undone, last first (`undoStep`'s reading, kept by a test). For scrubbing, the timeline keeps a
 * checkpoint of the state every `every` steps (32 by default), made in one sweep from the end the first time a
 * state is asked for; a state holds the individuals that did not change since the checkpoint by reference, and
 * copies only the individuals a step touches. Stepping back by one undoes one step on the current state; any
 * other move (forward, a jump) starts from the nearest checkpoint at or after the target and undoes at most
 * `every` steps.
 *
 * Exactness (decision 17): a step read from a generator's log carries `exact: false`. It records the state field
 * and the slots its operation sets to what synthy can know (`now()`, `today()`, a literal, an enum member), or
 * leaves them as the row keeps them, and leaves out those it sets from what it cannot (`amount = command.amount`).
 * At step k, such a slot of an instance one of the later inexact steps sets shows its final value: `asAtEnd`
 * names those slots, and every other slot is exact. An exact step (an edit, the interpreter's) records everything.
 * A step whose operation the model does not name leaves every field of its instance but those it records as at
 * the end.
 *
 * Checks (Check): the document's checks are about the state after the last step, whether a tool evaluated them
 * or an author stated them; at an earlier step they are not shown. `checksAt(k)` evaluates the model's rules on
 * the state at k instead, and gives the document's own checks at the last step. A slot whose value at k is not
 * known (`inexactAt`) is not held then: a rule that reads it is not decided at k (Log, Cursor). At k, the step that
 * follows (k + 1, an accepted command) has its preconditions evaluated on the state at k, the one on screen: they
 * are about it there, and nowhere else.
 */
import { DomainIndex } from '../domain/index.js';
import type { ConstructModel, DomainModel } from '../domain/model.js';
import type { Generation, GenerationCheck, GenerationChange, GenerationEvent, GenerationIndividual, GenerationRef, GenerationSameValue, GenerationStep } from '../emit/generation.js';
import { InstanceLookup, sameValue, idText } from '../emit/instances.js';
import { evaluateChecks, evaluateStepPreconditions, type EvaluatedChecks } from '../rules/checks.js';
import { keyOf, locateAll, readPath, type Patch } from './apply.js';
import { writePath } from './undo.js';

type Ind = GenerationIndividual;
type Obj = Record<string, unknown>;

const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
const isPlain = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const refOf = (i: Ind): GenerationRef => ({ $ref: i.$entity, id: i.$id, ...(i.$context !== undefined ? { $context: i.$context } : {}) });
const top = (path: string) => path.split(/[.[]/)[0];

export interface TimelineOptions {
    /**
     * A checkpoint every so many steps: a jump undoes at most that many. Default: 32, or the square root of the
     * number of instances when that is larger, so that the checkpoints of a large generation (each holds a slot per
     * instance) cost no more than the sweep itself.
     */
    every?: number;
}

/** What one step did, in a form a pane shows and a converter marks. */
export interface StepDescription {
    step: number;
    at: string;
    kind: GenerationStep['kind'];
    /** The instance the step is about, and its key (`Entity:id`, `Context.Entity:id` when it has a context). */
    about?: GenerationRef;
    aboutKey?: string;
    operation?: string;
    /** A refresh step: the read-only entity brought up to date, the service that projects it (`by`), its source. */
    projection?: GenerationStep['projection'];
    command?: GenerationStep['command'];
    outcome?: 'accepted' | 'rejected';
    /** A refused command: the precondition, its condition, the state the instance stood in, the reason the model gives. */
    rejection?: GenerationStep['rejection'];
    transition?: GenerationStep['transition'];
    /** The slots it changed, each with its value before the step (`before`, from the state at k − 1 when the log does not say) and after. */
    changes: { target: GenerationRef; key: string; path: string; before: unknown; after: unknown; recorded: boolean }[];
    created: { ref: GenerationRef; key: string }[];
    removed: { ref: GenerationRef; key: string }[];
    events: GenerationEvent[];
    /** What caused it: the earlier step, its event, and what that step was about. */
    causedBy?: { step: number; event?: string; operation?: string; about?: GenerationRef; aboutKey?: string };
    /** The steps it caused. */
    causes: number[];
    /** Every instance it touched, by key: the one it is about, those it changed, created or removed. */
    touched: string[];
    /** An inexact step: the slots of each instance it may have set without recording them, by key (decision 17). */
    unrecorded: { key: string; slots: string[] }[];
    /** False for a step that does not record every slot it set (a generator's log): `asAtEnd` says which slots that leaves. */
    exact: boolean;
    /** An edit: the patch it applied. */
    patch?: Patch;
}

/** The key a pane and a converter mark an instance by: `Entity:id`, `Context.Entity:id` when it has a context. */
export const markOf = (r: { $ref?: string; $entity?: string; id?: unknown; $id?: unknown; $context?: string }) => `${r.$context ? `${r.$context}.` : ''}${r.$ref ?? r.$entity}:${idText(r.id ?? r.$id)}`;

export function timeline(generation: Generation, domain: DomainModel | DomainIndex, options: TimelineOptions = {}): Timeline {
    return new Timeline(generation, domain instanceof DomainIndex ? domain : new DomainIndex(domain), options);
}

interface Working {
    k: number;
    roots: (Ind | undefined)[];
    /** The slots of `roots` this state copied (it may change them); the others are shared with a checkpoint. */
    own: Set<number>;
    /** For a slot this state owns, where each instance of its root sits (found once, not at every write). */
    located?: Map<number, Map<string, { ind: Ind; owner?: { ind: Ind; slot: string } }>>;
}

export class Timeline {
    readonly length: number;
    private readonly log: GenerationStep[];
    private readonly every: number;
    /** A slot per instance of its own that ever exists: the final individuals first, then those a step removed. */
    private readonly slotOf = new Map<string, number>();
    private readonly lookup: InstanceLookup<Ind>;
    private readonly finalRoots: (Ind | undefined)[];
    private checkpoints?: Map<number, (Ind | undefined)[]>;
    private current?: Working;
    private readonly touching = new Map<string, number[]>();
    /** The class of each instance a step touches, by key. */
    private readonly classOfKey = new Map<string, string>();
    private readonly uncertainCache = new Map<string, Set<string>>();

    constructor(
        private readonly generation: Generation,
        private readonly index: DomainIndex,
        options: TimelineOptions,
    ) {
        this.log = generation.log ?? [];
        this.length = this.log.length;
        this.every = Math.max(1, Math.floor(options.every ?? Math.max(32, Math.ceil(Math.sqrt(generation.individuals?.length ?? 0)))));
        const finals = generation.individuals ?? [];
        this.finalRoots = finals.slice();
        const known: Ind[] = [];
        const place = (root: Ind, slot: number) => {
            for (const l of locateAll([root])) {
                const k = keyOf(l.ind);
                if (!this.slotOf.has(k)) {
                    this.slotOf.set(k, slot);
                    known.push(l.ind);
                }
            }
        };
        finals.forEach((r, i) => place(r, i));
        // the instances a step removed get a slot after the final ones, in the order of the log
        for (const s of this.log) {
            for (const r of s.removed ?? []) {
                if (this.slotOf.has(keyOf(r))) continue;
                this.finalRoots.push(undefined);
                place(r, this.finalRoots.length - 1);
            }
        }
        this.lookup = new InstanceLookup(known);
        // the steps that touch each instance: about it, change it, create it
        this.log.forEach((s, i) => {
            const keys = new Set<string>();
            const add = (r: GenerationRef) => {
                const key = this.keyFor(r);
                keys.add(key);
                if (!this.classOfKey.has(key)) this.classOfKey.set(key, this.lookup.one(r)?.$entity ?? r.$ref);
            };
            if (s.about) add(s.about);
            for (const c of s.changes ?? []) add(c.target);
            for (const r of s.created ?? []) add(r);
            for (const k of keys) {
                const list = this.touching.get(k);
                if (list) list.push(i + 1);
                else this.touching.set(k, [i + 1]);
            }
        });
    }

    /** The key of the instance a reference names, with or without its `$context` (Individual, $context). */
    private keyFor(r: GenerationRef): string {
        const hit = this.lookup.one(r);
        return hit ? keyOf(hit) : keyOf(r);
    }

    /** The individuals as of step k: after step k; before the first step at 0; the document's individuals at the last. */
    at(k: number): Ind[] {
        return this.state(k).roots.filter((x): x is Ind => !!x);
    }

    /**
     * The roots as of step k, one slot per instance of its own (empty where it does not exist then): the same slots
     * at every step, so two states compare slot by slot. Made for a sweep forward through the log: one pass back from
     * the checkpoint at or after k gives the states up to it, each its own array, whose roots no later undo changes
     * (each is copied before it is written again), so the next steps' cost nothing more. Never change the array.
     */
    slotsAt(k: number): readonly (Ind | undefined)[] {
        if (!Number.isInteger(k) || k < 0 || k > this.length) throw new RangeError(`there is no step ${k}: the cursor runs from 0 to ${this.length}`);
        const b = this.block;
        if (b && k >= b.lo && k <= b.lo + b.slots.length - 1) return b.slots[k - b.lo];
        const cps = this.checkpointsOf();
        let c = Math.min(this.length, Math.ceil(k / this.every) * this.every);
        while (!cps.has(c)) c = Math.min(this.length, c + this.every);
        const w: Working = { k: c, roots: cps.get(c)!.slice(), own: new Set() };
        const slots: (Ind | undefined)[][] = new Array(c - k + 1);
        slots[c - k] = w.roots.slice();
        while (w.k > k) {
            this.undo(w, this.log[w.k - 1]);
            w.k--;
            slots[w.k - k] = w.roots.slice();
            // what that copy holds is shared from now on: the next undo copies a root before it changes it
            w.own = new Set();
        }
        this.block = { lo: k, slots };
        return slots[0];
    }

    /** The states `slotsAt` made last, from its step on. */
    private block?: { lo: number; slots: (Ind | undefined)[][] };

    /**
     * The slots step k writes, which are all that differ between the states at k - 1 and k: those of the instances it
     * creates, changes, takes through a transition, or removes (what `undo` writes). A sweep compares these alone.
     */
    slotsTouched(k: number): readonly number[] {
        let hit = this.touchedCache.get(k);
        if (hit) return hit;
        const step = this.log[k - 1];
        const out = new Set<number>();
        const add = (key: string) => {
            const slot = this.slotOf.get(key);
            if (slot !== undefined) out.add(slot);
        };
        if (step) {
            for (const r of step.created ?? []) add(this.keyFor(r));
            for (const c of step.changes ?? []) add(this.keyFor(c.target));
            if (step.transition && step.about) add(this.keyFor(step.about));
            for (const ind of step.removed ?? []) add(keyOf(ind));
        }
        hit = [...out];
        this.touchedCache.set(k, hit);
        return hit;
    }

    private readonly touchedCache = new Map<number, readonly number[]>();

    /** The state at k, reached from the current state (one step back) or from the nearest checkpoint at or after k. */
    private state(k: number): Working {
        if (!Number.isInteger(k) || k < 0 || k > this.length) throw new RangeError(`there is no step ${k}: the cursor runs from 0 to ${this.length}`);
        const cur = this.current;
        if (cur && cur.k === k) return cur;
        if (cur && cur.k === k + 1) {
            this.undo(cur, this.log[k]);
            cur.k = k;
            return cur;
        }
        const cps = this.checkpointsOf();
        let c = Math.min(this.length, Math.ceil(k / this.every) * this.every);
        while (!cps.has(c)) c = Math.min(this.length, c + this.every);
        const w: Working = { k: c, roots: cps.get(c)!.slice(), own: new Set() };
        while (w.k > k) {
            this.undo(w, this.log[w.k - 1]);
            w.k--;
        }
        this.current = w;
        return w;
    }

    /** One sweep from the end, keeping the state at every `every` steps and at the end. */
    private checkpointsOf(): Map<number, (Ind | undefined)[]> {
        if (this.checkpoints) return this.checkpoints;
        const cps = new Map<number, (Ind | undefined)[]>();
        const w: Working = { k: this.length, roots: this.finalRoots.slice(), own: new Set() };
        cps.set(this.length, w.roots.slice());
        while (w.k > 0) {
            this.undo(w, this.log[w.k - 1]);
            w.k--;
            if (w.k % this.every === 0) {
                cps.set(w.k, w.roots.slice());
                // what the checkpoint holds is shared from now on: the next steps copy before they change it
                w.own = new Set();
            }
        }
        return (this.checkpoints = cps);
    }

    /** The individual a key names in a state, its root copied first when the state shares it. */
    private writable(w: Working, key: string): { root: number; ind: Ind; owner?: { ind: Ind; slot: string } } | undefined {
        const slot = this.slotOf.get(key);
        if (slot === undefined || !w.roots[slot]) return undefined;
        if (!w.own.has(slot)) {
            w.roots[slot] = clone(w.roots[slot]);
            w.own.add(slot);
            w.located?.delete(slot);
        }
        // where each instance of the root sits, found once per copy of the root (a large aggregate is not walked at every write)
        let where = w.located?.get(slot);
        if (!where) {
            where = new Map();
            for (const l of locateAll([w.roots[slot]!])) {
                const t = l.trail[l.trail.length - 1];
                where.set(keyOf(l.ind), { ind: l.ind, ...(t ? { owner: { ind: t.owner, slot: t.slot } } : {}) });
            }
            (w.located ??= new Map()).set(slot, where);
        }
        const hit = where.get(key);
        return hit ? { root: slot, ...hit } : undefined;
    }

    private readonly bindings = new Map<string, ReturnType<DomainIndex['stateBinding']>>();

    /** The field a machine of a class drives, and its literals (cached: a sweep asks at every transition). */
    private bindingOf(c: ConstructModel, machine: string): ReturnType<DomainIndex['stateBinding']> {
        const k = `${c.name}\u0000${machine}`;
        if (this.bindings.has(k)) return this.bindings.get(k);
        const sm = c.stateMachines?.find(m => m.name === machine);
        const b = sm ? this.index.stateBinding(c, sm) : undefined;
        this.bindings.set(k, b);
        return b;
    }

    /** Undo one step on a state, as `undoStep` reads it (State as of a step). */
    private undo(w: Working, step: GenerationStep): void {
        for (const ref of [...(step.created ?? [])].reverse()) {
            const key = this.keyFor(ref);
            const slot = this.slotOf.get(key);
            if (slot === undefined || !w.roots[slot]) continue;
            if (keyOf(w.roots[slot]!) === key) {
                w.roots[slot] = undefined; // a hole: the slot of an instance that does not exist yet
                w.own.delete(slot);
                continue;
            }
            const at = this.writable(w, key);
            if (at?.owner) {
                const list = at.owner.ind[at.owner.slot];
                if (Array.isArray(list)) at.owner.ind[at.owner.slot] = list.filter(x => x !== at.ind);
                w.located?.get(at.root)?.delete(key);
            }
        }
        const exact = step.exact !== false;
        for (const c of [...(step.changes ?? [])].reverse()) {
            const at = this.writable(w, this.keyFor(c.target));
            if (!at) continue;
            if ('from' in c) writePath(at.ind, c.path, c.from);
            else if (exact) writePath(at.ind, c.path, undefined);
            // a write that replaces a collection replaces the instances in it: find them again
            if (c.path.includes('.') || c.path.includes('[') || Array.isArray(c.from) || (c.from && typeof c.from === 'object')) w.located?.delete(at.root);
        }
        if (step.transition && step.about && step.transition.from !== '[*]') {
            const aboutKey = this.keyFor(step.about);
            const c = this.index.rowSource(step.about.$ref);
            const b = c ? this.bindingOf(c, step.transition.machine) : undefined;
            if (b && !(step.changes ?? []).some(x => this.keyFor(x.target) === aboutKey && x.path === b.field.name)) {
                const at = this.writable(w, aboutKey);
                if (at && b.field.name in at.ind) at.ind[b.field.name] = b.literalOf[step.transition.from] ?? step.transition.from;
            }
        }
        for (const ind of step.removed ?? []) {
            const key = keyOf(ind);
            const slot = this.slotOf.get(key);
            if (slot === undefined || w.roots[slot]) continue;
            w.roots[slot] = clone(ind);
            w.own.add(slot);
        }
    }

    // --- exactness ------------------------------------------------------------------------------------------------

    /** The operation a step ran, in the model: its `sets`, by the class they set. */
    private operationOf(step: GenerationStep): { name?: string; detail?: unknown[] } | undefined {
        if (!step.operation || !step.about) return undefined;
        const own = this.index.rowSource(step.about.$ref);
        const ops = (c: ConstructModel | undefined) => (c?.operations ?? []) as { name?: string; detail?: unknown[] }[];
        const mine = ops(own).find(o => o.name === step.operation);
        if (mine) return mine;
        for (const c of this.index.entities.values()) {
            const op = ops(c).find(o => o.name === step.operation);
            if (op) return op;
        }
        return undefined;
    }

    /**
     * The slots of an instance an inexact step may have set without recording them (docs/OPERATION_SEMANTICS.md R12.7): what
     * its operation, and each operation or service it calls, assigns in the model (their `sets`, the state fields of
     * their transitions), on its own instance and on every instance of the classes they act on, the log not saying
     * which; but a change it lists with its value before. An instance the step creates has none.
     */
    private uncertain(stepNo: number, key: string, cls: string): Set<string> {
        const ck = `${stepNo}\u0000${key}`;
        const hit = this.uncertainCache.get(ck);
        if (hit) return hit;
        const step = this.log[stepNo - 1];
        const out = new Set<string>();
        if (step.exact === false && (step.created ?? []).every(r => this.keyFor(r) !== key)) {
            const listed = new Set((step.changes ?? []).filter(c => this.keyFor(c.target) === key && 'from' in c).map(c => top(c.path)));
            // a transition the step logs says the state field's value before it (its `from`): known too
            const c = this.index.rowSource(cls);
            for (const t of step.transitions ?? (step.transition ? [step.transition] : [])) {
                const of = ((t as { about?: GenerationRef }).about ?? step.about) as GenerationRef | undefined;
                if (!of || this.keyFor(of) !== key || !c) continue;
                const sm = (c.stateMachines ?? []).find(m => m.name === t.machine);
                const b = sm ? this.index.stateBinding(c, sm) : undefined;
                if (b) listed.add(b.field.name);
            }
            const eff = this.effectsOf(stepNo);
            const about = !!step.about && this.keyFor(step.about) === key;
            for (const f of [...(about ? eff.about : []), ...(eff.byClass.get(cls) ?? [])]) if (!listed.has(f)) out.add(f);
        }
        this.uncertainCache.set(ck, out);
        return out;
    }

    /** What a step's operation may set (R12.7): on the step's own instance, and by class on the instances it acts on. */
    private effectsOf(stepNo: number): { about: Set<string>; byClass: Map<string, Set<string>> } {
        const hit = this.effectsCache.get(stepNo);
        if (hit) return hit;
        const step = this.log[stepNo - 1];
        const out = { about: new Set<string>(), byClass: new Map<string, Set<string>>() };
        const own = step.about ? this.index.rowSource(step.about.$ref) : undefined;
        const add = (cls: string, field: string) => {
            if (own && cls === own.name) out.about.add(field);
            else {
                if (!out.byClass.has(cls)) out.byClass.set(cls, new Set());
                out.byClass.get(cls)!.add(field);
            }
        };
        const seen = new Set<string>();
        type Op = { name?: string; on?: string; detail?: unknown[] };
        const commandOf = (op: Op) => (op as { trigger?: { command?: string } }).trigger?.command ?? op.on;
        // an operation of a class: its sets, the state fields of the machines it takes part in, what it calls
        const visitOp = (owner: ConstructModel | undefined, op: Op | undefined) => {
            if (!op) return;
            const k = `${owner?.name ?? ''}\u0000${op.name ?? ''}`;
            if (seen.has(k)) return;
            seen.add(k);
            if (owner && this.index.entities.has(owner.name)) {
                for (const sm of owner.stateMachines ?? []) {
                    if (!(sm.transitions ?? []).some(t => t.on === op.name || (commandOf(op) !== undefined && t.on === commandOf(op)))) continue;
                    const b = this.index.stateBinding(owner, sm);
                    if (b) add(owner.name, b.field.name);
                }
            }
            const visit = (cs: unknown[]) => {
                for (const d of cs as { kind?: string; type?: string; path?: string; body?: unknown[]; assignments?: { field?: string }[] }[]) {
                    if (d.kind === 'foreach') visit(d.body ?? []);
                    if (d.kind === 'sets') {
                        const t = d.type ?? owner?.name;
                        if (t) for (const a of d.assignments ?? []) if (a.field) add(t, top(a.field));
                    }
                    if (d.kind === 'serviceCall' && typeof d.path === 'string') {
                        const dot = d.path.lastIndexOf('.');
                        const name = dot >= 0 ? d.path.slice(dot + 1) : d.path;
                        const head = dot >= 0 ? d.path.slice(0, dot) : '';
                        const service = head ? this.index.services.get(head) : undefined;
                        if (service) visitOp(service, ((service.operations ?? []) as Op[]).find(o => o.name === name));
                        // an operation called on an instance: of every class that declares it
                        else for (const c of this.index.entities.values()) visitOp(c, ((c.operations ?? []) as Op[]).find(o => o.name === name));
                    }
                }
            };
            visit(op.detail ?? []);
        };
        visitOp(own, this.operationOf(step));
        this.effectsCache.set(stepNo, out);
        return out;
    }
    private readonly effectsCache = new Map<number, { about: Set<string>; byClass: Map<string, Set<string>> }>();

    /** Is an assigned value one synthy knows when it writes the log: `now()`, `today()`, a literal, a member of the field's enum? */
    private known(value: unknown, c: ConstructModel | undefined, field: string): boolean {
        if (!isPlain(value)) return typeof value === 'number' || typeof value === 'boolean';
        const kind = value.kind;
        if (kind === 'number' || kind === 'string' || kind === 'boolean' || kind === 'null') return true;
        if (kind === 'call') {
            const fn = isPlain(value.path) ? value.path.path : value.path;
            return (fn === 'now' || fn === 'today') && !(Array.isArray((value.args as { args?: unknown[] } | undefined)?.args) && ((value.args as { args: unknown[] }).args.length > 0));
        }
        if (kind === undefined && typeof value.path === 'string') {
            const p = value.path;
            if (p === 'true' || p === 'false' || p === 'null') return true;
            const f = c ? this.index.fieldOf(c, field) : undefined;
            const t = f ? this.index.typeOf(f.type) : undefined;
            return !!t && t.kind === 'enum' && this.index.enumMembers(t.name).includes(p);
        }
        return false;
    }

    /**
     * The slots of an instance that, at step k, show their final value and not the value they had then: those a
     * later inexact step may have set without recording it. Every other slot is exact at k. Empty for an instance
     * that does not exist at k, and at the last step.
     */
    asAtEnd(k: number, ref: GenerationRef): string[] {
        const key = this.keyFor(ref);
        const cls = this.lookup.one(ref)?.$entity ?? ref.$ref;
        const out = new Set<string>();
        for (const j of this.touching.get(key) ?? []) if (j > k) for (const s of this.uncertain(j, key, cls)) out.add(s);
        return [...out].sort();
    }

    /** For every instance with such slots at step k, the slots that show their final value, by key (`markOf`). The complement is exact. */
    inexactAt(k: number): Record<string, string[]> {
        const result: Record<string, string[]> = {};
        for (const [key, { slots }] of this.inexactSlots(k)) result[this.markOfKey(key)] = slots;
        return result;
    }

    /**
     * The slots a fork from step k cannot hold exactly (docs/OPERATION_SEMANTICS.md R12.7): those that show their final value,
     * not the value they had then, as `{ target, path }`. None at the last step or for an exact log.
     */
    notKnownAt(k: number): { target: GenerationRef; path: string }[] {
        const out: { target: GenerationRef; path: string }[] = [];
        for (const { ind, slots } of this.inexactSlots(k).values()) {
            const target = { $ref: ind.$entity, id: ind.$id, ...(ind.$context !== undefined ? { $context: ind.$context } : {}) } as GenerationRef;
            for (const path of slots) out.push({ target, path });
        }
        return out;
    }

    /** By instance present at k, the slots a later inexact step may have set without recording it (R12.7). */
    private inexactSlots(k: number): Map<string, { ind: Ind; slots: string[] }> {
        const result = new Map<string, { ind: Ind; slots: string[] }>();
        if (k >= this.length) return result;
        const present = locateAll(this.at(k)).map(l => l.ind);
        // the later inexact steps: the instance each is about, and the classes they act on without saying which
        const later: number[] = [];
        const byAbout = new Map<string, number[]>();
        const byClass = new Map<string, number[]>();
        for (let j = k + 1; j <= this.length; j++) {
            const s = this.log[j - 1];
            if (s.exact !== false) continue;
            later.push(j);
            if (s.about) {
                const a = this.keyFor(s.about);
                if (!byAbout.has(a)) byAbout.set(a, []);
                byAbout.get(a)!.push(j);
            }
            for (const cls of this.effectsOf(j).byClass.keys()) {
                if (!byClass.has(cls)) byClass.set(cls, []);
                byClass.get(cls)!.push(j);
            }
        }
        if (!later.length) return result;
        for (const ind of present) {
            const key = keyOf(ind);
            const steps = new Set([...(byAbout.get(key) ?? []), ...(byClass.get(ind.$entity) ?? [])]);
            if (!steps.size) continue;
            const set = new Set<string>();
            for (const j of steps) for (const f of this.uncertain(j, key, ind.$entity)) set.add(f);
            if (set.size) result.set(key, { ind, slots: [...set].sort() });
        }
        return result;
    }

    /** The slots an inexact step k may have set without recording them, by instance. */
    private unrecordedBy(k: number): { key: string; slots: string[] }[] {
        if (this.log[k - 1].exact !== false) return [];
        return [...this.touchedBy(k)].map(([key, cls]) => ({ key: this.markOfKey(key), slots: [...this.uncertain(k, key, cls)].sort() })).filter(x => x.slots.length);
    }

    /** The instances a step touches, by internal key, with their class. */
    private touchedBy(j: number): Map<string, string> {
        const s = this.log[j - 1];
        const out = new Map<string, string>();
        const add = (r: GenerationRef) => out.set(this.keyFor(r), this.lookup.one(r)?.$entity ?? r.$ref);
        if (s.about) add(s.about);
        for (const c of s.changes ?? []) add(c.target);
        return out;
    }

    private markOfKey(key: string): string {
        const [context, entity, id] = key.split('\u0000');
        return `${context ? `${context}.` : ''}${entity}:${id}`;
    }

    /**
     * The instances that do not exist at step k, by key (`markOf`): those a later step brings (`notYet`, created after
     * k, or held at the end and not yet at k) and those an earlier step deleted (`gone`). A reference to one of them is
     * "not yet" or "no longer", not one pointing beyond the generation.
     */
    absentAt(k: number): { notYet: string[]; gone: string[] } {
        const present = new Set(locateAll(this.at(k)).map(l => keyOf(l.ind)));
        const atEnd = new Set(locateAll(this.generation.individuals ?? []).map(l => keyOf(l.ind)));
        const later = new Set<string>();
        for (let j = k + 1; j <= this.length; j++) for (const r of this.log[j - 1].created ?? []) later.add(this.keyFor(r));
        const notYet: string[] = [];
        const gone: string[] = [];
        // every instance that ever exists, a child entity a later edit removed from its owner's list included (a
        // later step created it)
        for (const key of new Set([...this.slotOf.keys(), ...later])) {
            if (present.has(key)) continue;
            (later.has(key) || atEnd.has(key) ? notYet : gone).push(this.markOfKey(key));
        }
        return { notYet: notYet.sort(), gone: gone.sort() };
    }

    /**
     * The generation as of step k, as one document a converter draws: the individuals at k, the checks and same values
     * that make sense there, the whole log (the steps after k say what does not exist yet), `view.cursor` at k.
     */
    generationAt(k: number): Generation {
        const out: Generation = { ...this.generation, individuals: this.at(k), view: { ...(this.generation.view ?? {}), cursor: k } };
        const checks = this.checksAt(k).checks;
        if (checks.length) out.checks = checks;
        else delete out.checks;
        const same = this.sameValuesAt(k);
        if (same.length) out.sameValues = same;
        else delete out.sameValues;
        return out;
    }

    // --- checks and same values -------------------------------------------------------------------------------------

    /** The instant of the state at k: the step's `at`; before the first step, the start of the horizon (else the first step's). */
    instantOf(k: number): string {
        if (k >= 1) return this.log[k - 1].at;
        return this.generation.recipe?.horizon?.from ?? this.log[0]?.at ?? this.generation.recipe?.asOf ?? this.generation.createdAt;
    }

    /**
     * The checks that make sense at step k: at the last step, the document's own (they are about that state); before
     * it, the model's rules evaluated on the state at k (`evaluateChecks`, `now` the step's instant), for the
     * instances of `about` or all. A check the document holds is never shown at an earlier step.
     */
    checksAt(k: number, opts: { about?: (GenerationRef | string)[] } = {}): EvaluatedChecks & { final: boolean } {
        if (k === this.length) {
            const all = this.generation.checks ?? [];
            if (!opts.about) return { checks: all, unreadable: [], final: true };
            const keys = new Set(opts.about.map(a => (typeof a === 'string' ? a : markOf(this.lookup.one(a) ? refOf(this.lookup.one(a)!) : a))));
            return { checks: all.filter((c: GenerationCheck) => keys.has(markOf(this.lookup.one(c.about) ? refOf(this.lookup.one(c.about)!) : c.about)) || keys.has(markOf(c.about))), unreadable: [], final: true };
        }
        const notKnown = this.inexactAt(k);
        const state: Generation = { ...this.generation, individuals: this.heldAt(k, notKnown), log: this.log.slice(0, k) };
        delete state.checks;
        delete state.sameValues;
        // a rule that reads a slot left out here, its value then not known, is not decided at this step (`inexact-at-step`)
        const r = evaluateChecks(state, this.index, { now: this.instantOf(k), notKnown, ...(opts.about ? { about: opts.about } : {}) });
        // the preconditions of the step that follows, on the state on screen (an instance it creates is not there yet)
        const next = this.log[k];
        if (next && next.kind === 'command' && next.about && next.operation && next.outcome !== 'rejected' && next.transition?.from !== '[*]') {
            const ind = this.lookup.one(next.about);
            const wanted = !opts.about || (ind && opts.about.some(a => (typeof a === 'string' ? a === markOf(refOf(ind)) || a === `${ind.$entity}:${idText(ind.$id)}` : markOf(a) === markOf(refOf(ind)) || (a.$ref === ind.$entity && idText(a.id) === idText(ind.$id)))));
            if (ind && wanted) {
                const p = evaluateStepPreconditions(state, this.index, { about: next.about, operation: next.operation, at: next.at }, { notKnown });
                r.checks.push(...p.checks);
                r.unreadable.push(...p.unreadable);
            }
        }
        return { ...r, final: false };
    }

    /**
     * The individuals at k as a rule reads them: a slot whose value at k is not known (it shows its final value,
     * `inexactAt`) is not held, so a rule that reads it is not decided at k, never evaluated on the final value.
     */
    private heldAt(k: number, inexact = this.inexactAt(k)): Ind[] {
        const individuals = this.at(k);
        if (!Object.keys(inexact).length) return individuals;
        // only the roots that hold such an instance are copied; the others are read as they are
        const roots = new Set<number>();
        for (const l of locateAll(individuals)) if (inexact[markOf(refOf(l.ind))]) roots.add(l.root);
        const copy = individuals.map((r, i) => (roots.has(i) ? clone(r) : r));
        for (const { ind } of locateAll([...roots].map(i => copy[i]))) {
            const slots = inexact[markOf(refOf(ind))];
            if (!slots) continue;
            for (const path of slots) {
                const segs = path.split('.');
                let cur: unknown = ind;
                for (const seg of segs.slice(0, -1)) cur = cur && typeof cur === 'object' ? (cur as Obj)[seg] : undefined;
                if (cur && typeof cur === 'object') delete (cur as Obj)[segs[segs.length - 1]];
            }
        }
        return copy;
    }

    /**
     * The same values that hold at step k: the document's pairs whose two instances exist then and whose values are
     * the same then; and, for a projection, the pairs of the copies that exist at k though a later run removes them
     * (the document describes the end, so it cannot hold them): derived from the copy's fields, its source row found
     * by the identity the copy keeps.
     */
    sameValuesAt(k: number): GenerationSameValue[] {
        const list = this.generation.sameValues ?? [];
        const copies = this.projectionPairs();
        if (k === this.length || (!list.length && !copies.length)) return list;
        const individuals = this.at(k);
        const here = new InstanceLookup(locateAll(individuals).map(l => l.ind));
        const holding = (from: Ind, to: Ind, pairs: [string, string][]) =>
            pairs.filter(([a, b]) => {
                const va = readPath(from as Obj, a);
                const vb = readPath(to as Obj, b);
                return va !== undefined && vb !== undefined && sameValue(va, vb);
            });
        const out: GenerationSameValue[] = [];
        const covered = new Set<string>();
        for (const sv of list) {
            const from = here.one(sv.from);
            const to = here.one(sv.to);
            if (!from || !to) continue;
            const pairs = holding(from, to, sv.pairs);
            if (!pairs.length) continue;
            out.push(pairs.length === sv.pairs.length ? sv : { ...sv, pairs });
            covered.add(`${markOf(refOf(from))}\u0000${sv.label ?? ''}`);
        }
        for (const c of copies) {
            for (const ind of individuals) {
                if (ind.$entity !== c.target || covered.has(`${markOf(refOf(ind))}\u0000${c.label}`)) continue;
                const src = here.one({ $ref: c.source, id: ind.$id });
                if (!src) continue;
                const pairs = holding(ind, src, c.pairs);
                if (pairs.length) out.push({ from: refOf(ind), to: refOf(src), pairs, label: c.label });
            }
        }
        return out;
    }

    private projectionList?: { target: string; source: string; label: string; pairs: [string, string][] }[];

    /**
     * The projections whose copies keep their source's identity, and the fields they copy: from the document's same
     * values labelled `copied by …` whose two instances share their identity, else from the recipe's copies.
     */
    private projectionPairs(): { target: string; source: string; label: string; pairs: [string, string][] }[] {
        if (this.projectionList) return this.projectionList;
        const byKey = new Map<string, { target: string; source: string; label: string; pairs: [string, string][]; sameId: boolean }>();
        const projected = new Set(this.log.filter(s => s.kind === 'refresh' && s.projection).map(s => s.projection!.entity));
        for (const sv of this.generation.sameValues ?? []) {
            if (!projected.has(sv.from.$ref)) continue;
            const key = `${sv.from.$ref}\u0000${sv.to.$ref}\u0000${sv.label ?? ''}`;
            const t = byKey.get(key) ?? { target: sv.from.$ref, source: sv.to.$ref, label: sv.label ?? `a copy of ${sv.to.$ref}`, pairs: [], sameId: true };
            for (const p of sv.pairs) if (!t.pairs.some(q => q[0] === p[0] && q[1] === p[1])) t.pairs.push(p);
            if (idText(sv.from.id) !== idText(sv.to.id)) t.sameId = false;
            byKey.set(key, t);
        }
        const known = new Set([...byKey.values()].map(t => t.target));
        // a projection no copy of which lasts to the end: its fields from the recipe, when the document carries it
        const inline = (this.generation.recipe?.scenario as { inline?: { copies?: unknown[] } } | undefined)?.inline;
        for (const raw of inline?.copies ?? []) {
            const c = raw as { target?: unknown; source?: unknown; refresh?: unknown; fields?: { field?: unknown; from?: unknown; drift?: unknown }[] };
            if (typeof c.target !== 'string' || typeof c.source !== 'string' || !c.refresh || known.has(c.target) || !projected.has(c.target)) continue;
            const target = this.index.construct(c.target);
            const source = this.index.construct(c.source);
            if (!target || !source) continue;
            const refs = new Set((source.references ?? []).map(r => r.name));
            const fields = (c.fields ?? []).filter((f): f is { field: string; from: string } => typeof f.field === 'string' && typeof f.from === 'string' && !f.drift);
            const sameId = fields.some(f => f.field === target.identity?.name && f.from === source.identity?.name);
            const pairs = fields.filter(f => f.field !== target.identity?.name && !refs.has(f.from.split('.')[0])).map(f => [f.field, f.from] as [string, string]);
            const by = this.log.find(s => s.kind === 'refresh' && s.projection?.entity === c.target)?.projection?.by;
            byKey.set(`recipe\u0000${c.target}`, { target: c.target, source: c.source, label: by ? `copied by ${by}` : `a copy of ${c.source}`, pairs, sameId });
        }
        this.projectionList = [...byKey.values()].filter(t => t.sameId && t.pairs.length).map(({ target, source, label, pairs }) => ({ target, source, label, pairs }));
        return this.projectionList;
    }

    // --- one step -------------------------------------------------------------------------------------------------

    /** What step k did (k from 1 to `length`), the values before it read from the state at k − 1 where the log does not record them. */
    describe(k: number): StepDescription {
        if (!Number.isInteger(k) || k < 1 || k > this.length) throw new RangeError(`there is no step ${k}: steps run from 1 to ${this.length}`);
        const s = this.log[k - 1];
        const needBefore = (s.changes ?? []).some(c => !('from' in c));
        const before = needBefore ? new InstanceLookup(locateAll(this.at(k - 1)).map(l => l.ind)) : undefined;
        const mark = (r: GenerationRef) => {
            const hit = this.lookup.one(r);
            return markOf(hit ? refOf(hit) : r);
        };
        const changes = (s.changes ?? []).map((c: GenerationChange) => {
            const recorded = 'from' in c;
            let was: unknown = c.from;
            if (!recorded && before) {
                const ind = before.one(c.target);
                was = ind ? readPath(ind as Obj, c.path) : undefined;
            }
            return { target: c.target, key: mark(c.target), path: c.path, before: was === undefined ? null : clone(was), after: clone(c.to), recorded };
        });
        const cause = s.causedBy ? this.log[s.causedBy.step - 1] : undefined;
        const causes = this.log.filter(x => x.causedBy?.step === s.step).map(x => x.step);
        return {
            step: s.step,
            at: s.at,
            kind: s.kind,
            ...(s.about ? { about: s.about, aboutKey: mark(s.about) } : {}),
            ...(s.operation !== undefined ? { operation: s.operation } : {}),
            ...(s.projection ? { projection: s.projection } : {}),
            ...(s.command ? { command: s.command } : {}),
            ...(s.outcome ? { outcome: s.outcome } : {}),
            ...(s.rejection ? { rejection: s.rejection } : {}),
            ...(s.transition ? { transition: s.transition } : {}),
            changes,
            created: (s.created ?? []).map(r => ({ ref: r, key: mark(r) })),
            removed: (s.removed ?? []).map(r => ({ ref: refOf(r), key: mark(refOf(r)) })),
            events: s.events ?? [],
            ...(s.causedBy ? { causedBy: { step: s.causedBy.step, ...(s.causedBy.event ? { event: s.causedBy.event } : {}), ...(cause?.operation ? { operation: cause.operation } : {}), ...(cause?.about ? { about: cause.about, aboutKey: mark(cause.about) } : {}) } } : {}),
            causes,
            touched: [...new Set([...(s.about ? [mark(s.about)] : []), ...changes.map(c => c.key), ...(s.created ?? []).map(mark), ...(s.removed ?? []).map(r => mark(refOf(r)))])],
            unrecorded: this.unrecordedBy(k),
            exact: s.exact !== false,
            ...(s.kind === 'edit' && typeof s.patch === 'number' && this.generation.patches?.[s.patch] ? { patch: this.generation.patches[s.patch] as Patch } : {}),
        };
    }
}

/** What step k of a generation did, without a timeline: the values before it only where the log records them. */
export function describeStep(generation: Generation, domain: DomainModel | DomainIndex, k: number): StepDescription {
    return timeline(generation, domain).describe(k);
}

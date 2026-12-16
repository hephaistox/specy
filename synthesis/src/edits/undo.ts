/**
 * Undoing (GENERATION-METAMODEL.md, "State as of a step" and Patch, Undo).
 *
 *   undoStep(individuals, step, domain?) → the individuals as they were before the step
 *   undoLastPatch(generation, domain)    → the generation without its last patch, or why not
 *   removePatch(generation, domain, k)   → the same for patch k: a skipped one anywhere, an applied one last
 *
 * `undoStep` is the primitive a timeline uses to reach the state as of any step: a change puts back its
 * `from` (in an exact step, a change without `from` removes the slot), a created instance no longer exists
 * (an owned one is taken out of its collection), a removed one exists again, a transition puts back its
 * `from` state when the step records no change of the state field and the model is given.
 */
import { DomainIndex } from '../domain/index.js';
import type { DomainModel } from '../domain/model.js';
import type { Generation, GenerationIndividual, GenerationRef, GenerationStep } from '../emit/generation.js';
import { evaluateChecks } from '../rules/checks.js';
import { namesInstance, idText } from '../emit/instances.js';
import { agreementChecks, classOfKey, findAll, keyOf, locateAll, order, referencesIn, resolverOf, survivingChecks, type Patch } from './apply.js';
import { parseSlotPath } from './slots.js';

type Ind = GenerationIndividual;
type Obj = Record<string, unknown>;

const refOf = (i: Ind): GenerationRef => ({ $ref: i.$entity, id: i.$id, ...(i.$context !== undefined ? { $context: i.$context } : {}) });
const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
const isPlain = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** Two references to the same instance: entity and identity equal, `$context` equal or left out on either side. */
const sameRef = (a: GenerationRef, b: GenerationRef) => a.$ref === b.$ref && idText(a.id) === idText(b.id) && (a.$context === undefined || b.$context === undefined || a.$context === b.$context);

/** A list of individuals being changed: each top-level individual is copied once, before the first change under it. */
class Draft {
    readonly list: Ind[];
    private readonly copied = new Set<number>();

    constructor(individuals: Ind[]) {
        this.list = individuals.slice();
    }

    /** The individual a reference names, inside its copied root; undefined when the list does not hold it. */
    own(ref: GenerationRef): { ind: Ind; owner?: { ind: Ind; slot: string } } | undefined {
        // the individual the reference names, its $context given or left out (Individual, $context)
        const found = findAll(locateAll(this.list), ref);
        const hit = found.length === 1 ? found[0] : undefined;
        if (!hit) return undefined;
        ref = { $ref: hit.ind.$entity, id: hit.ind.$id, ...(hit.ind.$context !== undefined ? { $context: hit.ind.$context } : {}) };
        if (!this.copied.has(hit.root)) {
            this.list[hit.root] = clone(this.list[hit.root]);
            this.copied.add(hit.root);
        }
        const again = locateAll([this.list[hit.root]]).find(l => keyOf(l.ind) === keyOf(ref))!;
        const t = again.trail[again.trail.length - 1];
        return { ind: again.ind, ...(t ? { owner: { ind: t.owner, slot: t.slot } } : {}) };
    }

    removeTop(k: string): number {
        const i = this.list.findIndex(x => keyOf(x) === k);
        if (i >= 0) {
            this.list.splice(i, 1);
            // the indices of the copied roots after it move down
            const moved = [...this.copied].map(c => (c > i ? c - 1 : c)).filter(c => c !== i);
            this.copied.clear();
            moved.forEach(c => this.copied.add(c));
        }
        return i;
    }

    insertTop(i: number, ind: Ind): void {
        this.list.splice(i, 0, ind);
        const moved = [...this.copied].map(c => (c >= i ? c + 1 : c));
        this.copied.clear();
        moved.forEach(c => this.copied.add(c));
        this.copied.add(i);
    }
}

/** Write `value` at a slot path of an object; `undefined` removes the slot. */
export function writePath(obj: Obj, path: string, value: unknown): boolean {
    const segs = parseSlotPath(path);
    if (!segs) return false;
    // `$count.<slot>`: the size of a collection held in part; null, or nothing, when it had none
    if (segs.length === 2 && segs[0].name === '$count' && segs[0].index === undefined && segs[1].index === undefined) {
        const count = (isPlain(obj.$count) ? obj.$count : {}) as Obj;
        if (value === undefined || value === null) delete count[segs[1].name];
        else count[segs[1].name] = value;
        if (Object.keys(count).length) obj.$count = count;
        else delete obj.$count;
        return true;
    }
    let cur: Obj = obj;
    for (const [k, s] of segs.entries()) {
        const last = k === segs.length - 1;
        if (s.index === undefined) {
            if (last) {
                if (value === undefined) delete cur[s.name];
                else cur[s.name] = clone(value);
                return true;
            }
            if (!isPlain(cur[s.name])) return false;
            cur = cur[s.name] as Obj;
            continue;
        }
        const list = cur[s.name];
        if (!Array.isArray(list) || s.index > list.length + (last ? 1 : 0)) return false;
        if (last) {
            if (value === undefined) list.splice(s.index - 1, 1);
            else list[s.index - 1] = clone(value);
            return true;
        }
        if (!isPlain(list[s.index - 1])) return false;
        cur = list[s.index - 1] as Obj;
    }
    return false;
}

/** The individuals before `step` (see the module comment). Pure: the list given is not changed. */
export function undoStep(individuals: Ind[], step: GenerationStep, domain?: DomainModel | DomainIndex): Ind[] {
    const draft = new Draft(individuals);
    const removedKeys = new Set((step.removed ?? []).map(r => keyOf(r)));
    // what the step created no longer exists; an instance it created in place of a removed one leaves its place to it
    const places = new Map<string, number>();
    for (const ref of [...(step.created ?? [])].reverse()) {
        const at = draft.own(ref);
        if (!at) continue;
        if (at.owner) {
            const list = at.owner.ind[at.owner.slot];
            if (Array.isArray(list)) at.owner.ind[at.owner.slot] = list.filter(x => x !== at.ind);
        } else {
            const k = keyOf(at.ind);
            const i = draft.removeTop(k);
            if (removedKeys.has(k)) places.set(k, i);
        }
    }
    // each change puts back its from, last first
    const exact = step.exact !== false;
    for (const c of [...(step.changes ?? [])].reverse()) {
        const at = draft.own(c.target);
        if (!at) continue;
        if ('from' in c) writePath(at.ind, c.path, c.from);
        else if (exact) writePath(at.ind, c.path, undefined);
    }
    // a transition the changes do not undo puts back its from state, by the state field
    if (step.transition && step.about && step.transition.from !== '[*]' && domain) {
        const index = domain instanceof DomainIndex ? domain : new DomainIndex(domain);
        const c = index.rowSource(step.about.$ref);
        const sm = c?.stateMachines?.find(m => m.name === step.transition!.machine);
        const b = c && sm ? index.stateBinding(c, sm) : undefined;
        if (b && !(step.changes ?? []).some(x => sameRef(x.target, step.about!) && x.path === b.field.name)) {
            const at = draft.own(step.about);
            if (at && b.field.name in at.ind) at.ind[b.field.name] = b.literalOf[step.transition.from] ?? step.transition.from;
        }
    }
    // what the step removed exists again: where an instance created in its place stood, else last
    for (const ind of step.removed ?? []) {
        if (locateAll(draft.list).some(l => namesInstance({ $ref: ind.$entity, id: ind.$id, $context: ind.$context }, l.ind))) continue;
        const i = places.get(keyOf(ind));
        draft.insertTop(i !== undefined && i >= 0 ? i : draft.list.length, clone(ind));
    }
    return draft.list;
}

export type UndoResult = { ok: true; generation: Generation } | { ok: false; reason: string };

/** Undo the last patch: a skipped one is removed; an applied one has its step undone first, while that step is the last of the log. */
export function undoLastPatch(generation: Generation, domain: DomainModel | DomainIndex): UndoResult {
    const n = generation.patches?.length ?? 0;
    if (!n) return { ok: false, reason: 'the generation holds no patch to undo' };
    return removePatch(generation, domain, n - 1);
}

/**
 * Remove patch `k`: a skipped one wherever it stands (it changed nothing and has no step); one that applied
 * only when it is the last patch and, in the carried form, its step the last of the log (its step is undone
 * first). The later patches move down by one, and the edit steps that name them with them.
 */
export function removePatch(generation: Generation, domain: DomainModel | DomainIndex, k: number): UndoResult {
    const index = domain instanceof DomainIndex ? domain : new DomainIndex(domain);
    const patches = (generation.patches ?? []) as Patch[];
    if (k < 0 || k >= patches.length) return { ok: false, reason: `the generation holds no patch ${k}` };
    const patch = patches[k];
    const renumbered = (log: GenerationStep[]) => log.map(s => (s.kind === 'edit' && typeof s.patch === 'number' && s.patch > k ? { ...s, patch: s.patch - 1 } : s));
    const without = patches.filter((_, i) => i !== k);
    const put = (g: Generation, ps: Patch[]) => {
        if (ps.length) g.patches = ps as Generation['patches'];
        else delete g.patches;
        return g;
    };
    if (patch.skipped !== undefined || !generation.individuals) {
        const g: Generation = { ...generation, ...(generation.log ? { log: renumbered(generation.log) } : {}) };
        return { ok: true, generation: order(put(g, without)) };
    }
    const log = generation.log ?? [];
    const at = log.findIndex(s => s.kind === 'edit' && s.patch === k);
    if (at < 0) return { ok: false, reason: `patch ${k} applied and no edit step names it: the document is not consistent (rule 7)` };
    if (at !== log.length - 1) return { ok: false, reason: `step ${log[at + 1].step} came after the edit of patch ${k}: it can no longer be undone; fork the generation at step ${log[at].step - 1} to reach the state before it` };
    if (k !== patches.length - 1) return { ok: false, reason: `patch ${k} is not the last patch: undo removes the last one` };
    const step = log[at];
    const individuals = undoStep(generation.individuals, step, index);
    const next: Generation = { ...generation, individuals, log: log.slice(0, -1) };
    if (!next.log!.length) delete next.log;
    put(next, without);

    // the checks of what the step touched, and of what reads it, evaluated again; those about an instance that no longer exists go
    const located = locateAll(individuals);
    const byKey = new Map(located.map(l => [keyOf(l.ind), l]));
    const resolve = resolverOf(located);
    const named = (r: GenerationRef) => resolve(r) ?? keyOf(r);
    const touched = new Set<string>();
    for (const c of step.changes ?? []) touched.add(named(c.target));
    for (const r of step.created ?? []) touched.add(named(r));
    for (const r of step.removed ?? []) for (const l of locateAll([r])) touched.add(keyOf(l.ind));
    if (step.about) touched.add(named(step.about));
    for (const k2 of [...touched]) for (const t of byKey.get(k2)?.trail ?? []) touched.add(keyOf(t.owner));
    for (const r of referencesIn(individuals)) if (touched.has(resolve(r.to) ?? keyOf(r.to))) touched.add(keyOf(r.from));
    const present = [...touched].filter(x => byKey.has(x));
    const evaluated = present.length ? evaluateChecks(next, index, { about: present.map(x => refOf(byKey.get(x)!.ind)) }) : { checks: [], unreadable: [] };
    const agreed = agreementChecks(next, index, new Set([...touched].map(classOfKey)), new Set(present));
    const fresh = [...evaluated.checks, ...agreed.checks];
    // the slots undoing the step changed back, by instance; what it created no longer exists
    const changedSlots = new Map<string, string[]>();
    for (const c of step.changes ?? []) {
        if (c.path.startsWith('$')) continue;
        const k = named(c.target);
        changedSlots.set(k, [...(changedSlots.get(k) ?? []), c.path]);
    }
    const gone = new Set([...touched].filter(x => !byKey.has(x)));
    const kept = survivingChecks(generation.checks ?? [], fresh, evaluated.unreadable, {
        named,
        touched,
        deleted: gone,
        changedSlots,
        renewed: new Set((step.removed ?? []).map(r => keyOf(r))),
        replaced: c => c.source?.kind === 'agreement' && agreed.names.has(c.source.name ?? '') && agreed.readers.has(named(c.about)),
    });
    const checks = [...kept, ...fresh];
    if (checks.length) next.checks = checks;
    else delete next.checks;
    if (generation.view && typeof generation.view.cursor === 'number' && generation.view.cursor === log.length) next.view = { ...generation.view, cursor: log.length - 1 };
    return { ok: true, generation: order(next) };
}

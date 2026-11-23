/**
 * Hand edits (GENERATION-METAMODEL.md, Patch): one patch applied to a generation that holds its
 * individuals, or refused when it does not fit the structure. The input is never changed: an editor
 * keeps the previous document to undo exactly.
 *
 *   applyPatch(generation, domain, { op, target, path, value, by, at })
 *     → { ok: true, generation, step, dangling, touched } | { ok: false, reason }
 *
 * What the edit leaves behind is done here: the patch appended, its `edit` step with what undoes it, the
 * display texts, counts, same values and positions the edit made untrue removed, the checks about the
 * touched instances and those that read them evaluated again (`evaluateChecks`), notes removed where the
 * page says, the cursor moved. A deletion also reports the references left pointing at what it deleted.
 */
import { DomainIndex } from '../domain/index.js';
import type { DomainModel } from '../domain/model.js';
import type { Generation, GenerationChange, GenerationCheck, GenerationIndividual, GenerationRef, GenerationSameValue, GenerationStep } from '../emit/generation.js';
import { instantText } from '../emit/generation.js';
import { InstanceLookup, namesInstance, sameValue, type RefLike } from '../emit/instances.js';
import { evaluateChecks } from '../rules/checks.js';
import { childCollections, describeSlots, elementOf, fits, isInstant, parseSlotPath, type SlotDescription } from './slots.js';

export interface Patch {
    op: 'set' | 'relink' | 'add' | 'remove';
    target: GenerationRef;
    path?: string;
    value?: unknown;
    by?: string;
    /** When the edit was made, on the editor's clock. Default: now. */
    at?: string;
    skipped?: string;
}

/** A reference left pointing at an instance a deletion removed: who holds it, where, and what it names. */
export interface Dangling {
    from: GenerationRef;
    path: string;
    to: GenerationRef;
}

export type ApplyResult =
    | { ok: true; generation: Generation; step: GenerationStep; dangling: Dangling[]; touched: GenerationRef[] }
    | { ok: false; reason: string };

export interface ApplyOptions {
    /** The editor's clock for the patch's `at`, when the edit does not carry one. Default: now. */
    at?: string | Date;
    /** Evaluate the checks of the touched instances again (default true); false removes them, as a tool that cannot. */
    evaluate?: boolean;
}

/** Apply one hand edit to a generation in carried form (see the module comment). */
export function applyPatch(generation: Generation, domain: DomainModel | DomainIndex, patch: Patch, options: ApplyOptions = {}): ApplyResult {
    const index = domain instanceof DomainIndex ? domain : new DomainIndex(domain);
    if (!generation.individuals) return { ok: false, reason: 'the generation holds no individuals (recipe form): produce it again before editing it' };
    const at = patch.at ?? instantText(options.at ?? new Date());
    if (!isInstant(at)) return { ok: false, reason: `the patch's at, ${JSON.stringify(at)}, is not an instant with its offset` };
    const edit = applyToIndividuals(generation.individuals, index, patch);
    if (!edit.ok) return edit;
    const stored: Patch = { op: patch.op, target: patch.target, ...(patch.path !== undefined ? { path: patch.path } : {}), ...(patch.value !== undefined ? { value: patch.value } : {}), ...(patch.by !== undefined ? { by: patch.by } : {}), at };
    const patches = [...((generation.patches ?? []) as Patch[]), stored];
    return finishEdit(generation, index, edit, patches, patches.length - 1, options.evaluate !== false);
}

// ---------------------------------------------------------------------------
// The edit on the individuals
// ---------------------------------------------------------------------------

type Ind = GenerationIndividual;
type Obj = Record<string, unknown>;

export interface EditDone {
    ok: true;
    individuals: Ind[];
    /** What the edit step records to undo it. */
    parts: Pick<GenerationStep, 'changes' | 'created' | 'removed'>;
    /** The instance the edit is made on. */
    target: GenerationRef;
    /** Instances whose slots the edit changed, created or emptied (by key). */
    changed: Set<string>;
    /** Instances the edit deleted, with everything they owned (by key). */
    deleted: Set<string>;
    /** Lists whose membership changed: the owner's key and the slot path of the list. */
    lists: { owner: string; path: string }[];
    /** Display texts made untrue: the owner's key and the slot path whose `$text` entries go. */
    texts: { owner: string; path: string }[];
    /** The patch, for the notes rule. */
    patch: Patch;
}

export type EditResult = EditDone | { ok: false; reason: string };

export const keyOf = (r: { $ref?: string; $entity?: string; id?: unknown; $id?: unknown; $context?: string }) => `${r.$context ?? ''}\u0000${r.$ref ?? r.$entity}\u0000${String(r.id ?? r.$id)}`;
const refOf = (i: Ind): GenerationRef => ({ $ref: i.$entity, id: i.$id, ...(i.$context !== undefined ? { $context: i.$context } : {}) });
const label = (r: { $ref?: string; $entity?: string; id?: unknown; $id?: unknown }) => `${r.$ref ?? r.$entity}:${String(r.id ?? r.$id)}`;
const isPlain = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isIndividual = (v: unknown): v is Ind => isPlain(v) && typeof v.$entity === 'string' && (typeof v.$id === 'string' || typeof v.$id === 'number');
const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
const FORMAT_KEYS = new Set(['$entity', '$id', '$context', '$label', '$partial', '$description', '$text', '$count']);

/** Where an individual stands: its top-level index, and the owners above it (outermost first) with the slot and position that hold it. */
export interface Located {
    ind: Ind;
    root: number;
    trail: { owner: Ind; slot: string; position: number }[];
}

/** Every individual of a list, nested ones included, with where it stands. */
export function locateAll(individuals: Ind[]): Located[] {
    const out: Located[] = [];
    const visit = (ind: Ind, root: number, trail: Located['trail']) => {
        out.push({ ind, root, trail });
        for (const [k, v] of Object.entries(ind)) {
            if (k.startsWith('$') || !Array.isArray(v)) continue;
            v.forEach((x, p) => {
                if (isIndividual(x)) visit(x, root, [...trail, { owner: ind, slot: k, position: p }]);
            });
        }
    };
    individuals.forEach((ind, i) => visit(ind, i, []));
    return out;
}

/**
 * The key of the individual a reference names among `located` (GENERATION-METAMODEL.md, Individual, `$context`:
 * entity and identity equal, `$context` equal or left out on either side); undefined when it names none, or two.
 */
export function resolverOf(located: Located[]): (r: { $ref?: string; id?: unknown; $context?: string }) => string | undefined {
    const lookup = new InstanceLookup(located.map(l => l.ind));
    return r => {
        const hit = typeof r.$ref === 'string' ? lookup.one(r as RefLike) : undefined;
        return hit ? keyOf(hit) : undefined;
    };
}

/** The individuals a reference names (more than one when it leaves out a `$context` two contexts need). */
export function findAll(located: Located[], ref: GenerationRef): Located[] {
    const all = located.filter(l => namesInstance(ref, l.ind));
    if (all.length <= 1) return all;
    // the one of its very $context, when the reference names it among others
    const exact = all.filter(l => (l.ind.$context ?? '') === (ref.$context ?? ''));
    return exact.length === 1 ? exact : all;
}

/** The first of `added` that names the same instance as another of them, or as one of `others` (identities taken). */
function takenIdentity(added: Ind[], others: Ind[]): Ind | undefined {
    const lookup = new InstanceLookup(others);
    return added.find((a, i) => lookup.all({ $ref: a.$entity, id: a.$id, $context: a.$context }).length > 0 || added.some((b, j) => j < i && namesInstance({ $ref: b.$entity, id: b.$id, $context: b.$context }, a)));
}

/** The slots of an individual's class by name, with the owned collections a story names its own way (recognised by what they hold). */
function slotsFor(index: DomainIndex, cache: Map<string, Map<string, SlotDescription>>, cls: string, ind?: Obj): Map<string, SlotDescription> {
    let base = cache.get(cls);
    if (!base) {
        base = new Map(describeSlots(index, cls).map(d => [d.name, d]));
        cache.set(cls, base);
    }
    if (!ind) return base;
    const held = childCollections(index, cls, ind);
    let extra: Map<string, SlotDescription> | undefined;
    for (const [k, holds] of held) {
        if (base.has(k)) continue;
        extra ??= new Map(base);
        extra.set(k, { path: k, name: k, kind: 'owned', type: `list<${holds}>`, optional: false, owned: { holds, of: 'entity', min: 0 }, edit: ['add'] });
    }
    return extra ?? base;
}

interface Resolved {
    holder: Obj;
    slot: string;
    index?: number;
    desc: SlotDescription;
}

/** Follow a slot path in an individual (in place: `ind` is the copy the edit changes). */
function resolvePath(index: DomainIndex, cache: Map<string, Map<string, SlotDescription>>, ind: Ind, path: string): Resolved | { reason: string } {
    const segs = parseSlotPath(path);
    if (!segs) return { reason: `"${path}" is not a slot path: names joined by dots, a position in brackets counted from 1 (lines[2].total)` };
    let obj: Obj = ind;
    let slots = slotsFor(index, cache, ind.$entity, ind);
    let where = ind.$entity;
    for (const [k, seg] of segs.entries()) {
        const desc = slots.get(seg.name);
        if (!desc) return { reason: `${where} declares no slot ${seg.name}` };
        if (desc.identity) return { reason: `${seg.name} is the identity of ${ind.$entity}: no patch changes an identity` };
        if (k === segs.length - 1) return { holder: obj, slot: seg.name, ...(seg.index !== undefined ? { index: seg.index } : {}), desc };
        if (!(seg.name in obj) || obj[seg.name] === null) return { reason: `${path} goes through ${seg.name}, which is ${seg.name in obj ? 'null' : 'not held'}: set the whole value instead` };
        let v = obj[seg.name];
        if (seg.index !== undefined) {
            if (desc.kind === 'owned' && desc.owned!.of === 'entity') return { reason: `${path} enters an owned individual of ${desc.owned!.holds}: edit it with the child as target` };
            const el = elementOf(desc);
            if (!el || !Array.isArray(v)) return { reason: `${seg.name} is not a list: it has no position ${seg.index}` };
            if (seg.index > v.length) return { reason: `${seg.name} holds ${v.length} element${v.length === 1 ? '' : 's'}: there is no position ${seg.index}` };
            v = v[seg.index - 1];
            if (el.kind !== 'value') return { reason: `the elements of ${seg.name} have no members` };
            if (!isPlain(v)) return { reason: `${path} goes through ${seg.name}[${seg.index}], which is null: set the whole element instead` };
            obj = v;
            slots = new Map((el.members ?? []).map(m => [m.name, m]));
            where = el.type;
            continue;
        }
        if (desc.kind === 'value' && isPlain(v)) {
            obj = v;
            slots = new Map((desc.members ?? []).map(m => [m.name, m]));
            where = desc.type;
            continue;
        }
        if (desc.kind === 'reference') return { reason: `${path} goes through the reference ${seg.name}: a path never leaves its instance` };
        if (desc.kind === 'owned' && desc.owned!.of === 'entity') return { reason: `${path} enters the owned individuals of ${seg.name}: edit them with the child as target` };
        return { reason: `${seg.name} has no members` };
    }
    return { reason: `"${path}" names nothing` };
}

/** Is an individual of `cls` well formed: its format members, its slots of the kind the model types them, its owned children too? Collects the keys it brings. */
function individualFits(index: DomainIndex, cache: Map<string, Map<string, SlotDescription>>, v: unknown, cls: string, keys: string[]): string | undefined {
    if (!isIndividual(v)) return `an individual has $entity and $id, not ${JSON.stringify(v)?.slice(0, 40)}`;
    if (v.$entity !== cls) return `${label(v)} is not an individual of ${cls}`;
    const c = index.rowSource(cls);
    if (!c || c.kind === 'value') return `the model declares no entity ${cls}`;
    const id = c.identity ? index.typeOf(c.identity.type) : undefined;
    if (id?.kind === 'primitive' && (id.primitive === 'int' || id.primitive === 'long') && !Number.isInteger(v.$id)) return `the identity of ${cls} is an integer, not ${JSON.stringify(v.$id)}`;
    if (v.$context !== undefined && typeof v.$context !== 'string') return `$context is a text`;
    for (const k of ['$label', '$description'] as const) if (v[k] !== undefined && typeof v[k] !== 'string') return `${k} is a text`;
    if (v.$partial !== undefined && typeof v.$partial !== 'boolean') return '$partial is true or false';
    if (v.$text !== undefined && (!isPlain(v.$text) || Object.values(v.$text).some(x => typeof x !== 'string'))) return '$text maps slot paths to texts';
    if (v.$count !== undefined && (!isPlain(v.$count) || Object.values(v.$count).some(x => !Number.isInteger(x) || (x as number) < 0))) return '$count maps slots to counts';
    keys.push(keyOf(v));
    const slots = slotsFor(index, cache, cls, v);
    for (const [k, x] of Object.entries(v)) {
        if (k.startsWith('$')) {
            if (!FORMAT_KEYS.has(k)) return `${k} is not a member of the format`;
            continue;
        }
        const d = slots.get(k);
        if (!d) return `${cls} declares no slot ${k}`;
        if (d.identity) return `${k} is the identity of ${cls}: an individual writes it as $id`;
        if (d.kind === 'owned' && d.owned!.of === 'entity') {
            if (!Array.isArray(x)) return `${k} is a collection of ${d.owned!.holds}: a list of individuals`;
            for (const child of x) {
                const why = individualFits(index, cache, child, d.owned!.holds, keys);
                if (why) return why;
            }
            continue;
        }
        const why = fits(d, x);
        if (why) return why;
    }
    return undefined;
}

/** Is the class owned: a child entity some aggregate lists? */
function isOwnedClass(index: DomainIndex, cls: string): boolean {
    for (const c of index.entities.values()) if ((c.entities ?? []).includes(cls)) return true;
    return false;
}

/**
 * Apply one patch to a list of individuals, or say why it does not fit the structure (When a patch
 * applies). Pure: the individuals given are not changed; the one top-level individual the edit reaches
 * is copied. Used by `applyPatch` and by the replay of `produceAgain`.
 */
export function applyToIndividuals(individuals: Ind[], index: DomainIndex, patch: Patch): EditResult {
    const fail = (reason: string): EditResult => ({ ok: false, reason });
    const cache = new Map<string, Map<string, SlotDescription>>();
    const t = patch.target;
    if (!isPlain(t) || typeof t.$ref !== 'string' || (typeof t.id !== 'string' && typeof t.id !== 'number')) return fail('the target is a reference { "$ref": "<Entity>", "id": … }');
    if (!['set', 'relink', 'add', 'remove'].includes(patch.op)) return fail(`"${String(patch.op)}" is not an operation: set, relink, add or remove`);
    // rule 8: the shape of each operation
    if ((patch.op === 'set' || patch.op === 'relink') && (patch.path === undefined || patch.value === undefined)) return fail(`a ${patch.op} has a path and a value`);
    if (patch.op === 'add' && patch.value === undefined) return fail('an add has a value');
    if (patch.op === 'remove' && patch.value !== undefined) return fail('a remove has no value');
    if (patch.path !== undefined && /^\$(id|entity|context)(?![A-Za-z0-9_])/.test(patch.path)) return fail(`${patch.path}: no patch changes an instance's identity, class or context`);
    const cls = index.rowSource(t.$ref);
    if (!cls || cls.kind === 'value') return fail(`the model declares no entity ${t.$ref}`);

    const located = locateAll(individuals);
    const found = findAll(located, t);
    if (found.length > 1) return fail(`${label(t)} names ${found.length} instances: give its $context`);
    const here = found[0];

    // --- add an instance of its own --------------------------------------------------
    if (patch.op === 'add' && patch.path === undefined) {
        const v = patch.value;
        if (!isIndividual(v) || keyOf(v) !== keyOf(t) || v.$context !== t.$context) return fail(`the value of an add without path is the individual its target names (${label(t)}), with the same $entity, $id and $context`);
        if (isOwnedClass(index, t.$ref)) return fail(`${t.$ref} is a child entity: it is added to the collection of its owner (an add with path)`);
        if (here && here.ind.$partial !== true) return fail(`${label(t)} exists already`);
        if (here && here.trail.length) return fail(`${label(t)} is owned by ${label(here.trail[here.trail.length - 1].owner)}: an instance of its own is not added there`);
        const keys: string[] = [];
        const why = individualFits(index, cache, v, t.$ref, keys);
        if (why) return fail(why);
        // the root `here` is replaced (a $partial one): what the add brings must name no other individual
        const dup = takenIdentity(locateAll([v]).map(l => l.ind), located.filter(l => l.root !== here?.root).map(l => l.ind));
        if (dup) return fail(`${label(dup)} is an identity an individual of that class holds already`);
        const added = clone(v) as Ind;
        const next = individuals.slice();
        const parts: EditDone['parts'] = { created: [refOf(added)] };
        if (here) {
            next[here.root] = added; // the new individual replaces the $partial one, where it stood
            parts.removed = [clone(here.ind)];
        } else next.push(added);
        return { ok: true, individuals: next, parts, target: t, changed: new Set(keys), deleted: new Set(), lists: [], texts: [], patch };
    }

    if (!here) return fail(`${label(t)} is not among the individuals`);

    // --- remove an instance, of its own or owned ---------------------------------------
    if (patch.op === 'remove' && patch.path === undefined) {
        const deleted = new Set(locateAll([here.ind]).map(l => keyOf(l.ind)));
        if (!here.trail.length) {
            const next = individuals.filter((_, i) => i !== here.root);
            return { ok: true, individuals: next, parts: { removed: [clone(here.ind)] }, target: t, changed: new Set(), deleted, lists: [], texts: [], patch };
        }
        const next = individuals.slice();
        const root = clone(individuals[here.root]);
        next[here.root] = root;
        const owner = locateAll([root]).find(l => keyOf(l.ind) === keyOf(here.trail[here.trail.length - 1].owner))!.ind;
        const slot = here.trail[here.trail.length - 1].slot;
        const before = clone(owner[slot] as unknown[]);
        const after = (owner[slot] as unknown[]).filter(x => !(isIndividual(x) && keyOf(x) === keyOf(here.ind)));
        owner[slot] = after;
        const change: GenerationChange = { target: refOf(owner), path: slot, from: before, to: clone(after) };
        return { ok: true, individuals: next, parts: { changes: [change, ...recount(owner, slot, 'shrink')] }, target: t, changed: new Set([keyOf(owner)]), deleted, lists: [{ owner: keyOf(owner), path: slot }], texts: [], patch };
    }

    // --- the others reach a slot of the target ------------------------------------------
    const next = individuals.slice();
    const root = clone(individuals[here.root]);
    next[here.root] = root;
    const ind = locateAll([root]).find(l => keyOf(l.ind) === keyOf(here.ind))!.ind;
    const path = patch.path!;
    const change = (from: unknown, held: boolean, to: unknown): GenerationChange => ({ target: refOf(ind), path, ...(held ? { from: clone(from) } : {}), to: clone(to) });

    if (patch.op === 'set' && (path === '$label' || path === '$description')) {
        if (patch.value !== null && typeof patch.value !== 'string') return fail(`${path} is a text, or null to remove it`);
        const held = path in ind;
        const from = ind[path];
        if (patch.value === null) delete ind[path];
        else ind[path] = patch.value;
        return { ok: true, individuals: next, parts: { changes: [change(from, held, patch.value)] }, target: t, changed: new Set([keyOf(ind)]), deleted: new Set(), lists: [], texts: [], patch };
    }
    if (path.startsWith('$')) return fail(`${path} is a member of the format: a patch reaches the slots of an instance, and a set also its $label and $description`);

    const r = resolvePath(index, cache, ind, path);
    if ('reason' in r) return fail(r.reason);
    const { holder, slot, desc } = r;
    const owner = keyOf(ind);
    const listPath = path.replace(/\[[0-9]+\]$/, '');

    if (patch.op === 'set') {
        if (desc.kind === 'reference') return fail(`${path} is a reference: it changes by relink`);
        if (desc.kind === 'owned' && desc.owned!.of === 'entity') return fail(`${path} is a collection of child entities: it changes by add and remove`);
        if (r.index !== undefined) {
            const el = elementOf(desc);
            if (!el) return fail(`${slot} is not a list: it has no position ${r.index}`);
            const list = holder[slot];
            if (!Array.isArray(list) || r.index > list.length) return fail(`${slot} holds ${Array.isArray(list) ? list.length : 0} elements: there is no position ${r.index}`);
            const why = fits({ ...el, path: path }, patch.value);
            if (why) return fail(why);
            if (desc.list?.set && list.some((x, i) => i !== r.index! - 1 && JSON.stringify(x) === JSON.stringify(patch.value))) return fail(`${slot} is a set: it holds ${JSON.stringify(patch.value)} already`);
            const from = list[r.index - 1];
            list[r.index - 1] = clone(patch.value);
            return { ok: true, individuals: next, parts: { changes: [change(from, true, patch.value)] }, target: t, changed: new Set([owner]), deleted: new Set(), lists: [], texts: [{ owner, path }], patch };
        }
        const why = fits({ ...desc, path }, patch.value);
        if (why) return fail(why);
        const held = slot in holder;
        const from = holder[slot];
        holder[slot] = clone(patch.value);
        const listy = desc.kind === 'list' || desc.kind === 'owned';
        // a whole list set is complete: its $count goes
        return { ok: true, individuals: next, parts: { changes: [change(from, held, patch.value), ...(listy ? recount(holder, slot, 'drop') : [])] }, target: t, changed: new Set([owner]), deleted: new Set(), lists: listy ? [{ owner, path }] : [], texts: [{ owner, path }], patch };
    }

    if (patch.op === 'relink') {
        if (desc.kind !== 'reference') return fail(`${path} is ${kindText(desc)}, not a reference: a relink names a reference`);
        if (r.index !== undefined) return fail('a relink names the reference itself: the whole list of references is its value');
        const why = fits({ ...desc, path }, patch.value);
        if (why) return fail(why);
        const held = slot in holder;
        const from = holder[slot];
        holder[slot] = clone(patch.value);
        // a list of references relinked is complete: its $count goes
        return { ok: true, individuals: next, parts: { changes: [change(from, held, patch.value), ...(desc.reference!.several ? recount(holder, slot, 'drop') : [])] }, target: t, changed: new Set([owner]), deleted: new Set(), lists: desc.reference!.several ? [{ owner, path }] : [], texts: [{ owner, path }], patch };
    }

    if (patch.op === 'add') {
        if (r.index !== undefined) return fail('an add with path names the collection by its slot, without a position: the value becomes its last element');
        if (desc.kind === 'reference') return fail(`${path} is a reference: its list changes by relink`);
        if (desc.kind !== 'owned' && desc.kind !== 'list') return fail(`${path} is ${kindText(desc)}, not a collection: an add with path names an owned collection or a list of values`);
        if (!(slot in holder) || !Array.isArray(holder[slot])) return fail(`the generation does not hold ${path} of ${label(t)}: its elements are unknown, and an add would make it look complete`);
        const list = holder[slot] as unknown[];
        const keys: string[] = [];
        if (desc.kind === 'owned' && desc.owned!.of === 'entity') {
            const why = individualFits(index, cache, patch.value, desc.owned!.holds, keys);
            if (why) return fail(why);
            const dup = takenIdentity(locateAll([patch.value as Ind]).map(l => l.ind), locateAll(individuals).map(l => l.ind));
            if (dup) return fail(`${label(dup)} is an identity an individual of that class holds already`);
        } else {
            const why = fits({ ...elementOf(desc)!, path: `${path}[${list.length + 1}]` }, patch.value);
            if (why) return fail(why);
            if (patch.value === null) return fail(`${path} holds no null element`);
            if (desc.list?.set && list.some(x => JSON.stringify(x) === JSON.stringify(patch.value))) return fail(`${path} is a set: it holds ${JSON.stringify(patch.value)} already`);
        }
        const before = clone(list);
        list.push(clone(patch.value));
        return { ok: true, individuals: next, parts: { changes: [{ target: refOf(ind), path, from: before, to: clone(list) }, ...recount(holder, slot, 'grow')] }, target: t, changed: new Set([owner, ...keys]), deleted: new Set(), lists: [{ owner, path }], texts: [], patch };
    }

    // remove with a path: an element of a list of values, by its position
    if (r.index === undefined) return fail('a remove with path ends with a position in a list of values (tags[2]); an instance is removed as a target, without path');
    if (desc.kind === 'owned' && desc.owned!.of === 'entity') return fail(`${slot} holds child entities: a child entity is never removed by its position, it is a target`);
    if (desc.kind !== 'list' && desc.kind !== 'owned') return fail(`${slot} is not a list of values`);
    const list = holder[slot];
    if (!Array.isArray(list) || r.index > list.length) return fail(`${slot} holds ${Array.isArray(list) ? list.length : 0} elements: there is no position ${r.index}`);
    const before = clone(list);
    list.splice(r.index - 1, 1);
    return { ok: true, individuals: next, parts: { changes: [{ target: refOf(ind), path: listPath, from: before, to: clone(list) }, ...recount(holder, slot, 'shrink')] }, target: t, changed: new Set([owner]), deleted: new Set(), lists: [{ owner, path: listPath }], texts: [], patch };
}

function kindText(d: SlotDescription): string {
    switch (d.kind) {
        case 'owned':
            return `a collection of ${d.owned!.holds}`;
        case 'list':
            return 'a list of values';
        case 'value':
            return `a ${d.type}`;
        case 'enum':
            return `a member of ${d.type}`;
        default:
            return `a ${d.kind}`;
    }
}

/**
 * The `$count` of a collection an edit changed (Patch: an add grows it by one, a remove shrinks it by one, a whole
 * list set or relinked is complete and loses it), with the change that undoes it: `$count.<slot>` from the size
 * before to the size after (`null` when it goes). Nothing when the holder is not an individual or counts nothing there.
 */
function recount(holder: Obj, slot: string, how: 'grow' | 'shrink' | 'drop'): GenerationChange[] {
    if (!isIndividual(holder)) return [];
    const count = holder.$count as Record<string, number> | undefined;
    if (!count || typeof count[slot] !== 'number') return [];
    const from = count[slot];
    let to: number | null;
    if (how === 'grow') to = from + 1;
    else if (how === 'shrink') to = Math.max(0, from - 1);
    else to = null;
    if (to === null) {
        delete count[slot];
        if (!Object.keys(count).length) delete holder.$count;
    } else count[slot] = to;
    return [{ target: refOf(holder), path: `$count.${slot}`, from, to }];
}

// ---------------------------------------------------------------------------
// What an edit leaves behind
// ---------------------------------------------------------------------------

/** A generation's members in the order synthy writes them, whatever order the edits left them in. */
export function order(g: Generation): Generation {
    const keys: (keyof Generation)[] = ['$schema', 'name', 'title', 'description', 'kind', 'synthetic', 'createdAt', 'createdBy', 'model', 'recipe', 'parent', 'warnings', 'individuals', 'log', 'checks', 'sameValues', 'patches', 'stubs', 'view'];
    const out: Record<string, unknown> = {};
    for (const k of keys) if (g[k] !== undefined) out[k] = g[k];
    return out as unknown as Generation;
}

/** The generation's clock where a step is appended: the last step's `at`, else `recipe.asOf`, else `createdAt`. */
export function clockOf(g: Pick<Generation, 'log' | 'recipe' | 'createdAt'>): string {
    const log = g.log ?? [];
    return log.length ? log[log.length - 1].at : g.recipe?.asOf ?? g.createdAt;
}

/** Is `p` the path `q`, under it, or one it lies under? */
export function related(p: string, q: string): boolean {
    const under = (a: string, b: string) => a === b || a.startsWith(`${b}.`) || a.startsWith(`${b}[`);
    return under(p, q) || under(q, p);
}

/** A slot path's value in an individual, or undefined when it does not hold it. */
export function readPath(ind: Obj, path: string): unknown {
    const segs = parseSlotPath(path);
    if (!segs) return undefined;
    let cur: unknown = ind;
    for (const s of segs) {
        if (!isPlain(cur) || !(s.name in cur)) return undefined;
        cur = cur[s.name];
        if (s.index !== undefined) {
            if (!Array.isArray(cur) || s.index > cur.length) return undefined;
            cur = cur[s.index - 1];
        }
    }
    return cur;
}

/** JSON equality, key order ignored. */
export function sameJson(a: unknown, b: unknown): boolean {
    const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : isPlain(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canon(v[k])])) : v);
    return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
}

/** Every reference held by the individuals, with who holds it and where. */
export function referencesIn(individuals: Ind[]): { from: Ind; path: string; to: GenerationRef }[] {
    const out: { from: Ind; path: string; to: GenerationRef }[] = [];
    const walk = (holder: Ind, v: unknown, path: string) => {
        if (Array.isArray(v)) v.forEach((x, i) => (isIndividual(x) ? undefined : walk(holder, x, `${path}[${i + 1}]`)));
        else if (isPlain(v)) {
            if (typeof v.$ref === 'string' && 'id' in v) out.push({ from: holder, path, to: v as unknown as GenerationRef });
            else for (const [k, x] of Object.entries(v)) if (!k.startsWith('$')) walk(holder, x, `${path}.${k}`);
        }
    };
    for (const l of locateAll(individuals)) for (const [k, v] of Object.entries(l.ind)) if (!k.startsWith('$')) walk(l.ind, v, k);
    return out;
}

/** The agreements of the model, with the classes each reads. */
function agreementsOf(index: DomainIndex): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    const visit = (x: unknown): void => {
        if (Array.isArray(x)) x.forEach(visit);
        else if (isPlain(x)) {
            if (x.kind === 'agreement' && typeof x.name === 'string') out.set(x.name, new Set(((x.participants as unknown[]) ?? []).map(String)));
            else Object.values(x).forEach(visit);
        }
    };
    visit(index.model);
    return out;
}

/**
 * The agreement checks an edit may have changed: an agreement reads every instance of its participants, so
 * a change to one of them may change its value on any other. For the agreements that read one of `classes`,
 * those checks evaluated again on every instance of their participants, `except` those evaluated whole.
 */
export function agreementChecks(next: Generation, index: DomainIndex, classes: Set<string>, except: Set<string>): { names: Set<string>; readers: Set<string>; checks: GenerationCheck[] } {
    const names = new Set<string>();
    const participants = new Set<string>();
    for (const [name, reads] of agreementsOf(index)) {
        if (![...reads].some(x => classes.has(x))) continue;
        names.add(name);
        reads.forEach(x => participants.add(x));
    }
    const readers = new Set<string>();
    if (!names.size) return { names, readers, checks: [] };
    const about: GenerationRef[] = [];
    for (const l of locateAll(next.individuals ?? [])) {
        const k = keyOf(l.ind);
        if (!participants.has(l.ind.$entity) || except.has(k)) continue;
        readers.add(k);
        about.push(refOf(l.ind));
    }
    const checks = about.length ? evaluateChecks(next, index, { about }).checks.filter(c => c.source?.kind === 'agreement' && names.has(c.source.name ?? '')) : [];
    return { names, readers, checks };
}

/**
 * The checks an edit leaves (GENERATION-METAMODEL.md, What an edit leaves behind, Checks): an edit removes a check
 * only when it may have changed what the check says.
 * - A check about a deleted instance goes.
 * - A check of a rule evaluated again (`fresh`: the same `about`, `source.kind` and `source.name`, whatever its label
 *   or `path`; a name may leave out the qualifiers synthy writes, `approvalPresent` for `EventFile.approval.approvalPresent`)
 *   gives way to the new verdict; so does one of a rule that is now undecided for a touched instance.
 * - A check no one here can evaluate again (a `note`, a precondition, a rule that cannot be read, or any check when
 *   the tool does not evaluate) stays unless the edit changed its instance: then it stays only when its `path` names
 *   a slot the edit left alone (neither a changed slot, nor one under it, nor one it lies under); without a `path`
 *   it is about the instance as a whole, and goes. An instance an add put in place of a `$partial` one keeps none.
 */
export function survivingChecks(
    old: GenerationCheck[],
    fresh: GenerationCheck[],
    unreadable: { source: { kind: string; name?: string }; entity?: string; instances?: number }[],
    o: { named: (r: GenerationRef) => string; touched: Set<string>; deleted: Set<string>; changedSlots: Map<string, string[]>; renewed?: Set<string>; replaced?: (c: GenerationCheck) => boolean },
): GenerationCheck[] {
    const rule = (k: string, c: GenerationCheck) => `${k}\u0001${c.source?.kind ?? ''}\u0001${c.source?.name ?? ''}`;
    // a rule as synthy names it (`EventFile.approval.approvalPresent`) or as a story may (`approval.approvalPresent`, `approvalPresent`)
    const evaluated = new Set<string>();
    for (const c of fresh) {
        const name = c.source?.name ?? '';
        const parts = name.split('.');
        for (let i = 0; i < parts.length; i++) evaluated.add(rule(o.named(c.about), { ...c, source: { kind: c.source?.kind ?? 'note', name: parts.slice(i).join('.') } }));
        if (!name) evaluated.add(rule(o.named(c.about), c));
    }
    // a rule an instance can no longer decide: counted by instance in unreadable, for its class
    const undecided = new Set(unreadable.filter(u => u.instances !== undefined && u.entity).map(u => `${u.entity}\u0001${u.source.kind}\u0001${u.source.name ?? ''}`));
    return old.filter(c => {
        const k = o.named(c.about);
        if (o.deleted.has(k)) return false;
        if (evaluated.has(rule(k, c)) || o.replaced?.(c)) return false;
        if (o.touched.has(k) && undecided.has(`${classOfKey(k)}\u0001${c.source?.kind ?? ''}\u0001${c.source?.name ?? ''}`)) return false;
        // an instance an add brought in place of a $partial one: nothing said of the old one holds of it unread
        if (o.renewed?.has(k)) return false;
        const slots = o.changedSlots.get(k);
        if (!slots) return true;
        return c.path !== undefined && !slots.some(p => related(c.path!, p));
    });
}

/** The class of a key made by `keyOf`. */
export const classOfKey = (k: string) => k.split('\u0000')[1];

/**
 * The rest of the document after an edit: the step, `$text`, positions, same values, checks, cursor
 * (What an edit leaves behind). `patches` already holds the patch at `patchIndex`.
 */
export function finishEdit(generation: Generation, index: DomainIndex, edit: EditDone, patches: Patch[], patchIndex: number, evaluate: boolean): ApplyResult & { ok: true } {
    const log = generation.log ?? [];
    const step: GenerationStep = {
        step: log.length + 1,
        at: clockOf(generation),
        kind: 'edit',
        // a hand edit is a reader's step (Who added a step)
        origin: 'edit',
        patch: patchIndex,
        about: edit.target,
        ...(edit.parts.created ? { created: edit.parts.created } : {}),
        ...(edit.parts.removed ? { removed: edit.parts.removed } : {}),
        ...(edit.parts.changes ? { changes: edit.parts.changes } : {}),
    };
    const individuals = edit.individuals;
    const located = locateAll(individuals);
    const byKey = new Map(located.map(l => [keyOf(l.ind), l]));
    // a reference names an individual with or without its $context: resolved after the edit, else before it (a deleted one)
    const after = resolverOf(located);
    const before = resolverOf(locateAll(generation.individuals ?? []));
    const named = (r: { $ref?: string; id?: unknown; $context?: string }) => after(r) ?? before(r) ?? keyOf(r);

    // display texts and positions: entries the edit made untrue
    const scrub = [...edit.texts.map(x => ({ ...x, list: false })), ...edit.lists.map(x => ({ ...x, list: true }))];
    for (const s of scrub) {
        const l = byKey.get(s.owner);
        const text = l?.ind.$text as Record<string, string> | undefined;
        if (!l || !text) continue;
        // a set: the path, what lies under it, what it lies under; a list whose membership changed: the list and what lies under it
        const under = (p: string) => p === s.path || p.startsWith(`${s.path}[`) || p.startsWith(`${s.path}.`);
        const keep = Object.entries(text).filter(([p]) => !(s.list ? under(p) : related(p, s.path)));
        if (keep.length === Object.keys(text).length) continue;
        // the individual is in the copied root: the edit owns it
        if (keep.length) l.ind.$text = Object.fromEntries(keep);
        else delete l.ind.$text;
    }

    // same values: an entry about a deleted instance goes; a pair no longer the same value (`sameValue`) goes; so does one under a list whose membership changed
    const deleted = edit.deleted;
    const sameValues: GenerationSameValue[] = [];
    for (const sv of generation.sameValues ?? []) {
        const fk = named(sv.from);
        const tk = named(sv.to);
        if (deleted.has(fk) || deleted.has(tk)) continue;
        const from = byKey.get(fk)?.ind;
        const to = byKey.get(tk)?.ind;
        const pairs = sv.pairs.filter(([a, b]) => {
            if (edit.lists.some(x => (x.owner === fk && related(a, x.path) && a !== x.path) || (x.owner === tk && related(b, x.path) && b !== x.path))) return false;
            if (!from || !to) return true;
            const va = readPath(from, a);
            const vb = readPath(to, b);
            return va === undefined || vb === undefined ? true : sameValue(va, vb);
        });
        if (pairs.length) sameValues.push(pairs.length === sv.pairs.length ? sv : { ...sv, pairs });
    }

    // checks: those about a deleted instance go; those about the touched instances and the instances that read them are evaluated again
    const touched = new Set<string>([...edit.changed].filter(k => byKey.has(k)));
    for (const k of [...touched]) for (const t of byKey.get(k)!.trail) touched.add(keyOf(t.owner));
    const refs = referencesIn(individuals).map(r => ({ ...r, key: named(r.to) }));
    for (const r of refs) {
        if (touched.has(r.key) || deleted.has(r.key) || edit.changed.has(r.key)) touched.add(keyOf(r.from));
    }
    const about = [...touched].map(k => refOf(byKey.get(k)!.ind));
    const next: Generation = { ...generation, individuals, log: [...log, step], patches: patches as Generation['patches'] };
    const evaluated = evaluate && about.length ? evaluateChecks(next, index, { about }) : { checks: [], unreadable: [] };
    // an agreement reads every instance of its participants: its checks on the others are evaluated again too
    const agreed = evaluate ? agreementChecks(next, index, new Set([...edit.changed, ...deleted].map(classOfKey)), touched) : undefined;
    const fresh = [...evaluated.checks, ...(agreed?.checks ?? [])];
    // the slots the edit changed, by instance (the format's own members aside: no rule reads a label or a count)
    const changedSlots = new Map<string, string[]>();
    for (const c of edit.parts.changes ?? []) {
        if (c.path.startsWith('$')) continue;
        const k = named(c.target);
        changedSlots.set(k, [...(changedSlots.get(k) ?? []), c.path]);
    }
    const kept = survivingChecks(generation.checks ?? [], fresh, evaluated.unreadable, {
        named,
        touched,
        deleted,
        changedSlots,
        renewed: new Set((edit.parts.created ?? []).map(named)),
        // an agreement's checks on its other participants, evaluated again above
        replaced: c => !!agreed && c.source?.kind === 'agreement' && agreed.names.has(c.source.name ?? '') && agreed.readers.has(named(c.about)),
    });
    const checks = [...kept, ...fresh];
    if (checks.length) next.checks = checks;
    else delete next.checks;
    if (sameValues.length) next.sameValues = sameValues;
    else delete next.sameValues;
    // the cursor that stood on the last step follows it
    if (generation.view && typeof generation.view.cursor === 'number' && generation.view.cursor === log.length) next.view = { ...generation.view, cursor: log.length + 1 };

    const dangling: Dangling[] = deleted.size ? refs.filter(r => deleted.has(r.key) && !after(r.to)).map(r => ({ from: refOf(r.from), path: r.path, to: r.to })) : [];
    // what the page refreshes: the instances evaluated whole, then those whose agreement checks were
    const readers = agreed ? [...agreed.readers].map(k => refOf(byKey.get(k)!.ind)) : [];
    return { ok: true, generation: order(next), step, dangling, touched: [...about, ...readers] };
}


/**
 * The interpreter's state: the instances of a generation, held in the generation's individuals shape (owned
 * children inside their owner), read by the semantic core (`World`) and written by the steps, every write recorded
 * once per slot from its value before the step to its value after (R2.2). A step works on a copy: a rejected step
 * leaves the state as it was (R2.10). The copy is made on write: the individuals are shared with the generation the
 * state was made from until a step writes into an aggregate, which is then copied whole, so that a step costs what
 * it touches, not the size of the generation.
 */
import type { Individualish, World } from '../core/expr.js';
import { DomainIndex, lowerFirst, parseCardinality } from '../domain/index.js';
import type { ConstructModel } from '../domain/model.js';
import type { GenerationChange, GenerationIndividual, GenerationRef } from '../emit/generation.js';
import { ownedCollectionName } from '../edits/slots.js';
import { sourceOf, type SourceOf } from '../domain/sources.js';

export type Ind = GenerationIndividual;

/** What the index's maps offer: a `Map`, or a layer over another index's (`Layered`). */
interface MapLike<K, V> {
    get(k: K): V | undefined;
    has(k: K): boolean;
    set(k: K, v: V): unknown;
    delete(k: K): unknown;
    [Symbol.iterator](): IterableIterator<[K, V]>;
}

const GONE = Symbol('gone');
/** A layer is merged with the one below it while that one is at most this many times its size (`Layered.compacted`). */
const MERGE_RATIO = 4;

/**
 * A map as one layer over another, which it never changes: what the layer sets, and what it removes. An index made
 * from the last one built then costs what changed between their arrays, not a copy of every place: a replay builds
 * one per step (8 594 for the orders example). Iterated in the order a copied `Map` given the same sets and deletes
 * would give: a key set again after it was removed comes last.
 */
class Layered<K, V> implements MapLike<K, V> {
    private readonly own = new Map<K, V | typeof GONE>();
    private readonly moved = new Set<K>();
    private flat?: Map<K, V>;
    readonly depth: number;
    constructor(private readonly below: Map<K, V> | Layered<K, V>) {
        this.depth = below instanceof Layered ? below.depth + 1 : 1;
    }
    get(k: K): V | undefined {
        const v = this.own.get(k);
        if (v === GONE) return undefined;
        return v !== undefined ? v : this.below.get(k);
    }
    has(k: K): boolean {
        return this.get(k) !== undefined;
    }
    set(k: K, v: V): this {
        this.flat = undefined;
        if (this.own.get(k) === GONE) {
            this.own.delete(k);
            this.moved.add(k);
        }
        this.own.set(k, v);
        return this;
    }
    delete(k: K): boolean {
        this.flat = undefined;
        const had = this.has(k);
        if (this.below.has(k)) this.own.set(k, GONE);
        else this.own.delete(k);
        return had;
    }
    /** The whole map, as a `Map` given the same sets and deletes would hold it: one copy of the bottom, then each layer. */
    toMap(): Map<K, V> {
        if (this.flat) return this.flat;
        const layers: Layered<K, V>[] = [];
        let bottom: Map<K, V> | Layered<K, V> = this;
        while (bottom instanceof Layered && !bottom.flat) {
            layers.push(bottom);
            bottom = bottom.below;
        }
        const m = new Map(bottom instanceof Layered ? bottom.flat! : bottom);
        for (const l of layers.reverse()) {
            for (const [k, v] of l.own) {
                if (v === GONE) m.delete(k);
                else {
                    if (l.moved.has(k)) m.delete(k);
                    m.set(k, v);
                }
            }
        }
        return (this.flat = m);
    }
    [Symbol.iterator](): IterableIterator<[K, V]> {
        return this.toMap()[Symbol.iterator]();
    }
    /**
     * The same map in fewer layers, for the next layer to stand on. A layer is merged with the one below while that
     * one holds at most `MERGE_RATIO` times what was merged so far, their sets and deletes made again in their
     * order; down to the bottom map, it is copied once the layers come to a quarter of it. Each layer left is then
     * several times the size of those above it: a map of n keys stands in about log n layers, a read walks that
     * many, and a change is copied a bounded number of times however long the log (the merge of a log-structured
     * tree). The layers themselves are never changed: older indexes stand on them.
     */
    compacted(): Map<K, V> | Layered<K, V> {
        if (this.flat) return this.flat;
        const layers: Layered<K, V>[] = [this];
        let merged = this.own.size;
        let below: Map<K, V> | Layered<K, V> = this.below;
        while (below instanceof Layered && !below.flat && below.own.size <= MERGE_RATIO * merged) {
            layers.push(below);
            merged += below.own.size;
            below = below.below;
        }
        const base: Map<K, V> | Layered<K, V> = below instanceof Layered && below.flat ? below.flat : below;
        if (base instanceof Map && merged * 4 > base.size) return this.toMap();
        if (layers.length === 1) return this;
        const one = new Layered<K, V>(base);
        for (const l of layers.reverse()) {
            for (const [k, v] of l.own) {
                if (v === GONE) one.delete(k);
                else {
                    if (l.moved.has(k)) one.delete(k);
                    one.set(k, v);
                }
            }
        }
        return one;
    }
}

/** A layer over the map of an index built before (never changed after), its layers merged where they are of a size. */
function layerOver<K, V>(m: MapLike<K, V>): Layered<K, V> {
    if (m instanceof Layered) return new Layered(m.compacted());
    return new Layered(m as Map<K, V>);
}

/** An index of an array of individuals: the places, by identity, and the keys each root holds. */
interface BaseIndex {
    roots: readonly Ind[];
    places: MapLike<string, Place>;
    byIdentity: MapLike<string, Place[]>;
    subtree: MapLike<Ind, string[]>;
    /**
     * The places of an entity by what one of its slots holds, for each slot a rule looked instances up by (a
     * repository's `findBy<Field>`): built the first time a rule asks, then carried to the indexes made from this one
     * at the cost of what changed, so that a rule that looks a code up does not read every instance at every step.
     */
    byField?: Map<string, Map<string, MapLike<string, Place[]>>>;
}

/**
 * The keys a slot's value is found under: its JSON (two values are the same when they are equal) and its identity's
 * text (a reference, an instance and the identity itself name one instance). A value with no text of its own, a
 * value of several members, has only the first; null has none: nothing is looked up by it.
 */
export function fieldKeys(x: unknown): string[] {
    if (x === undefined || x === null) return [];
    const named = typeof x === 'object' && !Array.isArray(x) && ('$entity' in x || '$ref' in x);
    const text = idText(named ? ((x as Obj).$id ?? (x as Obj).id) : x);
    return text === '[object Object]' ? [`j${JSON.stringify(x)}`] : [`j${JSON.stringify(x)}`, `i${text}`];
}

function fieldAdd(b: Pick<BaseIndex, 'byField'>, p: Place): void {
    const fields = b.byField?.get(p.ind.$entity);
    if (!fields) return;
    for (const [field, map] of fields) {
        for (const k of fieldKeys((p.ind as Obj)[field])) {
            const list = map.get(k);
            map.set(k, list ? [...list, p] : [p]);
        }
    }
}

function fieldRemove(b: Pick<BaseIndex, 'byField'>, p: Place): void {
    const fields = b.byField?.get(p.ind.$entity);
    if (!fields) return;
    for (const [field, map] of fields) {
        for (const k of fieldKeys((p.ind as Obj)[field])) {
            const list = (map.get(k) ?? []).filter(x => x !== p);
            if (list.length) map.set(k, list);
            else map.delete(k);
        }
    }
}

/** The field indexes of an index made from another: a layer over each of them. */
function fieldLayers(from: BaseIndex): BaseIndex['byField'] {
    if (!from.byField) return undefined;
    return new Map([...from.byField].map(([entity, fields]) => [entity, new Map([...fields].map(([field, m]) => [field, layerOver(m)]))]));
}

/** The places of an entity by what a slot holds, in an index: built from its places the first time. */
function fieldIndexOf(b: BaseIndex, entity: string, field: string): MapLike<string, Place[]> {
    const fields = (b.byField ??= new Map()).get(entity) ?? new Map<string, MapLike<string, Place[]>>();
    b.byField.set(entity, fields);
    let map = fields.get(field);
    if (!map) {
        const built = new Map<string, Place[]>();
        for (const [, p] of b.places) {
            if (p.ind.$entity !== entity) continue;
            for (const k of fieldKeys((p.ind as Obj)[field])) {
                const list = built.get(k);
                if (list) list.push(p);
                else built.set(k, [p]);
            }
        }
        fields.set(field, (map = built));
    }
    return map;
}

/** The index of each array of individuals a state was made from (the arrays are never changed after). */
const baseIndexes = new WeakMap<readonly object[], BaseIndex>();
/**
 * How an array a state gave (`individuals()`) came from the index the state was made on: the roots it took out (a
 * root it copied to write, one it removed) and those it put in (its copies, its new roots). The next state made from
 * that array, the next step's, indexes it from that index at the cost of what changed (a log, step by step).
 */
const derivations = new WeakMap<readonly object[], { from: BaseIndex; removed: readonly Ind[]; added: readonly Ind[] }>();
/**
 * The last indexes built: the next array often shares most of its roots with one of them (the states of a log, one
 * by one; a replay builds the state before a step and the log's state after it in turn, two families of arrays).
 */
const lastBases: BaseIndex[] = [];
const KEPT_BASES = 3;

function placeInto(b: Pick<BaseIndex, 'places' | 'byIdentity' | 'byField'>, p: Place): string {
    const key = keyOf(p.ind);
    const old = b.places.get(key);
    b.places.set(key, p);
    if (b.byField) {
        if (old) fieldRemove(b, old);
        fieldAdd(b, p);
    }
    const k = identityKey(p.ind.$entity, p.ind.$id);
    const list = b.byIdentity.get(k);
    b.byIdentity.set(k, list ? [...(old ? list.filter(x => x !== old) : list), p] : [p]);
    return key;
}

/** The places of a root and of what it owns, placed, with their keys. */
function placeTree(b: Pick<BaseIndex, 'places' | 'byIdentity' | 'byField'>, root: Ind): string[] {
    const keys: string[] = [];
    const visit = (ind: Ind, owner?: Ind, slot?: string) => {
        keys.push(placeInto(b, { ind, owner, slot }));
        for (const k in ind) {
            const v = (ind as Record<string, unknown>)[k];
            if (!Array.isArray(v) || k.charCodeAt(0) === 36) continue;
            for (const x of v) if (x && typeof x === 'object' && '$entity' in (x as object) && '$id' in (x as object)) visit(x as Ind, ind, k);
        }
    };
    visit(root);
    return keys;
}

/** The index of an array of individuals: from the last one built when they share most roots, else from scratch. */
function baseIndexOf(individuals: readonly Ind[]): BaseIndex {
    const hit = baseIndexes.get(individuals);
    if (hit) return hit;
    let out: BaseIndex;
    // an array a state gave: its index is the state's, with what the state changed
    const d = derivations.get(individuals);
    if (d) {
        out = { roots: individuals, places: layerOver(d.from.places), byIdentity: layerOver(d.from.byIdentity), subtree: layerOver(d.from.subtree), byField: fieldLayers(d.from) };
        for (const r of d.removed) removeTree(out, r);
        for (const r of d.added) out.subtree.set(r, placeTree(out, r));
        baseIndexes.set(individuals, out);
        // the index stands on its own maps now: the array it came from is let go (kept, each array of a long log
        // would hold the one before it, and a log of n steps n arrays of its individuals)
        derivations.delete(individuals);
        return out;
    }
    const mine = new Set(individuals);
    // the recent index that shares the most roots
    let prev: BaseIndex | undefined;
    let shared = 0;
    for (const b of lastBases) {
        let n = 0;
        for (const r of b.roots) if (mine.has(r)) n++;
        if (n > shared) [prev, shared] = [b, n];
    }
    if (prev && shared * 2 > individuals.length) {
        out = { roots: individuals, places: layerOver(prev.places), byIdentity: layerOver(prev.byIdentity), subtree: layerOver(prev.subtree), byField: fieldLayers(prev) };
        for (const r of prev.roots) {
            if (mine.has(r)) continue;
            for (const key of out.subtree.get(r) ?? []) {
                const p = out.places.get(key);
                if (!p) continue;
                out.places.delete(key);
                fieldRemove(out, p);
                const k = identityKey(p.ind.$entity, p.ind.$id);
                const list = (out.byIdentity.get(k) ?? []).filter(x => x !== p);
                if (list.length) out.byIdentity.set(k, list);
                else out.byIdentity.delete(k);
            }
            out.subtree.delete(r);
        }
        const theirs = new Set(prev.roots);
        for (const r of individuals) if (!theirs.has(r)) out.subtree.set(r, placeTree(out, r));
    } else {
        out = { roots: individuals, places: new Map(), byIdentity: new Map(), subtree: new Map() };
        for (const r of individuals) out.subtree.set(r, placeTree(out, r));
    }
    baseIndexes.set(individuals, out);
    lastBases.unshift(out);
    if (lastBases.length > KEPT_BASES) lastBases.pop();
    return out;
}
/** Take a root's places out of an index: the keys it holds, by place and by identity. */
function removeTree(b: BaseIndex, root: Ind): void {
    for (const key of b.subtree.get(root) ?? []) {
        const p = b.places.get(key);
        if (!p) continue;
        b.places.delete(key);
        fieldRemove(b, p);
        const k = identityKey(p.ind.$entity, p.ind.$id);
        const list = (b.byIdentity.get(k) ?? []).filter(x => x !== p);
        if (list.length) b.byIdentity.set(k, list);
        else b.byIdentity.delete(k);
    }
    b.subtree.delete(root);
}

/**
 * One index carried through the successive states of a log, slot by slot (a timeline's roots, one slot per
 * instance of its own): `advance` re-indexes only the slots whose root changed since the last advance, so a sweep
 * over a whole log costs what its steps change, not the generation's size at every step (the agenda's, R6.8). The
 * index is the sweep's own and changes as it advances: a state made on it (`State.on`) is read before the next
 * advance, never kept, and the sweep goes forward only (a root changed in place would not be seen).
 */
export class BaseSweep {
    private slots: readonly (Ind | undefined)[] = [];
    private started = false;
    /** @internal */
    readonly index: BaseIndex = { roots: [], places: new Map(), byIdentity: new Map(), subtree: new Map() };

    /**
     * Move to the next state's slots. `changed`, when given, holds every slot that may differ from the last state's
     * (the timeline's `slotsTouched` of the steps between): only those are compared. The slots are kept as given,
     * never changed: give an array no one changes after (a timeline's `slotsAt`).
     */
    advance(slots: readonly (Ind | undefined)[], changed?: Iterable<number>): void {
        const added: Ind[] = [];
        const visit = (i: number) => {
            const was = this.slots[i];
            const now = slots[i];
            if (was === now) return;
            if (was) removeTree(this.index, was);
            if (now) added.push(now);
        };
        // every root that left first, then every one that came: an instance moved from one root to another stays placed
        if (changed && this.started) for (const i of changed) visit(i);
        else for (let i = 0; i < Math.max(slots.length, this.slots.length); i++) visit(i);
        for (const r of added) this.index.subtree.set(r, placeTree(this.index, r));
        this.slots = slots;
        this.started = true;
        this.rootsOf = undefined;
    }

    private rootsOf?: Ind[];
    /** The roots as they stand, made when a state first needs them. */
    roots(): readonly Ind[] {
        return (this.rootsOf ??= this.slots.filter((x): x is Ind => !!x));
    }
}

type Obj = Record<string, unknown>;

import { idText } from '../emit/instances.js';
export { idText };

/** An instance's key: its context (when the model has contexts), its entity, its identity. */
export const keyOf = (r: { $ref?: string; $entity?: string; id?: unknown; $id?: unknown; $context?: string }): string => `${r.$context ?? ''}\u0000${(r.$ref ?? r.$entity) as string}\u0000${idText(r.id ?? r.$id)}`;
const identityKey = (entity: string, id: unknown): string => `${entity}\u0000${idText(id)}`;
export const refOf = (i: Ind): GenerationRef => ({ $ref: i.$entity, id: i.$id, ...(i.$context !== undefined ? { $context: i.$context } : {}) });

/** Where an instance sits: a root of the individuals, or an element of an owner's collection. */
interface Place {
    ind: Ind;
    owner?: Ind;
    slot?: string;
}

export class State implements World {
    /** The roots, copied when the state first needs them (a write, an added or removed instance, the individuals). */
    get roots(): Ind[] {
        if (!this.rootsCopy) {
            const from = this.rootsFrom;
            this.rootsCopy = [...(typeof from === 'function' ? from() : from)];
        }
        return this.rootsCopy;
    }
    private rootsCopy?: Ind[];
    private readonly rootsFrom: readonly Ind[] | (() => readonly Ind[]);
    /**
     * The index: the base one of the array the state was made from, shared and never changed, under the state's own
     * places (those it wrote, created or removed); `gone` marks the base places it removed.
     */
    private base: Pick<BaseIndex, 'places' | 'byIdentity'> = { places: new Map(), byIdentity: new Map() };
    /** The index of the array the state was made from, when it was made from one: what `individuals()` derives from. */
    private readonly fromBase?: BaseIndex;
    /** The roots of that array the state took out: copied to be written, or removed. */
    private readonly replaced: Ind[] = [];
    private ownPlaces = new Map<string, Place>();
    private ownByIdentity = new Map<string, Place[]>();
    private gone = new Set<string>();

    private placeAt(key: string): Place | undefined {
        return this.ownPlaces.get(key) ?? (this.gone.has(key) ? undefined : this.base.places.get(key));
    }

    /** The places by entity and identity, whatever their context. */
    private identityPlaces(k: string): Place[] | undefined {
        return this.ownByIdentity.get(k) ?? this.base.byIdentity.get(k);
    }

    private allPlaces(): Place[] {
        const out: Place[] = [];
        for (const [k, p] of this.base.places) if (!this.ownPlaces.has(k) && !this.gone.has(k)) out.push(p);
        for (const p of this.ownPlaces.values()) out.push(p);
        return out;
    }
    /** The slots the step changed, by instance and path: the value before the step, and whether the instance is new. */
    private readonly before = new Map<string, Map<string, unknown>>();
    readonly created: GenerationRef[] = [];
    private readonly createdKeys = new Set<string>();
    readonly removed: Ind[] = [];

    /**
     * @param context the bounded context the step runs in: a reference without a context, and a population by its
     * entity's name, read that context's instances (R8.1).
     */
    constructor(
        readonly index: DomainIndex,
        individuals: readonly Ind[] | (() => readonly Ind[]),
        readonly context?: string,
        base?: BaseIndex,
    ) {
        this.rootsFrom = individuals;
        // the index of an array of individuals is built once, and copied by each state made from it
        if (base) this.base = base;
        else this.base = this.fromBase = baseIndexOf(typeof individuals === 'function' ? individuals() : individuals);
    }

    /** A state on a sweep's index, as it stands: read before the sweep advances again (`BaseSweep`). */
    static on(index: DomainIndex, sweep: BaseSweep, context?: string): State {
        return new State(index, () => sweep.roots(), context, sweep.index);
    }

    /** The roots this state copied, which it may write; every other individual is shared and read only. */
    private readonly owned = new Set<Ind>();

    /** The instance as this state may write it: its aggregate copied on the first write (copy on write). */
    private mutable(ind: Ind): Ind {
        const p = this.placeAt(keyOf(ind));
        if (!p) return ind;
        const root = this.rootOf(p.ind);
        if (this.owned.has(root)) return p.ind;
        const copy = structuredClone(root);
        const at = this.roots.indexOf(root);
        if (at >= 0) {
            this.roots[at] = copy;
            this.replaced.push(root);
        }
        this.owned.add(copy);
        this.place({ ind: copy });
        this.visitChildren(copy);
        return this.placeAt(keyOf(ind))?.ind ?? ind;
    }

    /** Index what an instance owns, after its collections were written whole (a replayed creation's). */
    indexChildren(ind: Ind): void {
        const p = this.placeAt(keyOf(ind));
        this.visitChildren(p?.ind ?? ind);
    }

    private visitChildren(ind: Ind): void {
        for (const [k, v] of Object.entries(ind)) {
            if (k.startsWith('$') || !Array.isArray(v)) continue;
            for (const x of v) {
                if (!x || typeof x !== 'object' || !('$entity' in (x as object)) || !('$id' in (x as object))) continue;
                this.place({ ind: x as Ind, owner: ind, slot: k });
                this.visitChildren(x as Ind);
            }
        }
    }

    /** Rebuild the index of places (after a structural change: an instance added or removed). */
    reindex(): void {
        this.base = { places: new Map(), byIdentity: new Map() };
        this.ownPlaces = new Map();
        this.ownByIdentity = new Map();
        this.gone = new Set();
        const visit = (ind: Ind, owner?: Ind, slot?: string) => {
            this.place({ ind, owner, slot });
            for (const k in ind) {
                const v = (ind as Obj)[k];
                if (!Array.isArray(v) || k.charCodeAt(0) === 36) continue;
                for (const x of v) if (x && typeof x === 'object' && '$entity' in (x as object) && '$id' in (x as object)) visit(x as Ind, ind, k);
            }
        };
        for (const r of this.roots) visit(r);
    }

    // --- World --------------------------------------------------------------

    private place(p: Place): void {
        // a list is never changed in place: a state's copy of its index shares them with the base
        const key = keyOf(p.ind);
        const old = this.placeAt(key);
        this.ownPlaces.set(key, p);
        this.gone.delete(key);
        const k = identityKey(p.ind.$entity, p.ind.$id);
        const list = this.identityPlaces(k);
        this.ownByIdentity.set(k, list ? [...(old ? list.filter(x => x !== old) : list), p] : [p]);
    }

    resolve(ref: { $ref: string; id: unknown; $context?: string }): Individualish | undefined {
        return this.get(ref);
    }

    /** The instances of an entity in the step's context (all of them when the state has none). */
    all(entity: string): Individualish[] {
        // a synchronous view's instances are its source's, read as they stand (R8.5)
        const sync = this.synchronousView(entity, this.context);
        if (sync) return this.allPlaces().filter(p => p.ind.$entity === sync.src.entity.name && (p.ind.$context === undefined || p.ind.$context === sync.src.context)).map(p => this.viewOf(sync, p.ind));
        return this.allPlaces().filter(p => p.ind.$entity === entity && this.inContext(p.ind)).map(p => p.ind);
    }

    /**
     * A read-only entity synced by synchronous query (R8.5): it has no local copy, so reading one of its instances reads
     * its source's instance in this state, within the same step; undefined for any other entity.
     */
    /**
     * The instances of an entity whose slot holds a value (a repository's `findBy<Field>`, R3.9): what `all(entity)`
     * gives, kept where `same` says so, in that order. Through the index of the slot when the state stands on the
     * index of an array of individuals; one instance at most is answered from it, several are read in `all`'s order.
     */
    findBy(entity: string, field: string, value: unknown, same: (x: unknown) => boolean): Individualish[] {
        const holds = (i: Individualish) => {
            const x = (i as Obj)[field];
            return x !== undefined && same(x);
        };
        const scan = () => this.all(entity).filter(holds);
        const b = this.fromBase;
        const keys = fieldKeys(value);
        // a sweep's index changes under the state; a view's instances are its source's; an identity of several members has no text
        if (!b || this.base !== b || keys.length < 2 || this.synchronousView(entity, this.context)) return scan();
        const map = fieldIndexOf(b, entity, field);
        const seen = new Set<Place>();
        const out: Individualish[] = [];
        for (const k of keys) {
            for (const p of map.get(k) ?? []) {
                if (seen.has(p)) continue;
                seen.add(p);
                const key = keyOf(p.ind);
                if (this.ownPlaces.has(key) || this.gone.has(key) || !this.inContext(p.ind)) continue;
                if (holds(p.ind)) out.push(p.ind);
            }
        }
        for (const p of this.ownPlaces.values()) if (p.ind.$entity === entity && this.inContext(p.ind) && holds(p.ind)) out.push(p.ind);
        return out.length > 1 ? scan() : out;
    }

    private synchronousView(entity: string, context: string | undefined): { ro: ConstructModel; src: SourceOf; context?: string } | undefined {
        const key = `${context ?? ''}\u0000${entity}`;
        if (this.syncViews.has(key)) return this.syncViews.get(key);
        const ro = this.index.inContext(context, entity) ?? (context === undefined ? undefined : this.index.inContext(undefined, entity));
        let out: { ro: ConstructModel; src: SourceOf; context?: string } | undefined;
        if (ro?.kind === 'read-only-entity' && (ro as { syncedVia?: string }).syncedVia === 'synchronous-query') {
            const src = sourceOf(this.index, ro);
            const own = this.index.contextOf(ro);
            if (src) out = { ro, src, ...(own !== undefined ? { context: own } : {}) };
        }
        this.syncViews.set(key, out);
        return out;
    }
    private readonly syncViews = new Map<string, { ro: ConstructModel; src: SourceOf; context?: string } | undefined>();

    /** The view's instance of a source instance: each slot through the source's field the map names, else the one of the same name (R8.4). */
    private viewOf(sync: { ro: ConstructModel; src: SourceOf; context?: string }, source: Ind): Ind {
        const view: Record<string, unknown> = { $entity: sync.ro.name, $id: source.$id, ...(sync.context !== undefined ? { $context: sync.context } : {}) };
        for (const slot of [...(sync.ro.fields ?? []).map(f => f.name), ...(sync.ro.references ?? []).map(r => r.name)]) {
            if (slot === sync.ro.identity?.name) continue;
            const field = sync.src.fieldOf(slot);
            view[slot] = field ? field.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), source) ?? null : null;
        }
        return view as Ind;
    }

    /** An entity's instances in every context, or in one: what a stub's state view lists (R11.3), whatever the state's context. */
    allAcross(entity: string, context?: string): Individualish[] {
        return this.allPlaces().filter(p => p.ind.$entity === entity && (context === undefined || p.ind.$context === undefined || p.ind.$context === context)).map(p => p.ind);
    }

    private inContext(ind: Ind): boolean {
        return this.context === undefined || ind.$context === undefined || ind.$context === this.context;
    }

    stateOf(ind: Individualish): string | undefined {
        const c = this.index.inContext(ind.$context as string | undefined, String(ind.$entity)) ?? this.index.entities.get(String(ind.$entity));
        const sm = c?.stateMachines?.[0];
        return c && sm ? this.stateIn(c, sm.name, ind as Ind) : undefined;
    }

    // --- reading ------------------------------------------------------------

    /** An instance by reference: its context's when it names one, else the step's context's first. */
    get(ref: { $ref?: string; $entity?: string; id?: unknown; $id?: unknown; $context?: string }): Ind | undefined {
        const entity = (ref.$ref ?? ref.$entity) as string;
        const id = ref.id ?? ref.$id;
        // a synchronous view reads its source's instance as it stands now (R8.5): the step's own writes included
        const sync = this.synchronousView(entity, ref.$context ?? this.context);
        if (sync) {
            const source = this.get({ $ref: sync.src.entity.name, id, $context: sync.src.context });
            return source ? this.viewOf(sync, source) : undefined;
        }
        // an identity written as a number or as its text
        const ids = [id, typeof id === 'string' && /^-?\d+$/.test(id) ? Number(id) : typeof id === 'number' ? String(id) : undefined].filter(x => x !== undefined);
        for (const x of ids) {
            const list = this.identityPlaces(identityKey(entity, x));
            if (!list?.length) continue;
            const ctx = ref.$context ?? this.context;
            const hit = list.find(p => p.ind.$context === ctx) ?? (ref.$context === undefined ? (list.find(p => p.ind.$context === undefined) ?? list[0]) : list.find(p => p.ind.$context === undefined));
            if (hit) return hit.ind;
        }
        return undefined;
    }

    ownerOf(ind: Ind): Ind | undefined {
        return this.placeAt(keyOf(ind))?.owner;
    }

    /** The aggregate root that holds an instance (itself when it is a root). */
    rootOf(ind: Ind): Ind {
        let cur = ind;
        for (let owner = this.ownerOf(cur); owner; owner = this.ownerOf(cur)) cur = owner;
        return cur;
    }

    /** The state of an instance in a machine: its state field, else the slot `$state.<Machine>` (R1.4). */
    stateIn(c: ConstructModel, machine: string, ind: Ind): string | undefined {
        const sm = (c.stateMachines ?? []).find(m => m.name === machine);
        if (!sm) return undefined;
        const b = this.index.stateBinding(c, sm);
        // without a state field: what a transition of this run wrote (`$state`, a member a machine), else the slot the
        // log's last transition gave the instance before the step (`$state.<Machine>`)
        const v = b ? ind[b.field.name] : (((ind as Obj).$state as Obj | undefined)?.[machine] ?? (ind as Obj)[`$state.${machine}`]);
        if (v === null || v === undefined) return undefined;
        if (!b) return String(v);
        const hit = Object.entries(b.literalOf).find(([, l]) => l === String(v));
        return hit ? hit[0] : String(v);
    }

    /** Write a machine's state: its state field holds the state's literal, else `$state.<Machine>`. */
    setState(c: ConstructModel, machine: string, ind: Ind, state: string): void {
        const sm = (c.stateMachines ?? []).find(m => m.name === machine)!;
        const b = this.index.stateBinding(c, sm);
        if (b) this.write(ind, b.field.name, b.literalOf[state] ?? state);
        else this.write(ind, `$state.${machine}`, state);
    }

    // --- writing ------------------------------------------------------------

    /** Write one slot (a dotted path for a member of a value), recording its value before the step once. */
    write(target: Ind, path: string, value: unknown): void {
        const ind = this.mutable(target);
        const k = keyOf(ind);
        let rec = this.before.get(k);
        if (!rec) this.before.set(k, (rec = new Map()));
        const segs = path.split('.');
        if (!rec.has(path)) rec.set(path, structuredClone(readPath(ind, segs)));
        let cur = ind as Obj;
        for (const s of segs.slice(0, -1)) {
            if (!cur[s] || typeof cur[s] !== 'object') cur[s] = {};
            cur = cur[s] as Obj;
        }
        cur[segs[segs.length - 1]] = value;
    }

    /** A new instance of `entity`: a root, or an element of `owner`'s collection of it (R3.5). */
    create(entity: string, id: unknown, owner?: Ind, context?: string): Ind {
        const ind = { $entity: entity, $id: id, ...(context ? { $context: context } : {}) } as Ind;
        if (owner) owner = this.mutable(owner);
        else this.owned.add(ind);
        if (owner) {
            const slot = this.collectionOf(owner, entity);
            const list = (owner as Obj)[slot];
            if (Array.isArray(list)) list.push(ind);
            else this.write(owner, slot, [ind]);
        } else this.roots.push(ind);
        const ref = refOf(ind);
        this.created.push(ref);
        this.createdKeys.add(keyOf(ref));
        this.place({ ind, owner, slot: owner ? this.collectionOf(owner, entity) : undefined });
        return ind;
    }

    isCreated(ind: { $entity?: string; $ref?: string; $id?: unknown; id?: unknown }): boolean {
        return this.createdKeys.has(keyOf(ind));
    }

    /** The collection of `owner` that holds its children of class `child`: a reference to it, else its derived name. */
    collectionOf(owner: Ind, child: string): string {
        const c = this.index.inContext(owner.$context, owner.$entity) ?? this.index.rowSource(owner.$entity)!;
        const ref = (c.references ?? []).find(r => r.target === child && !parseCardinality(r.cardinality).single);
        return ref?.name ?? ownedCollectionName(this.index, c, child);
    }

    /** Remove an instance and what it owns (a repository's `remove`). */
    remove(ind: Ind): void {
        const p = this.placeAt(keyOf(ind));
        if (!p) return;
        this.removed.push(structuredClone(p.ind));
        if (p.owner && p.slot) {
            // the owner as this state may write it, and its list as copied with it
            const owner = this.mutable(p.owner);
            const list = ((owner as Obj)[p.slot] as Ind[]).filter(x => keyOf(x) !== keyOf(ind));
            this.write(owner, p.slot, list);
        } else {
            this.roots.splice(this.roots.indexOf(p.ind), 1);
            if (!this.owned.has(p.ind)) this.replaced.push(p.ind);
        }
        this.unplace(p.ind);
    }

    /**
     * Take a child out of the collection of its owner, which is given: the children of two owners may share an
     * identity (an enrollment is named by its learner in each session), so the index alone does not say whose it is.
     */
    removeChild(owner: Ind, slot: string, child: Ind): void {
        const o = this.mutable(owner);
        const key = keyOf(child);
        const list = (((o as Obj)[slot] as Ind[] | undefined) ?? []);
        const gone = list.find(x => x && typeof x === 'object' && '$entity' in x && keyOf(x) === key);
        if (!gone) return;
        this.removed.push(structuredClone(gone));
        this.write(o, slot, list.filter(x => x !== gone));
        if (this.placeAt(key)?.ind === gone) this.unplace(gone);
    }

    /**
     * Take an instance and what it owns out of the index, at the cost of what it holds (a removal used to reindex the
     * whole state, so a refresh that removes many copies cost their number times the generation's size).
     */
    private unplace(ind: Ind): void {
        const visit = (x: Ind) => {
            const key = keyOf(x);
            if (this.placeAt(key)) {
                this.ownPlaces.delete(key);
                if (this.base.places.has(key)) this.gone.add(key);
                const k = identityKey(x.$entity, x.$id);
                const list = (this.identityPlaces(k) ?? []).filter(y => keyOf(y.ind) !== key);
                this.ownByIdentity.set(k, list);
            }
            for (const f in x) {
                const v = (x as Obj)[f];
                if (!Array.isArray(v) || f.charCodeAt(0) === 36) continue;
                for (const c of v) if (c && typeof c === 'object' && '$entity' in (c as object) && '$id' in (c as object)) visit(c as Ind);
            }
        };
        visit(ind);
    }

    /** The changes of the step: one per slot, from its value before to its value after; none for a slot that came back. */
    changes(): GenerationChange[] {
        const out: GenerationChange[] = [];
        for (const [k, rec] of this.before) {
            const ind = this.placeAt(k)?.ind;
            if (!ind) continue;
            const created = this.createdKeys.has(k);
            for (const [path, from] of rec) {
                const to = readPath(ind, path.split('.'));
                if (!created && JSON.stringify(from) === JSON.stringify(to)) continue;
                // a child entity's list on its owner is the child's own creation: not a change of the owner's slot
                if (Array.isArray(to) && to.some(x => x && typeof x === 'object' && '$entity' in (x as object))) continue;
                out.push({ target: refOf(ind), path, ...(created ? {} : { from: from === undefined ? null : from }), to: to === undefined ? null : to } as GenerationChange);
            }
        }
        return out;
    }

    /** The instances the step created or changed, with their aggregate roots (R5.1). */
    affected(): Ind[] {
        const out = new Map<string, Ind>();
        for (const k of [...this.before.keys(), ...this.createdKeys]) {
            const ind = this.placeAt(k)?.ind;
            if (!ind) continue;
            out.set(keyOf(ind), ind);
            const root = this.rootOf(ind);
            out.set(keyOf(root), root);
        }
        return [...out.values()];
    }

    /**
     * The roots this state copied or made, in the order the roots hold them. A step owns a few: each is looked up
     * where it stands (a new root at the end, a copy where its original was) rather than every root asked.
     */
    private ownedRoots(roots: readonly Ind[]): Ind[] {
        if (this.owned.size > 64) return roots.filter(r => this.owned.has(r));
        const at: [number, Ind][] = [];
        for (const r of this.owned) {
            const i = roots.lastIndexOf(r);
            if (i >= 0) at.push([i, r]);
        }
        return at.sort((a, b) => a[0] - b[0]).map(x => x[1]);
    }

    /** The individuals as the generation holds them (a new array: the state may still change its own). */
    individuals(): Ind[] {
        const out = [...this.roots];
        if (this.fromBase) derivations.set(out, { from: this.fromBase, removed: [...this.replaced], added: this.ownedRoots(out) });
        return out;
    }
}

export function readPath(o: unknown, segs: readonly string[]): unknown {
    let cur = o;
    for (const s of segs) {
        if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
        cur = (cur as Obj)[s];
    }
    return cur;
}

export { lowerFirst };

/**
 * A duplicate (GENERATION-METAMODEL.md, Patch, add): an `add` whose value copies an instance under new
 * identities, its own and those of the individuals it owns. A reference from the copy to the original, or
 * to an individual the original owns, points at their copies; every other reference is kept.
 *
 *   duplicatePatch(generation, ref, { newId }) → the `add` patch, or why not
 *
 * The copies keep the original's `$text` and lose its `$label`: a label that tells the copy from the original
 * is the caller's to give (set `patch.value.$label` before applying), or none. The patch is applied like any
 * other (`applyPatch`). An owned instance is duplicated into its owner's collection (an `add` with path); one of
 * its own becomes a new instance of its own.
 */
import { idText } from '../emit/instances.js';
import type { Generation, GenerationIndividual, GenerationRef } from '../emit/generation.js';
import { findAll, keyOf, locateAll, resolverOf, type Patch } from './apply.js';

type Ind = GenerationIndividual;

export interface DuplicateOptions {
    /** The new identity for an individual of `entity` that had `id`; `taken` holds the identities already used in that class. Default: a fresh uuid for a uuid, the next integer for an integer, `<id>-copy` otherwise. */
    newId?: (entity: string, id: string | number, taken: Set<string>) => string | number;
    at?: string;
    by?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function defaultId(id: string | number, taken: Set<string>): string | number {
    if (typeof id === 'number') {
        let n = Math.max(id, ...[...taken].map(Number).filter(Number.isFinite)) + 1;
        while (taken.has(String(n))) n++;
        return n;
    }
    if (UUID.test(id) && globalThis.crypto?.randomUUID) {
        let u = globalThis.crypto.randomUUID();
        while (taken.has(u)) u = globalThis.crypto.randomUUID();
        return u;
    }
    let k = 1;
    let candidate = `${id}-copy`;
    while (taken.has(candidate)) candidate = `${id}-copy-${++k}`;
    return candidate;
}

export function duplicatePatch(generation: Pick<Generation, 'individuals'>, ref: GenerationRef, options: DuplicateOptions = {}): { ok: true; patch: Patch } | { ok: false; reason: string } {
    const located = locateAll(generation.individuals ?? []);
    const found = findAll(located, ref);
    if (found.length !== 1) return { ok: false, reason: found.length ? `${ref.$ref}:${idText(ref.id)} names ${found.length} instances: give its $context` : `${ref.$ref}:${idText(ref.id)} is not among the individuals` };
    const original = found[0];
    const copy = JSON.parse(JSON.stringify(original.ind)) as Ind;
    // the identities of each class and context in use, the copies' included
    const taken = new Map<string, Set<string>>();
    const classKey = (i: { $entity?: string; $ref?: string; $context?: string }) => `${i.$context ?? ''}\u0000${i.$entity ?? i.$ref}`;
    for (const l of located) {
        const k = classKey(l.ind);
        if (!taken.has(k)) taken.set(k, new Set());
        taken.get(k)!.add(idText(l.ind.$id));
    }
    const renamed = new Map<string, string | number>();
    for (const l of locateAll([copy])) {
        // a duplicate keeps the original's display texts, not its label: telling the copy apart is its caller's to do (Patch, add)
        delete l.ind.$label;
        const k = classKey(l.ind);
        const set = taken.get(k) ?? new Set<string>();
        taken.set(k, set);
        const id = options.newId ? options.newId(l.ind.$entity, l.ind.$id, set) : defaultId(l.ind.$id, set);
        set.add(idText(id));
        renamed.set(keyOf(l.ind), id);
        l.ind.$id = id;
    }
    // references to the original, or to what it owns, follow the copies, with or without their $context
    const resolve = resolverOf(locateAll([original.ind]));
    const follow = (v: unknown): void => {
        if (Array.isArray(v)) v.forEach(follow);
        else if (v && typeof v === 'object') {
            const o = v as Record<string, unknown>;
            if (typeof o.$ref === 'string' && 'id' in o) {
                const k = resolve(o as unknown as GenerationRef);
                const to = k !== undefined ? renamed.get(k) : undefined;
                if (to !== undefined) o.id = to;
                return;
            }
            for (const [k, x] of Object.entries(o)) if (!k.startsWith('$') || k === '$text') follow(x);
        }
    };
    follow(copy);
    const owner = original.trail[original.trail.length - 1];
    const extras = { ...(options.at ? { at: options.at } : {}), ...(options.by ? { by: options.by } : {}) };
    if (owner) {
        const target: GenerationRef = { $ref: owner.owner.$entity, id: owner.owner.$id, ...(owner.owner.$context !== undefined ? { $context: owner.owner.$context } : {}) };
        return { ok: true, patch: { op: 'add', target, path: owner.slot, value: copy, ...extras } };
    }
    const target: GenerationRef = { $ref: copy.$entity, id: copy.$id, ...(copy.$context !== undefined ? { $context: copy.$context } : {}) };
    return { ok: true, patch: { op: 'add', target, value: copy, ...extras } };
}

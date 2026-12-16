/**
 * Which individual a reference names (GENERATION-METAMODEL.md, Individual, `$context`): a reference and an
 * individual name the same instance when their entity and identity are equal and their `$context` are equal or
 * one of them is left out. Every place synthy compares a reference with an individual goes through here: the
 * evaluator following a reference, the target of a patch, the references a deletion leaves dangling, the
 * re-pointing of a duplicate, the history and checks `synthesis show` gathers.
 */

/**
 * An identity as text: a value of a value type of one member is its compact text, that member's value, so that
 * `{ "code": "C-1042" }` and `"C-1042"` name one instance (GENERATION-METAMODEL.md, Individual).
 */
export function idText(id: unknown): string {
    if (id && typeof id === 'object' && !Array.isArray(id)) {
        const own = Object.keys(id).filter(k => !k.startsWith('$'));
        if (own.length === 1) return String((id as Record<string, unknown>)[own[0]]);
    }
    return String(id);
}

export interface RefLike {
    $ref: string;
    id: unknown;
    $context?: string;
}

export interface IndividualLike {
    $entity: string;
    $id: unknown;
    $context?: string;
}

/** Do the reference and the individual name the same instance? */
export function namesInstance(ref: RefLike, ind: IndividualLike): boolean {
    return ind.$entity === ref.$ref && idText(ind.$id) === idText(ref.id) && (ref.$context === undefined || ind.$context === undefined || ind.$context === ref.$context);
}

/** Individuals looked up by reference, under that rule. */
export class InstanceLookup<T extends IndividualLike> {
    private readonly byIdentity = new Map<string, T[]>();

    constructor(items: Iterable<T>) {
        for (const x of items) {
            const k = `${x.$entity}\u0000${idText(x.$id)}`;
            const list = this.byIdentity.get(k);
            if (list) list.push(x);
            else this.byIdentity.set(k, [x]);
        }
    }

    /** Every individual the reference names. */
    all(ref: RefLike): T[] {
        return (this.byIdentity.get(`${ref.$ref}\u0000${idText(ref.id)}`) ?? []).filter(x => namesInstance(ref, x));
    }

    /** The individual the reference names: the one of its very `$context` when there is one, else the only one; undefined when none, or several. */
    one(ref: RefLike): T | undefined {
        const all = this.all(ref);
        if (all.length <= 1) return all[0];
        const exact = all.filter(x => (x.$context ?? '') === (ref.$context ?? ''));
        return exact.length === 1 ? exact[0] : undefined;
    }
}


/**
 * Do two values hold the same value (GENERATION-METAMODEL.md, Same value)? Equal as JSON values, two numbers at their
 * written precision (half a millionth or less apart); and two scalars of different kinds when they are written the
 * same, text for text (`214` and `"214"`, `true` and `"true"`; not `110` and `"110.00"`, nor `214.0000001` and
 * `"214"`): a copy across systems often changes the kind of a value. Objects member by member, whatever their
 * order; lists element by element.
 */
export function sameValue(a: unknown, b: unknown): boolean {
    if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null);
    if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 5e-7 + 1e-12;
    const scalar = (v: unknown) => typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean';
    if (scalar(a) && scalar(b)) {
        if (typeof a === typeof b) return a === b;
        // written the same: the text of the one is the text of the other, no tolerance across kinds
        return String(a) === String(b);
    }
    if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
    if (typeof a === 'object' && typeof b === 'object') {
        const x = a as Record<string, unknown>;
        const y = b as Record<string, unknown>;
        const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
        return [...keys].every(k => k in x && k in y && sameValue(x[k], y[k]));
    }
    return false;
}

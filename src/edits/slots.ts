/**
 * The slots of a class, described for an editor, and the one reading of "the structure" that
 * applying a patch also follows (GENERATION-METAMODEL.md, Patch, "When a patch applies").
 *
 *   describeSlots(domain, 'Order') → [{ path: 'status', kind: 'enum', enum: { name, members }, … }, …]
 *   fits(description, value)       → undefined when the value fits the slot, else why it does not
 *
 * A description says what an editor offers (the kind of value, its members, the classes a
 * reference accepts, whether the slot is a list), what it must refuse (`fits`: the structure, the
 * same test `applyPatch` makes), and the rules it may show while typing (`rules`: bounds, lengths,
 * pattern). A value that breaks a rule fits: the patch applies, and the check fails.
 */
import { DomainIndex, lowerFirst, parseCardinality, type TypeInfo } from '../domain/index.js';
import type { ConstructModel, DomainModel, FieldModel } from '../domain/model.js';

export type SlotKind = 'text' | 'integer' | 'decimal' | 'boolean' | 'date' | 'instant' | 'time' | 'duration' | 'enum' | 'value' | 'reference' | 'owned' | 'list' | 'unknown';

/** The operations of a patch that reach a slot. */
export type SlotEdit = 'set' | 'relink' | 'add' | 'remove';

export interface SlotDescription {
    /** The slot path from the instance: `status`, `totalAmount.amount`; `[]` for any position (`lines[]`, `lines[].quantity`, `tags[]`). */
    path: string;
    /** The slot's own name (`amount`). `$label` and `$description` are described too, as texts. */
    name: string;
    kind: SlotKind;
    /** The type as the model writes it (`Money`, `list<string>`, `OrderStatus`, `uuid`). */
    type: string;
    /** Whether `null` is a value the model allows; a list is never null (`[]` empties it). */
    optional: boolean;
    /** The identity: shown, never edited. */
    identity?: true;
    /** `value`: its members, described the same way. */
    members?: SlotDescription[];
    /** `enum`: the enum and its members, by name (what the document writes). */
    enum?: { name: string; members: string[] };
    /**
     * `reference`: the classes it accepts, whether it takes several, its cardinality (`max` absent: unbounded). A
     * reference to a read-only entity also accepts every class of the bounded context it is sourced from
     * (`sourcedFrom`): a generation may point straight at the source of truth.
     */
    reference?: { accepts: string[]; several: boolean; min: number; max?: number; sourcedFrom?: string };
    /** `owned`: what the collection holds, a child entity (individuals) or a value type (plain objects), its cardinality; `element` describes a value. */
    owned?: { holds: string; of: 'entity' | 'value'; min: number; max?: number; element?: SlotDescription };
    /** `list`: a list (or a set, written as a list) of plain values. */
    list?: { element: SlotDescription; set: boolean };
    /** Rules an editor may show while typing; breaking one is allowed (the check fails), unlike the structure. */
    rules?: { min?: number; max?: number; minLength?: number; maxLength?: number; pattern?: string; unique?: boolean };
    /** The patch operations that reach this slot; none for the identity. */
    edit: SlotEdit[];
    /**
     * An element no patch reaches by its own path, and how an editor changes it instead: an element of a list of
     * references by a `relink` of the whole list (`path`, `op`); an owned individual as a target of its own (`asTarget`).
     */
    editedBy?: { path: string; op: SlotEdit } | { asTarget: true };
}

/**
 * The fields of a command (or an event), described as a form needs them, in the model's order, its identity first:
 * the same descriptions as a class's slots (kind, type, optional, enum members, a value's members, the classes a
 * reference accepts, the rules an editor may show).
 */
export function describeFields(domain: DomainModel | DomainIndex, name: string): SlotDescription[] {
    const index = domain instanceof DomainIndex ? domain : new DomainIndex(domain);
    const c = index.commands.get(name) ?? index.events.get(name);
    if (!c) throw new Error(`the model declares no command or event ${name}`);
    const out: SlotDescription[] = [];
    if (c.identity) out.push({ ...scalar(index, c.identity.type, c.identity.name, c.identity.name, false), identity: true, edit: [] });
    out.push(...slotsOf(index, c, '', false));
    return out;
}

/**
 * The slots of a class (an entity, an aggregate, a read-only entity, a value type), in the model's order. Given
 * the individual, a collection of child entities it holds under a name the model does not declare (the author of
 * a story may choose it) is described under that name, recognised by what it holds (`childCollections`).
 */
export function describeSlots(domain: DomainModel | DomainIndex, entity: string, individual?: Record<string, unknown>): SlotDescription[] {
    const index = domain instanceof DomainIndex ? domain : new DomainIndex(domain);
    const c = index.rowSource(entity);
    if (!c) throw new Error(`the model declares no class ${entity}`);
    const base = slotsOf(index, c, '', c.kind !== 'value');
    if (!individual || c.kind === 'value') return base;
    const held = childCollections(index, entity, individual);
    if (!held.size) return base;
    const out = base.slice();
    for (const [name, child] of held) {
        if (out.some(d => d.name === name)) continue;
        const slot: SlotDescription = { path: name, name, kind: 'owned', type: `list<${child}>`, optional: false, owned: { holds: child, of: 'entity', min: 0 }, edit: ['add'] };
        // the name a generator would give it, when the individual does not hold that name, gives way to the individual's
        const k = out.findIndex(d => d.kind === 'owned' && d.owned?.of === 'entity' && d.owned.holds === child && !(d.name in individual) && !declaresSlot(c, d.name));
        if (k >= 0) out[k] = slot;
        else out.push(slot);
    }
    return out;
}

/**
 * The description of one slot path of a class (`lines[2].quantity`, `tags[1]`, `$label`, `championnats[1]`), or
 * undefined when the class declares nothing there. With the individual, a collection it names its own way is
 * recognised by what it holds (`designations[1]`). An element of a list of references, and an owned individual,
 * are described with `editedBy`: no patch reaches them by their path.
 */
export function describePath(domain: DomainModel | DomainIndex, entity: string, path: string, individual?: Record<string, unknown>): SlotDescription | undefined {
    const index = domain instanceof DomainIndex ? domain : new DomainIndex(domain);
    const segs = parseSlotPath(path);
    if (!segs) return undefined;
    let slots = describeSlots(index, entity, individual);
    let desc: SlotDescription | undefined;
    let at = '';
    for (const [k, s] of segs.entries()) {
        desc = slots.find(d => d.name === s.name);
        if (!desc) return undefined;
        at = at ? `${at}.${s.name}` : s.name;
        if (s.index !== undefined) {
            const list = desc;
            if (list.kind === 'reference' && list.reference!.several) {
                desc = { path: `${list.path}[]`, name: `${list.name}[]`, kind: 'reference', type: list.reference!.accepts[0], optional: false, reference: { ...list.reference!, several: false, min: 1, max: 1 }, edit: [], editedBy: { path: at, op: 'relink' } };
            } else if (list.kind === 'owned' && list.owned!.of === 'entity') {
                desc = { path: `${list.path}[]`, name: `${list.name}[]`, kind: 'owned', type: list.owned!.holds, optional: false, owned: { holds: list.owned!.holds, of: 'entity', min: 1, max: 1 }, edit: [], editedBy: { asTarget: true } };
            } else {
                const el = elementOf(list);
                if (!el) return undefined;
                desc = el;
            }
            at = `${at}[${s.index}]`;
        }
        if (k < segs.length - 1) {
            if (desc.editedBy || !desc.members) return undefined; // a path never leaves its instance nor enters an owned one
            slots = desc.members;
        }
    }
    return desc;
}

function declaresSlot(c: ConstructModel, name: string): boolean {
    return (c.fields ?? []).some(f => f.name === name) || (c.references ?? []).some(r => r.name === name);
}

const isIndividual = (v: unknown): v is { $entity: string; $id: string | number } => isPlain(v) && typeof v.$entity === 'string' && (typeof v.$id === 'string' || typeof v.$id === 'number');

/**
 * The collections of child entities an individual holds under names its class does not declare, each with the
 * child it holds (GENERATION-METAMODEL.md, Individual: a reader recognises such a collection by what it holds,
 * not by its name). A list of individuals of one child entity the class declares holds that child. An empty list
 * holds the one child no other slot holds, when there is one, else the child its name starts with.
 */
export function childCollections(domain: DomainModel | DomainIndex, entity: string, individual: Record<string, unknown>): Map<string, string> {
    const index = domain instanceof DomainIndex ? domain : new DomainIndex(domain);
    const out = new Map<string, string>();
    const c = index.rowSource(entity);
    const children = (c?.entities ?? []).filter(x => index.entities.has(x));
    if (!c || !children.length) return out;
    const empty: string[] = [];
    for (const [k, v] of Object.entries(individual)) {
        if (k.startsWith('$') || !Array.isArray(v) || declaresSlot(c, k) || k === c.identity?.name) continue;
        if (!v.length) {
            empty.push(k);
            continue;
        }
        if (!v.every(isIndividual)) continue;
        const holds = v[0].$entity;
        if (children.includes(holds) && v.every(x => x.$entity === holds)) out.set(k, holds);
    }
    if (empty.length) {
        // the children a slot holds already: a declared collection, a list recognised above
        const named = new Set<string>([...out.values()]);
        for (const d of slotsOf(index, c, '', true)) if (d.owned?.of === 'entity' && declaresSlot(c, d.name)) named.add(d.owned.holds);
        for (const [k, v] of Object.entries(individual)) if (Array.isArray(v) && v.length && v.every(isIndividual) && children.includes(v[0].$entity)) named.add(v[0].$entity);
        const left = children.filter(x => !named.has(x));
        for (const k of empty) {
            const byName = left.filter(x => k.toLowerCase().startsWith(lowerFirst(x).toLowerCase()) || sameWords(k, x));
            const child = left.length === 1 ? left[0] : byName.length === 1 ? byName[0] : undefined;
            if (child && ![...out.values()].includes(child)) out.set(k, child);
        }
    }
    return out;
}

/** The singular forms a word may stand for: `lines` line, `categories` category, `medicaux` medical, `factures` facture. */
function singulars(word: string): Set<string> {
    const w = word.toLowerCase();
    const out = new Set([w]);
    if (w.endsWith('ies')) out.add(`${w.slice(0, -3)}y`);
    if (w.endsWith('aux')) out.add(`${w.slice(0, -3)}al`);
    if (w.endsWith('eaux')) out.add(w.slice(0, -1));
    if (w.endsWith('es')) out.add(w.slice(0, -2));
    if (w.endsWith('s') || w.endsWith('x')) out.add(w.slice(0, -1));
    return out;
}

const wordsOf = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s_]+/).filter(Boolean);

/** Do two names say the same words, each in its singular or its plural (`certificatsMedicaux`, `CertificatMedical`)? */
export function sameWords(a: string, b: string): boolean {
    const x = wordsOf(a);
    const y = wordsOf(b);
    if (!x.length || x.length !== y.length) return false;
    return x.every((w, i) => {
        const sx = singulars(w);
        return [...singulars(y[i])].some(v => sx.has(v));
    });
}

/** The element a list or an owned collection of values holds. */
export function elementOf(desc: SlotDescription): SlotDescription | undefined {
    return desc.list?.element ?? desc.owned?.element;
}

function slotsOf(index: DomainIndex, c: ConstructModel, prefix: string, instance: boolean): SlotDescription[] {
    const out: SlotDescription[] = [];
    if (instance) {
        out.push({ path: '$label', name: '$label', kind: 'text', type: 'string', optional: true, edit: ['set'] });
        out.push({ path: '$description', name: '$description', kind: 'text', type: 'string', optional: true, edit: ['set'] });
        if (c.identity) out.push({ ...scalar(index, c.identity.type, `${prefix}${c.identity.name}`, c.identity.name, false), identity: true, edit: [] });
    }
    const named = new Set<string>();
    for (const f of c.fields ?? []) {
        if (f.name === c.identity?.name) continue;
        const d = fieldSlot(index, c, f, prefix);
        if (d.owned?.of === 'entity') named.add(d.owned.holds);
        out.push(d);
    }
    for (const r of c.references ?? []) {
        const d = referenceSlot(index, c, r, prefix);
        if (d.owned?.of === 'entity') named.add(d.owned.holds);
        out.push(d);
    }
    // an aggregate's child entities no collection names: under the name a generator gives them
    for (const child of c.entities ?? []) {
        if (named.has(child) || !index.entities.has(child)) continue;
        const name = ownedCollectionName(index, c, child);
        out.push({ path: `${prefix}${name}`, name, kind: 'owned', type: `list<${child}>`, optional: false, owned: { holds: child, of: 'entity', min: 0 }, edit: ['add'] });
    }
    return out;
}

function fieldSlot(index: DomainIndex, owner: ConstructModel, f: FieldModel, prefix: string): SlotDescription {
    const t = index.typeOf(f.type);
    const c = index.constraintsOf(f);
    const optional = !!c.optional && !c.required;
    const path = `${prefix}${f.name}`;
    if (t.kind === 'entity') return { path, name: f.name, kind: 'reference', type: f.type, optional, reference: { ...acceptsOf(index, t.name), several: false, min: optional ? 0 : 1, max: 1 }, edit: ['relink'] };
    if (t.kind === 'collection' && t.element) {
        const el = t.element;
        if (el.kind === 'entity') {
            if ((owner.entities ?? []).includes(el.name)) return { path, name: f.name, kind: 'owned', type: f.type, optional: false, owned: { holds: el.name, of: 'entity', min: 0 }, edit: ['add'] };
            return { path, name: f.name, kind: 'reference', type: f.type, optional: false, reference: { ...acceptsOf(index, el.name), several: true, min: 0 }, edit: ['relink'] };
        }
        if (el.kind === 'value') {
            const vt = index.values.get(el.name)!;
            return { path, name: f.name, kind: 'owned', type: f.type, optional: false, owned: { holds: el.name, of: 'value', min: 0, element: valueSlot(index, vt, `${path}[]`, `${f.name}[]`, true) }, edit: ['set', 'add', 'remove'] };
        }
        const element = scalarOf(index, el, `${path}[]`, `${f.name}[]`, true);
        return { path, name: f.name, kind: 'list', type: f.type, optional: false, list: { element, set: t.collection === 'set' }, edit: ['set', 'add', 'remove'] };
    }
    if (t.kind === 'value') return { ...valueSlot(index, index.values.get(t.name)!, path, f.name, optional), ...rulesOf(c) };
    return { ...scalarOf(index, t, path, f.name, optional), ...rulesOf(c) };
}

function referenceSlot(index: DomainIndex, owner: ConstructModel, r: { name: string; target: string; cardinality?: string }, prefix: string): SlotDescription {
    const card = parseCardinality(r.cardinality);
    const path = `${prefix}${r.name}`;
    const type = card.single ? r.target : `list<${r.target}>`;
    const max = Number.isFinite(card.max) ? card.max : undefined;
    if (index.values.has(r.target)) {
        const vt = index.values.get(r.target)!;
        if (card.single) return valueSlot(index, vt, path, r.name, card.min === 0);
        return { path, name: r.name, kind: 'owned', type, optional: false, owned: { holds: r.target, of: 'value', min: card.min, ...(max !== undefined ? { max } : {}), element: valueSlot(index, vt, `${path}[]`, `${r.name}[]`, true) }, edit: ['set', 'add', 'remove'] };
    }
    if (!card.single && (owner.entities ?? []).includes(r.target)) {
        return { path, name: r.name, kind: 'owned', type, optional: false, owned: { holds: r.target, of: 'entity', min: card.min, ...(max !== undefined ? { max } : {}) }, edit: ['add'] };
    }
    return { path, name: r.name, kind: 'reference', type, optional: card.single && card.min === 0, reference: { ...acceptsOf(index, r.target), several: !card.single, min: card.min, ...(max !== undefined ? { max } : {}) }, edit: ['relink'] };
}

/**
 * The classes a reference to `target` accepts (GENERATION-METAMODEL.md, Individual, "A reference accepts"): the
 * class, and when it is a read-only entity, every entity, aggregate and read-only entity of the bounded context it
 * is sourced from, the projection first.
 */
export function acceptsOf(domain: DomainModel | DomainIndex, target: string): { accepts: string[]; sourcedFrom?: string } {
    const index = domain instanceof DomainIndex ? domain : new DomainIndex(domain);
    const c = index.entities.get(target);
    const from = c?.kind === 'read-only-entity' ? c.sourcedFrom : undefined;
    if (!from) return { accepts: [target] };
    return { accepts: [target, ...[...(index.classesOfContext.get(from) ?? [])].filter(x => x !== target)], sourcedFrom: from };
}

function valueSlot(index: DomainIndex, vt: ConstructModel, path: string, name: string, optional: boolean): SlotDescription {
    return { path, name, kind: 'value', type: vt.name, optional, members: slotsOf(index, vt, path.endsWith('[]') ? `${path}.` : `${path}.`, false), edit: ['set'] };
}

function scalar(index: DomainIndex, type: string, path: string, name: string, optional: boolean): SlotDescription {
    return scalarOf(index, index.typeOf(type), path, name, optional);
}

function scalarOf(index: DomainIndex, t: TypeInfo, path: string, name: string, optional: boolean): SlotDescription {
    const base = { path, name, type: t.raw, optional, edit: ['set'] as SlotEdit[] };
    if (t.kind === 'enum') return { ...base, kind: 'enum', enum: { name: t.name, members: index.enumMembers(t.name) } };
    if (t.kind === 'value') return valueSlot(index, index.values.get(t.name)!, path, name, optional);
    if (t.kind !== 'primitive') return { ...base, kind: 'unknown' };
    switch (t.primitive) {
        case 'int':
        case 'long':
            return { ...base, kind: 'integer' };
        case 'decimal':
        case 'double':
        case 'float':
        case 'number':
            return { ...base, kind: 'decimal' };
        case 'boolean':
            return { ...base, kind: 'boolean' };
        case 'date':
            return { ...base, kind: 'date' };
        case 'datetime':
            return { ...base, kind: 'instant' };
        case 'time':
            return { ...base, kind: 'time' };
        case 'duration':
            return { ...base, kind: 'duration' };
        default:
            return { ...base, kind: 'text' };
    }
}

function rulesOf(c: ReturnType<DomainIndex['constraintsOf']>): Pick<SlotDescription, 'rules'> {
    const rules: NonNullable<SlotDescription['rules']> = {};
    if (c.min !== undefined) rules.min = c.min;
    if (c.max !== undefined) rules.max = c.max;
    if (c.minLength !== undefined) rules.minLength = c.minLength;
    if (c.maxLength !== undefined) rules.maxLength = c.maxLength;
    if (c.pattern !== undefined) rules.pattern = c.pattern;
    if (c.unique) rules.unique = true;
    return Object.keys(rules).length ? { rules } : {};
}

/**
 * The name of an owned collection the model declares no reference for (`entities { Shipment }`): the one the
 * owner's own expressions use for it (an invariant, a precondition, a guard: `exists c in certificatsMedicaux
 * where c.valide`), else the child's name with a lower-case initial; never a name a declared slot already holds
 * (then the child's name as declared). An expression's collection is the child's when the members it reads
 * through its variable are the child's, or when it says the child's name in the plural (`reglementsParticuliers`
 * for ReglementParticulier); a word of the expressions that is the child's name or its plural names it too.
 */
/** The plurals a collection of `base` may be named by: `s`, `es`, and `y` → `ies` after any letter. */
export function pluralsOf(base: string): string[] {
    return [`${base}s`, `${base}es`, ...(/y$/.test(base) ? [`${base.slice(0, -1)}ies`] : [])];
}

/**
 * The names an aggregate's collection of `child` that no reference names may go by in the model's expressions
 * (OPERATION_SEMANTICS.md R3.1 item 7, R5.10 item 5, OPS-W13): the child's name with a lower-case initial or not,
 * and their plurals. The one spelling rule, the same as metamodels' `derivedCollectionNames`
 * (src/langium/specy-domain/src/language/owned-collections.ts), which the validator applies: a name it accepts is
 * one the interpreter reads, and the other way round.
 */
export function derivedCollectionNames(child: string): string[] {
    return [...new Set([lowerFirst(child), child].flatMap(base => [base, ...pluralsOf(base)]))];
}

/** The child entity an aggregate holds under `name`, when no slot of the aggregate has it: the derived names, or the one the generation gives. */
export function childNamedBy(index: DomainIndex, owner: ConstructModel, name: string): string | undefined {
    return (owner.entities ?? []).find(child => derivedCollectionNames(child).includes(name) || (index.entities.has(child) && ownedCollectionName(index, owner, child) === name));
}

export function ownedCollectionName(index: DomainIndex, owner: ConstructModel, child: string): string {
    return unnamedCollections(index, owner).get(child) ?? lowerFirst(child);
}

const unnamedCache = new WeakMap<ConstructModel, Map<string, string>>();

function unnamedCollections(index: DomainIndex, owner: ConstructModel): Map<string, string> {
    const hit = unnamedCache.get(owner);
    if (hit) return hit;
    const out = new Map<string, string>();
    unnamedCache.set(owner, out);
    const taken = new Set([owner.identity?.name, ...(owner.fields ?? []).map(f => f.name), ...(owner.references ?? []).map(r => r.name)].filter((x): x is string => !!x));
    const named = new Set([...(owner.references ?? []).map(r => r.target), ...(owner.fields ?? []).map(f => index.typeOf(f.type)).flatMap(t => (t.kind === 'collection' && t.element?.kind === 'entity' ? [t.element.name] : []))]);
    const children = (owner.entities ?? []).filter(c => index.entities.has(c) && !named.has(c));
    // what the owner's expressions say: words, and the collections they quantify over with the members they read
    const words = new Set<string>();
    const collections = new Map<string, Set<string>>();
    const visit = (v: unknown): void => {
        if (typeof v === 'string') for (const w of v.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []) words.add(w);
        else if (Array.isArray(v)) v.forEach(visit);
        else if (isPlain(v)) {
            if ((v.kind === 'exists' || v.kind === 'every' || v.kind === 'forall') && typeof v.collection === 'string' && typeof v.variable === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(v.collection)) {
                const members = collections.get(v.collection) ?? new Set<string>();
                collections.set(v.collection, members);
                const prefix = `${v.variable}.`;
                const read = (x: unknown): void => {
                    if (typeof x === 'string') {
                        if (x.startsWith(prefix)) members.add(x.slice(prefix.length).split('.')[0]);
                    } else if (Array.isArray(x)) x.forEach(read);
                    else if (isPlain(x)) Object.values(x).forEach(read);
                };
                read([v.predicate, v.body]);
            }
            Object.values(v).forEach(visit);
        }
    };
    visit([index.invariantsOf(owner).map(x => x.inv.expression), owner.operations, owner.stateMachines]);
    const slotsOfChild = (c: string) => {
        const m = index.entities.get(c)!;
        return new Set([m.identity?.name, ...(m.fields ?? []).map(f => f.name), ...(m.references ?? []).map(r => r.name)].filter((x): x is string => !!x));
    };
    // a collection the expressions quantify over: the child whose members it reads, else the one it names in the plural
    for (const [name, members] of collections) {
        if (taken.has(name) || [...out.values()].includes(name)) continue;
        const free = children.filter(c => !out.has(c));
        const reading = members.size ? free.filter(c => [...members].every(m => slotsOfChild(c).has(m))) : [];
        const saying = free.filter(c => sameWords(name, c));
        const child = reading.length === 1 ? reading[0] : saying.length === 1 ? saying[0] : reading.find(c => saying.includes(c));
        if (child) out.set(child, name);
    }
    // else a word of the expressions that is the child's name or its plural; else the child's name
    for (const child of children) {
        if (out.has(child)) continue;
        const base = lowerFirst(child);
        const plurals = pluralsOf(base);
        const used = [...plurals, base].find(n => words.has(n) && !taken.has(n) && ![...out.values()].includes(n));
        out.set(child, used ?? (taken.has(base) ? child : base));
    }
    return out;
}

// ---------------------------------------------------------------------------
// The structure: does a value fit a slot?
// ---------------------------------------------------------------------------

/** RFC 3339 with its offset: the schema's `format: date-time`. */
export function isInstant(s: string): boolean {
    const m = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/.exec(s);
    if (!m) return false;
    const [y, mo, d, h, mi, se] = m.slice(1, 7).map(Number);
    return isDay(y, mo, d) && h <= 23 && mi <= 59 && se <= 60 && (m[7] === undefined || (Number(m[8]) <= 23 && Number(m[9]) <= 59));
}

export function isDate(s: string): boolean {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    return !!m && isDay(Number(m[1]), Number(m[2]), Number(m[3]));
}

function isDay(y: number, m: number, d: number): boolean {
    const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    return m >= 1 && m <= 12 && d >= 1 && d <= days[m - 1];
}

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isRef = (v: unknown): v is { $ref: string; id: string | number; $context?: string } =>
    isPlain(v) && typeof v.$ref === 'string' && (typeof v.id === 'string' || typeof v.id === 'number') && Object.keys(v).every(k => k === '$ref' || k === 'id' || k === '$context') && (v.$context === undefined || typeof v.$context === 'string');

/**
 * Undefined when `value` fits the slot as the model types it, else why not, in a sentence: the kind of value
 * (a text, an integer, a date…), an enum member by name, the members of a value type, a reference to a class
 * the reference accepts, a list where the slot is a list. `null` fits a slot that holds one value (emptying a
 * required one breaks a rule, not the structure); a list is emptied with `[]`. A slot of a type the model does
 * not declare takes any value. The individuals of an owned collection of child entities are checked by
 * `applyPatch` (their identities need the whole generation).
 */
export function fits(desc: SlotDescription, value: unknown): string | undefined {
    const what = desc.path;
    const listy = desc.kind === 'list' || desc.kind === 'owned' || (desc.kind === 'reference' && desc.reference!.several);
    if (value === undefined) return `${what} needs a value`;
    if (value === null) return listy ? `${what} is a list: [] empties it, null does not` : undefined;
    switch (desc.kind) {
        case 'text':
        case 'time':
        case 'duration':
            return typeof value === 'string' ? undefined : `${what} holds a text, not ${shown(value)}`;
        case 'integer':
            return typeof value === 'number' && Number.isInteger(value) ? undefined : `${what} holds an integer, not ${shown(value)}`;
        case 'decimal':
            return typeof value === 'number' && Number.isFinite(value) ? undefined : `${what} holds a number, not ${shown(value)}`;
        case 'boolean':
            return typeof value === 'boolean' ? undefined : `${what} holds true or false, not ${shown(value)}`;
        case 'date':
            return typeof value === 'string' && isDate(value) ? undefined : `${what} holds a date (YYYY-MM-DD), not ${shown(value)}`;
        case 'instant':
            return typeof value === 'string' && isInstant(value) ? undefined : `${what} holds an instant with its offset (2025-06-08T03:12:14Z), not ${shown(value)}`;
        case 'enum':
            return typeof value === 'string' && desc.enum!.members.includes(value) ? undefined : `${what} holds a member of ${desc.enum!.name} (${desc.enum!.members.join(', ')}), not ${shown(value)}`;
        case 'value': {
            if (!isPlain(value) || '$ref' in value || '$entity' in value) return `${what} holds a ${desc.type}, an object of its members, not ${shown(value)}`;
            const members = new Map((desc.members ?? []).map(m => [m.name, m]));
            for (const [k, v] of Object.entries(value)) {
                const m = members.get(k);
                if (!m) return `${desc.type} has no member ${k}`;
                const why = fits(m, v);
                if (why) return why;
            }
            return undefined;
        }
        case 'reference': {
            const r = desc.reference!;
            const one = (v: unknown): string | undefined =>
                !isRef(v) ? `${what} holds a reference { "$ref": "${r.accepts[0]}", "id": … }, not ${shown(v)}` : r.accepts.includes(v.$ref) ? undefined : `${what} accepts ${r.accepts.join(' or ')}, not ${v.$ref}`;
            if (!r.several) return one(value);
            if (!Array.isArray(value)) return `${what} takes several references: a list of them`;
            for (const v of value) {
                const why = one(v);
                if (why) return why;
            }
            return undefined;
        }
        case 'owned': {
            if (!Array.isArray(value)) return `${what} is a collection: a list of its elements`;
            const o = desc.owned!;
            for (const v of value) {
                if (o.of === 'entity') {
                    if (!isPlain(v) || v.$entity !== o.holds || (typeof v.$id !== 'string' && typeof v.$id !== 'number')) return `${what} holds individuals of ${o.holds}, not ${shown(v)}`;
                } else {
                    const why = fits(o.element!, v);
                    if (why) return why;
                }
            }
            return undefined;
        }
        case 'list': {
            if (!Array.isArray(value)) return `${what} is a list: a list of its elements`;
            const l = desc.list!;
            for (const v of value) {
                if (v === null) return `${what} holds no null element`;
                const why = fits(l.element, v);
                if (why) return why;
            }
            if (l.set && new Set(value.map(v => JSON.stringify(v))).size !== value.length) return `${what} is a set: it holds each value once`;
            return undefined;
        }
        default:
            return undefined;
    }
}

function shown(v: unknown): string {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s.length > 40 ? `${s.slice(0, 37)}…` : s;
}

// ---------------------------------------------------------------------------
// Slot paths
// ---------------------------------------------------------------------------

export interface PathSegment {
    name: string;
    /** 1-based position in a list. */
    index?: number;
}

/** `lines[2].total` → [{ name: 'lines', index: 2 }, { name: 'total' }]; undefined when it is not a slot path. */
export function parseSlotPath(path: string): PathSegment[] | undefined {
    if (!/^\$?[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*|\[[1-9][0-9]*\])*$/.test(path)) return undefined;
    const out: PathSegment[] = [];
    for (const m of path.matchAll(/(\$?[A-Za-z_][A-Za-z0-9_]*)|\[([1-9][0-9]*)\]/g)) {
        if (m[1] !== undefined) out.push({ name: m[1] });
        else {
            const last = out[out.length - 1];
            if (!last || last.index !== undefined) return undefined; // one position per name
            last.index = Number(m[2]);
        }
    }
    return out;
}

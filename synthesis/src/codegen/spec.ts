/**
 * The generator spec: what a per-element generator must know about each value
 * type and entity of a model, in no language. It is read off the same plan the
 * generator runs from, so the kind of each text field, the bindings, the
 * distribution hints and the mixes are the engine's own decisions, not a
 * second reading of the model. An emitter (src/codegen/fastcheck.ts) renders
 * it in a target language.
 *
 * What a spec carries is what one individual can hold on its own: shape,
 * constraints, kinds, nested values and owned collections, enum and state
 * weights, the derivations and invariants over its own fields. What it cannot
 * (a precondition on another row, an exact population mix, a lifecycle walked
 * against a parent) is written into `notes`, never dropped in silence.
 */
import { DomainIndex, parseCardinality, type FieldConstraints, type TypeInfo } from '../domain/index.js';
import type { ConstructModel, DomainModel, FieldModel, InvariantModel } from '../domain/model.js';
import { parseExpr, render as renderExpr, type Node } from '../domain/expr.js';
import type { Distribution, Scenario } from '../scenario/model.js';
import { starterScenario } from '../scenario/starter.js';
import { Conflicts } from '../check/conflicts.js';
import { buildPlan, type Plan } from '../engine/plan.js';
import { TypedFields } from '../engine/typed.js';
import { vocabularyOf } from '../engine/realism.js';
import { lowerFirst } from '../engine/invariants.js';
import type { Lexicon } from '../vocab/index.js';
import type { KindName } from '../kinds/index.js';
import { VERSION } from '../version.js';

/** How a plain text field reads, when no kind applies: the role its name gives it (src/engine/values.ts). */
export type TextRole = 'fullName' | 'firstName' | 'lastName' | 'username' | 'company' | 'product' | 'title' | 'city' | 'region' | 'street' | 'country' | 'postcode' | 'currency' | 'phone' | 'url' | 'description' | 'tag' | 'code' | 'words';

export type TypeSpec =
    | { of: 'int' | 'decimal' | 'boolean' | 'uuid' | 'string' | 'date' | 'datetime' | 'json' }
    | { of: 'enum'; name: string; members: string[]; literals: string[] }
    | { of: 'value'; name: string }
    | { of: 'list'; element: TypeSpec; min: number; max: number }
    | { of: 'reference'; target: string };

export interface NumberSpec {
    min?: number;
    max?: number;
    /** `percentage` is 0..100 unless bounded tighter; `amount` is never negative and takes the scenario's decimals. */
    kind?: 'percentage' | 'amount';
    distribution?: Distribution;
}

export interface TextSpec {
    kind?: KindName;
    /** The literal every match of the pattern starts with (`FR` for `^FR\d{2}…`). */
    prefix?: string;
    /** The pattern, when the generator can produce matches of it. */
    pattern?: string;
    /** Why the pattern cannot be generated from, when it cannot. */
    unsupported?: string;
    role?: TextRole;
    /** The scenario's word list for this field. */
    words?: string[];
    /** The money currency of the pack. */
    currency?: string;
    minLength?: number;
    maxLength?: number;
}

export interface FieldSpec {
    name: string;
    description?: string;
    type: TypeSpec;
    optional: boolean;
    unique?: boolean;
    /** past, future… relative to as-of. */
    temporal?: FieldConstraints['temporal'];
    /** `role: 'state'`: the machine's state field; `fk`: a single reference; `clock`: the lifecycle's start. */
    role?: 'state' | 'fk' | 'clock' | 'field';
    number?: NumberSpec;
    text?: TextSpec;
    /** Enum and state fields: weights by literal, from a mix or a share of the scenario. */
    weights?: Record<string, number>;
    /** Enum fields: a zipf hint over the members in declared order. */
    distribution?: Distribution;
    /** The field's value type holds this one (directly or through a list): left empty, or a generator would never end. */
    recursive?: true;
}

/** `target = expr`, where every path of `expr` is inside the element. */
export interface Derivation {
    name: string;
    target: string[];
    expr: Node;
    text: string;
}

/** A row invariant over the element's own fields, as a predicate. */
export interface InvariantSpec {
    name: string;
    description?: string;
    expr: Node;
    text: string;
    enforcement?: string;
    /** Applies to individuals in this state only. */
    state?: string;
}

export interface ElementSpec {
    kind: 'value' | 'entity';
    name: string;
    description?: string;
    identity?: { name: string; type: 'uuid' | 'string' | 'int' };
    fields: FieldSpec[];
    derivations: Derivation[];
    invariants: InvariantSpec[];
    /** What this element's generator does not carry, and why. */
    notes: string[];
}

export interface GeneratorSpec {
    tool: 'specy-synthy';
    version: string;
    domain?: string;
    scenario?: string;
    locale: string;
    currency: string;
    decimals: number;
    nullRate: number;
    asOf: string;
    horizon: { from: string; to: string };
    /** The pack's lexicons, cut to what a generator needs, with their weights. */
    lexicons: { weight: number; lexicon: Lexicon }[];
    /** Value types first, in dependency order, then entities. */
    elements: ElementSpec[];
    /** The kinds the elements use. */
    kinds: KindName[];
    notes: string[];
}

export interface SpecOptions {
    /** The file names, recorded in the spec. */
    domainFile?: string;
    scenarioFile?: string;
    /** How many items of a pack list to carry (default 40). */
    listSize?: number;
}

const ROLE_BY_NAME: [RegExp, TextRole][] = [
    [/^(email|e?mail)$/, 'words'], // caught by the kind first
    [/^(firstname|givenname|forename)$/, 'firstName'],
    [/^(lastname|surname|familyname)$/, 'lastName'],
    [/^(company|companyname|organi[sz]ation|employer|businessname|legalname|tradename|supplier|vendor|merchant|brand)(name)?$/, 'company'],
    [/^(product|item|article)name$/, 'product'],
    [/^(name|fullname|displayname|(customer|contact|holder|owner|person|recipient|driver|rider|patient|employee|user|client|account)name)$/, 'fullName'],
    [/^(username|login|handle)$/, 'username'],
    [/^(title|label|subject|headline)$/, 'title'],
    [/^(city|town|locality)$/, 'city'],
    [/^(region|province|county)$/, 'region'],
    [/^(street|address|addressline|addressline1|line1|streetaddress)$/, 'street'],
    [/^(country|countrycode)$/, 'country'],
    [/^(zipcode|postalcode|zip|postcode)$/, 'postcode'],
    [/^(currency|currencycode)$/, 'currency'],
    [/^(phone|mobile|tel|telephone|phonenumber)$/, 'phone'],
    [/^(url|link|website|homepage)$/, 'url'],
    [/^(description|comment|comments|notes|note|reason|message|summary|bio|remarks|details)$/, 'description'],
    [/^(tags?|keywords|labels|categories)$/, 'tag'],
    [/^(sku|code|reference|ref)$|(number|code|reference)$/, 'code'],
];

const PRODUCT_OWNER = /product|item|article|sku|catalog/i;
const COMPANY_OWNER = /company|supplier|vendor|merchant|organi[sz]ation|employer/i;

export function textRole(ownerName: string, fieldName: string): TextRole {
    const n = fieldName.toLowerCase();
    for (const [re, role] of ROLE_BY_NAME) {
        if (!re.test(n)) continue;
        if (role === 'fullName' && n.endsWith('name')) {
            if (PRODUCT_OWNER.test(ownerName)) return 'product';
            if (COMPANY_OWNER.test(ownerName)) return 'company';
        }
        if (role === 'title' && PRODUCT_OWNER.test(ownerName)) return 'product';
        return role;
    }
    if (n.endsWith('name') && !n.endsWith('username') && n !== 'filename') return PRODUCT_OWNER.test(ownerName) ? 'product' : COMPANY_OWNER.test(ownerName) ? 'company' : 'fullName';
    return 'words';
}

class Unsupported extends Error {}

/** The spec of a model, from the plan a scenario (or the starter one) gives. */
export function buildSpec(domain: DomainModel, scenario?: Scenario, opts: SpecOptions = {}): GeneratorSpec {
    const index = new DomainIndex(domain);
    const sc = scenario ?? starterScenario(domain);
    const notes: string[] = [];
    const conflicts = new Conflicts();
    let plan: Plan | undefined;
    try {
        plan = buildPlan(index, sc, conflicts);
    } catch {
        plan = undefined;
    }
    if (!plan) notes.push(`The scenario cannot be planned (${[...new Set(conflicts.errors.map(c => c.code))].join(', ') || 'see synthesis check'}); kinds come from names only, and no mix, share, binding or distribution is applied.`);
    const vocabulary = plan?.vocabulary ?? vocabularyOf(sc);
    const typed = plan?.typed ?? new TypedFields(index, vocabulary);
    const decimals = plan?.decimals ?? sc.options?.decimals ?? 2;
    const asOf = plan?.asOf ?? new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
    const horizon = plan?.horizon ?? { from: new Date(asOf.getTime() - 365 * 86_400_000), to: asOf };
    const hints = plan?.hints ?? new Map<string, Distribution>();
    const words = plan?.words ?? new Map<string, string[]>();
    const kinds = new Set<KindName>();
    const cycles = new Set<string>();

    const weightsOf = (entity: string, field: string, stateLiteral?: Record<string, string>): Record<string, number> | undefined => {
        const ep = plan?.byName.get(entity);
        if (ep?.stateField === field && ep.mix) {
            const out: Record<string, number> = {};
            for (const [state, share] of Object.entries(ep.mix.values)) out[stateLiteral?.[state] ?? state] = share;
            return out;
        }
        for (const o of sc.outcomes ?? []) {
            if (o.kind !== 'share' || o.dimension !== `${entity}.${field}` || o.given) continue;
            const flat = Object.entries(o.values).filter((e): e is [string, number] => typeof e[1] === 'number');
            if (flat.length) return Object.fromEntries(flat);
        }
        return undefined;
    };

    const fieldSpec = (owner: ConstructModel, entity: string | undefined, f: FieldModel, prefix: string[]): FieldSpec | undefined => {
        const t = index.typeOf(f.type);
        const c = index.constraintsOf(f);
        const path = [...prefix, f.name];
        const site = entity ? `${entity}.${path.join('.')}` : undefined;
        const base: FieldSpec = { name: f.name, ...(f.description ? { description: f.description } : {}), type: { of: 'string' }, optional: !!c.optional && !c.required, ...(c.unique ? { unique: true } : {}), ...(c.temporal ? { temporal: c.temporal } : {}) };
        const hint = hints.get(site ?? '') ?? hints.get(`${owner.name}.${path.join('.')}`);
        if (t.kind === 'enum') {
            const members = index.enumMembers(t.name);
            const literals = members.map(m => index.enumLiteral(t.name, m));
            const w = entity ? weightsOf(entity, f.name) : undefined;
            return { ...base, type: { of: 'enum', name: t.name, members, literals }, ...(w ? { weights: w } : {}), ...(hint?.shape === 'zipf' ? { distribution: hint } : {}) };
        }
        if (t.kind === 'value') return index.values.has(t.name) ? { ...base, type: { of: 'value', name: t.name } } : undefined;
        if (t.kind === 'entity') return undefined;
        if (t.kind === 'collection' || t.kind === 'map') {
            const el = t.element;
            if (!el || t.kind === 'map') return { ...base, type: { of: 'json' } };
            if (el.kind === 'entity') return undefined;
            const element: TypeSpec = el.kind === 'value' ? { of: 'value', name: el.name } : el.kind === 'enum' ? { of: 'enum', name: el.name, members: index.enumMembers(el.name), literals: index.enumMembers(el.name).map(m => index.enumLiteral(el.name, m)) } : { of: scalarOf(el) };
            return { ...base, type: { of: 'list', element, min: c.min ?? 0, max: c.max ?? 5 } };
        }
        const of = scalarOf(t);
        if (of === 'int' || of === 'decimal') {
            const bounds = index.effectiveBounds(owner, path.join('.'));
            const numberKind = typed.numberAt(owner.name, f, entity ? { entity, prefix } : undefined) ?? undefined;
            const n: NumberSpec = { ...(bounds.min !== undefined ? { min: bounds.min } : {}), ...(bounds.max !== undefined ? { max: bounds.max } : {}), ...(numberKind ? { kind: numberKind } : {}), ...(hint ? { distribution: hint } : {}) };
            return { ...base, type: { of }, number: n };
        }
        if (of === 'string') {
            const typing = typed.at(owner.name, f, entity ? { entity, prefix } : undefined);
            const text: TextSpec = { ...(c.minLength !== undefined ? { minLength: c.minLength } : {}), ...(c.maxLength !== undefined ? { maxLength: c.maxLength } : {}) };
            if (typing?.currency) text.currency = vocabulary.currency;
            else if (typing?.kind && typing.kind.name !== 'text') {
                text.kind = typing.kind.name;
                kinds.add(typing.kind.name);
                if (typing.prefix) text.prefix = typing.prefix;
            }
            if (c.pattern) {
                if (typing?.pattern) text.pattern = c.pattern;
                else if (typing?.unsupported) text.unsupported = typing.unsupported;
                else text.pattern = c.pattern;
            }
            const list = words.get(site ?? '') ?? words.get(`${owner.name}.${path.join('.')}`);
            if (list?.length) text.words = list;
            if (!text.kind && !text.currency) text.role = textRole(owner.name, f.name);
            if (text.role === 'phone' || text.role === 'postcode' || text.role === 'url') {
                // the heuristics of values.ts make these as the kinds do
                text.kind = text.role;
                kinds.add(text.role);
            }
            return { ...base, type: { of }, text };
        }
        return { ...base, type: { of } };
    };

    const elementOf = (c: ConstructModel, kind: 'value' | 'entity'): ElementSpec => {
        const el: ElementSpec = { kind, name: c.name, ...(c.description ? { description: c.description } : {}), fields: [], derivations: [], invariants: [], notes: [] };
        const ep = plan?.byName.get(c.name);
        const entity = kind === 'entity' ? c.name : undefined;
        if (kind === 'entity') {
            const id = index.identityOf(c);
            if (id) el.identity = { name: id.name, type: /^(int|long)$/.test(id.type) ? 'int' : id.type === 'uuid' ? 'uuid' : 'string' };
        }
        const refNames = new Set(index.singleReferences(c).map(r => r.name));
        for (const f of c.fields ?? []) {
            if (refNames.has(f.name)) continue;
            const t = index.typeOf(f.type);
            const spec = fieldSpec(c, entity, f, []);
            if (!spec) {
                el.notes.push(`${f.name}: ${t.kind === 'entity' ? `${t.name} is an entity of its own; draw it with arb${t.name}()` : t.element?.kind === 'entity' ? `a collection of ${t.element.name}, entities of their own` : `${f.type} is not generated`}.`);
                continue;
            }
            if (ep?.stateField === f.name) {
                spec.role = 'state';
                if (ep.machineModel && spec.type.of === 'enum') {
                    const w = weightsOf(c.name, f.name, ep.stateLiteral);
                    if (w) spec.weights = w;
                }
            } else if (ep?.clock === f.name) spec.role = 'clock';
            if (ep?.stateField === f.name && ep.machineModel) el.notes.push(`${f.name}: drawn in the mix, not walked: the lifecycle (${ep.machineModel.name}) and the instants its transitions set are synthy's; here each date is independent.`);
            el.fields.push(spec);
        }
        if (kind === 'entity') {
            if (ep?.stateSynthetic && ep.stateField && ep.machineModel) {
                const states = (ep.machineModel.states ?? []).map(s => s.name);
                el.fields.push({ name: ep.stateField, type: { of: 'enum', name: ep.machineModel.name, members: states, literals: states }, optional: false, role: 'state', ...(weightsOf(c.name, ep.stateField) ? { weights: weightsOf(c.name, ep.stateField) } : {}) });
            }
            for (const r of index.singleReferences(c)) {
                const target = index.rowSource(r.target);
                const idType = target ? index.identityOf(target)?.type : undefined;
                el.fields.push({ name: `${r.name}Id`, ...(r.description ? { description: r.description } : {}), type: { of: 'reference', target: r.target }, optional: parseCardinality(r.cardinality).min === 0, role: 'fk', ...(idType && /^(int|long)$/.test(idType) ? { number: {} } : {}) });
            }
            for (const r of index.collectionReferences(c)) {
                const card = parseCardinality(r.cardinality);
                if (index.values.has(r.target)) el.fields.push({ name: r.name, ...(r.description ? { description: r.description } : {}), type: { of: 'list', element: { of: 'value', name: r.target }, min: card.min, max: Number.isFinite(card.max) ? card.max : Math.max(card.min, 5) }, optional: false });
                else el.notes.push(`${r.name}: ${r.target} rows are individuals of their own, drawn with arb${r.target}({ ${lowerFirst(c.name)}Id }).`);
            }
        }
        invariantsOf(c, el, index, refNames);
        // a rollup the scenario declares (or the planner derives) over an owned collection: the parent's value is the sum
        for (const rp of ep?.rollupsAsParent ?? []) {
            const owned = el.fields.find(f => f.type.of === 'list' && f.type.element.of === 'value' && f.type.element.name === rp.child);
            const text = `${rp.parentPath.join('.')} = sum(${owned?.name ?? rp.child}.${rp.childPath.join('.')})`;
            if (!owned) {
                el.notes.push(`rollup ${text}: ${rp.child} rows are individuals of their own; the sum holds across them, in synthy's data.`);
                continue;
            }
            if (el.derivations.some(d => d.target.join('.') === rp.parentPath.join('.'))) continue;
            el.derivations.push({ name: 'rollup', target: rp.parentPath, expr: { k: 'call', fn: 'sum', args: [{ k: 'path', path: `${owned.name}.${rp.childPath.join('.')}` }] }, text });
        }
        return el;
    };

    // value types in dependency order: a value type after those it holds; a field that closes a cycle is recursive
    const valueOrder: ConstructModel[] = [];
    const seen = new Set<string>();
    const visit = (c: ConstructModel, stack: Set<string>) => {
        if (seen.has(c.name)) return;
        stack.add(c.name);
        for (const f of c.fields ?? []) {
            const t = index.typeOf(f.type);
            const name = t.kind === 'value' ? t.name : t.element?.kind === 'value' ? t.element.name : undefined;
            const vt = name ? index.values.get(name) : undefined;
            if (!vt) continue;
            if (stack.has(vt.name)) cycles.add(`${c.name}.${f.name}`);
            else visit(vt, stack);
        }
        stack.delete(c.name);
        seen.add(c.name);
        valueOrder.push(c);
    };
    for (const vt of index.values.values()) visit(vt, new Set());

    const elements = [...valueOrder.map(vt => elementOf(vt, 'value')), ...[...index.entities.values()].map(e => elementOf(e, 'entity'))];
    for (const el of elements) {
        for (const f of el.fields) {
            if (!cycles.has(`${el.name}.${f.name}`)) continue;
            f.recursive = true;
            if (f.type.of === 'list') f.type = { ...f.type, min: 0 };
            else f.optional = true;
            el.notes.push(`${f.name}: ${f.type.of === 'list' ? f.type.element.of === 'value' ? f.type.element.name : 'its elements' : f.type.of === 'value' ? f.type.name : f.name} holds ${el.name} in turn; left empty, or a generator would never end.`);
        }
    }
    const lexicons = lexiconWeights(vocabulary, opts.listSize ?? 40);
    return {
        tool: 'specy-synthy',
        version: VERSION,
        ...(opts.domainFile ? { domain: opts.domainFile } : {}),
        ...(opts.scenarioFile ? { scenario: opts.scenarioFile } : {}),
        locale: vocabulary.locale,
        currency: vocabulary.currency,
        decimals,
        nullRate: plan?.nullRate ?? sc.options?.nullRate ?? 0.2,
        asOf: asOf.toISOString(),
        horizon: { from: horizon.from.toISOString(), to: horizon.to.toISOString() },
        lexicons,
        elements,
        kinds: [...kinds].sort(),
        notes,
    };
}

function scalarOf(t: TypeInfo): 'int' | 'decimal' | 'boolean' | 'uuid' | 'string' | 'date' | 'datetime' | 'json' {
    if (t.kind !== 'primitive') return t.kind === 'collection' || t.kind === 'map' ? 'json' : 'string';
    switch (t.primitive) {
        case 'int':
        case 'long':
            return 'int';
        case 'decimal':
        case 'double':
        case 'float':
        case 'number':
            return 'decimal';
        case 'boolean':
            return 'boolean';
        case 'uuid':
            return 'uuid';
        case 'date':
            return 'date';
        case 'datetime':
            return 'datetime';
        default:
            return 'string';
    }
}

/**
 * The invariants an individual can hold on its own: `x = expr` over own paths
 * is a derivation; any other readable predicate over own paths is a check.
 * Paths through a reference, parameters of another type and calls the target
 * cannot compute are noted and left out.
 */
function invariantsOf(c: ConstructModel, el: ElementSpec, index: DomainIndex, refNames: Set<string>): void {
    const collections = new Set([...index.collectionReferences(c).map(r => r.name), ...(c.fields ?? []).filter(f => index.typeOf(f.type).kind === 'collection').map(f => f.name)]);
    // what an element of each collection holds: a value type's fields, or nothing a path can reach
    const elements = new Map<string, { name: string; fields: Set<string> }>();
    for (const r of index.collectionReferences(c)) {
        const vt = index.values.get(r.target);
        elements.set(r.name, { name: r.target, fields: new Set((vt?.fields ?? []).map(f => f.name)) });
    }
    for (const f of c.fields ?? []) {
        const t = index.typeOf(f.type);
        if (t.kind !== 'collection') continue;
        const vt = t.element?.kind === 'value' ? index.values.get(t.element.name) : undefined;
        elements.set(f.name, { name: t.element?.name ?? f.type, fields: new Set((vt?.fields ?? []).map(x => x.name)) });
    }
    const own = new Set((c.fields ?? []).map(f => f.name));
    const texts = new Set((c.fields ?? []).filter(f => index.typeOf(f.type).primitive === 'string').map(f => f.name));
    for (const { inv, scope } of index.invariantsOf(c)) {
        const text = typeof inv.expression === 'string' ? inv.expression : renderExpr(parseExpr(inv.expression));
        const where = scope ? `state ${scope}` : `invariant ${inv.name}`;
        try {
            const self = new Set<string>([lowerFirst(c.name), c.name]);
            for (const p of inv.params ?? []) {
                const [name, type] = p.split(':').map(s => s.trim());
                if (!name || !type) continue;
                if (type === c.name) self.add(name);
                else if (/^(list|set)<(.+)>$/.test(type)) {
                    // `lines: list<OrderLine>` names the collection reference of that type
                    const target = type.replace(/^(list|set)<(.+)>$/, '$2');
                    const ref = index.collectionReferences(c).find(r => r.name === name || r.target === target);
                    if (!ref) throw new Unsupported(`${name} is not a collection of ${c.name}`);
                    if (ref.name !== name) {
                        collections.add(name);
                        const known = elements.get(ref.name);
                        if (known) elements.set(name, known);
                    }
                } else throw new Unsupported(`reads ${name}: ${type}, another row`);
            }
            const node = normalise(parseExpr(inv.expression), self, own, texts, collections, elements, refNames, inv, new Set(el.fields.map(f => f.name)));
            const eq = node.k === 'bin' && node.op === '=' && node.left.k === 'path' && node.right.k !== 'lit' && !(node.right.k === 'path' && node.right.path.split('.').length === 1 && !own.has(node.right.path.split('.')[0])) ? node : undefined;
            if (eq && eq.left.k === 'path' && !scope) el.derivations.push({ name: inv.name, target: eq.left.path.split('.'), expr: eq.right, text });
            else el.invariants.push({ name: inv.name, ...(inv.description ? { description: inv.description } : {}), expr: node, text, ...(inv.enforcement ? { enforcement: inv.enforcement } : {}), ...(scope ? { state: scope } : {}) });
        } catch (e) {
            if (e instanceof Unsupported) el.notes.push(`${where} (${text}) is not carried: it ${e.message}.`);
            else throw e;
        }
    }
}

const COMPUTABLE_CALLS = new Set(['sum', 'count', 'min', 'max', 'avg', 'isEmpty', 'isNotEmpty', 'length', 'abs', 'round', 'floor', 'ceil', 'now', 'today', 'size']);

/** Paths relative to the individual (`order.totalAmount.amount` → `totalAmount.amount`); what reaches another row refuses. */
function normalise(node: Node, self: Set<string>, own: Set<string>, texts: Set<string>, collections: Set<string>, elements: Map<string, { name: string; fields: Set<string> }>, refs: Set<string>, inv: InvariantModel, carried: Set<string> = own): Node {
    const path = (p: string): string => {
        const segs = p.split('.');
        if (segs.length > 1 && self.has(segs[0])) segs.shift();
        // a collection whose elements are individuals of their own (an aggregate's child entities) is not on the element
        if (collections.has(segs[0]) && !carried.has(segs[0])) throw new Unsupported(`reads ${p}, whose rows are individuals of their own`);
        if (refs.has(segs[0]) && segs.length > 1) throw new Unsupported(`reads ${p}, through a reference`);
        if (segs.length > 1 && collections.has(segs[0])) throw new Unsupported(`reads ${p}, a collection, outside an aggregate call`);
        return segs.join('.');
    };
    const go = (n: Node, bound: Map<string, { name: string; fields: Set<string> }>): Node => {
        switch (n.k) {
            case 'path': {
                const segs = n.path.split('.');
                const element = bound.get(segs[0]);
                if (element) {
                    if (segs.length > 1 && !element.fields.has(segs[1])) throw new Unsupported(`reads ${n.path}, and ${element.name} has no field ${segs[1]}`);
                    return n;
                }
                return { k: 'path', path: path(n.path) };
            }
            case 'lit':
            case 'duration':
                return n;
            case 'bin':
                return { ...n, left: go(n.left, bound), right: go(n.right, bound) };
            case 'not':
                return { ...n, operand: go(n.operand, bound) };
            case 'call': {
                if (!COMPUTABLE_CALLS.has(n.fn)) throw new Unsupported(`calls ${n.fn}()`);
                if (['sum', 'min', 'max', 'avg'].includes(n.fn)) {
                    const arg = n.args[0];
                    if (!arg || arg.k !== 'path') throw new Unsupported(`aggregates over ${arg ? renderExpr(arg) : 'nothing'}`);
                    const segs = arg.path.split('.');
                    if (segs.length > 1 && self.has(segs[0])) segs.shift();
                    if (!collections.has(segs[0]) || segs.length < 2) throw new Unsupported(`aggregates over ${arg.path}, not an owned collection's member`);
                    if (!carried.has(segs[0])) throw new Unsupported(`aggregates over ${arg.path}, whose rows are individuals of their own`);
                    return { ...n, args: [{ k: 'path', path: segs.join('.') }] };
                }
                if (['count', 'isEmpty', 'isNotEmpty', 'size', 'length'].includes(n.fn)) {
                    const arg = n.args[0];
                    if (arg?.k === 'path') {
                        const segs = arg.path.split('.');
                        if (segs.length > 1 && self.has(segs[0])) segs.shift();
                        if (collections.has(segs[0]) && segs.length === 1 && !carried.has(segs[0])) throw new Unsupported(`counts ${arg.path}, whose rows are individuals of their own`);
                        if (collections.has(segs[0]) && segs.length === 1) return { ...n, args: [{ k: 'path', path: segs[0] }] };
                        if (n.fn === 'length' && own.has(segs[0])) return { ...n, args: [{ k: 'path', path: segs.join('.') }] };
                    }
                    if (n.fn === 'length' && arg) return { ...n, args: [go(arg, bound)] };
                    throw new Unsupported(`counts ${arg ? renderExpr(arg) : 'nothing'}, not an owned collection`);
                }
                return { ...n, args: n.args.map(a => go(a, bound)) };
            }
            case 'isDefined':
            case 'isNotDefined':
            case 'isNull':
            case 'isNotNull':
                return { ...n, path: path(n.path) };
            case 'in':
            case 'notIn':
                return { ...n, path: path(n.path) };
            case 'every':
            case 'exists':
            case 'forall': {
                const segs = n.collection.split('.');
                if (segs.length > 1 && self.has(segs[0])) segs.shift();
                if (!collections.has(segs[0]) || segs.length !== 1) throw new Unsupported(`quantifies over ${n.collection}, not an owned collection`);
                if (!carried.has(segs[0])) throw new Unsupported(`quantifies over ${n.collection}, whose rows are individuals of their own`);
                const inner = new Map([...bound, [n.variable, elements.get(segs[0]) ?? { name: segs[0], fields: new Set<string>() }]]);
                if (n.k === 'every') return { ...n, collection: segs[0], body: go(n.body, inner) };
                return { ...n, collection: segs[0], ...(n.predicate ? { predicate: go(n.predicate, inner) } : {}) };
            }
            case 'if':
                return { ...n, condition: go(n.condition, bound), ...(n.body ? { body: go(n.body, bound) } : {}), ...(n.whenTrue ? { whenTrue: go(n.whenTrue, bound) } : {}), ...(n.whenFalse ? { whenFalse: go(n.whenFalse, bound) } : {}) };
            case 'conditional':
                return { ...n, condition: go(n.condition, bound), whenTrue: go(n.whenTrue, bound), whenFalse: go(n.whenFalse, bound) };
            case 'matches':
            case 'contains': {
                const left = go(n.left, bound);
                if (left.k !== 'path' || !texts.has(left.path)) throw new Unsupported(`reads ${left.k === 'path' ? left.path : renderExpr(left)} as text, and it is not a text field`);
                return { ...n, left };
            }
            case 'named':
                throw new Unsupported(`passes the named argument ${n.name} outside a call`);
            case 'unknown':
                throw new Unsupported(`is not readable (${JSON.stringify(inv.expression).slice(0, 60)})`);
        }
    };
    return go(node, new Map());
}

/** The pack's lexicons with their weights (estimated from the mixture), each list cut to `size` items. */
function lexiconWeights(vocabulary: { lexicons: Lexicon[]; lexicon(u: number): Lexicon }, size: number): { weight: number; lexicon: Lexicon }[] {
    const counts = new Map<Lexicon, number>();
    const n = 200;
    for (let i = 0; i < n; i++) {
        const lx = vocabulary.lexicon((i + 0.5) / n);
        counts.set(lx, (counts.get(lx) ?? 0) + 1);
    }
    const cut = <T>(xs: T[]) => xs.slice(0, size);
    return vocabulary.lexicons
        .filter(lx => counts.has(lx))
        .map(lx => ({
            weight: (counts.get(lx) ?? 0) / n,
            lexicon: { ...lx, firstNames: cut(lx.firstNames), lastNames: cut(lx.lastNames), places: cut(lx.places), streets: cut(lx.streets), companyNames: cut(lx.companyNames), productNouns: cut(lx.productNouns), productLines: cut(lx.productLines), words: cut(lx.words) },
        }));
}

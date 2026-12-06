/**
 * The scenario's realism declarations, checked against the domain and resolved
 * for the generator: the vocabulary (a locale pack, a pack file, word lists and
 * grammars for single text fields) and distribution rules, conditional or not.
 * None of it is a fact. The certificate does not verify them beyond the
 * plausibility section, an outcome always wins over a shape, and a declaration
 * that cannot apply is a warning rather than silence (SYN-W013).
 *
 * A field's rules are its conditional distribution: the rule without `when`
 * holds where no condition does, each `when` rule on the rows its condition
 * selects. A condition reads one field of the row itself, of its `per` parent
 * or of the row one declared reference reaches, so a row is drawn attribute by
 * attribute in an order the planner fixes once (fieldOrder): the conditioning
 * field first, the conditioned field after it, declaration order otherwise.
 * That order depends on the scenario alone, never on the data, so every column
 * stays anchored. A field that reads through a reference, or is copied through
 * one (`from`), is late: drawn after the references are chosen, and so is every
 * field whose rule reads it.
 */
import type { DomainIndex, ResolvedPath, TypeInfo } from '../domain/index.js';
import { NUMERIC_PRIMITIVES, TEMPORAL_PRIMITIVES } from '../domain/index.js';
import type { Conflicts } from '../check/conflicts.js';
import type { Condition, Distribution, Scenario } from '../scenario/model.js';
import { Vocabulary, VocabularyError, builtInLocales, canonicalLocale } from '../vocab/index.js';
import { compileGrammar, type CompiledGrammar } from '../vocab/grammar.js';
import { columnsUnder } from './columns.js';
import type { EntityPlan } from './plan.js';

/** The one declared reference a condition, a grammar's `by` or a copy reads through. */
export interface Via {
    /** The reference's name on the entity (`customer`), as the generator's site links it. */
    reference: string;
    /** The foreign-key column that holds the target's id (`customer_id`). */
    column: string;
    /** The entity reached. */
    target: string;
}

/** A condition resolved against the row it reads. */
export interface When {
    /** `Product.category = electronics`, as declared. */
    source: string;
    /** The field read, as declared (`Order.shippingAddress.country`). */
    field: string;
    /** The field belongs to the `per` parent's row rather than the row itself (with `via`: the parent's reference is read). */
    parent: boolean;
    /** The field belongs to the row one declared reference reaches (of the row, or of its per parent); `segments` are then on that row. */
    via?: Via;
    /** Segments to read on the row object. */
    segments: string[];
    /** The flattened column, for the certificate's SQL. */
    column: string;
    /** The stored value the row must carry: an enum literal, a text, a whole number, a boolean. */
    literal: string | number | boolean;
}

/** A `from` rule resolved: the value is read on the referenced row and copied whole. */
export interface Copy {
    /** The path as declared (`Order.customer.shippingAddress`). */
    source: string;
    via: Via;
    /** Segments to read on the referenced row (`['shippingAddress']`, `['price', 'amount']`). */
    segments: string[];
    /** The field is a value type: every member is copied (and asked about). */
    value: boolean;
    /**
     * The source is the target's identity while the field is the identity's value type: the row keeps its identity
     * as one scalar (`segments`), which the value's single member, named here, takes.
     */
    member?: string;
}

export interface Rule {
    hint: Distribution;
    when?: When;
    /** among: the stored values to draw from and, when weighted, their cumulative weights. */
    among?: { values: (string | number | boolean)[]; cdf?: number[] };
    /** from: the referenced row's value, copied. */
    copy?: Copy;
}

/** A field's rules: the default (no `when`) and the conditional ones, in declaration order. */
export interface FieldRules {
    default?: Rule;
    when: Rule[];
}

/** A grammar bound to a field, and how the start symbol is chosen. */
export interface GrammarPlan {
    grammar: CompiledGrammar;
    by?: {
        field: string;
        parent: boolean;
        /** The field belongs to the row one declared reference reaches; `segments` are then on that row. */
        via?: Via;
        segments: string[];
        column: string;
        /** The start symbol by stored value (enums, booleans); absent for text, whose value names the symbol when one exists. */
        startOf?: Map<string, string>;
    };
}

export interface RealismPlan {
    vocabulary: Vocabulary;
    /** Word lists by field path. */
    words: Map<string, string[]>;
    /** Unconditional uniform, lognormal and zipf hints by field path (what references, curves and the generator spec read). */
    hints: Map<string, Distribution>;
    /** Every accepted rule by field path, conditional or not. */
    rules: Map<string, FieldRules>;
    /** Grammars by field path. */
    grammars: Map<string, GrammarPlan>;
    /** Per entity with rules that read its own fields, or late fields: its top-level fields in generation order. */
    fieldOrder: Map<string, string[]>;
    /** Per entity: the top-level fields drawn after the references are chosen (a copy, a rule or a grammar through a reference, and what reads them). */
    lateFields: Map<string, Set<string>>;
}

const SHAPES = new Set(['uniform', 'lognormal', 'zipf', 'among', 'from']);
const PARAMS: Record<string, string[]> = { uniform: [], lognormal: ['median', 'sigma'], zipf: ['exponent'], among: ['values'], from: ['source'] };

/** Two leaves a value moves between unchanged: the same primitive, the same value type, the same enum. */
const sameType = (a: TypeInfo, b: TypeInfo): boolean => a.kind === b.kind && a.name === b.name && (a.kind === 'primitive' || a.kind === 'enum' || a.kind === 'value');

/** What fixes a column of a generated entity, for SYN-W013. */
export interface ColumnOwner {
    /** An outcome that sets the column's values exactly (share, rate, mix): a shape has nothing left to decide. */
    exact?: string;
    /** An outcome that fixes the column's sum (curve, total, rollup): a shape decides only how it is split. */
    sum?: string;
    /** A given supplies the column. */
    given?: string;
    /** An invariant computes the column. */
    derived?: string;
}

/** The pack the scenario names, or the default when it names none it can have (planRealism reports why). */
export function vocabularyOf(scenario: Scenario): Vocabulary {
    const v = scenario.vocabulary;
    try {
        return Vocabulary.resolve(v?.locale, typeof v?.pack === 'object' ? v.pack : undefined);
    } catch {
        return Vocabulary.resolve();
    }
}

/** The declared value as the row stores it, or a reason it cannot be one of the field's. */
function literalOf(index: DomainIndex, r: ResolvedPath, value: string | number | boolean): { literal?: string | number | boolean; why?: string } {
    const leaf = r.leaf;
    if (leaf.kind === 'enum') {
        const members = index.enumMembers(leaf.name);
        const text = String(value);
        if (members.includes(text)) return { literal: index.enumLiteral(leaf.name, text) };
        const byLiteral = members.find(m => index.enumLiteral(leaf.name, m) === text);
        if (byLiteral) return { literal: text };
        return { why: `${text} is not a member of ${leaf.name} (${members.join(', ')})` };
    }
    if (leaf.kind === 'primitive') {
        if (leaf.primitive === 'boolean') {
            if (typeof value === 'boolean') return { literal: value };
            if (value === 'true' || value === 'false') return { literal: value === 'true' };
            return { why: `${JSON.stringify(value)} is not a boolean` };
        }
        if (NUMERIC_PRIMITIVES.has(leaf.name)) {
            const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
            if (!Number.isFinite(n)) return { why: `${JSON.stringify(value)} is not a number` };
            if ((leaf.primitive === 'int' || leaf.primitive === 'long') && !Number.isInteger(n)) return { why: `${n} is not a whole number` };
            return { literal: n };
        }
        if (leaf.primitive === 'string' || leaf.primitive === 'text') return { literal: String(value) };
    }
    return { why: `${r.leaf.raw} is neither an enum, a boolean, a number nor text` };
}

const WORD_PRIMITIVE = (leaf: ResolvedPath['leaf']) => (leaf.kind === 'collection' && leaf.element ? leaf.element : leaf);

export function planRealism(index: DomainIndex, scenario: Scenario, byName: Map<string, EntityPlan>, conflicts: Conflicts, ownerOf: (ep: EntityPlan, column: string) => ColumnOwner): RealismPlan {
    const v = scenario.vocabulary;
    let vocabulary = Vocabulary.resolve();
    if (v?.locale !== undefined && !canonicalLocale(v.locale) && !(typeof v.pack === 'object')) {
        conflicts.error('SYN-E024', `Unknown locale "${v.locale}".`, [`vocabulary: locale ${v.locale}`], { remedy: `Built-in packs: ${builtInLocales().join(', ')}; a language alone (fr, de, en, es, it, nl) names its usual region. For another locale, write a pack file and name it with \`pack\`.` });
    } else if (typeof v?.pack === 'string') {
        conflicts.error('SYN-E024', `The pack file "${v.pack}" was not read.`, [`vocabulary: pack "${v.pack}"`], { remedy: 'The CLI and the MCP server read pack files next to the scenario; in the browser, pass the pack document itself.' });
    } else {
        try {
            vocabulary = Vocabulary.resolve(v?.locale, typeof v?.pack === 'object' ? v.pack : undefined);
        } catch (e) {
            if (!(e instanceof VocabularyError)) throw e;
            conflicts.error('SYN-E024', e.message, [v?.pack ? 'vocabulary: pack' : `vocabulary: locale ${v?.locale}`]);
        }
    }

    const entityOf = (path: string, decl: string): EntityPlan | undefined => {
        const head = path.split('.')[0];
        const ep = byName.get(head);
        if (!ep) {
            conflicts.error(index.rowSource(head) ? 'SYN-E003' : 'SYN-E001', `"${head}" in "${path}" is not a generated entity.`, [decl], {
                remedy: index.rowSource(head) ? `Add a population for ${head}.` : undefined,
            });
        }
        return ep;
    };
    const resolve = (path: string, decl: string): ResolvedPath | undefined => {
        const r = index.resolve(path);
        if (!r || r.segments.length === 0) conflicts.error('SYN-E005', `Path "${path}" does not resolve in the domain.`, [decl]);
        return r && r.segments.length ? r : undefined;
    };
    const constraintsOf = (r: ResolvedPath) => {
        const field = r.hops[r.hops.length - 1].field;
        return field ? index.constraintsOf(field) : { raw: [] as string[] };
    };
    /** Values of a text field that break its length or pattern. */
    const offendersOf = (values: string[], c: ReturnType<typeof constraintsOf>): string[] => {
        const offenders: string[] = [];
        let re: RegExp | undefined;
        try {
            re = 'pattern' in c && c.pattern ? new RegExp(c.pattern) : undefined;
        } catch {
            re = undefined;
        }
        for (const x of values) {
            if ('maxLength' in c && c.maxLength !== undefined && x.length > c.maxLength) offenders.push(`"${x}" is longer than maxLength(${c.maxLength})`);
            else if ('minLength' in c && c.minLength !== undefined && x.length < c.minLength) offenders.push(`"${x}" is shorter than minLength(${c.minLength})`);
            else if (re && !re.test(x)) offenders.push(`"${x}" does not match pattern(${'pattern' in c ? c.pattern : ''})`);
            if (offenders.length > 3) break;
        }
        return offenders;
    };
    const isReferenceColumn = (ep: EntityPlan, r: ResolvedPath): boolean => {
        const last = r.hops[r.hops.length - 1];
        return (!!last.reference && r.leaf.kind !== 'collection') || (!!last.field && r.leaf.kind === 'entity' && r.segments.length === 1) || (r.segments.length === 1 && ep.inferredFks.some(f => f.column === r.segments[0])) || (!!r.column && ep.singleRefs.some(s => s.column === r.column));
    };
    /** Edges a rule or a grammar adds to an entity's field order: the top-level field read, then the one set. */
    const edges = new Map<string, { from: string; to: string; decl: string }[]>();
    const dependsOn = (ep: EntityPlan, read: string, set: string, decl: string) => {
        const list = edges.get(ep.name) ?? [];
        list.push({ from: read, to: set, decl });
        edges.set(ep.name, list);
    };
    /** The top-level fields drawn after the references are chosen, per entity. */
    const lateFields = new Map<string, Set<string>>();
    const markLate = (ep: EntityPlan, field: string) => {
        const set = lateFields.get(ep.name) ?? new Set<string>();
        set.add(field);
        lateFields.set(ep.name, set);
    };
    /** The declared single reference (or entity-typed field) of `ep` a path segment names, as the generator links it. */
    const referenceHop = (ep: EntityPlan, name: string): { via: Via; deferred: boolean } | undefined => {
        const ref = ep.singleRefs.find(s => (s.reference?.name ?? s.fieldName) === name);
        return ref ? { via: { reference: name, column: ref.column, target: ref.target }, deferred: !!ref.deferred } : undefined;
    };
    /** The hops of a path that leave the row: a reference, an entity-typed field, a collection of rows. */
    const crossings = (r: ResolvedPath) => r.hops.filter(h => !!h.reference || h.type.kind === 'entity' || (h.type.kind === 'collection' && !!h.type.element && (h.type.element.kind === 'value' || h.type.element.kind === 'entity')));

    /**
     * A field of the row itself, of its per parent or of the row one declared
     * reference reaches, that a rule or a grammar reads: resolved, typed, and
     * ordered before the field it decides (which is late when a reference is read).
     */
    const readField = (ep: EntityPlan, path: string, decl: string, what: string, target: ResolvedPath): { owner: EntityPlan; r: ResolvedPath; parent: boolean; via?: Via } | undefined => {
        const segs = path.split('.');
        const head = segs[0];
        const parent = !!ep.per && head === ep.per.parent && head !== ep.name;
        if (head !== ep.name && !parent) {
            conflicts.error('SYN-E025', `${what} reads ${path}, which is not a field of ${ep.name}${ep.per ? ` nor of its parent ${ep.per.parent}` : ''}.`, [decl], { remedy: `A condition reads a field of the row itself, of its per parent or through one of its references; write ${ep.name}.<field>${ep.per ? `, ${ep.per.parent}.<field>` : ''} or ${ep.name}.<reference>.<field>.` });
            return undefined;
        }
        const owner = parent ? byName.get(ep.per!.parent) : ep;
        if (!owner) return undefined;
        if (segs.length > 2 && owner.inferredFks.some(f => f.column === segs[1])) {
            conflicts.error('SYN-E025', `${what} reads ${path}, through an inferred key; a declared reference is read.`, [decl], { remedy: `Declare the relationship in the domain (references { ${segs[1].replace(/Id$/, '')} : … }) and read through it.` });
            return undefined;
        }
        const r = resolve(path, decl);
        if (!r) return undefined;
        if (isReferenceColumn(owner, r)) {
            conflicts.error('SYN-E025', `${what} reads ${path}, a reference.`, [decl], { remedy: 'Read an enum, boolean, whole-number or text field; a reference is chosen after the fields.' });
            return undefined;
        }
        let via: Via | undefined;
        let stored = r;
        let storedOn: EntityPlan | undefined = owner;
        if (r.viaReference || !r.column) {
            const crossed = crossings(r);
            if (crossed.length > 1) {
                conflicts.error('SYN-E025', `${what} reads ${path}, which crosses two references.`, [decl], { remedy: 'Read a field of the row, of its per parent, or of the row one of their references reaches.' });
                return undefined;
            }
            const hop = referenceHop(owner, r.segments[0]);
            if (!hop || crossed[0] !== r.hops[0]) {
                conflicts.error('SYN-E025', `${what} reads ${path}, through a collection.`, [decl], { remedy: 'Read a field of the row, of its per parent, or of the row one single reference reaches.' });
                return undefined;
            }
            if (hop.deferred) {
                conflicts.error('SYN-E025', `${what} reads ${path}, through ${owner.name}.${hop.via.reference}, which is filled after both tables exist (SYN-W008).`, [decl], { remedy: 'Read through the other side of the cycle, or a field the row stores itself.' });
                return undefined;
            }
            const onTarget = index.resolve([hop.via.target, ...r.segments.slice(1)].join('.'));
            if (!onTarget?.column) {
                conflicts.error('SYN-E025', `${what} reads ${path}, which crosses a reference.`, [decl], { remedy: 'Read a field the referenced row stores itself.' });
                return undefined;
            }
            via = hop.via;
            stored = onTarget;
            storedOn = byName.get(hop.via.target);
        }
        const own = storedOn ? ownerOf(storedOn, stored.column!) : {};
        if (own.derived) {
            conflicts.error('SYN-E025', `${what} reads ${path}, which ${own.derived}: it is computed after the fields are drawn.`, [decl], { remedy: 'Read a field the row stores, or the one the derivation reads.' });
            return undefined;
        }
        const leaf = stored.leaf;
        const readable = leaf.kind === 'enum' || (leaf.kind === 'primitive' && (leaf.primitive === 'boolean' || leaf.primitive === 'string' || leaf.primitive === 'text' || leaf.primitive === 'int' || leaf.primitive === 'long'));
        if (!readable) {
            conflicts.error('SYN-E025', `${what} reads ${path}, a ${leaf.raw}: conditions read enums, booleans, whole numbers and text.`, [decl]);
            return undefined;
        }
        if (!parent && !via && r.segments[0] === target.segments[0]) {
            conflicts.error('SYN-E025', `${what} reads ${path}, inside the value it decides.`, [decl], { remedy: `Read a sibling field of ${ep.name} instead; the fields of one value are drawn together.` });
            return undefined;
        }
        if (!parent && !via) dependsOn(ep, r.segments[0], target.segments[0], decl);
        // the row's own references are chosen after its fields; the parent's were chosen with the parent
        if (via && !parent) markLate(ep, target.segments[0]);
        return { owner: storedOn ?? owner, r: stored, parent, via };
    };

    /**
     * The source of a copy: a path from the entity through exactly one declared
     * reference, then a field of the target of the field's own type.
     */
    const resolveCopy = (ep: EntityPlan, d: Distribution, r: ResolvedPath, decl: string, refuse: (why: string, remedy?: string) => void, neverApplies: (why: string) => void): Copy | undefined => {
        const source = d.source ?? '';
        const segs = source.split('.');
        if (segs[0] !== ep.name) {
            refuse(`the source is a path from ${segs[0]}, not from ${ep.name}`, `A copy reads through a reference of the row: ${ep.name}.<reference>.<field>.`);
            return undefined;
        }
        if (segs.length > 2 && ep.inferredFks.some(f => f.column === segs[1])) {
            refuse('the source is an inferred key; a declared reference is read', `Declare the relationship in the domain (references { ${segs[1].replace(/Id$/, '')} : … }) and copy through it.`);
            return undefined;
        }
        const sr = resolve(source, decl);
        if (!sr) return undefined;
        if (!sr.viaReference) {
            refuse('the source stays on the row; a copy reads through a reference (Order.customer.shippingAddress)');
            return undefined;
        }
        const crossed = crossings(sr);
        if (crossed.length > 1) {
            refuse('the source crosses two references; one is read');
            return undefined;
        }
        const hop = referenceHop(ep, sr.segments[0]);
        if (!hop || crossed[0] !== sr.hops[0]) {
            refuse('a collection is not copied');
            return undefined;
        }
        if (hop.deferred) {
            refuse(`the source crosses ${ep.name}.${hop.via.reference}, which is filled after both tables exist (SYN-W008); the row is made before its target`, 'Copy through the other side of the cycle.');
            return undefined;
        }
        // the rest of the path, on the target (the reference alone names the target's row: never the field's type)
        const onTarget = sr.segments.length > 1 ? index.resolve([hop.via.target, ...sr.segments.slice(1)].join('.')) : undefined;
        if (onTarget?.leaf.kind === 'collection') {
            refuse('a collection is not copied');
            return undefined;
        }
        if (!onTarget?.column || !sameType(r.leaf, onTarget.leaf)) {
            refuse(`the source is a ${(onTarget ?? sr).leaf.raw} while the field is a ${r.leaf.raw}`);
            return undefined;
        }
        // the target's identity is one scalar in its row whatever its type: a value type of one member is that member
        let segments = onTarget.segments;
        let member: string | undefined;
        const identity = index.rowSource(hop.via.target)?.identity;
        const idType = identity && segments[0] === identity.name ? index.typeOf(identity.type) : undefined;
        if (identity && idType?.kind === 'value') {
            const members = index.values.get(idType.name)?.fields ?? [];
            if (members.length !== 1) {
                refuse(`${hop.via.target}.${identity.name} is the identity, which a row keeps as one value, and ${idType.name} has ${members.length} members`, `Copy a field of ${hop.via.target} other than its identity.`);
                return undefined;
            }
            if (segments.length === 1) member = members[0].name;
            segments = [identity.name];
        }
        if (!byName.get(hop.via.target)) {
            neverApplies(`no ${hop.via.target} is generated, so ${ep.name}.${hop.via.reference} stays empty`);
            return undefined;
        }
        return { source, via: hop.via, segments, value: r.leaf.kind === 'value', ...(member !== undefined ? { member } : {}) };
    };

    // --- word lists --------------------------------------------------------------
    const words = new Map<string, string[]>();
    for (const w of v?.words ?? []) {
        const decl = `vocabulary: ${w.field} words${w.file ? ` "${w.file}"` : ''}`;
        if (words.has(w.field)) {
            conflicts.error('SYN-E024', `${w.field} has two word lists.`, [decl]);
            continue;
        }
        const ep = entityOf(w.field, decl);
        const r = resolve(w.field, decl);
        if (!ep || !r) continue;
        const leaf = WORD_PRIMITIVE(r.leaf);
        if (r.viaReference || !(leaf.kind === 'primitive' && (leaf.primitive === 'string' || leaf.primitive === 'text'))) {
            conflicts.error('SYN-E024', `Words apply to text fields; ${w.field} is ${r.viaReference ? 'reached through a reference' : `a ${r.leaf.raw}`}.`, [decl], {
                remedy: r.viaReference ? 'Declare the list on the entity that owns the field.' : 'Use a distribution for numbers, dates and enums; enum members come from the domain.',
            });
            continue;
        }
        if (w.values === undefined) {
            conflicts.error('SYN-E024', `The word list file "${w.file ?? '?'}" was not read.`, [decl], { remedy: 'The CLI and the MCP server read word list files next to the scenario; elsewhere, give the values inline.' });
            continue;
        }
        const values = w.values.map(x => (typeof x === 'string' ? x.trim() : x)).filter(x => x !== '');
        if (!values.length || values.some(x => typeof x !== 'string')) {
            conflicts.error('SYN-E024', `The word list of ${w.field} must hold at least one text value, and only text.`, [decl]);
            continue;
        }
        const field = r.hops[r.hops.length - 1].field;
        const c = constraintsOf(r);
        const offenders = offendersOf(values as string[], c);
        if (offenders.length) {
            conflicts.error('SYN-E024', `The word list of ${w.field} breaks the field's constraints: ${offenders.slice(0, 3).join('; ')}${offenders.length > 3 ? '; …' : ''}.`, [decl, `${r.root.name}.${r.segments.join('.')} : ${field?.type ?? ''} ${(field?.constraints ?? []).join(' ')}`.trim()]);
            continue;
        }
        const distinct = new Set(values as string[]).size;
        if ('unique' in c && c.unique && ep.mode === 'count' && ep.count !== undefined && distinct < ep.count) {
            conflicts.error('SYN-E024', `${w.field} is unique but its word list has ${distinct} distinct values for ${ep.count} rows.`, [decl, `populations: ${ep.name} count ${ep.count}`], { arithmetic: `${distinct} < ${ep.count}`, remedy: 'Add words, or lower the count.' });
            continue;
        }
        const column = r.column ?? '';
        const own = ownerOf(ep, column);
        if (own.given) conflicts.warning('SYN-W013', `The word list of ${w.field} never applies: ${own.given} supplies the column.`, [decl, own.given]);
        words.set(w.field, values as string[]);
    }

    // --- grammars ------------------------------------------------------------------
    const grammars = new Map<string, GrammarPlan>();
    for (const g of v?.grammars ?? []) {
        const decl = `vocabulary: ${g.field} grammar${g.file ? ` "${g.file}"` : ''}${g.by ? ` by ${g.by}` : ''}`;
        if (grammars.has(g.field)) {
            conflicts.error('SYN-E024', `${g.field} has two grammars.`, [decl]);
            continue;
        }
        if (words.has(g.field)) {
            conflicts.error('SYN-E024', `${g.field} has both a word list and a grammar.`, [decl, `vocabulary: ${g.field} words`], { remedy: 'Keep one: a list of values, or a grammar that composes them.' });
            continue;
        }
        const ep = entityOf(g.field, decl);
        const r = resolve(g.field, decl);
        if (!ep || !r) continue;
        const leaf = WORD_PRIMITIVE(r.leaf);
        if (r.viaReference || !(leaf.kind === 'primitive' && (leaf.primitive === 'string' || leaf.primitive === 'text'))) {
            conflicts.error('SYN-E024', `A grammar applies to a text field; ${g.field} is ${r.viaReference ? 'reached through a reference' : `a ${r.leaf.raw}`}.`, [decl], {
                remedy: r.viaReference ? 'Declare the grammar on the entity that owns the field.' : 'Grammars compose text; shape numbers and enums with a distribution.',
            });
            continue;
        }
        if (g.rules === undefined) {
            conflicts.error('SYN-E024', `The grammar file "${g.file ?? '?'}" was not read.`, [decl], { remedy: 'The CLI and the MCP server read grammar files next to the scenario; elsewhere, give the rules inline.' });
            continue;
        }
        const compiled = compileGrammar(g.rules);
        if (!compiled.grammar) {
            conflicts.error('SYN-E024', `The grammar of ${g.field} is not one: ${compiled.problems.slice(0, 3).join('; ')}${compiled.problems.length > 3 ? '; …' : ''}.`, [decl], { remedy: 'A grammar is a JSON object: each key a symbol, each value a list of texts in which #symbol# names another symbol.' });
            continue;
        }
        const rules = compiled.grammar.rules;
        const plan: GrammarPlan = { grammar: compiled.grammar };
        if (g.by !== undefined) {
            const read = readField(ep, g.by, decl, `The grammar of ${g.field}`, r);
            if (!read) continue;
            const by = read.r;
            let startOf: Map<string, string> | undefined;
            const missing: string[] = [];
            if (by.leaf.kind === 'enum') {
                startOf = new Map();
                for (const m of index.enumMembers(by.leaf.name)) {
                    const symbol = rules.has(m) ? m : rules.has('origin') ? 'origin' : undefined;
                    if (symbol) startOf.set(String(index.enumLiteral(by.leaf.name, m)), symbol);
                    else missing.push(m);
                }
            } else if (by.leaf.kind === 'primitive' && by.leaf.primitive === 'boolean') {
                startOf = new Map();
                for (const b of ['true', 'false']) {
                    const symbol = rules.has(b) ? b : rules.has('origin') ? 'origin' : undefined;
                    if (symbol) startOf.set(b, symbol);
                    else missing.push(b);
                }
            } else if (!rules.has('origin')) missing.push('origin');
            if (missing.length) {
                conflicts.error('SYN-E024', `The grammar of ${g.field} has no symbol for ${g.by} = ${missing.join(', ')}, and no origin to fall back on.`, [decl], { remedy: `Add a symbol named after each value of ${g.by}, or an origin.` });
                continue;
            }
            plan.by = { field: g.by, parent: read.parent, ...(read.via ? { via: read.via } : {}), segments: by.segments, column: by.column!, ...(startOf ? { startOf } : {}) };
        } else if (!rules.has('origin')) {
            conflicts.error('SYN-E024', `The grammar of ${g.field} has no origin symbol.`, [decl], { remedy: 'Name the start symbol origin, or say which field names it with `by`.' });
            continue;
        }
        const own = ownerOf(ep, r.column ?? '');
        if (own.given) conflicts.warning('SYN-W013', `The grammar of ${g.field} never applies: ${own.given} supplies the column.`, [decl, own.given]);
        grammars.set(g.field, plan);
    }

    // --- distribution rules -------------------------------------------------------
    const hints = new Map<string, Distribution>();
    const rules = new Map<string, FieldRules>();
    const seen = new Set<string>();
    for (const d of scenario.distributions ?? []) {
        const whenText = d.when ? ` when ${d.when.field} = ${typeof d.when.value === 'string' ? d.when.value : String(d.when.value)}` : '';
        const decl = `distributions: ${d.field}${whenText} ${d.shape}`;
        const key = `${d.field}${d.when ? ` when ${d.when.field} = ${JSON.stringify(d.when.value)}` : ''}`;
        if (seen.has(key)) {
            conflicts.error('SYN-E025', `${d.field} has two distributions${d.when ? ` for ${d.when.field} = ${String(d.when.value)}` : ''}.`, [decl]);
            continue;
        }
        seen.add(key);
        if (!SHAPES.has(d.shape)) {
            conflicts.error('SYN-E025', `Unknown shape "${String(d.shape)}".`, [decl], { remedy: 'Shapes: uniform, lognormal, zipf, among, from.' });
            continue;
        }
        const extra = (['median', 'sigma', 'exponent', 'source', 'values'] as const).filter(k => d[k] !== undefined && !PARAMS[d.shape].includes(k));
        if (extra.length) {
            conflicts.error('SYN-E025', `${d.shape} takes ${PARAMS[d.shape].length ? PARAMS[d.shape].join(' and ') : 'no parameter'}, not ${extra.join(' or ')}.`, [decl]);
            continue;
        }
        if (d.shape === 'from' && !d.source) {
            conflicts.error('SYN-E025', `from needs the path it copies.`, [decl], { remedy: `Write ${d.field} from ${d.field.split('.')[0]}.<reference>.<field>.` });
            continue;
        }
        if (d.sigma !== undefined && !(Number.isFinite(d.sigma) && d.sigma > 0 && d.sigma <= 5)) {
            conflicts.error('SYN-E025', `sigma must be a number in (0, 5], got ${d.sigma}.`, [decl]);
            continue;
        }
        if (d.median !== undefined && !(Number.isFinite(d.median) && d.median > 0)) {
            conflicts.error('SYN-E025', `A lognormal median is a positive number, got ${d.median}.`, [decl]);
            continue;
        }
        if (d.exponent !== undefined && !(Number.isFinite(d.exponent) && d.exponent > 0 && d.exponent <= 5)) {
            conflicts.error('SYN-E025', `A Zipf exponent is a number in (0, 5], got ${d.exponent}.`, [decl]);
            continue;
        }
        if (d.shape === 'among' && (d.values === undefined || (Array.isArray(d.values) ? d.values.length === 0 : Object.keys(d.values).length === 0))) {
            conflicts.error('SYN-E025', `among needs the values to draw from.`, [decl], { remedy: 'Write among [ a, b ] or among [ a: 70%, b: 30% ].' });
            continue;
        }
        const ep = entityOf(d.field, decl);
        const r = resolve(d.field, decl);
        if (!ep || !r) continue;
        const last = r.hops[r.hops.length - 1];
        const reference = (last.reference && r.leaf.kind !== 'collection') || (last.field && r.leaf.kind === 'entity' && r.segments.length === 1) || (r.segments.length === 1 && ep.inferredFks.some(f => f.column === r.segments[0]));
        const refuse = (why: string, remedy?: string) => conflicts.error('SYN-E025', `${d.shape} does not fit ${d.field}${whenText}: ${why}.`, [decl], remedy ? { remedy } : {});
        const neverApplies = (why: string, source?: string, remedy?: string) => conflicts.warning('SYN-W013', `The ${d.shape} shape of ${d.field}${whenText} never applies: ${why}.`, source ? [decl, source] : [decl], remedy ? { remedy } : {});
        const accept = (rule: Rule) => {
            const fr = rules.get(d.field) ?? { when: [] };
            if (rule.when) fr.when.push(rule);
            else {
                fr.default = rule;
                if (d.shape !== 'among' && d.shape !== 'from') hints.set(d.field, d);
            }
            rules.set(d.field, fr);
            if (rule.copy) markLate(ep, r.segments[0]);
        };
        // the condition, before the shape: it decides the order the fields are drawn in
        let when: When | undefined;
        if (d.when) {
            if (reference) {
                refuse('a reference takes a shape without a condition', 'Drop the `when`: which row is referenced is chosen after the fields.');
                continue;
            }
            const read = readField(ep, d.when.field, decl, `The rule on ${d.field}`, r);
            if (!read) continue;
            const lit = literalOf(index, read.r, d.when.value);
            if (lit.literal === undefined) {
                conflicts.error('SYN-E025', `The rule on ${d.field} compares ${d.when.field} with ${String(d.when.value)}: ${lit.why}.`, [decl]);
                continue;
            }
            when = { source: `${d.when.field} = ${String(d.when.value)}`, field: d.when.field, parent: read.parent, ...(read.via ? { via: read.via } : {}), segments: read.r.segments, column: read.r.column!, literal: lit.literal };
        }
        if (reference) {
            if (r.segments.length !== 1) refuse('a reference shape is declared on the referencing entity', `Write ${ep.name}.${last.name}.`);
            else if (d.shape === 'from') refuse('a reference takes uniform or zipf', 'Which row is referenced is chosen after the fields; copy a field of the referenced row instead.');
            else if (d.shape === 'lognormal' || d.shape === 'among') refuse('a reference takes uniform or zipf (some rows are referenced far more often)');
            else accept({ hint: d });
            continue;
        }
        if (d.shape === 'from' && r.hops.length === 1 && last.identity) {
            refuse('the identity is not copied');
            continue;
        }
        if (r.viaReference || !r.column) {
            refuse('the path crosses a reference', 'Declare the shape on the entity that owns the column.');
            continue;
        }
        const leaf = r.leaf;
        if (d.shape === 'from') {
            if (leaf.kind === 'collection') {
                refuse('a collection is not copied');
                continue;
            }
            // a copy of a value type sets every member: what owns any of its columns owns the copy
            const owned = (leaf.kind === 'value' ? columnsUnder(ep, index, r.segments).map(c => c.name) : [r.column]).map(c => ownerOf(ep, c)).find(o => o.given || o.derived || o.exact || o.sum);
            if (owned?.given) neverApplies(`${owned.given} supplies the column`, owned.given);
            else if (owned?.derived) neverApplies(owned.derived, undefined, 'Copy into the columns it is computed from instead.');
            else if (owned?.exact) neverApplies(`${owned.exact} sets the column`, owned.exact);
            else if (owned?.sum) neverApplies(`${owned.sum} fixes the column's sum, which a copy cannot meet`, owned.sum);
            else {
                const copy = resolveCopy(ep, d, r, decl, refuse, why => neverApplies(why));
                if (copy) accept({ hint: d, when, copy });
            }
            continue;
        }
        const own = ownerOf(ep, r.column);
        if (own.given) {
            neverApplies(`${own.given} supplies the column`, own.given);
            continue;
        }
        if (own.derived) {
            neverApplies(own.derived, undefined, 'Shape the columns it is computed from instead (for a line price, the order total it is split from).');
            continue;
        }
        if (d.shape === 'among') {
            if (own.exact) {
                neverApplies(`${own.exact} sets the column`, own.exact);
                continue;
            }
            if (own.sum) {
                neverApplies(`${own.sum} fixes the column's sum, which fixed values cannot meet`, own.sum);
                continue;
            }
            const among = resolveAmong(d, r, ep);
            if (!among) continue;
            accept({ hint: d, when, among });
            continue;
        }
        if (leaf.kind === 'primitive' && NUMERIC_PRIMITIVES.has(leaf.name)) {
            const integer = leaf.name === 'int' || leaf.name === 'long';
            const b = index.effectiveBounds(r.root, r.segments.join('.'), false);
            if (d.shape === 'zipf' && !integer) {
                refuse('zipf ranks whole numbers; this is a decimal', 'Use lognormal for skewed amounts.');
                continue;
            }
            if (d.shape === 'zipf' && (b.min === undefined || b.max === undefined) && !own.sum) {
                refuse('zipf needs the field\'s range (min and max)', `Bound ${d.field} in the domain, e.g. range(1, 20).`);
                continue;
            }
            if (d.median !== undefined && ((b.min !== undefined && d.median < b.min) || (b.max !== undefined && d.median > b.max))) {
                conflicts.error('SYN-E025', `The median ${d.median} of ${d.field}${whenText} lies outside its bounds [${b.min ?? '-∞'}, ${b.max ?? '∞'}].`, [decl, ...b.sources]);
                continue;
            }
            if (own.exact) {
                neverApplies(`${own.exact} sets the column`, own.exact);
                continue;
            }
            if (own.sum && d.median !== undefined) {
                conflicts.warning('SYN-W013', `The median of ${d.field}${whenText} is ignored: ${own.sum} fixes the column's sum, so only the shape of the split (sigma) applies.`, [decl, own.sum]);
            }
            accept({ hint: d, when });
            continue;
        }
        if (leaf.kind === 'primitive' && TEMPORAL_PRIMITIVES.has(leaf.name)) {
            if (d.shape !== 'uniform') refuse('dates spread uniformly over the horizon; their periods are set with curves and rates');
            else accept({ hint: d, when });
            continue;
        }
        if (leaf.kind === 'enum') {
            if (d.shape === 'lognormal') refuse('an enum takes zipf (over its members in declared order), uniform, or among');
            else if (own.exact) neverApplies(`${own.exact} sets the split exactly`, own.exact);
            else accept({ hint: d, when });
            continue;
        }
        if (leaf.kind === 'primitive' && (leaf.primitive === 'string' || leaf.primitive === 'text')) {
            if (d.shape === 'lognormal') refuse('text takes zipf (over its word list, first word most frequent), uniform, or among');
            else if (!(v?.words ?? []).some(w => w.field === d.field)) refuse('a text field has a shape only over its word list', `Add \`${d.field} words …\` to the vocabulary, or draw among fixed values with \`among\`.`);
            else accept({ hint: d, when });
            continue;
        }
        refuse(`it is ${leaf.kind === 'primitive' ? `a ${leaf.name}` : `a ${leaf.raw}`}`, 'Shapes apply to numbers, dates, enums, booleans, word-listed text and references.');
    }

    // --- late fields: a field whose rule or grammar reads a late field is late too -----
    for (const [entity, late] of lateFields) {
        const list = edges.get(entity) ?? [];
        for (let grew = true; grew; ) {
            grew = false;
            for (const e of list) {
                if (late.has(e.from) && !late.has(e.to)) {
                    late.add(e.to);
                    grew = true;
                }
            }
        }
    }

    // --- the order fields are drawn in ------------------------------------------------
    // one order per entity, early fields drawn in the field loop and late ones after the references, each in this order
    const fieldOrder = new Map<string, string[]>();
    for (const entity of new Set([...edges.keys(), ...lateFields.keys()])) {
        const list = edges.get(entity) ?? [];
        const ep = byName.get(entity);
        if (!ep) continue;
        const names = (ep.construct.fields ?? []).map(f => f.name);
        const after = new Map<string, Set<string>>();
        for (const e of list) {
            if (e.from === e.to) continue;
            const s = after.get(e.to) ?? new Set();
            s.add(e.from);
            after.set(e.to, s);
        }
        // Kahn's algorithm, declaration order as the tie-breaker: a field waits for what it reads
        const order: string[] = [];
        const placed = new Set<string>();
        let progress = true;
        while (order.length < names.length && progress) {
            progress = false;
            for (const n of names) {
                if (placed.has(n)) continue;
                const deps = after.get(n);
                if (deps && [...deps].some(dn => !placed.has(dn) && names.includes(dn))) continue;
                order.push(n);
                placed.add(n);
                progress = true;
            }
        }
        if (order.length < names.length) {
            const stuck = names.filter(n => !placed.has(n));
            const cycle = list.filter(e => stuck.includes(e.from) && stuck.includes(e.to));
            conflicts.error('SYN-E026', `The rules on ${entity} read each other in a cycle: ${cycle.map(e => `${e.to} reads ${e.from}`).join(', ')}.`, [...new Set(cycle.map(e => e.decl))], { remedy: 'Drop one condition so that each field is decided after the fields it reads.' });
            continue;
        }
        fieldOrder.set(entity, order);
    }

    return { vocabulary, words, hints, rules, grammars, fieldOrder, lateFields };

    /** The stored values an `among` draws from, or why the field cannot take them. */
    function resolveAmong(d: Distribution, r: ResolvedPath, ep: EntityPlan): Rule['among'] | undefined {
        const decl = `distributions: ${d.field}${d.when ? ` when ${d.when.field} = ${String(d.when.value)}` : ''} among`;
        const leaf = r.leaf;
        const listed = Array.isArray(d.values) ? d.values : Object.keys(d.values ?? {});
        const weights = Array.isArray(d.values) ? undefined : Object.values(d.values ?? {});
        const okType = leaf.kind === 'enum' || (leaf.kind === 'primitive' && (leaf.primitive === 'boolean' || NUMERIC_PRIMITIVES.has(leaf.name) || leaf.primitive === 'string' || leaf.primitive === 'text'));
        if (!okType) {
            conflicts.error('SYN-E025', `among does not fit ${d.field}: it is a ${leaf.raw}; among draws enum members, booleans, numbers or texts.`, [decl]);
            return undefined;
        }
        const values: (string | number | boolean)[] = [];
        for (const x of listed) {
            const lit = literalOf(index, r, x);
            if (lit.literal === undefined) {
                conflicts.error('SYN-E025', `among on ${d.field}: ${lit.why}.`, [decl]);
                return undefined;
            }
            values.push(lit.literal);
        }
        if (new Set(values.map(x => JSON.stringify(x))).size !== values.length) {
            conflicts.error('SYN-E025', `among on ${d.field} lists a value twice.`, [decl]);
            return undefined;
        }
        if (leaf.kind === 'primitive' && NUMERIC_PRIMITIVES.has(leaf.name)) {
            const b = index.effectiveBounds(r.root, r.segments.join('.'), false);
            const out = (values as number[]).filter(n => (b.min !== undefined && n < b.min) || (b.max !== undefined && n > b.max));
            if (out.length) {
                conflicts.error('SYN-E025', `among on ${d.field}: ${out.join(', ')} ${out.length > 1 ? 'lie' : 'lies'} outside its bounds [${b.min ?? '-∞'}, ${b.max ?? '∞'}].`, [decl, ...b.sources]);
                return undefined;
            }
        }
        if (leaf.kind === 'primitive' && (leaf.primitive === 'string' || leaf.primitive === 'text')) {
            const offenders = offendersOf(values as string[], constraintsOf(r));
            if (offenders.length) {
                conflicts.error('SYN-E025', `among on ${d.field} breaks the field's constraints: ${offenders.slice(0, 3).join('; ')}${offenders.length > 3 ? '; …' : ''}.`, [decl]);
                return undefined;
            }
            const c = constraintsOf(r);
            if (!d.when && 'unique' in c && c.unique && ep.mode === 'count' && ep.count !== undefined && values.length < ep.count) {
                conflicts.error('SYN-E025', `${d.field} is unique but among lists ${values.length} values for ${ep.count} rows.`, [decl, `populations: ${ep.name} count ${ep.count}`], { arithmetic: `${values.length} < ${ep.count}` });
                return undefined;
            }
        }
        if (!weights) return { values };
        if (weights.some(w => !(Number.isFinite(w) && w > 0 && w <= 1))) {
            conflicts.error('SYN-E025', `among on ${d.field}: each weight is a fraction in (0, 1].`, [decl]);
            return undefined;
        }
        const sum = weights.reduce((s, w) => s + w, 0);
        if (Math.abs(sum - 1) > 1e-6) {
            conflicts.error('SYN-E025', `among on ${d.field}: the weights sum to ${Math.round(sum * 1e6) / 1e6}, not 1.`, [decl], { arithmetic: `${weights.join(' + ')} = ${Math.round(sum * 1e6) / 1e6}` });
            return undefined;
        }
        let acc = 0;
        const cdf = weights.map(w => (acc += w));
        cdf[cdf.length - 1] = 1;
        return { values, cdf };
    }
}

/** The condition's text for a declaration or a question. */
export function whenText(w: When | undefined): string {
    return w ? ` when ${w.source}` : '';
}

export type { Condition };

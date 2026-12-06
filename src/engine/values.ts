/**
 * Scalar and value-type generation from a field's type and constraints.
 *
 * Text comes from a vocabulary pack (src/vocab): names, places, streets, phone
 * shapes and product words of one locale, or the word list a scenario gives a
 * field. Every text value forks the stream it is drawn from, so its draws never
 * shift the values drawn after it: swapping packs changes text columns only.
 * Realistic reference data is better supplied as a `given`; the LLM, when one is
 * involved, writes the scenario and word lists, never a row.
 */
import type { ConstructModel, FieldModel, InvariantModel } from '../domain/model.js';
import { DomainIndex, type FieldConstraints, type TypeInfo } from '../domain/index.js';
import { asEquality, asBound, parseExpr, render } from '../domain/expr.js';
import type { Stream } from '../rng/stream.js';
import { getPath, setPath } from './eval.js';
import { evaluateIn } from './world.js';
import { lowerFirst } from '../domain/index.js';
import type { Node } from '../domain/expr.js';
import type { Distribution } from '../scenario/model.js';
import { Vocabulary, fillShape, pickAt, slug, zipfIndex, type Lexicon, type Persona } from '../vocab/index.js';
import { expandGrammar } from '../vocab/grammar.js';
import { satisfies, type TypedFields, type Typing } from './typed.js';
import type { FieldRules, GrammarPlan, Rule } from './realism.js';

export interface GenContext {
    index: DomainIndex;
    horizon: { from: Date; to: Date };
    asOf: Date;
    nullRate: number;
    decimals: number;
    /** The scenario's pack; the default pack when absent. */
    vocabulary?: Vocabulary;
    /** Word lists by field path (`Product.name`, `Customer.shippingAddress.city`). */
    words?: Map<string, string[]>;
    /** Unconditional distribution hints by field path (references and curve splits read these). */
    hints?: Map<string, Distribution>;
    /** Every distribution rule by field path, conditional or not: fields read these. */
    rules?: Map<string, FieldRules>;
    /** Grammars by field path. */
    grammars?: Map<string, GrammarPlan>;
    /** The instances of `enum X of ValueType`, by value type: a field of that type takes one of them. */
    instances?: Map<string, Record<string, unknown>[]>;
    /** What a distribution hint should show, by field path, measured while generating (the plausibility section reads it). */
    expected?: Map<string, number>;
    /** The kind or pattern that makes each text field, when one does (src/engine/typed.ts). */
    typed?: TypedFields;
    /** The invariants of value types left false on some values, by `ValueType.invariant`: the generation warns of them (SYN-W012). */
    unmet?: Map<string, { valueType: string; invariant: string; text: string; count: number; heldBy: Set<string> }>;
}

/** Where a field is generated: its row source and the path of the value it sits in, and the row's persona. */
export interface FieldSite {
    entity: string;
    prefix: string[];
    /** The row's person and place, shared by its fields: a name, an email and an address agree. */
    persona?: () => Persona;
    /** Given rows: a field the file does not supply takes its declared `default`, always. */
    defaults?: boolean;
    /** The row as drawn so far: what a conditional rule or a grammar's `by` reads. */
    row?: () => Record<string, unknown>;
    /** The row's `per` parent, when it has one. */
    parent?: () => Record<string, unknown> | undefined;
    /** The row a declared reference of this row reaches, by the reference's name, once the references are chosen (late fields read it). */
    linked?: (reference: string) => Record<string, unknown> | undefined;
    /** The row a declared reference of the `per` parent reaches, by the reference's name (chosen with the parent). */
    parentLinked?: (reference: string) => Record<string, unknown> | undefined;
}

const sameValue = (a: unknown, b: unknown): boolean => a === b || (a !== null && a !== undefined && String(a) === String(b));

/** The row a condition or a grammar's `by` reads: the row a reference (of the row or of its parent) reaches, the per parent, or the row itself. */
const rowRead = (site: FieldSite | undefined, on: { parent: boolean; via?: { reference: string } }): Record<string, unknown> | undefined =>
    on.via ? (on.parent ? site?.parentLinked?.(on.via.reference) : site?.linked?.(on.via.reference)) : on.parent ? site?.parent?.() : site?.row?.();

/**
 * The rule that decides a field on this row: the first conditional rule whose
 * condition the row (its parent, or the row it references) satisfies, else the
 * field's default rule.
 */
export function ruleAt(ctx: GenContext, site: FieldSite | undefined, field: string): Rule | undefined {
    if (!ctx.rules?.size) return undefined;
    const path = sitePath(site, field);
    const fr = path ? ctx.rules.get(path) : undefined;
    if (!fr) return undefined;
    for (const rule of fr.when) {
        const w = rule.when!;
        const row = rowRead(site, w);
        if (row && sameValue(getPath(row, w.segments), w.literal)) return rule;
    }
    return fr.default;
}

/** One of an `among` rule's values, by weight when it has them. */
export function pickAmong(among: NonNullable<Rule['among']>, rng: Stream): string | number | boolean {
    const u = rng.uniform();
    if (!among.cdf) return among.values[Math.min(among.values.length - 1, Math.floor(u * among.values.length))];
    let i = 0;
    while (i < among.cdf.length - 1 && u >= among.cdf[i]) i++;
    return among.values[i];
}

/** The start symbol of a grammar on this row: what `by` names, else origin. */
function startSymbol(g: GrammarPlan, site: FieldSite | undefined): string {
    if (!g.by) return 'origin';
    const row = rowRead(site, g.by);
    const value = row ? getPath(row, g.by.segments) : undefined;
    if (value === null || value === undefined) return 'origin';
    const key = String(value);
    if (g.by.startOf) return g.by.startOf.get(key) ?? 'origin';
    return g.grammar.rules.has(key) ? key : 'origin';
}

/** A field's declared default as a value of its type, when it has one synthy can read. */
function defaultOf(t: TypeInfo, c: FieldConstraints, ctx: GenContext): unknown {
    return ctx.index.defaultValue(t, c);
}

let defaultVocabulary: Vocabulary | undefined;
function vocabularyOf(ctx: GenContext): Vocabulary {
    return ctx.vocabulary ?? (defaultVocabulary ??= Vocabulary.resolve());
}

/** The path a word list or a hint is declared on. */
export function sitePath(site: FieldSite | undefined, field: string): string | undefined {
    return site ? [site.entity, ...site.prefix, field].join('.') : undefined;
}

function titleCase(s: string): string {
    return s.length ? s[0].toUpperCase() + s.slice(1) : s;
}

function fitLength(s: string, c: FieldConstraints, rng: Stream, lx: Lexicon): string {
    let out = s;
    if (c.maxLength !== undefined && out.length > c.maxLength) out = out.slice(0, c.maxLength).trimEnd();
    if (c.minLength !== undefined && out.length < c.minLength) {
        while (out.length < c.minLength) out += (out ? ' ' : '') + pickAt(lx.words, rng.uniform());
        if (c.maxLength !== undefined && out.length > c.maxLength) out = out.slice(0, c.maxLength);
    }
    return out;
}

function words(rng: Stream, lx: Lexicon, n: number): string {
    const ws: string[] = [];
    for (let i = 0; i < n; i++) ws.push(pickAt(lx.words, rng.uniform()));
    return ws.join(' ');
}

const PRODUCT_OWNER = /product|item|article|catalog|sku|offer|listing|book|dish|menu/i;
const COMPANY_OWNER = /company|supplier|vendor|merchant|organi[sz]ation|business|partner|carrier|brand|employer|advertiser|agency|bank|shop|store/i;

function fill(format: string, slots: Record<string, string>): string {
    return format.replace(/\{(\w+)\}/g, (_, k: string) => slots[k] ?? '');
}

/**
 * A typed text value: the field's kind, drawn again until it satisfies the
 * field's pattern and lengths, then the pattern's own generator. Undefined when
 * neither yields one (the heuristics then do what they can).
 */
function typedText(t: Typing, c: FieldConstraints, r: Stream, p: Persona, vocab: Vocabulary): string | undefined {
    if (t.currency) return vocab.currency;
    if (t.kind?.generate) {
        // enough draws that a kind matching a share of the pattern's values almost always finds one
        const attempts = t.rate >= 1 ? 4 : Math.min(32, Math.ceil(Math.log(0.001) / Math.log(1 - t.rate)));
        for (let i = 0; i < attempts; i++) {
            const s = t.kind.generate(r, { persona: p, prefix: t.prefix, minLength: c.minLength, maxLength: c.maxLength });
            if (satisfies(s, c, t.re) && !t.kind.problem?.(s)) return s;
        }
    }
    return t.pattern?.generate(r, c);
}

/**
 * A text value. The field's word list when the scenario gives one; then its
 * kind or pattern (src/engine/typed.ts); otherwise its name and owner choose
 * what it holds: a person, a place, a product or company name, a sentence, a code.
 */
export function genString(field: FieldModel, c: FieldConstraints, rng: Stream, owner: string | undefined, ctx: GenContext, site?: FieldSite): string {
    const r = rng.fork();
    const vocab = vocabularyOf(ctx);
    const path = ctx.words?.size || ctx.rules?.size || ctx.grammars?.size ? sitePath(site, field.name) : undefined;
    const list = path ? ctx.words?.get(path) : undefined;
    const rule = ruleAt(ctx, site, field.name);
    const hint = rule?.hint;
    if (rule?.among) return String(pickAmong(rule.among, r));
    if (list?.length) {
        const pick = hint?.shape === 'zipf' ? list[zipfIndex(list.length, hint.exponent ?? 1, r.uniform())] : pickAt(list, r.uniform());
        return fitLength(pick, c, r, vocab.text);
    }
    const p = site?.persona?.() ?? vocab.persona(r);
    const lx = p.lexicon;
    const tx = p.text;
    const grammar = path ? ctx.grammars?.get(path) : undefined;
    if (grammar) {
        // a grammar's text is composed, not listed: drawn again when it misses the pattern, then kept (the certificate asks)
        let re: RegExp | undefined;
        try {
            re = c.pattern ? new RegExp(c.pattern) : undefined;
        } catch {
            re = undefined;
        }
        const start = startSymbol(grammar, site);
        let s = fitLength(expandGrammar(grammar.grammar, start, r, p), c, r, tx);
        for (let attempt = 0; re && !re.test(s) && attempt < 8; attempt++) s = fitLength(expandGrammar(grammar.grammar, start, r, p), c, r, tx);
        return s;
    }
    if (c.default !== undefined) return fitLength(c.default, c, r, tx);
    const typing = ctx.typed?.at(owner ?? '', field, site);
    if (typing) {
        const s = typedText(typing, c, r, p, vocab);
        if (s !== undefined) return s;
    }
    const name = field.name.toLowerCase();
    const ownerName = owner ?? '';
    const email = () => `${slug(p.first)}.${slug(p.last)}${p.number}@${p.domain}`;
    const person = () => `${p.first} ${p.last}`;
    const product = () => fill(tx.productFormat, { noun: pickAt(tx.productNouns, r.uniform()), line: pickAt(tx.productLines, r.uniform()) });
    const company = () => fill(lx.companyFormat, { name: pickAt(lx.companyNames, r.uniform()), last: p.last, suffix: pickAt(lx.companySuffixes, r.uniform()) });
    let s: string;
    // a pattern synthy cannot generate from (SYN-W016), or whose lengths leave nothing: a value that may match
    if (c.pattern) {
        if (/@/.test(c.pattern)) s = email();
        else if (/\\d|\[0-9\]/.test(c.pattern)) s = fillShape('#####', r);
        else s = pickAt(tx.words, r.uniform());
    } else if (name === 'email' || name.endsWith('email') || name === 'mail') s = email();
    else if (name === 'firstname' || name === 'givenname' || name === 'forename') s = p.first;
    else if (name === 'lastname' || name === 'surname' || name === 'familyname') s = p.last;
    else if (/^(company|companyname|organi[sz]ation|employer|businessname|legalname|tradename)$/.test(name)) s = company();
    else if (name === 'name' || name === 'fullname' || name === 'displayname' || name.endsWith('name') && !name.endsWith('username') && name !== 'filename') {
        if (PRODUCT_OWNER.test(ownerName) || /^(product|item|article)name$/.test(name)) s = product();
        else if (COMPANY_OWNER.test(ownerName) || /^(company|supplier|vendor|merchant|brand)name$/.test(name)) s = company();
        else if (name === 'name' || name === 'fullname' || name === 'displayname' || /^(customer|contact|holder|owner|person|recipient|driver|rider|patient|employee|user|client|account)name$/.test(name)) s = person();
        else s = titleCase(words(r, tx, 2));
    } else if (name === 'username' || name === 'login' || name === 'handle') s = `${slug(p.first)}${slug(p.last).slice(0, 1)}${p.number}`;
    else if (name === 'title' || name === 'label' || name === 'subject' || name === 'headline') s = PRODUCT_OWNER.test(ownerName) ? product() : titleCase(words(r, tx, 2 + Math.floor(r.uniform() * 3)));
    else if (name === 'city' || name === 'town' || name === 'locality') s = p.place.city;
    else if (name === 'region' || name === 'state' && !/status/.test(ownerName) || name === 'province' || name === 'county') s = p.place.region ?? p.place.city;
    else if (name === 'street' || name === 'address' || name === 'addressline' || name === 'addressline1' || name === 'line1' || name === 'streetaddress') {
        s = fill(lx.streetFormat, { number: String(1 + Math.floor(r.uniform() * 180)), street: pickAt(lx.streets, r.uniform()) });
    } else if (name === 'country' || name === 'countrycode') s = lx.country;
    else if (name === 'zipcode' || name === 'postalcode' || name === 'zip' || name === 'postcode') s = fillShape(p.place.postalCode ?? '#####', r);
    else if (name === 'currency' || name === 'currencycode') s = vocab.currency;
    else if (name === 'phone' || name.includes('phone') || name === 'mobile' || name === 'tel' || name === 'telephone') s = fillShape(pickAt(lx.phones, r.uniform()), r);
    else if (/^(description|comment|comments|notes|note|reason|message|summary|bio|remarks|details)$/.test(name)) s = titleCase(words(r, tx, 4 + Math.floor(r.uniform() * 6)));
    else if (name === 'url' || name === 'link' || name === 'website' || name === 'homepage') s = `https://www.example.com/${slug(pickAt(tx.words, r.uniform()))}/${1 + Math.floor(r.uniform() * 9999)}`;
    else if (name === 'tags' || name === 'tag' || name === 'keywords' || name === 'labels' || name === 'categories') s = pickAt(tx.words, r.uniform());
    else if (name === 'sku' || name === 'code' || name === 'reference' || name === 'ref' || name.endsWith('number') || name.endsWith('code') || name.endsWith('reference')) s = fillShape('???-#####', r);
    else s = words(r, tx, 2);
    return fitLength(s, c, r, tx);
}

function roundTo(x: number, decimals: number): number {
    const f = 10 ** decimals;
    return Math.round(x * f) / f;
}

/** A number within the field's bounds; shaped by a distribution hint when there is one. */
export function genNumber(prim: string, c: FieldConstraints, rng: Stream, ctx: GenContext, hint?: Distribution): number {
    const integer = prim === 'int' || prim === 'long';
    if (c.default !== undefined && Number.isFinite(Number(c.default))) return Number(c.default);
    let lo = c.min ?? 0;
    let hi = c.max ?? (integer ? Math.max(lo + 10, 100) : Math.max(lo + 10, 1000));
    if (hi < lo) [lo, hi] = [hi, lo];
    const clampHard = (x: number) => Math.min(c.max ?? Number.POSITIVE_INFINITY, Math.max(c.min ?? Number.NEGATIVE_INFINITY, x));
    if (hint?.shape === 'lognormal') {
        const median = hint.median ?? (lo + hi) / 2;
        const sigma = hint.sigma ?? 0.5;
        let x = median;
        for (let k = 0; k < 8; k++) {
            x = median * Math.exp(sigma * rng.normal());
            if (x >= (c.min ?? Number.NEGATIVE_INFINITY) && x <= (c.max ?? Number.POSITIVE_INFINITY)) break;
        }
        x = clampHard(x);
        return integer ? clampHard(Math.round(x)) : roundTo(x, ctx.decimals);
    }
    if (hint?.shape === 'zipf' && integer) {
        const a = Math.ceil(lo);
        const k = Math.max(1, Math.floor(hi) - a + 1);
        return a + zipfIndex(k, hint.exponent ?? 1, rng.uniform());
    }
    if (integer) return rng.int(Math.ceil(lo), Math.floor(hi));
    if (hint?.shape === 'uniform') return roundTo(lo + (hi - lo) * rng.uniform(), ctx.decimals);
    // Mildly skewed toward the low end, like most money-shaped columns.
    const u = Math.pow(rng.uniform(), 1.6);
    return roundTo(lo + (hi - lo) * u, ctx.decimals);
}

const DAY = 86_400_000;

export function genTemporal(prim: string, c: FieldConstraints, rng: Stream, ctx: GenContext, name = ''): Date {
    let start = ctx.horizon.from.getTime();
    let end = ctx.horizon.to.getTime();
    const asOf = ctx.asOf.getTime();
    if (/birth|^dob$/i.test(name) && c.temporal !== 'future' && c.temporal !== 'futureOrPresent') {
        // a birth date: an adult's, 18 to 85 years before as-of
        start = asOf - 85 * 365.25 * DAY;
        end = asOf - 18 * 365.25 * DAY;
    } else {
        switch (c.temporal) {
            case 'past':
                end = Math.min(end, asOf - 1000);
                break;
            case 'pastOrPresent':
                end = Math.min(end, asOf);
                break;
            // a future date lies within one horizon's length after as-of (at least 30 days): a delivery
            // estimate or a deadline, not a date years away
            case 'future':
                start = Math.max(start, asOf + 1000);
                end = Math.max(end, start + Math.max(30 * DAY, ctx.horizon.to.getTime() - ctx.horizon.from.getTime()));
                break;
            case 'futureOrPresent':
                start = Math.max(start, asOf);
                end = Math.max(end, start + Math.max(30 * DAY, ctx.horizon.to.getTime() - ctx.horizon.from.getTime()));
                break;
        }
    }
    if (end <= start) end = start + DAY;
    const t = start + rng.uniform() * (end - start);
    const d = new Date(t);
    if (prim === 'date') return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    return new Date(Math.floor(t / 1000) * 1000);
}

/** Enum draw honouring a declared default most of the time; Zipf over the declared order with a hint. */
export function genEnum(enumName: string, c: FieldConstraints, rng: Stream, ctx: GenContext, hint?: Distribution): string {
    const members = ctx.index.enumMembers(enumName);
    if (members.length === 0) return '';
    if (hint?.shape === 'zipf') return members[zipfIndex(members.length, hint.exponent ?? 1, rng.uniform())];
    if (c.default !== undefined && members.includes(c.default)) {
        return rng.boolean(0.85) ? c.default : rng.pick(members);
    }
    return rng.pick(members);
}

export function genBoolean(c: FieldConstraints, rng: Stream): boolean {
    if (c.default !== undefined) {
        const d = c.default === 'true';
        return rng.boolean(0.85) ? d : !d;
    }
    return rng.boolean(0.5);
}

/**
 * Generate a field value. `owner` is the construct that declares the field
 * (used for vocabulary hints), `site` where it sits (for word lists, hints and
 * the row's persona). Collections of scalars become arrays; value types become
 * nested objects; entity-typed fields are left to the reference pass.
 */
export function genField(field: FieldModel, owner: ConstructModel, rng: Stream, ctx: GenContext, site?: FieldSite): unknown {
    const c = ctx.index.constraintsOf(field);
    const t = ctx.index.typeOf(field.type);
    let v: unknown;
    if (site?.defaults && c.default !== undefined) v = defaultOf(t, c, ctx);
    if (v === undefined) v = c.optional && c.default === undefined && rng.boolean(ctx.nullRate) ? null : genOfType(t, field, owner, c, rng, ctx, site);
    return copied(ctx, site, field.name, v);
}

/**
 * A `from` rule: the referenced row's value replaces the one drawn (drawn all the
 * same, so the field's stream moves as without the rule); where the reference or
 * its value is null, the drawn value stays.
 */
function copied(ctx: GenContext, site: FieldSite | undefined, field: string, drawn: unknown): unknown {
    if (!ctx.rules?.size || !site?.linked) return drawn;
    const copy = ruleAt(ctx, site, field)?.copy;
    if (!copy) return drawn;
    const linked = site!.linked!(copy.via.reference);
    const v = linked ? getPath(linked, copy.segments) : undefined;
    if (v === undefined || v === null) return drawn;
    // the target's identity, a scalar in its row, as the value type the field holds
    if (copy.member !== undefined) return { [copy.member]: v };
    return typeof v === 'object' ? structuredClone(v) : v;
}

function genOfType(t: TypeInfo, field: FieldModel, owner: ConstructModel, c: FieldConstraints, rng: Stream, ctx: GenContext, site?: FieldSite): unknown {
    const rule = ruleAt(ctx, site, field.name);
    const hint = rule?.hint;
    // among: one of the declared values, as stored (text fields take theirs in genString, after their own rule lookup)
    if (rule?.among && !(t.kind === 'primitive' && (t.primitive === 'string' || t.primitive === 'text'))) return pickAmong(rule.among, rng);
    switch (t.kind) {
        case 'primitive':
            switch (t.primitive) {
                case 'string':
                case 'text':
                    return genString(field, c, rng, owner.name, ctx, site);
                case 'int':
                case 'long':
                case 'decimal':
                case 'double':
                case 'float':
                case 'number': {
                    // a percentage lies in [0, 100] and an amount of money is never negative, unless the field says otherwise
                    const nt = ctx.typed?.numberAt(owner.name, field, site);
                    const cc = nt === 'percentage' ? { ...c, min: c.min ?? 0, max: c.max ?? 100 } : nt === 'amount' ? { ...c, min: c.min ?? 0 } : c;
                    return genNumber(t.primitive, cc, rng, ctx, hint);
                }
                case 'boolean':
                    return genBoolean(c, rng);
                case 'uuid':
                    return rng.uuid();
                case 'date':
                case 'datetime':
                    return genTemporal(t.primitive, c, rng, ctx, field.name);
                case 'time':
                    return `${String(rng.int(0, 23)).padStart(2, '0')}:${String(rng.int(0, 59)).padStart(2, '0')}:00`;
                case 'duration':
                    return `PT${rng.int(1, 48)}H`;
            }
            return null;
        case 'enum':
            return genEnum(t.name, c, rng, ctx, hint);
        case 'value': {
            const instances = ctx.instances?.get(t.name);
            if (instances?.length) return structuredClone(hint?.shape === 'zipf' ? instances[zipfIndex(instances.length, hint.exponent ?? 1, rng.uniform())] : instances[Math.floor(rng.uniform() * instances.length)]);
            const vt = ctx.index.values.get(t.name);
            return vt ? genValue(vt, rng, ctx, {}, site ? { ...site, prefix: [...site.prefix, field.name] } : undefined) : null;
        }
        case 'collection': {
            if (!t.element) return [];
            if (t.element.kind === 'value' || t.element.kind === 'entity') return undefined; // child table, handled by the planner
            const n = rng.int(0, 3);
            const out: unknown[] = [];
            for (let i = 0; i < n; i++) out.push(genOfType(t.element, field, owner, { raw: [] }, rng, ctx, site));
            return t.collection === 'set' ? [...new Set(out.map(String))] : out;
        }
        case 'entity':
            return undefined; // reference, handled by the reference pass
        case 'map':
            return {};
        default:
            return null;
    }
}

/**
 * Compose a value type: generate its fields, then make its own invariants hold.
 * Equalities with an evaluable right-hand side are derived; bounds are clipped;
 * anything else is checked and regenerated a few times, then left as is.
 */
export function genValue(vt: ConstructModel, rng: Stream, ctx: GenContext, pinned: Record<string, unknown> = {}, site?: FieldSite): Record<string, unknown> {
    let last: Record<string, unknown> = {};
    let failed: InvariantModel[] = [];
    for (let attempt = 0; attempt < 6; attempt++) {
        const row: Record<string, unknown> = {};
        for (const f of vt.fields ?? []) {
            if (f.name in pinned) {
                row[f.name] = pinned[f.name];
                continue;
            }
            const v = genField(f, vt, rng, ctx, site);
            if (v !== undefined) row[f.name] = v;
        }
        failed = [];
        if (applyValueInvariants(vt, row, ctx, pinned, failed)) return row;
        last = row;
    }
    // the last attempt, as repaired as it could be; what still does not hold is said (SYN-W012), never silent
    for (const inv of failed) {
        if (inv.enforcement === 'alert') continue;
        const key = `${vt.name}.${inv.name}`;
        const held = site ? [site.entity, ...site.prefix].join('.') : `the instances of ${vt.name}`;
        const u = (ctx.unmet ??= new Map()).get(key) ?? { valueType: vt.name, invariant: inv.name, text: render(parseExpr(inv.expression)), count: 0, heldBy: new Set<string>() };
        u.count++;
        u.heldBy.add(held);
        ctx.unmet.set(key, u);
    }
    return last;
}

const ORDER = new Set(['<', '<=', '>', '>=']);

/** One step of a field's kind, in the units a comparison reads: a day for a date, a minute for an instant, 1 for an integer, the smallest decimal otherwise. */
function stepOf(vt: ConstructModel, path: string[], ctx: GenContext): number {
    const leaf = ctx.index.resolve(path.join('.'), vt)?.leaf;
    const prim = leaf?.kind === 'primitive' ? leaf.primitive : undefined;
    if (prim === 'date') return 86_400_000;
    if (prim === 'datetime') return 60_000;
    if (prim === 'int' || prim === 'long') return 1;
    return 10 ** -ctx.decimals;
}

/**
 * Make a construct's own invariants hold on one row. Equalities with an
 * evaluable right-hand side are derived; `lhs = a * b` with lhs pinned is solved
 * for an integer factor; bounds are clipped; anything else is only evaluated.
 * Paths may be prefixed by the construct name or an invariant parameter bound to
 * it (`order.totalAmount.amount` in `minimumOrderAmount(order: Order)`).
 * Returns true when every evaluable invariant holds afterwards.
 */
export function applyValueInvariants(vt: ConstructModel, row: Record<string, unknown>, ctx: GenContext, pinned: Record<string, unknown> = {}, failed?: InvariantModel[]): boolean {
    let ok = true;
    // a value type's own invariants also take `if c { … }`, conjunctions and an order between two of its fields
    // (an entity's go to the row repair, which knows what the walk owns)
    const isValue = vt.kind === 'value';
    for (const inv of vt.invariants ?? []) {
        const params = (inv.params ?? []).map(p => p.split(':').map(x => x.trim()) as [string, string]);
        // the semantic core reads the value (src/engine/world.ts); parameters bound as R5.3 says
        const value = (n: Node): unknown => evaluateIn(ctx.index, n, vt, row, ctx.asOf, { params: inv.params ?? [] });
        const own = (path: string): string[] | undefined => {
            const s = path.split('.');
            const param = params.find(([name]) => name === s[0]);
            if (param) return param[1] === vt.name && s.length > 1 ? s.slice(1) : undefined;
            if (s.length > 1 && (s[0] === vt.name || s[0] === lowerFirst(vt.name))) return s.slice(1);
            return s;
        };
        const free = (p: string[]) => !(p[0] in pinned);

        /** Equalities derived, products solved, bounds clipped: true when the form is one of those (it then holds by construction). */
        const derive = (node: Node): boolean => {
            const eq = asEquality(node);
            if (eq) {
                const lhs = own(eq.lhs);
                if (lhs) {
                    if (free(lhs)) {
                        if (isValue) fitQuotient(lhs, eq.rhs);
                        const v = value(eq.rhs);
                        if (v !== undefined) {
                            const rounded = typeof v === 'number' ? Number(v.toFixed(ctx.decimals + 2)) : v;
                            // a quotient that does not end (ratingSum / totalRatings) is kept whole: rounded, it would break the equality
                            setPath(row, lhs, isValue && typeof v === 'number' && Math.abs((rounded as number) - v) > 1e-9 ? v : rounded);
                            return true;
                        }
                    } else if (solveProduct(vt, row, lhs, eq.rhs, ctx, own)) {
                        return true;
                    }
                }
            }
            const b = asBound(node);
            if (b) {
                const bp = own(b.path);
                if (bp && free(bp)) {
                    const cur = getPath(row, bp);
                    if (typeof cur === 'number') {
                        let v = cur;
                        if ((b.op === '>' && !(v > b.value)) || (b.op === '>=' && !(v >= b.value))) v = b.op === '>' ? b.value + 1 : b.value;
                        if ((b.op === '<' && !(v < b.value)) || (b.op === '<=' && !(v <= b.value))) v = b.op === '<' ? b.value - 1 : b.value;
                        if (v !== cur) setPath(row, bp, v);
                        return true;
                    }
                }
            }
            return false;
        };

        /**
         * `lhs = a / b`, a a free number: a moved into the range lhs's bounds give it (wrapped, so the values spread
         * over the range rather than pile on its ends). The quotient is kept whole: written with six decimals, it
         * still equals what it was computed from (GENERATION-METAMODEL.md, Check).
         */
        const fitQuotient = (lhs: string[], rhs: Node): void => {
            if (rhs.k !== 'bin' || rhs.op !== '/' || rhs.left.k !== 'path' || rhs.right.k !== 'path' || lhs.length !== 1) return;
            const num = own(rhs.left.path);
            const den = own(rhs.right.path);
            const field = ctx.index.fieldOf(vt, lhs[0]);
            if (!num || !den || !field || !free(num) || num.length !== 1) return;
            const d = getPath(row, den);
            const drawn = getPath(row, num);
            if (typeof d !== 'number' || typeof drawn !== 'number' || d <= 0) return;
            let a: number = drawn;
            const c = ctx.index.constraintsOf(field);
            const numField = ctx.index.fieldOf(vt, num[0]);
            const nc = numField ? ctx.index.constraintsOf(numField) : undefined;
            const whole = stepOf(vt, num, ctx) === 1;
            let lo = Math.max(c.min !== undefined ? c.min * d : -Infinity, nc?.min ?? -Infinity);
            let hi = Math.min(c.max !== undefined ? c.max * d : Infinity, nc?.max ?? Infinity);
            if (whole) {
                lo = Math.ceil(lo - 1e-9);
                hi = Math.floor(hi + 1e-9);
            }
            if (!(lo <= hi)) return;
            if (a < lo || a > hi) {
                const span = whole ? hi - lo + 1 : hi - lo;
                a = Number.isFinite(span) && span > 0 ? lo + ((((a - lo) % span) + span) % span) : Number.isFinite(lo) ? lo : hi;
                a = whole ? Math.round(a) : Number(a.toFixed(ctx.decimals));
            }
            if (a !== drawn) setPath(row, num, a);
        };

        /** `small < big` between two fields of the value: swapped when both are free, the free one mirrored across the other otherwise. */
        const order = (node: Node & { k: 'bin' }): void => {
            if (node.left.k !== 'path' || node.right.k !== 'path') return;
            const l = own(node.left.path);
            const r = own(node.right.path);
            if (!l || !r) return;
            const [small, big] = node.op === '<' || node.op === '<=' ? [l, r] : [r, l];
            const strict = node.op === '<' || node.op === '>';
            const sv = getPath(row, small);
            const bv = getPath(row, big);
            const asNumber = (v: unknown) => (v instanceof Date ? v.getTime() : typeof v === 'number' ? v : undefined);
            const s = asNumber(sv);
            const g = asNumber(bv);
            if (s === undefined || g === undefined || (strict ? s < g : s <= g)) return;
            const back = (like: unknown, n: number) => (like instanceof Date ? new Date(n) : n);
            const step = stepOf(vt, big, ctx);
            if (s !== g && free(small) && free(big)) {
                setPath(row, small, back(sv, g));
                setPath(row, big, back(bv, s));
            } else if (free(big)) setPath(row, big, back(bv, s === g ? s + step : 2 * s - g));
            else if (free(small)) setPath(row, small, back(sv, s === g ? g - step : 2 * g - s));
        };

        const solve = (node: Node, depth = 0): void => {
            if (depth > 8 || derive(node)) return;
            if (node.k === 'bin' && node.op === 'and') {
                solve(node.left, depth + 1);
                solve(node.right, depth + 1);
            } else if (node.k === 'if' && node.body && !node.whenFalse) {
                if (value(node.condition) === true) solve(node.body, depth + 1);
            } else if (node.k === 'bin' && ORDER.has(node.op)) order(node);
        };

        const node = parseExpr(inv.expression);
        if (derive(node)) continue;
        if (isValue) solve(node);
        const r = value(node);
        if (r === false) {
            ok = false;
            failed?.push(inv);
        }
    }
    return ok;
}

/**
 * `lhs = a * b` with lhs pinned: pick b (an integer field) among divisors of lhs
 * in integer units within b's bounds, then a = lhs / b. Keeps the equality exact
 * in cents. Returns false when the shape does not match.
 */
function solveProduct(vt: ConstructModel, row: Record<string, unknown>, lhs: string[], rhs: Node, ctx: GenContext, own: (p: string) => string[] | undefined): boolean {
    if (rhs.k !== 'bin' || rhs.op !== '*' || rhs.left.k !== 'path' || rhs.right.k !== 'path') return false;
    const target = getPath(row, lhs);
    if (typeof target !== 'number') return false;
    const units = Math.round(target * 10 ** ctx.decimals);
    const sides = [own(rhs.right.path), own(rhs.left.path)];
    if (!sides[0] || !sides[1]) return false;
    for (let i = 0; i < 2; i++) {
        const factorPath = sides[i]!;
        const otherPath = sides[1 - i]!;
        const field = ctx.index.fieldOf(vt, factorPath[0]);
        if (!field || factorPath.length !== 1) continue;
        const t = ctx.index.typeOf(field.type);
        if (t.kind !== 'primitive' || (t.primitive !== 'int' && t.primitive !== 'long')) continue;
        const c = ctx.index.constraintsOf(field);
        const lo = Math.max(1, Math.ceil(c.min ?? 1));
        const hi = Math.max(lo, Math.min(Math.floor(c.max ?? 6), 6));
        const current = getPath(row, factorPath);
        let q = 1;
        if (units !== 0) {
            const divisors: number[] = [];
            for (let d = lo; d <= hi; d++) if (units % d === 0) divisors.push(d);
            if (divisors.length === 0) divisors.push(1);
            if (typeof current === 'number' && divisors.includes(current)) q = current;
            else {
                const below = divisors.filter(d => typeof current === 'number' && d <= current);
                q = below.length ? below[below.length - 1] : divisors[0];
            }
        } else {
            q = lo;
        }
        setPath(row, factorPath, q);
        setPath(row, otherPath, units / q / 10 ** ctx.decimals);
        return true;
    }
    return false;
}

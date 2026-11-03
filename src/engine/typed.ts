/**
 * Which generator makes each text field: the typed-values plan.
 *
 * A field gets a kind (src/kinds) by precedence:
 *   1. a binding in the scenario's vocabulary: `Iban as iban`, `Customer.contact as phone`;
 *   2. the name of the value type that holds it (`EmailAddress.value`), of the field
 *      itself (`Customer.email`), or of the field that holds its value type
 *      (`BankAccount.iban : AccountNumber`), when the kind's values can satisfy the
 *      field's pattern and lengths;
 * and its `pattern(...)` constrains whatever kind it has: a kind's value that does
 * not match is drawn again, then the pattern's own generator takes over. A field
 * with a pattern and no kind is generated from the pattern; one with neither keeps
 * the field-name heuristics of src/engine/values.ts.
 *
 * Nothing here is a fact. The certificate asks what the domain declares (pattern,
 * lengths) and, for kinds with a check digit, that every value has a valid one.
 */
import type { DomainIndex, FieldConstraints } from '../domain/index.js';
import { NUMERIC_PRIMITIVES } from '../domain/index.js';
import type { ConstructModel, FieldModel } from '../domain/model.js';
import type { Conflicts } from '../check/conflicts.js';
import type { Binding, Scenario } from '../scenario/model.js';
import { KINDS, KIND_NAMES, isMoneyName, kindForName, kindOf, type Kind, type KindName, type TextKind } from '../kinds/index.js';
import { PatternGenerator, RegexUnsupported, patternGenerator } from '../kinds/regex.js';
import { Stream } from '../rng/stream.js';
import { hash128 } from '../rng/hash.js';
import { Vocabulary, type Persona } from '../vocab/index.js';
import { columnsFor } from './columns.js';
import type { EntityPlan } from './plan.js';

/** How one text field is generated. */
export interface Typing {
    /** The kind that generates the field, when one does. */
    kind?: TextKind;
    /** What chose the kind. */
    by?: 'binding' | 'name';
    /** The share of the kind's values that satisfy the field's constraints (1 without constraints). */
    rate: number;
    /** The pattern's generator: the field's values without a kind, the fallback of a kind that misses. */
    pattern?: PatternGenerator;
    /** The pattern as JavaScript reads it, when it does (also for one synthy cannot generate from). */
    re?: RegExp;
    /** Why synthy cannot generate from the field's pattern, when it cannot. */
    unsupported?: string;
    /** The literal the pattern fixes at the start (a kind reads its country there), or ''. */
    prefix: string;
    /** The text field of a money value type: the pack's currency. */
    currency?: boolean;
}

/** How one numeric field is generated, when a kind says more than its bounds. */
export type NumberTyping = 'percentage' | 'amount';

const TEXT = new Set(['string', 'text']);
/** Field names that hold a value type's one value: `EmailAddress.value`, `PhoneNumber.number`. */
const VALUE_FIELDS = new Set(['value', 'number', 'code', 'id', 'text', 'raw']);
/** Personas and draws a kind is tried on, to tell whether it can satisfy a field. */
const SAMPLES = 32;

const isText = (index: DomainIndex, f: FieldModel) => {
    const t = index.typeOf(f.type);
    return t.kind === 'primitive' && TEXT.has(t.primitive!);
};
const isNumber = (index: DomainIndex, f: FieldModel) => {
    const t = index.typeOf(f.type);
    return t.kind === 'primitive' && NUMERIC_PRIMITIVES.has(t.primitive!);
};

/** Whether a value satisfies what the field declares about its text. */
export function satisfies(value: string, c: FieldConstraints, re: RegExp | undefined): boolean {
    const n = [...value].length;
    if (c.minLength !== undefined && n < c.minLength) return false;
    if (c.maxLength !== undefined && n > c.maxLength) return false;
    return !re || re.test(value);
}

function compiledPattern(c: FieldConstraints): RegExp | undefined {
    if (!c.pattern) return undefined;
    try {
        return new RegExp(c.pattern);
    } catch {
        return undefined;
    }
}

export class TypedFields {
    /** Bound kinds by the path of the text or numeric field they apply to: `Customer.email`, `BankAccount.iban.value`. */
    readonly bySite = new Map<string, Kind>();
    /** Bound kinds by value type and field: `Iban.value`. */
    readonly byOwnerField = new Map<string, Kind>();
    /** Value types bound as money. */
    readonly moneyTypes = new Set<string>();
    /**
     * Typings by field, then by what they can depend on besides it: the field
     * that holds its value type (for a name) or, when bindings name places, the
     * whole path. Looked up once per generated value, so it allocates nothing
     * when no binding names a place.
     */
    private readonly texts = new WeakMap<FieldModel, Map<string, Typing | null>>();
    private readonly numbers = new WeakMap<FieldModel, Map<string, NumberTyping | null>>();
    private readonly rates = new Map<string, number>();

    constructor(readonly index: DomainIndex, readonly vocabulary: Vocabulary) {}

    /** The binding that applies to a field, if any. */
    bound(owner: string, field: FieldModel, path?: string): Kind | undefined {
        return (path ? this.bySite.get(path) : undefined) ?? this.byOwnerField.get(`${owner}.${field.name}`);
    }

    /** The kind the names around a field call for: its value type's, its own, the field holding its value type. */
    inferred(owner: ConstructModel | undefined, field: FieldModel, path?: string): KindName | undefined {
        const ofText = (k: KindName | undefined) => (k && KINDS[k].of === 'text' ? k : undefined);
        const single = owner?.kind === 'value' && (owner.fields ?? []).filter(f => isText(this.index, f)).length === 1;
        if (owner?.kind === 'value') {
            const k = ofText(kindForName(owner.name));
            if (k && (single || VALUE_FIELDS.has(field.name) || kindForName(field.name) === k)) return k;
        }
        const own = ofText(kindForName(field.name));
        if (own) return own;
        const segs = path?.split('.') ?? [];
        if (owner?.kind === 'value' && segs.length >= 3 && (single || VALUE_FIELDS.has(field.name))) return ofText(kindForName(segs[segs.length - 2]));
        return undefined;
    }

    /** The share of a kind's values that satisfy a field's constraints, on a fixed sample of the pack's personas. */
    rate(kind: TextKind, c: FieldConstraints, prefix: string): number {
        if (!kind.generate) return 1;
        const re = compiledPattern(c);
        if (!re && c.minLength === undefined && c.maxLength === undefined) return 1;
        const key = `${kind.name}|${c.pattern ?? ''}|${c.minLength ?? ''}|${c.maxLength ?? ''}`;
        let hit = this.rates.get(key);
        if (hit === undefined) {
            const rng = new Stream(hash128(`synthy:typed-sample:${key}`));
            let ok = 0;
            for (let i = 0; i < SAMPLES; i++) {
                const persona: Persona = this.vocabulary.persona(rng);
                if (satisfies(kind.generate(rng, { persona, prefix, minLength: c.minLength, maxLength: c.maxLength }), c, re)) ok++;
            }
            this.rates.set(key, (hit = ok / SAMPLES));
        }
        return hit;
    }

    /** How a text field declared on `owner` and generated at `path` (`Entity.prefix.field`) is made; undefined: the heuristics. */
    of(owner: string, field: FieldModel, path?: string): Typing | undefined {
        const segs = path?.split('.') ?? [];
        return this.memoised(this.texts, field, this.bySite.size ? (path ?? '') : (segs.length >= 3 ? segs[segs.length - 2] : ''), () => this.resolve(owner, field, path));
    }

    /** `of`, from where the generator stands: a row source and the path of the value the field sits in. */
    at(owner: string, field: FieldModel, site: { entity: string; prefix: string[] } | undefined): Typing | undefined {
        const path = () => (site ? [site.entity, ...site.prefix, field.name].join('.') : undefined);
        const parent = site?.prefix.length ? site.prefix[site.prefix.length - 1] : '';
        return this.memoised(this.texts, field, this.bySite.size ? (path() ?? '') : parent, () => this.resolve(owner, field, path()));
    }

    private memoised<T>(memo: WeakMap<FieldModel, Map<string, T | null>>, field: FieldModel, key: string, make: () => T | undefined): T | undefined {
        let byKey = memo.get(field);
        if (!byKey) memo.set(field, (byKey = new Map()));
        const hit = byKey.get(key);
        if (hit !== undefined) return hit ?? undefined;
        const t = make();
        byKey.set(key, t ?? null);
        return t;
    }

    private resolve(ownerName: string, field: FieldModel, path?: string): Typing | undefined {
        if (!isText(this.index, field)) return undefined;
        const owner = this.index.construct(ownerName);
        const c = this.index.constraintsOf(field);
        const g = c.pattern ? patternGenerator(c.pattern) : undefined;
        const pattern = g instanceof PatternGenerator ? g : undefined;
        const unsupported = g instanceof RegexUnsupported ? g.message : undefined;
        const prefix = pattern?.prefix ?? '';
        const re = compiledPattern(c);
        const base = { prefix, rate: 1, ...(pattern ? { pattern } : {}), ...(re ? { re } : {}), ...(unsupported ? { unsupported } : {}) };
        if (owner && this.moneyTypes.has(owner.name)) return { ...base, currency: true };
        const bound = this.bound(ownerName, field, path);
        if (bound) {
            if (bound.of !== 'text' || bound.name === 'text' || !bound.generate) return pattern || unsupported ? base : undefined;
            return { ...base, kind: bound, by: 'binding', rate: this.rate(bound, c, prefix) };
        }
        const named = this.inferred(owner, field, path);
        if (named) {
            const kind = KINDS[named] as TextKind;
            const rate = this.rate(kind, c, prefix);
            if (rate > 0) return { ...base, kind, by: 'name', rate };
        }
        if (owner?.kind === 'value' && !named && isMoneyName(owner.name) && this.moneyShaped(owner)) return { ...base, currency: true };
        return pattern || unsupported ? base : undefined;
    }

    /** A numeric field's kind, from where the generator stands: a percentage, or the amount of a money value type. */
    numberAt(owner: string, field: FieldModel, site: { entity: string; prefix: string[] } | undefined): NumberTyping | undefined {
        const path = () => (site ? [site.entity, ...site.prefix, field.name].join('.') : undefined);
        return this.memoised(this.numbers, field, this.bySite.size ? (path() ?? '') : '', () => this.numberOf(owner, field, path()));
    }

    private numberOf(ownerName: string, field: FieldModel, path?: string): NumberTyping | undefined {
        if (!isNumber(this.index, field)) return undefined;
        const owner = this.index.construct(ownerName);
        if (owner && this.moneyTypes.has(owner.name)) return 'amount';
        const bound = this.bound(ownerName, field, path);
        if (bound) return bound.name === 'percentage' ? 'percentage' : bound.name === 'money' ? 'amount' : undefined;
        if (owner?.kind === 'value') {
            const k = kindForName(owner.name);
            const numbers = (owner.fields ?? []).filter(f => isNumber(this.index, f));
            if (k === 'percentage' && (numbers.length === 1 || VALUE_FIELDS.has(field.name))) return 'percentage';
            if (isMoneyName(owner.name) && this.moneyShaped(owner)) return 'amount';
        }
        return kindForName(field.name) === 'percentage' ? 'percentage' : undefined;
    }

    /** One numeric field and at most one text field (the currency): what `money` fits. */
    moneyShaped(vt: ConstructModel): boolean {
        const fields = vt.fields ?? [];
        return fields.filter(f => isNumber(this.index, f)).length === 1 && fields.filter(f => isText(this.index, f)).length <= 1;
    }
}

/** The kind closest to a misspelled one. */
function nearestKind(name: string): string | undefined {
    let best: string | undefined;
    let score = Infinity;
    for (const k of KIND_NAMES) {
        const d = editDistance(name.toLowerCase(), k);
        if (d < score) [best, score] = [k, d];
    }
    return score <= Math.max(2, Math.floor(name.length / 3)) ? best : undefined;
}

function editDistance(a: string, b: string): number {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
}

const lengthsOf = (c: FieldConstraints) => [c.minLength !== undefined ? `minLength(${c.minLength})` : '', c.maxLength !== undefined ? `maxLength(${c.maxLength})` : ''].filter(Boolean).join(' ');

/**
 * Read the scenario's bindings against the domain (SYN-E024 for what cannot
 * apply) and build the typed-values plan the generator, the givens and the
 * certificate read. Warns, once per field, when a pattern cannot be generated
 * from (SYN-W016) or rules out the kind a name calls for (SYN-W017).
 */
export function planTyped(index: DomainIndex, scenario: Scenario, vocabulary: Vocabulary, byName: Map<string, EntityPlan>, conflicts: Conflicts): TypedFields {
    const typed = new TypedFields(index, vocabulary);
    const seen = new Set<string>();
    for (const b of scenario.vocabulary?.bindings ?? []) bind(index, typed, b, seen, conflicts);

    // warnings, once per field of the generated and given row sources
    const warned = new Set<string>();
    for (const ep of byName.values()) {
        for (const col of columnsFor(ep, index)) {
            if (col.role !== 'field' && col.role !== undefined) continue;
            const r = index.resolve(col.path.join('.'), ep.construct);
            const last = r?.hops[r.hops.length - 1];
            if (!last?.field || r!.viaReference) continue;
            const owner = last.owner;
            const field = last.field;
            const where = `${owner.name}.${field.name}`;
            if (warned.has(where)) continue;
            const t = typed.of(owner.name, field, `${ep.name}.${col.path.join('.')}`);
            const c = index.constraintsOf(field);
            const declared = `${where} : ${field.type} ${(field.constraints ?? []).join(' ')}`.trim();
            if (t?.unsupported) {
                warned.add(where);
                conflicts.warning('SYN-W016', `synthy cannot generate from the pattern of ${where}: it has ${t.unsupported}. ${t.kind ? `Values come from the ${t.kind.name} kind and are drawn again until the pattern matches` : 'Values come from the field\'s name, and may not match'}; the certificate asks no SQL question about the pattern.`, [declared], {
                    remedy: 'Write the pattern with literals, classes, quantifiers, groups and alternation only (no lookaround, backreference, \\b or \\p{…}), or bind a kind that fits it in the vocabulary (`' + where + ' as <kind>`).',
                });
                continue;
            }
            if (!t?.kind && !t?.currency) {
                const named = typed.inferred(owner, field, `${ep.name}.${col.path.join('.')}`);
                if (named && isText(index, field) && !typed.bound(owner.name, field, `${ep.name}.${col.path.join('.')}`)) {
                    warned.add(where);
                    const rule = [c.pattern ? `pattern(${c.pattern})` : '', lengthsOf(c)].filter(Boolean).join(' and ');
                    conflicts.warning('SYN-W017', `${where} is named like ${an(named)} ${named}, but no ${named} value fits its ${rule}: values follow the ${c.pattern ? 'pattern' : 'field\'s name'} instead.`, [declared], {
                        remedy: `If the field holds ${an(named)} ${named}, widen the ${c.pattern ? 'pattern' : 'lengths'} (the ${named} kind produces values like ${(KINDS[named] as TextKind).example ?? '…'}); otherwise nothing to do, or bind another kind (\`${where} as <kind>\`).`,
                    });
                }
            }
        }
    }
    return typed;
}

const an = (w: string) => (/^[aeiou]/.test(w) ? 'an' : 'a');

/** One binding, checked and recorded. */
function bind(index: DomainIndex, typed: TypedFields, b: Binding, seen: Set<string>, conflicts: Conflicts): void {
    const decl = `vocabulary: ${b.target} as ${b.kind}`;
    const kind = kindOf(b.kind);
    if (!kind) {
        const near = nearestKind(b.kind);
        conflicts.error('SYN-E024', `Unknown kind "${b.kind}".${near ? ` Did you mean ${near}?` : ''}`, [decl], { remedy: `Kinds: ${KIND_NAMES.join(', ')}.` });
        return;
    }
    if (seen.has(b.target)) {
        conflicts.error('SYN-E024', `${b.target} is bound twice.`, [decl]);
        return;
    }
    seen.add(b.target);
    const segs = b.target.split('.');
    const head = index.rowSource(segs[0]);
    if (!head) {
        conflicts.error('SYN-E001', `"${segs[0]}" in "${b.target}" is not an entity or a value type of the domain.`, [decl]);
        return;
    }
    const refuse = (why: string, remedy?: string) => conflicts.error('SYN-E024', `${b.kind} does not fit ${b.target}: ${why}.`, [decl], remedy ? { remedy } : {});
    const fitsLeaf = (f: FieldModel) => (kind.of === 'text' ? isText(index, f) : isNumber(index, f));
    const what = kind.of === 'text' ? 'text' : 'numeric';

    // the value type a target names or ends on: one field of the kind's sort, or money's two
    const intoValue = (vt: ConstructModel, site: string | undefined) => {
        if (kind.name === 'money') {
            if (!typed.moneyShaped(vt)) return refuse(`money is a value type with one numeric field and at most one text field (the currency); ${vt.name} has ${(vt.fields ?? []).map(f => `${f.name} : ${f.type}`).join(', ')}`);
            typed.moneyTypes.add(vt.name);
            return;
        }
        const candidates = (vt.fields ?? []).filter(fitsLeaf);
        if (candidates.length !== 1) {
            return refuse(candidates.length ? `${vt.name} has ${candidates.length} ${what} fields (${candidates.map(f => f.name).join(', ')})` : `${vt.name} has no ${what} field`, candidates.length ? `Name the field: \`${b.target}.${candidates[0].name} as ${b.kind}\`.` : undefined);
        }
        record(candidates[0], vt, site ? `${site}.${candidates[0].name}` : undefined);
    };
    const record = (field: FieldModel, owner: ConstructModel, site: string | undefined) => {
        if (kind.of === 'text' && kind.length) {
            const c = index.constraintsOf(field);
            const [lo, hi] = kind.length;
            if ((c.maxLength !== undefined && lo > c.maxLength) || (c.minLength !== undefined && hi < c.minLength)) {
                return refuse(`${kind.name} produces ${lo === hi ? lo : `${lo} to ${hi}`} characters; ${owner.name}.${field.name} allows ${lengthsOf(c)}`, 'Bind the kind to a field that can hold its values, or widen the field\'s lengths.');
            }
            if (kind.generate && c.pattern) {
                const g = patternGenerator(c.pattern);
                const prefix = g instanceof PatternGenerator ? g.prefix : '';
                if (typed.rate(kind, c, prefix) === 0) {
                    return refuse(`no ${kind.name} value matches pattern(${c.pattern}) of ${owner.name}.${field.name}`, `The ${kind.name} kind produces values like ${kind.example ?? '…'}; fix the pattern, or bind the kind that fits it.`);
                }
            }
        }
        if (site) typed.bySite.set(site, kind);
        else typed.byOwnerField.set(`${owner.name}.${field.name}`, kind);
    };

    if (segs.length === 1) {
        if (head.kind !== 'value') return void refuse(`${head.name} is an entity; bind one of its fields (${head.name}.<field>)`);
        return void intoValue(head, undefined);
    }
    const r = index.resolve(b.target);
    if (!r || r.segments.length === 0) {
        conflicts.error('SYN-E005', `Path "${b.target}" does not resolve in the domain.`, [decl]);
        return;
    }
    if (r.viaReference) return void refuse('the path crosses a reference', 'Bind the field on the entity or value type that owns it.');
    const last = r.hops[r.hops.length - 1];
    if (r.leaf.kind === 'value') {
        const vt = index.values.get(r.leaf.name);
        if (vt) intoValue(vt, head.kind === 'value' && segs.length === 2 ? undefined : b.target);
        return;
    }
    if (!last.field) return void refuse(`${b.target} is ${last.identity ? 'an identity' : 'not a field'}`);
    if (kind.name === 'money' && isNumber(index, last.field)) return void record(last.field, last.owner, head.kind === 'value' && segs.length === 2 ? undefined : b.target);
    if (!fitsLeaf(last.field) || kind.name === 'money') return void refuse(`${b.target} is ${an(last.field.type)} ${last.field.type}; ${kind.name} ${kind.of === 'text' ? 'is text' : kind.name === 'money' ? 'is a value type of an amount and a currency, or an amount' : 'is a number'}`);
    record(last.field, last.owner, head.kind === 'value' && segs.length === 2 ? undefined : b.target);
}

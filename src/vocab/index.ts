/**
 * Vocabulary packs: the words synthy draws text columns from — people's names,
 * places, streets, phone shapes, product and company names, filler words. A pack
 * is data, one JSON document per locale under `packs/`; a scenario selects one
 * (`vocabulary { locale fr }`) or brings its own file, which may extend a
 * built-in one. Packs change text columns only: every draw a pack makes comes
 * from a stream forked for that one value, so swapping packs leaves numeric,
 * temporal, enum and boolean columns byte-identical (the anchoring rule).
 *
 * The default pack, `intl`, mixes the European ones: each row draws one locale,
 * and its person, address and phone come from that locale, so a row reads as one
 * person living in one place.
 */
import type { Stream } from '../rng/stream.js';
import intl from './packs/intl.json' with { type: 'json' };
import enUS from './packs/en-US.json' with { type: 'json' };
import enGB from './packs/en-GB.json' with { type: 'json' };
import frFR from './packs/fr-FR.json' with { type: 'json' };
import deDE from './packs/de-DE.json' with { type: 'json' };
import esES from './packs/es-ES.json' with { type: 'json' };
import itIT from './packs/it-IT.json' with { type: 'json' };
import nlNL from './packs/nl-NL.json' with { type: 'json' };

export interface Place {
    city: string;
    /** A shape: `#` is a digit, `?` an uppercase letter, anything else is written as is. */
    postalCode?: string;
    region?: string;
}

/** A pack as written in JSON. Every list is optional in a pack that `extends` another. */
export interface VocabularyPack {
    locale: string;
    name?: string;
    /** The pack whose lists this one inherits (a built-in locale); default en-US. */
    extends?: string;
    /** ISO 3166 alpha-2 code written in country fields. */
    country?: string;
    /** ISO 4217 code written in currency fields that declare no default. */
    currency?: string;
    people?: { firstNames?: string[]; lastNames?: string[] };
    /** Places in decreasing size: picks favour the first ones (Zipf, exponent 1). */
    places?: Place[];
    /** `{number}` and `{street}` in `format`. */
    streets?: { format?: string; names?: string[] };
    /** Phone shapes, like postal codes. */
    phones?: string[];
    /** `{name}`, `{last}` and `{suffix}` in `format`. */
    companies?: { format?: string; names?: string[]; suffixes?: string[] };
    /** `{noun}` and `{line}` in `format`. */
    products?: { format?: string; nouns?: string[]; lines?: string[] };
    /** Filler words for descriptions, comments and notes. */
    words?: string[];
    /** A mixture of other packs, by weight: each row draws one for its person, place and phone. */
    mix?: Record<string, number>;
    /** A mixture's language for words that belong to no one: product names, descriptions, tags. Default: the first mixed pack. */
    text?: string;
}

/** A pack with every list present. */
export interface Lexicon {
    locale: string;
    country: string;
    currency: string;
    firstNames: string[];
    lastNames: string[];
    places: Place[];
    streetFormat: string;
    streets: string[];
    phones: string[];
    companyFormat: string;
    companyNames: string[];
    companySuffixes: string[];
    productFormat: string;
    productNouns: string[];
    productLines: string[];
    words: string[];
}

export class VocabularyError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'VocabularyError';
    }
}

export const BUILT_IN_PACKS: Readonly<Record<string, VocabularyPack>> = Object.freeze({
    intl: intl as VocabularyPack,
    'en-US': enUS as VocabularyPack,
    'en-GB': enGB as VocabularyPack,
    'fr-FR': frFR as VocabularyPack,
    'de-DE': deDE as VocabularyPack,
    'es-ES': esES as VocabularyPack,
    'it-IT': itIT as VocabularyPack,
    'nl-NL': nlNL as VocabularyPack,
});

/** A language alone names its usual region. */
const ALIASES: Record<string, string> = { en: 'en-US', fr: 'fr-FR', de: 'de-DE', es: 'es-ES', it: 'it-IT', nl: 'nl-NL', gb: 'en-GB', us: 'en-US' };

export const DEFAULT_LOCALE = 'intl';

export function builtInLocales(): string[] {
    return Object.keys(BUILT_IN_PACKS);
}

/** The built-in pack id a locale names, or undefined. Case-insensitive; `fr` is `fr-FR`. */
export function canonicalLocale(locale: string): string | undefined {
    const t = locale.trim();
    const alias = ALIASES[t.toLowerCase()];
    if (alias) return alias;
    return Object.keys(BUILT_IN_PACKS).find(k => k.toLowerCase() === t.toLowerCase());
}

const EMAIL_DOMAINS = ['example.com', 'example.org', 'example.net'];

/** One row's person and place: a name, an email and an address that agree. */
export interface Persona {
    /** People, places, streets, phones, companies. */
    lexicon: Lexicon;
    /** Product names, descriptions, tags: the pack's text language (a mixture's `text`). */
    text: Lexicon;
    first: string;
    last: string;
    place: Place;
    /** 1..999, appended to the email's local part. */
    number: number;
    domain: string;
}

export class Vocabulary {
    private readonly cdf: number[];

    private constructor(readonly locale: string, readonly lexicons: Lexicon[], weights: number[], private readonly mixCurrency?: string, private readonly textLexicon?: Lexicon) {
        const sum = weights.reduce((s, w) => s + w, 0);
        let acc = 0;
        this.cdf = weights.map(w => (acc += w / sum));
        this.cdf[this.cdf.length - 1] = 1;
    }

    /** A pack by locale (`fr`, `"de-DE"`, `intl`), or a pack document that may extend one. */
    static resolve(locale?: string, pack?: VocabularyPack): Vocabulary {
        if (pack) {
            checkPack(pack);
            const base = pack.extends ?? locale;
            if (pack.mix) return mixture(pack.locale, pack.mix, pack.currency, pack.text);
            const parent = base ? lexiconOf(base) : lexiconOf('en-US');
            return new Vocabulary(pack.locale, [complete(pack, parent)], [1]);
        }
        const id = locale === undefined ? DEFAULT_LOCALE : canonicalLocale(locale);
        if (!id) throw new VocabularyError(`Unknown locale "${locale}". Built-in packs: ${builtInLocales().join(', ')}.`);
        const p = BUILT_IN_PACKS[id];
        if (p.mix) return mixture(id, p.mix, p.currency, p.text);
        return new Vocabulary(id, [lexiconOf(id)], [1]);
    }

    /** The lexicon a uniform draw lands on (mixtures; a single pack always gives its own). */
    lexicon(u: number): Lexicon {
        for (let i = 0; i < this.cdf.length; i++) if (u < this.cdf[i]) return this.lexicons[i];
        return this.lexicons[this.lexicons.length - 1];
    }

    /** Six draws, whatever the pack: a pack swap never shifts a stream it shares. */
    persona(rng: Stream): Persona {
        const lexicon = this.lexicon(rng.uniform());
        const first = pickAt(lexicon.firstNames, rng.uniform());
        const last = pickAt(lexicon.lastNames, rng.uniform());
        const place = lexicon.places[zipfIndex(lexicon.places.length, 1, rng.uniform())];
        const number = 1 + Math.floor(rng.uniform() * 999);
        const domain = pickAt(EMAIL_DOMAINS, rng.uniform());
        return { lexicon, text: this.text, first, last, place, number, domain };
    }

    /** The lexicon of words that belong to no one. */
    get text(): Lexicon {
        return this.textLexicon ?? this.lexicons[0];
    }

    /** The currency of the pack: a mixture's own, else its single locale's. */
    get currency(): string {
        return this.mixCurrency ?? this.lexicons[0].currency;
    }

    /** @internal a mixture of built-in packs */
    static mixture(locale: string, lexicons: Lexicon[], weights: number[], currency: string, text: Lexicon): Vocabulary {
        return new Vocabulary(locale, lexicons, weights, currency, text);
    }
}

function mixture(locale: string, mix: Record<string, number>, currency: string | undefined, text: string | undefined): Vocabulary {
    const entries = Object.entries(mix);
    const lexicons: Lexicon[] = [];
    const weights: number[] = [];
    for (const [id, w] of entries) {
        const c = canonicalLocale(id);
        if (!c || BUILT_IN_PACKS[c].mix) throw new VocabularyError(`Pack "${locale}" mixes "${id}", which is not a built-in single-locale pack.`);
        if (!(typeof w === 'number' && w > 0)) throw new VocabularyError(`Pack "${locale}" gives "${id}" the weight ${String(w)}; weights are positive numbers.`);
        lexicons.push(lexiconOf(c));
        weights.push(w);
    }
    if (!lexicons.length) throw new VocabularyError(`Pack "${locale}" mixes nothing.`);
    if (text !== undefined && !canonicalLocale(text)) throw new VocabularyError(`Pack "${locale}": "text" names an unknown locale "${text}".`);
    return Vocabulary.mixture(locale, lexicons, weights, currency ?? 'EUR', text ? lexiconOf(text) : lexicons[0]);
}

const lexicons = new Map<string, Lexicon>();

function lexiconOf(locale: string): Lexicon {
    const id = canonicalLocale(locale);
    if (!id) throw new VocabularyError(`Unknown locale "${locale}". Built-in packs: ${builtInLocales().join(', ')}.`);
    const hit = lexicons.get(id);
    if (hit) return hit;
    const p = BUILT_IN_PACKS[id];
    if (p.mix) throw new VocabularyError(`"${id}" is a mixture of packs; a pack can only extend a single-locale one.`);
    const lx = complete(p, undefined);
    lexicons.set(id, lx);
    return lx;
}

function complete(p: VocabularyPack, parent: Lexicon | undefined): Lexicon {
    const need = <T>(v: T | undefined, inherited: T | undefined, what: string): T => {
        if (v !== undefined) return v;
        if (inherited !== undefined) return inherited;
        throw new VocabularyError(`Pack "${p.locale}" has no ${what} and extends no pack that has.`);
    };
    return {
        locale: p.locale,
        country: need(p.country, parent?.country, 'country'),
        currency: p.currency ?? parent?.currency ?? currencyOf(p.country ?? parent?.country),
        firstNames: need(p.people?.firstNames, parent?.firstNames, 'people.firstNames'),
        lastNames: need(p.people?.lastNames, parent?.lastNames, 'people.lastNames'),
        places: need(p.places, parent?.places, 'places'),
        streetFormat: p.streets?.format ?? parent?.streetFormat ?? '{number} {street}',
        streets: need(p.streets?.names, parent?.streets, 'streets.names'),
        phones: need(p.phones, parent?.phones, 'phones'),
        companyFormat: p.companies?.format ?? parent?.companyFormat ?? '{last} {name} {suffix}',
        companyNames: need(p.companies?.names, parent?.companyNames, 'companies.names'),
        companySuffixes: need(p.companies?.suffixes, parent?.companySuffixes, 'companies.suffixes'),
        productFormat: p.products?.format ?? parent?.productFormat ?? '{line} {noun}',
        productNouns: need(p.products?.nouns, parent?.productNouns, 'products.nouns'),
        productLines: need(p.products?.lines, parent?.productLines, 'products.lines'),
        words: need(p.words, parent?.words, 'words'),
    };
}

function currencyOf(country: string | undefined): string {
    return country === 'US' ? 'USD' : country === 'GB' ? 'GBP' : country === 'CH' ? 'CHF' : 'EUR';
}

const LIST_KEYS: [string, (p: VocabularyPack) => unknown][] = [
    ['people.firstNames', p => p.people?.firstNames],
    ['people.lastNames', p => p.people?.lastNames],
    ['streets.names', p => p.streets?.names],
    ['phones', p => p.phones],
    ['companies.names', p => p.companies?.names],
    ['companies.suffixes', p => p.companies?.suffixes],
    ['products.nouns', p => p.products?.nouns],
    ['products.lines', p => p.products?.lines],
    ['words', p => p.words],
];

/** The shape a pack document must have; every problem is reported at once. */
export function checkPack(p: VocabularyPack): void {
    const problems: string[] = [];
    if (!p || typeof p !== 'object') throw new VocabularyError('A vocabulary pack is a JSON object.');
    if (typeof p.locale !== 'string' || !p.locale) problems.push('"locale" must be a non-empty string');
    for (const [key, get] of LIST_KEYS) {
        const v = get(p);
        if (v === undefined) continue;
        if (!Array.isArray(v) || v.length === 0 || v.some(x => typeof x !== 'string' || !x.trim())) problems.push(`"${key}" must be a non-empty list of non-empty strings`);
    }
    if (p.places !== undefined) {
        if (!Array.isArray(p.places) || p.places.length === 0) problems.push('"places" must be a non-empty list');
        else p.places.forEach((pl, i) => {
            if (!pl || typeof pl.city !== 'string' || !pl.city.trim()) problems.push(`places[${i}] needs a "city"`);
        });
    }
    if (p.extends !== undefined && !canonicalLocale(p.extends)) problems.push(`"extends": unknown locale "${p.extends}" (built-in: ${builtInLocales().join(', ')})`);
    for (const [key, fmt, slots] of [
        ['streets.format', p.streets?.format, ['{number}', '{street}']],
        ['products.format', p.products?.format, ['{noun}']],
        ['companies.format', p.companies?.format, ['{name}']],
    ] as const) {
        if (fmt !== undefined && (typeof fmt !== 'string' || slots.some(s => !fmt.includes(s)))) problems.push(`"${key}" must be a string containing ${slots.join(' and ')}`);
    }
    if (p.mix !== undefined && (typeof p.mix !== 'object' || Array.isArray(p.mix))) problems.push('"mix" maps locales to weights');
    if (problems.length) throw new VocabularyError(`Vocabulary pack "${typeof p.locale === 'string' ? p.locale : '?'}": ${problems.join('; ')}.`);
}

export function pickAt<T>(items: readonly T[], u: number): T {
    return items[Math.min(items.length - 1, Math.floor(u * items.length))];
}

/** Rank (0-based) of a Zipf draw over `n` ranks with exponent `s`, by inverting the CDF. */
export function zipfIndex(n: number, s: number, u: number): number {
    if (n <= 1) return 0;
    const cdf = zipfCdf(n, s);
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (cdf[mid] > u) hi = mid;
        else lo = mid + 1;
    }
    return lo;
}

const cdfs = new Map<string, Float64Array>();

export function zipfCdf(n: number, s: number): Float64Array {
    const key = `${n}:${s}`;
    let c = cdfs.get(key);
    if (!c) {
        c = new Float64Array(n);
        let acc = 0;
        for (let r = 1; r <= n; r++) acc += Math.pow(r, -s);
        let run = 0;
        for (let r = 1; r <= n; r++) c[r - 1] = (run += Math.pow(r, -s) / acc);
        c[n - 1] = 1;
        if (cdfs.size > 64) cdfs.clear();
        cdfs.set(key, c);
    }
    return c;
}

/** `#` → a digit, `?` → an uppercase letter, the rest as written. */
export function fillShape(shape: string, rng: Stream): string {
    let out = '';
    for (const ch of shape) {
        if (ch === '#') out += String(Math.floor(rng.uniform() * 10));
        else if (ch === '?') out += String.fromCharCode(65 + Math.floor(rng.uniform() * 26));
        else out += ch;
    }
    return out;
}

/** Lowercase ASCII letters and digits only: `Thi Mai` → `thimai`, `D'Angelo` → `dangelo`, `Müller` → `muller`. */
export function slug(s: string): string {
    return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/ß/g, 'ss').replace(/[^a-z0-9]/g, '');
}

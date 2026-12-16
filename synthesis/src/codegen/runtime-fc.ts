/**
 * The fast-check runtime an emitted module ships with: the text of kinds.ts,
 * assembled from the helpers every module needs and the kinds the model uses.
 * Each kind is a generator in fast-check's idiom and a validator, written here
 * once and tested against synthy's own kinds (test/codegen.test.ts), so a
 * project that never installs synthy gets the same values and the same checks.
 */
import type { KindName } from '../kinds/index.js';

export const RUNTIME_HEADER = String.raw`import * as fc from 'fast-check';
import { LEXICONS, NULL_RATE, type Lexicon, type Place } from './vocabulary.js';

// ---------------------------------------------------------------------------
// Nulls, comparisons and arithmetic as the certificate reads them (SQL CHECK:
// a comparison with a null does not break a rule)
// ---------------------------------------------------------------------------

export const nn = <T>(x: T): x is NonNullable<T> => x !== null && x !== undefined;
const ms = (x: unknown): unknown => (x instanceof Date ? x.getTime() : x);

export function cmp(op: string, a: unknown, b: unknown): boolean {
    if (!nn(a) || !nn(b)) return true;
    const x = ms(a) as number | string | boolean;
    const y = ms(b) as number | string | boolean;
    const same = x === y || String(x) === String(y);
    switch (op) {
        case '=':
            return same;
        case '!=':
        case '<>':
            return !same;
        case '<':
            return x < y;
        case '<=':
            return x <= y;
        case '>':
            return x > y;
        case '>=':
            return x >= y;
        default:
            return false;
    }
}

export function arith(op: string, a: unknown, b: unknown): number | null {
    if (!nn(a) || !nn(b)) return null;
    const x = Number(a);
    const y = Number(b);
    switch (op) {
        case '+':
            return x + y;
        case '-':
            return x - y;
        case '*':
            return x * y;
        case '/':
            return y === 0 ? null : x / y;
        case '%':
            return y === 0 ? null : x % y;
        default:
            return null;
    }
}

export const sum = (xs: unknown[]): number => xs.reduce<number>((s, x) => s + (nn(x) ? Number(x) : 0), 0);

export function agg(fn: 'min' | 'max' | 'avg', xs: unknown[]): number | null {
    const ns = xs.filter(nn).map(Number);
    if (!ns.length) return null;
    return fn === 'min' ? Math.min(...ns) : fn === 'max' ? Math.max(...ns) : sum(ns) / ns.length;
}

export const len = (x: unknown): number | null => (nn(x) ? String(x).length : null);
export const round = (x: number, d: number): number => Math.round(x * 10 ** d) / 10 ** d;

/** Sets o.a.b = v when o.a exists; a derivation never creates the value it writes into. */
export function setPath(o: Record<string, unknown>, segs: readonly string[], v: unknown): void {
    let cur: Record<string, unknown> = o;
    for (const s of segs.slice(0, -1)) {
        const next = cur[s];
        if (!next || typeof next !== 'object') return;
        cur = next as Record<string, unknown>;
    }
    cur[segs[segs.length - 1]] = v;
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

export const pick = <T>(xs: readonly T[]): fc.Arbitrary<T> => fc.constantFrom(...xs);

/** One of the values, each as likely as its weight (a share, a mix: 0.72 and 0.1 are fine). */
export function weighted<T>(entries: readonly (readonly [T, number])[]): fc.Arbitrary<T> {
    return fc.oneof(...entries.map(([v, w]) => ({ arbitrary: fc.constant(v), weight: Math.max(1, Math.round(w * 1000)) })));
}

export const optional = <T>(arb: fc.Arbitrary<T>, nullRate = NULL_RATE): fc.Arbitrary<T | null> => (nullRate <= 0 ? arb : fc.option(arb, { nil: null, freq: Math.max(1, Math.round(1 / nullRate)) }));

export const uuid = (): fc.Arbitrary<string> => fc.uuid({ version: 4 });

/** Ids for a reference: the ones given, or fresh uuids. */
export const idsOf = (given: fc.Arbitrary<string> | readonly string[] | undefined): fc.Arbitrary<string> => (given === undefined ? uuid() : Array.isArray(given) ? fc.constantFrom(...(given as readonly string[])) : (given as fc.Arbitrary<string>));

const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x));

export function uniformNumber(min: number, max: number, decimals: number): fc.Arbitrary<number> {
    if (decimals === 0) return fc.integer({ min: Math.ceil(min), max: Math.floor(max) });
    return fc.double({ min, max, noNaN: true, noDefaultInfinity: true }).map(x => clamp(round(x, decimals), min, max));
}

/** Skewed amounts: median × exp(sigma·z), clamped to the range. */
export function lognormal(median: number, sigma: number, min: number, max: number, decimals: number): fc.Arbitrary<number> {
    return fc.tuple(fc.double({ min: 1e-12, max: 1 - 1e-12, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true })).map(([u1, u2]) => {
        const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
        return clamp(round(median * Math.exp(sigma * z), decimals), min, max);
    });
}

/** The index 0..n-1 of a Zipf draw with exponent s: the first ranks far more often than the last. */
export function zipfIndex(n: number, s: number, u: number): number {
    let total = 0;
    for (let k = 1; k <= n; k++) total += 1 / k ** s;
    let acc = 0;
    for (let k = 1; k <= n; k++) {
        acc += 1 / k ** s / total;
        if (u < acc) return k - 1;
    }
    return n - 1;
}

export const zipfInt = (min: number, max: number, exponent: number): fc.Arbitrary<number> => fc.double({ min: 0, max: 1, noNaN: true }).map(u => min + zipfIndex(max - min + 1, exponent, u));

export const digits = (n: number): fc.Arbitrary<string> => fc.array(fc.integer({ min: 0, max: 9 }), { minLength: n, maxLength: n }).map(ds => ds.join(''));
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const letters = (n: number): fc.Arbitrary<string> => fc.array(fc.integer({ min: 0, max: 25 }), { minLength: n, maxLength: n }).map(ds => ds.map(i => LETTERS[i]).join(''));

/** A shape filled: '#' a digit, '?' an uppercase letter, the rest as written. */
export function fillShape(shape: string): fc.Arbitrary<string> {
    const slots = [...shape].filter(c => c === '#' || c === '?').length;
    return fc.array(fc.integer({ min: 0, max: 25 }), { minLength: slots, maxLength: slots }).map(draws => {
        let i = 0;
        return [...shape].map(c => (c === '#' ? String(draws[i++] % 10) : c === '?' ? LETTERS[draws[i++]] : c)).join('');
    });
}

export function dateBetween(from: Date, to: Date, dayOnly: boolean): fc.Arbitrary<Date> {
    return fc.date({ min: from, max: to, noInvalidDate: true }).map(d => (dayOnly ? new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())) : new Date(Math.floor(d.getTime() / 1000) * 1000)));
}

/** A text cut or padded into its length bounds. */
export function fitLength(s: string, min?: number, max?: number): string {
    let out = s;
    if (max !== undefined && out.length > max) out = out.slice(0, max).trimEnd() || out.slice(0, max);
    if (min !== undefined && out.length < min) out = (out + ' ' + out).repeat(Math.ceil(min / Math.max(1, out.length + 1))).slice(0, min);
    return out;
}

export const slug = (s: string): string =>
    s
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');

const titleCase = (s: string) => s.replace(/(^|\s)(\p{L})/gu, (_, sp: string, c: string) => sp + c.toUpperCase());

// ---------------------------------------------------------------------------
// Personas: one person in one place, drawn once per individual, so a name, an
// email and an address agree
// ---------------------------------------------------------------------------

export interface Persona {
    lexicon: Lexicon;
    first: string;
    last: string;
    place: Place;
    street: string;
    streetNumber: number;
    number: number;
    domain: string;
    company: string;
    /** 9 digits, Luhn-valid: the SIREN a SIRET and a VAT number agree with. */
    siren: string;
}

export function arbPersona(): fc.Arbitrary<Persona> {
    return weighted(LEXICONS.map(l => [l.lexicon, l.weight] as const)).chain(lx =>
        fc
            .record({
                first: pick(lx.firstNames),
                last: pick(lx.lastNames),
                place: pick(lx.places),
                street: pick(lx.streets),
                streetNumber: fc.integer({ min: 1, max: 180 }),
                number: fc.integer({ min: 1, max: 999 }),
                domain: pick(['example.com', 'example.org', 'example.net']),
                company: pick(lx.companyNames),
                siren: digits(8).map(d => d + luhnDigit(d)),
            }, { noNullPrototype: true })
            .map(r => ({ lexicon: lx, ...r })),
    );
}

export const fullName = (p: Persona): string => p.first + ' ' + p.last;
export const streetLine = (p: Persona): string => p.lexicon.streetFormat.replace('{number}', String(p.streetNumber)).replace('{street}', p.street);
export const companyName = (p: Persona): fc.Arbitrary<string> => pick(p.lexicon.companySuffixes.length ? p.lexicon.companySuffixes : ['']).map(suffix => p.lexicon.companyFormat.replace('{name}', p.company).replace('{suffix}', suffix).replace(/\s+/g, ' ').trim());
export const words = (lx: Lexicon, min: number, max: number): fc.Arbitrary<string> => fc.array(pick(lx.words), { minLength: min, maxLength: max }).map(ws => ws.join(' '));
export const sentence = (lx: Lexicon, min: number, max: number): fc.Arbitrary<string> => words(lx, min, max).map(titleCase);
export const productName = (lx: Lexicon): fc.Arbitrary<string> => fc.tuple(pick(lx.productLines.length ? lx.productLines : lx.words), pick(lx.productNouns.length ? lx.productNouns : lx.words)).map(([line, noun]) => titleCase(lx.productFormat.replace('{line}', line).replace('{noun}', noun).replace('{adjective}', line).replace(/\s+/g, ' ').trim()));

// ---------------------------------------------------------------------------
// Check digits
// ---------------------------------------------------------------------------

export function luhnDigit(body: string): string {
    let s = 0;
    let double = true;
    for (let i = body.length - 1; i >= 0; i--) {
        let d = Number(body[i]);
        if (double) {
            d *= 2;
            if (d > 9) d -= 9;
        }
        s += d;
        double = !double;
    }
    return String((10 - (s % 10)) % 10);
}

export const luhnValid = (s: string): boolean => /^\d{2,}$/.test(s) && luhnDigit(s.slice(0, -1)) === s.slice(-1);

export function gs1Digit(body: string): string {
    let s = 0;
    for (let i = 0; i < body.length; i++) s += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
    return String((10 - (s % 10)) % 10);
}

export const gs1Valid = (s: string): boolean => /^\d{8,14}$/.test(s) && gs1Digit(s.slice(0, -1)) === s.slice(-1);

/** The remainder of a long decimal string modulo 97, 7 digits at a time. */
export function mod97(numeric: string): number {
    let r = 0;
    for (let i = 0; i < numeric.length; i += 7) r = Number(String(r) + numeric.slice(i, i + 7)) % 97;
    return r;
}

const ibanNumeric = (s: string): string => [...s].map(c => (/[A-Z]/.test(c) ? String(c.charCodeAt(0) - 55) : c)).join('');

export const IBAN_LENGTHS: Record<string, number> = { FR: 27, DE: 22, GB: 22, ES: 24, IT: 27, NL: 18, BE: 16, PT: 25, CH: 21, AT: 20, LU: 20, IE: 22, PL: 28, SE: 24, DK: 18, NO: 15, FI: 18 };

export function ibanCheck(country: string, bban: string): string {
    return String(98 - mod97(ibanNumeric(bban + country + '00'))).padStart(2, '0');
}

export function ibanValid(s: string): boolean {
    const v = s.replace(/\s+/g, '').toUpperCase();
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(v)) return false;
    const expected = IBAN_LENGTHS[v.slice(0, 2)];
    if (expected !== undefined && v.length !== expected) return false;
    return mod97(ibanNumeric(v.slice(4) + v.slice(0, 4))) === 1;
}
`;

/** The text of one kind: its arbitrary and its validator. `p` is the persona, `prefix` the literal a pattern starts with. */
export const KIND_SNIPPETS: Record<Exclude<KindName, 'text' | 'percentage' | 'money'>, string> = {
    email: String.raw`
export const arbEmail = (p: Persona): fc.Arbitrary<string> => fc.constant(slug(p.first) + '.' + slug(p.last) + p.number + '@' + p.domain);
export const isEmail = (s: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);`,

    phone: String.raw`
export const arbPhone = (p: Persona): fc.Arbitrary<string> => pick(p.lexicon.phones).chain(fillShape);
export const isPhone = (s: string): boolean => /^\+?[0-9][0-9 ().-]{4,22}[0-9]$/.test(s) && s.replace(/[^0-9]/g, '').length >= 6;`,

    url: String.raw`
export const arbUrl = (p: Persona): fc.Arbitrary<string> => fc.tuple(pick(p.lexicon.words), fc.integer({ min: 1, max: 9999 })).map(([w, n]) => 'https://www.' + p.domain + '/' + slug(w) + '/' + n);
export const isUrl = (s: string): boolean => /^https?:\/\/[^\s/?#]+\.[^\s/?#]+([/?#]\S*)?$/i.test(s);`,

    slug: String.raw`
export const arbSlug = (p: Persona): fc.Arbitrary<string> => fc.array(pick(p.lexicon.words), { minLength: 1, maxLength: 3 }).map(ws => slug(ws.join(' ')));
export const isSlug = (s: string): boolean => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s);`,

    postcode: String.raw`
export const arbPostcode = (p: Persona): fc.Arbitrary<string> => fillShape(p.place.postalCode ?? '#####');
export const isPostcode = (s: string): boolean => /^[A-Z0-9][A-Z0-9 -]{1,8}[A-Z0-9]$/i.test(s);`,

    iban: String.raw`
/** The BBAN shapes of the countries the packs cover; another country gets Germany's. */
const BBAN: Record<string, () => fc.Arbitrary<string>> = {
    FR: () => fc.tuple(digits(5), digits(5), digits(11)).map(([bank, branch, account]) => {
        const key = 97 - mod97(bank + branch + account + '00');
        return bank + branch + account + String(key).padStart(2, '0');
    }),
    DE: () => digits(18),
    GB: () => fc.tuple(letters(4), digits(14)).map(x => x.join('')),
    ES: () => digits(20),
    IT: () => fc.tuple(letters(1), digits(22)).map(x => x.join('')),
    NL: () => fc.tuple(letters(4), digits(10)).map(x => x.join('')),
    BE: () => digits(10).map(d => d + String(mod97(d) || 97).padStart(2, '0')),
};
export function arbIban(p: Persona, prefix = ''): fc.Arbitrary<string> {
    const country = /^[A-Z]{2}/.test(prefix) ? prefix.slice(0, 2) : p.lexicon.country in BBAN ? p.lexicon.country : 'DE';
    return (BBAN[country] ?? BBAN.DE)().map(bban => country + ibanCheck(country, bban) + bban);
}
export const isIban = ibanValid;`,

    bic: String.raw`
export function arbBic(p: Persona, prefix = ''): fc.Arbitrary<string> {
    const country = /^[A-Z]{4}[A-Z]{2}/.test(prefix) ? prefix.slice(4, 6) : p.lexicon.country;
    return fc.tuple(letters(4), letters(2), fc.boolean()).map(([bank, loc, branch]) => bank + country + loc + (branch ? 'XXX' : ''));
}
export const isBic = (s: string): boolean => /^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(s);`,

    siren: String.raw`
export const arbSiren = (p: Persona): fc.Arbitrary<string> => fc.constant(p.siren);
export const isSiren = (s: string): boolean => /^\d{9}$/.test(s) && luhnValid(s);`,

    siret: String.raw`
export const arbSiret = (p: Persona): fc.Arbitrary<string> => digits(4).map(nic => p.siren + nic + luhnDigit(p.siren + nic));
export const isSiret = (s: string): boolean => /^\d{14}$/.test(s) && luhnValid(s);`,

    vat: String.raw`
// The VAT check digits synthy verifies (src/kinds/checks.ts): a number of one of these countries passes its own check
function mod1110Digit(eight: string): string {
    let p = 10;
    for (const ch of eight) {
        let s = (ch.charCodeAt(0) - 48 + p) % 10;
        if (s === 0) s = 10;
        p = (2 * s) % 11;
    }
    const c = 11 - p;
    return String(c === 10 ? 0 : c);
}
function nlElevenDigit(eight: string): string | undefined {
    let s = 0;
    for (let i = 0; i < 8; i++) s += (eight.charCodeAt(i) - 48) * (9 - i);
    const c = s % 11;
    return c === 10 ? undefined : String(c);
}
function esCifDigit(seven: string): string {
    let even = 0;
    let odd = 0;
    for (let i = 0; i < 7; i++) {
        const d = seven.charCodeAt(i) - 48;
        if (i % 2 === 1) even += d;
        else odd += Math.floor((2 * d) / 10) + ((2 * d) % 10);
    }
    return String((10 - ((even + odd) % 10)) % 10);
}
function gbVatCheck(seven: string): string {
    let s = 0;
    for (let i = 0; i < 7; i++) s += (seven.charCodeAt(i) - 48) * (8 - i);
    return String((97 - (s % 97)) % 97).padStart(2, '0');
}
function gbVatValid(nine: string): boolean {
    let s = 0;
    for (let i = 0; i < 7; i++) s += (nine.charCodeAt(i) - 48) * (8 - i);
    s += Number(nine.slice(7));
    return s % 97 === 0 || (s + 55) % 97 === 0;
}
const frVatKey = (siren: string): string => String((12 + 3 * (Number(siren) % 97)) % 97).padStart(2, '0');
export function arbVat(p: Persona, prefix = ''): fc.Arbitrary<string> {
    const country = /^[A-Z]{2}/.test(prefix) ? prefix.slice(0, 2) : p.lexicon.country;
    switch (country) {
        case 'FR':
            return fc.constant('FR' + frVatKey(p.siren) + p.siren);
        case 'DE':
            return fc.tuple(fc.integer({ min: 1, max: 9 }), digits(7)).map(([f, d]) => 'DE' + f + d + mod1110Digit(f + d));
        case 'IT':
            return digits(10).map(d => 'IT' + d + luhnDigit(d));
        case 'ES':
            return fc.tuple(pick(['A', 'B']), digits(7)).map(([l, d]) => 'ES' + l + d + esCifDigit(d));
        case 'NL':
            return digits(8).filter(d => nlElevenDigit(d) !== undefined).map(d => 'NL' + d + nlElevenDigit(d) + 'B01');
        case 'BE':
            return fc.tuple(pick(['0', '1']), digits(7)).map(([f, d]) => 'BE' + f + d + String(97 - (Number(f + d) % 97)).padStart(2, '0'));
        case 'GB':
            return digits(7).map(d => 'GB' + d + gbVatCheck(d));
        default:
            return digits(9).map(d => country + d);
    }
}
export function isVat(s: string): boolean {
    const v = s.replace(/[ .-]/g, '').toUpperCase();
    const cc = v.slice(0, 2);
    const body = v.slice(2);
    switch (cc) {
        case 'FR':
            return /^[0-9]{11}$/.test(body) && luhnValid(body.slice(2)) && frVatKey(body.slice(2)) === body.slice(0, 2);
        case 'DE':
            return /^[1-9][0-9]{8}$/.test(body) && mod1110Digit(body.slice(0, 8)) === body[8];
        case 'IT':
            return /^[0-9]{11}$/.test(body) && luhnValid(body);
        case 'ES':
            return /^[AB][0-9]{8}$/.test(body) && esCifDigit(body.slice(1, 8)) === body[8];
        case 'NL':
            return /^[0-9]{9}B[0-9]{2}$/.test(body) && nlElevenDigit(body.slice(0, 8)) === body[8];
        case 'BE':
            return /^[01][0-9]{9}$/.test(body) && 97 - (Number(body.slice(0, 8)) % 97) === Number(body.slice(8));
        case 'GB':
            return /^[0-9]{9}$/.test(body) && gbVatValid(body);
        default:
            return /^[A-Z]{2}[A-Z0-9]{2,13}$/.test(v);
    }
}`,

    isbn: String.raw`
export const arbIsbn = (): fc.Arbitrary<string> => digits(9).map(d => '978' + d + gs1Digit('978' + d));
export const isIsbn = (s: string): boolean => /^97[89][0-9]{10}$/.test(s) && gs1Valid(s);`,

    ean: String.raw`
export const arbEan = (): fc.Arbitrary<string> => digits(12).map(d => d + gs1Digit(d));
export const isEan = (s: string): boolean => /^([0-9]{8}|[0-9]{12,14})$/.test(s) && gs1Valid(s);`,

    card: String.raw`
/** Numbers in the test ranges processors reserve, with their lengths; never a real card. */
const TEST_BINS: [string, number][] = [['400000', 16], ['411111', 16], ['424242', 16], ['555555', 16], ['510510', 16], ['222300', 16], ['378282', 15], ['371449', 15]];
export const arbCard = (): fc.Arbitrary<string> => pick(TEST_BINS).chain(([bin, length]) => digits(length - bin.length - 1).map(d => bin + d + luhnDigit(bin + d)));
export const isCard = (s: string): boolean => /^[0-9]{12,19}$/.test(s) && luhnValid(s);`,

    color: String.raw`
export const arbColor = (): fc.Arbitrary<string> => fc.integer({ min: 0, max: 0xffffff }).map(n => '#' + n.toString(16).padStart(6, '0'));
export const isColor = (s: string): boolean => /^#[0-9a-f]{6}$/i.test(s);`,

    ip: String.raw`
/** Addresses in RFC 5737's documentation blocks, never a host on the Internet. */
export const arbIp = (): fc.Arbitrary<string> => fc.tuple(pick(['192.0.2', '198.51.100', '203.0.113']), fc.integer({ min: 1, max: 254 })).map(([block, n]) => block + '.' + n);
export const isIp = (s: string): boolean => /^(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])){3}$/.test(s);`,

    plate: String.raw`
/** The plate shapes of the packs' countries (synthy's own table); another country gets the US shapes. */
const PLATES: Record<string, string[]> = { FR: ['??-###-??'], DE: ['B-?? ####', 'M-?? ###', 'HH-?? ###', 'K-?? ####', 'F-? ####', 'S-?? ###'], ES: ['#### ???'], IT: ['?? ###??'], NL: ['##-???-#', '?-###-??', '??-###-?'], GB: ['??## ???'], BE: ['#-???-###'], US: ['???-####', '#??-####'] };
export const arbPlate = (p: Persona): fc.Arbitrary<string> => pick(PLATES[p.lexicon.country] ?? PLATES.US).chain(fillShape);
export const isPlate = (s: string): boolean => /^[A-Z0-9][A-Z0-9 -]{4,10}[A-Z0-9]$/.test(s);`,
};

/** kinds.ts for a model: the runtime and the kinds it uses. */
export function runtimeText(kinds: readonly KindName[]): string {
    const used = kinds.filter((k): k is keyof typeof KIND_SNIPPETS => k in KIND_SNIPPETS);
    const parts = [RUNTIME_HEADER];
    if (used.length) parts.push('// ---------------------------------------------------------------------------', '// Kinds: each a generator and the test of one of its values', '// ---------------------------------------------------------------------------');
    for (const k of used) parts.push(KIND_SNIPPETS[k].trimStart());
    return parts.join('\n') + '\n';
}

/** The generator and validator of a kind, as kinds.ts names them. */
export const KIND_FUNCTIONS: Record<keyof typeof KIND_SNIPPETS, { arb: string; is: string; persona: boolean; prefix: boolean }> = {
    email: { arb: 'arbEmail', is: 'isEmail', persona: true, prefix: false },
    phone: { arb: 'arbPhone', is: 'isPhone', persona: true, prefix: false },
    url: { arb: 'arbUrl', is: 'isUrl', persona: true, prefix: false },
    slug: { arb: 'arbSlug', is: 'isSlug', persona: true, prefix: false },
    postcode: { arb: 'arbPostcode', is: 'isPostcode', persona: true, prefix: false },
    iban: { arb: 'arbIban', is: 'isIban', persona: true, prefix: true },
    bic: { arb: 'arbBic', is: 'isBic', persona: true, prefix: true },
    siren: { arb: 'arbSiren', is: 'isSiren', persona: true, prefix: false },
    siret: { arb: 'arbSiret', is: 'isSiret', persona: true, prefix: false },
    vat: { arb: 'arbVat', is: 'isVat', persona: true, prefix: true },
    isbn: { arb: 'arbIsbn', is: 'isIsbn', persona: false, prefix: false },
    ean: { arb: 'arbEan', is: 'isEan', persona: false, prefix: false },
    card: { arb: 'arbCard', is: 'isCard', persona: false, prefix: false },
    color: { arb: 'arbColor', is: 'isColor', persona: false, prefix: false },
    ip: { arb: 'arbIp', is: 'isIp', persona: false, prefix: false },
    plate: { arb: 'arbPlate', is: 'isPlate', persona: true, prefix: false },
};

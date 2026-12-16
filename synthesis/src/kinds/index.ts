/**
 * Typed values: generators bound to the domain's value types.
 *
 * A kind is a concept a value type of the model can stand for (an email, an
 * IBAN, a SIRET, a percentage) with a generator that yields valid instances of
 * it, not strings that look like one, and a test that tells why a value is not
 * one. Kinds are dependency-free and deterministic: they draw from the stream
 * forked for the one value they make, and from the row's persona, so an IBAN's
 * country is the row's country and a pack swap changes text columns only.
 *
 * A field gets a kind from the scenario (`Iban as iban`), else from the value
 * type's or the field's own name (src/engine/typed.ts); the field's `pattern`,
 * `minLength` and `maxLength` constrain every kind. A kind whose check can be
 * written in SQL also gives the certificate a question (src/verify/checksql.ts).
 */
import type { Stream } from '../rng/stream.js';
import { Stream as RngStream } from '../rng/stream.js';
import { hash128 } from '../rng/hash.js';
import { fillShape, pickAt, slug, type Persona } from '../vocab/index.js';
import {
    beCheck, esCifDigit, esControl, frVatKey, gbVatCheck, gtinDigit, gtinValid, ibanCheck, ibanProblem, itCin, luhnDigit,
    luhnValid, mod1110Digit, nlElevenDigit, ribKey, vatProblem,
} from './checks.js';

export type KindName =
    | 'email' | 'phone' | 'url' | 'slug' | 'postcode' | 'iban' | 'bic' | 'siren' | 'siret' | 'vat' | 'isbn' | 'ean' | 'card'
    | 'color' | 'ip' | 'plate' | 'text' | 'percentage' | 'money';

/** The check-digit algorithms the certificate asks in SQL. */
export type CheckAlgorithm = 'luhn' | 'iban' | 'gtin' | 'vat';

/** What a kind generates from: the row's person and place, the field's constraints. */
export interface KindContext {
    persona: Persona;
    /** The literal every match of the field's pattern starts with (`FR` for `^FR\d{2}…`), or ''. */
    prefix: string;
    minLength?: number;
    maxLength?: number;
}

interface KindBase {
    name: KindName;
    /** One line, for `synthy kinds`, the docs and messages. */
    description: string;
}

/** A kind of text value. */
export interface TextKind extends KindBase {
    of: 'text';
    /** Shortest and longest value it produces (the editor refuses a field that allows none of them). */
    length?: [number, number];
    generate?(rng: Stream, k: KindContext): string;
    /** Why a value is not one of these, or undefined. */
    problem?(value: string): string | undefined;
    /** The check digit the certificate asks, with the digits' count when it is fixed by the kind. */
    check?: { algorithm: CheckAlgorithm; digits?: [number, number] };
    /** A value it produces, for the docs. */
    example?: string;
}

/** A kind of number or of a value type holding one (`percentage`), or of an amount and its currency (`money`). */
export interface NumberKind extends KindBase {
    of: 'number' | 'money';
}

export type Kind = TextKind | NumberKind;

// -----------------------------------------------------------------------------
// Countries
// -----------------------------------------------------------------------------

/** A country a kind does not know falls back to this one (an en-US row's IBAN is German). */
export const FALLBACK_COUNTRY = 'DE';

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const digits = (rng: Stream, n: number) => {
    let s = '';
    for (let i = 0; i < n; i++) s += String(Math.floor(rng.uniform() * 10));
    return s;
};
const letters = (rng: Stream, n: number, from = LETTERS) => {
    let s = '';
    for (let i = 0; i < n; i++) s += from[Math.floor(rng.uniform() * from.length)];
    return s;
};
const nonZero = (rng: Stream) => String(1 + Math.floor(rng.uniform() * 9));

/** BBAN builders by country: the bank's own number, with its national check where it has one. */
const BBAN: Record<string, (rng: Stream) => string> = {
    FR: rng => {
        const bank = digits(rng, 5);
        const branch = digits(rng, 5);
        const account = digits(rng, 11);
        return bank + branch + account + ribKey(bank, branch, account);
    },
    DE: rng => digits(rng, 8) + digits(rng, 10),
    ES: rng => {
        const bank = digits(rng, 4);
        const branch = digits(rng, 4);
        const account = digits(rng, 10);
        return bank + branch + esControl('00' + bank + branch) + esControl(account) + account;
    },
    IT: rng => {
        const rest = digits(rng, 5) + digits(rng, 5) + digits(rng, 12);
        return itCin(rest) + rest;
    },
    NL: rng => pickAt(['ABNA', 'INGB', 'RABO', 'SNSB', 'TRIO', 'KNAB'], rng.uniform()) + digits(rng, 10),
    GB: rng => pickAt(['NWBK', 'BARC', 'LOYD', 'HBUK', 'MIDL', 'NAIA'], rng.uniform()) + digits(rng, 6) + digits(rng, 8),
    BE: rng => {
        const ten = digits(rng, 10);
        return ten + beCheck(ten);
    },
    AT: rng => digits(rng, 5) + digits(rng, 11),
    CH: rng => digits(rng, 5) + digits(rng, 12),
    LU: rng => digits(rng, 3) + digits(rng, 13),
    PT: rng => digits(rng, 21),
    IE: rng => pickAt(['AIBK', 'BOFI', 'IPBS'], rng.uniform()) + digits(rng, 6) + digits(rng, 8),
};

/** The country a kind writes for a row: the pattern's literal country when it names one it knows, else the row's, else the fallback. */
function countryOf(k: KindContext, known: (cc: string) => boolean): string {
    const fixed = k.prefix.slice(0, 2).toUpperCase();
    if (/^[A-Z]{2}$/.test(fixed) && known(fixed)) return fixed;
    const own = k.persona.lexicon.country;
    return known(own) ? own : FALLBACK_COUNTRY;
}

/** A stream that depends only on the row's person: the SIREN, SIRET and VAT number of one row agree. */
function personaStream(p: Persona, label: string): Stream {
    return new RngStream(hash128(`${label}|${p.first}|${p.last}|${p.number}|${p.domain}|${p.place.city}|${p.lexicon.locale}`));
}

function sirenOf(p: Persona): string {
    const rng = personaStream(p, 'siren');
    // never 356000000, La Poste's, whose SIRETs follow another rule
    const body = nonZero(rng) + digits(rng, 7);
    return body + luhnDigit(body);
}

const VAT: Record<string, (rng: Stream, p: Persona) => string> = {
    FR: (_, p) => {
        const siren = sirenOf(p);
        return 'FR' + frVatKey(siren) + siren;
    },
    DE: rng => {
        const eight = nonZero(rng) + digits(rng, 7);
        return 'DE' + eight + mod1110Digit(eight);
    },
    IT: rng => {
        const ten = digits(rng, 7) + String(1 + Math.floor(rng.uniform() * 100)).padStart(3, '0');
        return 'IT' + ten + luhnDigit(ten);
    },
    ES: rng => {
        const seven = digits(rng, 7);
        return 'ES' + pickAt(['A', 'B'], rng.uniform()) + seven + esCifDigit(seven);
    },
    NL: rng => {
        for (;;) {
            const eight = nonZero(rng) + digits(rng, 7);
            const d = nlElevenDigit(eight);
            if (d !== undefined) return 'NL' + eight + d + 'B' + String(1 + Math.floor(rng.uniform() * 99)).padStart(2, '0');
        }
    },
    BE: rng => {
        const eight = pickAt(['0', '1'], rng.uniform()) + digits(rng, 7);
        return 'BE' + eight + String(97 - (Number(eight) % 97)).padStart(2, '0');
    },
    GB: rng => {
        const seven = nonZero(rng) + digits(rng, 6);
        return 'GB' + seven + gbVatCheck(seven);
    },
};

/** GS1 prefixes by country (the first three digits of an EAN-13). */
const GS1: Record<string, [number, number]> = {
    FR: [300, 379], DE: [400, 440], ES: [840, 849], IT: [800, 839], NL: [870, 879], GB: [500, 509], US: [0, 139], BE: [540, 549], AT: [900, 919], CH: [760, 769],
};

/** ISBN registration groups by language. */
const ISBN_GROUP: Record<string, string> = { FR: '2', BE: '2', CH: '2', DE: '3', AT: '3', ES: '84', IT: '88', NL: '90', GB: '1', US: '1' };

/** Licence plate shapes by country: `#` a digit, `?` a letter (none of I, O, Q, U), `!` a consonant. */
const PLATES: Record<string, string[]> = {
    FR: ['??-###-??'],
    DE: ['B-?? ####', 'M-?? ###', 'HH-?? ###', 'K-?? ####', 'F-? ####', 'S-?? ###'],
    ES: ['#### !!!'],
    IT: ['?? ###??'],
    NL: ['##-???-#', '?-###-??', '??-###-?'],
    GB: ['??## ???'],
    BE: ['#-???-###'],
    US: ['???-####', '#??-####'],
};
const PLATE_LETTERS = 'ABCDEFGHJKLMNPRSTVWXYZ';
const CONSONANTS = 'BCDFGHJKLMNPRSTVWXYZ';

/** Payment card test ranges: issuer prefixes processors document for testing. */
const TEST_BINS: [string, number][] = [['400000', 16], ['411111', 16], ['424242', 16], ['555555', 16], ['510510', 16], ['222300', 16], ['378282', 15], ['371449', 15]];

/** Documentation address blocks (RFC 5737): never routed. */
const TEST_NETS = ['192.0.2', '198.51.100', '203.0.113'];

function shorten(local: string[], domain: string, max: number | undefined): string {
    for (const l of local) {
        const s = `${l}@${domain}`;
        if (max === undefined || s.length <= max) return s;
    }
    return `${local[local.length - 1]}@${domain}`;
}

// -----------------------------------------------------------------------------
// The registry
// -----------------------------------------------------------------------------

const text = (k: Omit<TextKind, 'of'>): TextKind => ({ of: 'text', ...k });

export const KINDS: Readonly<Record<KindName, Kind>> = Object.freeze({
    email: text({
        name: 'email',
        description: "the row's person at an example domain",
        length: [14, 64],
        example: 'camille.martin214@example.org',
        // the same text as before kinds existed: the persona makes it, no draw
        generate: (_, k) => {
            const p = k.persona;
            const first = slug(p.first);
            const last = slug(p.last);
            return shorten([`${first}.${last}${p.number}`, `${first.slice(0, 1)}${last}${p.number}`, `${last.slice(0, 8)}${p.number}`, `${first.slice(0, 1)}${p.number}`], p.domain, k.maxLength);
        },
        problem: v => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? undefined : 'is not an email address'),
    }),
    phone: text({
        name: 'phone',
        description: "a number in the pack's reserved fiction ranges, in the row's country",
        length: [10, 20],
        example: '+33 6 39 98 41 07',
        generate: (rng, k) => fillShape(pickAt(k.persona.lexicon.phones, rng.uniform()), rng),
        problem: v => (/^\+?[0-9][0-9 ().-]{4,22}[0-9]$/.test(v) && v.replace(/[^0-9]/g, '').length >= 6 ? undefined : 'is not a phone number'),
    }),
    url: text({
        name: 'url',
        description: 'an https URL at www.example.com',
        length: [20, 80],
        example: 'https://www.example.com/garden/4821',
        generate: (rng, k) => `https://www.example.com/${slug(pickAt(k.persona.text.words, rng.uniform()))}/${1 + Math.floor(rng.uniform() * 9999)}`,
        problem: v => (/^https?:\/\/[^\s/?#]+\.[^\s/?#]+([/?#]\S*)?$/i.test(v) ? undefined : 'is not an http(s) URL'),
    }),
    slug: text({
        name: 'slug',
        description: 'lowercase words joined by hyphens',
        length: [3, 48],
        example: 'linen-garden-lamp',
        generate: (rng, k) => {
            const n = 2 + Math.floor(rng.uniform() * 2);
            const ws: string[] = [];
            for (let i = 0; i < n; i++) ws.push(slug(pickAt(k.persona.text.words, rng.uniform())) || 'item');
            let s = ws.join('-');
            if (k.maxLength !== undefined && s.length > k.maxLength) s = s.slice(0, k.maxLength).replace(/-+$/, '');
            return s;
        },
        problem: v => (/^[a-z0-9]+(-[a-z0-9]+)*$/.test(v) ? undefined : 'is not a slug (lowercase letters and digits joined by hyphens)'),
    }),
    postcode: text({
        name: 'postcode',
        description: "the postal code of the row's place",
        length: [3, 10],
        example: '75011',
        generate: (rng, k) => fillShape(k.persona.place.postalCode ?? '#####', rng),
        problem: v => (/^[A-Z0-9][A-Z0-9 -]{1,8}[A-Z0-9]$/i.test(v) ? undefined : 'is not a postal code'),
    }),
    iban: text({
        name: 'iban',
        description: "an IBAN of the row's country, its national and mod-97 check digits right",
        length: [16, 27],
        example: 'FR7630006000011234567890189',
        check: { algorithm: 'iban' },
        generate: (rng, k) => {
            const cc = countryOf(k, c => c in BBAN);
            const bban = BBAN[cc](rng);
            return cc + ibanCheck(cc, bban) + bban;
        },
        problem: ibanProblem,
    }),
    bic: text({
        name: 'bic',
        description: "a BIC (SWIFT code) of a bank in the row's country",
        length: [8, 11],
        example: 'AGRIFRPPXXX',
        generate: (rng, k) => {
            const cc = countryOf(k, () => true);
            const s = letters(rng, 4) + cc + letters(rng, 1) + pickAt(['P', 'M', '2', 'A', 'X'], rng.uniform());
            return rng.uniform() < 0.5 ? s : s + pickAt(['XXX', letters(rng, 3, 'ABCDEFGHJKLMNPRSTVWXYZ0123456789')], rng.uniform());
        },
        problem: v => (/^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(v) ? undefined : 'is not a BIC (4 letters, a country code, 2 and optionally 3 letters or digits)'),
    }),
    siren: text({
        name: 'siren',
        description: "a French company number (9 digits, Luhn), the row's company",
        length: [9, 9],
        example: '732829320',
        check: { algorithm: 'luhn', digits: [9, 9] },
        generate: (_, k) => sirenOf(k.persona),
        problem: v => (/^[0-9]{9}$/.test(v) ? (luhnValid(v) ? undefined : 'fails the Luhn check') : 'is not a SIREN (9 digits)'),
    }),
    siret: text({
        name: 'siret',
        description: "a French establishment number: the row's SIREN, a NIC, Luhn over the 14 digits",
        length: [14, 14],
        example: '73282932000074',
        check: { algorithm: 'luhn', digits: [14, 14] },
        generate: (rng, k) => {
            const body = sirenOf(k.persona) + String(1 + Math.floor(rng.uniform() * 99)).padStart(4, '0');
            return body + luhnDigit(body);
        },
        problem: v => (/^[0-9]{14}$/.test(v) ? (luhnValid(v) ? undefined : 'fails the Luhn check') : 'is not a SIRET (14 digits)'),
    }),
    vat: text({
        name: 'vat',
        description: "an EU-style VAT number of the row's country (FR, DE, IT, ES, NL, BE, GB), check digits right",
        length: [11, 14],
        example: 'FR44732829320',
        check: { algorithm: 'vat' },
        generate: (rng, k) => VAT[countryOf(k, c => c in VAT)](rng, k.persona),
        problem: vatProblem,
    }),
    isbn: text({
        name: 'isbn',
        description: "an ISBN-13 in the registration group of the row's language",
        length: [13, 13],
        example: '9782070368228',
        check: { algorithm: 'gtin', digits: [13, 13] },
        generate: (rng, k) => {
            const group = ISBN_GROUP[k.persona.lexicon.country] ?? '1';
            const body = '978' + group + digits(rng, 12 - 3 - group.length);
            return body + gtinDigit(body);
        },
        problem: v => (/^97[89][0-9]{10}$/.test(v) ? (gtinValid(v) ? undefined : 'fails the ISBN-13 check digit') : 'is not an ISBN-13 (978 or 979 and 10 digits)'),
    }),
    ean: text({
        name: 'ean',
        description: "an EAN-13 with the GS1 prefix of the row's country",
        length: [13, 13],
        example: '3017620422003',
        check: { algorithm: 'gtin', digits: [8, 14] },
        generate: (rng, k) => {
            const [lo, hi] = GS1[k.persona.lexicon.country] ?? GS1[FALLBACK_COUNTRY];
            const body = String(lo + Math.floor(rng.uniform() * (hi - lo + 1))).padStart(3, '0') + digits(rng, 9);
            return body + gtinDigit(body);
        },
        problem: v => (/^([0-9]{8}|[0-9]{12,14})$/.test(v) ? (gtinValid(v) ? undefined : 'fails the GS1 check digit') : 'is not an EAN (8, 12, 13 or 14 digits)'),
    }),
    card: text({
        name: 'card',
        description: 'a payment card number in a processor test range, Luhn right',
        length: [15, 16],
        example: '4242424242424242',
        check: { algorithm: 'luhn', digits: [12, 19] },
        generate: rng => {
            const [bin, len] = TEST_BINS[Math.floor(rng.uniform() * TEST_BINS.length)];
            const body = bin + digits(rng, len - bin.length - 1);
            return body + luhnDigit(body);
        },
        problem: v => (/^[0-9]{12,19}$/.test(v) ? (luhnValid(v) ? undefined : 'fails the Luhn check') : 'is not a card number (12 to 19 digits)'),
    }),
    color: text({
        name: 'color',
        description: 'a hex color, #rrggbb',
        length: [7, 7],
        example: '#3a7bd5',
        generate: rng => '#' + Array.from({ length: 6 }, () => '0123456789abcdef'[Math.floor(rng.uniform() * 16)]).join(''),
        problem: v => (/^#[0-9a-fA-F]{6}$/.test(v) ? undefined : 'is not a hex color (#rrggbb)'),
    }),
    ip: text({
        name: 'ip',
        description: 'an IPv4 address in the documentation blocks (RFC 5737)',
        length: [9, 15],
        example: '198.51.100.23',
        generate: rng => `${TEST_NETS[Math.floor(rng.uniform() * TEST_NETS.length)]}.${1 + Math.floor(rng.uniform() * 254)}`,
        problem: v => (/^(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])){3}$/.test(v) ? undefined : 'is not an IPv4 address'),
    }),
    plate: text({
        name: 'plate',
        description: "a licence plate shaped like the row's country's",
        length: [7, 10],
        example: 'GH-482-KT',
        generate: (rng, k) => {
            const shape = pickAt(PLATES[k.persona.lexicon.country] ?? PLATES.US, rng.uniform());
            let s = '';
            for (const ch of shape) s += ch === '#' ? String(Math.floor(rng.uniform() * 10)) : ch === '?' ? letters(rng, 1, PLATE_LETTERS) : ch === '!' ? letters(rng, 1, CONSONANTS) : ch;
            return s;
        },
        problem: v => (/^[A-Z0-9][A-Z0-9 -]{4,10}[A-Z0-9]$/.test(v) ? undefined : 'is not a licence plate'),
    }),
    text: text({
        name: 'text',
        description: "plain text: no kind; the field's pattern or its name decides, as without a binding",
    }),
    percentage: { name: 'percentage', of: 'number', description: 'a number from 0 to 100, within the field\'s own bounds' },
    money: { name: 'money', of: 'money', description: "an amount of the scenario's decimals, never negative, and the pack's currency" },
});

export const KIND_NAMES = Object.keys(KINDS) as KindName[];

export function kindOf(name: string): Kind | undefined {
    return (KINDS as Record<string, Kind>)[name];
}

// -----------------------------------------------------------------------------
// Inference: what a value type's or a field's name calls for
// -----------------------------------------------------------------------------

/** `contactEmail` → contact email; `IBAN` → iban; `vat_number` → vat number. */
function wordsOf(name: string): string[] {
    return name
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .split(/[^A-Za-z0-9]+/)
        .filter(Boolean)
        .map(w => w.toLowerCase());
}

/** Endings of a name, by kind, in words: a name ends with one of them. */
const ENDINGS: [KindName, string[][]][] = [
    ['email', [['email'], ['e', 'mail'], ['mail'], ['email', 'address'], ['mail', 'address']]],
    ['postcode', [['zip'], ['zip', 'code'], ['zipcode'], ['postcode'], ['postal', 'code'], ['post', 'code']]],
    ['phone', [['phone'], ['phone', 'number'], ['telephone'], ['telephone', 'number'], ['mobile'], ['mobile', 'number'], ['tel']]],
    ['url', [['url'], ['uri'], ['website'], ['homepage'], ['web', 'site'], ['home', 'page']]],
    ['slug', [['slug']]],
    ['iban', [['iban']]],
    ['bic', [['bic'], ['bic', 'code'], ['swift'], ['swift', 'code']]],
    ['siren', [['siren']]],
    ['siret', [['siret']]],
    ['vat', [['vat'], ['vat', 'number'], ['vat', 'id'], ['vat', 'code'], ['vatin'], ['tva', 'number']]],
    ['isbn', [['isbn'], ['isbn13']]],
    ['ean', [['ean'], ['ean13'], ['gtin'], ['gtin13'], ['barcode'], ['bar', 'code'], ['upc']]],
    ['card', [['card', 'number'], ['credit', 'card'], ['pan']]],
    ['color', [['color'], ['colour'], ['color', 'code'], ['hex', 'color']]],
    ['ip', [['ip'], ['ip', 'address'], ['ipv4'], ['ipv4', 'address']]],
    ['plate', [['plate'], ['licence', 'plate'], ['license', 'plate'], ['number', 'plate'], ['registration', 'plate'], ['plate', 'number']]],
    ['percentage', [['percentage'], ['percent'], ['pct']]],
];

/** Names that are a kind only as a whole word: a field `link` is a URL, a field `linkToken` is not. */
const WHOLE: [KindName, string][] = [['url', 'link']];

/** Value type names that are money: an amount and its currency. */
const MONEY_TYPES = /^(money|amount|price|monetary ?amount|cost)$/;

/** The kind a name calls for (a value type's or a field's), if any. */
export function kindForName(name: string): KindName | undefined {
    const ws = wordsOf(name);
    if (!ws.length) return undefined;
    for (const [kind, whole] of WHOLE) if (ws.join('') === whole) return kind;
    for (const [kind, endings] of ENDINGS) {
        for (const e of endings) {
            if (e.length <= ws.length && e.every((w, i) => ws[ws.length - e.length + i] === w)) return kind;
        }
    }
    return undefined;
}

/** True when a value type's name says it is an amount of money. */
export function isMoneyName(name: string): boolean {
    return MONEY_TYPES.test(wordsOf(name).join(' '));
}


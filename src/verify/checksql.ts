/**
 * Check digits as SQL: the certificate's questions on typed columns.
 *
 * Written for any DuckDB, and close to portable SQL: no list lambdas (their
 * syntax changed in DuckDB 1.3), no user functions. A Luhn or GS1 sum is
 * unrolled over the digit positions from the right; an IBAN's mod-97 folds the
 * long number nine digits at a time, which stays within a BIGINT. This file
 * shares no code with the generator's checks (src/kinds/checks.ts): a test
 * makes both agree on valid and corrupted values instead.
 */
import { quoteIdent as q } from '../emit/dataset.js';

/** The kinds the certificate checks in SQL. */
export const CHECKED_KINDS = ['iban', 'siren', 'siret', 'vat', 'isbn', 'ean', 'card'] as const;
export type CheckedKind = (typeof CHECKED_KINDS)[number];

/** ISO 13616 lengths, as the IBAN registry gives them. */
const IBAN_LENGTHS: Record<string, number> = {
    AD: 24, AE: 23, AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18, EE: 20, ES: 24, FI: 18, FR: 27, GB: 22, GR: 27, HR: 21,
    HU: 28, IE: 22, IS: 26, IT: 27, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MT: 31, NL: 18, NO: 15, PL: 28, PT: 25, RO: 24, SE: 24, SI: 19, SK: 24, SM: 27,
};

const full = (s: string, re: string) => `regexp_full_match(${s}, '${re}')`;
/** The k-th digit from the right of `s`, as an integer (NULL past its start). */
const digitFromRight = (s: string, k: number) => `TRY_CAST(substr(${s}, length(${s}) - ${k - 1}, 1) AS INTEGER)`;
/** The i-th digit from the left (1-based). */
const digitAt = (s: string, i: number) => `TRY_CAST(substr(${s}, ${i}, 1) AS INTEGER)`;
const doubled = (d: string) => `(CASE WHEN ${d} >= 5 THEN 2 * ${d} - 9 ELSE 2 * ${d} END)`;

/** Σ of the Luhn terms of a digit string of at most `max` digits, modulo 10 = 0. */
function luhn(s: string, max: number): string {
    const terms: string[] = [];
    for (let k = 1; k <= max; k++) {
        const d = digitFromRight(s, k);
        terms.push(`CASE WHEN length(${s}) >= ${k} THEN ${k % 2 === 1 ? d : doubled(d)} ELSE 0 END`);
    }
    return `(${terms.join(' + ')}) % 10 = 0`;
}

/** GS1: digits weighted 1 and 3 from the right, modulo 10 = 0. */
function gtin(s: string, max: number): string {
    const terms: string[] = [];
    for (let k = 1; k <= max; k++) terms.push(`CASE WHEN length(${s}) >= ${k} THEN ${digitFromRight(s, k)} * ${k % 2 === 1 ? 1 : 3} ELSE 0 END`);
    return `(${terms.join(' + ')}) % 10 = 0`;
}

/** `n` (a string of up to 72 digits) modulo 97, folded nine digits at a time. */
function mod97(n: string): string {
    let r = '0';
    for (let j = 0; j < 8; j++) {
        const chunk = `substr(${n}, ${9 * j + 1}, 9)`;
        r = `((${r}) * CAST(pow(10, length(${chunk})) AS BIGINT) + COALESCE(TRY_CAST(${chunk} AS BIGINT), 0)) % 97`;
    }
    return r;
}

/** Letters to 10..35 (ISO 13616): twenty-six replacements. */
function lettersToNumbers(s: string): string {
    let out = s;
    for (let i = 0; i < 26; i++) out = `replace(${out}, '${String.fromCharCode(65 + i)}', '${10 + i}')`;
    return out;
}

function vat(t: string): string {
    const d = (i: number) => digitAt(t, i);
    // DE: ISO 7064 MOD 11,10 over digits 3..10; ((x + 9) % 10) + 1 maps 0 to 10 and keeps 1..9
    let p = '10';
    for (let i = 3; i <= 10; i++) p = `(2 * (((${d(i)} + ${p} + 9) % 10) + 1)) % 11`;
    const cifOdd = [4, 6, 8, 10].map(i => doubled(d(i))).join(' + ');
    const cifEven = [5, 7, 9].map(i => d(i)).join(' + ');
    const nl = [3, 4, 5, 6, 7, 8, 9, 10].map((i, k) => `${d(i)} * ${9 - k}`).join(' + ');
    const gb = [3, 4, 5, 6, 7, 8, 9].map((i, k) => `${d(i)} * ${8 - k}`).join(' + ');
    return `CASE substr(${t}, 1, 2)
        WHEN 'FR' THEN ${full(t, 'FR[0-9]{11}')} AND ${luhn(`substr(${t}, 5)`, 9)} AND TRY_CAST(substr(${t}, 3, 2) AS INTEGER) = (12 + 3 * (TRY_CAST(substr(${t}, 5, 9) AS BIGINT) % 97)) % 97
        WHEN 'DE' THEN ${full(t, 'DE[1-9][0-9]{8}')} AND (11 - ${p}) % 10 = ${d(11)}
        WHEN 'IT' THEN ${full(t, 'IT[0-9]{11}')} AND ${luhn(`substr(${t}, 3)`, 11)}
        WHEN 'ES' THEN ${full(t, 'ES[AB][0-9]{8}')} AND (10 - (${cifOdd} + ${cifEven}) % 10) % 10 = ${d(11)}
        WHEN 'NL' THEN ${full(t, 'NL[0-9]{9}B[0-9]{2}')} AND (${nl}) % 11 = ${d(11)}
        WHEN 'BE' THEN ${full(t, 'BE[01][0-9]{9}')} AND 97 - TRY_CAST(substr(${t}, 3, 8) AS BIGINT) % 97 = TRY_CAST(substr(${t}, 11, 2) AS INTEGER)
        WHEN 'GB' THEN ${full(t, 'GB[0-9]{9}')} AND ((${gb} + TRY_CAST(substr(${t}, 10, 2) AS INTEGER)) % 97 = 0 OR (${gb} + TRY_CAST(substr(${t}, 10, 2) AS INTEGER) + 55) % 97 = 0)
        ELSE ${full(t, '[A-Z]{2}[A-Z0-9]{2,13}')} END`;
}

/**
 * The question's SQL: how many non-null values of the column are not valid
 * instances of the kind. The certificate expects 0.
 */
export function checkDigitSql(table: string, column: string, kind: CheckedKind): string {
    const col = q(column);
    const from = q(table);
    const count = (inner: string, valid: string) => `SELECT COUNT(*) FROM (${inner}) AS v WHERE NOT COALESCE(${valid}, false)`;
    switch (kind) {
        case 'siren':
            return count(`SELECT ${col} AS s FROM ${from} WHERE ${col} IS NOT NULL`, `${full('s', '[0-9]{9}')} AND ${luhn('s', 9)}`);
        case 'siret':
            return count(`SELECT ${col} AS s FROM ${from} WHERE ${col} IS NOT NULL`, `${full('s', '[0-9]{14}')} AND ${luhn('s', 14)}`);
        case 'card':
            return count(`SELECT ${col} AS s FROM ${from} WHERE ${col} IS NOT NULL`, `${full('s', '[0-9]{12,19}')} AND ${luhn('s', 19)}`);
        case 'isbn':
            return count(`SELECT ${col} AS s FROM ${from} WHERE ${col} IS NOT NULL`, `${full('s', '97[89][0-9]{10}')} AND ${gtin('s', 13)}`);
        case 'ean':
            return count(`SELECT ${col} AS s FROM ${from} WHERE ${col} IS NOT NULL`, `${full('s', '[0-9]{8}|[0-9]{12,14}')} AND ${gtin('s', 14)}`);
        case 'iban': {
            const lengths = Object.entries(IBAN_LENGTHS).map(([cc, n]) => `WHEN '${cc}' THEN ${n}`).join(' ');
            const inner = `SELECT t, ${lettersToNumbers(`substr(t, 5) || substr(t, 1, 4)`)} AS n FROM (SELECT upper(replace(${col}, ' ', '')) AS t FROM ${from} WHERE ${col} IS NOT NULL) AS u`;
            return count(inner, `${full('t', '[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}')} AND length(t) = CASE substr(t, 1, 2) ${lengths} ELSE length(t) END AND ${mod97('n')} = 1`);
        }
        case 'vat':
            return count(`SELECT upper(regexp_replace(${col}, '[ .-]', '', 'g')) AS t FROM ${from} WHERE ${col} IS NOT NULL`, vat('t'));
    }
}

/** A pattern as DuckDB's RE2 reads it: named groups become plain ones (RE2 builds before 2023 lack `(?<name>`). */
export function re2Pattern(pattern: string): string {
    return pattern.replace(/\(\?<([A-Za-z_$][\w$]*)>/g, '(?:');
}

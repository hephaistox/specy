/**
 * Check digits, in JavaScript: what typed kinds compute when they generate and
 * test when a given file supplies a value. The certificate asks the same checks
 * in SQL (src/verify/checksql.ts), written separately: the verifier shares no
 * code with the generator.
 */

const onlyDigits = (s: string) => /^[0-9]+$/.test(s);

/** Luhn (ISO/IEC 7812): cards, SIREN, SIRET, Italian VAT numbers. */
export function luhnValid(s: string): boolean {
    if (!onlyDigits(s) || s.length < 2) return false;
    let sum = 0;
    for (let k = 1; k <= s.length; k++) {
        const d = s.charCodeAt(s.length - k) - 48;
        sum += k % 2 === 1 ? d : d >= 5 ? 2 * d - 9 : 2 * d;
    }
    return sum % 10 === 0;
}

/** The digit that makes `body + digit` pass Luhn. */
export function luhnDigit(body: string): string {
    for (let d = 0; d < 10; d++) if (luhnValid(body + d)) return String(d);
    throw new Error(`no Luhn digit for ${body}`);
}

/** GS1 (EAN-8, UPC-A, EAN-13 and ISBN-13, GTIN-14): weights 1 and 3 from the right. */
export function gtinValid(s: string): boolean {
    if (!onlyDigits(s) || ![8, 12, 13, 14].includes(s.length)) return false;
    let sum = 0;
    for (let k = 1; k <= s.length; k++) sum += (s.charCodeAt(s.length - k) - 48) * (k % 2 === 1 ? 1 : 3);
    return sum % 10 === 0;
}

export function gtinDigit(body: string): string {
    let sum = 0;
    for (let k = 1; k <= body.length; k++) sum += (body.charCodeAt(body.length - k) - 48) * (k % 2 === 1 ? 3 : 1);
    return String((10 - (sum % 10)) % 10);
}

/** The remainder of a long number written in decimal digits, by 97. */
function mod97(digits: string): number {
    let r = 0;
    for (const ch of digits) r = (r * 10 + (ch.charCodeAt(0) - 48)) % 97;
    return r;
}

/** Letters become 10..35, digits stay: the numeric form ISO 13616 checks. */
function numeric(s: string): string {
    let out = '';
    for (const ch of s) out += /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
    return out;
}

/** IBAN lengths by country (ISO 13616 registry), for the countries synthy generates and the usual others. */
export const IBAN_LENGTHS: Readonly<Record<string, number>> = {
    AD: 24, AE: 23, AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18, EE: 20, ES: 24, FI: 18, FR: 27, GB: 22, GR: 27, HR: 21,
    HU: 28, IE: 22, IS: 26, IT: 27, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MT: 31, NL: 18, NO: 15, PL: 28, PT: 25, RO: 24, SE: 24, SI: 19, SK: 24, SM: 27,
};

/** The two check digits of an IBAN for a country and a BBAN. */
export function ibanCheck(country: string, bban: string): string {
    const r = mod97(numeric(bban + country + '00'));
    return String(98 - r).padStart(2, '0');
}

/** Why an IBAN is not one, or undefined. Spaces are allowed (the print format). */
export function ibanProblem(value: string): string | undefined {
    const s = value.replace(/ /g, '').toUpperCase();
    if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(s)) return 'is not shaped like an IBAN (two letters, two digits, 11 to 30 letters or digits)';
    const len = IBAN_LENGTHS[s.slice(0, 2)];
    if (len !== undefined && s.length !== len) return `has ${s.length} characters; a ${s.slice(0, 2)} IBAN has ${len}`;
    if (mod97(numeric(s.slice(4) + s.slice(0, 4))) !== 1) return `fails the mod-97 check (its check digits should be ${ibanCheck(s.slice(0, 2), s.slice(4))})`;
    return undefined;
}

/** French RIB key of a bank code, a branch code and an all-digit account number. */
export function ribKey(bank: string, branch: string, account: string): string {
    const r = (89 * (Number(bank) % 97) + 15 * (Number(branch) % 97) + 3 * mod97(account)) % 97;
    return String(97 - r).padStart(2, '0');
}

const ES_WEIGHTS = [1, 2, 4, 8, 5, 10, 9, 7, 3, 6];

/** One Spanish CCC control digit over ten digits. */
export function esControl(ten: string): string {
    let s = 0;
    for (let i = 0; i < 10; i++) s += (ten.charCodeAt(i) - 48) * ES_WEIGHTS[i];
    const c = 11 - (s % 11);
    return String(c === 11 ? 0 : c === 10 ? 1 : c);
}

const IT_ODD = [1, 0, 5, 7, 9, 13, 15, 17, 19, 21];

/** The Italian CIN letter of ABI, CAB and an all-digit account (22 digits). */
export function itCin(digits: string): string {
    let s = 0;
    for (let i = 0; i < digits.length; i++) {
        const d = digits.charCodeAt(i) - 48;
        s += i % 2 === 0 ? IT_ODD[d] : d;
    }
    return String.fromCharCode(65 + (s % 26));
}

/** Belgian two-digit check: the first ten digits modulo 97, 97 for 0. */
export function beCheck(ten: string): string {
    const r = mod97(ten);
    return String(r === 0 ? 97 : r).padStart(2, '0');
}

/** ISO 7064 MOD 11,10: the German VAT number's check digit over eight digits. */
export function mod1110Digit(eight: string): string {
    let p = 10;
    for (const ch of eight) {
        let s = (ch.charCodeAt(0) - 48 + p) % 10;
        if (s === 0) s = 10;
        p = (2 * s) % 11;
    }
    const c = 11 - p;
    return String(c === 10 ? 0 : c);
}

/** The Dutch eleven-test digit over eight digits (weights 9..2), or undefined when it would be 10. */
export function nlElevenDigit(eight: string): string | undefined {
    let s = 0;
    for (let i = 0; i < 8; i++) s += (eight.charCodeAt(i) - 48) * (9 - i);
    const c = s % 11;
    return c === 10 ? undefined : String(c);
}

/** The Spanish CIF control digit over seven digits. */
export function esCifDigit(seven: string): string {
    let even = 0;
    let odd = 0;
    for (let i = 0; i < 7; i++) {
        const d = seven.charCodeAt(i) - 48;
        if (i % 2 === 1) even += d;
        else {
            const dd = 2 * d;
            odd += Math.floor(dd / 10) + (dd % 10);
        }
    }
    return String((10 - ((even + odd) % 10)) % 10);
}

/** The British VAT check pair over seven digits (weights 8..2, the total a multiple of 97). */
export function gbVatCheck(seven: string): string {
    let s = 0;
    for (let i = 0; i < 7; i++) s += (seven.charCodeAt(i) - 48) * (8 - i);
    return String((97 - (s % 97)) % 97).padStart(2, '0');
}

/** The French VAT key of a SIREN. */
export function frVatKey(siren: string): string {
    return String((12 + 3 * (Number(siren) % 97)) % 97).padStart(2, '0');
}

/** VAT number shapes and checks, per country synthy generates. */
export const VAT_COUNTRIES = ['FR', 'DE', 'IT', 'ES', 'NL', 'BE', 'GB'] as const;

/** Why a VAT number is not one, or undefined. A country synthy does not know is checked for shape only. */
export function vatProblem(value: string): string | undefined {
    const s = value.replace(/[ .-]/g, '').toUpperCase();
    const cc = s.slice(0, 2);
    const body = s.slice(2);
    const shape = (re: RegExp, what: string) => (re.test(body) ? undefined : `is not shaped like a ${cc} VAT number (${what})`);
    switch (cc) {
        case 'FR':
            return shape(/^[0-9]{11}$/, 'FR, a two-digit key and a SIREN') ?? (luhnValid(body.slice(2)) ? undefined : 'holds a SIREN that fails the Luhn check') ?? (frVatKey(body.slice(2)) === body.slice(0, 2) ? undefined : `has the key ${body.slice(0, 2)}; its SIREN's is ${frVatKey(body.slice(2))}`);
        case 'DE':
            return shape(/^[1-9][0-9]{8}$/, 'DE and nine digits') ?? (mod1110Digit(body.slice(0, 8)) === body[8] ? undefined : 'fails the ISO 7064 MOD 11,10 check');
        case 'IT':
            return shape(/^[0-9]{11}$/, 'IT and eleven digits') ?? (luhnValid(body) ? undefined : 'fails the Luhn check');
        case 'ES':
            return shape(/^[AB][0-9]{8}$/, 'ES, A or B, eight digits') ?? (esCifDigit(body.slice(1, 8)) === body[8] ? undefined : 'fails the CIF control digit');
        case 'NL':
            return shape(/^[0-9]{9}B[0-9]{2}$/, 'NL, nine digits, B and two digits') ?? (nlElevenDigit(body.slice(0, 8)) === body[8] ? undefined : 'fails the eleven-test');
        case 'BE':
            return shape(/^[01][0-9]{9}$/, 'BE, 0 or 1 and nine digits') ?? (beCheckVat(body) ? undefined : 'fails the mod-97 check');
        case 'GB':
            return shape(/^[0-9]{9}$/, 'GB and nine digits') ?? (gbVatValid(body) ? undefined : 'fails the mod-97 check');
        default:
            return /^[A-Z]{2}[A-Z0-9]{2,13}$/.test(s) ? undefined : 'is not shaped like a VAT number (a country code and 2 to 13 letters or digits)';
    }
}

function beCheckVat(ten: string): boolean {
    return 97 - (Number(ten.slice(0, 8)) % 97) === Number(ten.slice(8));
}

function gbVatValid(nine: string): boolean {
    let s = 0;
    for (let i = 0; i < 7; i++) s += (nine.charCodeAt(i) - 48) * (8 - i);
    s += Number(nine.slice(7));
    return s % 97 === 0 || (s + 55) % 97 === 0;
}

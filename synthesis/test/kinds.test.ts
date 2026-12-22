/**
 * Typed values, bottom up: the reverse-regex generator, the kinds and their
 * checks in JavaScript, and the same checks in DuckDB's SQL, which must agree
 * with JavaScript value by value on valid and corrupted identifiers.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fc from 'fast-check';
import { Stream } from '../src/rng/stream.js';
import { hash128 } from '../src/rng/hash.js';
import { PatternGenerator, RegexUnsupported, fixedPrefix, parseRegex, patternGenerator } from '../src/kinds/regex.js';
import { KINDS, KIND_NAMES, kindForName, type KindName, type TextKind } from '../src/kinds/index.js';
import { gtinValid, ibanProblem, luhnValid, vatProblem } from '../src/kinds/checks.js';
import { CHECKED_KINDS, checkDigitSql, re2Pattern } from '../src/verify/checksql.js';
import { Vocabulary, builtInLocales } from '../src/vocab/index.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import type { SqlEngine } from '../src/verify/sql-engine.js';

const stream = (seed: string) => new Stream(hash128(seed));

/** Patterns of the kind domain models declare. */
const PATTERNS = [
    '^[^@]+@[^@]+\\.[^@]+$',
    '^.+@.+$',
    '^FR\\d{2}[A-Z0-9]{23}$',
    '^[A-Z]{2}[0-9]{2}[A-Z0-9]{4}[0-9]{7}([A-Z0-9]?){0,16}$',
    '^\\+33 [1-9]( \\d{2}){4}$',
    '^[a-z0-9]+(?:-[a-z0-9]+)*$',
    '^(?<area>\\d{3})-\\d{4}$',
    '^[A-Z]{3}-\\d{3,5}$',
    'SKU-\\d+',
    '^(EUR|USD|GBP)$',
    '^[\\w.-]{3,12}$',
    '^#[0-9a-fA-F]{6}$',
    '^\\d{5}(-\\d{4})?$',
    '^[^\\s]{8,}$',
    '^(\\d{1,3}\\.){3}\\d{1,3}$',
    'a{2}b?c*$',
    '^[^a-z0-9]+$',
    '^x{3,}$',
    '^\\$\\d+\\.\\d{2}$',
    '^[A-Z][a-z]+( [A-Z][a-z]+)*$',
];

describe('the reverse-regex generator', () => {
    it.each(PATTERNS)('generates only matches of %s', async pattern => {
        const g = new PatternGenerator(pattern);
        await fc.assert(
            fc.property(fc.string({ minLength: 1, maxLength: 12 }), seed => {
                const s = g.generate(stream(seed));
                expect(s).toBeDefined();
                expect(new RegExp(pattern).test(s!)).toBe(true);
            }),
            { numRuns: 120 },
        );
    });

    it('keeps within the field\'s lengths, or gives up rather than mismatch', () => {
        const g = new PatternGenerator('^[a-z]+$');
        for (let i = 0; i < 200; i++) {
            const s = g.generate(stream(`len${i}`), { minLength: 4, maxLength: 7 })!;
            expect(s).toBeDefined();
            expect(s.length).toBeGreaterThanOrEqual(4);
            expect(s.length).toBeLessThanOrEqual(7);
        }
        const e = new PatternGenerator('^[a-z]{2,4}@(x|yy)\\.(com|org)$');
        for (let i = 0; i < 100; i++) expect(e.generate(stream(`e${i}`), { maxLength: 10 })!.length).toBeLessThanOrEqual(10);
        expect(new PatternGenerator('^\\d{10}$').generate(stream('x'), { maxLength: 5 })).toBeUndefined();
    });

    it('refuses what JavaScript and DuckDB read differently, with the reason', () => {
        const reason = (p: string) => {
            const g = patternGenerator(p);
            return g instanceof RegexUnsupported ? g.message : 'supported';
        };
        expect(reason('^(?=.*\\d)[a-z\\d]{8}$')).toMatch(/lookahead/);
        expect(reason('(?<!x)y')).toMatch(/lookbehind/);
        expect(reason('^(a)\\1$')).toMatch(/backreference/);
        expect(reason('\\bword\\b')).toMatch(/word boundary/);
        expect(reason('^\\p{L}+$')).toMatch(/Unicode class/);
        expect(reason('^[[:alpha:]]+$')).toMatch(/POSIX/);
        expect(reason('^(unclosed$')).toMatch(/not a regular expression/);
        expect(reason('^\\a$')).toMatch(/escape/);
        expect(reason('^[a-z]{2}$')).toBe('supported');
    });

    it('reads the literal a match starts with', () => {
        expect(fixedPrefix(parseRegex('^FR\\d{2}'))).toBe('FR');
        expect(fixedPrefix(parseRegex('^\\+33 \\d'))).toBe('+33 ');
        expect(fixedPrefix(parseRegex('FR\\d'))).toBe('');
        expect(fixedPrefix(parseRegex('^(FR|DE)\\d'))).toBe('');
    });

    it('rewrites named groups for RE2 and nothing else', () => {
        expect(re2Pattern('^(?<area>\\d{3})-(?:\\d)(?=x)$')).toBe('^(?:\\d{3})-(?:\\d)(?=x)$');
    });
});

describe('kinds', () => {
    const textKinds = KIND_NAMES.map(k => KINDS[k]).filter((k): k is TextKind => k.of === 'text' && !!k.generate);

    it.each(builtInLocales())('produce valid values in their length range in the %s pack', locale => {
        const vocab = Vocabulary.resolve(locale);
        for (const kind of textKinds) {
            for (let i = 0; i < 150; i++) {
                const rng = stream(`${kind.name}:${locale}:${i}`);
                const persona = vocab.persona(rng);
                const v = kind.generate!(rng, { persona, prefix: '' });
                expect(kind.problem?.(v), `${kind.name} ${v}`).toBeUndefined();
                expect(v.length, `${kind.name} ${v}`).toBeGreaterThanOrEqual(kind.length![0]);
                expect(v.length, `${kind.name} ${v}`).toBeLessThanOrEqual(kind.length![1]);
            }
        }
    });

    it('follow the country a pattern fixes, and the row\'s otherwise', () => {
        const vocab = Vocabulary.resolve('de');
        const rng = stream('country');
        const persona = vocab.persona(rng);
        const iban = KINDS.iban as TextKind;
        expect(iban.generate!(rng, { persona, prefix: '' }).slice(0, 2)).toBe('DE');
        expect(iban.generate!(rng, { persona, prefix: 'FR' }).slice(0, 2)).toBe('FR');
        expect((KINDS.vat as TextKind).generate!(rng, { persona, prefix: 'IT' }).slice(0, 2)).toBe('IT');
        // a country no table knows falls back to Germany
        const us = Vocabulary.resolve('en-US');
        expect(iban.generate!(rng, { persona: us.persona(rng), prefix: '' }).slice(0, 2)).toBe('DE');
    });

    it('give one row one company: SIREN, SIRET and the French VAT number agree', () => {
        const persona = Vocabulary.resolve('fr').persona(stream('company'));
        const siren = (KINDS.siren as TextKind).generate!(stream('a'), { persona, prefix: '' });
        const siret = (KINDS.siret as TextKind).generate!(stream('b'), { persona, prefix: '' });
        const vat = (KINDS.vat as TextKind).generate!(stream('c'), { persona, prefix: '' });
        expect(siret.slice(0, 9)).toBe(siren);
        expect(vat.slice(4)).toBe(siren);
    });

    it('shorten an email to fit a maxLength', () => {
        const persona = Vocabulary.resolve('fr').persona(stream('short'));
        const v = (KINDS.email as TextKind).generate!(stream('e'), { persona, prefix: '', maxLength: 20 });
        expect(v.length).toBeLessThanOrEqual(20);
        expect(KINDS.email.of === 'text' && KINDS.email.problem!(v)).toBeUndefined();
    });

    it('accept well-known valid identifiers and say why a wrong one is wrong', () => {
        expect(ibanProblem('GB82WEST12345698765432')).toBeUndefined();
        expect(ibanProblem('DE89 3704 0044 0532 0130 00')).toBeUndefined();
        expect(ibanProblem('FR1420041010050500013M02606')).toBeUndefined();
        expect(ibanProblem('GB82WEST12345698765433')).toMatch(/mod-97.*should be/);
        expect(ibanProblem('FR14200410100505')).toMatch(/27/);
        expect(luhnValid('4111111111111111')).toBe(true);
        expect(luhnValid('4111111111111112')).toBe(false);
        expect(gtinValid('9780306406157')).toBe(true);
        expect(gtinValid('4006381333931')).toBe(true);
        expect(gtinValid('4006381333932')).toBe(false);
        expect(vatProblem('XX123')).toBeUndefined();
        expect(vatProblem('FR00123456789')).toMatch(/Luhn|key/);
    });

    it('are inferred from the words of a name', () => {
        const cases: [string, KindName | undefined][] = [
            ['EmailAddress', 'email'], ['email', 'email'], ['contactEmail', 'email'], ['PhoneNumber', 'phone'], ['mobile', 'phone'],
            ['DestinationUrl', 'url'], ['thumbnailUrl', 'url'], ['link', 'url'], ['linkToken', undefined], ['Slug', 'slug'],
            ['zipCode', 'postcode'], ['postalCode', 'postcode'], ['Iban', 'iban'], ['IBAN', 'iban'], ['beneficiaryIban', 'iban'], ['swiftCode', 'bic'],
            ['siret', 'siret'], ['vatNumber', 'vat'], ['isbn13', 'isbn'], ['barcode', 'ean'], ['cardNumber', 'card'], ['color', 'color'],
            ['clientIp', 'ip'], ['ipAddress', 'ip'], ['relationship', undefined], ['licencePlate', 'plate'], ['Percentage', 'percentage'],
            ['discountPercent', 'percentage'], ['ipCountry', undefined], ['code', undefined], ['name', undefined], ['vatRate', undefined],
        ];
        for (const [name, kind] of cases) expect(kindForName(name), name).toBe(kind);
    });
});

describe('check digits in SQL agree with JavaScript', () => {
    let engine: SqlEngine;
    beforeAll(async () => {
        engine = await createNodeEngine();
    }, 60_000);
    afterAll(async () => {
        await engine?.close();
    });

    /** One value per row of a one-column table: the SQL's verdict on it. */
    async function sqlValid(kind: (typeof CHECKED_KINDS)[number], value: string): Promise<boolean> {
        await engine.loadTable({ name: 'T', columns: [{ name: 'v', type: 'string', path: ['v'], nullable: true }], rows: [{ v: value }] });
        return (await engine.scalar(checkDigitSql('T', 'v', kind))) === 0;
    }

    /** Valid values, the same with one digit changed, and with two neighbours swapped. */
    function corpus(kind: TextKind): string[] {
        const out: string[] = [];
        for (const locale of ['fr', 'de', 'it', 'es', 'nl', 'en-GB', 'en-US']) {
            const vocab = Vocabulary.resolve(locale);
            for (let i = 0; i < 4; i++) {
                const rng = stream(`sql:${kind.name}:${locale}:${i}`);
                const v = kind.generate!(rng, { persona: vocab.persona(rng), prefix: '' });
                out.push(v);
                const at = [...v].map((c, j) => (/[0-9]/.test(c) ? j : -1)).filter(j => j >= 0);
                const j = at[(i * 7) % at.length];
                out.push(v.slice(0, j) + String((Number(v[j]) + 1 + i) % 10) + v.slice(j + 1));
                const k = at[(i * 3) % (at.length - 1)];
                if (v[k] !== v[k + 1] && /[0-9]/.test(v[k + 1] ?? '')) out.push(v.slice(0, k) + v[k + 1] + v[k] + v.slice(k + 2));
            }
        }
        return out;
    }

    it.each([...CHECKED_KINDS])('%s', async name => {
        const kind = KINDS[name] as TextKind;
        // an empty cell is NULL once loaded, as the dataset writes it: not a value to check
        const values = [...corpus(kind), 'not a value', '12'];
        if (name === 'iban') values.push('GB82WEST12345698765432', 'GB82 WEST 1234 5698 7654 32', 'FR1420041010050500013M02606', 'NO9386011117947', 'MT84MALT011000012345MTLCAST001S');
        if (name === 'vat') values.push('XX123', 'fr44732829320', 'FR 44 732 829 320');
        let invalid = 0;
        for (const v of values) {
            const js = kind.problem!(v) === undefined;
            expect(await sqlValid(name, v), `${name} "${v}" (JavaScript says ${js ? 'valid' : kind.problem!(v)})`).toBe(js);
            if (!js) invalid++;
        }
        // the corpus does exercise both verdicts
        expect(invalid).toBeGreaterThan(5);
        expect(values.length - invalid).toBeGreaterThan(5);
    }, 120_000);
});

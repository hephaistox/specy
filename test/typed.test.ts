/**
 * Typed values: value types of the model yield valid instances of the concept
 * they name, the certificate asks what the model declares about them, and the
 * anchoring rule still holds.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check } from '../src/check/index.js';
import { generate, type Dataset } from '../src/engine/generate.js';
import { parseScenario, ScenarioFormatError } from '../src/scenario/load.js';
import { canonicalScenario } from '../src/scenario/format.js';
import { printScenario } from '../src/scenario/print.js';
import type { Scenario } from '../src/scenario/model.js';
import type { DomainModel } from '../src/domain/model.js';
import { certify, type Certificate } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import { ibanProblem, luhnValid, vatProblem } from '../src/kinds/checks.js';
import { KINDS, KIND_NAMES, type KindName } from '../src/kinds/index.js';
import { ordersDomain, ordersScenario } from './helpers.js';

const value = (name: string, ...fields: [string, string, ...string[]][]) => ({ kind: 'value', name, fields: fields.map(([n, type, ...constraints]) => ({ name: n, type, ...(constraints.length ? { constraints } : {}) })) });

/** A bank's accounts: an IBAN type named and patterned, a type named like another kind, typed fields by name. */
function banking(extra: Record<string, unknown>[] = []): DomainModel {
    return {
        parser: { name: 'specy-domain', version: '1.5.0' },
        definitions: {
            values: [
                value('Iban', ['value', 'string', 'pattern(^FR\\d{2}[A-Z0-9]{23}$)']),
                value('Swift', ['value', 'string']),
                value('EmailAddress', ['value', 'string', 'pattern(^[^@]+@[^@]+\\.[^@]+$)']),
                value('PhoneNumber', ['countryCode', 'string'], ['number', 'string']),
                value('Percentage', ['value', 'decimal']),
                value('Price', ['amount', 'decimal'], ['unit', 'string']),
                value('Reference', ['value', 'string', 'pattern(^REF-\\d{6}$)']),
                value('ShortEmail', ['value', 'string', 'maxLength(8)']),
                value('Password', ['value', 'string', 'pattern(^(?=.*\\d)[a-z\\d]{8}$)']),
                ...extra,
            ],
            entities: [
                {
                    kind: 'entity',
                    name: 'Company',
                    identity: { name: 'id', type: 'uuid' },
                    fields: [
                        { name: 'name', type: 'string' },
                        { name: 'siren', type: 'string', constraints: ['unique'] },
                        { name: 'siret', type: 'string' },
                        { name: 'vatNumber', type: 'string' },
                        { name: 'website', type: 'string' },
                    ],
                },
                {
                    kind: 'entity',
                    name: 'BankAccount',
                    identity: { name: 'id', type: 'uuid' },
                    fields: [
                        { name: 'iban', type: 'Iban' },
                        { name: 'bic', type: 'string' },
                        { name: 'swift', type: 'Swift' },
                        { name: 'holderEmail', type: 'EmailAddress' },
                        { name: 'contact', type: 'PhoneNumber' },
                        { name: 'interest', type: 'Percentage' },
                        { name: 'fee', type: 'Price' },
                        { name: 'reference', type: 'Reference' },
                        { name: 'balance', type: 'decimal', constraints: ['min(0)'] },
                        { name: 'openedAt', type: 'datetime' },
                    ],
                    references: [{ name: 'company', target: 'Company', cardinality: '1..1' }],
                },
            ],
        },
    } as unknown as DomainModel;
}

function accounts(vocabulary?: Scenario['vocabulary'], extra: Partial<Scenario> = {}): Scenario {
    return parseScenario({
        seed: 11,
        horizon: { from: '2026-01-01', to: '2026-04-01' },
        populations: [
            { entity: 'Company', count: 30 },
            { entity: 'BankAccount', count: 200 },
        ],
        ...(vocabulary ? { vocabulary } : {}),
        ...extra,
    });
}

const table = (ds: Dataset, name: string) => ds.tables.find(t => t.name === name)!;
const column = (ds: Dataset, t: string, c: string) => table(ds, t).rows.map(r => r[c]);
const conflicts = (s: Scenario, domain = banking()) => check(domain, s).conflicts;
const coded = (s: Scenario, code: string, domain = banking()) => conflicts(s, domain).filter(c => c.code === code);

describe('typed values, done when', () => {
    let ds: Dataset;
    let cert: Certificate;
    beforeAll(async () => {
        ds = generate(banking(), accounts({ locale: 'intl' }));
        cert = await certify(ds, await createNodeEngine());
    }, 120_000);

    it('a BankAccount.iban : Iban column holds IBANs that pass mod-97 in DuckDB, with no binding: name and pattern suffice', () => {
        const ibans = column(ds, 'BankAccount', 'iban_value') as string[];
        expect(ibans.length).toBe(200);
        // the intl pack mixes six countries; the pattern fixes France, and the kind follows it
        for (const v of ibans) {
            expect(v).toMatch(/^FR\d{2}[A-Z0-9]{23}$/);
            expect(ibanProblem(v)).toBeUndefined();
        }
        const q = cert.hard.find(r => r.kind === 'check_digit' && r.description.includes('iban_value'))!;
        expect(q).toBeDefined();
        expect(q.passed).toBe(true);
        expect(q.source).toBe('Iban.value as iban (by its name)');
        expect(cert.passed).toBe(true);
    });

    it('asks every pattern and length the model declares as a hard question, and each passes', () => {
        const kinds = (k: string) => cert.hard.filter(r => r.kind === k);
        expect(kinds('pattern').map(r => r.description).sort()).toEqual([
            'every BankAccount.holderEmail_value matches ^[^@]+@[^@]+\\.[^@]+$',
            'every BankAccount.iban_value matches ^FR\\d{2}[A-Z0-9]{23}$',
            'every BankAccount.reference_value matches ^REF-\\d{6}$',
        ]);
        expect([...kinds('pattern'), ...kinds('check_digit')].every(r => r.passed)).toBe(true);
        expect(kinds('check_digit').map(r => r.source).sort()).toEqual(['Company.siren as siren (by its name)', 'Company.siret as siret (by its name)', 'Company.vatNumber as vat (by its name)', 'Iban.value as iban (by its name)']);
    });

    it('an explicit binding overrides a type named like another kind', async () => {
        const plain = column(ds, 'BankAccount', 'swift_value') as string[];
        for (const v of plain) expect(v).toMatch(/^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/);
        const bound = generate(banking(), accounts({ locale: 'intl', bindings: [{ target: 'Swift', kind: 'iban' }] }));
        for (const v of column(bound, 'BankAccount', 'swift_value') as string[]) expect(ibanProblem(v)).toBeUndefined();
        const c = await certify(bound, await createNodeEngine());
        expect(c.hard.find(r => r.source === 'Swift.value as iban (vocabulary)')?.passed).toBe(true);
    }, 60_000);

    it('swapping the pack changes text columns only', () => {
        const fr = generate(banking(), accounts({ locale: 'fr' }));
        const de = generate(banking(), accounts({ locale: 'de' }));
        for (const t of fr.tables) {
            const other = de.tables.find(x => x.name === t.name)!;
            for (const col of t.columns) {
                if (col.type === 'string') continue;
                expect(other.rows.map(r => r[col.name]), `${t.name}.${col.name}`).toEqual(t.rows.map(r => r[col.name]));
            }
        }
        // and the text does follow the pack: German BICs, German phone numbers; the pattern keeps the IBANs French
        expect((column(de, 'BankAccount', 'bic') as string[]).every(v => v.slice(4, 6) === 'DE')).toBe(true);
        expect((column(de, 'BankAccount', 'contact_number') as string[]).every(v => v.startsWith('+49'))).toBe(true);
        expect((column(de, 'BankAccount', 'iban_value') as string[]).every(v => v.startsWith('FR'))).toBe(true);
    });
});

describe('what names call for', () => {
    const ds = generate(banking(), accounts({ locale: 'fr' }));

    it('one row, one company: its SIREN, SIRET and VAT number agree and are valid', () => {
        for (const r of table(ds, 'Company').rows) {
            const siren = r.siren as string;
            expect(luhnValid(siren)).toBe(true);
            expect((r.siret as string).slice(0, 9)).toBe(siren);
            expect(luhnValid(r.siret as string)).toBe(true);
            expect(r.vatNumber).toMatch(new RegExp(`^FR\\d{2}${siren}$`));
            expect(vatProblem(r.vatNumber as string)).toBeUndefined();
            expect(r.website).toMatch(/^https:\/\/www\.example\.com\//);
        }
    });

    it('a phone number type: its number is a phone, a percentage stays within 0..100, a price is in the pack\'s currency', () => {
        for (const r of table(ds, 'BankAccount').rows) {
            expect(r.contact_number).toMatch(/^\+33 /);
            expect(r.interest_value as number).toBeGreaterThanOrEqual(0);
            expect(r.interest_value as number).toBeLessThanOrEqual(100);
            expect(r.fee_unit).toBe('EUR');
            expect(r.fee_amount as number).toBeGreaterThanOrEqual(0);
        }
    });

    it('a pattern without a kind is generated from the pattern', () => {
        for (const v of column(ds, 'BankAccount', 'reference_value')) expect(v).toMatch(/^REF-\d{6}$/);
    });

    it('`as text` turns a kind off', () => {
        const off = generate(banking(), accounts({ locale: 'fr', bindings: [{ target: 'Iban', kind: 'text' }, { target: 'BankAccount.bic', kind: 'text' }] }));
        const ibans = column(off, 'BankAccount', 'iban_value') as string[];
        for (const v of ibans) expect(v).toMatch(/^FR\d{2}[A-Z0-9]{23}$/);
        expect(ibans.filter(v => ibanProblem(v) === undefined).length).toBeLessThan(20);
        expect(off.facts.some(f => f.kind === 'check_digit' && f.column === 'iban_value')).toBe(false);
        expect((column(off, 'BankAccount', 'bic') as string[]).some(v => /^[A-Z]{4}FR/.test(v))).toBe(false);
    });
});

describe('the planner reads bindings and warns', () => {
    const one = (target: string, kind: string) => accounts({ bindings: [{ target, kind }] });

    it('refuses what cannot apply (SYN-E024, SYN-E001, SYN-E005)', () => {
        expect(coded(one('Iban', 'ibna'), 'SYN-E024')[0].message).toBe('Unknown kind "ibna". Did you mean iban?');
        expect(coded(one('Iban', 'phone'), 'SYN-E024')[0].message).toMatch(/no phone value matches pattern\(\^FR/);
        expect(coded(one('PhoneNumber', 'phone'), 'SYN-E024')[0]).toMatchObject({ message: expect.stringMatching(/PhoneNumber has 2 text fields \(countryCode, number\)/), remedy: 'Name the field: `PhoneNumber.countryCode as phone`.' });
        expect(coded(one('BankAccount.openedAt', 'email'), 'SYN-E024')[0].message).toMatch(/BankAccount.openedAt is a datetime; email is text/);
        expect(coded(one('ShortEmail', 'iban'), 'SYN-E024')[0].message).toMatch(/iban produces 16 to 27 characters; ShortEmail.value allows maxLength\(8\)/);
        expect(coded(one('Company', 'email'), 'SYN-E024')[0].message).toMatch(/Company is an entity/);
        expect(coded(one('BankAccount.company.website', 'url'), 'SYN-E024')[0].message).toMatch(/crosses a reference/);
        expect(coded(one('BankAccount.balance', 'iban'), 'SYN-E024')[0].message).toMatch(/is a decimal; iban is text/);
        expect(coded(one('Price', 'percentage'), 'SYN-E024')).toEqual([]);
        expect(coded(accounts({ bindings: [{ target: 'Iban', kind: 'iban' }, { target: 'Iban', kind: 'text' }] }), 'SYN-E024')[0].message).toBe('Iban is bound twice.');
        expect(coded(one('Ibann', 'iban'), 'SYN-E001')).toHaveLength(1);
        expect(coded(one('BankAccount.ibann', 'iban'), 'SYN-E005')).toHaveLength(1);
        expect(conflicts(one('BankAccount.contact.number', 'phone')).filter(c => c.severity === 'error')).toEqual([]);
        expect(conflicts(one('Price', 'money')).filter(c => c.severity === 'error')).toEqual([]);
    });

    it('warns once per field on a pattern it cannot generate from (SYN-W016), and asks no SQL question about it', () => {
        const w = coded(accounts(), 'SYN-W016');
        expect(w).toHaveLength(0);
        const domain = banking();
        (domain.definitions!.entities as unknown as { fields: unknown[] }[])[1].fields.push({ name: 'secret', type: 'Password' });
        const w2 = coded(accounts(), 'SYN-W016', domain);
        expect(w2).toHaveLength(1);
        expect(w2[0].message).toMatch(/cannot generate from the pattern of Password.value: it has a lookahead/);
        const ds = generate(domain, accounts());
        expect(ds.facts.some(f => f.kind === 'pattern' && f.column === 'secret_value')).toBe(false);
    });

    it('warns when a pattern or a length rules out the kind a name calls for (SYN-W017)', () => {
        const domain = banking();
        (domain.definitions!.entities as unknown as { fields: unknown[] }[])[1].fields.push({ name: 'alias', type: 'ShortEmail' });
        const w = coded(accounts(), 'SYN-W017', domain);
        expect(w).toHaveLength(1);
        expect(w[0].message).toBe('ShortEmail.value is named like an email, but no email value fits its maxLength(8): values follow the field\'s name instead.');
    });

    it('validates given cells of a typed column with the kind (SYN-E023)', () => {
        const rows = [{ name: 'Acme', siren: '732829320', siret: '73282932000074', vatNumber: 'FR44732829320', website: 'https://acme.example' }, { name: 'Bad', siren: '732829321', siret: '73282932000074', vatNumber: 'FR44732829320', website: 'https://bad.example' }];
        const e = coded(accounts(undefined, { givens: [{ entity: 'Company', rows }], populations: [{ entity: 'BankAccount', count: 10 }] }), 'SYN-E023');
        expect(e).toHaveLength(1);
        expect(e[0].message).toMatch(/row 2: siren = "732829321" fails the Luhn check; siren holds a siren \(its name says so\)/);
        expect(e[0].remedy).toMatch(/write `Company.siren as text`/);
    });
});

describe('bindings in the scenario document', () => {
    it('round-trip through the canonical JSON and .synth, after the word lists', () => {
        const s = { ...ordersScenario(), vocabulary: { locale: 'fr', words: [{ field: 'Product.name', values: ['Lamp'] }], bindings: [{ target: 'EmailAddress', kind: 'email', description: 'their own' }, { target: 'Address.zipCode', kind: 'postcode' }] } };
        const json = canonicalScenario(parseScenario(s));
        expect(Object.keys(json.vocabulary as object)).toEqual(['locale', 'words', 'bindings']);
        expect(printScenario(parseScenario(s))).toContain('    vocabulary {\n        locale fr\n        Product.name words ["Lamp"]\n        EmailAddress    as email :: "their own"\n        Address.zipCode as postcode\n    }');
        expect(check(ordersDomain(), parseScenario(s)).conflicts.filter(c => c.severity === 'error')).toEqual([]);
    });

    it('are refused when malformed (SYN-E022)', () => {
        const bad = (b: unknown) => () => parseScenario({ ...ordersScenario(), vocabulary: { bindings: [b] } });
        expect(bad({ target: 'Iban', kind: 'iban', extra: 1 })).toThrow(ScenarioFormatError);
        expect(bad({ target: 'Iban value', kind: 'iban' })).toThrow(/target/);
        expect(bad({ target: 'Iban', kind: 'postal-code' })).toThrow(/kind/);
    });
});

describe('one list of kinds', () => {
    const langium = resolve(import.meta.dirname, '../../specy-skill/src/langium/specy-domain/src/language/synth-kinds.ts');

    it('in the vendored JSON Schema', () => {
        const schema = JSON.parse(readFileSync(resolve(import.meta.dirname, '../schema/synth-scenario.schema.json'), 'utf8'));
        expect(schema.$defs.binding.properties.kind.enum).toEqual(KIND_NAMES);
    });

    it.skipIf(!existsSync(langium))('in the editor, with the lengths synthy produces', () => {
        const editor = [...readFileSync(langium, 'utf8').matchAll(/\{ name: '(\w+)', applies: '(\w+)'(?:, length: \{ min: (\d+), max: (\d+) \})? \}/g)]
            .map(m => ({ name: m[1], applies: m[2], length: m[3] ? [Number(m[3]), Number(m[4])] : undefined }));
        expect(editor.map(k => k.name)).toEqual(KIND_NAMES);
        for (const k of editor) {
            const kind = KINDS[k.name as KindName];
            expect(k.applies, k.name).toBe(kind.of);
            expect(k.length, k.name).toEqual(kind.of === 'text' ? kind.length : undefined);
        }
    });
});

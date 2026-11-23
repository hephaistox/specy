/**
 * Realism within bounds: vocabulary packs, word lists, distribution hints and
 * the plausibility section. None of it may cost conformance: a pack swap changes
 * text columns only, a hint never moves an exact outcome, and plausibility
 * questions are reported, never gating.
 */
import { describe, it, expect } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadInputs } from '../src/node/inputs.js';
import { resolve } from 'node:path';
import { check } from '../src/check/index.js';
import { generate } from '../src/engine/generate.js';
import type { Dataset } from '../src/emit/dataset.js';
import { parseScenario } from '../src/scenario/load.js';
import type { Scenario } from '../src/scenario/model.js';
import { certify } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import { Vocabulary, builtInLocales, slug, zipfCdf, BUILT_IN_PACKS } from '../src/vocab/index.js';
import type { DomainModel } from '../src/domain/model.js';
import { clone, ordersDomain, ordersScenario } from './helpers.js';

const root = resolve(import.meta.dirname, '..');
/** The orders scenario with a vocabulary and distributions; a pack document is set after loading, as the CLI does once it has read the file. */
function withVocabulary(vocabulary: Scenario['vocabulary'], distributions?: Scenario['distributions'], base = ordersScenario()): Scenario {
    const pack = vocabulary?.pack;
    const s = parseScenario({ ...clone(base), ...(vocabulary ? { vocabulary: { ...vocabulary, pack: typeof pack === 'object' ? undefined : pack } } : {}), ...(distributions ? { distributions } : {}) });
    if (typeof pack === 'object') s.vocabulary = { ...(s.vocabulary ?? {}), pack };
    return s;
}
const table = (ds: Dataset, name: string) => ds.tables.find(t => t.name === name)!;
const codes = (s: Scenario, code: string, domain: DomainModel = ordersDomain()) => check(domain, s).conflicts.filter(c => c.code === code).map(c => c.message);

/** Columns whose values differ between two datasets of the same scenario, by table. */
function changed(a: Dataset, b: Dataset): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const ta of a.tables) {
        const tb = table(b, ta.name);
        expect(tb.rows.length).toBe(ta.rows.length);
        const cols = ta.columns.filter(c => ta.rows.some((r, i) => JSON.stringify(r[c.name]) !== JSON.stringify(tb.rows[i][c.name])));
        if (cols.length) out[ta.name] = cols.map(c => `${c.name}:${c.type}`);
    }
    return out;
}

describe('vocabulary packs', () => {
    it('ships its packs as complete data, every list non-empty', () => {
        expect(builtInLocales()).toEqual(['intl', 'en-US', 'en-GB', 'fr-FR', 'de-DE', 'es-ES', 'it-IT', 'nl-NL']);
        for (const id of builtInLocales()) {
            const v = Vocabulary.resolve(id);
            for (const lx of v.lexicons) for (const [k, list] of Object.entries(lx)) if (Array.isArray(list)) expect(list.length, `${id} ${k}`).toBeGreaterThan(0);
        }
        expect(Vocabulary.resolve('fr').locale).toBe('fr-FR');
        expect(() => Vocabulary.resolve('klingon')).toThrow(/Unknown locale "klingon"/);
    });

    it('swaps text columns only: every number, date, enum, boolean and id stays byte-identical', () => {
        const fr = generate(ordersDomain(), withVocabulary({ locale: 'fr' }));
        const de = generate(ordersDomain(), withVocabulary({ locale: 'de' }));
        const intl = generate(ordersDomain(), ordersScenario());
        for (const diff of [changed(fr, de), changed(fr, intl)]) {
            for (const [t, cols] of Object.entries(diff)) for (const c of cols) expect(['string', 'json'], `${t}.${c}`).toContain(c.split(':')[1]);
            expect(diff.Customer).toEqual(expect.arrayContaining(['name:string', 'email_value:string', 'shippingAddress_city:string']));
            expect(Object.keys(diff)).not.toContain('synthy_transitions');
            expect(Object.keys(diff)).not.toContain('OrderLine');
        }
    });

    it("draws a row's name, email and address from one person in one place", () => {
        const ds = generate(ordersDomain(), withVocabulary({ locale: 'fr' }));
        const fr = Vocabulary.resolve('fr').lexicons[0];
        const cities = new Map(fr.places.map(p => [p.city, p.postalCode!]));
        for (const r of table(ds, 'Customer').rows) {
            // first.last + a number: the name's letters, in order
            expect(String(r.email_value).replace('.', '').startsWith(slug(String(r.name)))).toBe(true);
            expect(String(r.email_value)).toMatch(/@example\.(com|org|net)$/);
            if (r.shippingAddress_city === null) continue;
            expect(r.shippingAddress_country).toBe('FR');
            const shape = cities.get(String(r.shippingAddress_city))!;
            expect(String(r.shippingAddress_zipCode)).toMatch(new RegExp(`^${shape.replace(/#/g, '\\d')}$`));
        }
    });

    it('gives birth dates of adults', () => {
        const ds = generate(ordersDomain(), ordersScenario());
        const asOf = Date.parse('2025-07-01');
        const ages = table(ds, 'Customer').rows.filter(r => r.birthDate).map(r => (asOf - (r.birthDate as Date).getTime()) / (365.25 * 86_400_000));
        expect(Math.min(...ages)).toBeGreaterThanOrEqual(18);
        expect(Math.max(...ages)).toBeLessThanOrEqual(85.01);
    });

    it('reads a pack document that extends a built-in one', () => {
        const pack = { locale: 'fr-CH', extends: 'fr-FR', country: 'CH', currency: 'CHF', places: [{ city: 'Genève', postalCode: '12##' }, { city: 'Lausanne', postalCode: '10##' }] };
        const ds = generate(ordersDomain(), withVocabulary({ pack }));
        const rows = table(ds, 'Customer').rows.filter(r => r.shippingAddress_city !== null);
        expect(new Set(rows.map(r => r.shippingAddress_city))).toEqual(new Set(['Genève', 'Lausanne']));
        expect(new Set(rows.map(r => r.shippingAddress_country))).toEqual(new Set(['CH']));
        expect(codes(withVocabulary({ pack: { locale: 'x', places: [] } as never }), 'SYN-E024')[0]).toMatch(/"places" must be a non-empty list/);
        expect(codes(withVocabulary({ pack: 'missing.json' }), 'SYN-E024')).toEqual(['The pack file "missing.json" was not read.']);
    });
});

describe('word lists', () => {
    const wines = ['Côtes du Rhône', 'Chablis', 'Sancerre', 'Muscadet', 'Bandol', 'Cahors', 'Madiran', 'Gigondas'];

    it('draw a field from its list, and rank it with a Zipf hint', () => {
        const ds = generate(ordersDomain(), withVocabulary({ words: [{ field: 'Product.name', values: wines }] }, [{ field: 'Product.name', shape: 'zipf', exponent: 1.5 }]));
        const names = table(ds, 'Product').rows.map(r => r.name as string);
        expect(names.every(n => wines.includes(n))).toBe(true);
        const counts = wines.map(w => names.filter(n => n === w).length);
        expect(counts[0]).toBe(Math.max(...counts));
    });

    it('must fit the field (SYN-E024)', () => {
        expect(codes(withVocabulary({ words: [{ field: 'Order.totalAmount.amount', values: ['1'] }] }), 'SYN-E024')).toEqual(['Words apply to text fields; Order.totalAmount.amount is a decimal.']);
        expect(codes(withVocabulary({ words: [{ field: 'Customer.shippingAddress.zipCode', values: ['75001', 'SW1A 1AA LONDON'] }] }), 'SYN-E024')[0]).toMatch(/"SW1A 1AA LONDON" is longer than maxLength\(10\)/);
        expect(codes(withVocabulary({ locale: 'xx' }), 'SYN-E024')[0]).toMatch(/^Unknown locale "xx"/);
    });
});

describe('distribution hints', () => {
    it('shape a free numeric field around its median, within its bounds', async () => {
        const ds = generate(ordersDomain(), withVocabulary(undefined, [{ field: 'Product.price.amount', shape: 'lognormal', median: 40, sigma: 0.5 }]));
        const prices = table(ds, 'Product').rows.map(r => r.price_amount as number).sort((a, b) => a - b);
        const median = prices[Math.floor(prices.length / 2)];
        expect(median).toBeGreaterThan(30);
        expect(median).toBeLessThan(53);
        expect(prices[0]).toBeGreaterThanOrEqual(0);
        const cert = await certify(ds, await createNodeEngine());
        expect(cert.passed).toBe(true);
        expect(cert.plausibility.find(q => q.description.startsWith('Product.price.amount: the median is 40'))?.passed).toBe(true);
    });

    it('never move an exact outcome: a shaped curve keeps its sums', async () => {
        const plain = generate(ordersDomain(), ordersScenario());
        const shaped = generate(ordersDomain(), withVocabulary(undefined, [{ field: 'Order.totalAmount.amount', shape: 'lognormal', sigma: 1.2 }]));
        const cert = await certify(shaped, await createNodeEngine());
        expect(cert.passed).toBe(true);
        const sum = (ds: Dataset) => table(ds, 'Order').rows.reduce((s, r) => s + Math.round((r.totalAmount_amount as number) * 100), 0);
        expect(sum(shaped)).toBe(sum(plain));
        const spread = (ds: Dataset) => {
            const v = table(ds, 'Order').rows.map(r => r.totalAmount_amount as number).sort((a, b) => a - b);
            return v[Math.floor(v.length * 0.9)] / v[Math.floor(v.length * 0.1)];
        };
        expect(spread(shaped)).toBeGreaterThan(spread(plain));
    });

    it('make some referenced rows far more popular', () => {
        // a line's product is a reference (orders after M3): the hint names it, the foreign key holds it; the ranking is
        // among the products a line may name (productMustBeAvailable: the available ones)
        const ds = generate(ordersDomain(), withVocabulary(undefined, [{ field: 'OrderLine.product', shape: 'zipf', exponent: 1.2 }]));
        const lines = table(ds, 'OrderLine').rows;
        const byProduct = new Map<unknown, number>();
        for (const l of lines) byProduct.set(l.product_id, (byProduct.get(l.product_id) ?? 0) + 1);
        const top = Math.max(...byProduct.values()) / lines.length;
        const expected = zipfCdf(table(ds, 'Product').rows.filter(p => p.available === true).length, 1.2)[0];
        expect(top).toBeGreaterThan(expected * 0.7);
        expect(top).toBeLessThan(expected * 1.3);
    });

    it('refuse a shape the field cannot take (SYN-E025), and say when one never applies (SYN-W013)', () => {
        const e = (d: Scenario['distributions']) => codes(withVocabulary(undefined, d), 'SYN-E025');
        expect(e([{ field: 'Product.price.amount', shape: 'zipf' }])).toEqual(['zipf does not fit Product.price.amount: zipf ranks whole numbers; this is a decimal.']);
        expect(e([{ field: 'Order.placedAt', shape: 'lognormal' }])[0]).toMatch(/^lognormal does not fit Order.placedAt: dates spread uniformly/);
        expect(e([{ field: 'Customer.name', shape: 'zipf' }])[0]).toMatch(/a text field has a shape only over its word list/);
        expect(e([{ field: 'Product.rating', shape: 'lognormal', median: 9 }])[0]).toMatch(/^The median 9 of Product.rating lies outside its bounds \[1, 5\]/);
        expect(codes(withVocabulary(undefined, [{ field: 'Payment.method', shape: 'zipf' }]), 'SYN-W013')).toEqual(['The zipf shape of Payment.method never applies: share Payment.method sets the split exactly.']);
        expect(codes(withVocabulary(undefined, [{ field: 'Order.totalAmount.amount', shape: 'lognormal', median: 900 }]), 'SYN-W013')[0]).toMatch(/median of Order.totalAmount.amount is ignored/);
    });
});

describe('plausibility', () => {
    it('creates referenced rows before the rows that name them', async () => {
        const ds = generate(ordersDomain(), ordersScenario());
        const customers = new Map(table(ds, 'Customer').rows.map(r => [r.id, r.createdAt as Date]));
        for (const o of table(ds, 'Order').rows) expect((customers.get(o.customer_id) as Date).getTime()).toBeLessThanOrEqual((o.placedAt as Date).getTime());
        const cert = await certify(ds, await createNodeEngine());
        expect(cert.plausibility.find(q => q.description === 'Order rows that reference a Customer created after them')).toMatchObject({ observed: 0, passed: true, tier: 'plausibility' });
    });

    it('reports without gating: a note leaves the certificate passed', async () => {
        const ds = generate(ordersDomain(), ordersScenario());
        const cert = await certify(ds, await createNodeEngine());
        expect(cert.summary.plausibility.total).toBeGreaterThan(0);
        // the same questions, with one expectation that cannot hold
        const questions = (await import('../src/verify/questions.js')).questionsFromFacts(ds.facts).map(q => (q.tier === 'plausibility' && q.description.startsWith('Order rows') ? { ...q, expected: 99 } : q));
        const noted = await certify(ds, await createNodeEngine(), { questions });
        expect(noted.passed).toBe(true);
        expect(noted.summary.plausibility.passed).toBe(noted.summary.plausibility.total - 1);
    });

    it('does not crowd reaction-driven steps into the last seconds before as-of', async () => {
        const domain = ordersDomain();
        const { loadInputs, findSynthParser } = await import('../src/node/inputs.js');
        if (!findSynthParser()) return;
        const { scenario } = loadInputs({ scenario: resolve(root, 'examples/orders/bad-quarter.synth') });
        const ds = generate(domain, scenario);
        const asOf = Date.parse('2026-10-01');
        const late = table(ds, 'synthy_transitions').rows.filter(t => t.from_state !== '[*]' && asOf - (t.at as Date).getTime() <= 60_000);
        expect(late).toEqual([]);
        const cert = await certify(ds, await createNodeEngine());
        expect(cert.plausibility.filter(q => /transitions in the last/.test(q.description)).every(q => q.passed)).toBe(true);
    });
});

describe('the default pack', () => {
    it('is a European mix whose product words come from one language', () => {
        expect(BUILT_IN_PACKS.intl.mix).toBeDefined();
        const ds = generate(ordersDomain(), ordersScenario());
        const gb = Vocabulary.resolve('en-GB').lexicons[0];
        for (const p of table(ds, 'Product').rows) expect(gb.productNouns.some(n => String(p.name).endsWith(n))).toBe(true);
        const countries = new Set(table(ds, 'Customer').rows.map(r => r.shippingAddress_country).filter(Boolean));
        expect(countries.size).toBeGreaterThan(3);
        void readFileSync;
    });
});

describe('vocabulary files next to the scenario', () => {
    it('reads a pack file and word lists (one per line, # comments, or a JSON list)', () => {
        const dir = mkdtempSync(join(tmpdir(), 'synthy-vocab-'));
        copyFileSync(resolve(root, 'examples/orders/orders.domain.json'), join(dir, 'orders.domain.json'));
        mkdirSync(join(dir, 'vocab'));
        writeFileSync(join(dir, 'vocab/ch.json'), JSON.stringify({ locale: 'de-CH', extends: 'de-DE', country: 'CH', places: [{ city: 'Zürich', postalCode: '80##' }] }));
        writeFileSync(join(dir, 'vocab/names.txt'), '# the shop\'s own line names\nAlpenglühen\n\nMatterhorn\n  Säntis  \n');
        writeFileSync(join(dir, 'vocab/notes.json'), JSON.stringify(['Bitte klingeln', 'Beim Nachbarn abgeben']));
        const doc = { ...JSON.parse(JSON.stringify(ordersScenario())), domain: 'orders.domain', vocabulary: { pack: 'vocab/ch.json', words: [{ field: 'Product.name', file: 'vocab/names.txt' }, { field: 'Payment.failureReason', file: 'vocab/notes.json' }] } };
        writeFileSync(join(dir, 'shop.synth.json'), JSON.stringify(doc));
        const { domain, scenario } = loadInputs({ scenario: join(dir, 'shop.synth.json') });
        expect(scenario.vocabulary?.words?.map(w => w.values)).toEqual([['Alpenglühen', 'Matterhorn', 'Säntis'], ['Bitte klingeln', 'Beim Nachbarn abgeben']]);
        const ds = generate(domain, scenario);
        expect(new Set(table(ds, 'Product').rows.map(r => r.name))).toEqual(new Set(['Alpenglühen', 'Matterhorn', 'Säntis']));
        expect(new Set(table(ds, 'Customer').rows.map(r => r.shippingAddress_city).filter(Boolean))).toEqual(new Set(['Zürich']));
    });
});

describe('since: rows that predate the horizon', () => {
    it('places a count population from its since date, and keeps references in creation order', () => {
        const base = clone(ordersScenario());
        base.populations = base.populations.map(p => (p.entity === 'Customer' ? { ...p, since: '2023-01-01' } : p));
        const s = parseScenario(base);
        expect(check(ordersDomain(), s).conflicts.filter(c => c.severity === 'error')).toEqual([]);
        const ds = generate(ordersDomain(), s);
        const created = table(ds, 'Customer').rows.map(r => (r.createdAt as Date).getTime());
        const from = Date.parse('2025-01-01');
        expect(created.filter(t => t < from).length / created.length).toBeGreaterThan(0.6);
        expect(Math.min(...created)).toBeGreaterThanOrEqual(Date.parse('2023-01-01'));
        const customers = new Map(table(ds, 'Customer').rows.map(r => [r.id, (r.createdAt as Date).getTime()]));
        for (const o of table(ds, 'Order').rows) expect(customers.get(o.customer_id)!).toBeLessThanOrEqual((o.placedAt as Date).getTime());
    });

    it('is a date before the horizon end, on a count population whose clock no outcome places (SYN-E010)', () => {
        const late = clone(ordersScenario());
        late.populations = late.populations.map(p => (p.entity === 'Customer' ? { ...p, since: '2026-01-01' } : p));
        expect(codes(parseScenario(late), 'SYN-E010')).toEqual(["since 2026-01-01 of Customer must be a date before the horizon's end."]);
        const curved = clone(ordersScenario());
        curved.populations = curved.populations.map(p => (p.entity === 'Order' ? { ...p, since: '2024-01-01' } : p));
        expect(codes(parseScenario(curved), 'SYN-E010')[0]).toMatch(/^Order's clock is placed in periods by an outcome; since does not apply to it\./);
        const per = clone(ordersScenario());
        per.populations = per.populations.map(p => (p.entity === 'OrderLine' ? { ...p, since: '2024-01-01' } : p));
        expect(() => parseScenario(per)).toThrow(/since goes with count/);
    });
});

describe('hints on computed columns, future dates', () => {
    it('warns that a hint on a column an invariant solves never applies (SYN-W013)', () => {
        expect(codes(withVocabulary(undefined, [{ field: 'OrderLine.productPrice.amount', shape: 'lognormal', median: 16 }]), 'SYN-W013')).toEqual([
            'The lognormal shape of OrderLine.productPrice.amount never applies: invariant OrderLine.lineTotalConsistency solves it from total.amount, which an outcome sums.',
        ]);
    });

    it('puts future dates within a horizon of as-of, not years later', () => {
        const ds = generate(ordersDomain(), ordersScenario());
        const asOf = Date.parse('2025-07-01');
        const span = asOf - Date.parse('2025-01-01');
        const est = table(ds, 'Order').rows.map(r => r.estimatedDelivery).filter(Boolean).map(d => (d as Date).getTime());
        expect(est.length).toBeGreaterThan(0);
        expect(Math.max(...est)).toBeLessThanOrEqual(asOf + span);
        expect(Math.min(...est)).toBeGreaterThanOrEqual(asOf - 86_400_000);
    });
});


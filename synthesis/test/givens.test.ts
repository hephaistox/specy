/**
 * Givens: rows supplied rather than generated. A real catalogue flows through
 * unchanged (the certificate asks so), the columns it leaves out are generated,
 * each cell is checked against the model before any row exists, and the
 * instances of an `enum X of ValueType` are given or derived from the members.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check } from '../src/check/index.js';
import { generate } from '../src/engine/generate.js';
import { GenerationInfeasible } from '../src/engine/apportion.js';
import { parseCsv } from '../src/emit/csv.js';
import { parseScenario } from '../src/scenario/load.js';
import type { Scenario } from '../src/scenario/model.js';
import { certify } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import { findSynthParser, loadInputs } from '../src/node/inputs.js';
import type { DomainModel } from '../src/domain/model.js';
import { cloneDataset, ordersDomain } from './helpers.js';

const root = resolve(import.meta.dirname, '..');
const catalogue = () => {
    const { header, rows } = parseCsv(readFileSync(resolve(root, 'examples/orders/catalogue.csv'), 'utf8'));
    return rows.map(r => Object.fromEntries(header.map((h, i) => [h, r[i] === '' ? null : r[i]])));
};
const COLUMNS = { name: 'title', 'price.amount': 'price_eur', stockQuantity: 'stock', available: 'in_stock' };

function shop(extra: Partial<Scenario> = {}, rows: Record<string, unknown>[] = catalogue()): Scenario {
    return parseScenario({
        seed: 7,
        horizon: { from: '2026-07-01', to: '2026-10-01' },
        populations: [
            { entity: 'Customer', count: 40 },
            { entity: 'Order', count: 80 },
            { entity: 'OrderLine', per: 'Order', min: 1, max: 3 },
            { entity: 'Payment', per: 'Order', exactly: 1 },
        ],
        outcomes: [{ kind: 'rollup', total: 'Order.totalAmount.amount', parts: 'OrderLine.total.amount' }],
        givens: [{ entity: 'Product', rows, columns: COLUMNS }],
        ...extra,
    });
}

const codes = (s: Scenario, domain: DomainModel = ordersDomain()) => check(domain, s).conflicts;
const messagesOf = (s: Scenario, code: string) => codes(s).filter(c => c.code === code).map(c => c.message);

describe('a given catalogue', () => {
    const ds = generate(ordersDomain(), shop());
    const product = ds.tables.find(t => t.name === 'Product')!;

    it('flows through unchanged: every row and every supplied value, in the file order', () => {
        const file = catalogue();
        expect(product.rows.length).toBe(file.length);
        product.rows.forEach((row, i) => {
            expect(row.name).toBe(file[i].title);
            expect(row.price_amount).toBe(Number(file[i].price_eur));
            expect(row.stockQuantity).toBe(Number(file[i].stock));
            expect(row.available).toBe(file[i].in_stock === 'true');
            expect(row.description).toBe(file[i].description);
            expect(row.rating).toBe(file[i].rating === null ? null : Number(file[i].rating));
            expect(row.tags).toEqual(String(file[i].tags).split('|'));
        });
    });

    it('generates what the file leaves out: ids, the currency default, the references to it', () => {
        expect(new Set(product.rows.map(r => r.id)).size).toBe(product.rows.length);
        expect(product.rows.every(r => /^[0-9a-f-]{36}$/.test(String(r.id)))).toBe(true);
        expect(new Set(product.rows.map(r => r.price_currency))).toEqual(new Set(['EUR']));
        const ids = new Set(product.rows.map(r => r.id));
        const lines = ds.tables.find(t => t.name === 'OrderLine')!.rows;
        // a line's product is a reference (orders after M3): its foreign key names a given row
        expect(lines.every(l => ids.has(l.product_id))).toBe(true);
    });

    it('certifies it, with a hard question that the supplied values are unchanged', async () => {
        const engine = await createNodeEngine();
        const cert = await certify(ds, engine);
        expect(cert.passed).toBe(true);
        const unchanged = cert.hard.find(q => q.description.startsWith('Product holds the given rows unchanged'))!;
        expect(unchanged.source).toContain('name ← "title"');
        expect(unchanged.passed).toBe(true);
        // a value changed after generation: the question fails
        const tampered = cloneDataset(ds);
        tampered.tables.find(t => t.name === 'Product')!.rows[3].price_amount = 1;
        const again = await certify(tampered, await createNodeEngine());
        expect(again.passed).toBe(false);
        expect(again.hard.find(q => q.id === unchanged.id)!.observed).toBe(1);
    });

    it('lets outcomes set the columns it does not supply, and refuses those it does (SYN-E014)', () => {
        const free = shop({ outcomes: [{ kind: 'share', dimension: 'Product.rating', values: {} } as never] });
        void free;
        const ok = parseScenario({ ...JSON.parse(JSON.stringify(shop())), givens: [{ entity: 'Product', rows: [{ title: 'Lamp' }, { title: 'Kettle' }, { title: 'Mug' }, { title: 'Vase' }], columns: { name: 'title' } }], outcomes: [{ kind: 'rate', predicate: 'Product.available', values: 0.75 }] });
        expect(codes(ok).filter(c => c.severity === 'error')).toEqual([]);
        const g = generate(ordersDomain(), ok).tables.find(t => t.name === 'Product')!;
        expect(g.rows.filter(r => r.available === true).length).toBe(3);
        const clash = parseScenario({ ...JSON.parse(JSON.stringify(shop())), outcomes: [{ kind: 'rate', predicate: 'Product.available', values: 0.75 }] });
        expect(messagesOf(clash, 'SYN-E014')).toEqual(['rate Product.available sets Product.available, which the given supplies (column "in_stock" of rows).']);
    });
});

describe('reading a given against the model (SYN-E023, SYN-W014)', () => {
    it('reports each bad cell with its row, and names the closest column', () => {
        const rows = catalogue().slice(0, 4);
        rows[0].price_eur = '19,99';
        rows[1].stock = '-3';
        rows[2].title = '';
        rows[3].in_stock = 'maybe';
        const errors = messagesOf(shop({}, rows), 'SYN-E023');
        expect(errors).toEqual([
            'Given Product (rows): row 3: name ("title") is empty, and the field is not optional.',
            'Given Product (rows): row 2: stockQuantity ("stock") = -3 is below 0 (Product.stockQuantity constraints).',
            'Given Product (rows): row 1: price.amount ("price_eur") = "19,99" is not a number (a decimal comma: write 19.99).',
            'Given Product (rows): row 4: available ("in_stock") = "maybe" is not true or false.',
        ]);
    });

    it('reads yes and no as back offices write them, and reports a column-wide problem once', () => {
        const rows = catalogue().slice(0, 6).map((r, i) => ({ ...r, in_stock: ['oui', 'non', 'Ja', 'nein', 'sí', 'no'][i] }));
        expect(messagesOf(shop({}, rows), 'SYN-E023')).toEqual([]);
        const ds = generate(ordersDomain(), shop({}, rows));
        expect(ds.tables.find(t => t.name === 'Product')!.rows.map(r => r.available)).toEqual([true, false, true, false, true, false]);
        const odd = catalogue().slice(0, 6).map(r => ({ ...r, in_stock: 'maybe' }));
        const c = check(ordersDomain(), shop({}, odd)).conflicts.filter(x => x.code === 'SYN-E023');
        expect(c.map(x => x.message)).toEqual(['Given Product (rows): row 1: available ("in_stock") = "maybe" is not true or false, and so do 5 more rows (row 2, row 3, …).']);
        expect(c[0].remedy).toMatch(/map the right file column/);
    });

    it('gives a field the file leaves out its declared default', () => {
        const ds = generate(ordersDomain(), shop({ givens: [{ entity: 'Product', rows: catalogue().map(r => ({ title: r.title, price_eur: r.price_eur })), columns: { name: 'title', 'price.amount': 'price_eur' } }] } as never));
        const rows = ds.tables.find(t => t.name === 'Product')!.rows;
        expect(new Set(rows.map(r => r.available))).toEqual(new Set([true]));
        expect(new Set(rows.map(r => r.price_currency))).toEqual(new Set(['EUR']));
    });

    it('ranks a given by the file order under a Zipf hint: the first row sells most', () => {
        const ds = generate(ordersDomain(), shop({ distributions: [{ field: 'OrderLine.product', shape: 'zipf', exponent: 1.2 }] }));
        const products = ds.tables.find(t => t.name === 'Product')!.rows.map(r => r.id);
        const lines = ds.tables.find(t => t.name === 'OrderLine')!.rows;
        const count = (id: unknown) => lines.filter(l => l.product_id === id).length;
        expect(count(products[0])).toBe(Math.max(...products.map(count)));
        expect(count(products[0])).toBeGreaterThan(count(products[1]));
    });

    it('refuses a mapping to a column the entity or the file does not have, and warns on unread file columns', () => {
        const s = shop({ givens: [{ entity: 'Product', rows: [{ title: 'Lamp', colour: 'red' }], columns: { nam: 'title', name: 'titel' } }] } as never, []);
        expect(messagesOf(s, 'SYN-E023')).toEqual([
            'Given Product (rows): columns maps "nam", which is not a column of Product (did you mean name?).',
            'Given Product (rows): columns maps name from "titel", which rows does not have (did you mean "title"?).',
        ]);
        const w = codes(shop({ givens: [{ entity: 'Product', rows: [{ name: 'Lamp', colour: 'red' }] }] } as never, [])).filter(c => c.code === 'SYN-W014');
        expect(w.map(c => c.message)).toEqual(['Column "colour" of rows matches no field of Product; it is ignored.']);
    });

    it('reads nested JSON rows, enum members by name, and repeats of a unique identity', () => {
        const customers = [
            { id: '00000000-0000-4000-8000-000000000001', name: 'Ada', email: { value: 'ada@example.com' }, status: 'active', createdAt: '2026-07-02T10:00:00Z' },
            { id: '00000000-0000-4000-8000-000000000001', name: 'Grace', email: { value: 'grace@example.com' }, status: 'retired', createdAt: '2026-07-03' },
        ];
        const s = parseScenario({ ...JSON.parse(JSON.stringify(shop())), populations: [{ entity: 'Product', count: 3 }], outcomes: [], givens: [{ entity: 'Customer', rows: customers }] });
        expect(messagesOf(s, 'SYN-E023')).toEqual([
            'Given Customer (rows): row 2: id = "00000000-0000-4000-8000-000000000001" repeats row 1; an identity.',
            'Given Customer (rows): row 2: status = "retired" is not a member of CustomerStatus (active, suspended, closed).',
        ]);
        customers[1].id = '00000000-0000-4000-8000-000000000002';
        customers[1].status = 'closed';
        const ds = generate(ordersDomain(), parseScenario({ ...JSON.parse(JSON.stringify(s)), givens: [{ entity: 'Customer', rows: customers }] }));
        const c = ds.tables.find(t => t.name === 'Customer')!.rows;
        expect(c.map(r => [r.id, r.email_value, r.status])).toEqual([
            ['00000000-0000-4000-8000-000000000001', 'ada@example.com', 'active'],
            ['00000000-0000-4000-8000-000000000002', 'grace@example.com', 'closed'],
        ]);
        expect((c[1].createdAt as Date).toISOString()).toBe('2026-07-03T00:00:00.000Z');
    });

    it('fails generation when a supplied key names no row', () => {
        const s = parseScenario({
            ...JSON.parse(JSON.stringify(shop())),
            populations: [{ entity: 'Customer', count: 3 }, { entity: 'Product', count: 3 }, { entity: 'OrderLine', per: 'Order', min: 1, max: 2 }],
            outcomes: [],
            givens: [{ entity: 'Order', rows: [{ status: 'draft', customer: '00000000-0000-4000-8000-00000000dead', placedAt: '2026-07-04T10:00:00Z' }] }],
        });
        expect(() => generate(ordersDomain(), s)).toThrow(GenerationInfeasible);
        expect(() => generate(ordersDomain(), s)).toThrow(/names no Customer/);
    });

    it('refuses a given entity kept per a parent (SYN-E014)', () => {
        const s = parseScenario({ ...JSON.parse(JSON.stringify(shop())), givens: [{ entity: 'Payment', rows: [{ status: 'captured' }] }] });
        expect(messagesOf(s, 'SYN-E014')[0]).toMatch(/^Payment is given, so its rows are not generated per Order\./);
    });
});

describe('instances of an enum of a value type', () => {
    const all = JSON.parse(readFileSync(resolve(root, 'test/fixtures/domains/all-constructs.domain.json'), 'utf8')) as DomainModel;
    const base = { seed: 3, horizon: { from: '2025-01-01', to: '2025-04-01' }, populations: [{ entity: 'Order', count: 30 }, { entity: 'OrderLine', per: 'Order', min: 1, max: 2 }] };
    const currencies = (ds: ReturnType<typeof generate>) => new Set(ds.tables.find(t => t.name === 'Order')!.rows.map(r => `${r.total_currency_code}/${r.total_currency_precision}`));

    it('derives one instance per member when none is given: the code is the member', () => {
        const ds = generate(all, parseScenario(base));
        const seen = currencies(ds);
        expect([...seen].map(x => x.split('/')[0]).sort()).toEqual(['eur', 'usd']);
        // one precision per currency, the same on every row
        expect(seen.size).toBe(2);
    });

    it('takes the given instances, matched to members by the code field', () => {
        const s = parseScenario({ ...base, givens: [{ entity: 'Currencies', rows: [{ code: 'USD', digits: 2 }, { code: 'EUR', digits: 2 }], columns: { precision: 'digits' } }] });
        expect(check(all, s).conflicts.filter(c => c.severity === 'error')).toEqual([]);
        expect([...currencies(generate(all, s))].sort()).toEqual(['EUR/2', 'USD/2']);
        const bad = parseScenario({ ...base, givens: [{ entity: 'Currencies', rows: [{ code: 'JPY', precision: 0 }, { code: 'usd', precision: 2 }] }] });
        const c = check(all, bad).conflicts;
        expect(c.filter(x => x.code === 'SYN-E023').map(x => x.message)).toEqual(['Given Currencies (rows): row 1: code = "JPY" names no member of Currencies (usd, eur).']);
        const partial = parseScenario({ ...base, givens: [{ entity: 'Currencies', rows: [{ code: 'usd', precision: 2 }] }] });
        expect(check(all, partial).conflicts.filter(x => x.code === 'SYN-W015').map(x => x.message)).toEqual(['Currencies has no given instance for eur; values of Currency are drawn from the 1 given.']);
    });
});

describe.skipIf(!findSynthParser())('the catalogue example (.synth)', () => {
    it('reads catalogue.csv next to the scenario, maps its columns, and certifies', async () => {
        const { domain, scenario } = loadInputs({ scenario: resolve(root, 'examples/orders/catalogue.synth') });
        expect(scenario.givens?.[0].rows?.length).toBe(42);
        const report = check(domain, scenario);
        expect(report.conflicts.filter(c => c.severity === 'error')).toEqual([]);
        expect(report.conflicts.filter(c => c.code === 'SYN-W014')).toEqual([]);
        const ds = generate(domain, scenario);
        const cert = await certify(ds, await createNodeEngine());
        expect(cert.passed).toBe(true);
        expect(cert.summary.plausibility.passed).toBe(cert.summary.plausibility.total);
    });

    it('done when: the catalogue flows through unchanged, the locale flips without touching a number, and both certify', async () => {
        const { domain, scenario } = loadInputs({ scenario: resolve(root, 'examples/orders/catalogue.synth') });
        const fr = generate(domain, scenario);
        const de = generate(domain, { ...scenario, vocabulary: { locale: 'de' } });
        const file = catalogue();
        for (const ds of [fr, de]) {
            const product = ds.tables.find(t => t.name === 'Product')!.rows;
            expect(product.map(r => [r.name, r.description, r.price_amount, r.stockQuantity, r.rating, r.available])).toEqual(
                file.map(f => [f.title, f.description, Number(f.price_eur), Number(f.stock), f.rating === null ? null : Number(f.rating), f.in_stock === 'true']),
            );
            const cert = await certify(ds, await createNodeEngine());
            expect(cert.passed).toBe(true);
        }
        for (const t of fr.tables) {
            const other = de.tables.find(x => x.name === t.name)!;
            for (const c of t.columns) {
                if (c.type === 'string' || c.type === 'json') continue;
                expect(other.rows.map(r => r[c.name]), `${t.name}.${c.name}`).toEqual(t.rows.map(r => r[c.name]));
            }
        }
        const names = (ds: ReturnType<typeof generate>) => ds.tables.find(t => t.name === 'Customer')!.rows.map(r => r.name);
        expect(names(fr)).not.toEqual(names(de));
    });
});

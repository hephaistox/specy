/**
 * printScenario writes the .synth language, and specy-synth parses it back to
 * the same scenario: the starter the app shows as text is the scenario the
 * engine runs. The round trip needs the parser (skipped when the metamodels repo is not
 * built next to this checkout); the shape tests run everywhere.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { printScenario } from '../src/scenario/print.js';
import { parseScenario } from '../src/scenario/load.js';
import { starterScenario } from '../src/scenario/starter.js';
import { ordersDomain, ordersScenario } from './helpers.js';

const root = resolve(import.meta.dirname, '..');
const synthCli = process.env.SPECY_SYNTH_CLI ?? resolve(root, '../metamodels/src/langium/specy-domain/out/cli/synth.js');
const domainFile = resolve(root, 'examples/orders/orders.domain');

/** Round trip through the real parser: print, parse with specy-synth, normalise with synthy's loader. */
function reparse(text: string) {
    const dir = mkdtempSync(join(tmpdir(), 'synthy-print-'));
    try {
        copyFileSync(domainFile, join(dir, 'orders.domain'));
        writeFileSync(join(dir, 'scenario.synth'), text);
        const r = spawnSync(process.execPath, [synthCli, 'parse', join(dir, 'scenario.synth'), '--strict'], { encoding: 'utf8' });
        if (r.status !== 0) throw new Error(`specy-synth refused the printed scenario:\n${r.stderr}\n--- text ---\n${text}`);
        const json = JSON.parse(r.stdout);
        delete json.parser;
        return parseScenario(json);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

/** Comparable shape: no parser header nor $schema (the parser stamps both), options defaulted the way the loader does. */
const strip = (s: ReturnType<typeof parseScenario>) => JSON.parse(JSON.stringify({ ...s, parser: undefined, $schema: undefined, options: s.options ?? {} }));

describe('printScenario', () => {
    it('writes the orders scenario as .synth text', () => {
        const text = printScenario(ordersScenario());
        expect(text).toContain('scenario OrdersH1_2025 ::');
        expect(text).toContain('domain-source "orders.domain"');
        expect(text).toContain('horizon 2025-01-01 .. 2025-07-01');
        expect(text).toContain('OrderLine per Order 1..5');
        expect(text).toContain('Payment   per Order exactly 1');
        expect(text).toContain('curve monthlyRevenue Order.totalAmount.amount by Order.placedAt per month {');
        expect(text).toContain('2025-01: 180000');
        expect(text).toContain('delivered: 72%');
        expect(text).toContain('rollup Order.totalAmount.amount from OrderLine.total.amount');
        expect(text).toContain('rate Product.available = true : 90%');
        expect(text).toContain('draft     --> confirmed : 4h');
    });

    it('keeps names identifiers and fractions exact', () => {
        const text = printScenario({ name: 'orders-h1 2025', populations: [{ entity: 'Order', count: 3 }], outcomes: [{ kind: 'share', dimension: 'Order.status', values: { draft: 1 / 3, confirmed: 2 / 3 } }] }, { domain: 'orders.domain' });
        expect(text).toContain('scenario orders_h1_2025 {');
        expect(text).toContain(`draft:     ${1 / 3}`);
        expect(text).toContain(`confirmed: ${2 / 3}`);
    });

    it('gives the starter a domain-source when the scenario has none', () => {
        const text = printScenario(starterScenario(ordersDomain(), { until: new Date(Date.UTC(2025, 6, 1)) }), { domain: 'orders.domain' });
        expect(text).toMatch(/^scenario \w+( :: "[^"]*")? \{\n {4}domain-source "orders.domain"\n {4}seed /);
    });
});

describe.skipIf(!existsSync(synthCli) || !existsSync(domainFile))('printScenario round trip through specy-synth', () => {
    it('orders scenario', () => {
        const s = ordersScenario();
        expect(strip(reparse(printScenario(s)))).toEqual(strip(s));
    });

    it('starter scenario', () => {
        const s = starterScenario(ordersDomain(), { until: new Date(Date.UTC(2025, 6, 1)), seed: 7 });
        const back = reparse(printScenario(s, { domain: 'orders.domain' }));
        expect(strip({ ...back, domain: undefined, name: undefined })).toEqual(strip({ ...s, name: undefined }));
    });

    it('every outcome kind, givens with columns, vocabulary, distributions, options and satisfies', () => {
        const s = parseScenario({
            name: 'Everything',
            description: 'all constructs',
            domain: 'orders.domain',
            requirementsSource: 'orders.sysreq',
            satisfies: ['REQ-ORD-001'],
            seed: 'abc',
            horizon: { from: '2025-01-01', to: '2025-04-01' },
            asOf: '2025-04-01T00:00:00Z',
            populations: [
                { entity: 'Customer', count: 10, since: '2023-06-01', description: 'who buys' },
                { entity: 'Product', count: 4 },
                { entity: 'Order', count: 30, clock: 'placedAt' },
                { entity: 'OrderLine', per: 'Order', min: 1, max: 2 },
                { entity: 'Payment', count: 30 },
            ],
            outcomes: [
                { kind: 'curve', name: 'rev', measure: 'Order.totalAmount.amount', by: 'Order.placedAt', period: 'month', values: { '2025-01': 1000, '2025-02': 2000, '2025-03': 3000 }, counts: { '2025-01': 10, '2025-02': 10, '2025-03': 10 }, alpha: 1.5, satisfies: ['REQ-FIN-002'] },
                { kind: 'total', measure: 'Product.stockQuantity', value: 500, description: 'stock on hand' },
                { kind: 'share', dimension: 'Payment.method', given: 'Payment.status', values: { captured: { creditCard: 0.5, paypal: 0.5 }, pending: { bankTransfer: 1 } } },
                { kind: 'mix', machine: 'Order.OrderLifecycle', values: { delivered: 0.9, cancelled: 0.1 }, satisfies: ['REQ-ORD-014'] },
                { kind: 'rate', predicate: 'Product.available = false', values: 0.25 },
                { kind: 'rate', name: 'stillActive', predicate: 'Customer.status = active and not (Customer.status = closed or Customer.status != suspended)', by: 'Customer.createdAt', period: 'month', values: { '2025-01': 0.9, '2025-02': 0.8, '2025-03': 0.7 } },
                { kind: 'rollup', total: 'Order.totalAmount.amount', parts: 'OrderLine.total.amount' },
            ],
            givens: [
                { entity: 'Product', rows: [{ name: 'Lamp', price: { amount: 12.5, currency: 'EUR' }, available: true, tags: ['a', 'b'], rating: null }] },
                { entity: 'Customer', csv: 'customers.csv', columns: { name: 'full name', 'email.value': 'mail' }, description: 'the CRM export' },
            ],
            vocabulary: { locale: 'en-GB', pack: 'vocab/uk.json', words: [{ field: 'Product.description', values: ['Hand made', 'Oak'], description: 'copy' }, { field: 'Customer.shippingAddress.city', file: 'cities.txt' }] },
            distributions: [
                { field: 'Product.price.amount', shape: 'lognormal', median: 25, sigma: 0.9, description: 'skewed' },
                { field: 'OrderLine.quantity', shape: 'zipf', exponent: 1.6 },
                { field: 'Order.customer', shape: 'zipf' },
                { field: 'Customer.createdAt', shape: 'uniform' },
            ],
            options: { alpha: 3, decimals: 2, nullRate: 0.1, defaultDwell: '2d', dwell: { 'draft->confirmed': '4h', 'confirmed->shipped': 'PT36H' }, reactionLatency: '30s', rejections: 2 },
        });
        expect(strip(reparse(printScenario(s)))).toEqual(strip(s));
    });
});

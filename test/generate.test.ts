import { describe, it, expect, beforeAll } from 'vitest';
import { generate } from '../src/engine/generate.js';
import { toCsv } from '../src/emit/csv.js';
import type { Dataset, Table } from '../src/emit/dataset.js';
import { periodKey } from '../src/engine/periods.js';
import { cents, ordersDomain, ordersScenario } from './helpers.js';
import type { CurveOutcome, MixOutcome } from '../src/scenario/model.js';

let ds: Dataset;
const table = (name: string): Table => ds.tables.find(t => t.name === name)!;
const csvOf = (d: Dataset, name: string) => toCsv(d.tables.find(t => t.name === name)!);

describe('generate (orders example)', () => {
    beforeAll(() => {
        ds = generate(ordersDomain(), ordersScenario());
    });

    it('fills value types around pinned sub-fields and command-supplied fields', () => {
        for (const r of table('Order').rows) {
            expect(r.totalAmount_currency).toBe('EUR');
            expect(r.shippingAddress_city).toBeTruthy();
        }
    });

    it('produces the planned tables and row counts', () => {
        expect(table('Customer').rows.length).toBe(200);
        expect(table('Product').rows.length).toBe(60);
        expect(table('Order').rows.length).toBe(1200);
        expect(table('Payment').rows.length).toBe(1200);
        const lines = table('OrderLine').rows.length;
        expect(lines).toBeGreaterThanOrEqual(1200);
        expect(lines).toBeLessThanOrEqual(6000);
    });

    it('hits every monthly revenue figure to the cent', () => {
        const curve = ordersScenario().outcomes!.find(o => o.kind === 'curve') as CurveOutcome;
        const sums = new Map<string, number>();
        for (const r of table('Order').rows) {
            const k = periodKey(r.placedAt as Date, 'month');
            sums.set(k, (sums.get(k) ?? 0) + cents(r.totalAmount_amount));
        }
        for (const [k, v] of Object.entries(curve.values)) expect(sums.get(k)).toBe(Math.round(v * 100));
        expect([...sums.keys()].sort()).toEqual(Object.keys(curve.values).sort());
    });

    it('makes the lifecycle mix exact and every state reachable', () => {
        const mix = ordersScenario().outcomes!.find(o => o.kind === 'mix') as MixOutcome;
        const tally: Record<string, number> = {};
        for (const r of table('Order').rows) tally[r.status as string] = (tally[r.status as string] ?? 0) + 1;
        let total = 0;
        for (const [state, share] of Object.entries(mix.values)) {
            expect(Math.abs(tally[state] - share * 1200)).toBeLessThan(1);
            total += tally[state];
        }
        expect(total).toBe(1200);
    });

    it('keeps lifecycle timestamps ordered and null where the walk never went', () => {
        for (const r of table('Order').rows) {
            const placed = (r.placedAt as Date).getTime();
            for (const f of ['confirmedAt', 'shippedAt', 'deliveredAt', 'cancelledAt']) {
                const v = r[f] as Date | null;
                if (v) expect(v.getTime()).toBeGreaterThanOrEqual(placed);
            }
            if (r.status === 'draft') {
                expect(r.confirmedAt).toBeNull();
                expect(r.cancelledAt).toBeNull();
            }
            if (r.status === 'delivered') {
                expect(r.confirmedAt).not.toBeNull();
                expect(r.shippedAt).not.toBeNull();
                expect(r.deliveredAt).not.toBeNull();
            }
        }
    });

    it('splits each order total exactly over its lines and keeps line arithmetic exact', () => {
        const byOrder = new Map<string, number>();
        for (const l of table('OrderLine').rows) {
            byOrder.set(l.order_id as string, (byOrder.get(l.order_id as string) ?? 0) + cents(l.total_amount));
            expect(cents(l.total_amount)).toBe(cents(Number(l.productPrice_amount) * Number(l.quantity)));
            expect(Number(l.quantity)).toBeGreaterThanOrEqual(1);
        }
        for (const o of table('Order').rows) expect(byOrder.get(o.id as string)).toBe(cents(o.totalAmount_amount));
    });

    it('derives payment amounts from the order and keeps foreign keys whole', () => {
        const orders = new Map(table('Order').rows.map(r => [r.id as string, r]));
        const customers = new Set(table('Customer').rows.map(r => r.id as string));
        for (const p of table('Payment').rows) {
            const o = orders.get(p.order_id as string);
            expect(o).toBeDefined();
            expect(cents(p.amount_amount)).toBe(cents(o!.totalAmount_amount));
            expect((p.processedAt as Date).getTime()).toBeGreaterThanOrEqual((o!.placedAt as Date).getTime());
        }
        for (const o of table('Order').rows) expect(customers.has(o.customer_id as string)).toBe(true);
        const methods: Record<string, number> = {};
        for (const p of table('Payment').rows) methods[p.method as string] = (methods[p.method as string] ?? 0) + 1;
        expect(methods).toEqual({ creditCard: 720, paypal: 360, bankTransfer: 120 });
    });

    it('is byte-identical for the same seed', () => {
        const again = generate(ordersDomain(), ordersScenario());
        for (const t of ds.tables) expect(csvOf(again, t.name)).toBe(toCsv(t));
    });

    it('changes only the touched column when an outcome is added or removed (anchored rng)', () => {
        const s = ordersScenario();
        s.outcomes = s.outcomes!.filter(o => o.kind !== 'share');
        const without = generate(ordersDomain(), s);
        for (const name of ['Customer', 'Product', 'Order', 'OrderLine']) expect(csvOf(without, name)).toBe(csvOf(ds, name));
        const strip = (t: Table) => toCsv({ ...t, columns: t.columns.filter(c => c.name !== 'method') });
        expect(strip(without.tables.find(t => t.name === 'Payment')!)).toBe(strip(table('Payment')));
    });

    it('changes with the seed', () => {
        const other = generate(ordersDomain(), ordersScenario(), { seed: 7 });
        expect(csvOf(other, 'Order')).not.toBe(csvOf(ds, 'Order'));
    });

    it('logs events, commands and transitions consistent with the rows', () => {
        const events = table('synthy_events');
        const placed = events.rows.filter(e => e.name === 'OrderPlaced').length;
        expect(placed).toBe(1200);
        const delivered = events.rows.filter(e => e.name === 'OrderDelivered').length;
        expect(delivered).toBe(table('Order').rows.filter(r => r.status === 'delivered').length);
        const payload = events.rows.find(e => e.name === 'OrderPlaced')!.payload as Record<string, unknown>;
        expect(payload.orderId).toBeDefined();
        expect(payload.customerId).toBeDefined();
        expect((payload.totalAmount as Record<string, unknown>).currency).toBe('EUR');
    });
});

describe('requirement ids on outcomes', () => {
    it('travel from the outcome to its facts and the certificate questions', async () => {
        const { generate } = await import('../src/engine/generate.js');
        const { questionsFromFacts } = await import('../src/verify/questions.js');
        const { ordersDomain, ordersScenario } = await import('./helpers.js');
        const scenario = ordersScenario();
        scenario.outcomes![1] = { ...scenario.outcomes![1], satisfies: ['REQ-ORD-014'] }; // the mix
        scenario.outcomes![3] = { ...scenario.outcomes![3], satisfies: ['REQ-FIN-001', 'REQ-FIN-002'] }; // the rollup
        const ds = generate(ordersDomain(), scenario);
        const qs = questionsFromFacts(ds.facts);
        const mixQs = qs.filter(q => q.source.startsWith('outcomes: mix'));
        expect(mixQs.length).toBeGreaterThan(0);
        expect(mixQs.every(q => q.satisfies?.join() === 'REQ-ORD-014')).toBe(true);
        expect(qs.filter(q => q.kind === 'rollup').map(q => q.satisfies)).toEqual([['REQ-FIN-001', 'REQ-FIN-002']]);
        expect(qs.filter(q => q.source.startsWith('outcomes: curve')).every(q => q.satisfies === undefined)).toBe(true);
    });
});

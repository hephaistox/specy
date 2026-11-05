/**
 * The links example end to end: examples/orders/links.synth (or its parsed copy
 * when no parser is reachable), with the grammar file it reads. A copy through
 * the customer reference, a condition through the same reference into the
 * customer's address, and a grammar started by a field read through the order
 * reference; the certificate observes each through the join it reads across.
 */
import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { check } from '../src/check/index.js';
import { generate } from '../src/engine/generate.js';
import type { Dataset } from '../src/emit/dataset.js';
import { certify } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import { inputFiles, loadInputs } from '../src/node/inputs.js';

const root = resolve(import.meta.dirname, '..');
const table = (ds: Dataset, name: string) => ds.tables.find(t => t.name === name)!;

describe('the links example', () => {
    it('checks, generates and certifies examples/orders/links.synth through its references', async () => {
        const inputs = loadInputs({ scenario: resolve(root, 'examples/orders/links.synth') });
        expect(inputs.scenario.distributions?.map(d => [d.shape, d.source ?? d.when?.field])).toEqual([
            ['from', 'Order.customer.shippingAddress'],
            ['among', 'Order.customer.shippingAddress.country'],
        ]);
        expect(inputs.scenario.vocabulary?.grammars?.[0].by).toBe('Payment.order.status');
        expect(inputFiles(inputs).filter(f => f.role === 'grammar').map(f => f.of)).toEqual(['Payment.failureReason']);
        const report = check(inputs.domain, inputs.scenario);
        expect(report.conflicts.filter(c => c.code.startsWith('SYN-E'))).toEqual([]);
        // the copy and the rule that reads through the reference are drawn after the references are chosen
        expect([...(report.plan!.lateFields.get('Order') ?? [])].sort()).toEqual(['shippingAddress', 'totalAmount']);
        const ds = generate(inputs.domain, inputs.scenario);
        const customers = new Map(table(ds, 'Customer').rows.map(r => [r.id, r]));
        const orders = table(ds, 'Order').rows;
        const copied = orders.filter(o => customers.get(o.customer_id)!.shippingAddress_city !== null);
        expect(copied.length).toBeGreaterThan(800);
        for (const o of copied) {
            const c = customers.get(o.customer_id)!;
            for (const col of ['street', 'city', 'zipCode', 'country']) expect(o[`shippingAddress_${col}`]).toBe(c[`shippingAddress_${col}`]);
        }
        const gb = copied.filter(o => customers.get(o.customer_id)!.shippingAddress_country === 'GB');
        expect(gb.length).toBeGreaterThan(50);
        expect(new Set(gb.map(o => o.totalAmount_currency))).toEqual(new Set(['GBP']));
        expect(new Set(copied.filter(o => customers.get(o.customer_id)!.shippingAddress_country !== 'GB').map(o => o.totalAmount_currency))).toEqual(new Set(['EUR']));
        const ordersById = new Map(orders.map(o => [o.id, o]));
        const reasons = table(ds, 'Payment').rows.filter(p => p.failureReason !== null);
        expect(reasons.length).toBeGreaterThan(100);
        for (const p of reasons) {
            const status = ordersById.get(p.order_id)!.status;
            expect(String(p.failureReason)).toMatch(status === 'cancelled' ? /; the order was cancelled\.$/ : status === 'draft' ? /; the order is still a draft\.$/ : /^.+; .+\.$/);
        }
        const cert = await certify(ds, await createNodeEngine());
        expect(cert.summary.hard.passed).toBe(cert.summary.hard.total);
        const rules = cert.plausibility.filter(q => q.source.startsWith('distributions:'));
        expect(rules.map(q => q.description.split(':')[0])).toEqual([
            'Order.shippingAddress from Order.customer.shippingAddress',
            'Order.totalAmount.currency when Order.customer.shippingAddress.country = GB',
        ]);
        expect(rules.map(q => q.sql.includes('JOIN "Customer" r ON t."customer_id" = r."id"'))).toEqual([true, true]);
        expect(rules.filter(q => !q.passed).map(q => q.description)).toEqual([]);
    });
});

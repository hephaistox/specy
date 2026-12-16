/**
 * Negative fixtures: commands that must be refused, one set per precondition,
 * each sent at an instant where its condition is false, and certified as such.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { generate } from '../src/engine/generate.js';
import { certify } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import type { SqlEngine } from '../src/verify/sql-engine.js';
import type { Dataset } from '../src/emit/dataset.js';
import type { DomainModel } from '../src/domain/model.js';
import { starterScenario } from '../src/scenario/starter.js';
import { DomainIndex } from '../src/domain/index.js';
import { ordersDomain, ordersScenario, clone, cloneDataset } from './helpers.js';

type Row = Record<string, unknown>;
const table = (ds: Dataset, name: string) => ds.tables.find(t => t.name === name)!.rows as Row[];

function stateAt(ds: Dataset, entity: string, id: unknown, at: Date): string | undefined {
    const steps = table(ds, 'synthy_transitions').filter(t => t.entity === entity && t.entity_id === String(id) && (t.at as Date) < at);
    steps.sort((a, b) => (a.at as Date).getTime() - (b.at as Date).getTime());
    return steps.length ? String(steps[steps.length - 1].to_state) : undefined;
}

describe('rejected commands', () => {
    let engine: SqlEngine;
    let ds: Dataset;
    beforeAll(async () => {
        engine = await createNodeEngine();
        ds = generate(ordersDomain(), ordersScenario());
    });
    afterAll(async () => {
        await engine.close();
    });

    it('sends each readable precondition its command where the condition is false', () => {
        const rej = table(ds, 'synthy_rejections');
        const by = (p: string) => rej.filter(r => r.precondition === p);
        // ShipOrder's paymentMustBeCaptured always holds where shipping applies (a confirmed order's payment
        // is captured): from draft the machine would refuse it first, so it gets no rejected command
        expect(by('paymentMustBeCaptured').map(r => r.command).sort()).toEqual(['ConfirmOrder', 'ConfirmOrder', 'ConfirmOrder']);
        // "Process payment for an order" only creates its payment (M1): a creation has no row to send a probe to, so
        // orderMustBeDraft gets none; and the model declares no error event any more (PaymentFailed is external)
        expect(by('orderMustBeDraft')).toHaveLength(0);
        expect(rej.every(r => r.error_event === null)).toBe(true);
        expect(by('orderCancelledForRefund')).toHaveLength(3);
        const payments = new Map(table(ds, 'Payment').map(p => [String(p.id), p]));
        const paymentOf = new Map(table(ds, 'Payment').map(p => [String(p.order_id), p]));
        const index = new DomainIndex(ordersDomain());
        for (const r of rej) {
            const at = r.at as Date;
            expect(stateAt(ds, String(r.about), r.about_id, at)).toBe(r.state);
            if (r.precondition === 'paymentMustBeCaptured') expect(stateAt(ds, 'Payment', paymentOf.get(String(r.about_id))!.id, at)).not.toBe('captured');
            if (r.precondition === 'orderMustBeDraft') expect(stateAt(ds, 'Order', payments.get(String(r.about_id))!.order_id, at)).not.toBe('draft');
            if (r.precondition === 'orderCancelledForRefund') expect(stateAt(ds, 'Order', payments.get(String(r.about_id))!.order_id, at)).not.toBe('cancelled');
            expect(r.reason).toBeTruthy();
            // sent only where the operation applies, so the precondition is what refuses it
            const from = index.rowSource(String(r.about))!.stateMachines![0].transitions!.filter(t => t.on === r.operation).map(t => t.from);
            expect(from, `${r.operation} from ${r.state}`).toContain(r.state);
            expect(r.in_source_state).toBe(true);
        }
    });

    it('certifies each set, and a rejected command moved to where its condition holds fails the certificate', async () => {
        const cert = await certify(ds, engine);
        expect(cert.passed).toBe(true);
        expect(cert.hard.filter(q => /is false at every rejected command/.test(q.description)).length).toBe(2);

        const broken = cloneDataset(ds);
        const probe = table(broken, 'synthy_rejections').find(r => r.precondition === 'orderCancelledForRefund')!;
        const pay = table(broken, 'Payment').find(p => String(p.id) === probe.about_id)!;
        // the refund probe, sent instead to the payment of an order that was cancelled
        const cancelled = table(broken, 'Order').find(o => o.status === 'cancelled' && table(broken, 'Payment').some(p => p.order_id === o.id && p.status === 'refunded'))!;
        const refunded = table(broken, 'Payment').find(p => p.order_id === cancelled.id)!;
        const refundAt = table(broken, 'synthy_transitions').find(t => t.entity === 'Payment' && t.entity_id === String(refunded.id) && t.to_state === 'refunded')!.at as Date;
        probe.about_id = String(refunded.id);
        probe.at = new Date(refundAt.getTime() - 1000);
        void pay;
        const bad = await certify(broken, engine);
        expect(bad.hard.filter(q => !q.passed).map(q => q.description).some(d => d.includes('orderCancelledForRefund is false at every rejected command'))).toBe(true);
    });

    it('sends a precondition that restates the state from other states too, and says so', () => {
        const d = JSON.parse(readFileSync(resolve(import.meta.dirname, 'fixtures/domains/payment.domain.json'), 'utf8')) as DomainModel;
        const out = generate(d, starterScenario(d, { until: new Date(Date.UTC(2025, 6, 1)) }));
        const rej = table(out, 'synthy_rejections');
        // "Capture on completion" requires Payment.status = authorized, its only source state
        const capture = rej.filter(r => r.operation === 'Capture on completion');
        expect(capture.length).toBeGreaterThan(0);
        for (const r of capture) {
            expect(r.state).not.toBe('authorized');
            expect(r.in_source_state).toBe(false);
        }
    });

    it('breaks a condition on the command\'s arguments in the payload', () => {
        const d = JSON.parse(readFileSync(resolve(import.meta.dirname, 'fixtures/domains/driver-management.domain.json'), 'utf8')) as DomainModel;
        const out = generate(d, starterScenario(d, { until: new Date(Date.UTC(2025, 6, 1)) }));
        const clear = table(out, 'synthy_rejections').filter(r => r.precondition === 'resultIsClear');
        expect(clear.length).toBe(3);
        for (const r of clear) {
            expect((r.payload as { result: string }).result).not.toBe('clear');
            expect(r.state).toBe('pendingVerification');
        }
    });

    it('generates none when the scenario asks for none', () => {
        const s = clone(ordersScenario());
        s.options = { ...s.options, rejections: 0 };
        expect(table(generate(ordersDomain(), s), 'synthy_rejections')).toHaveLength(0);
    });
});

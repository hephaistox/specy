/**
 * What an instance can do now, for a card's menu (MODEL_TO_INSTANCES.md, phase 7; `operationsOn`): on the orders
 * model of the conformance suite, the plan's phase 7 scenario read from the menu: confirming an unpaid order is
 * refused and offers the payment; once the payment is captured, the confirmation is accepted. Every operation is
 * tried without being applied: the generation is not changed.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { applyCommand, operationsOn, type OperationChoice } from '../src/interpreter/index.js';
import type { Generation } from '../src/emit/generation.js';
import type { DomainModel } from '../src/domain/model.js';

const root = resolve(import.meta.dirname, '..');
const suite = JSON.parse(readFileSync(resolve(root, 'test/fixtures/operation-semantics/operation-semantics.conformance.json'), 'utf8'));
const model = suite.models.orders.parsed as DomainModel;
const ORDER = '00000000-0000-4000-8000-0000000000d1';

/** The phase 7 scenario's given state: a draft order of an active customer, no payment. */
function given(): Generation {
    const c = suite.cases.find((x: { id: string }) => x.id.startsWith('2.21'));
    const g = c.given ?? {};
    return {
        $schema: 'https://specy.ai/schemas/generation/1.json',
        name: 'menu',
        kind: 'story',
        synthetic: true,
        createdAt: '2026-03-02T09:00:00Z',
        model: { id: 'orders', digest: 'conformance' },
        recipe: { tool: 'test', version: '1', seed: '7', asOf: '2026-03-02T09:00:00Z' },
        individuals: structuredClone([...(g.fixture ? suite.fixtures[g.fixture].individuals : []), ...(g.add ?? [])]),
    } as unknown as Generation;
}

const pick = (ops: OperationChoice[], label: string, on: 'instance' | 'new' = 'instance') => ops.find(o => o.operation === label && o.on === on)!;

describe('operationsOn: what a card offers', () => {
    it('confirming an unpaid order is refused and offers the payment; the try changes nothing', () => {
        const g = given();
        const before = JSON.stringify(g);
        const r = operationsOn(model, g, { $ref: 'Order', id: ORDER });
        expect(JSON.stringify(g)).toBe(before);
        const confirm = pick(r.operations, 'Confirm an order after payment');
        expect(confirm).toMatchObject({ owner: 'Order', command: 'ConfirmOrder', outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'paymentMustBeCaptured', unknown: true, unresolved: ['Payment'] } });
        // each offered operation as an action (R2.19): no payment exists, so it creates one, the order filled, its method missing
        expect(confirm.offers).toEqual([{ precondition: 'paymentMustBeCaptured', operations: ['Process payment for an order'], actions: [{ operation: 'Process payment for an order', command: 'ProcessPayment', about: null, arguments: { orderId: ORDER }, missing: ['method'] }] }]);
        expect(confirm.from).toEqual({ $ref: 'Order', id: ORDER });
        expect(confirm.fields.find(f => f.name === 'orderId')).toMatchObject({ filled: { by: 'card', value: ORDER } });
        // an operation of another class whose command designates the order, its method left to the reader
        const pay = pick(r.operations, 'Process payment for an order');
        expect(pay).toMatchObject({ owner: 'Payment', on: 'instance', outcome: 'accepted', arguments: { orderId: ORDER } });
        expect(pay.fields.find(f => f.name === 'method')).toMatchObject({ kind: 'enum', required: true });
        expect(pay.fields.find(f => f.name === 'method')!.enum!.members).toContain('creditCard');
        // a machine that does not admit it: refused on its state
        // the machine that refuses and the states the operation leaves from: what a reader words the refusal from
        expect(pick(r.operations, 'Ship a confirmed order')).toMatchObject({ outcome: 'rejected', rejection: { kind: 'not-in-state', state: 'draft', machine: 'OrderLifecycle', from: ['confirmed'] } });
        // the class's "new": tried with nothing given, what reads the reader's fields undecided
        const place = pick(r.operations, 'Place a new order', 'new');
        expect(place).toMatchObject({ outcome: 'accepted', undecided: ['customerMustBeActive'] });
        expect(place.fields.filter(f => f.required && !f.filled).map(f => f.name)).toEqual(['customerId', 'lines', 'shippingAddress']);
        expect(place.fields.find(f => f.name === 'commandId')).toMatchObject({ filled: { by: 'generated' } });
        expect(place.fields.find(f => f.name === 'customerId')).toMatchObject({ designates: 'Customer' });
    });

    it('once the payment is captured, the confirmation is accepted, with the transition it would take', () => {
        let g = given();
        g = applyCommand(model, g, { command: 'ProcessPayment', operation: 'Process payment for an order', arguments: { orderId: ORDER, method: 'creditCard' } }).generation;
        const payment = g.log!.at(-1)!.about!;
        // the payment's card offers its capture; the order's confirmation now offers it too
        expect(pick(operationsOn(model, g, payment).operations, 'Capture a payment')).toMatchObject({ outcome: 'accepted', effect: { transition: { machine: 'PaymentLifecycle', from: 'pending', to: 'captured' } } });
        // the pending payment is the failing atom's subject: the offered capture acts on it, nothing missing
        expect(pick(operationsOn(model, g, { $ref: 'Order', id: ORDER }).operations, 'Confirm an order after payment').offers).toEqual([{ precondition: 'paymentMustBeCaptured', operations: ['Capture a payment'], actions: [{ operation: 'Capture a payment', command: 'CapturePayment', about: payment, arguments: { paymentId: payment.id }, missing: [] }] }]);
        g = applyCommand(model, g, { command: 'CapturePayment', operation: 'Capture a payment', arguments: { paymentId: payment.id } }).generation;
        const confirm = pick(operationsOn(model, g, { $ref: 'Order', id: ORDER }).operations, 'Confirm an order after payment');
        expect(confirm).toMatchObject({ outcome: 'accepted', effect: { transition: { machine: 'OrderLifecycle', from: 'draft', to: 'confirmed' } } });
        expect(confirm.effect!.events!.map(e => e.name)).toEqual(['OrderConfirmed']);
        // invoked as offered, it is accepted
        const r = applyCommand(model, g, { command: confirm.command, operation: confirm.operation, arguments: confirm.arguments, ...(confirm.from ? { from: confirm.from } : {}) });
        expect(r.generation.log!.at(-1)).toMatchObject({ outcome: 'accepted', transition: { from: 'draft', to: 'confirmed' } });
    });

    it('lists each operation once, with the report of what stands in for it', () => {
        const ops = operationsOn(model, given(), { $ref: 'Order', id: ORDER }).operations;
        const keys = ops.map(o => `${o.on} ${o.owner}.${o.operation}`);
        expect(new Set(keys).size).toBe(keys.length);
        expect(pick(ops, 'Notify customer of delivery').report).toMatchObject({ class: 'with a stub', codes: expect.arrayContaining(['OPS-S01']) });
    });
});

describe('the steps a reader adds are marked with their origin (GENERATION-METAMODEL.md, Who added a step)', () => {
    it('invocation, agenda, injection, edit; the recipe left unmarked; reproducibility read from the marks', async () => {
        const { inject, next, applyEdit } = await import('../src/interpreter/index.js');
        const { canProduceAgain } = await import('../src/edits/replay.js');
        let g = given();
        g = applyCommand(model, g, { command: 'ProcessPayment', operation: 'Process payment for an order', arguments: { orderId: ORDER, method: 'creditCard' } }).generation;
        const payment = g.log!.at(-1)!.about!;
        g = applyCommand(model, g, { command: 'CapturePayment', operation: 'Capture a payment', arguments: { paymentId: payment.id } }).generation;
        g = applyCommand(model, g, { command: 'ConfirmOrder', operation: 'Confirm an order after payment', arguments: { orderId: ORDER } }).generation;
        g = next(model, g).generation; // the reaction's NotifyOrderConfirmation
        g = inject(model, g, { event: 'PaymentFailed', payload: { paymentId: payment.id, orderId: ORDER, reason: 'declined', failedAt: '2026-03-02T09:00:00Z' } }).generation;
        g = applyEdit(model, g, { op: 'set', target: { $ref: 'Order', id: ORDER }, path: 'estimatedDelivery', value: '2026-03-09' } as never).generation;
        expect(g.log!.map(s => `${s.kind}:${s.origin}`)).toEqual(['command:invocation', 'command:invocation', 'command:invocation', 'command:agenda', 'event:injection', 'edit:edit']);
        // a generation a reader extended is not produced again from its recipe: it is replayed
        expect(canProduceAgain({ ...g, stubs: undefined, recipe: { ...g.recipe!, tool: 'specy-synthy' } })).toMatch(/step 1 \(invocation "Process payment for an order"\) was added by a reader/);
    });
});

/**
 * Collections an operation reads or writes. A foreach over a box's labels (test/fixtures/boxes, app-generation's
 * fictional repro): a box the interpreter opened holds no label yet, and sealing it runs the loop over nothing.
 * An owned collection of values (`references { lines : OrderLine 1..N }` with OrderLine a value type): the orders
 * example before M3 (test/fixtures/orders-values). An operation that assigns it from its command (`lines =
 * placeOrder.lines`) holds the command's values, each a plain object of OrderLine's members.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { valueLinesDomain } from './helpers.js';
import type { DomainModel } from '../src/domain/model.js';
import { applyCommand } from '../src/interpreter/index.js';
import type { Generation } from '../src/emit/generation.js';

const model = valueLinesDomain();
const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const PRODUCT = '00000000-0000-4000-8000-0000000000a1';

describe('an owned collection of values', () => {
    it('assigned from the command, holds its values', () => {
        const g = {
            $schema: 'https://specy.ai/schemas/generation/1.json',
            name: 'values',
            kind: 'story',
            synthetic: true,
            createdAt: '2026-03-02T09:00:00Z',
            model: {},
            recipe: { tool: 'synthesis', version: '0', seed: '1', asOf: '2026-03-02T09:00:00Z' },
            individuals: [
                { $entity: 'Customer', $id: CUSTOMER, id: CUSTOMER, name: 'Customer One', email: { value: 'one@example.test' }, status: 'active', createdAt: '2026-01-05T10:00:00Z' },
                { $entity: 'Product', $id: PRODUCT, id: PRODUCT, name: 'Lamp', price: { amount: 10, currency: 'EUR' }, available: true, stockQuantity: 5 },
            ],
            log: [],
        } as unknown as Generation;
        const lines = [{ productId: PRODUCT, quantity: 2, productPrice: { amount: 10, currency: 'EUR' }, total: { amount: 20, currency: 'EUR' } }];
        const r = applyCommand(model, g, { command: 'PlaceOrder', arguments: { customerId: CUSTOMER, lines, shippingAddress: { street: '1 Main St', city: 'Town', zipCode: '00001', country: 'FR' } }, at: '2026-03-02T09:00:00Z' });
        const step = r.generation.log?.at(-1);
        expect(step?.outcome, JSON.stringify(step?.rejection)).toBe('accepted');
        const order = (r.generation.individuals ?? []).find(i => i.$entity === 'Order') as Record<string, unknown> | undefined;
        expect(order?.lines).toEqual(lines);
    });
});

describe('a foreach over a collection', () => {
    const boxes = JSON.parse(readFileSync(resolve(import.meta.dirname, 'fixtures/boxes/boxes.domain.json'), 'utf8')) as DomainModel;
    const empty = { $schema: 'https://specy.ai/schemas/generation/1.json', name: 'boxes', kind: 'story', synthetic: true, createdAt: '2026-01-01T00:00:00Z', model: {}, recipe: { tool: 'synthesis', version: '0', seed: '1', asOf: '2026-01-10T00:00:00Z' }, individuals: [], log: [] } as unknown as Generation;
    const box = (g: Generation, name: string) => (g.individuals ?? []).find(i => i.$entity === 'Box' && (i as Record<string, unknown>).name === name)!;

    it('runs over nothing on a box the interpreter opened with no label: sealing it is accepted (R3.7)', () => {
        let g = applyCommand(boxes, empty, { command: 'OpenBox', arguments: { name: 'empty' }, at: '2026-01-02T00:00:00Z' }).generation;
        g = applyCommand(boxes, g, { command: 'SealBox', arguments: { boxId: box(g, 'empty').$id }, at: '2026-01-03T00:00:00Z' }).generation;
        const step = g.log?.at(-1);
        expect(step?.outcome, JSON.stringify(step?.rejection)).toBe('accepted');
        expect((box(g, 'empty') as Record<string, unknown>).status).toBe('sealed');
    });

    it('runs once per label on a box that has some', () => {
        let g = applyCommand(boxes, empty, { command: 'OpenBox', arguments: { name: 'labelled' }, at: '2026-01-04T00:00:00Z' }).generation;
        g = applyCommand(boxes, g, { command: 'StickLabel', arguments: { boxId: box(g, 'labelled').$id, text: 'fragile' }, at: '2026-01-05T00:00:00Z' }).generation;
        g = applyCommand(boxes, g, { command: 'SealBox', arguments: { boxId: box(g, 'labelled').$id }, at: '2026-01-06T00:00:00Z' }).generation;
        expect(g.log?.at(-1)?.outcome).toBe('accepted');
        const labels = ((box(g, 'labelled') as Record<string, unknown>).labels as Record<string, unknown>[] | undefined) ?? [];
        expect(labels.map(l => l.checked)).toEqual([true]);
    });
});

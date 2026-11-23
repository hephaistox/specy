/**
 * Rows read back as individuals (src/emit/objects.ts): `toObject` folds a flat
 * row along the columns' paths, `individual` assembles one instance across the
 * tables. Both are what the Specy app's object-diagram converter reads, so the
 * shape is pinned here on the orders example.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { generate } from '../src/engine/generate.js';
import { DomainIndex } from '../src/domain/index.js';
import type { Dataset, Table } from '../src/emit/dataset.js';
import { fromJsonRows, toJsonRows } from '../src/emit/json.js';
import { individual, toObject, toObjects, type Individual, type Stub } from '../src/emit/objects.js';
import { cents, ordersDomain, ordersScenario, valueLinesDomain } from './helpers.js';

let ds: Dataset;
let index: DomainIndex;
const table = (name: string): Table => ds.tables.find(t => t.name === name)!;
type Obj = Record<string, unknown>;

/** The value at a path inside an un-flattened object; null once an ancestor collapsed to null. */
function at(o: unknown, path: string[]): unknown {
    let v: unknown = o;
    for (const k of path) {
        if (v === null || v === undefined) return null;
        v = (v as Obj)[k];
    }
    return v === undefined ? null : v;
}

// the orders example before M3 (test/fixtures/orders-values): its lines a collection of values `per` the order, in
// `position` order, which these tests are about; the orders example's child entities come at the end
describe('toObject / toObjects', () => {
    beforeAll(() => {
        const domain = valueLinesDomain();
        index = new DomainIndex(domain);
        ds = generate(index, ordersScenario());
    });

    it('round-trips every cell of every table through the column paths', () => {
        const mismatches: string[] = [];
        for (const t of ds.tables) {
            const objects = toObjects(t);
            const json = toJsonRows(t);
            expect(objects.length).toBe(json.length);
            objects.forEach((o, i) => {
                for (const c of t.columns) {
                    const a = JSON.stringify(at(o, c.path));
                    const b = JSON.stringify(json[i][c.name]);
                    if (a !== b) mismatches.push(`${t.name}[${i}].${c.name}: ${a} ≠ ${b}`);
                }
            });
            // and back: flattening the objects gives rows a JSON table file reads identically
            const flat = objects.map(o => Object.fromEntries(t.columns.map(c => [c.name, at(o, c.path)])));
            expect(fromJsonRows(t.columns, flat)).toEqual(fromJsonRows(t.columns, json));
        }
        expect(mismatches).toEqual([]);
    });

    it('makes value types nested objects again', () => {
        for (const o of toObjects(table('Order'))) {
            const money = o.totalAmount as Obj;
            expect(Object.keys(money)).toEqual(['amount', 'currency']);
            expect(typeof money.amount).toBe('number');
            expect(money.currency).toBe('EUR');
            expect(Object.keys(o.shippingAddress as Obj)).toEqual(['street', 'city', 'zipCode', 'country']);
        }
        for (const l of toObjects(table('OrderLine'))) {
            expect(Object.keys(l.productPrice as Obj)).toEqual(['amount', 'currency']);
            expect(cents((l.total as Obj).amount)).toBe(cents((l.productPrice as Obj).amount) * Number(l.quantity));
        }
        for (const c of toObjects(table('Customer'))) expect(Object.keys(c.email as Obj)).toEqual(['value']);
    });

    it('gives null for an absent optional value, not an object of nulls', () => {
        const t = table('Customer');
        const absent = t.rows.filter(r => r.shippingAddress_street === null);
        const present = t.rows.filter(r => r.shippingAddress_street !== null);
        expect(absent.length).toBeGreaterThan(0);
        expect(present.length).toBeGreaterThan(0);
        for (const r of absent) expect(toObject(t, r).shippingAddress).toBeNull();
        for (const r of present) expect(Object.keys(toObject(t, r).shippingAddress as Obj)).toEqual(['street', 'city', 'zipCode', 'country']);
    });

    it('keeps identity, foreign key, state, clock and position columns as plain members, and dates as text', () => {
        const order = toObject(table('Order'), table('Order').rows[0]);
        expect(order.id).toBe(table('Order').rows[0].id);
        expect(order.customer_id).toBe(table('Order').rows[0].customer_id);
        expect(typeof order.status).toBe('string');
        expect(order.placedAt).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/);
        const line = toObject(table('OrderLine'), table('OrderLine').rows[0]);
        expect(line.order_id).toBe(table('OrderLine').rows[0].order_id);
        expect(line.position).toBe(1);
        const step = toObject(table('synthy_transitions'), table('synthy_transitions').rows[0]);
        expect(Object.keys(step)).toEqual(['entity', 'entity_id', 'machine', 'from_state', 'to_state', 'on_label', 'at']);
    });

    it('leaves json cells alone', () => {
        const tagged = toObjects(table('Product')).filter(p => p.tags !== null);
        expect(tagged.length).toBeGreaterThan(0);
        for (const p of tagged) expect(Array.isArray(p.tags)).toBe(true);
    });
});

describe('individual', () => {
    let order: Obj;
    let one: Individual;

    beforeAll(() => {
        order = table('Order').rows.find(r => r.status === 'delivered')!;
        one = individual(ds, 'Order', order.id as string, { index })!;
    });

    it('names the instance and carries its own slots un-flattened', () => {
        expect(one.$entity).toBe('Order');
        expect(one.$id).toBe(order.id);
        expect(one.status).toBe('delivered');
        expect((one.totalAmount as Obj).currency).toBe('EUR');
        expect(Object.keys(one).slice(0, 2)).toEqual(['$entity', '$id']);
        expect(one).not.toHaveProperty('customer_id');
    });

    it('embeds the owned collection in position order, without the owner key, and its sum is the rollup', () => {
        const lines = one.lines as Individual[];
        expect(Array.isArray(lines)).toBe(true);
        expect(lines.length).toBeGreaterThanOrEqual(1);
        expect(lines.map(l => l.position)).toEqual(lines.map((_, i) => i + 1));
        for (const l of lines) {
            expect(l.$entity).toBe('OrderLine');
            expect(l).not.toHaveProperty('order_id');
            expect(l).not.toHaveProperty('order');
            expect(typeof (l.total as Obj).amount).toBe('number');
        }
        expect(lines.reduce((s, l) => s + cents((l.total as Obj).amount), 0)).toBe(cents((one.totalAmount as Obj).amount));
        expect(one).not.toHaveProperty('OrderLine');
    });

    it('names the collection after the child entity when no DomainIndex is passed', () => {
        const bare = individual(ds, 'Order', order.id as string)!;
        expect(bare).not.toHaveProperty('lines');
        expect((bare.OrderLine as Individual[]).length).toBe((one.lines as Individual[]).length);
    });

    it('embeds what the row points at within depth, and stubs beyond', () => {
        const customer = one.customer as Individual;
        expect(customer.$entity).toBe('Customer');
        expect(customer.$id).toBe(order.customer_id);
        expect(typeof customer.name).toBe('string');
        expect(customer).not.toHaveProperty('$referencedBy'); // depth exhausted there
        const shallow = individual(ds, 'Order', order.id as string, { index, depth: 0 })!;
        expect(shallow.customer).toEqual({ $ref: 'Customer', id: order.customer_id });
        expect(shallow).not.toHaveProperty('$referencedBy');
        expect((shallow.lines as Individual[]).length).toBe((one.lines as Individual[]).length); // owned, whatever the depth
        expect(shallow.$history).toEqual(one.$history);
    });

    it('lists the rows that point at it under $referencedBy, their back reference a stub', () => {
        const payments = one.$referencedBy!.Payment as Individual[];
        expect(Object.keys(one.$referencedBy!)).toEqual(['Payment']);
        expect(payments.length).toBe(1);
        expect(payments[0].$entity).toBe('Payment');
        expect(payments[0].order).toEqual({ $ref: 'Order', id: order.id });
        expect(cents((payments[0].amount as Obj).amount)).toBe(cents((one.totalAmount as Obj).amount));
        expect(payments[0].$history!.at(-1)!.to).toBe(payments[0].status);
    });

    it('carries the walk as $history, ordered, ending in the state the row carries', () => {
        const h = one.$history!;
        expect(h[0]).toMatchObject({ machine: 'OrderLifecycle', from: '[*]', to: 'draft', on: 'Place a new order' });
        expect(h.at(-1)!.to).toBe(order.status);
        expect(h.map(s => s.to)).toEqual(['draft', 'confirmed', 'shipped', 'delivered']);
        for (let i = 1; i < h.length; i++) expect(h[i].at >= h[i - 1].at).toBe(true);
        expect(individual(ds, 'Customer', order.customer_id as string)).not.toHaveProperty('$history'); // no machine
    });

    it('never unrolls a cycle: an ancestor on the path is a stub at any depth', () => {
        const deep = individual(ds, 'Order', order.id as string, { index, depth: 2 })!;
        const customer = deep.customer as Individual;
        const back = customer.$referencedBy!.Order as (Individual | Stub)[];
        const stubs = back.filter(o => '$ref' in o) as Stub[];
        expect(stubs).toEqual([{ $ref: 'Order', id: order.id }]);
        for (const o of back.filter(o => !('$ref' in o)) as Individual[]) expect(o.$entity).toBe('Order');
        const payment = (deep.$referencedBy!.Payment as Individual[])[0];
        expect(payment.order).toEqual({ $ref: 'Order', id: order.id });
    });

    it('starts from any entity, and is undefined for an unknown entity, row or log table', () => {
        const pay = table('Payment').rows[0];
        const p = individual(ds, 'Payment', pay.id as string, { index })!;
        const o = p.order as Individual;
        expect(o.$entity).toBe('Order');
        expect(o.$id).toBe(pay.order_id);
        expect((o.lines as Individual[]).length).toBeGreaterThan(0);
        expect(o.$history!.at(-1)!.to).toBe(o.status);
        expect(o).not.toHaveProperty('$referencedBy');
        expect(individual(ds, 'Order', 'no-such-id')).toBeUndefined();
        expect(individual(ds, 'Nope', pay.id as string)).toBeUndefined();
        expect(individual(ds, 'synthy_events', pay.id as string)).toBeUndefined();
    });
});

describe('individual, with child entities (the orders example after M3)', () => {
    it("embeds an aggregate's child entities as individuals inside their owner, without the owner key, its other references as references", () => {
        const domain = ordersDomain();
        const idx = new DomainIndex(domain);
        const data = generate(idx, ordersScenario());
        const order = data.tables.find(t => t.name === 'Order')!.rows.find(r => r.status === 'delivered')!;
        const one = individual(data, 'Order', order.id as string, { index: idx })!;
        const lines = one.lines as Individual[];
        expect(lines.length).toBeGreaterThanOrEqual(1);
        for (const l of lines) {
            expect(l).toMatchObject({ $entity: 'OrderLine', $id: expect.any(String) });
            expect(l).not.toHaveProperty('order_id');
            expect((l.product as Individual).$entity ?? (l.product as Stub).$ref).toBe('Product');
        }
        // a child entity is owned, not a row that points at its owner
        expect(Object.keys(one.$referencedBy ?? {})).not.toContain('OrderLine');
        expect(lines.reduce((sum, l) => sum + cents((l.total as Obj).amount), 0)).toBe(cents((one.totalAmount as Obj).amount));
    });
});

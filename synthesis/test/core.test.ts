/**
 * The semantic core shared by the generator and the interpreter (src/core/expr.ts): one evaluator of the model's
 * expressions. The generator reads its rows through it (src/engine/world.ts): what it derives, the payloads of the
 * events its walks and reactions raise, the guards of reactions and of recurring events, what a walk's assignment
 * stores when it is more than a literal or `now()`. Its rejected commands are probes (GENERATION-METAMODEL.md,
 * Probes). The examples' outputs are pinned in test/outputs.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { generate } from '../src/engine/generate.js';
import { parseScenario } from '../src/scenario/load.js';
import { allIndividuals, toGeneration, type Generation } from '../src/emit/generation.js';
import { parseExpr } from '../src/domain/expr.js';
import { DomainIndex } from '../src/domain/index.js';
import type { DomainModel } from '../src/domain/model.js';
import { evaluateIn } from '../src/engine/world.js';
import { replay } from '../src/interpreter/index.js';

const root = resolve(import.meta.dirname, '..');
const read = (f: string) => JSON.parse(readFileSync(resolve(root, f), 'utf8')) as unknown;
const CREATED = '2026-11-22T09:00:00Z';

const teaching = () => {
    const d = read('examples/orders/orders.domain.json') as DomainModel;
    return { d, g: toGeneration(generate(d, parseScenario(read('examples/orders/teaching.synth.json'))), d, { createdAt: CREATED }) };
};

describe("the generator's rejected commands are probes", () => {
    it('a refused step marked probe: true, its rejection a precondition, no error event, nothing caused by it', () => {
        const { g } = teaching();
        const refused = g.log!.filter(s => s.outcome === 'rejected');
        expect(refused.length).toBeGreaterThan(0);
        for (const s of refused) {
            expect(s).toMatchObject({ kind: 'command', probe: true, rejection: { kind: 'precondition' } });
            expect(s.rejection).not.toHaveProperty('errorEvent');
            for (const k of ['events', 'changes', 'created', 'removed', 'transition']) expect(s).not.toHaveProperty(k);
        }
        const probes = new Set(refused.map(s => s.step));
        expect(g.log!.some(s => s.causedBy && probes.has(s.causedBy.step))).toBe(false);
    });
});

// some cases generate the orders example and replay its whole log (about 30 s alone): a timeout of five minutes,
// so that a loaded machine slows them without failing them
describe('what the generator evaluates, it evaluates with the core', { timeout: 300_000 }, () => {
    it("a walk's payloads read through references and owned collections (`Order.lines`, `Payment.order.id`)", () => {
        const { g } = teaching();
        const events = g.log!.flatMap(s => s.events ?? []);
        const cancelled = events.find(e => e.name === 'OrderCancelled')!;
        const order = g.individuals!.find(i => i.$entity === 'Order' && i.$id === cancelled.payload!.orderId) as Generation['individuals'] extends (infer T)[] | undefined ? T & { lines: unknown[] } : never;
        // the lines are the order's child entities (OrderLine after M3): the payload holds them by identity
        expect(cancelled.payload!.lines).toEqual((order.lines as { $id: unknown }[]).map(l => l.$id));
        const refunded = events.find(e => e.name === 'PaymentRefunded')!;
        const payment = allIndividuals(g).map(x => x.individual).find(i => i.$entity === 'Payment' && i.$id === refunded.payload!.paymentId)!;
        expect(refunded.payload!.orderId).toBe((payment.order as { id: unknown }).id);
    });

    it('a recurring event about an entity is raised once per instance whose guard holds (R7.4), at each tick', () => {
        const d = read('test/fixtures/shop/shop.domain.json') as DomainModel;
        const ev = new DomainIndex(d).events.get('NightlyCount')! as unknown as Record<string, unknown>;
        ev.about = 'Product';
        ev.guard = { left: { path: 'stock' }, op: '>', right: { kind: 'number', value: '100' } };
        const g = toGeneration(generate(d, parseScenario(read('test/fixtures/shop/story.synth.json'))), d, { createdAt: CREATED });
        const counts = g.log!.filter(s => s.kind === 'event' && s.events?.some(e => e.name === 'NightlyCount'));
        expect(counts.length).toBeGreaterThan(0);
        const products = new Map(g.individuals!.filter(i => i.$entity === 'Product').map(p => [p.$id, p]));
        for (const s of counts) {
            const p = products.get(s.about!.id)!;
            expect(s.about!.$ref).toBe('Product');
            expect(p.stock as number).toBeGreaterThan(100);
        }
        // once per instance at a tick
        const byTick = new Map<string, unknown[]>();
        for (const s of counts) byTick.set(s.at, [...(byTick.get(s.at) ?? []), s.about!.id]);
        for (const ids of byTick.values()) expect(new Set(ids).size).toBe(ids.length);
        expect([...byTick.values()].some(ids => ids.length > 1)).toBe(true);
    });

    it("reads a recurring event's guard on the instance as it stands at the tick, not as it ends (R7.5)", () => {
        const d = read('examples/orders/orders.domain.json') as DomainModel & { modules: { definitions: { events: unknown[] } }[] };
        // a daily reminder about each order while it is confirmed: raised for an order in its confirmed days only
        d.modules[0].definitions.events.push({ kind: 'temporal-event', name: 'ConfirmedOrderReminderDue', about: 'Order', anchor: { kind: 'recurring', schedule: '0 9 * * *' }, guard: { left: { path: 'status' }, op: '=', right: { path: 'confirmed' } }, fields: [{ name: 'orderId', type: 'uuid' }] });
        const g = toGeneration(generate(d, parseScenario(read('examples/orders/orders.synth.json'))), d, { createdAt: CREATED });
        const states = new Map<unknown, { at: string; to: string }[]>();
        for (const st of g.log!) if (st.about?.$ref === 'Order' && st.transition) states.set(st.about.id, [...(states.get(st.about.id) ?? []), { at: st.at, to: st.transition.to }]);
        const stateAt = (id: unknown, at: string) => (states.get(id) ?? []).filter(t => t.at < at).at(-1)?.to;
        const reminders = g.log!.filter(st => st.kind === 'event' && st.events?.some(e => e.name === 'ConfirmedOrderReminderDue'));
        expect(reminders.length).toBeGreaterThan(0);
        for (const st of reminders) expect(stateAt(st.about!.id, st.at)).toBe('confirmed');
        // an order confirmed, then shipped: reminded while confirmed, no longer after
        const moved = [...states].find(([id, ts]) => ts.some(t => t.to === 'shipped') && reminders.some(r => r.about!.id === id));
        expect(moved).toBeDefined();
        const shippedAt = moved![1].find(t => t.to === 'shipped')!.at;
        expect(reminders.filter(r => r.about!.id === moved![0]).every(r => r.at <= shippedAt)).toBe(true);
    });

    it("starts a field a step increments from its declared default, as the interpreter's creation does", () => {
        // an order's revision, 1 when placed, one more when shipped: the walk reads the default, not the row's drawn value
        const d = read('examples/orders/orders.domain.json') as DomainModel & { modules: { definitions: { aggregates: { fields: unknown[]; operations: { name: string; detail: unknown[] }[] }[] } }[] };
        const order = d.modules[0].definitions.aggregates[0];
        order.fields.push({ name: 'revision', type: 'int', constraints: ['default(1)'] });
        order.operations.find(o => o.name === 'Ship a confirmed order')!.detail.push({ kind: 'sets', type: 'Order', assignments: [{ field: 'revision', value: { left: { path: 'revision' }, op: '+', right: { kind: 'number', value: '1' } } }] });
        const g = toGeneration(generate(d, parseScenario(read('examples/orders/orders.synth.json'))), d, { createdAt: CREATED });
        const shipped = g.log!.filter(st => st.operation === 'Ship a confirmed order');
        expect(shipped.length).toBeGreaterThan(0);
        for (const st of shipped) expect(st.changes!.find(c => c.path === 'revision')).toMatchObject({ from: 1, to: 2 });
        const ids = new Set(shipped.map(st => st.about!.id));
        for (const o of g.individuals!.filter(i => i.$entity === 'Order')) expect(o.revision, String(o.$id)).toBe(ids.has(o.$id) ? 2 : 1);
        expect((replay(d, g).messages ?? []).filter(m => /revision/.test(m.message)).map(m => m.message)).toEqual([]);
    });

    it('reads durations on the calendar: business days skip the weekend, months end at the month’s end', () => {
        const d = read('test/fixtures/shop/shop.domain.json') as DomainModel;
        const index = new DomainIndex(d);
        const product = index.entities.get('Product')!;
        const at = (e: unknown, now: string) => evaluateIn(index, parseExpr(e), product, {}, new Date(now));
        const now = { kind: 'call', path: { path: 'now' }, args: { args: [] } };
        const plus = (amount: string, unit: string) => ({ left: now, op: '+', right: { kind: 'duration', amount, unit } });
        // a Friday plus two business days is the Tuesday after
        expect((at(plus('2', 'businessDays'), '2026-11-20T10:00:00Z') as Date).toISOString()).toBe('2026-11-24T10:00:00.000Z');
        // January 31st plus a month is February's last day
        expect((at(plus('1', 'months'), '2026-01-31T10:00:00Z') as Date).toISOString()).toBe('2026-02-28T10:00:00.000Z');
        // a bare name that names nothing is never a text: not read
        expect(at({ path: 'somethingNobodyDeclared' }, '2026-01-01T00:00:00Z')).toBeUndefined();
        // a quoted text the parsed form writes as a path is read as a text when no name is spelled so (R1.2)
        expect(at({ path: 'Your order has been confirmed' }, '2026-01-01T00:00:00Z')).toBe('Your order has been confirmed');
        // `x = null` is a null test; a number never equals a text
        expect(evaluateIn(index, parseExpr({ left: { path: 'stock' }, op: '=', right: { path: 'null' } }), product, { stock: null }, new Date())).toBe(true);
        expect(evaluateIn(index, parseExpr({ left: { path: 'stock' }, op: '=', right: { kind: 'string', value: '3' } }), product, { stock: 3 }, new Date())).toBeUndefined();
    });
});

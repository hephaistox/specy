import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check } from '../src/check/index.js';
import { starterScenario } from '../src/scenario/starter.js';
import { ordersDomain, ordersScenario, clone } from './helpers.js';
import type { CurveOutcome, MixOutcome, ShareOutcome } from '../src/scenario/model.js';

const codes = (r: ReturnType<typeof check>) => r.conflicts.filter(c => c.severity === 'error').map(c => c.code);

describe('check', () => {
    it('accepts the orders example', () => {
        const r = check(ordersDomain(), ordersScenario());
        expect(r.ok).toBe(true);
        const order = r.summary!.order;
        const before = (a: string, b: string) => expect(order.indexOf(a)).toBeLessThan(order.indexOf(b));
        before('Customer', 'Order');
        before('Order', 'OrderLine');
        before('Order', 'Payment');
        before('Product', 'OrderLine');
        expect(order.length).toBe(5);
        expect(r.summary?.entities.find(e => e.name === 'Order')?.clock).toBe('placedAt');
        expect(r.summary?.entities.find(e => e.name === 'Payment')?.clock).toBe('processedAt');
    });

    it('refuses an unknown entity with the known ones in the remedy', () => {
        const s = ordersScenario();
        s.populations.push({ entity: 'Invoice', count: 3 });
        const r = check(ordersDomain(), s);
        expect(codes(r)).toContain('SYN-E001');
        expect(r.conflicts[0].remedy).toContain('Order');
    });

    it('refuses shares that do not sum to one, showing the arithmetic', () => {
        const s = ordersScenario();
        const share = s.outcomes!.find(o => o.kind === 'share') as ShareOutcome;
        share.values = { creditCard: 0.6, paypal: 0.6 };
        const r = check(ordersDomain(), s);
        expect(codes(r)).toContain('SYN-E007');
        expect(r.conflicts.find(c => c.code === 'SYN-E007')?.arithmetic).toContain('1.2');
    });

    it('refuses a curve the domain bounds make impossible', () => {
        const s = ordersScenario();
        const curve = s.outcomes!.find(o => o.kind === 'curve') as CurveOutcome;
        // minimumOrderAmount says every order is at least 1; 200 rows cannot sum to 100.
        curve.values['2025-01'] = 100;
        curve.counts = { '2025-01': 200, '2025-02': 200, '2025-03': 200, '2025-04': 200, '2025-05': 200, '2025-06': 200 };
        const r = check(ordersDomain(), s);
        const e = r.conflicts.find(c => c.code === 'SYN-E011');
        expect(e).toBeDefined();
        expect(e!.declarations.some(d => d.includes('minimumOrderAmount'))).toBe(true);
        expect(e!.remedy).toBeDefined();
    });

    it('refuses an unreachable or unknown state in a mix', () => {
        const s = ordersScenario();
        const mix = s.outcomes!.find(o => o.kind === 'mix') as MixOutcome;
        mix.values = { delivered: 0.5, returned: 0.5 };
        expect(codes(check(ordersDomain(), s))).toContain('SYN-E008');
    });

    it('refuses a child population whose parent is missing, and a mandatory collection with no child', () => {
        const s1 = ordersScenario();
        s1.populations = s1.populations.filter(p => p.entity !== 'Order');
        s1.outcomes = [];
        expect(codes(check(ordersDomain(), s1))).toContain('SYN-E003');

        const s2 = ordersScenario();
        s2.populations = s2.populations.filter(p => p.entity !== 'OrderLine');
        s2.outcomes = s2.outcomes!.filter(o => o.kind !== 'rollup');
        const r2 = check(ordersDomain(), s2);
        expect(codes(r2)).toContain('SYN-E003');
        expect(r2.conflicts.find(c => c.code === 'SYN-E003')?.remedy).toContain('OrderLine');
    });

    it('enforces cross-entity preconditions on joint walks, and warns about what it cannot enforce rather than failing', () => {
        const r = check(ordersDomain(), clone(ordersScenario()));
        expect(r.ok).toBe(true);
        expect(r.conflicts.some(c => c.code === 'SYN-W007')).toBe(false);
        const rides = JSON.parse(readFileSync(resolve(import.meta.dirname, 'fixtures/domains/ride-management.domain.json'), 'utf8'));
        const rr = check(rides, starterScenario(rides, { until: new Date(Date.UTC(2025, 6, 1)) }));
        expect(rr.ok).toBe(true);
        expect(rr.conflicts.find(c => c.code === 'SYN-W007')?.message).toContain('estimatedDriverArrivalTime');
    });
});

describe('parser pin', () => {
    it('refuses domain JSON from an unknown or older parser with SYN-E021 and no plan', () => {
        const { parser, ...bare } = ordersDomain();
        expect(parser?.name).toBe('specy-domain');
        const none = check(bare as never, ordersScenario());
        expect(codes(none)).toEqual(['SYN-E021']);
        expect(none.summary).toBeUndefined();
        const old = check({ ...ordersDomain(), parser: { name: 'specy-domain', version: '1.0.0' } }, ordersScenario());
        expect(codes(old)).toEqual(['SYN-E021']);
        expect(old.conflicts[0].remedy).toContain('1.1.0');
        expect(check(ordersDomain(), ordersScenario()).ok).toBe(true);
    });
});

describe('the scenario document', () => {
    it('reads a date-time without offset as UTC, whatever the machine zone', () => {
        const s = { ...ordersScenario(), horizon: { from: '2025-01-01T00:00', to: '2025-07-01T00:00' }, asOf: '2025-06-30T12:00' };
        const r = check(ordersDomain(), s);
        expect(r.ok).toBe(true);
        expect(r.summary!.horizon).toEqual({ from: '2025-01-01T00:00:00.000Z', to: '2025-07-01T00:00:00.000Z' });
        expect(r.summary!.asOf).toBe('2025-06-30T12:00:00.000Z');
    });

    it('warns when $schema names a format version this synthy does not read (SYN-W010)', () => {
        const codes = (schema: string) => check(ordersDomain(), { ...ordersScenario(), $schema: schema }).conflicts.map(c => c.code);
        expect(codes('https://specy.ai/schemas/synth-scenario/2.json')).toContain('SYN-W010');
        expect(codes('https://example.com/other.json')).toContain('SYN-W010');
        expect(codes('https://specy.ai/schemas/synth-scenario/1.json')).not.toContain('SYN-W010');
        expect(codes('../../schema/synth-scenario.schema.json')).not.toContain('SYN-W010');
    });
});

/**
 * Invariants: repaired on each row, enforced on every child, checked when the
 * generator cannot make them hold, reported when synthy cannot read them.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check } from '../src/check/index.js';
import { generate } from '../src/engine/generate.js';
import { certify } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import type { SqlEngine } from '../src/verify/sql-engine.js';
import type { Dataset } from '../src/emit/dataset.js';
import type { DomainModel } from '../src/domain/model.js';
import { starterScenario } from '../src/scenario/starter.js';
import { ordersDomain, ordersScenario, clone, cloneDataset } from './helpers.js';

type Row = Record<string, unknown>;
const table = (ds: Dataset, name: string) => ds.tables.find(t => t.name === name)!.rows as Row[];
const fixture = (name: string) => JSON.parse(readFileSync(resolve(import.meta.dirname, `fixtures/domains/${name}.domain.json`), 'utf8')) as DomainModel;
const starter = (d: DomainModel) => starterScenario(d, { until: new Date(Date.UTC(2025, 6, 1)) });

describe('invariants', () => {
    let engine: SqlEngine;
    beforeAll(async () => {
        engine = await createNodeEngine();
    });
    afterAll(async () => {
        await engine.close();
    });

    it('repairs state invariants on the rows that end in that state', () => {
        const d = fixture('geolocation-routing');
        const ds = generate(d, starter(d));
        for (const z of table(ds, 'SurgeZone')) {
            if (z.status === 'inactive') expect(z.currentMultiplier_value ?? null).toBeNull();
            if (z.status === 'active') expect(z.currentMultiplier_value).not.toBeNull();
        }
        const rides = generate(fixture('ride-management'), starter(fixture('ride-management')));
        const completed = table(rides, 'Ride').filter(r => r.status === 'completed');
        expect(completed.length).toBeGreaterThan(0);
        expect(completed.every(r => r.finalFare_surgeMultiplier !== null && r.finalFare_surgeMultiplier !== undefined)).toBe(true);
    });

    it('enforces `every x in children { body }` on each child, and its question fails on a child that breaks it', async () => {
        const d = fixture('all-constructs');
        const ds = generate(d, starter(d));
        expect(table(ds, 'OrderLine').every(l => (l.qty as number) > 0)).toBe(true);
        const cert = await certify(ds, engine);
        const q = cert.hard.find(r => r.description.includes('everyLinePositive'))!;
        expect(q.passed).toBe(true);
        expect(cert.advisory.some(r => r.description.includes('someLineIsBillable'))).toBe(true);

        const broken = cloneDataset(ds);
        table(broken, 'OrderLine')[0].qty = 0;
        const bad = await certify(broken, engine);
        expect(bad.hard.find(r => r.description.includes('everyLinePositive'))!.passed).toBe(false);
    });

    it('repairs an invariant reading a referenced row by changing only its own fields', () => {
        const s = clone(ordersScenario());
        s.outcomes = s.outcomes!.filter(o => o.kind !== 'share');
        const ds = generate(ordersDomain(), s);
        const total = new Map(table(ds, 'Order').map(o => [String(o.id), o.totalAmount_amount as number]));
        const transfers = table(ds, 'Payment').filter(p => p.method === 'bankTransfer');
        expect(transfers.length).toBeGreaterThan(0);
        expect(transfers.every(p => total.get(String(p.order_id))! >= 50)).toBe(true);
    });

    it('reads a missing value as unknown, as a SQL CHECK does', async () => {
        const d = fixture('business-loan');
        // daysPastDue (int default(0), set by the walk) holds its default until a step sets it: blank it on some
        // loans, so that the rule meets a missing value
        const ds = cloneDataset(generate(d, starter(d)));
        const loans = table(ds, 'Loan');
        expect(loans.every(l => l.daysPastDue !== null)).toBe(true);
        for (const l of loans.slice(0, 10)) l.daysPastDue = null;
        const cert = await certify(ds, engine);
        const q = cert.hard.find(r => r.description.includes('defaultThresholdRule'))!;
        expect(q.sql).toContain('daysPastDue');
        expect(q.passed).toBe(true);
    });

    it('reports what it cannot read, and what it only checks', () => {
        // since M3, productMustBeAvailable reads `every line in lines { line.product.available = true }`: readable;
        // a rule that calls a function the model does not declare is not
        const d = ordersDomain();
        const customer = (function find(o: unknown): { invariants?: unknown[] } | undefined {
            if (!o || typeof o !== 'object') return undefined;
            const x = o as { name?: string; kind?: string };
            if (x.kind === 'entity' && x.name === 'Customer') return x;
            for (const v of Object.values(o)) {
                const hit = find(v);
                if (hit) return hit;
            }
            return undefined;
        })(d)!;
        customer.invariants = [...(customer.invariants ?? []), { name: 'shortName', expression: { kind: 'call', path: { path: 'isShort' }, args: { args: [{ path: 'name' }] } }, enforcement: 'rejection' }];
        const r = check(d, ordersScenario());
        expect(r.conflicts.find(c => c.code === 'SYN-W001')!.message).toContain('shortName');
        expect(r.conflicts.some(c => c.code === 'SYN-W001' && c.message.includes('productMustBeAvailable'))).toBe(false);
        const media = fixture('retail-media');
        const rm = check(media, starter(media));
        expect(rm.conflicts.find(c => c.code === 'SYN-W012')!.message).toContain('JournalEntry.balanced');
    });

    it('translates agreements over their participants into advisory questions', async () => {
        const d = fixture('url-shortener');
        const ds = generate(d, starter(d));
        const facts = ds.facts.filter(f => f.kind === 'sql' && f.description.startsWith('agreement '));
        expect(facts.map(f => (f as { description: string }).description.split(':')[0]).sort()).toEqual(['agreement AnalyticsClickConsistency', 'agreement BookmarkLinkConsistency', 'agreement LinkSafetyConsistency']);
        const cert = await certify(ds, engine);
        expect(cert.advisory.filter(r => r.description.startsWith('agreement ')).every(r => r.error === undefined)).toBe(true);
    });
});

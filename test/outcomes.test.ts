/**
 * The outcomes M5 adds: rates over compound predicates, shares given another
 * column, curves and rates on a `per` population keyed by the parent's clock,
 * and a second time axis on one entity. Each is exact on the data and certified.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check } from '../src/check/index.js';
import { generate } from '../src/engine/generate.js';
import { certify } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import { periodKey } from '../src/engine/periods.js';
import type { SqlEngine } from '../src/verify/sql-engine.js';
import type { Dataset } from '../src/emit/dataset.js';
import type { DomainModel } from '../src/domain/model.js';
import type { Scenario } from '../src/scenario/model.js';
import { parsePredicate, renderPredicate } from '../src/scenario/predicate.js';
import { ordersDomain, ordersScenario, clone } from './helpers.js';

type Row = Record<string, unknown>;
const table = (ds: Dataset, name: string) => ds.tables.find(t => t.name === name)!.rows as Row[];
const billing = () => JSON.parse(readFileSync(resolve(import.meta.dirname, 'fixtures/billing.domain.json'), 'utf8')) as DomainModel;
const months = ['2025-01', '2025-02', '2025-03'];

function scenario(outcomes: Scenario['outcomes']): Scenario {
    return {
        seed: 7,
        horizon: { from: '2025-01-01', to: '2025-04-01' },
        populations: [
            { entity: 'Invoice', count: 300 },
            { entity: 'InvoiceLine', per: 'Invoice', min: 1, max: 4 },
        ],
        outcomes,
    };
}

describe('rate predicates', () => {
    it('read and write back in one spelling', () => {
        expect(renderPredicate(parsePredicate('Order.channel=web AND x'.replace('AND', 'and')))).toBe('Order.channel = web and x');
        expect(renderPredicate(parsePredicate('not (A.b or A.c = d) and A.e != f'))).toBe('not (A.b or A.c = d) and A.e != f');
        expect(renderPredicate(parsePredicate('(A.b and A.c) or A.d'))).toBe('A.b and A.c or A.d');
        expect(() => parsePredicate('A.b = ')).toThrow(/value is missing/);
        expect(() => parsePredicate('A.b and')).toThrow(/missing/);
    });
});

describe('M5 outcomes on a billing domain', () => {
    let engine: SqlEngine;
    beforeAll(async () => {
        engine = await createNodeEngine();
    });
    afterAll(async () => {
        await engine.close();
    });

    const certifies = async (ds: Dataset) => {
        const cert = await certify(ds, engine);
        expect(cert.hard.filter(r => !r.passed).map(r => `${r.description}: ${String(r.observed)} ${r.error ?? ''}`)).toEqual([]);
        return cert;
    };

    it('splits a compound predicate exactly, reading the state as fixed', async () => {
        const ds = generate(billing(), scenario([
            { kind: 'mix', machine: 'Invoice', values: { draft: 0.2, issued: 0.3, paid: 0.5 } },
            { kind: 'rate', predicate: 'Invoice.channel = web and (Invoice.express or Invoice.status = paid)', values: 0.25 },
        ]));
        const rows = table(ds, 'Invoice');
        const yes = rows.filter(r => r.channel === 'web' && (r.express === true || r.status === 'paid'));
        expect(yes).toHaveLength(75);
        await certifies(ds);
    });

    it('splits a share per value of the state', async () => {
        const ds = generate(billing(), scenario([
            { kind: 'mix', machine: 'Invoice', values: { draft: 0.2, issued: 0.3, paid: 0.5 } },
            { kind: 'share', dimension: 'Invoice.channel', given: 'Invoice.status', values: { paid: { web: 0.6, store: 0.4 }, issued: { phone: 1 } } },
        ]));
        const rows = table(ds, 'Invoice');
        const paid = rows.filter(r => r.status === 'paid');
        expect(paid.filter(r => r.channel === 'web')).toHaveLength(90);
        expect(paid.filter(r => r.channel === 'store')).toHaveLength(60);
        expect(rows.filter(r => r.status === 'issued').every(r => r.channel === 'phone')).toBe(true);
        await certifies(ds);
    });

    it('refuses a share given a column nothing sets before it', () => {
        const r = check(billing(), scenario([{ kind: 'share', dimension: 'Invoice.channel', given: 'Invoice.express', values: { true: { web: 1 }, false: { store: 1 } } }]));
        expect(r.conflicts.find(c => c.code === 'SYN-E012')?.message).toContain('generated after the outcomes');
    });

    it('pins a curve and a rate on a per population per period of the parent\'s clock', async () => {
        const values = { '2025-01': 20000, '2025-02': 18000, '2025-03': 25000 };
        const ds = generate(billing(), scenario([
            { kind: 'curve', measure: 'InvoiceLine.amount', by: 'Invoice.createdAt', period: 'month', values },
            { kind: 'rate', predicate: 'InvoiceLine.category = food', by: 'Invoice.createdAt', period: 'month', values: { '2025-01': 0.5, '2025-02': 0.25, '2025-03': 0.1 } },
        ]));
        const invoices = new Map(table(ds, 'Invoice').map(i => [String(i.id), i]));
        const byMonth: Record<string, number> = {};
        for (const l of table(ds, 'InvoiceLine')) {
            const k = periodKey(invoices.get(String(l.invoice_id))!.createdAt as Date, 'month');
            byMonth[k] = Math.round(((byMonth[k] ?? 0) + (l.amount as number)) * 100) / 100;
        }
        expect(byMonth).toEqual(values);
        await certifies(ds);
    });

    it('places a second time axis on a field the walk does not set', async () => {
        const ds = generate(billing(), scenario([
            { kind: 'curve', measure: 'InvoiceLine.amount', by: 'Invoice.createdAt', period: 'month', values: { '2025-01': 20000, '2025-02': 18000, '2025-03': 25000 } },
            { kind: 'rate', predicate: 'Invoice.priority', by: 'Invoice.createdAt', period: 'month', values: { '2025-01': 0.5, '2025-02': 0.5, '2025-03': 0.5 } },
            { kind: 'rate', predicate: 'Invoice.express', by: 'Invoice.dueDate', period: 'month', values: { '2025-01': 0.1, '2025-02': 0.2, '2025-03': 0.3 } },
        ]));
        const rows = table(ds, 'Invoice');
        for (const [k, r] of [['2025-01', 0.1], ['2025-02', 0.2], ['2025-03', 0.3]] as const) {
            const inMonth = rows.filter(x => periodKey(x.dueDate as Date, 'month') === k);
            expect(inMonth).toHaveLength(100);
            expect(inMonth.filter(x => x.express === true)).toHaveLength(Math.round(100 * r));
        }
        await certifies(ds);
    });

    it('places a date inside a value type in its periods, and leaves the clock a field of the row', async () => {
        // an invoice with a service period (a value of two dates) and a fee: the curve is keyed by the period's first day
        const domain = billing();
        const defs = domain.modules![0].definitions as unknown as Record<string, { name: string; fields: unknown[] }[]>;
        defs.values = [{ kind: 'value', name: 'ServicePeriod', fields: [{ name: 'from', type: 'date' }, { name: 'to', type: 'date' }] } as never];
        defs.entities.find(e => e.name === 'Invoice')!.fields.push({ name: 'service', type: 'ServicePeriod' }, { name: 'fee', type: 'decimal', constraints: ['min(0)'] });
        const values = { '2025-01': 3000, '2025-02': 9000, '2025-03': 6000 };
        const counts = { '2025-01': 50, '2025-02': 150, '2025-03': 100 };
        const s = scenario([{ kind: 'curve', measure: 'Invoice.fee', by: 'Invoice.service.from', period: 'month', values, counts }]);
        const report = check(domain, s);
        expect(report.conflicts.filter(c => c.code.startsWith('SYN-E')).map(c => c.message)).toEqual([]);
        const invoice = report.plan!.byName.get('Invoice')!;
        expect(invoice.clock).toBe('createdAt');
        expect(invoice.periods).toBeUndefined();
        expect(invoice.axes.map(a => [a.by, a.byColumn, a.clock])).toEqual([['service.from', 'service_from', false]]);
        const ds = generate(domain, s);
        const sums: Record<string, number> = {};
        const rows: Record<string, number> = {};
        for (const x of table(ds, 'Invoice')) {
            const k = periodKey(x.service_from as Date, 'month');
            sums[k] = Math.round(((sums[k] ?? 0) + (x.fee as number)) * 100) / 100;
            rows[k] = (rows[k] ?? 0) + 1;
        }
        expect(sums).toEqual(values);
        expect(rows).toEqual(counts);
        // every question names a column of the table, never a path
        for (const f of ds.facts as unknown as Record<string, unknown>[]) for (const k of ['column', 'byColumn', 'afterColumn', 'childColumn', 'parentColumn']) expect(String(f[k] ?? '')).not.toContain('.');
        await certifies(ds);
    });

    it('refuses a second axis on a field the walk sets, and a curve on a rollup child', () => {
        const r = check(billing(), scenario([
            { kind: 'rate', predicate: 'Invoice.priority', by: 'Invoice.createdAt', period: 'month', values: { '2025-01': 0.5 } },
            { kind: 'rate', predicate: 'Invoice.express', by: 'Invoice.paidAt', period: 'month', values: { '2025-01': 0.5 } },
        ]));
        expect(r.conflicts.find(c => c.code === 'SYN-E006')?.message).toContain('set by the walk');
        const s = clone(ordersScenario());
        s.outcomes!.push({ kind: 'curve', measure: 'OrderLine.total.amount', by: 'Order.placedAt', period: 'month', values: { '2025-01': 100 } });
        expect(check(ordersDomain(), s).conflicts.find(c => c.code === 'SYN-E012')?.message).toContain('rollup');
    });
});

describe('a curve with declared row counts', () => {
    let engine: SqlEngine;
    beforeAll(async () => {
        engine = await createNodeEngine();
    });
    afterAll(async () => {
        await engine.close();
    });

    it('certifies the rows each period holds, and fails when a row moves period', async () => {
        const s = clone(ordersScenario());
        const curve = s.outcomes.find(o => o.kind === 'curve')!;
        if (curve.kind !== 'curve') throw new Error('expected a curve');
        curve.counts = { '2025-01': 150, '2025-02': 170, '2025-03': 200, '2025-04': 210, '2025-05': 220, '2025-06': 250 };
        expect(check(ordersDomain(), s).ok).toBe(true);
        const ds = generate(ordersDomain(), s);
        const counted = ds.facts.filter(f => f.kind === 'sql' && / over \d+ rows$/.test(f.source));
        expect(counted.length).toBe(6);
        const cert = await certify(ds, engine);
        expect(cert.passed).toBe(true);
        const moved = clone(ds);
        const orders = moved.tables.find(t => t.name === 'Order')!.rows;
        const i = table(ds, 'Order').findIndex(r => periodKey(r.placedAt as Date, 'month') === '2025-01');
        orders[i].placedAt = new Date(Date.UTC(2025, 1, 10));
        for (const t of moved.tables) for (const r of t.rows) for (const [k, v] of Object.entries(r)) if (typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v)) r[k] = new Date(v);
        const broken = await certify(moved, engine);
        expect(broken.hard.filter(r => !r.passed).some(r => / rows in month 2025-01 /.test(r.description))).toBe(true);
    });
});

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { generate } from '../src/engine/generate.js';
import { certify } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import type { SqlEngine } from '../src/verify/sql-engine.js';
import type { Dataset } from '../src/emit/dataset.js';
import { ordersDomain, ordersScenario } from './helpers.js';

let engine: SqlEngine;
let ds: Dataset;

describe('certificate (DuckDB)', () => {
    beforeAll(async () => {
        engine = await createNodeEngine();
        ds = generate(ordersDomain(), ordersScenario());
    });
    afterAll(async () => {
        await engine.close();
    });

    it('passes every hard question on the orders example', async () => {
        const cert = await certify(ds, engine);
        const failed = cert.hard.filter(r => !r.passed);
        expect(failed.map(r => `${r.id} ${r.description}: expected ${r.expected} observed ${r.observed} ${r.error ?? ''}`)).toEqual([]);
        expect(cert.passed).toBe(true);
        expect(cert.summary.hard.total).toBeGreaterThan(50);
        const kinds = new Set(cert.hard.map(r => r.kind));
        for (const k of ['row_count', 'curve_period', 'curve_total', 'category_count', 'fk_integrity', 'cardinality', 'rollup', 'equality_via_parent', 'product_equality', 'bounds', 'allowed_values', 'temporal_order', 'child_after_parent']) {
            expect(kinds.has(k as never)).toBe(true);
        }
    });

    it('fails when a single cent moves', async () => {
        const corrupted: Dataset = { ...ds, tables: ds.tables.map(t => (t.name === 'Order' ? { ...t, rows: t.rows.map((r, i) => (i === 0 ? { ...r, totalAmount_amount: Number(r.totalAmount_amount) + 0.01 } : r)) } : t)) };
        const cert = await certify(corrupted, engine);
        expect(cert.passed).toBe(false);
        const failedKinds = new Set(cert.hard.filter(r => !r.passed).map(r => r.kind));
        expect(failedKinds.has('curve_period')).toBe(true);
        expect(failedKinds.has('rollup')).toBe(true);
    });
});

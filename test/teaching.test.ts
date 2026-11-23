/**
 * examples/orders/teaching.synth: the example the object diagrams use. Three
 * orders in three states, one payment each, small enough to read instance by
 * instance. Pinned here so it keeps checking, generating and certifying, and so
 * `individual()` keeps assembling each order coherently.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check } from '../src/check/index.js';
import { formatConflict } from '../src/check/conflicts.js';
import { DomainIndex } from '../src/domain/index.js';
import type { Dataset, Table } from '../src/emit/dataset.js';
import { individual, type Individual } from '../src/emit/objects.js';
import { generate } from '../src/engine/generate.js';
import { loadInputs } from '../src/node/inputs.js';
import { parseScenario } from '../src/scenario/load.js';
import type { Scenario } from '../src/scenario/model.js';
import { certify } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import type { SqlEngine } from '../src/verify/sql-engine.js';
import { cents, ordersDomain } from './helpers.js';

const root = resolve(import.meta.dirname, '..');
const synthFile = resolve(root, 'examples/orders/teaching.synth');
const jsonCopy = (): Scenario => parseScenario(JSON.parse(readFileSync(`${synthFile}.json`, 'utf8')));

let index: DomainIndex;
let scenario: Scenario;
let ds: Dataset;
let engine: SqlEngine;
const table = (name: string): Table => ds.tables.find(t => t.name === name)!;

describe('the teaching example (three orders, three states)', () => {
    beforeAll(async () => {
        index = new DomainIndex(ordersDomain());
        scenario = jsonCopy();
        ds = generate(index, scenario);
        engine = await createNodeEngine();
    });
    afterAll(async () => {
        await engine.close();
    });

    it('is the parsed copy of teaching.synth', () => {
        // with the specy-synth parser next door this parses the .synth; without it, the copy is read and the check is trivial
        const inputs = loadInputs({ scenario: synthFile });
        const strip = ({ parser: _p, ...rest }: Scenario) => rest;
        expect(strip(inputs.scenario)).toEqual(strip(scenario));
        expect(scenario.description).toMatch(/object diagrams.*three orders, three states/);
        expect(scenario.seed).toBe(12);
        expect(scenario.populations.map(p => p.entity)).toEqual(['Customer', 'Product', 'Order', 'OrderLine', 'Payment']);
        expect(scenario.outcomes!.map(o => o.kind)).toEqual(['mix', 'share', 'rollup', 'rate']);
    });

    it('checks: sound and feasible at these counts, without a warning (the orders example after M3 reads every rule)', () => {
        const report = check(index, scenario);
        expect(report.conflicts.filter(c => c.severity === 'error').map(formatConflict)).toEqual([]);
        expect([...new Set(report.conflicts.map(c => c.code))]).toEqual([]);
    });

    it('generates three orders in three different final states, each with lines and exactly one payment', () => {
        const orders = table('Order').rows;
        expect(orders.length).toBe(3);
        expect(new Set(orders.map(o => o.status))).toEqual(new Set(['delivered', 'confirmed', 'cancelled']));
        for (const o of orders) {
            expect(table('OrderLine').rows.filter(l => l.order_id === o.id).length).toBeGreaterThanOrEqual(1);
            expect(table('Payment').rows.filter(p => p.order_id === o.id).length).toBe(1);
        }
        expect(table('Customer').rows.map(c => c.status)).toEqual(['active', 'active']);
        expect(new Set(table('Payment').rows.map(p => p.method)).size).toBe(3);
    });

    it('certifies', async () => {
        const cert = await certify(ds, engine);
        const failed = cert.hard.filter(r => !r.passed).map(r => `${r.id} ${r.description}: expected ${String(r.expected)} observed ${String(r.observed)} ${r.error ?? ''}`);
        expect(failed).toEqual([]);
        expect(cert.passed).toBe(true);
        expect(cert.summary.hard.total).toBeGreaterThan(0);
    });

    it('assembles each order as a coherent individual', () => {
        for (const o of table('Order').rows) {
            const ind = individual(ds, 'Order', o.id as string, { index })!;
            expect(ind.$entity).toBe('Order');
            expect(ind.status).toBe(o.status);
            const lines = ind.lines as Individual[];
            expect(lines.length).toBeGreaterThanOrEqual(1);
            expect(lines.reduce((s, l) => s + cents((l.total as Record<string, unknown>).amount), 0)).toBe(cents((ind.totalAmount as Record<string, unknown>).amount));
            expect((ind.customer as Individual).$entity).toBe('Customer');
            expect((ind.$referencedBy!.Payment as Individual[]).length).toBe(1);
            expect(ind.$history!.at(-1)!.to).toBe(o.status);
        }
    });
});

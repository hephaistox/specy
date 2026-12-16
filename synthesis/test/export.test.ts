/**
 * Fixtures for projects: the dbt singular tests decide exactly as the
 * certificate does on every example domain (run here in DuckDB, Jinja
 * resolved by hand), load.sql loads CSV and JSON folders with their types,
 * uncertified data is refused, and the traceability map links requirement
 * ids, from outcomes and from the domain, to tables and questions.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { starterScenario } from '../src/scenario/starter.js';
import { generate } from '../src/engine/generate.js';
import { certify } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import type { SqlEngine } from '../src/verify/sql-engine.js';
import { questionsFromFacts } from '../src/verify/questions.js';
import { traceability, formatTrace, tablesRead } from '../src/verify/trace.js';
import type { DomainModel } from '../src/domain/model.js';
import { dbtTest, exportFixtures, ExportRefused, seedNames, tableEdn } from '../src/node/export.js';
import { runGenerate } from '../src/node/run.js';
import { readRequirements } from '../src/node/sysreq.js';
import { ordersDomain, ordersScenario } from './helpers.js';

const fixtures = resolve(import.meta.dirname, 'fixtures/domains');
const domains = readdirSync(fixtures).filter(f => f.endsWith('.domain.json')).map(f => f.replace(/\.domain\.json$/, '')).sort();
const domainOf = (name: string) => JSON.parse(readFileSync(resolve(fixtures, `${name}.domain.json`), 'utf8')) as DomainModel;

/** A dbt test as dbt would compile it: config dropped, refs and escaped delimiters rendered. */
function compiled(test: string): string {
    return test
        .split('\n')
        .filter(l => !l.startsWith('--') && !l.startsWith('{{ config('))
        .join('\n')
        .replace(/\{\{ ref\('([^']+)'\) \}\}/g, (_, n: string) => `"${n}"`)
        .replace(/\{\{ '(\{\{|\{%|\{#)' \}\}/g, '$1');
}

describe('dbt export', () => {
    let engine: SqlEngine;
    beforeAll(async () => {
        engine = await createNodeEngine();
    });
    afterAll(async () => {
        await engine.close();
    });

    it('names seeds in lower snake case under one prefix, keeping the log tables', () => {
        expect(seedNames(['Order', 'OrderLine', 'synthy_events', 'URLMapping'], 'synthy_')).toEqual({ Order: 'synthy_order', OrderLine: 'synthy_order_line', synthy_events: 'synthy_events', URLMapping: 'synthy_url_mapping' });
        expect(() => seedNames(['OrderLine', 'Order_Line'], 'x_')).toThrow(/both be seeded as x_order_line/);
    });

    for (const name of domains) {
        it(`${name}: every singular test fails exactly when its certificate question fails`, async () => {
            const domain = domainOf(name);
            const ds = generate(domain, starterScenario(domain, { until: new Date(Date.UTC(2025, 6, 1)) }));
            const questions = questionsFromFacts(ds.facts);
            const seeds = seedNames(ds.tables.map(t => t.name), 'synthy_');
            for (const t of ds.tables) await engine.loadTable({ ...t, name: seeds[t.name] });
            const cert = await certify(ds, engine, { questions });
            const passed = new Map([...cert.hard, ...cert.advisory, ...cert.plausibility].map(r => [r.id, r.passed]));
            for (const q of questions) {
                const sql = compiled(dbtTest(q, seeds));
                expect(sql, q.id).not.toMatch(/FROM\s+"(?!synthy_)/);
                // a test whose SQL errors does not pass in dbt either
                const failing = Number(await engine.scalar(`SELECT COUNT(*) FROM (${sql}) AS t`).catch(() => 1));
                expect(failing === 0, `${q.id} ${q.description}\n${sql}`).toBe(passed.get(q.id));
            }
        });
    }
});

/** DuckDB-wasm with files registered by name, to run load.sql as written. */
async function rawDuckdb() {
    const require = createRequire(import.meta.url);
    const duckdb = require('@duckdb/duckdb-wasm/blocking') as typeof import('@duckdb/duckdb-wasm/blocking');
    const dist = dirname(require.resolve('@duckdb/duckdb-wasm'));
    const db = await duckdb.createDuckDB(
        { mvp: { mainModule: join(dist, 'duckdb-mvp.wasm'), mainWorker: join(dist, 'duckdb-node-mvp.worker.cjs') }, eh: { mainModule: join(dist, 'duckdb-eh.wasm'), mainWorker: join(dist, 'duckdb-node-eh.worker.cjs') } },
        new duckdb.VoidLogger(),
        duckdb.NODE_RUNTIME,
    );
    await db.instantiate();
    const conn = db.connect();
    return { db, conn, close: () => conn.close() };
}

describe('output folders and fixtures', () => {
    let tmp: string;
    let csvOut: string;
    beforeAll(async () => {
        tmp = mkdtempSync(join(tmpdir(), 'synthy-export-'));
        csvOut = join(tmp, 'csv');
        await runGenerate({ domain: ordersDomain(), scenario: ordersScenario() }, { out: csvOut });
        // the exact history runs the orders' 8 600 steps through the interpreter: time a loaded machine may stretch
    }, 600_000);
    afterAll(() => rmSync(tmp, { recursive: true, force: true }));

    for (const format of ['csv', 'json'] as const) {
        it(`load.sql loads a ${format} folder with its column types, one statement per line`, async () => {
            const dest = join(tmp, `files-${format}`);
            const r = await exportFixtures(csvOut, { to: 'files', dest, format });
            expect(r.ok).toBe(true);
            const manifest = JSON.parse(readFileSync(join(dest, 'manifest.json'), 'utf8'));
            const { db, conn, close } = await rawDuckdb();
            try {
                for (const t of manifest.tables) db.registerFileText(`${t.name}.${format}`, readFileSync(join(dest, `${t.name}.${format}`), 'utf8'));
                const lines = readFileSync(join(dest, 'load.sql'), 'utf8').split('\n').filter(l => l.trim() && !l.startsWith('--'));
                expect(lines.length).toBe(manifest.tables.length);
                for (const l of lines) conn.query(l);
                const questions = JSON.parse(readFileSync(join(dest, 'questions.json'), 'utf8'));
                for (const q of questions.filter((x: { tier: string }) => x.tier === 'hard')) {
                    const v = conn.query(q.sql).getChildAt(0)?.get(0);
                    const observed = typeof v === 'bigint' ? Number(v) : v;
                    expect(typeof q.expected === 'number' ? Math.abs(Number(observed) - q.expected) < 1e-9 : String(observed) === String(q.expected), `${q.id} ${q.description}`).toBe(true);
                }
            } finally {
                close();
            }
        });
    }

    it('writes Clojure data: one map per row, typed literals', async () => {
        const dest = join(tmp, 'edn');
        await exportFixtures(csvOut, { to: 'edn', dest });
        const orders = readFileSync(join(dest, 'edn/Order.edn'), 'utf8').split('\n');
        expect(orders.length - 1).toBe(1200);
        expect(orders[0]).toMatch(/^\[\{:id #uuid "[0-9a-f-]{36}", :status "\w+", :totalAmount_amount [\d.]+M,/);
        expect(orders.join('\n')).toMatch(/:deliveredAt nil/);
        expect(orders[0]).toMatch(/:createdAt #inst "\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ"/);
        expect(tableEdn({ name: 'T', columns: [{ name: 'a b', type: 'string', path: ['a b'], nullable: true }], rows: [{ 'a b': 'say "hi"\n' }] })).toBe('[{"a b" "say \\"hi\\"\\n"}]\n');
        expect(readFileSync(join(dest, 'edn/questions.edn'), 'utf8')).toMatch(/^\[\{:id "Q0001" :tier :hard /);
    });

    it('removes what an earlier export wrote and this one does not, and carries the scenario', async () => {
        const dest = join(tmp, 'again');
        await exportFixtures(csvOut, { to: 'files', dest });
        expect(existsSync(join(dest, 'scenario.json'))).toBe(true);
        // an earlier run had a table this one does not, and wrote CSV where this one writes JSON
        const manifest = JSON.parse(readFileSync(join(dest, 'manifest.json'), 'utf8'));
        manifest.tables.push({ name: 'Ghost', rows: 0, columns: [] });
        writeFileSync(join(dest, 'manifest.json'), JSON.stringify(manifest));
        writeFileSync(join(dest, 'Ghost.csv'), 'id\n');
        writeFileSync(join(dest, 'notes.md'), 'mine');
        const r = await exportFixtures(csvOut, { to: 'files', dest, format: 'json' });
        expect(r.removed.sort()).toEqual(expect.arrayContaining(['Ghost.csv', 'Order.csv']));
        expect(existsSync(join(dest, 'Ghost.csv'))).toBe(false);
        expect(existsSync(join(dest, 'Order.csv'))).toBe(false);
        expect(existsSync(join(dest, 'Order.json'))).toBe(true);
        expect(existsSync(join(dest, 'notes.md'))).toBe(true);
        const dbt = join(tmp, 'dbt-again');
        await exportFixtures(csvOut, { to: 'dbt', dest: dbt });
        writeFileSync(join(dbt, 'tests/synthy/synthy_q9999.sql'), 'select 1');
        writeFileSync(join(dbt, 'tests/synthy/my_own_test.sql'), 'select 1');
        const d = await exportFixtures(csvOut, { to: 'dbt', dest: dbt });
        expect(d.removed).toEqual(['tests/synthy/synthy_q9999.sql']);
        expect(existsSync(join(dbt, 'tests/synthy/my_own_test.sql'))).toBe(true);
    });

    it('refuses to export data whose certificate fails, unless forced', async () => {
        const broken = join(tmp, 'broken');
        cpSync(csvOut, broken, { recursive: true });
        const file = join(broken, 'Order.csv');
        const [header, first, ...rest] = readFileSync(file, 'utf8').split('\n');
        writeFileSync(file, [header, first.replace(/,(draft|confirmed|shipped|delivered|cancelled),/, ',bogus,'), ...rest].join('\n'));
        await expect(exportFixtures(broken, { to: 'files', dest: join(tmp, 'nope') })).rejects.toBeInstanceOf(ExportRefused);
        expect(existsSync(join(tmp, 'nope'))).toBe(false);
        const forced = await exportFixtures(broken, { to: 'files', dest: join(tmp, 'forced'), force: true });
        expect(forced.ok).toBe(false);
        expect(JSON.parse(readFileSync(join(tmp, 'forced/certificate.json'), 'utf8')).passed).toBe(false);
    });
});

describe('traceability', () => {
    it('reads requirements from a .sysreq: id, title, pattern, statement, priority', () => {
        const reqs = readRequirements(`requirements "Orders" scoped-to Orders {
  REQ-ORD-001 "Monthly volume" : ubiquitous
    source "PRD"
    :: "why"
    "The system shall support 1 200 orders
     a month."
    priority must
  REQ-ORD-NFR-002 "Cancellations" : unwanted
    "If more than 10% of orders are cancelled, then the system shall alert."
}`);
        expect(reqs).toEqual([
            { id: 'REQ-ORD-001', title: 'Monthly volume', pattern: 'ubiquitous', statement: 'The system shall support 1 200 orders a month.', priority: 'must' },
            { id: 'REQ-ORD-NFR-002', title: 'Cancellations', pattern: 'unwanted', statement: 'If more than 10% of orders are cancelled, then the system shall alert.' },
        ]);
    });

    it('maps outcome ids to their tables and questions, and lists what the source does not cover or declare', async () => {
        const scenario = ordersScenario();
        scenario.satisfies = ['REQ-ORD-900'];
        const mix = scenario.outcomes.find(o => o.kind === 'mix')!;
        mix.satisfies = ['REQ-ORD-014'];
        const curve = scenario.outcomes.find(o => o.kind === 'curve')!;
        curve.satisfies = ['REQ-ORD-001', 'REQ-ORD-077'];
        const ds = generate(ordersDomain(), scenario);
        const questions = questionsFromFacts(ds.facts);
        const engine = await createNodeEngine();
        const cert = await certify(ds, engine, { questions });
        await engine.close();
        const requirements = [{ id: 'REQ-ORD-001', title: 'Monthly volume' }, { id: 'REQ-ORD-014', title: 'Cancellation ceiling' }, { id: 'REQ-ORD-020', title: 'Refunds' }, { id: 'REQ-ORD-900', title: 'Whole scenario' }];
        const map = traceability(questions, ds.manifest, { certificate: cert, requirements, requirementsSource: 'orders.sysreq', scenario });
        const byId = Object.fromEntries(map.requirements.map(e => [e.id, e]));
        expect(byId['REQ-ORD-001']).toMatchObject({ title: 'Monthly volume', declared: true, status: 'verified', fixtures: [{ table: 'Order', file: 'Order.csv', rows: 1200 }] });
        expect(byId['REQ-ORD-001'].questions.length).toBe(7); // six months and the total
        expect(byId['REQ-ORD-001'].questions.every(q => q.via === 'scenario' && q.passed)).toBe(true);
        expect(byId['REQ-ORD-014'].declarations).toEqual(['outcomes: mix Order.OrderLifecycle']);
        expect(byId['REQ-ORD-020'].status).toBe('uncovered');
        expect(byId['REQ-ORD-900']).toMatchObject({ wholeScenario: true, status: 'verified' });
        expect(map.unknown).toEqual(['REQ-ORD-077']);
        expect(map.summary).toMatchObject({ requirements: 5, verified: 4, uncovered: 1, unknown: 1 });
        expect(formatTrace(map)).toContain('| REQ-ORD-077 (not in the requirements source) | verified |');
    });

    it('carries the ids the domain declares on operations and reactions onto their questions', () => {
        const domain = domainOf('payment');
        const ds = generate(domain, starterScenario(domain, { until: new Date(Date.UTC(2025, 6, 1)) }));
        const questions = questionsFromFacts(ds.facts);
        const map = traceability(questions, ds.manifest);
        const viaDomain = map.requirements.filter(e => e.questions.some(q => q.via === 'domain'));
        expect(viaDomain.length).toBeGreaterThan(3);
        const sources = new Set(viaDomain.flatMap(e => e.declarations.map(d => d.split(' ')[0])));
        expect(sources.has('precondition')).toBe(true);
        expect([...sources].some(s => s === 'reaction' || s === 'temporal')).toBe(true);
        expect(map.requirements.every(e => e.status === 'unverified')).toBe(true);
    });

    it('finds the tables a question reads', () => {
        const known = new Set(['Order', 'OrderLine', 'synthy_events']);
        expect(tablesRead('SELECT COUNT(*) FROM "Order" o JOIN "OrderLine" l ON l.x = o.id WHERE NOT EXISTS (SELECT 1 FROM "synthy_events" e) AND "Order" = 1', known)).toEqual(['Order', 'OrderLine', 'synthy_events']);
    });
});

/**
 * The certificate as an asset (M9): the output folder's format 1 (schemas,
 * file digests, input digests), verify.py re-verifying a certificate with
 * Python and DuckDB alone, and the export targets that go through DuckDB or
 * stand apart from it: Parquet, a PostgreSQL script, an evalpack.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { sha256 } from '../src/emit/sha256.js';
import { CERTIFICATE_SCHEMA_ID, MANIFEST_SCHEMA_ID, QUESTIONS_SCHEMA_ID } from '../src/emit/formats.js';
import { FACT_KINDS } from '../src/engine/facts.js';
import { during, words, type Question } from '../src/verify/questions.js';
import { generate } from '../src/engine/generate.js';
import { exportFixtures } from '../src/node/export.js';
import { findSynthParser, loadInputs, readOutputFolder } from '../src/node/inputs.js';
import { runGenerate, verifyDirectory } from '../src/node/run.js';
import { postgresSql } from '../src/emit/postgres.js';
import { ordersDomain, ordersScenario } from './helpers.js';

const root = resolve(import.meta.dirname, '..');
const schema = (name: string) => JSON.parse(readFileSync(resolve(root, 'schema', `${name}.schema.json`), 'utf8'));
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const fileSha = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** A Python that can import duckdb: $SYNTHY_PYTHON, else python3. CI installs one. */
const python = [process.env.SYNTHY_PYTHON, 'python3', 'python'].filter((p): p is string => !!p).find(p => spawnSync(p, ['-c', 'import duckdb'], { encoding: 'utf8' }).status === 0);
if (!python) console.warn('test/asset.test.ts: no Python with duckdb here (pip install duckdb, or set SYNTHY_PYTHON); verify.py and run.py are not run.');
const py = (...args: string[]) => {
    const r = spawnSync(python!, args, { encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
};

let tmp: string;
let out: string;

beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'synthy-asset-'));
    out = join(tmp, 'orders');
    const inputs = loadInputs({ domain: resolve(root, 'examples/orders/orders.domain.json'), scenario: resolve(root, 'examples/orders/orders.synth.json') });
    const run = await runGenerate(inputs, { out });
    expect(run.ok).toBe(true);
    // the exact history runs the orders' 8 600 steps through the interpreter: time a loaded machine may stretch
}, 600_000);

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('sha256', () => {
    it('agrees with node:crypto, chunk boundaries and surrogate pairs included', () => {
        const cases = ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'é'.repeat(30_000), 'x' + '😀'.repeat(16_383) + 'tail', '😀'.repeat(40_000)];
        for (const c of cases) expect(sha256(c), `${c.length} units`).toBe(createHash('sha256').update(c).digest('hex'));
        expect(sha256(new Uint8Array([1, 2, 3]))).toBe(createHash('sha256').update(Buffer.from([1, 2, 3])).digest('hex'));
    });
});

describe('output format 1', () => {
    it('ships a schema per file, each at the $id the files name', () => {
        expect(schema('synthy-manifest').$id).toBe(MANIFEST_SCHEMA_ID);
        expect(schema('synthy-questions').$id).toBe(QUESTIONS_SCHEMA_ID);
        expect(schema('synthy-certificate').$id).toBe(CERTIFICATE_SCHEMA_ID);
        expect(schema('synthy-questions').$defs.question.properties.kind.enum).toEqual([...FACT_KINDS]);
        const pkg = json(resolve(root, 'package.json'));
        expect(pkg.exports['./schema/*']).toBe('./schema/*');
    });

    it('validates what generate writes', () => {
        const ajv = new Ajv2020({ allErrors: true, strict: false });
        for (const s of ['synthy-manifest', 'synthy-questions', 'synthy-certificate']) ajv.addSchema(schema(s));
        const check = (id: string, doc: unknown) => {
            const ok = ajv.validate(id, doc);
            expect(ok, JSON.stringify(ajv.errors?.slice(0, 3))).toBe(true);
        };
        check(MANIFEST_SCHEMA_ID, json(join(out, 'manifest.json')));
        check(QUESTIONS_SCHEMA_ID, json(join(out, 'questions.json')));
        check(CERTIFICATE_SCHEMA_ID, json(join(out, 'certificate.json')));
        expect(json(join(out, 'manifest.json')).$schema).toBe(MANIFEST_SCHEMA_ID);
        expect(Object.keys(json(join(out, 'certificate.json')))[0]).toBe('$schema');
    });

    it('records the SHA-256 of every table file and questions.json, and of the inputs', () => {
        const cert = json(join(out, 'certificate.json'));
        const manifest = json(join(out, 'manifest.json'));
        expect(Object.keys(cert.files).sort()).toEqual([...manifest.tables.map((t: { name: string }) => `${t.name}.csv`), 'questions.json'].sort());
        for (const [f, digest] of Object.entries(cert.files)) expect(digest, f).toBe(fileSha(join(out, f)));
        expect(manifest.inputs).toEqual([
            { role: 'domain', file: 'orders.domain.json', sha256: fileSha(resolve(root, 'examples/orders/orders.domain.json')) },
            { role: 'scenario', file: 'orders.synth.json', sha256: fileSha(resolve(root, 'examples/orders/orders.synth.json')) },
        ]);
    });

    it('lists the values an enum or a machine allows, and members of an optional value as nullable', () => {
        const manifest = json(join(out, 'manifest.json'));
        const col = (t: string, c: string) => manifest.tables.find((x: { name: string }) => x.name === t).columns.find((x: { name: string }) => x.name === c);
        expect(col('Order', 'status').values).toEqual(['draft', 'confirmed', 'shipped', 'delivered', 'cancelled']);
        // Customer.shippingAddress is optional, its street is not: an absent address leaves the street empty
        expect(col('Customer', 'shippingAddress_street').nullable).toBe(true);
        expect(col('Order', 'shippingAddress_street').nullable).toBe(false);
    });

    it('re-verifies on disk: verify rewrites the digests of the bytes there', async () => {
        const copy = join(tmp, 'reverified');
        cpSync(out, copy, { recursive: true });
        const before = json(join(copy, 'certificate.json')).files;
        const v = await verifyDirectory(copy, { write: true });
        expect(v.certificate.passed).toBe(true);
        expect(json(join(copy, 'certificate.json')).files).toEqual(before);
    });

    it('still reads a folder of format 0, and refuses a format it does not know', async () => {
        const old = join(tmp, 'format0');
        cpSync(out, old, { recursive: true });
        const m = json(join(old, 'manifest.json'));
        delete m.$schema;
        delete m.inputs;
        writeFileSync(join(old, 'manifest.json'), JSON.stringify(m));
        expect((await verifyDirectory(old)).certificate.passed).toBe(true);
        writeFileSync(join(old, 'manifest.json'), JSON.stringify({ ...m, $schema: 'https://specy.ai/schemas/synthy-manifest/2.json' }));
        expect(() => readOutputFolder(old)).toThrow(/output format 2/);
    });
});

describe('plain questions (ask)', () => {
    const questions = (): Question[] => json(join(out, 'questions.json'));

    it('puts names and periods in words', () => {
        expect(words('totalAmount_amount')).toBe('total amount');
        expect(words('placedAt')).toBe('placed at');
        expect(words('customer_id')).toBe('customer id');
        expect(words('vatID')).toBe('vat ID');
        expect(during('2025-03', 'month')).toBe('in March 2025');
        expect(during('2025-Q1', 'quarter')).toBe('in Q1 2025');
        expect(during('2025-W07', 'week')).toBe('in ISO week 7 of 2025');
        expect(during('2025-03-14', 'day')).toBe('on 2025-03-14');
    });

    it('asks every fact but the free-form ones, a sum as an amount', () => {
        for (const q of questions()) expect(!!q.ask, q.id).toBe(q.kind !== 'sql');
        const total = questions().find(q => q.kind === 'curve_total')!;
        expect(total.ask!.question).toMatch(/^What is the total total amount over all Order records, rounded to 2 decimals\?$/);
        expect(total.ask!.answer).toBe((total.expected as number) / 100);
        expect(total.ask!.within).toBe(0.005);
        expect(questions().find(q => q.kind === 'category_count')!.ask!.question).toMatch(/^How many Order records have status '\w+'\?$/);
    });
});

describe.skipIf(!python)('verify.py', () => {
    it('re-verifies the certificate with Python and duckdb alone', () => {
        const r = py(join(out, 'verify.py'), '--json');
        expect(r.code, r.err).toBe(0);
        const v = JSON.parse(r.out);
        const cert = json(join(out, 'certificate.json'));
        expect(v.ok).toBe(true);
        expect(v.summary).toEqual(cert.summary);
        expect(v.files).toEqual({ recorded: Object.keys(cert.files).length, problems: [] });
        // the same verdict on every question, advisory ones included
        const verdict = (rs: { id: string; passed: boolean }[]) => Object.fromEntries(rs.map(r => [r.id, r.passed]));
        expect(verdict(v.results)).toEqual(verdict([...cert.hard, ...cert.advisory, ...cert.plausibility]));
    });

    it('fails on a changed file, by digest and by answer', () => {
        const copy = join(tmp, 'tampered');
        cpSync(out, copy, { recursive: true });
        const file = join(copy, 'Order.csv');
        writeFileSync(file, readFileSync(file, 'utf8').replace(',delivered,', ',cancelled,'));
        const r = py(join(copy, 'verify.py'), '--json');
        expect(r.code).toBe(1);
        const v = JSON.parse(r.out);
        expect(v.files.problems).toEqual([{ file: 'Order.csv', problem: 'changed since it was certified' }]);
        expect(v.summary.hard.passed).toBeLessThan(v.summary.hard.total);
        expect(r.err).toContain('CHANGED Order.csv');
        // asked to ignore the digests, it still fails on the answers
        expect(py(join(copy, 'verify.py'), '--ignore-digests').code).toBe(1);
    });

    it('cannot be talked into reading files by a question', () => {
        const copy = join(tmp, 'curious');
        cpSync(out, copy, { recursive: true });
        const qs = json(join(copy, 'questions.json'));
        qs[0].sql = `SELECT COUNT(*) FROM read_csv('${join(copy, 'Order.csv')}')`;
        writeFileSync(join(copy, 'questions.json'), JSON.stringify(qs));
        const v = JSON.parse(py(join(copy, 'verify.py'), '--json', '--ignore-digests').out);
        const first = v.results.find((r: { id: string }) => r.id === qs[0].id);
        expect(first.passed).toBe(false);
        expect(first.error).toMatch(/disabled|external/i);
    });
});

describe('export targets', () => {
    let parquet: string;
    let postgres: string;
    let evalpack: string;

    beforeAll(async () => {
        parquet = join(tmp, 'parquet');
        postgres = join(tmp, 'postgres');
        evalpack = join(tmp, 'evalpack');
        await exportFixtures(out, { to: 'parquet', dest: parquet });
        await exportFixtures(out, { to: 'postgres', dest: postgres });
        await exportFixtures(out, { to: 'evalpack', dest: evalpack });
    }, 60_000);

    it('parquet: tables through DuckDB, verified by synthy and recorded by digest', async () => {
        const manifest = json(join(parquet, 'manifest.json'));
        expect(manifest.format).toBe('parquet');
        for (const t of manifest.tables) expect(existsSync(join(parquet, `${t.name}.parquet`))).toBe(true);
        expect(readFileSync(join(parquet, 'load.sql'), 'utf8')).toContain(`CREATE OR REPLACE TABLE "Order" AS SELECT * FROM read_parquet('Order.parquet');`);
        const cert = json(join(parquet, 'certificate.json'));
        for (const [f, digest] of Object.entries(cert.files)) expect(digest, f).toBe(fileSha(join(parquet, f)));
        expect((await verifyDirectory(parquet)).certificate.passed).toBe(true);
        expect(() => readOutputFolder(parquet, { tables: true })).toThrow(/parquet/);
        if (python) expect(py(join(parquet, 'verify.py')).code).toBe(0);
    });

    it('postgres: one script, identities as primary keys, every row inserted', () => {
        const sql = readFileSync(join(postgres, 'postgres.sql'), 'utf8');
        expect(sql).toMatch(/^-- synthy: /);
        expect(sql).toContain('BEGIN;');
        expect(sql.trimEnd().endsWith('COMMIT;')).toBe(true);
        expect(sql).toMatch(/CREATE TABLE "Order" \(\n {4}"id" UUID NOT NULL,\n {4}"status" TEXT NOT NULL,/);
        expect(sql).toContain('    PRIMARY KEY ("id")\n);');
        const manifest = json(join(postgres, 'manifest.json'));
        const inserted = (t: string) => sql.split(`INSERT INTO "${t}" `).slice(1).reduce((n, s) => n + s.split(';\n')[0].split('\n    (').length - 1, 0);
        for (const t of manifest.tables) expect(inserted(t.name), t.name).toBe(t.rows);
        // the CSVs next to it carry the certificate
        expect(existsSync(join(postgres, 'Order.csv'))).toBe(true);
        expect(existsSync(join(postgres, 'verify.py'))).toBe(true);
    });

    it('postgres: values as literals of their type, NULL for what is absent', () => {
        const table = {
            name: 'T',
            columns: [
                { name: 'id', type: 'uuid' as const, path: ['id'], nullable: false },
                { name: 'n', type: 'decimal' as const, path: ['n'], nullable: true },
                { name: 'ok', type: 'boolean' as const, path: ['ok'], nullable: true },
                { name: 'at', type: 'datetime' as const, path: ['at'], nullable: true },
                { name: 's', type: 'string' as const, path: ['s'], nullable: true },
            ],
            rows: [
                { id: '6f1c9a52-0c1e-4b8e-9d7a-2f3b4c5d6e7f', n: 12.5, ok: true, at: new Date(Date.UTC(2025, 0, 2, 3, 4, 5)), s: "O'Brien" },
                { id: '0d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f60', n: null, ok: false, at: null, s: null },
            ],
        };
        const sql = postgresSql([table], () => table.columns.map(c => ({ name: c.name, type: c.type, nullable: c.nullable, ...(c.name === 'id' ? { role: 'identity' as const } : {}) })));
        expect(sql).toContain(`('6f1c9a52-0c1e-4b8e-9d7a-2f3b4c5d6e7f', 12.5, TRUE, '2025-01-02 03:04:05', 'O''Brien')`);
        expect(sql).toContain(`('0d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f60', NULL, FALSE, NULL, NULL)`);
    });

    it('evalpack: questions apart from their answers, entity tables only, every answer verified', () => {
        const items = readFileSync(join(evalpack, 'questions.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
        const gold = readFileSync(join(evalpack, 'gold.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
        expect(items.length).toBeGreaterThan(20);
        expect(items.map(i => i.id)).toEqual(gold.map(g => g.id));
        for (const i of items) expect(Object.keys(i).sort()).toEqual(['category', 'id', 'question']);
        expect(new Set(items.map(i => i.category))).toEqual(new Set(['aggregate', 'integrity']));
        const manifest = json(join(evalpack, 'manifest.json'));
        expect(manifest.tables.map((t: { name: string }) => t.name).sort()).toEqual(['Customer', 'Order', 'OrderLine', 'Payment', 'Product']);
        const schemaSql = readFileSync(join(evalpack, 'schema.sql'), 'utf8');
        expect(schemaSql).toContain(`"status" VARCHAR NOT NULL, -- lifecycle state; one of 'draft', 'confirmed', 'shipped', 'delivered', 'cancelled'`);
        expect(schemaSql).not.toContain('synthy_events');
        // row counts would answer the counting questions
        expect(schemaSql).not.toMatch(/\b1200\b|rows\b/);
        // only hard questions that passed, none of the free-form ones
        const qs: Question[] = json(join(out, 'questions.json'));
        for (const g of gold) expect(qs.find(q => q.id === g.id)!.tier).toBe('hard');
        expect(gold.some(g => g.kind === 'sql')).toBe(false);
    });

    it.skipIf(!python)('evalpack: run.py scores the gold SQL right and a wrong agent wrong', () => {
        const r = py(join(evalpack, 'run.py'), '--gold', '--json');
        expect(r.code, r.err).toBe(0);
        const v = JSON.parse(r.out);
        expect(v.correct).toBe(v.total);
        const gold = readFileSync(join(evalpack, 'gold.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
        // an agent that answers every question with a count of all orders
        const answers = join(tmp, 'answers.jsonl');
        writeFileSync(answers, gold.map(g => JSON.stringify({ id: g.id, sql: 'SELECT COUNT(*) FROM "Order"' })).join('\n') + '\n');
        const w = py(join(evalpack, 'run.py'), '--predictions', answers, '--json');
        expect(w.code).toBe(1);
        const scored = JSON.parse(w.out);
        expect(scored.correct).toBe(gold.filter(g => g.answer === 1200).length);
        // an agent's SQL cannot reach the file system
        writeFileSync(answers, JSON.stringify({ id: gold[0].id, sql: `SELECT COUNT(*) FROM read_csv('${join(evalpack, 'Order.csv')}')` }) + '\n');
        const f = JSON.parse(py(join(evalpack, 'run.py'), '--predictions', answers, '--json').out);
        expect(f.results[0].error).toMatch(/disabled|external/i);
    });
});

describe('advisory report', () => {
    it('summarises every entity table, column by column, with the coverage of declared values', () => {
        const report = json(join(out, 'report.json'));
        const manifest = json(join(out, 'manifest.json'));
        expect(report.tables.map((t: { name: string }) => t.name).sort()).toEqual(['Customer', 'Order', 'OrderLine', 'Payment', 'Product']);
        const table = (n: string) => report.tables.find((t: { name: string }) => t.name === n);
        const col = (t: string, c: string) => table(t).columns.find((x: { name: string }) => x.name === c);
        expect(col('Order', 'id').distinct).toBe(table('Order').rows);
        expect(col('Order', 'status').coverage).toMatchObject({ declared: 5, seen: 5, missing: [] });
        const delivered = json(join(out, 'questions.json')).find((q: Question) => q.kind === 'category_count' && q.description.startsWith('Order.status = delivered'));
        expect(col('Order', 'status').coverage.counts.delivered).toBe(delivered.expected);
        expect(col('Order', 'totalAmount_amount')).toMatchObject({ nulls: 0, min: expect.any(String), quartiles: expect.any(Array), mean: expect.any(String) });
        expect(col('Customer', 'shippingAddress_street').nulls).toBeGreaterThan(0);
        expect(table('Order').columns).toHaveLength(manifest.tables.find((t: { name: string }) => t.name === 'Order').columns.length);
        const md = readFileSync(join(out, 'report.md'), 'utf8');
        expect(md).toContain('## Order: 1,200 rows');
        expect(md).toMatch(/\| status \| string \| 0% \| 5 \|.*5 of 5 values seen: delivered 72%/);
    });
});

describe('inputs read from files', () => {
    it.skipIf(!findSynthParser())('lists given rows with the model and the scenario, by path from the scenario', async () => {
        const inputs = loadInputs({ scenario: resolve(root, 'examples/orders/catalogue.synth') });
        const dir = join(tmp, 'catalogue');
        // the inputs a run lists, whatever its history: the generator's rows suffice
        await runGenerate(inputs, { out: dir, verify: false, history: 'planned' });
        const listed = json(join(dir, 'manifest.json')).inputs as { role: string; file: string; sha256: string; of?: string }[];
        expect(listed.map(f => [f.role, f.file, f.of])).toEqual([
            ['domain', 'orders.domain', undefined],
            ['scenario', 'catalogue.synth', undefined],
            ['given', 'catalogue.csv', 'Product'],
        ]);
        expect(listed[2].sha256).toBe(fileSha(resolve(root, 'examples/orders/catalogue.csv')));
    });

    it('records none when the inputs were not files', () => {
        const ds = generate(ordersDomain(), ordersScenario());
        expect(ds.manifest.inputs).toBeUndefined();
        expect(ds.manifest.$schema).toBe(MANIFEST_SCHEMA_ID);
    });
});

/**
 * The CLI as a process: exit codes, --json documents, --dry-run, --format json
 * round-tripping through verify, the starter command, scenarios in the three
 * encodings (.synth, JSON, YAML) and convert between them. Runs dist/cli.js, so
 * `npm test` compiles first (pretest); skipped when dist is absent.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { stringify as stringifyYaml } from 'yaml';

const root = resolve(import.meta.dirname, '..');
const cli = resolve(root, 'dist/cli.js');
const domain = resolve(root, 'examples/orders/orders.domain.json');
const scenario = resolve(root, 'examples/orders/orders.synth.json');

function run(...args: string[]) {
    const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
    return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) as Record<string, any> };
}

describe.skipIf(!existsSync(cli))('cli', () => {
    let tmp: string;
    beforeAll(() => {
        tmp = mkdtempSync(join(tmpdir(), 'synthy-cli-'));
    });
    afterAll(() => {
        rmSync(tmp, { recursive: true, force: true });
    });

    it('exits 2 on usage and input problems, naming the problem', () => {
        expect(run().code).toBe(2);
        expect(run('frobnicate').code).toBe(2);
        expect(run('check', domain).code).toBe(2);
        const missing = run('check', join(tmp, 'missing.json'), scenario);
        expect(missing.code).toBe(2);
        expect(missing.err).toContain('missing.json');
        writeFileSync(join(tmp, 'old.domain.json'), JSON.stringify({ modules: [] }));
        const old = run('check', join(tmp, 'old.domain.json'), scenario, '--json');
        expect(old.code).toBe(2);
        expect(old.err).toContain('1.1.0');
        // with --json an input problem is a document too, carrying its conflict code
        expect(old.json()).toMatchObject({ command: 'check', ok: false, error: { code: 'SYN-E021' } });
        writeFileSync(join(tmp, 'malformed.synth.json'), JSON.stringify({ populations: [{ entity: 'Order' }] }));
        const malformed = run('check', domain, join(tmp, 'malformed.synth.json'));
        expect(malformed.code).toBe(2);
        expect(malformed.err).toContain('count or per');
        expect(run('generate', domain, scenario, '--format', 'xml', '--out', join(tmp, 'x')).code).toBe(2);
        expect(run('version').out.trim()).toMatch(/^\d+\.\d+\.\d+/);
    });

    it('check --json reports ok, warnings and the plan on stdout only', () => {
        const r = run('check', domain, scenario, '--json');
        expect(r.code).toBe(0);
        const j = r.json();
        expect(j.command).toBe('check');
        expect(j.ok).toBe(true);
        expect(j.summary.order).toContain('Order');
        expect(j.conflicts.every((c: { severity: string }) => c.severity === 'warning')).toBe(true);
        expect(r.err).toContain('OK');
    });

    it('exits 1 with the conflict when the declarations cannot hold, writing nothing', () => {
        const s = JSON.parse(readFileSync(scenario, 'utf8'));
        s.outcomes.find((o: { kind: string }) => o.kind === 'share').values = { creditCard: 0.7, paypal: 0.5 };
        writeFileSync(join(tmp, 'broken.synth.json'), JSON.stringify(s));
        const c = run('check', domain, join(tmp, 'broken.synth.json'), '--json');
        expect(c.code).toBe(1);
        expect(c.json().conflicts.map((x: { code: string }) => x.code)).toContain('SYN-E007');
        const g = run('generate', domain, join(tmp, 'broken.synth.json'), '--out', join(tmp, 'never'), '--json');
        expect(g.code).toBe(1);
        expect(g.json().ok).toBe(false);
        expect(existsSync(join(tmp, 'never'))).toBe(false);
    });

    it('generate --dry-run checks and writes nothing', () => {
        const out = join(tmp, 'dry');
        const r = run('generate', domain, scenario, '--out', out, '--dry-run', '--json');
        expect(r.code).toBe(0);
        expect(r.json().dryRun).toBe(true);
        expect(r.json().summary.entities.length).toBe(5);
        expect(existsSync(out)).toBe(false);
    });

    it('generate writes by default what the model computes: the tables of the exact history, its refusals included, and certifies them', () => {
        const exact = join(tmp, 'exact-out');
        const planned = join(tmp, 'planned-out');
        const a = run('generate', domain, scenario, '--out', exact, '--format', 'json', '--seed', '7', '--json');
        const b = run('generate', domain, scenario, '--out', planned, '--format', 'json', '--seed', '7', '--history', 'planned', '--json');
        expect(b.code, b.err).toBe(0);
        // the certificate checks the scenario's promises on what the model computes, and says which it does not keep
        expect(a.json().certificate).toBeDefined();
        expect([0, 1]).toContain(a.code);
        const rows = (dir: string, t: string) => (JSON.parse(readFileSync(join(dir, `${t}.json`), 'utf8')) as unknown[]).length;
        const manifest = (dir: string) => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { tables: { name: string; rows: number }[] };
        // the reactions the model refuses (a payment that fails on an order no longer cancellable) are refusals of their own
        expect(rows(exact, 'synthy_rejections')).toBeGreaterThan(rows(planned, 'synthy_rejections'));
        for (const t of manifest(exact).tables) expect(rows(exact, t.name), t.name).toBe(t.rows);
    });

    it('generate --format json certifies, and verify re-certifies from the JSON files', () => {
        const out = join(tmp, 'json-out');
        // the generator's rows, which its certificate holds by construction: this test is about the JSON files
        const r = run('generate', domain, scenario, '--out', out, '--format', 'json', '--seed', '7', '--history', 'planned', '--json');
        expect(r.code, r.err).toBe(0);
        const j = r.json();
        expect(j.ok).toBe(true);
        expect(j.format).toBe('json');
        expect(j.seed).toBe('7');
        expect(j.certificate.passed).toBe(true);
        const files = readdirSync(out);
        expect(files.some(f => f.endsWith('.csv'))).toBe(false);
        expect(files).toContain('Order.json');
        expect(files).toContain('certificate.json');
        const rows = JSON.parse(readFileSync(join(out, 'Order.json'), 'utf8'));
        expect(rows.length).toBe(1200);
        expect(typeof rows[0].totalAmount_amount).toBe('number');
        expect(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')).format).toBe('json');
        const v = run('verify', out, '--json');
        expect(v.code, v.err).toBe(0);
        expect(v.json().certificate.passed).toBe(true);
        expect(v.json().format).toBe('json');
    });

    it('generate --no-verify writes CSV without a certificate; verify adds it', () => {
        const out = join(tmp, 'csv-out');
        const r = run('generate', domain, scenario, '--out', out, '--no-verify', '--json');
        expect(r.code, r.err).toBe(0);
        expect(r.json().verified).toBe(false);
        expect(existsSync(join(out, 'certificate.json'))).toBe(false);
        expect(existsSync(join(out, 'Order.csv'))).toBe(true);
        const v = run('verify', out);
        expect(v.code, v.err).toBe(0);
        expect(existsSync(join(out, 'certificate.json'))).toBe(true);
        expect(v.err).toContain('PASSED');
    });

    it('starter prints a feasible scenario for the domain', () => {
        const r = run('starter', domain, '--seed', '9', '--count', '40');
        expect(r.code, r.err).toBe(0);
        const s = r.json();
        expect(s.seed).toBe(9);
        expect(s.populations.map((p: { entity: string }) => p.entity).sort()).toEqual(['Customer', 'Order', 'OrderLine', 'Payment', 'Product']);
        expect(s.populations.find((p: { entity: string }) => p.entity === 'Order').count).toBe(40);
        writeFileSync(join(tmp, 'starter.synth.json'), r.out);
        expect(run('check', domain, join(tmp, 'starter.synth.json')).code).toBe(0);
    });
});

const synthScenario = resolve(root, 'examples/orders/orders.synth');
const synthParser = process.env.SPECY_SYNTH_CLI ?? resolve(root, '../metamodels/src/langium/specy-domain/out/cli/synth.js');

describe.skipIf(!existsSync(cli) || !existsSync(synthParser) || !existsSync(synthScenario))('cli with .synth scenarios', () => {
    it('check <scenario.synth> finds the domain through domain-source', () => {
        const r = run('check', synthScenario, '--json');
        expect(r.code).toBe(0);
        const j = r.json();
        expect(j.ok).toBe(true);
        expect(j.summary.order).toContain('Order');
    });

    it('check <domain> <scenario.synth> accepts the pair and notes a different model', () => {
        const r = run('check', domain, synthScenario);
        expect(r.code).toBe(0);
        expect(r.err).not.toContain('note:');
    });

    it('refuses a .synth the parser refuses, with its diagnostics', () => {
        const dir = mkdtempSync(join(tmpdir(), 'synthy-synth-'));
        try {
            writeFileSync(join(dir, 'orders.domain'), readFileSync(resolve(root, 'examples/orders/orders.domain')));
            writeFileSync(join(dir, 'bad.synth'), 'scenario Bad { domain-source "orders.domain" populations { Oder count 10 } }');
            const r = run('check', join(dir, 'bad.synth'));
            expect(r.code).toBe(2);
            expect(r.err).toContain("Did you mean 'Order'?");
            // as a document: the first error's code, each diagnostic as a located problem
            const j = run('check', join(dir, 'bad.synth'), '--json').json();
            expect(j.error.code).toBe('SYN-E001');
            expect(j.error.problems[0]).toMatch(/^1:\d+ \[error SYN-E001\] 'Oder' is not an entity/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('the bad-quarter example (written by the synth-design skill) checks and certifies', () => {
        const file = resolve(root, 'examples/orders/bad-quarter.synth');
        expect(run('check', file).code).toBe(0);
        const tmp = mkdtempSync(join(tmpdir(), 'synthy-badq-'));
        try {
            const g = run('generate', file, '--out', tmp, '--json');
            expect(g.code, g.err).toBe(0);
            const j = g.json();
            expect(j.certificate.passed).toBe(true);
            // the slide is exact: 195 000, 160 000, 140 000 EUR over 190, 165, 145 orders
            const counts = j.certificate.hard.filter((q: { description: string }) => / rows in month 2026-0[789] /.test(q.description));
            expect(counts.map((q: { observed: number }) => q.observed)).toEqual([190, 165, 145]);
        } finally {
            rmSync(tmp, { recursive: true, force: true });
        }
    });

    it('explain prints a code\'s rule and example, lists every code, refuses an unknown one', () => {
        const one = run('explain', 'E017');
        expect(one.code).toBe(0);
        expect(one.out).toMatch(/^SYN-E017 \(error\): /);
        expect(one.out).toContain('Does not:');
        const all = run('explain', '--all', '--json').json();
        expect(all.codes.length).toBeGreaterThan(25);
        expect(run('explain', 'SYN-E999').code).toBe(2);
    });

    it('generate writes load.sql and the traceability map; trace and export read the folder', () => {
        const tmp = mkdtempSync(join(tmpdir(), 'synthy-trace-'));
        const out = join(tmp, 'traced');
        const doc = JSON.parse(readFileSync(scenario, 'utf8'));
        doc.domain = domain;
        doc.outcomes.find((o: { kind: string }) => o.kind === 'mix').satisfies = ['REQ-ORD-014'];
        const file = join(tmp, 'traced.synth.json');
        writeFileSync(file, JSON.stringify(doc));
        const g = run('generate', file, '--out', out, '--json');
        expect(g.code, g.err).toBe(0);
        expect(g.json().traceability.summary).toMatchObject({ requirements: 1, verified: 1 });
        expect(readFileSync(join(out, 'load.sql'), 'utf8')).toContain(`CREATE OR REPLACE TABLE "Order" AS SELECT * FROM read_csv('Order.csv'`);
        const t = run('trace', out);
        expect(t.code).toBe(0);
        expect(t.out).toContain('| REQ-ORD-014 | verified |');
        const e = run('export', out, '--to', 'dbt', '--dest', join(tmp, 'dbt'), '--json');
        expect(e.code, e.err).toBe(0);
        expect(e.json()).toMatchObject({ ok: true, to: 'dbt', seeds: { Order: 'synthy_order' } });
        expect(readFileSync(join(tmp, 'dbt/synthy/traceability.json'), 'utf8')).toContain('"file": "seeds/synthy/synthy_order.csv"');
        expect(run('export', out, '--to', 'xlsx', '--dest', join(tmp, 'x')).code).toBe(2);
        rmSync(tmp, { recursive: true, force: true });
    });

    it('starter --format synth prints the language, and it parses back', () => {
        const r = run('starter', domain, '--format', 'synth', '--seed', '3');
        expect(r.code).toBe(0);
        expect(r.out).toMatch(/^scenario \w+( :: "[^"]*")? \{\n {4}domain-source "orders.domain"/);
        const dir = mkdtempSync(join(tmpdir(), 'synthy-starter-'));
        try {
            writeFileSync(join(dir, 'orders.domain'), readFileSync(resolve(root, 'examples/orders/orders.domain')));
            writeFileSync(join(dir, 'starter.synth'), r.out);
            const back = run('check', join(dir, 'starter.synth'), '--json');
            expect(back.code).toBe(0);
            expect(back.json().ok).toBe(true);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

const yamlScenario = resolve(root, 'examples/orders/orders.synth.yaml');

describe.skipIf(!existsSync(cli))('cli with JSON and YAML scenarios', () => {
    let tmp: string;
    beforeAll(() => {
        tmp = mkdtempSync(join(tmpdir(), 'synthy-formats-'));
    });
    afterAll(() => {
        rmSync(tmp, { recursive: true, force: true });
    });

    it('checks a JSON or YAML scenario alone: its domain key names the model', () => {
        for (const file of [yamlScenario, scenario]) {
            const r = run('check', file, '--json');
            expect(r.code, `${file}\n${r.err}`).toBe(0);
            expect(r.json().ok).toBe(true);
        }
    });

    it('falls back to the parsed model next to a missing .domain', () => {
        writeFileSync(join(tmp, 'orders.domain.json'), readFileSync(domain));
        const starter = run('starter', domain, '--format', 'yaml', '--seed', '5');
        expect(starter.code).toBe(0);
        expect(starter.out).toMatch(/^\$schema: https:\/\/specy\.ai\/schemas\/synth-scenario\/1\.json\n/);
        expect(starter.out).toContain('domain: orders.domain\n');
        writeFileSync(join(tmp, 'starter.synth.yaml'), starter.out);
        const r = run('check', join(tmp, 'starter.synth.yaml'));
        expect(r.code, r.err).toBe(0);
        expect(r.err).toContain('orders.domain.json');
    });

    it('reads the model as YAML too (specy-domain parse -f yaml)', () => {
        writeFileSync(join(tmp, 'orders.domain.yaml'), stringifyYaml(JSON.parse(readFileSync(domain, 'utf8'))));
        const r = run('check', join(tmp, 'orders.domain.yaml'), yamlScenario, '--json');
        expect(r.code, r.err).toBe(0);
    });

    it('converts between JSON and YAML, canonically', () => {
        const toYaml = run('convert', scenario, '--to', 'yaml');
        expect(toYaml.code).toBe(0);
        const expected = readFileSync(yamlScenario, 'utf8').split('\n').filter(l => !l.startsWith('# yaml-language-server')).join('\n').replace(/^parser:\n( {2}.*\n)+/m, '');
        expect(toYaml.out).toBe(expected);
        const out = join(tmp, 'back.synth.json');
        const toJson = run('convert', yamlScenario, '--out', out, '--json');
        expect(toJson.code).toBe(0);
        expect(toJson.json()).toMatchObject({ command: 'convert', ok: true, from: 'yaml', to: 'json' });
        const original = JSON.parse(readFileSync(scenario, 'utf8'));
        delete original.parser;
        expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual(original);
    });

    it('writes $schema as asked: a local copy, none, and a modeline for YAML editors', () => {
        const local = run('convert', scenario, '--to', 'json', '--schema', '../schema/synth-scenario.schema.json');
        expect(JSON.parse(local.out).$schema).toBe('../schema/synth-scenario.schema.json');
        expect(run('check', domain, writeTmp('local.synth.json', local.out)).code).toBe(0);
        expect(JSON.parse(run('convert', scenario, '--to', 'json', '--no-schema').out).$schema).toBeUndefined();
        const yaml = run('starter', domain, '--format', 'yaml', '--modeline', '../schema/synth-scenario.schema.json').out;
        expect(yaml.split('\n')[0]).toBe('# yaml-language-server: $schema=../schema/synth-scenario.schema.json');
    });

    const writeTmp = (name: string, text: string) => {
        const file = join(tmp, name);
        writeFileSync(file, text);
        return file;
    };

    it('writes .synth from JSON or YAML without the parser', () => {
        const r = run('convert', yamlScenario, '--to', 'synth');
        expect(r.code).toBe(0);
        expect(r.out).toMatch(/^scenario OrdersH1_2025 :: /);
        expect(r.out).toContain('delivered: 72%');
    });

    it('refuses a convert it cannot place, and a malformed document with its code', () => {
        expect(run('convert', scenario).code).toBe(2);
        expect(run('convert', scenario, '--out', join(tmp, 'x.txt')).code).toBe(2);
        writeFileSync(join(tmp, 'bad.synth.yaml'), 'domain: orders.domain\npopulations:\n  - entity: Order\n    cout: 3\n');
        const r = run('check', join(tmp, 'bad.synth.yaml'), '--json');
        expect(r.code).toBe(2);
        const j = r.json();
        expect(j).toMatchObject({ command: 'check', ok: false, error: { code: 'SYN-E022' } });
        expect(j.error.problems).toContain('populations[0] (Order): unknown key "cout". Did you mean "count"?');
    });

    it.skipIf(!existsSync(synthParser))('converts .synth to JSON and YAML through specy-synth', () => {
        const json = run('convert', synthScenario, '--to', 'json');
        expect(json.code, json.err).toBe(0);
        const original = JSON.parse(readFileSync(scenario, 'utf8'));
        delete original.parser;
        expect(JSON.parse(json.out)).toEqual(original);
        const yaml = run('convert', synthScenario, '--to', 'yaml');
        expect(yaml.code).toBe(0);
        expect(yaml.out).toBe(run('convert', scenario, '--to', 'yaml').out);
    });
});

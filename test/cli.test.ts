/**
 * The CLI as a process: exit codes, --json documents, --dry-run, --format json
 * round-tripping through verify, and the starter command. Runs dist/cli.js, so
 * `npm test` compiles first (pretest); skipped when dist is absent.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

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
        expect(old.out).toBe('');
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

    it('generate --format json certifies, and verify re-certifies from the JSON files', () => {
        const out = join(tmp, 'json-out');
        const r = run('generate', domain, scenario, '--out', out, '--format', 'json', '--seed', '7', '--json');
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

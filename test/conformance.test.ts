/**
 * The conformance suite of OPERATION_SEMANTICS.md (§13), run against this build's interpreter: a copy of the app's
 * `operation-semantics.conformance.json`, its models in parsed form and its runner, synced by
 * `npm run sync:fixtures` (test/fixtures/operation-semantics), with metamodels' exporter of acceptance tests bundled
 * in one file beside it, so that CI needs no sibling checkout. Every case passes, or is not applicable to the
 * language changes this build reads (BUILT_CHANGES); none fails, errs or is unsupported.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const runner = resolve(root, 'test/fixtures/operation-semantics/scripts/run-operation-semantics-suite.mjs');

describe('the conformance suite of the operation semantics', () => {
    it('passes every case that applies to this build', () => {
        expect(existsSync(resolve(root, 'dist/interpreter/index.js')), 'npm run build first').toBe(true);
        const dir = mkdtempSync(join(tmpdir(), 'opsem-'));
        try {
            const out = join(dir, 'results.json');
            // metamodels' exporter of acceptance tests, bundled beside the suite by the same sync, where the runner looks
            const env = { ...process.env, SPECY_METAMODELS: resolve(root, 'test/fixtures/operation-semantics/metamodels') };
            const r = spawnSync(process.execPath, [runner, '--synthesis', root, '--json', out], { encoding: 'utf8', maxBuffer: 1 << 26, env });
            const report = JSON.parse(readFileSync(out, 'utf8')) as { results: { id: string; result: string; mismatch?: string; why?: string }[] };
            const wrong = report.results.filter(x => !['pass', 'not applicable'].includes(x.result)).map(x => `${x.id} ${x.result}: ${x.mismatch ?? x.why ?? ''}`);
            expect(wrong, r.stdout).toEqual([]);
            expect(report.results.filter(x => x.result === 'pass').length).toBeGreaterThan(100);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }, 600_000);
});

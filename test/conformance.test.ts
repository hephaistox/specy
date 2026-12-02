/**
 * The conformance suite of the operation semantics (docs/OPERATION_SEMANTICS.md §13, conformance/), run against this
 * build's interpreter by the suite's own runner, its models in parsed form. The acceptance-test exporter its export
 * cases call is metamodels', bundled in one file by `npm run sync:fixtures` (test/fixtures/metamodels), so that CI
 * needs no sibling checkout. Every case passes, or is not applicable to the language changes this build reads
 * (BUILT_CHANGES); none fails, errs or is unsupported.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const runner = resolve(root, 'conformance/run-operation-semantics-suite.mjs');

describe('the conformance suite of the operation semantics', () => {
    it('passes every case that applies to this build', () => {
        expect(existsSync(resolve(root, 'dist/interpreter/index.js')), 'npm run build first').toBe(true);
        const dir = mkdtempSync(join(tmpdir(), 'opsem-'));
        try {
            const out = join(dir, 'results.json');
            // metamodels' exporter of acceptance tests, bundled by the fixtures sync where the runner looks for it
            const env = { ...process.env, SPECY_METAMODELS: resolve(root, 'test/fixtures/metamodels') };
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

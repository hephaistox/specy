/**
 * The browser bundle, in a real Chromium: generate from the orders example,
 * certify with DuckDB-wasm served from node_modules, and check that the browser
 * produced the very bytes Node produces for the same seed.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { startStatic, type StaticServer } from './static-server.js';
import { generate } from '../src/engine/generate.js';
import { parseScenario } from '../src/scenario/load.js';
import { toCsv } from '../src/emit/csv.js';
import { digest } from '../src/rng/hash.js';
import type { DomainModel } from '../src/domain/model.js';

const root = resolve(import.meta.dirname, '..');
const bundle = resolve(root, 'dist/bundle/synthy.js');
const duckdbDist = resolve(root, 'node_modules/@duckdb/duckdb-wasm/dist');

describe('synthy in Chromium', () => {
    let server: StaticServer;
    let browser: Browser;

    beforeAll(async () => {
        if (!existsSync(bundle)) throw new Error(`Build the browser bundle first: npm run build (missing ${bundle})`);
        server = await startStatic([
            { at: '/bundle', dir: resolve(root, 'dist/bundle') },
            { at: '/examples', dir: resolve(root, 'examples') },
            { at: '/duckdb', dir: duckdbDist },
        ]);
        browser = await chromium.launch();
    }, 60_000);

    afterAll(async () => {
        await browser?.close();
        await server?.close();
    });

    it('generates and certifies the orders example with self-hosted DuckDB, byte-identical to Node', async () => {
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
        await page.goto(`${server.url}/bundle/demo.html`);
        await page.waitForFunction(() => typeof (window as unknown as { Synthy?: unknown }).Synthy !== 'undefined');

        const result = await page.evaluate(async () => {
            const S = (window as unknown as { Synthy: typeof import('../src/browser.js') }).Synthy;
            const domain = await (await fetch('/examples/orders/orders.domain.json')).json();
            const scenario = S.parseScenario(await (await fetch('/examples/orders/orders.synth.json')).json());
            const report = S.check(domain, scenario);
            const t0 = performance.now();
            const dataset = S.generate(domain, scenario);
            const generateMs = performance.now() - t0;
            const digests: Record<string, string> = {};
            for (const t of dataset.tables) digests[t.name] = S.digest(S.toCsv(t));
            const engine = await S.createBrowserEngine({
                bundles: {
                    mvp: { mainModule: '/duckdb/duckdb-mvp.wasm', mainWorker: '/duckdb/duckdb-browser-mvp.worker.js' },
                    eh: { mainModule: '/duckdb/duckdb-eh.wasm', mainWorker: '/duckdb/duckdb-browser-eh.worker.js' },
                },
            });
            const t1 = performance.now();
            const cert = await S.certify(dataset, engine);
            const certifyMs = performance.now() - t1;
            await engine.close();
            const archive = S.datasetArchive(dataset, { certificate: cert, scenario });
            return {
                ok: report.ok,
                estimate: S.estimateRows(report.summary!).total,
                rows: Object.fromEntries(dataset.tables.map(t => [t.name, t.rows.length])),
                digests,
                passed: cert.passed,
                engine: cert.engine,
                hard: cert.summary.hard,
                advisory: cert.summary.advisory,
                // advisory questions (alert-level rules, agreements) may fail by design; hard ones may not
                failed: cert.hard.filter(r => !r.passed).map(r => `${r.id} ${r.description}: observed ${JSON.stringify(r.observed)} ${r.error ?? ''}`),
                broken: cert.advisory.filter(r => r.error !== undefined).map(r => `${r.id} ${r.description}: ${r.error}`),
                archiveBytes: archive.length,
                generateMs,
                certifyMs,
            };
        });
        expect(errors).toEqual([]);
        expect(result.ok).toBe(true);
        expect(result.failed).toEqual([]);
        expect(result.broken).toEqual([]);
        expect(result.passed).toBe(true);
        expect(result.hard.passed).toBe(result.hard.total);
        expect(result.engine).toMatch(/^duckdb-wasm .* \(browser\)$/);
        expect(result.rows.Order).toBe(1200);
        expect(result.estimate).toBeGreaterThanOrEqual(1200 + 200 + 60 + 1200);
        expect(result.archiveBytes).toBeGreaterThan(10_000);

        // the same seed in Node gives the same CSV bytes: one engine, two runtimes
        const domain = JSON.parse(readFileSync(resolve(root, 'examples/orders/orders.domain.json'), 'utf8')) as DomainModel;
        const scenario = parseScenario(JSON.parse(readFileSync(resolve(root, 'examples/orders/orders.synth.json'), 'utf8')));
        const nodeDataset = generate(domain, scenario);
        for (const t of nodeDataset.tables) expect(result.digests[t.name], t.name).toBe(digest(toCsv(t)));
        await page.close();
    }, 120_000);
});

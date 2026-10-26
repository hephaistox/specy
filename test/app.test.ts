/**
 * The Synthetic data tab of the Specy app, end to end in Chromium: the app is
 * served like serve.sh does (static files plus the two-call models API), the
 * orders .domain is parsed in the page by the Langium bundle, the starter
 * scenario checks feasible, Generate fills the tables, Verify gets a passing
 * certificate from DuckDB-wasm — whose worker and wasm are answered from
 * node_modules instead of jsDelivr, so the test needs no network.
 *
 * Skipped when the sibling specy-skill checkout is not there.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chromium, type Browser, type BrowserContext } from 'playwright';
import { existsSync, readFileSync, statSync, mkdirSync } from 'node:fs';
import { resolve, basename } from 'node:path';
import { startStatic, type StaticServer } from './static-server.js';

const root = resolve(import.meta.dirname, '..');
const ui = resolve(root, '../specy-skill/ui');
const domainFile = resolve(root, '../specy-skill/examples/ecommerce/v2/orders.domain');
const duckdbDist = resolve(root, 'node_modules/@duckdb/duckdb-wasm/dist');
const shots = process.env.SYNTHY_SHOTS ? resolve(process.env.SYNTHY_SHOTS) : undefined;
const available = existsSync(resolve(ui, 'index.html')) && existsSync(domainFile) && existsSync(resolve(ui, 'vendor/synthy.js'));

describe.skipIf(!available)('Synthetic data tab in the Specy app', () => {
    let server: StaticServer;
    let browser: Browser;
    let context: BrowserContext;

    beforeAll(async () => {
        const domainText = readFileSync(domainFile, 'utf8');
        server = await startStatic([{ at: '/', dir: ui }], (url, res) => {
            const json = (body: unknown) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); return true; };
            if (url.pathname === '/api/models') {
                return json({ tenant: { id: 'local', name: 'Local files' }, files: [{ org: 'local', name: basename(domainFile), kind: 'domain', size: statSync(domainFile).size, uploadedAt: new Date().toISOString() }] });
            }
            if (url.pathname === `/api/models/local/${basename(domainFile)}`) {
                res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
                res.end(domainText);
                return true;
            }
            if (url.pathname === '/api/me') return json({ user: { name: 'Local developer', email: 'dev@example.com', role: 'admin' }, tenant: { id: 'local', name: 'Local files' }, logoutUrl: null });
            return false;
        });
        browser = await chromium.launch();
        context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
        // DuckDB's worker and wasm, normally from jsDelivr, answered from node_modules
        await context.route('https://cdn.jsdelivr.net/**', async route => {
            const file = resolve(duckdbDist, basename(new URL(route.request().url()).pathname));
            if (!existsSync(file)) return route.abort();
            const type = file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript';
            await route.fulfill({ status: 200, contentType: type, body: readFileSync(file), headers: { 'Access-Control-Allow-Origin': '*' } });
        });
        if (shots) mkdirSync(shots, { recursive: true });
    }, 60_000);

    afterAll(async () => {
        await browser?.close();
        await server?.close();
    });

    it('checks, generates, verifies and offers the archive', async () => {
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        page.on('console', m => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push(m.text()); });
        await page.goto(`${server.url}/index.html`);
        await page.waitForFunction(() => document.querySelectorAll('#org-select option').length > 0);

        // the organization served from the .domain file (the samples of data.js have no source text)
        // a top-level `const` of a classic script: a global lexical binding, not a window property
        const orgId = await page.evaluate<string>('Object.keys(DOMAIN_TEXT)[0]');
        expect(orgId).toBeTruthy();
        await page.selectOption('#org-select', orgId);
        await page.click('.tab[data-view=synth]');

        // the Langium parse and the starter scenario
        await page.waitForSelector('.synth-domain .chip.ok', { timeout: 30_000 });
        await page.waitForSelector('.synth-verdict.ok', { timeout: 30_000 });
        const editor = await page.inputValue('#synth-editor');
        const starter = JSON.parse(editor);
        expect(starter.populations.map((p: { entity: string }) => p.entity).sort()).toEqual(['Customer', 'Order', 'OrderLine', 'Payment', 'Product']);
        expect(starter.populations.find((p: { entity: string }) => p.entity === 'OrderLine').per).toBe('Order');
        expect(starter.populations.find((p: { entity: string }) => p.entity === 'Payment')).toMatchObject({ per: 'Order', exactly: 1 });
        expect(await page.locator('#panel-label').textContent()).toBe('Scenario');
        expect(await page.locator('.synth-tree .tree-row.selected .row-name').textContent()).toBe('starter');
        if (shots) await page.screenshot({ path: resolve(shots, 'synth-1-check.png'), fullPage: true });

        // an impossible claim is a compiler error, with the remedy
        const broken = { ...starter, outcomes: [{ kind: 'share', dimension: 'Payment.method', values: { creditCard: 0.7, paypal: 0.5 } }] };
        await page.fill('#synth-editor', JSON.stringify(broken, null, 2));
        await page.waitForSelector('.synth-verdict.bad', { timeout: 10_000 });
        expect(await page.locator('.synth-conflicts .chip.req').first().textContent()).toMatch(/^SYN-E\d{3}$/);
        expect(await page.locator('[data-synth=generate]').isDisabled()).toBe(true);
        if (shots) await page.screenshot({ path: resolve(shots, 'synth-2-conflict.png'), fullPage: true });

        // back to a feasible scenario with a real outcome, then generate
        const good = { ...starter, outcomes: [{ kind: 'share', dimension: 'Payment.method', values: { creditCard: 0.6, paypal: 0.3, bankTransfer: 0.1 } }] };
        await page.fill('#synth-editor', JSON.stringify(good, null, 2));
        await page.waitForSelector('.synth-verdict.ok', { timeout: 10_000 });
        await page.click('[data-synth=generate]');
        await page.waitForSelector('.synth-tabs', { timeout: 30_000 });
        const tabs = await page.locator('.synth-tab').allTextContents();
        expect(tabs.some(t => t.startsWith('Order'))).toBe(true);
        expect(tabs.some(t => t.startsWith('synthy_events'))).toBe(true);
        expect(await page.locator('.synth-grid th .role.identity').count()).toBeGreaterThan(0);

        // verify: DuckDB-wasm answers every question
        await page.click('[data-synth=verify]');
        await page.waitForSelector('.synth-banner', { timeout: 120_000 });
        const banner = await page.locator('.synth-banner').textContent();
        expect(await page.locator('.synth-banner.pass').count(), banner ?? '').toBe(1);
        const hard = /hard (\d+)\/(\d+)/.exec(banner ?? '');
        expect(hard?.[1]).toBe(hard?.[2]);
        if (shots) await page.screenshot({ path: resolve(shots, 'synth-3-certificate.png'), fullPage: true });

        // the archive download
        const [download] = await Promise.all([page.waitForEvent('download'), page.click('[data-synth=zip]')]);
        expect(download.suggestedFilename()).toMatch(new RegExp(`^${orgId}-starter-seed42\\.zip$`));

        // the scenario survived in localStorage under its organization
        const stored = await page.evaluate((id: string) => localStorage.getItem(`specy-synth:${id}`), orgId);
        expect(JSON.parse(stored ?? '{}').scenarios.starter).toContain('"share"');
        expect(errors, errors.join('\n')).toEqual([]);
        await page.close();
    }, 180_000);
});

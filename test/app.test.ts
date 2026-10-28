/**
 * The Synthetic data tab of the Specy app, end to end in Chromium: the app is
 * served like serve.sh does (static files plus the two-call models API), the
 * orders .domain is parsed in the page by the Langium bundle, the starter
 * scenario is shown as .synth text and checks feasible, a broken outcome is an
 * error from the language's validator, Generate fills the tables, Verify gets a passing
 * certificate from DuckDB-wasm; the same scenario pasted as YAML or imported as
 * JSON is read, converted to .synth and downloaded in the three encodings — whose worker and wasm are answered from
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
        const starter = await page.inputValue('#synth-editor');
        expect(starter).toMatch(/^scenario \w+( :: "[^"]*")? \{\n {4}domain-source "[^"]+\.domain"/);
        for (const entity of ['Customer', 'Order', 'OrderLine', 'Payment', 'Product']) expect(starter).toMatch(new RegExp(`\\n {8}${entity} +(count \\d+|per \\w+)`));
        expect(starter).toMatch(/OrderLine +per Order \d+\.\.\d+/);
        expect(starter).toMatch(/Payment +per Order exactly 1/);
        expect(await page.locator('#panel-label').textContent()).toBe('Scenario');
        expect(await page.locator('.synth-tree .tree-row.selected .row-name').textContent()).toBe('starter');
        if (shots) await page.screenshot({ path: resolve(shots, 'synth-1-check.png'), fullPage: true });

        // an impossible claim is an error of the language, with the planner's code; an unknown
        // member is red with the closest name
        const withOutcomes = (outcomes: string) => starter.replace(/\n\}\s*$/, `\n    outcomes {\n${outcomes}\n    }\n}\n`);
        const broken = withOutcomes('        share Payment.method { creditCard: 70%  paypal: 50% }');
        await page.fill('#synth-editor', broken);
        await page.waitForSelector('.synth-verdict.bad', { timeout: 10_000 });
        expect(await page.locator('.synth-conflicts .chip.req').first().textContent()).toBe('SYN-E007');
        expect(await page.locator('[data-synth=generate]').isDisabled()).toBe(true);
        await page.fill('#synth-editor', withOutcomes('        share Payment.method { visa: 100% }'));
        await page.waitForFunction(() => /Did you mean|Known:/.test(document.querySelector('.synth-conflicts')?.textContent ?? ''), undefined, { timeout: 10_000 });
        if (shots) await page.screenshot({ path: resolve(shots, 'synth-2-conflict.png'), fullPage: true });

        // back to a feasible scenario with a real outcome, then generate
        await page.fill('#synth-editor', withOutcomes('        share Payment.method { creditCard: 60%  paypal: 30%  bankTransfer: 10% }'));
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
        // plausibility: reported in its own section, never gating
        expect(banner).toMatch(/plausibility \d+\/\d+/);
        expect(await page.locator('.synth-section-head', { hasText: 'Plausibility' }).count()).toBe(1);
        if (shots) await page.screenshot({ path: resolve(shots, 'synth-3-certificate.png'), fullPage: true });

        // the archive download
        const [download] = await Promise.all([page.waitForEvent('download'), page.click('[data-synth=zip]')]);
        expect(download.suggestedFilename()).toMatch(new RegExp(`^${orgId}-starter-seed42\\.zip$`));

        // the scenario survived in localStorage under its organization
        const stored = await page.evaluate((id: string) => localStorage.getItem(`specy-synth:${id}`), orgId);
        expect(JSON.parse(stored ?? '{}').scenarios.starter).toContain('share Payment.method');
        expect(errors, errors.join('\n')).toEqual([]);
        await page.close();
    }, 180_000);

    it('reads JSON and YAML, converts to .synth, imports and downloads all three', async () => {
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(`${server.url}/index.html`);
        await page.waitForFunction(() => document.querySelectorAll('#org-select option').length > 0);
        const orgId = await page.evaluate<string>('Object.keys(DOMAIN_TEXT)[0]');
        await page.selectOption('#org-select', orgId);
        await page.click('.tab[data-view=synth]');
        await page.waitForSelector('.synth-verdict.ok', { timeout: 30_000 });

        // the orders scenario as YAML, pasted: checked by synthy, marked as YAML
        const yaml = readFileSync(resolve(root, 'examples/orders/orders.synth.yaml'), 'utf8');
        await page.fill('#synth-editor', yaml);
        await page.waitForFunction(() => document.querySelector('#synth-format')?.textContent?.includes('YAML'), undefined, { timeout: 10_000 });
        await page.waitForSelector('.synth-verdict.ok', { timeout: 10_000 });
        if (shots) await page.screenshot({ path: resolve(shots, 'synth-4-yaml.png'), clip: { x: 290, y: 190, width: 1150, height: 420 } });

        // downloads in the three encodings, named after the scenario
        const download = async (format: string) => {
            const [d] = await Promise.all([page.waitForEvent('download'), page.click(`[data-synth=download][data-format=${format}]`)]);
            return { name: d.suggestedFilename(), text: readFileSync((await d.path())!, 'utf8') };
        };
        const asYaml = await download('yaml');
        expect(asYaml.name).toBe('starter.synth.yaml');
        expect(asYaml.text).toMatch(/^\$schema: https:\/\/specy\.ai\/schemas\/synth-scenario\/1\.json\nname: OrdersH1_2025\n/);
        expect(asYaml.text).not.toContain('parser:');
        const asJson = await download('json');
        expect(asJson.name).toBe('starter.synth.json');
        expect(JSON.parse(asJson.text).outcomes.map((o: { kind: string }) => o.kind)).toEqual(['curve', 'mix', 'share', 'rollup', 'rate']);
        const asSynth = await download('synth');
        expect(asSynth.name).toBe('starter.synth');
        expect(asSynth.text).toMatch(/^scenario OrdersH1_2025 :: /);

        // Convert to .synth: the text becomes the language and every name is resolved in the editor
        await page.click('[data-synth=tosynth]');
        await page.waitForFunction(() => (document.querySelector('#synth-editor') as HTMLTextAreaElement)?.value.startsWith('scenario OrdersH1_2025'), undefined, { timeout: 10_000 });
        await page.waitForSelector('.synth-verdict.ok', { timeout: 10_000 });
        expect(await page.locator('#synth-format').textContent()).toBe('');

        // a typo in a YAML key: the document problem, with its code and the closest key
        await page.fill('#synth-editor', 'domain: orders.domain\npopulations:\n  - entity: Order\n    cout: 3\n');
        await page.waitForSelector('.synth-verdict.bad', { timeout: 10_000 });
        expect(await page.locator('.synth-conflicts .chip.req').first().textContent()).toBe('SYN-E022');
        expect(await page.locator('.synth-conflicts').textContent()).toContain('Did you mean "count"?');
        expect(await page.locator('[data-synth=download][data-format=json]').isDisabled()).toBe(true);

        // Import: a JSON file becomes a new scenario, converted to .synth
        await page.setInputFiles('#synth-import', { name: 'orders.synth.json', mimeType: 'application/json', buffer: readFileSync(resolve(root, 'examples/orders/orders.synth.json')) });
        await page.waitForFunction(() => (document.querySelector('#synth-editor') as HTMLTextAreaElement)?.value.startsWith('scenario OrdersH1_2025'), undefined, { timeout: 10_000 });
        await page.waitForSelector('.synth-verdict.ok', { timeout: 10_000 });
        expect(await page.locator('.synth-tree .tree-row.selected .row-name').textContent()).toBe('orders');
        expect(await page.locator('#synth-status').textContent()).toContain('converted to .synth');
        if (shots) await page.screenshot({ path: resolve(shots, 'synth-5-import.png'), fullPage: true });
        expect(errors, errors.join('\n')).toEqual([]);
        await page.close();
    }, 120_000);
});

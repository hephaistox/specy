/**
 * The browser bundle, in a real Chromium: generate from the orders example,
 * certify with DuckDB-wasm served from node_modules, and check that the browser
 * produced the very bytes Node produces for the same seed; and that the bundle's
 * `toGeneration` writes the same generation document as Node.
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
import { toGeneration, type Generation } from '../src/emit/generation.js';
import { evaluateChecks } from '../src/rules/checks.js';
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

    it('writes the teaching example as the generation document Node writes, byte for byte', async () => {
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(`${server.url}/bundle/demo.html`);
        await page.waitForFunction(() => typeof (window as unknown as { Synthy?: unknown }).Synthy !== 'undefined');
        const text = await page.evaluate(async () => {
            const S = (window as unknown as { Synthy: typeof import('../src/browser.js') }).Synthy;
            const domain = await (await fetch('/examples/orders/orders.domain.json')).json();
            const scenario = S.parseScenario(await (await fetch('/examples/orders/teaching.synth.json')).json());
            return JSON.stringify(S.toGeneration(S.generate(domain, scenario), domain, { createdAt: '2026-11-10T09:00:00Z', name: 'teaching' }));
        });
        expect(errors).toEqual([]);
        const domain = JSON.parse(readFileSync(resolve(root, 'examples/orders/orders.domain.json'), 'utf8')) as DomainModel;
        const scenario = parseScenario(JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8')));
        expect(text).toBe(JSON.stringify(toGeneration(generate(domain, scenario), domain, { createdAt: '2026-11-10T09:00:00Z', name: 'teaching' })));
        await page.close();
    }, 60_000);

    it('evaluates the rules on a hand-edited generation as Node does', async () => {
        const domain = JSON.parse(readFileSync(resolve(root, 'examples/orders/orders.domain.json'), 'utf8')) as DomainModel;
        const scenario = parseScenario(JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8')));
        const gen = toGeneration(generate(domain, scenario), domain, { createdAt: '2026-11-10T09:00:00Z', name: 'teaching' });
        // an edit the rules catch: a line of 0 (a child entity of its order since M3, the rules' subject itself)
        const order = gen.individuals!.find(i => i.$entity === 'Order')!;
        const line = (order.lines as { $id: string; quantity: number }[])[0];
        line.quantity = 0;
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(`${server.url}/bundle/demo.html`);
        await page.waitForFunction(() => typeof (window as unknown as { Synthy?: unknown }).Synthy !== 'undefined');
        const inBrowser = await page.evaluate(
            async ({ gen, about }) => {
                const S = (window as unknown as { Synthy: typeof import('../src/browser.js') }).Synthy;
                const domain = await (await fetch('/examples/orders/orders.domain.json')).json();
                return JSON.stringify([S.evaluateChecks(gen, domain), S.evaluateChecks(gen, domain, { about })]);
            },
            { gen, about: [{ $ref: 'OrderLine', id: line.$id }] },
        );
        expect(errors).toEqual([]);
        const inNode = JSON.stringify([evaluateChecks(gen, domain), evaluateChecks(gen, domain, { about: [{ $ref: 'OrderLine', id: line.$id }] })]);
        expect(inBrowser).toBe(inNode);
        expect(JSON.parse(inNode)[1].checks.some((c: { holds: boolean }) => !c.holds)).toBe(true);
        await page.close();
    }, 60_000);

    it('gives the state as of every step, and what each step did, as Node does', async () => {
        const domain = JSON.parse(readFileSync(resolve(root, 'examples/orders/orders.domain.json'), 'utf8')) as DomainModel;
        const scenarioJson = JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8'));
        const gen = toGeneration(generate(domain, parseScenario(scenarioJson)), domain, { createdAt: '2026-11-10T09:00:00Z', name: 'teaching', scenario: { inline: scenarioJson } });
        const work = (S: Pick<typeof import('../src/browser.js'), 'timeline'>, g: typeof gen, d: DomainModel) => {
            const t = S.timeline(g, d);
            const out: unknown[] = [];
            for (let k = t.length; k >= 0; k--) out.push(t.at(k));
            for (let k = 1; k <= t.length; k++) out.push(t.describe(k));
            out.push(t.checksAt(Math.floor(t.length / 2)), t.sameValuesAt(Math.floor(t.length / 2)));
            return JSON.stringify(out);
        };
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(`${server.url}/bundle/demo.html`);
        await page.waitForFunction(() => typeof (window as unknown as { Synthy?: unknown }).Synthy !== 'undefined');
        const inBrowser = await page.evaluate(
            async ({ gen, source }) => {
                const S = (window as unknown as { Synthy: typeof import('../src/browser.js') }).Synthy;
                const domain = await (await fetch('/examples/orders/orders.domain.json')).json();
                return (0, eval)(`(${source})`)(S, gen, domain) as string;
            },
            { gen, source: work.toString() },
        );
        expect(errors).toEqual([]);
        expect(inBrowser).toBe(work(await import('../src/browser.js'), gen, domain));
        await page.close();
    }, 60_000);

    it('runs the operations of the model, its agenda and its report, as Node does (docs/OPERATION_SEMANTICS.md)', async () => {
        const domain = JSON.parse(readFileSync(resolve(root, 'examples/orders/orders.domain.json'), 'utf8')) as DomainModel;
        const scenarioJson = JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8'));
        const gen = toGeneration(generate(domain, parseScenario(scenarioJson)), domain, { createdAt: '2026-11-10T09:00:00Z', name: 'teaching', scenario: { inline: scenarioJson } });
        const work = (S: Pick<typeof import('../src/browser.js'), 'interpreter'>, g: typeof gen, d: DomainModel) => {
            const I = S.interpreter;
            const out: unknown[] = [];
            const orders = (g.individuals ?? []).filter(i => i.$entity === 'Order');
            let cur = g;
            for (const o of orders.slice(0, 3)) {
                const r = I.applyCommand(d, cur, { command: 'CancelOrder', arguments: { orderId: o.$id } }, { clock: '2026-11-10T10:00:00Z' });
                out.push(r.generation.log?.at(-1), r.error ?? null, r.offers ?? null);
                cur = r.generation;
            }
            out.push(I.agenda(d, cur, { clock: '2026-11-10T10:00:00Z' }));
            const q = I.runUntilQuiet(d, cur, {}, { clock: '2026-11-10T10:00:00Z' });
            out.push(q.generation.log?.slice(cur.log?.length ?? 0), q.messages ?? null);
            out.push(I.replay(d, q.generation).messages, I.report(d));
            return JSON.stringify(out);
        };
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(`${server.url}/bundle/demo.html`);
        await page.waitForFunction(() => typeof (window as unknown as { Synthy?: unknown }).Synthy !== 'undefined');
        const inBrowser = await page.evaluate(
            async ({ gen, source }) => {
                const S = (window as unknown as { Synthy: typeof import('../src/browser.js') }).Synthy;
                const domain = await (await fetch('/examples/orders/orders.domain.json')).json();
                return (0, eval)(`(${source})`)(S, gen, domain) as string;
            },
            { gen, source: work.toString() },
        );
        expect(errors).toEqual([]);
        expect(inBrowser).toBe(work(await import('../src/browser.js'), gen, domain));
        await page.close();
    }, 60_000);

    it('strips a stub\'s types as Node does, and refuses what is not erasable with the same words (one stripper)', async () => {
        const sources = [
            "import type { NotificationService_notifyCustomer, Customer } from '../orders.stub-types.ts';\n\nconst notify: NotificationService_notifyCustomer = (args, ctx) => {\n    const c = ctx.state.get('Customer', args.customerId) as Customer | null;\n    if (c === null) ctx.fail('gone');\n};\nexport default notify;\n",
            'enum Channel { Mail, Sms }\nexport default () => Channel.Mail;\n',
            'class C { constructor(private x: number) {} }\nexport default () => 1;\n',
            'export default () => {;\n',
        ];
        const work = (S: Pick<typeof import('../src/browser.js'), 'stripTypes'>, list: string[]) =>
            JSON.stringify(
                list.map(x => {
                    try {
                        return { code: S.stripTypes(x) };
                    } catch (e) {
                        return { refused: (e as Error).message };
                    }
                }),
            );
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(`${server.url}/bundle/demo.html`);
        await page.waitForFunction(() => typeof (window as unknown as { Synthy?: unknown }).Synthy !== 'undefined');
        const inBrowser = await page.evaluate(({ list, source }) => (0, eval)(`(${source})`)((window as unknown as { Synthy: unknown }).Synthy, list) as string, { list: sources, source: work.toString() });
        expect(errors).toEqual([]);
        const inNode = work(await import('../src/browser.js'), sources);
        expect(inBrowser).toBe(inNode);
        expect(JSON.parse(inNode).map((x: { code?: string; refused?: string }) => x.refused ?? 'ok')).toEqual(['ok', 'it uses an enum, which is not erasable TypeScript', 'it uses a parameter property, which is not erasable TypeScript', expect.stringMatching(/^it does not parse: /)]);
        await page.close();
    }, 60_000);

    it('lists the written stub a host ran, with the file, digest and author the host gave (R11.7), as Node does', async () => {
        const suite = JSON.parse(readFileSync(resolve(root, 'conformance/operation-semantics.conformance.json'), 'utf8'));
        const { givenGeneration } = await import(resolve(root, 'conformance/operation-semantics-given.mjs'));
        const c = suite.cases.find((x: { id: string }) => x.id.startsWith('11.01'));
        const g = givenGeneration(c, suite.fixtures);
        delete g.stubs;
        const model = suite.models[c.model].parsed;
        const stub = Object.values(c.given.stubs as Record<string, { file: string; source: string }>)[0];
        const inv = c.when.find((w: { invoke?: unknown }) => w.invoke).invoke;
        const sha256 = (await import('node:crypto')).createHash('sha256').update(stub.source).digest('hex');
        // the page's host answers by name; the files and their digest come with it, as a browser has no node:crypto
        const work = (S: Pick<typeof import('../src/browser.js'), 'interpreter'>, a: { g: Generation; model: DomainModel; stub: { file: string; source: string }; inv: { command: string; operation: string; arguments: Record<string, unknown> }; sha256: string }) => {
            const host = { has: (n: string) => n === 'NotificationService.notifyCustomer', call: () => ({ ok: true as const, value: undefined }) };
            const r = S.interpreter.applyCommand(a.model, a.g, a.inv, { stubs: host, stubSources: [{ file: a.stub.file, source: a.stub.source, author: 'human', sha256: a.sha256 }] });
            return JSON.stringify([r.generation.log?.at(-1)?.calls, r.generation.stubs ?? null]);
        };
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(`${server.url}/bundle/demo.html`);
        await page.waitForFunction(() => typeof (window as unknown as { Synthy?: unknown }).Synthy !== 'undefined');
        const args = { g, model, stub, inv, sha256 };
        const inBrowser = await page.evaluate(({ a, source }) => (0, eval)(`(${source})`)((window as unknown as { Synthy: unknown }).Synthy, a) as string, { a: args, source: work.toString() });
        expect(errors).toEqual([]);
        expect(inBrowser).toBe(work(await import('../src/browser.js'), args));
        expect(JSON.parse(inBrowser)[1]).toEqual([{ operation: 'NotificationService.notifyCustomer', file: stub.file, sha256, author: 'human' }]);
        await page.close();
    }, 60_000);

    it('applies, undoes and replays hand edits, and describes the slots, as Node does', async () => {
        const domain = JSON.parse(readFileSync(resolve(root, 'examples/orders/orders.domain.json'), 'utf8')) as DomainModel;
        const scenarioJson = JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8'));
        const gen = toGeneration(generate(domain, parseScenario(scenarioJson)), domain, { createdAt: '2026-11-10T09:00:00Z', name: 'teaching', scenario: { inline: scenarioJson } });
        const order = gen.individuals!.find(i => i.$entity === 'Order')!;
        const product = gen.individuals!.find(i => i.$entity === 'Product')!;
        // a line is a child entity of its order (M3): edited as a target of its own
        const line = (order.lines as { $id: string }[])[0];
        const at = '2026-11-10T10:00:00Z';
        const patches = [
            { op: 'set', target: { $ref: 'OrderLine', id: line.$id }, path: 'quantity', value: 0, at },
            { op: 'remove', target: { $ref: 'Product', id: product.$id }, at },
            { op: 'set', target: { $ref: 'Order', id: order.$id }, path: 'status', value: 'lost', at },
        ] as const;
        const work = (S: Pick<typeof import('../src/browser.js'), 'applyPatch' | 'undoLastPatch' | 'produceAgain' | 'toRecipeForm' | 'describeSlots'>, g: typeof gen, d: DomainModel) => {
            const out: unknown[] = [];
            let cur = g;
            for (const p of patches) {
                const r = S.applyPatch(cur, d, p as never);
                out.push(r);
                if (r.ok) cur = r.generation;
            }
            out.push(S.undoLastPatch(cur, d));
            const recipe = S.toRecipeForm(cur);
            out.push(recipe, recipe.ok ? S.produceAgain(recipe.generation, d) : null);
            out.push(S.describeSlots(d, 'Order'));
            return JSON.stringify(out);
        };
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(`${server.url}/bundle/demo.html`);
        await page.waitForFunction(() => typeof (window as unknown as { Synthy?: unknown }).Synthy !== 'undefined');
        const inBrowser = await page.evaluate(
            async ({ gen, source }) => {
                const S = (window as unknown as { Synthy: typeof import('../src/browser.js') }).Synthy;
                const domain = await (await fetch('/examples/orders/orders.domain.json')).json();
                // the same function, run on the bundle
                return (0, eval)(`(${source})`)(S, gen, domain) as string;
            },
            { gen, source: work.toString().replace(/\bpatches\b/g, JSON.stringify(patches)) },
        );
        expect(errors).toEqual([]);
        const inNode = work(await import('../src/browser.js'), gen, domain);
        expect(inBrowser).toBe(inNode);
        const results = JSON.parse(inNode) as { ok: boolean; reason?: string }[];
        expect(results.slice(0, 3).map(r => r.ok)).toEqual([true, true, false]);
        expect(results[3].ok && results[4].ok && results[5].ok).toBe(true);
        await page.close();
    }, 60_000);

    it('serves a model as its API through fetch, the same requests giving the generation Node gives (M14)', async () => {
        const fixture = (f: string) => JSON.parse(readFileSync(resolve(root, 'test/fixtures/roster', f), 'utf8')) as Record<string, unknown>;
        const input = {
            model: fixture('roster.domain.json'),
            openapi: fixture('roster.openapi.json'),
            twin: fixture('roster.twin.json'),
            stubSources: [{ file: 'roster.stubs/Numbers.next.ts', author: 'agent', sha256: '', source: "// written by an agent (specy:domain-stubs)\nconst next = (_args: unknown, ctx: { random: { int(min: number, max: number): number } }) => ({ value: 'p-' + ctx.random.int(0, 999999) });\nexport default next;\n" }],
        };
        // a page has no node:crypto and runs no file: the digest comes with the source, and the host is the page's own
        input.stubSources[0].sha256 = (await import('node:crypto')).createHash('sha256').update(input.stubSources[0].source).digest('hex');
        const work = async (S: Pick<typeof import('../src/browser.js'), 'twin' | 'interpreter'>, given: typeof input) => {
            const host = { has: (n: string) => n === 'Numbers.next', call: (_n: string, _a: unknown, ctx: { random: { int(lo: number, hi: number): number } }) => ({ ok: true as const, value: { value: 'p-' + ctx.random.int(0, 999999) } }) };
            const env = { stubs: host, stubSources: given.stubSources, stem: 'roster' };
            const twin = S.twin.createTwin(given.model as never, { twin: given.twin as never, openapi: given.openapi, world: 'empty', seed: 7, asOf: '2026-12-01T09:00:00Z', env, control: '/_twin' });
            const seen: unknown[] = [];
            const call = async (method: string, path: string, body?: unknown, session?: string) => {
                const r = await twin.fetch(new Request(`https://school.example${path}`, { method, headers: { 'content-type': 'application/json', ...(session ? { 'x-twin-session': session } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }));
                const text = await r.text();
                seen.push([method, path, r.status, r.headers.get('location'), text ? JSON.parse(text) : null]);
                return text ? (JSON.parse(text) as { data?: unknown }) : {};
            };
            await call('POST', '/api/members', { code: 'ada', mail: 'ada@example.com', nickname: 'Ada' });
            await call('POST', '/api/members', { code: 'bob', mail: 'bob@example.com' });
            await call('POST', '/api/members', { code: 'ada', mail: 'again@example.com' });
            await call('POST', '/api/courses', { code: 'ddd', title: 'Modelling' });
            await call('PUT', '/api/courses/ddd/seats/ada');
            await call('PUT', '/api/courses/ddd/seats/zed');
            const passes = (await call('POST', '/api/courses/ddd/passes')).data as { number: string }[];
            await call('POST', `/api/passes/${passes[0].number}/use`);
            await call('POST', `/api/passes/${passes[0].number}/use`);
            await call('GET', '/api/courses/ddd');
            await call('GET', '/api/members?mail=bob@example.com');
            await call('GET', '/api/health');
            await call('GET', '/api/members', undefined, 'another');
            await call('POST', '/_twin/clock', { by: 'PT1H' });
            const world = await twin.snapshot();
            const again = S.interpreter.reexecute(given.model as never, world, env);
            return JSON.stringify({ seen, world, divergences: (again.messages ?? []).filter(m => m.code === 'OPS-R04') });
        };
        const page = await browser.newPage();
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(`${server.url}/bundle/demo.html`);
        await page.waitForFunction(() => typeof (window as unknown as { Synthy?: unknown }).Synthy !== 'undefined');
        const inBrowser = await page.evaluate(
            async ({ given, source }) => {
                const S = (window as unknown as { Synthy: typeof import('../src/browser.js') }).Synthy;
                return (await (0, eval)(`(${source})`)(S, given)) as string;
            },
            { given: input, source: work.toString() },
        );
        expect(errors).toEqual([]);
        const inNode = await work(await import('../src/browser.js'), input);
        expect(JSON.parse(inBrowser)).toEqual(JSON.parse(inNode));
        expect(inBrowser).toBe(inNode);
        const told = JSON.parse(inNode) as { seen: [string, string, number][]; world: { log: unknown[] }; divergences: unknown[] };
        expect(told.seen.map(s => s[2])).toEqual([201, 201, 409, 201, 200, 404, 201, 200, 409, 200, 200, 501, 200, 200]);
        expect([told.world.log.length, told.divergences]).toEqual([9, []]);
        await page.close();
    }, 60_000);
});

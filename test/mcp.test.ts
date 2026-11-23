/**
 * `synthesis mcp` driven by the official Model Context Protocol client over
 * stdio: the handshake, the tool list, and the loop an agent runs (check a
 * scenario, read a conflict, explain it, generate, re-certify, trace, export),
 * plus the protocol's edges (version negotiation, unknown method, ping).
 * Runs dist/cli.js; skipped when dist is absent.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync, copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { handle, PROTOCOL_VERSIONS } from '../src/mcp/server.js';
import { findSynthParser } from '../src/node/inputs.js';

const root = resolve(import.meta.dirname, '..');
const cli = resolve(root, 'dist/cli.js');
const ordersJson = resolve(root, 'examples/orders/orders.synth.json');
const ordersSynth = resolve(root, 'examples/orders/orders.synth');
// The transport gives the server HOME, PATH and a few others, not this process's environment: pass on
// the parser overrides, so the server finds the parser findSynthParser() found here to decide the skips.
const parserEnv = Object.fromEntries(['SPECY_DOMAIN_CLI', 'SPECY_SYNTH_CLI'].flatMap(k => (process.env[k] ? [[k, process.env[k]]] : [])));

type Result = { structuredContent?: Record<string, any>; content: { type: string; text: string }[]; isError?: boolean };

describe.skipIf(!existsSync(cli))('mcp server', () => {
    let client: Client;
    let tmp: string;
    // a generate runs the exact history: more than the client's default minute on a loaded machine
    const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args }, undefined, { timeout: 600_000 })) as Result;

    beforeAll(async () => {
        tmp = mkdtempSync(join(tmpdir(), 'synthy-mcp-'));
        client = new Client({ name: 'synthy-test', version: '1.0.0' });
        await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp'], cwd: root, stderr: 'pipe', env: { ...getDefaultEnvironment(), ...parserEnv } }));
    });
    afterAll(async () => {
        await client?.close();
        rmSync(tmp, { recursive: true, force: true });
    });

    it('introduces itself and lists its tools with schemas', async () => {
        expect(client.getServerVersion()?.name).toBe('synthy');
        expect(client.getInstructions()).toContain('Never write rows yourself');
        const { tools } = await client.listTools();
        expect(tools.map(t => t.name).sort()).toEqual(['certify', 'check', 'codegen', 'convert', 'explain_conflict', 'export', 'generate', 'starter', 'trace']);
        for (const t of tools) expect(t.inputSchema.type).toBe('object');
        expect(tools.find(t => t.name === 'check')?.annotations?.readOnlyHint).toBe(true);
    });

    it('checks a sound scenario', async () => {
        const r = await call('check', { scenario: ordersJson });
        expect(r.isError).toBe(false);
        expect(r.structuredContent?.ok).toBe(true);
        expect(r.content[0].text).toMatch(/^OK: sound and feasible/);
    });

    it('answers an impossible scenario with conflicts, and explains them', async () => {
        const doc = JSON.parse(readFileSync(ordersJson, 'utf8'));
        doc.domain = resolve(root, 'examples/orders/orders.domain');
        doc.outcomes.push({ kind: 'mix', machine: 'Payment.PaymentLifecycle', values: { refunded: 0.15, captured: 0.85 } });
        const file = join(tmp, 'refunds.synth.json');
        writeFileSync(file, JSON.stringify(doc));
        const r = await call('check', { scenario: file });
        expect(r.structuredContent?.ok).toBe(false);
        const conflict = r.structuredContent!.conflicts.find((c: { code: string }) => c.code === 'SYN-E017');
        expect(conflict).toBeDefined();
        const x = await call('explain_conflict', { conflict });
        expect(x.structuredContent?.title).toMatch(/behaviour/);
        expect(x.content[0].text).toContain('Raised: ');
        const byCode = await call('explain_conflict', { code: 'e7' });
        expect(byCode.structuredContent?.code).toBe('SYN-E007');
        const all = await call('explain_conflict', {});
        expect(all.structuredContent?.codes.length).toBeGreaterThan(25);
    });

    it.skipIf(!findSynthParser())('answers a .synth that does not parse with located, coded diagnostics', async () => {
        copyFileSync(resolve(root, 'examples/orders/orders.domain'), join(tmp, 'orders.domain'));
        const file = join(tmp, 'typo.synth');
        writeFileSync(file, readFileSync(ordersSynth, 'utf8').replace('mix Order.OrderLifecycle', 'mix Oder.OrderLifecycle'));
        const r = await call('check', { scenario: file });
        expect(r.isError).toBe(false);
        expect(r.structuredContent?.ok).toBe(false);
        expect(r.structuredContent?.diagnostics[0]).toMatchObject({ severity: 'error', code: 'SYN-E001' });
        expect(r.content[0].text).toContain("Did you mean 'Order'?");
    });

    it('takes a scenario as text', async () => {
        const r = await call('check', { scenarioText: readFileSync(ordersJson, 'utf8'), domain: resolve(root, 'examples/orders/orders.domain.json') });
        expect(r.structuredContent?.ok).toBe(true);
        const missing = await call('check', { scenarioText: '{}' });
        expect(missing.isError).toBe(true);
        expect(missing.content[0].text).toContain('needs domain');
    });

    it('generates, re-certifies, traces and exports', async () => {
        const out = join(tmp, 'out');
        const g = await call('generate', { scenario: ordersJson, out });
        expect(g.isError).toBe(false);
        expect(g.structuredContent?.ok).toBe(true);
        expect(g.structuredContent?.certificate.failedHard).toEqual([]);
        expect(g.structuredContent?.files).toContain('load.sql');
        expect(g.structuredContent?.files).toContain('traceability.json');
        const c = await call('certify', { out });
        expect(c.structuredContent?.ok).toBe(true);
        const t = await call('trace', { out });
        expect(t.structuredContent?.tool).toBe('specy-synthy');
        const e = await call('export', { out, to: 'dbt', dest: join(tmp, 'dbt') });
        expect(e.structuredContent?.ok).toBe(true);
        expect(e.structuredContent?.seeds.Order).toBe('synthy_order');
        expect(existsSync(join(tmp, 'dbt/tests/synthy/synthy_q0001.sql'))).toBe(true);
    }, 600_000);

    it('writes a starter and converts it', async () => {
        const file = join(tmp, 'starter.synth.yaml');
        const s = await call('starter', { domain: resolve(root, 'examples/orders/orders.domain.json'), format: 'yaml', out: file });
        expect(s.structuredContent?.ok).toBe(true);
        expect(existsSync(file)).toBe(true);
        const c = await call('convert', { scenario: file, to: 'json' });
        expect(JSON.parse(c.structuredContent?.scenario).populations.length).toBeGreaterThan(0);
    });

    it('serves the scenario schema and the codes as resources', async () => {
        const { resources } = await client.listResources();
        expect(resources.map(r => r.uri)).toEqual(['synthy://schema/synth-scenario.json', 'synthy://codes']);
        const schema = await client.readResource({ uri: 'synthy://schema/synth-scenario.json' });
        expect(JSON.parse((schema.contents[0] as { text: string }).text).$id).toBe('https://specy.ai/schemas/synth-scenario/1.json');
    });

    it('reports a failing tool as a result, an unknown tool as a protocol error', async () => {
        const r = await call('certify', { out: join(tmp, 'nowhere') });
        expect(r.isError).toBe(true);
        expect(r.content[0].text).toContain('manifest.json');
        await expect(client.callTool({ name: 'nope', arguments: {} })).rejects.toThrow(/Unknown tool/);
    });
});

describe('mcp protocol edges', () => {
    it('negotiates the version: echoes one it knows, answers an unknown one with its newest', async () => {
        const known = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } });
        expect((known!.result as { protocolVersion: string }).protocolVersion).toBe('2025-06-18');
        const unknown = await handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '2099-01-01', capabilities: {}, clientInfo: { name: 't', version: '0' } } });
        expect((unknown!.result as { protocolVersion: string }).protocolVersion).toBe(PROTOCOL_VERSIONS[0]);
    });

    it('answers ping, ignores notifications, refuses unknown methods and malformed requests', async () => {
        expect(await handle({ jsonrpc: '2.0', id: 3, method: 'ping' })).toEqual({ jsonrpc: '2.0', id: 3, result: {} });
        expect(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeUndefined();
        expect((await handle({ jsonrpc: '2.0', id: 4, method: 'sampling/createMessage' }))!.error).toMatchObject({ code: -32601 });
        expect((await handle({ id: 5, method: 'ping' }))!.error).toMatchObject({ code: -32600 });
    });
});

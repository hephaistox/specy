#!/usr/bin/env node
/**
 * The cost of a request against the length of the log (ROADMAP, M14: "a long life, measured first").
 *
 *   node scripts/bench-twin.mjs [steps=1000,10000,100000] [--sample 200]
 *
 * The twin of test/fixtures/roster, from an empty world: members join until the log holds N steps, then `--sample`
 * requests of each kind are timed there: a command accepted, a command refused, a read, a list of 50.
 * Prints requests per second at each length. Build first (npm run build): it runs dist/.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const lengths = (args.find(a => /^\d+(,\d+)*$/.test(a)) ?? '1000,10000,100000').split(',').map(Number);
const sampleIdx = args.indexOf('--sample');
const sample = sampleIdx >= 0 ? Number(args[sampleIdx + 1]) : 200;

const { createTwin } = await import(path.join(root, 'dist/twin/index.js'));
const read = f => JSON.parse(readFileSync(path.join(root, 'test/fixtures/roster', f), 'utf8'));
const twin = createTwin(read('roster.domain.json'), { twin: read('roster.twin.json'), openapi: read('roster.openapi.json'), world: 'empty', seed: 1, asOf: '2026-01-01T00:00:00Z' });

const request = (method, url, body) => twin.fetch(new Request(`http://twin${url}`, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) }));
let members = 0;
const join = async () => {
    const n = ++members;
    const r = await request('POST', '/api/members', { code: `m-${n}`, mail: `m-${n}@example.com` });
    if (r.status !== 201) throw new Error(`join ${n}: ${r.status} ${await r.text()}`);
};
const rate = async (count, fn) => {
    const t0 = performance.now();
    for (let i = 0; i < count; i++) await fn(i);
    return Math.round(count / ((performance.now() - t0) / 1000));
};

console.log(`requests per second by the length of the log (sample of ${sample} each; roster fixture, memory store)`);
console.log(`${'steps'.padStart(8)}  ${'accepted'.padStart(9)}  ${'refused'.padStart(9)}  ${'read'.padStart(9)}  ${'list 50'.padStart(9)}  ${'fill s'.padStart(7)}  ${'heap MB'.padStart(7)}`);
let steps = 0;
for (const target of lengths) {
    const t0 = performance.now();
    while (steps < target) {
        await join();
        steps++;
    }
    const fill = ((performance.now() - t0) / 1000).toFixed(1);
    const accepted = await rate(sample, join);
    steps += sample;
    const refused = await rate(sample, async () => {
        const r = await request('POST', '/api/members', { code: 'm-1', mail: 'again@example.com' });
        if (r.status !== 409) throw new Error(`expected a refusal, got ${r.status}`);
    });
    steps += sample;
    const reads = await rate(sample, i => request('GET', `/api/members/m-${1 + (i % members)}`));
    const lists = await rate(sample, () => request('GET', '/api/members?limit=50'));
    globalThis.gc?.();
    console.log(`${String(target).padStart(8)}  ${String(accepted).padStart(9)}  ${String(refused).padStart(9)}  ${String(reads).padStart(9)}  ${String(lists).padStart(9)}  ${fill.padStart(7)}  ${String(Math.round(process.memoryUsage().heapUsed / 1e6)).padStart(7)}`);
}

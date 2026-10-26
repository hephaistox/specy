#!/usr/bin/env node
/**
 * Performance baseline: N orders with lines and payments from the orders
 * example, generated (not verified) with the starter scenario scaled up.
 *
 *   node scripts/bench.mjs [orders=100000] [--budget <ms>]
 *
 * Prints rows per table, wall time and heap; exits 1 when --budget is given
 * and the run took longer. Build first (npm run build): it runs dist/.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const n = Number(args.find(a => /^\d+$/.test(a)) ?? 100_000);
const budgetIdx = args.indexOf('--budget');
const budget = budgetIdx >= 0 ? Number(args[budgetIdx + 1]) : undefined;

const { starterScenario } = await import(path.join(root, 'dist/scenario/starter.js'));
const { generate } = await import(path.join(root, 'dist/engine/generate.js'));
const domain = JSON.parse(readFileSync(path.join(root, 'examples/orders/orders.domain.json'), 'utf8'));

const sc = starterScenario(domain, { until: new Date(Date.UTC(2025, 6, 1)) });
sc.populations = sc.populations.map(p =>
    p.entity === 'Order' ? { entity: 'Order', count: n }
    : p.entity === 'Customer' ? { entity: 'Customer', count: Math.max(50, Math.round(n / 10)) }
    : p.entity === 'Product' ? { entity: 'Product', count: Math.min(1000, Math.max(50, Math.round(n / 100))) }
    : p);

const t0 = performance.now();
const ds = generate(domain, sc);
const ms = Math.round(performance.now() - t0);
const rows = ds.tables.reduce((s, t) => s + t.rows.length, 0);
console.log(`${n} orders → ${rows} rows in ${ms} ms (${Math.round(rows / (ms / 1000))} rows/s), heap ${Math.round(process.memoryUsage().heapUsed / 1e6)} MB, ${ds.facts.length} facts`);
for (const t of ds.tables) console.log(`  ${t.name.padEnd(20)} ${String(t.rows.length).padStart(9)} rows`);
if (budget !== undefined && ms > budget) {
    console.error(`over budget: ${ms} ms > ${budget} ms`);
    process.exit(1);
}

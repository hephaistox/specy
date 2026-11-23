#!/usr/bin/env node
/**
 * Writes test/fixtures/inexact: the orders model where "Ship a confirmed order" sets shippedAt from its command
 * (`shippedAt = command.shippedAt`) and an invariant (shippedAfterCreation) reads it; and a generation of the
 * three-order teaching scenario on it, whose log does not record the value the command gave (exact: false, as a
 * hand-written story's steps). Before the ship step, the rule is not decided (cause inexact-at-step); from it, it is.
 * The instances page checks the positive case on it. Run after `npm run build`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { generate, toGeneration, parseScenario } = await import(path.join(root, 'dist/index.js'));
const m = JSON.parse(readFileSync(path.join(root, 'examples/orders/orders.domain.json'), 'utf8'));
const order = m.modules[0].definitions.entities.find(e => e.name === 'Order');
const ship = order.operations.find(o => o.name === 'Ship a confirmed order');
for (const x of ship.detail ?? []) if (x.kind === 'sets') for (const a of x.assignments ?? []) if (a.field === 'shippedAt') a.value = { path: 'command.shippedAt' };
order.invariants = [...(order.invariants ?? []), { name: 'shippedAfterCreation', description: 'An order ships after it is created', expression: { left: { path: 'shippedAt' }, op: '>=', right: { path: 'createdAt' } }, enforcement: 'rejection' }];
const json = JSON.parse(readFileSync(path.join(root, 'examples/orders/teaching.synth.json'), 'utf8'));
const g = toGeneration(generate(m, parseScenario(json)), m, { createdAt: '2026-11-10T19:00:00Z', name: 'orders-ship-from-command', scenario: { inline: json } });
for (const s of g.log) if (s.operation === 'Ship a confirmed order') s.changes = (s.changes ?? []).filter(c => c.path !== 'shippedAt');
g.description = "Three orders on the orders model where 'Ship a confirmed order' sets shippedAt from its command (shippedAt = command.shippedAt), which the log does not record, and the rule shippedAfterCreation reads it: before the ship step, shippedAt shows its final value, a value it did not have then, so the rule is not decided there (cause inexact-at-step); from the ship step on, it is decided.";
writeFileSync(path.join(root, 'test/fixtures/inexact/orders-ship.domain.json'), JSON.stringify(m, null, 2) + '\n');
writeFileSync(path.join(root, 'test/fixtures/inexact/orders-ship.generation.json'), JSON.stringify(g, null, 2) + '\n');
console.error('test/fixtures/inexact/orders-ship.{domain,generation}.json');

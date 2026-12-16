#!/usr/bin/env node
/**
 * What the generator writes for every example, as digests a change can be compared against: per example, each
 * table's row count and one digest per column, the generation document's log, checks and same values. Used to pin
 * the generator's outputs (test/fixtures/outputs.pinned.json, test/outputs.test.ts) and to say what a change moves.
 *
 *   node scripts/output-digests.mjs [--out FILE] [--compare FILE]
 *
 * Reads dist/ (npm run build first).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { outputDigests, compareDigests } from '../dist/node/digests.js';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const flag = name => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
};
const now = outputDigests(root);
const out = flag('--out');
if (out) writeFileSync(out, JSON.stringify(now, null, 2) + '\n');
const against = flag('--compare');
if (against) {
    const before = JSON.parse(readFileSync(against, 'utf8'));
    const moves = compareDigests(before, now);
    console.log(moves.length ? moves.join('\n') : 'nothing moved');
} else if (!out) console.log(JSON.stringify(now, null, 2));

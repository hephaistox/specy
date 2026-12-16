/**
 * The generator's outputs, pinned: for every example (each metamodels example with its starter scenario, the orders
 * scenarios, the shop's and the bakery's stories), each table's rows and columns, and the generation's log, checks
 * and same values, by digest (src/node/digests.ts). A change that moves what synthesis writes fails here and names
 * what moved, per example; once the move is intended and said (CHANGELOG), the pins are written again:
 *
 *   npm run build && node scripts/output-digests.mjs --out test/fixtures/outputs.pinned.json
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { compareDigests, outputDigests, type OutputDigests } from '../src/node/digests.js';

const root = resolve(import.meta.dirname, '..');

describe('what the generator writes for every example', () => {
    it('is what the pins say', () => {
        const pinned = JSON.parse(readFileSync(resolve(root, 'test/fixtures/outputs.pinned.json'), 'utf8')) as OutputDigests;
        expect(compareDigests(pinned, outputDigests(root))).toEqual([]);
    }, 600_000);
});

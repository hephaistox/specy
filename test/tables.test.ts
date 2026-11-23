/**
 * The tables follow the individuals (the lead's decision of 2026-11-23): a dataset's tables rendered from the
 * generation of its exact history (`tablesOf`, `exactDataset`) hold what its individuals hold, and its log tables
 * hold its steps. Read back as a generation, the tables give every slot of every instance the history holds.
 */
import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { exampleRuns } from '../src/node/digests.js';
import { generate } from '../src/engine/generate.js';
import { toGeneration } from '../src/emit/generation.js';
import { exactDataset } from '../src/interpreter/index.js';

const root = resolve(import.meta.dirname, '..');
const EXAMPLES = ['orders:teaching', 'starter:retail-media', 'starter:business-loan', 'bakery:story', 'shop:story'];

type Obj = Record<string, unknown>;
const empty = (v: unknown) => v === null || v === undefined || (Array.isArray(v) && v.length === 0) || (!!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 0);
// what a table holds of a value: its members, an instance's identity and slots; not its context, its label or its log-kept state
const canon = (v: unknown): unknown =>
    Array.isArray(v)
        ? v.map(canon)
        : v && typeof v === 'object'
          ? Object.fromEntries(
                Object.keys(v as Obj)
                    .sort()
                    .filter(k => !['$label', '$description', '$text', '$context'].includes(k) && !k.startsWith('$state'))
                    .map(k => [k, canon((v as Obj)[k])])
                    .filter(([, x]) => !empty(x)),
            )
          : v;

describe('the tables of an exact history', () => {
    for (const run of exampleRuns(root).filter(r => EXAMPLES.includes(r.name))) {
        it(`${run.name}: hold every slot of every instance it holds, and its steps`, () => {
            const d = run.domain();
            const scenario = run.scenario(d);
            const { dataset, generation } = exactDataset(d, scenario, generate(d, scenario), { createdAt: '2026-01-01T00:00:00Z' });
            const back = toGeneration(dataset, d, { createdAt: '2026-01-01T00:00:00Z' });
            const key = (i: Obj) => `${String(i.$entity)}\u0000${String(i.$id)}`;
            const read = new Map((back.individuals ?? []).map(i => [key(i as Obj), canon(i) as Obj]));
            expect((back.individuals ?? []).length).toBe((generation.individuals ?? []).length);
            const wrong: string[] = [];
            for (const ind of generation.individuals ?? []) {
                const want = canon(ind) as Obj;
                const got = read.get(key(ind as Obj));
                if (!got) {
                    wrong.push(`${key(ind as Obj)} is in no table`);
                    continue;
                }
                // a slot the instance holds is in the tables as it holds it (the reader may add one the tables imply)
                for (const [k, v] of Object.entries(want)) if (JSON.stringify(got[k]) !== JSON.stringify(v)) wrong.push(`${key(ind as Obj)}.${k}: ${JSON.stringify(v)?.slice(0, 80)} read back ${JSON.stringify(got[k])?.slice(0, 80)}`);
            }
            expect(wrong.slice(0, 3)).toEqual([]);
            // the log's tables: its accepted commands, its refusals (probes included), its transitions, its events
            const log = generation.log ?? [];
            const rows = (name: string) => dataset.tables.find(t => t.name === name)?.rows.length ?? 0;
            const has = (name: string) => dataset.tables.some(t => t.name === name);
            if (has('synthy_commands')) expect(rows('synthy_commands')).toBe(log.filter(s => s.kind === 'command' && s.outcome === 'accepted' && !s.probe && s.command).length);
            if (has('synthy_rejections')) expect(rows('synthy_rejections')).toBe(log.filter(s => s.kind === 'command' && s.outcome === 'rejected' && s.command).length);
            if (has('synthy_transitions')) expect(rows('synthy_transitions')).toBe(log.filter(s => s.outcome !== 'rejected').reduce((n, s) => n + (s.transitions?.length ?? (s.transition ? 1 : 0)), 0));
            if (has('synthy_events')) expect(rows('synthy_events')).toBe(log.filter(s => !s.probe).reduce((n, s) => n + (s.events?.length ?? 0), 0));
            // the manifest counts them
            for (const t of dataset.manifest.tables) expect(t.rows, t.name).toBe(rows(t.name));
        }, 300_000);
    }
});

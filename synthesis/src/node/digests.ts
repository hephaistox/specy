/**
 * What the generator writes for every example, as digests a change is compared against: per example, each table's
 * row count and one digest per column, and the generation document's log, checks and same values. The generator's
 * outputs are pinned with them (test/fixtures/outputs.pinned.json, test/outputs.test.ts), so that a change to what
 * it writes is seen, named per example, and written down (`node scripts/output-digests.mjs --compare …`).
 */
import { exactDataset } from '../interpreter/index.js';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DomainModel } from '../domain/model.js';
import { generate } from '../engine/generate.js';
import { loadScenario } from './inputs.js';
import { starterScenario } from '../scenario/starter.js';
import type { Scenario } from '../scenario/model.js';

export interface ExampleDigest {
    tables: Record<string, { rows: number; columns: Record<string, string> }>;
    generation: { steps: number; kinds: Record<string, number>; log: string; checks: number; checksDigest: string; sameValues: number; sameValuesDigest: string; individuals: number; individualsDigest: string };
    warnings: string[];
}

export type OutputDigests = Record<string, ExampleDigest>;

/** The examples whose outputs are pinned: each metamodels example with its starter scenario, the orders scenarios, the shop's and the bakery's stories. */
export function exampleRuns(root: string): { name: string; domain: () => DomainModel; scenario: (d: DomainModel) => Scenario }[] {
    const read = (f: string) => JSON.parse(readFileSync(f, 'utf8')) as unknown;
    const out: { name: string; domain: () => DomainModel; scenario: (d: DomainModel) => Scenario }[] = [];
    const domains = resolve(root, 'test/fixtures/domains');
    for (const f of readdirSync(domains).filter(x => x.endsWith('.domain.json')).sort()) {
        const file = resolve(domains, f);
        out.push({ name: `starter:${f.replace(/\.domain\.json$/, '')}`, domain: () => read(file) as DomainModel, scenario: d => starterScenario(d, { until: new Date(Date.UTC(2025, 6, 1)) }) });
    }
    const orders = resolve(root, 'examples/orders');
    for (const s of ['orders', 'teaching', 'rules', 'links']) {
        const file = resolve(orders, `${s}.synth.json`);
        if (existsSync(file)) out.push({ name: `orders:${s}`, domain: () => read(resolve(orders, 'orders.domain.json')) as DomainModel, scenario: () => loadScenario(file, {}) });
    }
    const shop = resolve(root, 'test/fixtures/shop');
    for (const s of ['story', 'feed', 'tags']) {
        const file = resolve(shop, `${s}.synth.json`);
        if (existsSync(file)) out.push({ name: `shop:${s}`, domain: () => read(resolve(shop, 'shop.domain.json')) as DomainModel, scenario: () => loadScenario(file, {}) });
    }
    const bakery = resolve(root, 'test/fixtures/bakery/bakery-story.synth.json');
    if (existsSync(bakery)) out.push({ name: 'bakery:story', domain: () => read(resolve(domains, 'bakery.domain.json')) as DomainModel, scenario: () => loadScenario(bakery, {}) });
    return out;
}

const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v, (_k, x) => (x instanceof Date ? x.toISOString() : x))).digest('hex').slice(0, 12);

export function exampleDigest(domain: DomainModel, scenario: Scenario): ExampleDigest {
    const drawn = generate(domain, scenario);
    // what synthesis writes: the tables and the generation of the history the generator planned, run through the
    // interpreter (phase 9; the tables follow the individuals, the lead's decision of 2026-11-23)
    const { dataset, generation: g } = exactDataset(domain, scenario, drawn, { createdAt: '2026-01-01T00:00:00Z' });
    const tables: ExampleDigest['tables'] = {};
    for (const t of dataset.tables) {
        const columns: Record<string, string> = {};
        for (const c of t.columns) columns[c.name] = sha(t.rows.map(r => r[c.name] ?? null));
        tables[t.name] = { rows: t.rows.length, columns };
    }
    const kinds: Record<string, number> = {};
    for (const s of g.log ?? []) {
        const k = `${s.kind}${s.outcome === 'rejected' ? ' rejected' : ''}`;
        kinds[k] = (kinds[k] ?? 0) + 1;
    }
    return {
        tables,
        generation: {
            steps: g.log?.length ?? 0,
            kinds,
            log: sha(g.log ?? []),
            checks: g.checks?.length ?? 0,
            checksDigest: sha(g.checks ?? []),
            sameValues: g.sameValues?.length ?? 0,
            sameValuesDigest: sha(g.sameValues ?? []),
            individuals: g.individuals?.length ?? 0,
            individualsDigest: sha(g.individuals ?? []),
        },
        warnings: [...new Set(dataset.warnings.map(w => w.code))].sort(),
    };
}

export function outputDigests(root: string): OutputDigests {
    const out: OutputDigests = {};
    for (const r of exampleRuns(root)) {
        const d = r.domain();
        out[r.name] = exampleDigest(d, r.scenario(d));
    }
    return out;
}

/** What moved from `before` to `after`, one line per example and part. */
export function compareDigests(before: OutputDigests, after: OutputDigests): string[] {
    const lines: string[] = [];
    for (const name of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
        const a = before[name];
        const b = after[name];
        if (!a || !b) {
            lines.push(`${name}: ${a ? 'gone' : 'new'}`);
            continue;
        }
        const moved: string[] = [];
        for (const t of [...new Set([...Object.keys(a.tables), ...Object.keys(b.tables)])].sort()) {
            const x = a.tables[t];
            const y = b.tables[t];
            if (!x || !y) {
                moved.push(`table ${t} ${x ? 'gone' : 'new'}`);
                continue;
            }
            const cols = [...new Set([...Object.keys(x.columns), ...Object.keys(y.columns)])].filter(c => x.columns[c] !== y.columns[c]);
            if (x.rows !== y.rows || cols.length) moved.push(`${t}${x.rows !== y.rows ? ` rows ${x.rows}→${y.rows}` : ''}${cols.length ? ` [${cols.join(', ')}]` : ''}`);
        }
        const ga = a.generation;
        const gb = b.generation;
        if (ga.log !== gb.log) moved.push(`log ${ga.steps}→${gb.steps} steps${JSON.stringify(ga.kinds) !== JSON.stringify(gb.kinds) ? ` (${JSON.stringify(ga.kinds)} → ${JSON.stringify(gb.kinds)})` : ''}`);
        if (ga.checksDigest !== gb.checksDigest) moved.push(`checks ${ga.checks}→${gb.checks}`);
        if (ga.sameValuesDigest !== gb.sameValuesDigest) moved.push(`same values ${ga.sameValues}→${gb.sameValues}`);
        if (JSON.stringify(a.warnings) !== JSON.stringify(b.warnings)) moved.push(`warnings ${a.warnings.join(' ')} → ${b.warnings.join(' ')}`);
        if (moved.length) lines.push(`${name}: ${moved.join('; ')}`);
    }
    return lines;
}

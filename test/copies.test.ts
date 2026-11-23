/**
 * Copies (SYNTH-METAMODEL.md, Copy), on a fictional shop (test/fixtures/shop): a Catalogue owns Product; a
 * Storefront holds ListedProduct, a read-only entity projected nightly from the published products, and
 * CatalogueEntry, read by synchronous query (no rows: a shelf's reference goes straight to the product).
 *
 * 1. The projection holds, at the end, a copy of each product its last run selected; each copy's fields are
 *    the product's.
 * 2. It lags: a product published between two runs is listed from the next run on, never before; the log says
 *    so with exact `refresh` steps naming the projection, its source and its adapter.
 * 3. The timeline shows a listed product absent until its refresh step (phase 5's criterion).
 * 4. A synchronous query keeps no rows: references point at the source.
 * 5. What does not hold is refused (SYN-E029) or said (SYN-W019).
 * 6. The certificate passes; the generation passes the metamodels validator.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { generate } from '../src/engine/generate.js';
import { check } from '../src/check/index.js';
import { parseScenario } from '../src/scenario/load.js';
import { toGeneration, type Generation, type GenerationIndividual } from '../src/emit/generation.js';
import { timeline } from '../src/edits/timeline.js';
import { describePath, fits } from '../src/edits/slots.js';
import { evaluateChecks } from '../src/rules/checks.js';
import { certify } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import type { SqlEngine } from '../src/verify/sql-engine.js';
import type { DomainModel } from '../src/domain/model.js';

const root = resolve(import.meta.dirname, '..');
const CREATED = '2026-11-10T09:00:00Z';
const domain = () => JSON.parse(readFileSync(resolve(root, 'test/fixtures/shop/shop.domain.json'), 'utf8')) as DomainModel;
const scenarioJson = () => JSON.parse(readFileSync(resolve(root, 'test/fixtures/shop/feed.synth.json'), 'utf8')) as Record<string, unknown> & { copies: Record<string, unknown>[] };
type Ind = GenerationIndividual;
const LAMP = 'b6f0c1e2-2f0d-4c55-9d9e-6a1f3f5b7c11';

describe('a projection follows its source at each run of its schedule', () => {
    const d = domain();
    const json = scenarioJson();
    const ds = generate(d, parseScenario(json));
    const g = toGeneration(ds, d, { createdAt: CREATED, scenario: { inline: json } });
    const of = (e: string) => g.individuals!.filter(i => i.$entity === e);
    const refreshes = g.log!.filter(s => s.kind === 'refresh');
    const publishedAt = new Map<string, string>();
    for (const s of g.log!) if (s.transition?.to === 'published' && s.about) publishedAt.set(String(s.about.id), s.at);
    const withdrawnAt = new Map<string, string>();
    for (const s of g.log!) if (s.transition?.to === 'withdrawn' && s.about) withdrawnAt.set(String(s.about.id), s.at);

    it('holds a copy of each product the last run selected, its fields copied', () => {
        const listed = of('ListedProduct');
        expect(listed.length).toBeGreaterThan(0);
        const products = new Map(of('Product').map(p => [String(p.$id), p]));
        const lastRun = refreshes.at(-1)!.at;
        for (const l of listed) {
            const p = products.get(String(l.$id))!;
            expect(p, String(l.$id)).toBeDefined();
            expect(l.title).toBe(p.name);
            expect(l.price).toBe((p.price as { amount: number }).amount);
            // published by the last run, and not withdrawn by then
            expect(publishedAt.get(String(p.$id))! <= lastRun).toBe(true);
            expect(!withdrawnAt.has(String(p.$id)) || withdrawnAt.get(String(p.$id))! > lastRun).toBe(true);
        }
        // and every product published and still so at the last run is listed
        const expected = of('Product').filter(p => publishedAt.has(String(p.$id)) && publishedAt.get(String(p.$id))! <= lastRun && !(withdrawnAt.has(String(p.$id)) && withdrawnAt.get(String(p.$id))! <= lastRun));
        expect(listed.map(l => String(l.$id)).sort()).toEqual(expected.map(p => String(p.$id)).sort());
    });

    it('lags: a product is listed from the first run after it is published, and unlisted from the first run after it is withdrawn', () => {
        expect(refreshes.length).toBeGreaterThan(3);
        const runs = refreshes.map(s => s.at);
        for (const s of refreshes) {
            expect(s).toMatchObject({ kind: 'refresh', exact: true, projection: { entity: 'ListedProduct', by: 'CatalogueFeed', source: { entity: 'Product' } } });
            expect(s.about).toBeUndefined();
            // no operation of the model ran: the projecting service is the projection's `by`
            expect(s.operation).toBeUndefined();
            expect(s.at.slice(11, 16)).toBe('02:00');
        }
        let created = 0;
        let removed = 0;
        for (const s of refreshes) {
            const before = runs.filter(r => r < s.at).at(-1) ?? '';
            for (const c of s.created ?? []) {
                created++;
                const p = publishedAt.get(String(c.id))!;
                // published after the previous run that changed something, by this run (a run that changed nothing is not a step)
                expect(p <= s.at).toBe(true);
                expect(p > before || before === '').toBe(true);
            }
            for (const r of s.removed ?? []) {
                removed++;
                expect(withdrawnAt.get(String(r.$id))! <= s.at).toBe(true);
                expect(r).toMatchObject({ $entity: 'ListedProduct', title: expect.any(String) });
            }
        }
        expect(created).toBeGreaterThan(0);
        expect(removed).toBeGreaterThan(0);
        // the folder holds the projection after its last run: the tables and the generation agree
        expect(ds.tables.find(t => t.name === 'ListedProduct')!.rows).toHaveLength(of('ListedProduct').length);
    });

    it('the timeline shows a listed product absent until its refresh step, as phase 5 asks', () => {
        const t = timeline(g, d);
        const first = refreshes[0];
        const id = String(first.created![0].id);
        const key = `ListedProduct:${id}`;
        // its product is published before the refresh, and the copy does not exist yet
        const publish = g.log!.find(s => s.transition?.to === 'published' && String(s.about?.id) === id)!;
        expect(publish.step).toBeLessThan(first.step);
        expect(t.absentAt(publish.step).notYet).toContain(key);
        expect(t.at(first.step - 1).some(i => i.$entity === 'ListedProduct' && String(i.$id) === id)).toBe(false);
        expect(t.at(first.step).some(i => i.$entity === 'ListedProduct' && String(i.$id) === id)).toBe(true);
        // what the step did: the copy created, about the whole projection
        expect(t.describe(first.step)).toMatchObject({ kind: 'refresh', created: [{ key }], exact: true });
        // the state at every step does not depend on how it was reached, here too
        const back = timeline(g, d);
        const seen = new Map<number, string>();
        for (let k = g.log!.length; k >= 0; k--) seen.set(k, JSON.stringify(back.at(k)));
        const fwd = timeline(g, d);
        for (let k = 0; k <= g.log!.length; k++) expect(JSON.stringify(fwd.at(k))).toBe(seen.get(k));
        expect(back.at(0).some(i => i.$entity === 'ListedProduct')).toBe(false);
    });

    it('writes a same value for each field a copy and its source still hold the same', () => {
        const listed = of('ListedProduct');
        const svs = (g.sameValues ?? []).filter(sv => sv.from.$ref === 'ListedProduct');
        expect(svs).toHaveLength(listed.length);
        for (const sv of svs) {
            // the sku is the product's identity, copied as the listing's: either side of a pair may be an identity
            expect(sv).toMatchObject({ to: { $ref: 'Product', id: sv.from.id }, pairs: [['sku', 'id'], ['title', 'name'], ['price', 'price.amount']], label: 'copied by CatalogueFeed' });
        }
        // the same values hold on the state they are written for, and the timeline keeps those that hold at a step
        const t = timeline(g, d);
        const k = refreshes[0].step;
        expect(t.sameValuesAt(k - 1).some(sv => sv.from.$ref === 'ListedProduct' && String(sv.from.id) === String(refreshes[0].created![0].id))).toBe(false);
    });

    it('at an earlier step, the timeline gives the same values of copies a later run removes (app-generation, seed 7)', () => {
        // the document describes the end: a copy removed by a later run has no same value in it, yet holds its source's
        // values from its run to its removal; the timeline derives them from the copy's fields and the identity it keeps
        const json7 = { ...scenarioJson(), seed: 7 };
        const g7 = toGeneration(generate(d, parseScenario(json7)), d, { createdAt: CREATED, scenario: { inline: json7 } });
        const t = timeline(g7, d);
        const removals = g7.log!.filter(s => s.kind === 'refresh' && s.removed?.length);
        expect(removals.length).toBeGreaterThan(0);
        let seen = 0;
        for (const r of removals) {
            for (const gone of r.removed!) {
                // a removed instance is written whole (`$entity`, `$id`), or as a reference
                const g0 = gone as { $ref?: string; id?: string | number; $entity?: string; $id?: string | number };
                const ref = { $ref: (g0.$ref ?? g0.$entity)!, id: (g0.id ?? g0.$id)! };
                const created = g7.log!.find(s => s.kind === 'refresh' && s.created?.some(c => c.$ref === ref.$ref && c.id === ref.id) && s.step < r.step)!;
                expect(created).toBeDefined();
                expect((g7.sameValues ?? []).some(sv => sv.from.$ref === ref.$ref && sv.from.id === ref.id)).toBe(false);
                for (const k of [created.step, r.step - 1]) {
                    const sv = t.sameValuesAt(k).find(x => x.from.$ref === ref.$ref && x.from.id === ref.id);
                    expect(sv, `${ref.$ref}:${ref.id} at ${k}`).toMatchObject({ to: { $ref: 'Product', id: ref.id }, label: 'copied by CatalogueFeed' });
                    expect(sv!.pairs.map(p => p.join('='))).toEqual(expect.arrayContaining(['title=name']));
                    seen++;
                }
                // removed: no pair any more
                expect(t.sameValuesAt(r.step).some(x => x.from.$ref === ref.$ref && x.from.id === ref.id)).toBe(false);
                // before its run: not there either
                expect(t.sameValuesAt(created.step - 1).some(x => x.from.$ref === ref.$ref && x.from.id === ref.id)).toBe(false);
            }
        }
        expect(seen).toBeGreaterThan(0);
        // the same at the step app-generation named: the run at 45 creates two copies the run at 53 removes
        const at45 = g7.log![44];
        if (at45.kind === 'refresh' && at45.created?.length === 2 && g7.log![52].removed?.length) {
            for (const c of at45.created!) expect(t.sameValuesAt(45).some(x => x.from.id === c.id && x.label === 'copied by CatalogueFeed')).toBe(true);
        }
    });

    it('a read-only entity read by synchronous query keeps no rows: a reference to it points at the source', () => {
        expect(of('CatalogueEntry')).toEqual([]);
        const shelves = of('Shelf');
        expect(shelves.length).toBe(5);
        const products = new Set(of('Product').map(p => String(p.$id)));
        for (const s of shelves) {
            expect((s.entry as { $ref: string }).$ref).toBe('Product');
            expect(products.has(String((s.entry as { id: unknown }).id))).toBe(true);
            // and the edit functions accept it: the reference accepts the classes of the context it is sourced from
            expect(fits(describePath(d, 'Shelf', 'entry')!, s.entry)).toBeUndefined();
        }
        const checks = evaluateChecks(g, d).checks.filter(c => c.about.$ref === 'Shelf' && !c.holds);
        expect(checks).toEqual([]);
    });
});

describe('a reference to an asynchronous projection points at the copy, and comes after it', () => {
    // the storefront's shelf cards reference a ListedProduct, a projection of the catalogue: a card points at the copy
    // the storefront holds (not at the product in the catalogue's context), and is put up only once that copy exists
    const d = domain();
    const storyJson = () => {
        const json = JSON.parse(readFileSync(resolve(root, 'test/fixtures/shop/story.synth.json'), 'utf8')) as Record<string, unknown> & { pins: Record<string, unknown>[]; populations: Record<string, unknown>[] };
        json.populations.push({ entity: 'ShelfCard', count: 25 });
        json.pins.push({ key: 'listedLamp', entity: 'ListedProduct', copyOf: 'lamp', label: 'The lamp on the site' });
        json.pins.push({ key: 'lampCard', entity: 'ShelfCard', label: 'The lamp card', values: { headline: 'Brass lamp, new' }, links: { listing: 'listedLamp' }, history: [{ state: 'shown', at: '2025-06-10T09:00:00Z' }] });
        return json;
    };
    const json = storyJson();
    const ds = generate(d, parseScenario(json));
    const g = toGeneration(ds, d, { createdAt: CREATED, scenario: { inline: json } });
    const cards = g.individuals!.filter(i => i.$entity === 'ShelfCard');
    const listed = new Set(g.individuals!.filter(i => i.$entity === 'ListedProduct').map(i => String(i.$id)));
    // the refresh step that last created each copy, and the step that puts up each card
    const createdBy = new Map<string, number>();
    for (const s of g.log!) if (s.kind === 'refresh') for (const c of s.created ?? []) createdBy.set(String(c.id), s.step);
    const putUp = new Map<string, number>();
    for (const s of g.log!) if (s.about?.$ref === 'ShelfCard' && s.transition?.from === '[*]') putUp.set(String(s.about.id), s.step);

    it('points every card at a copy the storefront holds, put up after the run that created it', () => {
        expect(cards).toHaveLength(25);
        for (const c of cards) {
            const ref = c.listing as { $ref: string; id: string };
            expect(ref.$ref).toBe('ListedProduct');
            expect(listed.has(String(ref.id)), String(ref.id)).toBe(true);
            expect(putUp.get(String(c.$id))!, `card ${String(c.$id)}`).toBeGreaterThan(createdBy.get(String(ref.id))!);
        }
    });

    it('the timeline shows the card absent until it is put up, and its copy there before it', () => {
        const t = timeline(g, d);
        for (const c of cards.slice(0, 5)) {
            const key = `ShelfCard:${String(c.$id)}`;
            const listing = `ListedProduct:${String((c.listing as { id: string }).id)}`;
            const k = putUp.get(String(c.$id))!;
            expect(t.absentAt(k - 1).notYet).toContain(key);
            expect(t.absentAt(k - 1).notYet).not.toContain(listing);
            expect(t.absentAt(k).notYet).not.toContain(key);
        }
    });

    it("links a pin to a projection's pin, the copy of the pinned product", () => {
        const card = cards.find(c => c.$label === 'The lamp card')!;
        expect(card.listing).toEqual({ $ref: 'ListedProduct', id: LAMP });
        expect(g.individuals!.find(i => i.$label === 'The lamp on the site')).toMatchObject({ $entity: 'ListedProduct', $id: LAMP });
    });

    it("refuses a pin that begins before the copy it references exists", () => {
        const early = storyJson();
        (early.pins.find(p => p.key === 'lampCard') as Record<string, unknown>).history = [{ state: 'shown', at: '2025-06-05T12:00:00Z' }];
        expect(() => generate(d, parseScenario(early))).toThrow(/Pin lampCard begins at 2025-06-05T12:00:00\.000Z, before the copy of ListedProduct it references exists \(2025-06-06T02:00:00\.000Z\)/);
    });

    it('the certificate checks the reference against the projection it holds', async () => {
        const engine = await createNodeEngine();
        try {
            const cert = await certify(ds, engine);
            const fk = cert.hard.filter(q => /ShelfCard/.test(q.description) && /ListedProduct/.test(q.description));
            expect(fk.length).toBeGreaterThan(0);
            expect(cert.hard.filter(q => !q.passed).map(q => q.description)).toEqual([]);
        } finally {
            await engine.close();
        }
    });
});

describe('copies that do not hold', () => {
    const d = domain();
    const conflicts = (mutate: (s: ReturnType<typeof scenarioJson>) => void) => {
        const s = scenarioJson();
        mutate(s);
        return check(d, parseScenario(s)).conflicts;
    };
    const codes = (cs: { code: string; severity: string; message: string }[]) => cs.map(c => `${c.code} ${c.message}`);

    it('refuses what a projection cannot be (SYN-E029)', () => {
        const cases: [string, (s: ReturnType<typeof scenarioJson>) => void, RegExp][] = [
            ['a projection on a writable entity', s => s.copies.push({ target: 'PriceTag', source: 'Product', refresh: { every: '1d' }, fields: [{ field: 'label', from: 'name' }] }), /PriceTag is not a read-only entity/],
            ['a schedule on a synchronous query', s => ((s.copies[1] as Record<string, unknown>).refresh = { every: '1d' }), /synchronous query: it keeps no copy/],
            ['a source outside the context the projection is sourced from', s => ((s.copies[0] as Record<string, unknown>).source = 'Shelf'), /sourced from Catalogue, and Shelf is not one of its classes/],
            ['a population on the projection', s => (s.populations as unknown[]).push({ entity: 'ListedProduct', count: 3 }), /no population or given of its own/],
            ['a field the target does not have', s => ((s.copies[0] as { fields: unknown[] }).fields.push({ field: 'colour', from: 'name' })), /ListedProduct has no field colour/],
            ['a path the source does not have', s => ((s.copies[0] as { fields: unknown[] }).fields.push({ field: 'title', from: 'label' })), /"label" does not resolve on Product/],
            ['a re-entry on a read-only entity', s => s.copies.push({ target: 'ListedProduct', source: 'Product', after: { min: '1h' }, fields: [{ field: 'title', from: 'name' }] }), /is a read-only entity: nobody types its rows again/],
            // a drift on a projection is no longer refused: a field the model maps may be written with its drift alone
            // (SYNTH-METAMODEL.md, Copy, since parser 2.1.0); the lending tests below draw one
        ];
        for (const [what, mutate, reason] of cases) {
            const cs = conflicts(mutate).filter(c => c.severity === 'error');
            expect(cs.map(c => c.code), what).toContain('SYN-E029');
            expect(codes(cs).join('\n'), what).toMatch(reason);
        }
    });

    it('says when an asynchronous projection has no schedule (SYN-W019), and copies at each change of its source, with no lag', () => {
        const s = scenarioJson();
        delete (s.copies[0] as Record<string, unknown>).refresh;
        expect(check(d, parseScenario(s)).conflicts.filter(c => c.code === 'SYN-W019')).toHaveLength(1);
        const g = toGeneration(generate(d, parseScenario(s)), d, { createdAt: CREATED });
        for (const r of g.log!.filter(x => x.kind === 'refresh')) {
            for (const c of r.created ?? []) {
                const publish = g.log!.find(x => x.transition?.to === 'published' && String(x.about?.id) === String(c.id))!;
                expect(r.at).toBe(publish.at);
            }
        }
    });

    it('the shop scenario is a document of the scenario schema, copies included', async () => {
        const { default: Ajv2020 } = await import('ajv/dist/2020.js');
        const validate = new Ajv2020({ allErrors: true, strict: false }).compile(JSON.parse(readFileSync(resolve(root, 'schema/synth-scenario.schema.json'), 'utf8')));
        expect(validate(scenarioJson()), JSON.stringify(validate.errors)).toBe(true);
    });

    it('reads the copies of a JSON scenario, and refuses one that is malformed (SYN-E022)', () => {
        const bad = scenarioJson();
        (bad.copies[0] as Record<string, unknown>).refresh = { every: 'nightly' };
        expect(() => parseScenario(bad)).toThrow(/a duration/);
        const where = scenarioJson();
        (where.copies[0] as Record<string, unknown>).where = 'status = = published';
        expect(() => parseScenario(where)).toThrow(/copies\[0\]\.where/);
        const both = scenarioJson();
        (both.copies[0] as Record<string, unknown>).after = { min: '1h' };
        expect(() => parseScenario(both)).toThrow(/refresh \(a projection\) or after \(a re-entry\), not both/);
    });
});

describe('the projection in the files and the document', () => {
    let engine: SqlEngine;
    let tmp: string;
    beforeAll(async () => {
        engine = await createNodeEngine();
        tmp = mkdtempSync(join(tmpdir(), 'synthy-copies-'));
    });
    afterAll(async () => {
        await engine?.close();
        rmSync(tmp, { recursive: true, force: true });
    });

    it('the certificate passes: the projection holds its copies unchanged', async () => {
        const d = domain();
        const ds = generate(d, parseScenario(scenarioJson()));
        const cert = await certify(ds, engine);
        expect(cert.hard.filter(r => !r.passed).map(r => `${r.id} ${r.description}`)).toEqual([]);
        expect(cert.passed).toBe(true);
    });

    const validator = resolve(root, '../metamodels/src/langium/specy-domain/out/cli/specy.js');
    it.skipIf(!existsSync(validator))('the generation passes the metamodels validator (GEN-*), refresh steps included', () => {
        const d = domain();
        const json = scenarioJson();
        const g: Generation = toGeneration(generate(d, parseScenario(json)), d, { createdAt: CREATED, scenario: { inline: json } });
        const file = join(tmp, 'shop.generation.json');
        writeFileSync(file, JSON.stringify(g, null, 2));
        const r = spawnSync(process.execPath, [validator, 'validate', file], { encoding: 'utf8' });
        expect(r.status, r.stdout + r.stderr).toBe(0);
        expect(g.log!.some((s: { kind: string }) => s.kind === 'refresh')).toBe(true);
        void (g.individuals as Ind[]);
    });
});

describe("a copy leaves to the model what its read-only entity says (parser 2.1.0, D10)", () => {
    // the lending library: ListedBook is sourced from Circulation.Book { title = name, location = shelf }, refreshed
    // every "0 6 * * *"; ShelfLabel { caption = name }, on change
    const lending = () => JSON.parse(readFileSync(resolve(root, 'test/fixtures/domains/lending.domain.json'), 'utf8')) as DomainModel;
    const scenario = (copies: unknown[]) =>
        parseScenario({ name: 'shelf', seed: 3, horizon: { from: '2026-01-01', to: '2026-02-01' }, populations: [{ entity: 'Book', count: 20 }], copies });
    const codes = (copies: unknown[]) => check(lending(), scenario(copies)).conflicts.filter(c => c.code === 'SYN-E029' || c.code === 'SYN-W019').map(c => `[${c.code}] ${c.message}`);

    it('takes the source, the fields and the schedule from the model', () => {
        expect(codes([{ target: 'ListedBook' }, { target: 'ShelfLabel' }])).toEqual([]);
        const d = lending();
        const ds = generate(d, scenario([{ target: 'ListedBook' }, { target: 'ShelfLabel' }]));
        const books = ds.tables.find(t => t.entity === 'Book')!.rows;
        const listed = ds.tables.find(t => t.entity === 'ListedBook')!.rows;
        // every book has a copy (no where), its title and location the book's name and shelf, its lendable copied by name
        expect(listed.length).toBe(books.length);
        for (const l of listed) {
            const b = books.find(x => x.id === l.id)!;
            expect([l.title, l.location, l.lendable]).toEqual([b.name, b.shelf, b.lendable]);
        }
        // the model's schedule: a run each day at 06:00 UTC
        const runs = (ds.refreshes ?? []).filter(r => r.projection === 'ListedBook').map(r => new Date(r.at).toISOString().slice(11, 16));
        expect(runs.length).toBeGreaterThan(0);
        expect(new Set(runs)).toEqual(new Set(['06:00']));
        expect(ds.tables.find(t => t.entity === 'ShelfLabel')!.rows.every(l => books.some(b => b.id === l.id && b.name === l.caption))).toBe(true);
    });

    it('a field written with its drift alone reads the field the model maps', () => {
        expect(codes([{ target: 'ListedBook', fields: [{ field: 'title', drift: { kind: 'retyped', rate: 0.5 } }] }])).toEqual([]);
        const ds = generate(lending(), scenario([{ target: 'ListedBook', fields: [{ field: 'title', drift: { kind: 'retyped', rate: 0.5 } }] }]));
        const books = ds.tables.find(t => t.entity === 'Book')!.rows;
        const listed = ds.tables.find(t => t.entity === 'ListedBook')!.rows;
        const differ = listed.filter(l => books.find(b => b.id === l.id)!.name !== l.title).length;
        expect(differ).toBeGreaterThan(0);
        expect(differ).toBeLessThan(listed.length);
        // the other mapped fields are copied as they are
        for (const l of listed) expect(l.location).toBe(books.find(b => b.id === l.id)!.shelf);
    });

    it('refuses what contradicts the model', () => {
        expect(codes([{ target: 'ListedBook', source: 'Loan' }])).toEqual(['[SYN-E029] The model sources ListedBook from Circulation.Book, not Loan: write ListedBook from Book, or leave from out.']);
        expect(codes([{ target: 'ListedBook', fields: [{ field: 'title', from: 'shelf' }] }])).toEqual(['[SYN-E029] The model maps ListedBook.title to Circulation.Book.name, not shelf: write title = name, or title alone.']);
        expect(codes([{ target: 'ListedBook', refresh: { every: '1d', at: '02:00' } }])).toEqual(['[SYN-E029] The model refreshes ListedBook every "0 6 * * *": the copy keeps its drift, and the schedule is the model\'s.']);
        expect(codes([{ target: 'ShelfLabel', refresh: { every: '6h' } }])).toEqual(['[SYN-E029] The model refreshes ShelfLabel on change: the copy keeps its drift, and the schedule is the model\'s.']);
        expect(codes([{ target: 'ListedBook', fields: [{ field: 'lendable', drift: { kind: 'retyped' } }, { field: 'nothing', drift: { kind: 'retyped' } }] }]).some(m => m.includes('ListedBook.nothing retyped: the model maps no source field to nothing'))).toBe(true);
    });

    it('a copy of a model that names no source entity still says which entity it copies', () => {
        // the shop's ListedProduct is sourced from a context only: no from is refused, as is a drift alone
        const shop = domain();
        const r = check(shop, parseScenario({ ...scenarioJson(), copies: [{ target: 'ListedProduct', fields: [] }] }));
        expect(r.conflicts.filter(c => c.code === 'SYN-E029').map(c => c.message)).toEqual(['ListedProduct from <Entity>: say which entity ListedProduct copies, or let the model say it, sourced-from <Context>.<Entity> on ListedProduct.']);
    });
});

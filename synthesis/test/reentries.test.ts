/**
 * Re-entries with drift (SYNTH-METAMODEL.md, Copy, Re-entry and Drift), on the fictional shop
 * (test/fixtures/shop/tags.synth.json): the staff type a price tag in by hand from each published product, an hour
 * to three days after it is published, retyping a quarter of the names, mistyping a tenth of the prices, never
 * writing the catalogue reference. The shop's agreement TagsMatchTheCatalogue (every tag names a product at its
 * price) is then broken by exactly those tags, by itself.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { generate } from '../src/engine/generate.js';
import { check } from '../src/check/index.js';
import { parseScenario } from '../src/scenario/load.js';
import { toGeneration, type GenerationIndividual } from '../src/emit/generation.js';
import { evaluateChecks } from '../src/rules/checks.js';
import { mistype, retype, retypeNumber } from '../src/engine/copies.js';
import { Anchor } from '../src/rng/anchor.js';
import type { DomainModel } from '../src/domain/model.js';

const root = resolve(import.meta.dirname, '..');
const CREATED = '2026-11-10T09:00:00Z';
const domain = () => JSON.parse(readFileSync(resolve(root, 'test/fixtures/shop/shop.domain.json'), 'utf8')) as DomainModel;
type Scn = Record<string, unknown> & { copies: Record<string, unknown>[]; populations: Record<string, unknown>[]; pins?: unknown[] };
const tagsJson = () => JSON.parse(readFileSync(resolve(root, 'test/fixtures/shop/tags.synth.json'), 'utf8')) as Scn;
type Ind = GenerationIndividual;
const decimals = (n: number) => (String(n).split('.')[1] ?? '').length;
const oneDigitApart = (v: number, n: number) => {
    const a = v.toFixed(decimals(n));
    const b = n.toFixed(decimals(n));
    return a.length === b.length && [...a].filter((c, i) => c !== b[i]).length === 1;
};
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

describe('a re-entry: rows typed again by hand, with the differences hand copies show', () => {
    const d = domain();
    const json = tagsJson();
    const ds = generate(d, parseScenario(json));
    const g = toGeneration(ds, d, { createdAt: CREATED, scenario: { inline: json } });
    const tags = g.individuals!.filter(i => i.$entity === 'PriceTag');
    const products = new Map(g.individuals!.filter(i => i.$entity === 'Product').map(p => [String(p.$id), p]));
    const link = ds.copies!.find(c => c.target === 'PriceTag')!;
    const sourceOf = new Map(link.pairs.map(([t, p]) => [String(t), products.get(String(p))!]));
    const publishedAt = new Map<string, string>();
    for (const s of g.log!) if (s.transition?.to === 'published' && s.about) publishedAt.set(String(s.about.id), s.at);

    it('types one tag per published product, an hour to three days after it is published, and never later than as-of', () => {
        expect(tags.length).toBeGreaterThan(10);
        expect(link.pairs).toHaveLength(tags.length);
        for (const t of tags) {
            const p = sourceOf.get(String(t.$id))!;
            const published = Date.parse(publishedAt.get(String(p.$id))!);
            const printed = Date.parse(String(t.printedAt));
            expect(printed - published).toBeGreaterThanOrEqual(3_600_000 - 1000);
            expect(printed - published).toBeLessThanOrEqual(3 * 86_400_000);
            expect(printed).toBeLessThanOrEqual(Date.parse('2025-07-01T00:00:00Z'));
        }
        // every product published early enough has its tag, once
        const tagged = new Set(link.pairs.map(([, p]) => String(p)));
        expect(tagged.size).toBe(tags.length);
        for (const [id, at] of publishedAt) if (Date.parse(at) + 3 * 86_400_000 < Date.parse('2025-07-01T00:00:00Z')) expect(tagged.has(id), id).toBe(true);
    });

    it('drifts as said: names retyped on some tags, prices mistyped on fewer, the catalogue reference never written', () => {
        const retyped = tags.filter(t => t.label !== sourceOf.get(String(t.$id))!.name);
        const mistyped = tags.filter(t => t.amount !== (sourceOf.get(String(t.$id))!.price as { amount: number }).amount);
        expect(retyped.length).toBeGreaterThan(0);
        expect(retyped.length).toBeLessThan(tags.length);
        expect(mistyped.length).toBeLessThan(retyped.length + tags.length / 4);
        for (const t of retyped) {
            // the same words, written differently: case, accents, spacing, order, an abbreviation
            const name = String(sourceOf.get(String(t.$id))!.name);
            const sameLetters = fold(String(t.label)) === fold(name) || [...fold(name)].sort().join('') === [...fold(String(t.label))].sort().join('') || fold(String(t.label)).length < fold(name).length;
            expect(sameLetters, `${t.label} / ${name}`).toBe(true);
        }
        for (const t of mistyped) {
            const b = (sourceOf.get(String(t.$id))!.price as { amount: number }).amount;
            expect(oneDigitApart(t.amount as number, b), `${t.amount} / ${b}`).toBe(true);
        }
        expect(tags.every(t => t.catalogueRef === null)).toBe(true);
    });

    it("breaks the shop's agreement on exactly the tags that drifted, by itself", () => {
        const checks = evaluateChecks(g, d).checks.filter(c => c.source?.kind === 'agreement' && c.source.name === 'TagsMatchTheCatalogue');
        expect(checks).toHaveLength(tags.length);
        const broken = new Set(checks.filter(c => !c.holds).map(c => String(c.about.id)));
        const drifted = new Set(tags.filter(t => {
            const p = sourceOf.get(String(t.$id))!;
            // a drifted tag still matches when another product holds its name and price
            const match = [...products.values()].some(q => q.name === t.label && (q.price as { amount: number }).amount === t.amount);
            return !match && (t.label !== p.name || t.amount !== (p.price as { amount: number }).amount);
        }).map(t => String(t.$id)));
        expect(broken).toEqual(drifted);
        expect(broken.size).toBeGreaterThan(0);
    });

    it('writes a same value for each field a tag and its product still hold the same, typed again', () => {
        for (const sv of (g.sameValues ?? []).filter(s => s.from.$ref === 'PriceTag')) {
            expect(sv.label).toBe('typed again from Product');
            const t = tags.find(x => x.$id === sv.from.id)!;
            const p = products.get(String(sv.to.id))!;
            for (const [a, b] of sv.pairs) {
                const va = a === 'label' ? t.label : t.amount;
                const vb = b === 'name' ? p.name : (p.price as { amount: number }).amount;
                expect(va).toBe(vb);
            }
        }
    });

    it('is the same for the same seed', () => {
        const again = toGeneration(generate(d, parseScenario(tagsJson())), d, { createdAt: CREATED, scenario: { inline: tagsJson() } });
        expect(JSON.stringify(again.individuals)).toBe(JSON.stringify(g.individuals));
    });

    it('retypes a text into the same words, and mistypes one character or digit', () => {
        const rng = new Anchor(1).stream('t');
        for (const text of ['Brass desk lamp', 'Élan Chair', 'Oak']) {
            const v = retype(text, rng);
            expect(v).not.toBe(text);
        }
        for (const n of [49.9, 120, 7, 0.25]) {
            const v = mistype(n, rng) as number;
            expect(v).not.toBe(n);
            // one digit differs once written at the source's precision (49.9 mistyped as 49.0 is the number 49)
            expect(oneDigitApart(v, n), `${v} / ${n}`).toBe(true);
        }
        const t = mistype('ABC123', rng) as string;
        expect([...t].filter((c, i) => c !== 'ABC123'[i])).toHaveLength(1);
        // a number retyped is rounded one place coarser; a round one reads the same
        expect([903.75, 903.7, 128, 120, 7].map(retypeNumber)).toEqual([903.8, 904, 130, 120, 7]);
    });

    it("creates a stock card by its machine's start transition at the copy's instant, caused by the product's creation", () => {
        const cards = g.individuals!.filter(i => i.$entity === 'StockCard');
        const cardLink = ds.copies!.find(c => c.target === 'StockCard')!;
        expect(cards.length).toBeGreaterThan(20);
        expect(cardLink.pairs).toHaveLength(cards.length);
        const created = new Map<string, (typeof g.log)[number]>();
        for (const s of g.log!) if (s.about?.$ref === 'Product' && s.transition?.from === '[*]') created.set(String(s.about.id), s);
        cardLink.pairs.forEach(([cardId, productId]) => {
            const opening = g.log!.filter(s => s.about?.$ref === 'StockCard' && s.about.id === cardId)[0];
            expect(opening.operation).toBe('Open a stock card');
            expect(opening.transition).toMatchObject({ from: '[*]', to: 'open' });
            const card = cards.find(c => c.$id === cardId)!;
            expect(card.openedAt).toBe(opening.at);
            const cause = created.get(String(productId))!;
            expect(opening.causedBy).toEqual({ step: cause.step, event: 'ProductCreated' });
            const delay = Date.parse(opening.at) - Date.parse(cause.at);
            expect(delay).toBeGreaterThanOrEqual(86_400_000 - 1000);
            expect(delay).toBeLessThanOrEqual(2 * 86_400_000);
        });
        // a price tag has no machine and the model declares no operation creating it: no step, it exists from step 0
        expect(g.log!.some(s => s.about?.$ref === 'PriceTag')).toBe(false);
    });

    it('is caused by the transition into the selected state when the where starts to hold there', () => {
        const s = tagsJson();
        s.copies[1].where = 'status = published';
        const g2 = toGeneration(generate(d, parseScenario(s)), d, { createdAt: CREATED, scenario: { inline: s } });
        const openings = g2.log!.filter(x => x.about?.$ref === 'StockCard' && x.transition?.from === '[*]');
        expect(openings.length).toBeGreaterThan(10);
        for (const o of openings) {
            const cause = g2.log![o.causedBy!.step - 1];
            expect(cause.transition).toMatchObject({ machine: 'ProductLifecycle', to: 'published' });
            expect(o.causedBy!.event).toBe('ProductPublished');
        }
    });
});

describe('an omitted field breaks an agreement by itself: `exists … where` reads as SQL', () => {
    // the lead's ruling: an element on which the condition is unknown (a null) is not selected, so `exists` over none
    // selected is false; `every` reads such an element as no counterexample; a slot not held still decides nothing
    const d = domain();
    const json = tagsJson();
    const g = toGeneration(generate(d, parseScenario(json)), d, { createdAt: CREATED, scenario: { inline: json } });
    const withPredicate = (predicate: unknown) => {
        const copy = JSON.parse(JSON.stringify(d)) as DomainModel;
        const visit = (o: unknown): void => {
            if (!o || typeof o !== 'object') return;
            const r = o as Record<string, unknown>;
            if (r.kind === 'agreement' && r.name === 'TagsMatchTheCatalogue') r.predicate = predicate;
            else Object.values(r).forEach(visit);
        };
        visit(copy);
        return copy;
    };
    const agreement = (dm: DomainModel, gen = g) => evaluateChecks(gen, dm);
    const refEquals = { left: { path: 'p.name' }, op: '=', right: { path: 't.catalogueRef' } };
    const tags = g.individuals!.filter(i => i.$entity === 'PriceTag');

    it('no product carries a reference no tag holds: every tag breaks it', () => {
        const r = agreement(withPredicate({ kind: 'every', variable: 't', collection: 'PriceTags', body: { kind: 'exists', variable: 'p', collection: 'Products', predicate: refEquals } }));
        const checks = r.checks.filter(c => c.source?.name === 'TagsMatchTheCatalogue');
        expect(checks).toHaveLength(tags.length);
        expect(checks.every(c => !c.holds)).toBe(true);
    });

    it('every reads an unknown element as no counterexample', () => {
        const r = agreement(withPredicate({ kind: 'every', variable: 't', collection: 'PriceTags', body: { kind: 'every', variable: 'p', collection: 'Products', body: refEquals } }));
        const checks = r.checks.filter(c => c.source?.name === 'TagsMatchTheCatalogue');
        expect(checks).toHaveLength(tags.length);
        expect(checks.every(c => c.holds && /unknown/.test(c.detail ?? ''))).toBe(true);
    });

    it('a slot the document does not hold decides nothing', () => {
        const partial = JSON.parse(JSON.stringify(g)) as typeof g;
        const first = partial.individuals!.find(i => i.$entity === 'PriceTag')!;
        delete (first as Record<string, unknown>).catalogueRef;
        const r = agreement(withPredicate({ kind: 'every', variable: 't', collection: 'PriceTags', body: { kind: 'exists', variable: 'p', collection: 'Products', predicate: refEquals } }), partial);
        const checks = r.checks.filter(c => c.source?.name === 'TagsMatchTheCatalogue');
        expect(checks).toHaveLength(tags.length - 1);
        expect(checks.some(c => c.about.id === first.$id)).toBe(false);
        expect(r.unreadable.find(u => u.source.name === 'TagsMatchTheCatalogue')).toMatchObject({ instances: 1, cause: 'not-held', slot: 'catalogueRef', about: [{ $ref: 'PriceTag', id: first.$id }] });
    });
});

describe('re-entries that do not hold', () => {
    const d = domain();
    const errors = (mutate: (s: Scn) => void) => {
        const s = tagsJson();
        mutate(s);
        return check(d, parseScenario(s)).conflicts.filter(c => c.severity === 'error').map(c => `${c.code} ${c.message}`);
    };
    it('refuses drift a field cannot take, a population of its own, a pin of it (SYN-E029, SYN-E028)', () => {
        const fields = (s: Scn) => s.copies[0].fields as Record<string, unknown>[];
        expect(errors(s => fields(s).push({ field: 'printedAt', from: 'createdAt', drift: { kind: 'retyped' } })).join('\n')).toMatch(/SYN-E029 retyped is for a text or a number: PriceTag.printedAt is neither/);
        expect(errors(s => fields(s).push({ field: 'printedAt', from: 'createdAt', drift: { kind: 'mistyped', rate: 0.1 } })).join('\n')).toMatch(/SYN-E029 mistyped is for a text or a number/);
        expect(errors(s => (fields(s)[1].drift = { kind: 'retyped' }))).toEqual([]);
        expect(errors(s => s.populations.push({ entity: 'PriceTag', count: 3 })).join('\n')).toMatch(/SYN-E029 PriceTag's rows are typed again from Product: it has no population or given of its own/);
        expect(errors(s => (s.pins = [{ key: 'tag', entity: 'PriceTag' }])).join('\n')).toMatch(/SYN-E028 Pin tag: PriceTag's rows are typed again from Product/);
    });
});

describe('the re-entry in the document', () => {
    let tmp: string;
    beforeAll(() => {
        tmp = mkdtempSync(join(tmpdir(), 'synthy-reentries-'));
    });
    afterAll(() => {
        rmSync(tmp, { recursive: true, force: true });
    });
    const validator = resolve(root, '../metamodels/src/langium/specy-domain/out/cli/specy.js');
    it.skipIf(!existsSync(validator))('passes the metamodels validator (GEN-*)', () => {
        const d = domain();
        const g = toGeneration(generate(d, parseScenario(tagsJson())), d, { createdAt: CREATED, scenario: { inline: tagsJson() } });
        const file = join(tmp, 'tags.generation.json');
        writeFileSync(file, JSON.stringify(g, null, 2));
        const r = spawnSync(process.execPath, [validator, 'validate', file], { encoding: 'utf8' });
        expect(r.status, r.stdout + r.stderr).toBe(0);
        void (g.individuals as Ind[]);
    });
});

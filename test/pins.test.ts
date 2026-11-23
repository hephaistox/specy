/**
 * Pins (SYNTH-METAMODEL.md, Pin), on the fictional shop (test/fixtures/shop/story.synth.json): the individuals a
 * story is about, among the rows the generator draws around them.
 *
 * 1. A pin's identity, values and links are fixed; its other slots are drawn; drawn rows never take a pin's
 *    identity; the same seed gives the same pins and the same rows.
 * 2. A pin joins its population (a count counts it; a row source with pins only has exactly them).
 * 3. A history is the pin's walk at its instants; a state stated without a history is where its walk ends.
 * 4. A pin in an owner is one of its first owned parts, within the `per` range.
 * 5. A value taken from another pin is a same value; labels, descriptions and notes are written.
 * 6. What does not fit is refused (SYN-E027, SYN-E028); what breaks a rule is kept and said (SYN-W018).
 * 7. The certificate passes; the generation passes the metamodels validator; the timeline steps through it.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { generate } from '../src/engine/generate.js';
import { check } from '../src/check/index.js';
import { parseScenario } from '../src/scenario/load.js';
import { toGeneration, type Generation, type GenerationIndividual, type GenerationRef } from '../src/emit/generation.js';
import { timeline } from '../src/edits/timeline.js';
import { replay } from '../src/interpreter/index.js';
import { evaluateChecks, evaluateNextPreconditions } from '../src/rules/checks.js';
import { certify } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import type { SqlEngine } from '../src/verify/sql-engine.js';
import type { DomainModel } from '../src/domain/model.js';

const root = resolve(import.meta.dirname, '..');
const CREATED = '2026-11-10T09:00:00Z';
const LAMP = 'b6f0c1e2-2f0d-4c55-9d9e-6a1f3f5b7c11';
const domain = () => JSON.parse(readFileSync(resolve(root, 'test/fixtures/shop/shop.domain.json'), 'utf8')) as DomainModel;
type Story = Record<string, unknown> & { pins: Record<string, unknown>[]; populations: Record<string, unknown>[]; outcomes?: unknown[] };
const story = () => JSON.parse(readFileSync(resolve(root, 'test/fixtures/shop/story.synth.json'), 'utf8')) as Story;
const make = (json: Story) => toGeneration(generate(domain(), parseScenario(json)), domain(), { createdAt: CREATED, scenario: { inline: json } });
type Ind = GenerationIndividual;

describe('pins: the individuals a story is about', () => {
    const json = story();
    const g = make(json);
    const of = (e: string) => g.individuals!.filter(i => i.$entity === e);
    const byLabel = (l: string) => g.individuals!.find(i => i.$label === l)!;
    const lamp = () => of('Product').find(p => p.$id === LAMP)!;

    it('fixes a pin\'s identity, values and links, and draws the rest', () => {
        expect(lamp()).toMatchObject({ $label: 'Brass desk lamp', $description: 'the product the story follows', name: 'Brass desk lamp', price: { amount: 49.9, currency: 'EUR' }, available: true, stock: 12 });
        // drawn: what the pin does not state
        expect(lamp().createdAt).toEqual(expect.any(String));
        const chair = byLabel('Oak chair');
        expect(chair.name).toBe('Oak chair');
        expect(typeof chair.stock).toBe('number');
        // links
        const shelf = of('Shelf').find(s => s.$id === 'W-01')!;
        expect(shelf).toMatchObject({ $label: 'The window shelf', label: 'Window', entry: { $ref: 'Product', id: LAMP } });
        // no drawn row takes a pin's identity
        expect(of('Product').filter(p => p.$id === LAMP)).toHaveLength(1);
        expect(of('Shelf').filter(s => s.$id === 'W-01')).toHaveLength(1);
    });

    it("draws as a story: the pins of their own in the scenario's order, no hop around them, in the contexts they span", () => {
        // the parts placed in an owner come with it; a copy's pin is a root as any pin of its own
        const order = json.pins.map(p => p as { key: string; in?: string }).filter(p => !p.in).map(p => p.key);
        const byKey = new Map(order.map(k => [k, g.individuals!.find(i => i.$label === (json.pins.find(p => p.key === k) as { label?: string }).label) ?? null]));
        expect(g.view?.lens?.depth).toBe(0);
        const roots = g.view!.lens!.roots!;
        expect(roots.length).toBe(order.length);
        // in the order written, wherever a label lets the test find the instance
        const labelled = order.filter(k => byKey.get(k));
        const at = labelled.map(k => roots.findIndex(r => r.id === byKey.get(k)!.$id));
        expect(at.every((x, i) => x >= 0 && (i === 0 || x > at[i - 1]))).toBe(true);
        expect(g.view!.contexts!.map(c => c.context)).toEqual(['Catalogue', 'Storefront']);
    });

    it('joins its population, and a drawn identity is the same for the same seed', () => {
        expect(of('Product')).toHaveLength(20);
        expect(of('Shelf')).toHaveLength(4);
        expect(of('PriceTag')).toHaveLength(3);
        const again = make(story());
        expect(again.individuals!.find(i => i.$label === 'Oak chair')!.$id).toBe(byLabel('Oak chair').$id);
        expect(JSON.stringify(again.individuals)).toBe(JSON.stringify(g.individuals));
        // a row source with pins only has exactly its pins
        const only = story();
        only.populations = only.populations.filter(p => p.entity !== 'PriceTag');
        expect(make(only).individuals!.filter(i => i.$entity === 'PriceTag')).toHaveLength(1);
    });

    it('walks a history at its instants, and draws a walk to a state stated without one', () => {
        const steps = g.log!.filter(s => s.about?.id === LAMP);
        expect(steps.map(s => [s.at, s.transition?.from, s.transition?.to])).toEqual([
            ['2025-06-02T10:00:00Z', '[*]', 'draft'],
            ['2025-06-05T09:30:00Z', 'draft', 'published'],
        ]);
        expect(lamp().status).toBe('published');
        expect(lamp().createdAt).toBe('2025-06-02T10:00:00Z');
        // the storefront lists it at the first run after it is published
        const listed = g.log!.find(s => s.kind === 'refresh' && (s.created ?? []).some(c => c.id === LAMP))!;
        expect(listed.at).toBe('2025-06-06T02:00:00Z');
        const chair = byLabel('Oak chair');
        expect(chair.status).toBe('withdrawn');
        expect(g.log!.filter(s => s.about?.id === chair.$id).map(s => s.transition?.to)).toEqual(['draft', 'published', 'withdrawn']);
    });

    it('places a pin in its owner, as one of its first owned parts within the range', () => {
        const set = byLabel('The desk set');
        const items = set.bundleItem as Ind[];
        expect(items.length).toBeGreaterThanOrEqual(2);
        expect(items.length).toBeLessThanOrEqual(3);
        expect(items.slice(0, 2).map(x => [x.quantity, (x.product as GenerationRef).id])).toEqual([[1, LAMP], [2, byLabel('Oak chair').$id]]);
    });

    it('writes a value taken from another pin as a same value, and the notes as checks', () => {
        const tag = byLabel("The lamp's tag");
        expect(tag.label).toBe('Brass desk lamp');
        expect(tag.catalogueRef).toBeNull();
        expect(g.sameValues).toContainEqual({ from: { $ref: 'PriceTag', id: tag.$id }, to: { $ref: 'Product', id: LAMP }, pairs: [['label', 'name']], label: 'the same as lamp' });
        expect(g.checks!.filter(c => c.source?.kind === 'note')).toEqual([
            { about: { $ref: 'Product', id: LAMP }, path: 'stock', label: 'counted by hand', holds: true, detail: 'the shop counted the lamps on 2 June', source: { kind: 'note', name: 'lamp' } },
        ]);
    });

    it('the timeline steps through it the same way whatever the path', () => {
        const back = timeline(g, domain());
        const seen = new Map<number, string>();
        for (let k = g.log!.length; k >= 0; k--) seen.set(k, JSON.stringify(back.at(k)));
        const fwd = timeline(g, domain());
        for (let k = 0; k <= g.log!.length; k++) expect(JSON.stringify(fwd.at(k))).toBe(seen.get(k));
        expect(back.at(0).some(i => i.$id === LAMP)).toBe(false);
    });
});

describe('links of a reference that takes several targets', () => {
    // a promotion discounts up to three products (`products : Product 0..3`), which are generated on their own: the
    // pairs live in a link table; a pinned promotion holds the pins it links, in the order written, a drawn one a drawn few
    const withPromotion = (links: unknown) => {
        const s = story();
        s.populations.push({ entity: 'Promotion', count: 4 });
        s.pins.push({ key: 'rug', entity: 'Product', values: { name: 'Wool rug' } }, { key: 'stool', entity: 'Product', values: { name: 'Pine stool' } });
        s.pins.push({ key: 'summer', entity: 'Promotion', id: 'SUMMER', label: 'The summer sale', values: { title: 'Summer sale', discount: 20 }, links: { products: links } });
        return s;
    };

    it('takes an identity from another pin, or its own identity from one: a same value either side of which is an identity', () => {
        const s = withPromotion(['lamp']);
        // a shelf named after the sale: its identity (code) and its label are the promotion's identity
        s.pins.push({ key: 'saleShelf', entity: 'Shelf', label: 'The sale shelf', values: { code: { $pin: 'summer.code', description: 'the shelf bears the sale code' }, label: { $pin: 'summer.code' } }, links: { entry: 'chair' } });
        const g = make(s);
        const shelf = g.individuals!.find(i => i.$label === 'The sale shelf')!;
        expect(shelf).toMatchObject({ $entity: 'Shelf', $id: 'SUMMER', label: 'SUMMER' });
        const same = (g.sameValues ?? []).filter(sv => sv.from.$ref === 'Shelf' && sv.from.id === 'SUMMER');
        expect(same).toEqual([
            { from: { $ref: 'Shelf', id: 'SUMMER' }, to: { $ref: 'Promotion', id: 'SUMMER' }, pairs: [['code', 'code']], label: 'the shelf bears the sale code' },
            { from: { $ref: 'Shelf', id: 'SUMMER' }, to: { $ref: 'Promotion', id: 'SUMMER' }, pairs: [['label', 'code']], label: 'the same as summer' },
        ]);
        // an identity is taken before any row is drawn: from a pin that states its own
        const unstated = withPromotion(['lamp']);
        delete (unstated.pins.find(p => p.key === 'summer') as { id?: string }).id;
        unstated.pins.push({ key: 'saleShelf', entity: 'Shelf', values: { code: { $pin: 'summer.code' }, label: 'Sale' }, links: { entry: 'chair' } });
        const errorsOf = (x: typeof unstated) => check(domain(), parseScenario(x)).conflicts.filter(c => c.severity === 'error').map(c => `${c.code} ${c.message}`);
        expect(errorsOf(unstated)).toEqual(['SYN-E027 Pin saleShelf: its identity code takes summer.code, which summer does not state: give summer its id.']);
        // from a slot of the other pin: the value it states for that slot
        const titled = withPromotion(['lamp']);
        titled.pins.push({ key: 'saleShelf', entity: 'Shelf', label: 'The sale shelf', values: { code: { $pin: 'summer.title' }, label: 'Sale' }, links: { entry: 'chair' } });
        const t = make(titled);
        expect(t.individuals!.find(i => i.$label === 'The sale shelf')).toMatchObject({ $id: 'Summer sale' });
        expect((t.sameValues ?? []).find(sv => sv.from.id === 'Summer sale')).toMatchObject({ to: { $ref: 'Promotion', id: 'SUMMER' }, pairs: [['code', 'title']] });
        // which it must state, and which the pin's own id, if it gives one, must equal; a chain is refused, as known too late
        const untitled = withPromotion(['lamp']);
        delete (untitled.pins.find(p => p.key === 'summer') as { values?: Record<string, unknown> }).values!.title;
        untitled.pins.push({ key: 'saleShelf', entity: 'Shelf', values: { code: { $pin: 'summer.title' }, label: 'Sale' }, links: { entry: 'chair' } });
        expect(errorsOf(untitled)).toEqual(['SYN-E027 Pin saleShelf: its identity code takes summer.title, which summer does not state: give summer a value for title.']);
        const differ = withPromotion(['lamp']);
        differ.pins.push({ key: 'saleShelf', entity: 'Shelf', id: 'S-24', values: { code: { $pin: 'summer.title' }, label: 'Sale' }, links: { entry: 'chair' } });
        expect(errorsOf(differ)).toEqual(['SYN-E027 Pin saleShelf: its id "S-24" and the value it takes from summer.title ("Summer sale") differ.']);
        const chain = withPromotion(['lamp']);
        chain.pins.push({ key: 'saleShelf', entity: 'Shelf', values: { code: { $pin: 'summer.code' }, label: 'Sale' }, links: { entry: 'chair' } }, { key: 'nextShelf', entity: 'Shelf', values: { code: { $pin: 'saleShelf.code' }, label: 'Next' }, links: { entry: 'chair' } });
        expect(errorsOf(chain)).toEqual(['SYN-E027 Pin nextShelf: its identity code takes saleShelf.code, which saleShelf does not state: give saleShelf its id.']);
    });

    it('writes the pins a pinned row links, and draws the others within the cardinality', () => {
        const g = make(withPromotion(['chair', 'lamp']));
        const promotions = g.individuals!.filter(i => i.$entity === 'Promotion');
        expect(promotions).toHaveLength(4);
        const summer = promotions.find(p => p.$id === 'SUMMER')!;
        const chair = g.individuals!.find(i => i.$label === 'Oak chair')!;
        expect(summer).toMatchObject({ $label: 'The summer sale', title: 'Summer sale', discount: 20, products: [{ $ref: 'Product', id: chair.$id }, { $ref: 'Product', id: LAMP }] });
        const products = new Set(g.individuals!.filter(i => i.$entity === 'Product').map(p => p.$id));
        for (const p of promotions.filter(x => x.$id !== 'SUMMER')) {
            const list = p.products as GenerationRef[];
            expect(list.length).toBeLessThanOrEqual(3);
            expect(new Set(list.map(r => r.id)).size).toBe(list.length);
            for (const r of list) expect(products.has(r.id)).toBe(true);
        }
        // a rule that reads it reads it on every row
        const r = evaluateChecks(g, domain());
        expect(r.unreadable.some(u => /products/.test(u.reason))).toBe(false);
    });

    it('keeps the pairs in a link table the certificate checks', async () => {
        const ds = generate(domain(), parseScenario(withPromotion(['chair', 'lamp'])));
        const link = ds.tables.find(t => t.name === 'Promotion__products')!;
        expect(link.columns.map(c => c.name)).toEqual(['owner', 'target', 'position']);
        expect(link.rows.filter(r => r.owner === 'SUMMER').map(r => [r.target, r.position])).toEqual([[expect.any(String), 1], [LAMP, 2]]);
        const engine = await createNodeEngine();
        try {
            const cert = await certify(ds, engine);
            const mine = cert.hard.filter(q => /Promotion__products|Promotion holds/.test(`${q.description} ${q.sql ?? ''}`));
            expect(mine.length).toBe(3);
            expect(cert.hard.filter(q => !q.passed).map(q => q.description)).toEqual([]);
        } finally {
            await engine.close();
        }
    });

    it('refuses a list outside the cardinality, a key that is no pin, a class it does not accept, a single key', () => {
        const d = domain();
        const errors = (links: unknown) => check(d, parseScenario(withPromotion(links))).conflicts.filter(c => c.severity === 'error').map(c => `${c.code} ${c.message}`).join('\n');
        expect(errors(['lamp', 'chair', 'rug', 'stool'])).toMatch(/SYN-E027 Pin summer: products takes 0\.\.3 Product, not 4\./);
        expect(errors(['lamp', 'sofa'])).toMatch(/SYN-E027 Pin summer: products -> sofa, which names no pin\./);
        expect(errors(['lamp', 'window'])).toMatch(/SYN-E027 Pin summer: products accepts Product, not Shelf \(window\)\./);
        expect(errors('lamp')).toMatch(/SYN-E027 Pin summer: products takes several references: write a list, \[ lamp \]\./);
        expect(errors(['lamp', 'lamp'])).toMatch(/SYN-E027 Pin summer: products names one pin twice\./);
        expect(errors(['lamp', 'chair'])).toBe('');
        expect(errors([])).toBe('');
        expect(errors(null)).toBe('');
    });

    it('passes the metamodels validator with the list written', () => {
        const validator = resolve(root, '../metamodels/src/langium/specy-domain/out/cli/specy.js');
        if (!existsSync(validator)) return;
        const tmp = mkdtempSync(join(tmpdir(), 'synthy-many-'));
        try {
            const file = join(tmp, 'promotion.generation.json');
            writeFileSync(file, JSON.stringify(make(withPromotion(['chair', 'lamp'])), null, 2));
            const r = spawnSync(process.execPath, [validator, 'validate', file], { encoding: 'utf8' });
            expect(r.status, r.stdout + r.stderr).toBe(0);
        } finally {
            rmSync(tmp, { recursive: true, force: true });
        }
    });
});

describe('what a story needs of its pins (a large private journey, on the shop)', () => {
    it('reaches two states of a history at the same instant (a file dropped and published at once)', () => {
        const s = story();
        (s.pins.find(p => p.key === 'lamp') as Record<string, unknown>).history = [{ state: 'draft', at: '2025-06-02T10:00:00Z' }, { state: 'published', at: '2025-06-02T10:00:00Z' }];
        const g = make(s);
        expect(g.log!.filter(x => x.about?.id === LAMP && x.transition).map(x => [x.at, x.transition!.to])).toEqual([['2025-06-02T10:00:00Z', 'draft'], ['2025-06-02T10:00:00Z', 'published']]);
    });

    it("keeps a row's steps at one instant in its walk's order, whatever the order their commands are declared in", () => {
        // the publication's command declared before the creation's: at one instant the walk's order still decides
        const d = domain();
        const defs = (d as unknown as { organizations: { contexts: { modules: { definitions: { commands: { name: string }[] } }[] }[] }[] }).organizations[0].contexts[0].modules[0].definitions;
        const k = defs.commands.findIndex(c => c.name === 'PublishProduct');
        defs.commands.unshift(...defs.commands.splice(k, 1));
        const s = story();
        (s.pins.find(p => p.key === 'lamp') as Record<string, unknown>).history = [{ state: 'draft', at: '2025-06-02T10:00:00Z' }, { state: 'published', at: '2025-06-02T10:00:00Z' }];
        const g = toGeneration(generate(d, parseScenario(s)), d, { createdAt: CREATED, scenario: { inline: s } });
        expect(g.log!.filter(x => x.about?.id === LAMP && x.transition).map(x => x.transition!.to)).toEqual(['draft', 'published']);
        expect((replay(d, g).messages ?? []).map(m => m.message)).toEqual([]);
    });

    // a review is generated per product (Product holds no collection of reviews): its pin names its product by its
    // own reference; and its walk follows the product's (it is shown only while the product is published)
    const withReview = (history: unknown[]) => {
        const s = story();
        s.populations.push({ entity: 'Review', per: 'Product', min: 0, max: 2 });
        s.pins.push({ key: 'lampReview', entity: 'Review', label: 'Five stars for the lamp', values: { stars: 5 }, links: { product: 'lamp' }, history });
        return s;
    };

    it('places a pin generated per a parent that holds no collection of it by its link to the parent', () => {
        const g = make(withReview([{ state: 'written', at: '2025-06-06T10:00:00Z' }, { state: 'shown', at: '2025-06-06T12:00:00Z' }]));
        const review = g.individuals!.find(i => i.$label === 'Five stars for the lamp')!;
        expect(review).toMatchObject({ $entity: 'Review', stars: 5, product: { $ref: 'Product', id: LAMP }, status: 'shown' });
        // and its history, though its walk follows the product's
        expect(g.log!.filter(x => x.about?.id === review.$id && x.transition).map(x => [x.at, x.transition!.to])).toEqual([['2025-06-06T10:00:00Z', 'written'], ['2025-06-06T12:00:00Z', 'shown']]);
        // the per range still holds: at most two reviews per product, the pinned one counted
        expect(g.individuals!.filter(i => i.$entity === 'Review' && (i.product as GenerationRef).id === LAMP).length).toBeLessThanOrEqual(2);
    });

    it('refuses such a pin without the link (SYN-E028), and one linked to a pin of another class as any link (SYN-E027)', () => {
        const d = domain();
        const errorsOf = (s: Story) => check(d, parseScenario(s)).conflicts.filter(c => c.severity === 'error').map(c => `${c.code} ${c.message}`).join('\n');
        const unlinked = withReview([]);
        delete (unlinked.pins.find(p => p.key === 'lampReview') as Record<string, unknown>).links;
        expect(errorsOf(unlinked)).toMatch(/SYN-E028 Pin lampReview: Review is generated per Product, so a pin of it is placed in its owner: by its link product -> <pin>\./);
        const s = withReview([]);
        (s.pins.find(p => p.key === 'lampReview') as Record<string, unknown>).links = { product: 'window' };
        expect(errorsOf(s)).toMatch(/SYN-E027 Pin lampReview: product accepts Product, not Shelf \(window\)\./);
        expect(errorsOf(s)).not.toMatch(/SYN-E028/);
    });

    it("keeps a pin's stated value where a step's precondition reads it, and takes a value taken in turn", () => {
        // "Publish a product" requires a price (precondition priced): the walk draws one for a drawn row, never for
        // the lamp, whose price the story states
        const s = story();
        s.pins.push({ key: 'tagAgain', entity: 'PriceTag', values: { label: { $pin: 'tag.label' } } });
        const g = make(s);
        expect(g.individuals!.find(i => i.$id === LAMP)!.price).toEqual({ amount: 49.9, currency: 'EUR' });
        // tag.label is taken from lamp.name, tagAgain.label from tag.label: both hold the lamp's name
        const tags = g.individuals!.filter(i => i.$entity === 'PriceTag');
        expect(tags.filter(t => t.label === 'Brass desk lamp')).toHaveLength(2);
        const again = g.sameValues!.find(v => v.label === 'the same as tag')!;
        expect(again.pairs).toEqual([['label', 'label']]);
    });

    it('writes a list of values a pin states, which no table holds', () => {
        const s = story();
        s.populations.push({ entity: 'Promotion', count: 3 });
        s.pins.push({ key: 'summer', entity: 'Promotion', id: 'SUMMER', values: { title: 'Summer sale', codes: [{ code: 'SUN10' }, { code: 'SUN20' }] } });
        const g = make(s);
        expect(g.individuals!.find(i => i.$id === 'SUMMER')!.codes).toEqual([{ code: 'SUN10' }, { code: 'SUN20' }]);
    });

    it('a copy that takes a non-unique source path as its identity makes the source draw it unique', () => {
        // the storefront lists products by their stock count (a fictional natural key, drawn with repeats)
        const s = story();
        const listed = (s as unknown as { copies: Record<string, unknown>[] }).copies.find(c => c.target === 'ListedProduct')!;
        listed.fields = [{ field: 'sku', from: 'stock' }, { field: 'title', from: 'name' }, { field: 'price', from: 'price.amount' }, { field: 'listedSince', from: 'createdAt' }];
        const ds = generate(domain(), parseScenario(s));
        const stocks = ds.tables.find(t => t.name === 'Product')!.rows.map(r => r.stock);
        expect(new Set(stocks).size).toBe(stocks.length);
        expect(stocks.every(x => typeof x === 'number' && x >= 0 && x <= 500)).toBe(true);
        // a date copied from an instant is held as a date, and the certificate's question about the copy reads it
        const rows = ds.tables.find(t => t.name === 'ListedProduct')!.rows;
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.every(r => r.listedSince instanceof Date)).toBe(true);
    });
});

describe('what the page settled for a story (2026-11-10)', () => {
    it('a note says broken: the generation writes the author\'s verdict as a check that does not hold', () => {
        const s = story();
        const lamp = s.pins.find(p => p.key === 'lamp') as Record<string, unknown>;
        lamp.notes = [...(lamp.notes as unknown[]), { path: 'price', label: 'priced as the catalogue says', detail: '49.90 on the tag, 59.90 in the catalogue', holds: false }];
        const g = make(s);
        const notes = g.checks!.filter(c => c.source?.kind === 'note' && c.source.name === 'lamp');
        expect(notes.map(c => [c.label, c.holds])).toEqual([['counted by hand', true], ['priced as the catalogue says', false]]);
    });

    it("a taken value's description labels its pair; a copy's description labels the same values it writes", () => {
        const s = story();
        (s.pins.find(p => p.key === 'tag') as { values: Record<string, unknown> }).values.label = { $pin: 'lamp.name', description: 'the name read off the box' };
        (s as unknown as { copies: Record<string, unknown>[] }).copies.find(c => c.target === 'ListedProduct')!.description = 'the nightly feed';
        const g = make(s);
        expect(g.sameValues!.find(v => v.pairs.some(([a]) => a === 'label') && v.from.$ref === 'PriceTag')).toMatchObject({ label: 'the name read off the box' });
        const listed = g.sameValues!.filter(v => v.from.$ref === 'ListedProduct');
        expect(listed.length).toBeGreaterThan(0);
        expect(listed.every(v => v.label === 'the nightly feed')).toBe(true);
    });

    it("a slot a pin does not state takes the model's default, else stays empty when optional, whatever the null rate", () => {
        const s = story();
        (s as Record<string, unknown>).options = { nullRate: 0 };
        s.populations.push({ entity: 'Promotion', count: 3 });
        s.pins.push({ key: 'summer', entity: 'Promotion', id: 'SUMMER', values: { title: 'Summer sale' } });
        const g = make(s);
        const summer = g.individuals!.find(i => i.$id === 'SUMMER')!;
        // codes is optional and has no default: empty on the pin, though the null rate is 0 for the drawn rows
        expect(summer.codes ?? null).toBeNull();
        // discount declares default(10): the pin takes it
        expect(summer.discount).toBe(10);
        // a value the pin states in part: its members left out take their default (Money.currency default "EUR")
        const s3 = story();
        (s3.pins.find(p => p.key === 'chair') as { values: Record<string, unknown> }).values.price = { amount: 120 };
        expect(make(s3).individuals!.find(i => i.$label === 'Oak chair')!.price).toEqual({ amount: 120, currency: 'EUR' });
        // the chair states no status: its walk sets it; a product's available is a plain boolean, drawn
        const chair = g.individuals!.find(i => i.$label === 'Oak chair')!;
        expect(chair.status).toBe('withdrawn');
        // a field with a default the pin leaves out: the review's status is set by its walk, the bundle's none here;
        // the shelf card's status (default "shown") on a pin without a history
        const s2 = story();
        s2.populations.push({ entity: 'ShelfCard', count: 2 });
        s2.pins.push({ key: 'listedLamp', entity: 'ListedProduct', copyOf: 'lamp' }, { key: 'card', entity: 'ShelfCard', values: { headline: 'Lamp' }, links: { listing: 'listedLamp' } });
        const g2 = make(s2);
        expect(g2.individuals!.find(i => i.$entity === 'ShelfCard' && i.headline === 'Lamp')).toBeDefined();
    });
});

describe('recurring events: all, or only those that cause a step', () => {
    // the stock room counts every night (nothing reacts) and reports every Monday (a reaction issues ReportWeek)
    const steps = (mode?: string) => {
        const s = story();
        if (mode) (s as Record<string, unknown>).options = { recurringEvents: mode };
        const g = make(s);
        const n = (name: string) => g.log!.filter(x => x.events?.some(e => e.name === name)).length;
        return { nightly: n('NightlyCount'), weekly: n('WeeklyReport'), reports: g.log!.filter(x => x.command?.name === 'ReportWeek').length };
    };
    it('keeps every occurrence by default, and only those that cause a step with with-effects', () => {
        const all = steps();
        expect(all.nightly).toBe(30);
        expect(all.weekly).toBeGreaterThan(0);
        const some = steps('with-effects');
        expect(some).toEqual({ nightly: 0, weekly: all.weekly, reports: all.reports });
    });
    it('the certificate still holds with fewer occurrences', async () => {
        const s = story();
        (s as Record<string, unknown>).options = { recurringEvents: 'with-effects' };
        const ds = generate(domain(), parseScenario(s));
        const engine = await createNodeEngine();
        try {
            expect((await certify(ds, engine)).hard.filter(q => !q.passed).map(q => q.description)).toEqual([]);
        } finally {
            await engine.close();
        }
    });
});

describe('a row source with pins and no population: its pins are its rows wherever the scenario needs some', () => {
    // the shop's promotions are only pinned: a distribution, a word list, a total and a per child all reach them
    const withPromotions = (mutate: (s: Story) => void) => {
        const s = story();
        s.pins.push({ key: 'summer', entity: 'Promotion', id: 'SUMMER', values: { title: 'Summer sale' } }, { key: 'winter', entity: 'Promotion', id: 'WINTER' });
        mutate(s);
        return s;
    };
    const promotions = (g: Generation) => g.individuals!.filter(i => i.$entity === 'Promotion');

    it('a distribution and a word list shape their drawn slots', () => {
        const g = make(withPromotions(s => {
            (s as Record<string, unknown>).distributions = [{ field: 'Promotion.discount', shape: 'among', values: [10, 20] }];
            (s as Record<string, unknown>).vocabulary = { words: [{ field: 'Promotion.title', values: ['Spring sale'] }] };
        }));
        expect(promotions(g).map(p => [p.$id, p.title])).toEqual([['SUMMER', 'Summer sale'], ['WINTER', 'Spring sale']]);
        expect(promotions(g).every(p => p.discount === 10 || p.discount === 20)).toBe(true);
    });

    it('a total over them is met, in whole units for an integer measure, and the certificate says so', async () => {
        const s = withPromotions(x => (x.outcomes = [{ kind: 'total', measure: 'Promotion.discount', value: 30 }]));
        const ds = generate(domain(), parseScenario(s));
        const discounts = ds.tables.find(t => t.name === 'Promotion')!.rows.map(r => r.discount as number);
        expect(discounts.every(Number.isInteger)).toBe(true);
        expect(discounts.reduce((a, b) => a + b, 0)).toBe(30);
        const engine = await createNodeEngine();
        try {
            expect((await certify(ds, engine)).passed).toBe(true);
        } finally {
            await engine.close();
        }
        // an integer measure takes an integer total
        const half = withPromotions(x => (x.outcomes = [{ kind: 'total', measure: 'Promotion.discount', value: 30.5 }]));
        expect(check(domain(), parseScenario(half)).conflicts.map(c => `${c.code} ${c.message}`)).toContain('SYN-E011 Promotion.discount is an integer, and the total 30.5 is not one.');
    });

    it('a per child is drawn under them', () => {
        const s = story();
        s.populations = s.populations.filter(p => p.entity !== 'Product');
        s.populations.push({ entity: 'Review', per: 'Product', min: 1, max: 1 });
        const g = make(s);
        expect(g.individuals!.filter(i => i.$entity === 'Product')).toHaveLength(2);
        expect(g.individuals!.filter(i => i.$entity === 'Review')).toHaveLength(2);
    });
});

describe('pins that do not fit', () => {
    const d = domain();
    const errorsOf = (mutate: (s: Story) => void, code?: string) => {
        const s = story();
        mutate(s);
        return check(d, parseScenario(s)).conflicts.filter(c => (code ? c.code === code : c.severity === 'error')).map(c => `${c.code} ${c.message}`);
    };
    const pin = (s: Story, key: string) => s.pins.find(p => p.key === key)! as Record<string, unknown> & { values?: Record<string, unknown>; links?: Record<string, unknown> };

    it('refuses a pin that does not fit the model (SYN-E027)', () => {
        const cases: [string, (s: Story) => void, RegExp][] = [
            ['an unknown class', s => s.pins.push({ key: 'x', entity: 'Basket' }), /"Basket" is not an entity/],
            ['an unknown slot', s => (pin(s, 'lamp').values!.colour = 'red'), /Product has no slot colour/],
            ['not a member', s => (pin(s, 'chair').values!.status = 'lost'), /not a member of ProductStatus|not a state/],
            ['a value of another kind', s => (pin(s, 'lamp').values!.stock = 'many'), /stock/],
            ['a link to no pin', s => (pin(s, 'window').links!.entry = 'sofa'), /entry -> sofa, which names no pin/],
            ['a link to a class the reference does not accept', s => (pin(s, 'window').links!.entry = 'window'), /entry accepts CatalogueEntry or .*, not Shelf/],
            ['an unknown reference', s => (pin(s, 'window').links!.aisle = 'lamp'), /Shelf has no reference aisle/],
            ['a history no transition joins', s => (pin(s, 'lamp').history = [{ state: 'published', at: '2025-06-02T10:00:00Z' }]), /no transition of ProductLifecycle goes from \[\*\] to published/],
            ['a history out of order', s => (pin(s, 'lamp').history = [{ state: 'draft', at: '2025-06-05T10:00:00Z' }, { state: 'published', at: '2025-06-02T10:00:00Z' }]), /is before the state before it/],
            ['a history and a state that disagree', s => (pin(s, 'lamp').values!.status = 'withdrawn'), /status = withdrawn, and its history ends in published/],
            ['an identity of the wrong type', s => (pin(s, 'lamp').id = 'lamp-1'), /the identity of Product is a uuid/],
            ['two pins with one identity', s => s.pins.push({ key: 'twin', entity: 'Product', id: LAMP }), /the identity .* is another pin's of Product/],
            ['a collection that does not hold the class', s => (pin(s, 'deskLamp').in = 'deskSet.items'), /Bundle holds BundleItem in bundleItem, not items/],
            ['a taken value that names no pin', s => (pin(s, 'tag').values!.label = { $pin: 'sofa.name' }), /names no pin and slot/],
        ];
        for (const [what, mutate, reason] of cases) {
            const errors = errorsOf(mutate);
            expect(errors.some(e => e.startsWith('SYN-E027')), `${what}: ${errors.join(' | ')}`).toBe(true);
            expect(errors.join('\n'), what).toMatch(reason);
        }
    });

    it('refuses a pin that contradicts its population or an outcome (SYN-E028)', () => {
        const cases: [string, (s: Story) => void, RegExp][] = [
            ['a count below the pins', s => (s.populations.find(p => p.entity === 'Product')!.count = 1), /Product has 2 pins but its population counts 1 rows/],
            ['a part pinned without its owner', s => delete pin(s, 'deskLamp').in, /generated per Bundle, so a pin of it is placed in its owner/],
            ['more parts in an owner than the range allows', s => s.pins.push({ key: 'deskMore', entity: 'BundleItem', in: 'deskSet.bundleItem' }, { key: 'deskMost', entity: 'BundleItem', in: 'deskSet.bundleItem' }), /4 pins of BundleItem are in deskSet, and BundleItem per Bundle allows 3/],
            ['a pin of a projection', s => s.pins.push({ key: 'listed', entity: 'ListedProduct' }), /ListedProduct is a projection/],
            ['a pin of what an outcome sets', s => (s.outcomes = [{ kind: 'share', dimension: 'Product.available', values: { true: 0.5, false: 0.5 } }]), /Pin lamp fixes what the share on available sets/],
        ];
        for (const [what, mutate, reason] of cases) {
            const errors = errorsOf(mutate);
            expect(errors.some(e => e.startsWith('SYN-E028')), `${what}: ${errors.join(' | ')}`).toBe(true);
            expect(errors.join('\n'), what).toMatch(reason);
        }
    });

    it("writes the model's rules evaluated on the pins and what they own, with their enforcement: a rule a pin breaks shows broken by itself", () => {
        const s = story();
        pin(s, 'lamp').values!.stock = 999; // max(500)
        const g = make(s);
        const lamp = g.checks!.filter(c => c.about.id === LAMP);
        expect(lamp.find(c => c.source?.name === 'Product.stock min(0) max(500)')).toMatchObject({ holds: false, path: 'stock', enforcement: 'rejection' });
        // a field constraint only when it is broken: those that hold, by construction, say nothing
        expect(lamp.filter(c => c.source?.kind === 'constraint').map(c => [c.source!.name, c.holds])).toEqual([['Product.stock min(0) max(500)', false]]);
        // what a pin owns is evaluated too (the bundle's parts): their constraints all hold, none is written (their
        // invariants are, holding or not: see the owned collection below)
        const deskSet = g.individuals!.find(i => i.$label === (pin(s, 'deskSet') as { label?: string }).label)!;
        const parts = (Object.values(deskSet).find(v => Array.isArray(v) && v.some(x => x && typeof x === 'object' && (x as Ind).$entity === 'BundleItem')) ?? []) as Ind[];
        expect(parts.length).toBeGreaterThan(0);
        for (const part of parts) expect(g.checks!.some(c => c.about.id === part.$id && c.source?.kind === 'constraint')).toBe(false);
        // the explicit mode writes them all
        const all = toGeneration(generate(d, parseScenario(s)), d, { createdAt: '2025-07-01T00:00:00Z', checks: 'rules' });
        expect(all.checks!.filter(c => c.about.id === LAMP && c.source?.kind === 'constraint' && c.holds).length).toBeGreaterThan(0);
        for (const part of parts) expect(all.checks!.some(c => c.about.id === part.$id && c.source?.kind === 'constraint' && c.holds)).toBe(true);
        // never the preconditions of a step a pin took (they were about the state before it): the lamp is published
        expect(lamp.some(c => c.source?.kind === 'precondition')).toBe(false);
        // the note on the same slot is kept, and said
        expect(lamp.find(c => c.source?.kind === 'note')).toMatchObject({ path: 'stock', holds: true });
        expect(g.warnings!.filter(w => w.code === 'SYN-W020').map(w => w.message)).toEqual([expect.stringMatching(/^Pin lamp: the note "counted by hand" on stock and the rule Product\.stock min\(0\) max\(500\) \(broken\) check the same slot/)]);
        // the rest of the dataset as the checks mode says: the drawn products have no evaluated constraint checks
        expect(g.checks!.some(c => c.source?.kind === 'constraint' && c.about.$ref === 'Product' && c.about.id !== LAMP && !g.individuals!.find(i => i.$id === c.about.id)?.$label)).toBe(false);
    });

    // the shop's products, with more ways out of `published`: withdrawing asks that the product be unavailable,
    // archiving that it have a price, repricing reads the command's new price
    const shopWithExits = () => {
        const m = domain();
        const product = (function find(o: unknown): Record<string, any> | undefined {
            if (!o || typeof o !== 'object') return undefined;
            const x = o as Record<string, any>;
            if (x.kind === 'entity' && x.name === 'Product') return x;
            for (const v of Object.values(o)) {
                const hit = find(v);
                if (hit) return hit;
            }
            return undefined;
        })(m)!;
        const pre = (name: string, expr: unknown, reason: string) => ({ kind: 'precondition', name, exprs: [expr], reason });
        product.operations.find((o: { name: string }) => o.name === 'Withdraw a product').detail.unshift(pre('unavailable', { left: { path: 'available' }, op: '=', right: { path: 'false' } }, 'A product is withdrawn once unavailable'));
        product.operations.push({ name: 'Archive a product', safety: 'unsafe', detail: [pre('priced', { kind: 'isDefined', path: 'price' }, 'An archived product keeps its price')] });
        product.operations.push({ name: 'Reprice a product', safety: 'unsafe', detail: [pre('newPrice', { left: { path: 'command.amount' }, op: '>', right: { kind: 'number', value: '0' } }, 'A new price is positive')] });
        product.stateMachines[0].transitions.push({ from: 'published', to: 'withdrawn', on: 'Archive a product' }, { from: 'published', to: 'published', on: 'Reprice a product' });
        return m;
    };

    it('writes what would be refused now: the preconditions of the operations that leave the state a pin stands in, on the final state', () => {
        const m = shopWithExits();
        const g = toGeneration(generate(m, parseScenario(story())), m, { createdAt: '2025-07-01T00:00:00Z' });
        const lamp = g.individuals!.find(i => i.$id === LAMP)!;
        expect(lamp.status).toBe('published');
        const pre = g.checks!.filter(c => c.about.id === LAMP && c.source?.kind === 'precondition');
        // the lamp is available: withdrawing it would be refused, archiving it would not
        expect(pre.map(c => [c.source!.name, c.holds, c.enforcement])).toEqual([
            ['Product.Withdraw a product.unavailable', false, 'rejection'],
            ['Product.Archive a product.priced', true, 'rejection'],
        ]);
        expect(pre[0].detail).toMatch(/^Withdraw a product · .* — A product is withdrawn once unavailable$/);
        // none of the operations it already took (publishing asked for a price, before the lamp was published)
        expect(pre.some(c => /Publish a product/.test(c.source!.name!))).toBe(false);
        // repricing reads the command's new price: not decided, for a reason of its own
        const next = evaluateNextPreconditions(g, m, { about: [{ $ref: 'Product', id: LAMP }] });
        expect(next.checks.map(c => c.source!.name)).toEqual(pre.map(c => c.source!.name));
        expect(next.unreadable).toEqual([expect.objectContaining({ source: { kind: 'precondition', name: 'Product.Reprice a product.newPrice' }, cause: 'command-value', slot: 'command.amount', about: [{ $ref: 'Product', id: LAMP }] })]);
        // an instance in a final state has no way out: the withdrawn chair shows no precondition
        const chair = g.individuals!.find(i => i.$label === 'Oak chair')!;
        expect(chair.status).toBe('withdrawn');
        expect(g.checks!.some(c => c.about.id === chair.$id && c.source?.kind === 'precondition')).toBe(false);
    });

    it("a step's preconditions are shown at the step before it, on the state on screen: a step taken against one shows it broken there", () => {
        // the story's point: a product published without its price
        const s = story();
        // (withdrawn within the hour, before the storefront's nightly run could list it without a price)
        s.pins.push({ key: 'bare', entity: 'Product', label: 'Published bare', values: { name: 'Bare shelf', price: null }, history: [{ state: 'draft', at: '2025-06-03T08:00:00Z' }, { state: 'published', at: '2025-06-04T08:00:00Z' }, { state: 'withdrawn', at: '2025-06-04T09:00:00Z' }] });
        s.populations.find(p => p.entity === 'Product')!.count = 21;
        const g = make(s);
        const bare = g.individuals!.find(i => i.$label === 'Published bare')!;
        expect(bare.price).toBeNull();
        // the document is about the end: the bare product is withdrawn, nothing leaves that state
        expect(g.checks!.some(c => c.about.id === bare.$id && c.source?.kind === 'precondition')).toBe(false);
        // at the step before publishing, the cursor shows publishing's precondition, broken
        const publish = g.log!.find(st => st.about?.id === bare.$id && st.operation === 'Publish a product')!;
        const t = timeline(g, d);
        const before = t.checksAt(publish.step - 1, { about: [{ $ref: 'Product', id: bare.$id }] });
        expect(before.checks.find(c => c.source?.kind === 'precondition')).toMatchObject({ about: { $ref: 'Product', id: bare.$id }, holds: false, enforcement: 'rejection', source: { name: 'Product.Publish a product.priced' }, detail: expect.stringMatching(/^Publish a product · .* — A product is published with its price$/) });
        // and only there
        expect(t.checksAt(publish.step).checks.some(c => c.source?.kind === 'precondition' && c.about.id === bare.$id)).toBe(false);
    });

    it('never sends a pinned instance a made-up rejected attempt: the probes are for drawn rows', () => {
        // a review the story leaves written on the withdrawn chair: "Show a review" would be refused on it (its product
        // is not published), as on the drawn reviews of products that are not published
        const s = story();
        s.populations.push({ entity: 'Review', per: 'Product', min: 0, max: 2 });
        s.pins.push({ key: 'chairReview', entity: 'Review', label: 'Five stars for the chair', values: { stars: 5 }, links: { product: 'chair' }, history: [{ state: 'written', at: '2025-06-06T10:00:00Z' }] });
        s.populations.find(p => p.entity === 'Product')!.count = 4;
        const ds = generate(d, parseScenario(s));
        const g = toGeneration(ds, d, { createdAt: '2025-07-01T00:00:00Z' });
        const review = g.individuals!.find(i => i.$label === 'Five stars for the chair')!;
        expect(review.status).toBe('written');
        const pinned = new Set((ds.pins ?? []).map(p => `${p.entity}:${p.id}`));
        expect(pinned.size).toBe(s.pins.length);
        const rejected = g.log!.filter(st => st.outcome === 'rejected');
        expect(rejected.filter(st => pinned.has(`${st.about!.$ref}:${st.about!.id}`))).toEqual([]);
        // the drawn reviews still get theirs
        expect(rejected.filter(st => st.about!.$ref === 'Review' && st.operation === 'Show a review').length).toBeGreaterThan(0);
    });

    it("reads an owned collection by the name the generation gives it, the one the owner's rules use", () => {
        // Bundle lists BundleItem without a reference: a rule over `partsOfTheSet` names that collection
        const m = domain();
        const bundle = (function find(o: unknown): { name?: string; invariants?: unknown[] } | undefined {
            if (!o || typeof o !== 'object') return undefined;
            const x = o as { name?: string; kind?: string };
            if (x.kind === 'aggregate' && x.name === 'Bundle') return x;
            for (const v of Object.values(o)) {
                const hit = find(v);
                if (hit) return hit;
            }
            return undefined;
        })(m)!;
        bundle.invariants = [...(bundle.invariants ?? []), { name: 'fewOfEach', expression: { kind: 'every', variable: 'part', collection: 'partsOfTheSet', body: { left: { path: 'part.quantity' }, op: '<=', right: { kind: 'number', value: '5' } } }, enforcement: 'alert' }];
        const s = story();
        for (const p of s.pins) if (p.in === 'deskSet.bundleItem') p.in = 'deskSet.partsOfTheSet';
        const g = toGeneration(generate(m, parseScenario(s)), m, { createdAt: '2025-07-01T00:00:00Z' });
        const deskSet = g.individuals!.find(i => i.$label === (pin(s, 'deskSet') as { label?: string }).label)!;
        const parts = deskSet.partsOfTheSet as Ind[];
        expect(parts.length).toBeGreaterThan(0);
        // an `every` rule is the owner's: about the owner, narrowed to each element it reads (OPERATION_SEMANTICS.md 2.01)
        parts.forEach((part, i) => expect(g.checks!.find(c => c.about.id === deskSet.$id && c.path === `partsOfTheSet[${i + 1}]` && c.source?.name === 'Bundle.fewOfEach'), String(part.$id)).toMatchObject({ holds: true, enforcement: 'alert' }));
    });

    it('keeps a pin that breaks a rule as stated, says so (SYN-W018), and the check shows it broken', () => {
        const s = story();
        pin(s, 'lamp').values!.stock = 999; // max(500)
        const warnings = check(d, parseScenario(s)).conflicts.filter(c => c.code === 'SYN-W018');
        expect(warnings.map(w => w.message)).toEqual([expect.stringMatching(/^Pin lamp of Product: stock = 999 is above 500 .*; kept as stated, the generation's check of that rule shows it broken\.$/)]);
        const g = make(s);
        const lamp = g.individuals!.find(i => i.$id === LAMP)!;
        expect(lamp.stock).toBe(999);
        const broken = evaluateChecks(g, d, { about: [{ $ref: 'Product', id: LAMP }] }).checks.filter(c => !c.holds);
        expect(broken.map(c => c.source?.name)).toContain('Product.stock min(0) max(500)');
    });
});

describe('a story in the files and the document', () => {
    let engine: SqlEngine;
    let tmp: string;
    beforeAll(async () => {
        engine = await createNodeEngine();
        tmp = mkdtempSync(join(tmpdir(), 'synthy-pins-'));
    });
    afterAll(async () => {
        await engine?.close();
        rmSync(tmp, { recursive: true, force: true });
    });

    it('the certificate passes on a story whose pins break no rule', async () => {
        const ds = generate(domain(), parseScenario(story()));
        const cert = await certify(ds, engine);
        expect(cert.hard.filter(r => !r.passed).map(r => `${r.id} ${r.description}: ${JSON.stringify(r.observed)}`)).toEqual([]);
    });

    const validator = resolve(root, '../metamodels/src/langium/specy-domain/out/cli/specy.js');
    it.skipIf(!existsSync(validator))('the generation passes the metamodels validator (GEN-*)', () => {
        const g: Generation = make(story());
        const file = join(tmp, 'story.generation.json');
        writeFileSync(file, JSON.stringify(g, null, 2));
        const r = spawnSync(process.execPath, [validator, 'validate', file], { encoding: 'utf8' });
        expect(r.status, r.stdout + r.stderr).toBe(0);
    });

    it('the story is a document of the scenario schema, pins included', async () => {
        const { default: Ajv2020 } = await import('ajv/dist/2020.js');
        const validate = new Ajv2020({ allErrors: true, strict: false }).compile(JSON.parse(readFileSync(resolve(root, 'schema/synth-scenario.schema.json'), 'utf8')));
        expect(validate(story()), JSON.stringify(validate.errors)).toBe(true);
    });
});

/**
 * The conformance story with pins and copies (metamodels/examples/conformance: bakery-story.synth on
 * bakery.domain, synced by `npm run sync:fixtures`), read from its DSL as the editor reads it
 * (`parseSynth` of the metamodels' browser bundle):
 *
 * 1. synthy and the metamodels validator refuse the same mutations of it, with the same codes (SYN-E027,
 *    SYN-E028, SYN-E029);
 * 2. synthy generates it: the pins where the story puts them, a projection's pin and a re-entry's pin as the copies
 *    of the pinned order, the re-entry's pin differing only where it says, a document the validator accepts.
 *
 * One refusal is synthy's alone: a projection's pin whose source the last run does not select (the validator does
 * not compute a schedule against a history).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { generate } from '../src/engine/generate.js';
import { check } from '../src/check/index.js';
import { parseScenario } from '../src/scenario/load.js';
import { toGeneration, type Generation } from '../src/emit/generation.js';
import { printScenario } from '../src/scenario/print.js';
import type { DomainModel } from '../src/domain/model.js';

const root = resolve(import.meta.dirname, '..');
const CREATED = '2026-11-10T09:00:00Z';
const bundle = resolve(root, '../metamodels/src/langium/specy-domain/out/browser/specy-domain-langium.mjs');
const validator = resolve(root, '../metamodels/src/langium/specy-domain/out/cli/specy.js');
const domainText = readFileSync(resolve(root, 'test/fixtures/bakery/bakery.domain'), 'utf8');
const domain = () => JSON.parse(readFileSync(resolve(root, 'test/fixtures/domains/bakery.domain.json'), 'utf8')) as DomainModel;
// The story as synced (its nightly projection keeps a collected order in the books, so the run selects Saturday's)
const story = readFileSync(resolve(root, 'test/fixtures/bakery/bakery-story.synth'), 'utf8');

type Parsed = { scenario: Record<string, unknown>; diagnostics: { severity: string; code?: string; message: string }[]; ok: boolean };
let parseSynth: ((synth: string, domain: string, fileName?: string) => Promise<Parsed>) | undefined;

beforeAll(async () => {
    if (existsSync(bundle)) parseSynth = ((await import(pathToFileURL(bundle).href)) as { parseSynth: typeof parseSynth }).parseSynth;
});

const codes = async (text: string) => {
    const r = await parseSynth!(text, domainText, 'bakery-story.synth');
    const byValidator = [...new Set(r.diagnostics.filter(d => d.severity === 'error').map(d => d.code ?? `(no code) ${d.message}`))].sort();
    let bySynthy: string[];
    try {
        bySynthy = [...new Set(check(domain(), parseScenario(r.scenario)).conflicts.filter(c => c.severity === 'error').map(c => c.code))].sort();
    } catch (e) {
        bySynthy = [`load: ${(e as Error).message}`];
    }
    return { byValidator, bySynthy, scenario: r.scenario };
};

describe.skipIf(!existsSync(bundle))('the bakery story, from its DSL', () => {
    const mutations: [string, (s: string) => string, string][] = [
        ['a copy of a key no pin has', s => s.replace('typed = Invoice copy of saturday', 'typed = Invoice copy of sunday'), 'SYN-E027'],
        ['a copy of a pin of another class', s => s.replace('typed = Invoice copy of saturday', 'typed = Invoice copy of regular'), 'SYN-E028'],
        ['a history instant after as-of', s => s.replace('cancelled at 2026-03-10T07:00:00Z', 'cancelled at 2026-05-10T07:00:00Z'), 'SYN-E027'],
        ['a state of a machine the class lacks', s => s.replace('OrderLifecycle.placed', 'Other.placed'), 'SYN-E027'],
        ['a state the machine lacks', s => s.replace('collected at 2026-03-07T09:30:00Z on "Collect"', 'eaten at 2026-03-07T09:30:00Z'), 'SYN-E027'],
        ['a state field against the history', s => s.replace('placedAt = 2026-03-07T08:10:00Z', 'placedAt = 2026-03-07T08:10:00Z\n            status = paid'), 'SYN-E027'],
        ['an identity of the wrong type', s => s.replace('id "5f6e7d8c-9b0a-4f1e-8d2c-3b4a5f6e7d8c"', 'id "not-a-uuid"'), 'SYN-E027'],
        ['a slot the class lacks', s => s.replace('name = "Sample regular"', 'nom = "Sample regular"'), 'SYN-E027'],
        ['a link to no pin', s => s.replace('referredBy -> regular', 'referredBy -> nobody'), 'SYN-E027'],
        ['a population on a copy target', s => s.replace('OrderLine per Order 1..4', 'OrderLine per Order 1..4\n        Invoice count 3'), 'SYN-E029'],
        ['values on a projection pin', s => s.replace(`nightly = PaidOrder copy of saturday label "Saturday's order in the books"`, `nightly = PaidOrder copy of saturday label "Saturday's order in the books" { total = 1 }`), 'SYN-E028'],
        ['a pin of a copy target without copy of', s => s.replace('typed = Invoice copy of saturday', 'typed = Invoice'), 'SYN-E028'],
        ['two copies of one row', s => s.replace('// a re-entry states', 'typed2 = Invoice copy of saturday\n        // a re-entry states'), 'SYN-E028'],
        ['more pins than the count', s => s.replace('Customer  count 20', 'Customer  count 1'), 'SYN-E028'],
        ['an owned part without in', s => s.replace('croissants = OrderLine in saturday.lines', 'croissants = OrderLine'), 'SYN-E028'],
        ['a drift rate of 0%', s => s.replace('mistyped 2%', 'mistyped 0%'), 'SYN-E029'],
        ['a drift on a uuid', s => s.replace('orderId      = id', 'orderId      = id retyped'), 'SYN-E029'],
        ['a where on a field the source lacks', s => s.replace('where status = paid or status = collected after', 'where colour = red after'), 'SYN-E029'],
        ['an identity taken from a pin that states none', s => s.replace('loyaltyCode = regular.loyaltyCode :: "the card the regular passed on"', 'loyaltyCode = regular.loyaltyCode :: "the card the regular passed on"\n            id = forgotten.id'), 'SYN-E027'],
    ];

    it('is accepted by both', async () => {
        const r = await codes(story);
        expect(r.byValidator).toEqual([]);
        expect(r.bySynthy).toEqual([]);
    });

    it.each(mutations)('both refuse %s, with the same code', async (_name, mutate, code) => {
        const text = mutate(story);
        expect(text).not.toBe(story);
        const r = await codes(text);
        expect(r.byValidator).toEqual([code]);
        expect(r.bySynthy).toEqual([code]);
    });

    it('accepts a history that begins before the horizon: its steps come first in the log', async () => {
        const text = story.replace('OrderLifecycle.placed at 2026-03-09T17:00:00Z', 'OrderLifecycle.placed at 2026-02-20T17:00:00Z').replace('cancelled at 2026-03-10T07:00:00Z', 'cancelled at 2026-02-21T07:00:00Z');
        expect(text).not.toBe(story);
        const r = await codes(text);
        expect(r.byValidator).toEqual([]);
        expect(r.bySynthy).toEqual([]);
        const d = domain();
        const g = toGeneration(generate(d, parseScenario(r.scenario)), d, { createdAt: CREATED, scenario: { inline: r.scenario } });
        const forgotten = g.individuals!.find(i => i.$label === 'Never collected')!;
        expect(g.log!.slice(0, 2).map(x => [x.at, x.about?.id, x.transition?.to])).toEqual([
            ['2026-02-20T17:00:00Z', forgotten.$id, 'placed'],
            ['2026-02-21T07:00:00Z', forgotten.$id, 'cancelled'],
        ]);
    });

    it("refuses, alone, a projection's pin whose source the last run does not select (SYN-E028)", async () => {
        const r = await codes(story.replace('where status = paid or status = collected refreshed', 'where status = paid refreshed'));
        expect(r.byValidator).toEqual([]);
        const conflicts = check(domain(), parseScenario(r.scenario)).conflicts.filter(c => c.severity === 'error');
        expect(conflicts.map(c => `${c.code} ${c.message}`)).toEqual(['SYN-E028 Pin nightly: PaidOrder holds no copy of saturday at the end: its last run before as-of, at 2026-03-31T02:00Z, finds saturday collected (where status = paid).']);
    });
});

describe.skipIf(!existsSync(bundle))('pins and copies printed as .synth', () => {
    // parse(print(s)) = s: the printer writes them as metamodels' printer does, the parser reads them back
    const cases: [string, string, boolean][] = [
        ['test/fixtures/bakery/bakery-story.synth.json', 'test/fixtures/bakery/bakery.domain', true],
        ['test/fixtures/shop/tags.synth.json', 'test/fixtures/shop/shop.domain', true],
        ['test/fixtures/shop/feed.synth.json', 'test/fixtures/shop/shop.domain', true],
        ['test/fixtures/shop/story.synth.json', 'test/fixtures/shop/shop.domain', true],
    ];
    it.each(cases)('%s', async (file, model, clean) => {
        const json = JSON.parse(readFileSync(resolve(root, file), 'utf8')) as Record<string, unknown>;
        const text = printScenario(parseScenario(json));
        const r = await parseSynth!(text, readFileSync(resolve(root, model), 'utf8'), 'printed.synth');
        if (clean) expect(r.diagnostics.filter(d => d.severity === 'error')).toEqual([]);
        const strip = (o: Record<string, unknown>) => {
            const c = { ...o };
            delete c.parser;
            delete c.$schema;
            return c;
        };
        expect(strip(r.scenario)).toEqual(strip(json));
    });
});

describe.skipIf(!existsSync(bundle))('the bakery story, generated', () => {
    let g: Generation;
    let tmp: string;
    beforeAll(async () => {
        const r = await parseSynth!(story, domainText, 'bakery-story.synth');
        const d = domain();
        g = toGeneration(generate(d, parseScenario(r.scenario)), d, { createdAt: CREATED, scenario: { inline: r.scenario } });
        tmp = mkdtempSync(join(tmpdir(), 'synthy-bakery-'));
    });
    afterAll(() => rmSync(tmp, { recursive: true, force: true }));
    const labelled = (label: string) => g.individuals!.find(i => i.$label === label)!;

    it('holds the pins where the story puts them', () => {
        const regular = labelled('The regular');
        expect(regular).toMatchObject({ $entity: 'Customer', $id: '0c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e', name: 'Sample regular', loyaltyCode: 'CRUMB-7', $description: 'comes every morning' });
        expect(labelled('The newcomer').loyaltyCode).toBe('CRUMB-7');
        const saturday = labelled("Saturday's order");
        expect(saturday).toMatchObject({ $id: '5f6e7d8c-9b0a-4f1e-8d2c-3b4a5f6e7d8c', status: 'collected', total: { amount: 12.4, currency: 'EUR' } });
        const steps = g.log!.filter(s => s.about?.id === saturday.$id && s.transition).map(s => [s.at, s.transition!.to]);
        expect(steps).toEqual([['2026-03-07T08:10:00Z', 'placed'], ['2026-03-07T08:12:00Z', 'paid'], ['2026-03-07T09:30:00Z', 'collected']]);
        // a history that names its machine
        const forgotten = labelled('Never collected');
        expect(g.log!.filter(s => s.about?.id === forgotten.$id && s.transition).map(s => s.transition!.to)).toEqual(['placed', 'cancelled']);
        expect(g.checks!.filter(c => c.source?.kind === 'note').map(c => c.source!.name).sort()).toEqual(['forgotten', 'saturday', 'typed']);
        // the author's verdict: a note holds unless it says broken
        expect(g.checks!.find(c => c.source?.name === 'typed')).toMatchObject({ path: 'amount', label: 'the invoice matches its order', holds: false, detail: '12.04 against 12.40' });
        // a value taken from another pin, its pair labelled by its description
        const newcomer = labelled('The newcomer');
        expect((g.sameValues ?? []).find(s => s.from.id === newcomer.$id)).toMatchObject({ pairs: [['loyaltyCode', 'loyaltyCode']], label: 'the card the regular passed on' });
    });

    it("gives the projection's pin to the copy of Saturday's order, with its label only", () => {
        const nightly = labelled("Saturday's order in the books");
        expect(nightly).toMatchObject({ $entity: 'PaidOrder', $id: '5f6e7d8c-9b0a-4f1e-8d2c-3b4a5f6e7d8c', total: 12.4, paidAt: '2026-03-07T08:12:00Z' });
    });

    it("gives the re-entry's pin to the invoice typed from Saturday's order: its stated fields replace the copy's, the others copied as they are", () => {
        const typed = labelled('The invoice with a wrong total');
        expect(typed).toMatchObject({ $entity: 'Invoice', orderId: '5f6e7d8c-9b0a-4f1e-8d2c-3b4a5f6e7d8c', amount: 12.04, customerName: 'Sample regular', note: null, $description: '12.40 typed as 12.04' });
        // the name is the same in both contexts, the amount is not; the order's identity, typed as the invoice's
        // orderId, is the same value too (either side of a pair may be an identity): labelled by the copy's description
        const same = (g.sameValues ?? []).filter(s => s.from.id === typed.$id);
        expect(same).toEqual([
            { from: { $ref: 'Invoice', id: typed.$id }, to: { $ref: 'Order', id: '5f6e7d8c-9b0a-4f1e-8d2c-3b4a5f6e7d8c' }, pairs: [['orderId', 'id']], label: 'typed again by the accountant' },
            { from: { $ref: 'Invoice', id: typed.$id }, to: { $ref: 'Customer', id: '0c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e' }, pairs: [['customerName', 'name']], label: 'typed again by the accountant' },
        ]);
        // and the projection's pairs by its own
        expect((g.sameValues ?? []).filter(s => s.from.$ref === 'PaidOrder').every(s => s.label === 'the nightly synchronization')).toBe(true);
    });

    it.skipIf(!existsSync(validator))('passes the metamodels validator', () => {
        const file = join(tmp, 'bakery.generation.json');
        writeFileSync(file, JSON.stringify(g, null, 2));
        const r = spawnSync(process.execPath, [validator, 'validate', file], { encoding: 'utf8' });
        expect(r.status, r.stdout + r.stderr).toBe(0);
    });
});

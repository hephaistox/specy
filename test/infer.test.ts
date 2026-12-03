/**
 * Inferred fields (ROADMAP, M15): text a language model writes from the row's other values, after the deterministic
 * pass. The inferrer is the test's own: it counts its calls and answers from the prompt, so nothing here reaches a
 * model. The orders example carries the cases; the roster fixture has a field a rule reads.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check } from '../src/check/index.js';
import type { ConstructModel, DomainModel } from '../src/domain/model.js';
import { DomainIndex } from '../src/domain/index.js';
import { canProduceAgain, inferencesOf, produceAgain } from '../src/edits/replay.js';
import { datasetFiles } from '../src/emit/bundle.js';
import type { Dataset } from '../src/emit/dataset.js';
import { toGeneration, type Generation } from '../src/emit/generation.js';
import { generate } from '../src/engine/generate.js';
import { boundBroken, enrich, enrichPinned, inferenceEstimate, inferenceKey, InferenceLock, placeholdersOf, readersOf, renderPrompt, type InferenceRequest, type Inferrer } from '../src/infer/index.js';
import { exactOption } from '../src/interpreter/index.js';
import { parseScenario, ScenarioFormatError } from '../src/scenario/load.js';
import { printScenario } from '../src/scenario/print.js';
import type { Infer } from '../src/scenario/model.js';
import { ordersDomain } from './helpers.js';

const root = resolve(import.meta.dirname, '..');
const orders = ordersDomain();
const ordersJson = () => JSON.parse(readFileSync(resolve(root, 'examples/orders/orders.synth.json'), 'utf8')) as Record<string, any>;
/** The orders scenario with these inferences, and whatever else `more` changes of it. */
const scenarioJson = (infers: Infer[], more: (doc: Record<string, any>) => void = () => undefined) => {
    const doc = ordersJson();
    doc.vocabulary = { ...(doc.vocabulary ?? {}), infers };
    more(doc);
    return doc;
};
const DESCRIPTION: Infer = { field: 'Product.description', prompt: 'Describe the product {name}, sold {price.amount} {price.currency}, in one sentence.', shape: 'row' };
const REASON: Infer = { field: 'Payment.failureReason', prompt: 'Why a {method} payment of an order that is {order.status} failed, in a few words.', count: 3 };

/** A model of the test's own: it answers from the prompt, and counts what it is asked. */
function counting(answer: (r: InferenceRequest) => string | null = r => `${r.variant ? `(${r.variant.index + 1}/${r.variant.of}) ` : ''}${r.prompt}`) {
    const seen: InferenceRequest[] = [];
    let calls = 0;
    const inferrer: Inferrer = async requests => {
        calls++;
        seen.push(...requests);
        return requests.map(answer);
    };
    return { inferrer, seen, calls: () => calls };
}
const bytes = (ds: Dataset) => datasetFiles(ds).map(f => `${f.path}\n${f.text}`).join('\n');
const column = (ds: Dataset, table: string, name: string) => ds.tables.find(t => t.name === table)!.rows.map(r => r[name]);
const errors = (doc: unknown, domain: DomainModel = orders) => check(domain, parseScenario(doc)).conflicts.filter(c => c.severity === 'error');
const sorted = (g: Generation) => JSON.stringify(Object.fromEntries(Object.entries(g).sort(([a], [b]) => (a < b ? -1 : 1))));

describe('a scenario that infers', () => {
    const doc = scenarioJson([DESCRIPTION, REASON]);
    const base = generate(orders, parseScenario(doc));

    it('generates what it generates without: every inferred field holds its fallback, and no model is needed', () => {
        const without = generate(orders, parseScenario(ordersJson()));
        expect(base.tables).toEqual(without.tables);
        expect(base.facts).toEqual(without.facts);
        // the scenario's digest is its own; nothing else of the manifest moves
        expect({ ...base.manifest, scenarioDigest: '' }).toEqual({ ...without.manifest, scenarioDigest: '' });
        expect(base.inferences!.map(p => [p.field, p.shape, p.count, p.sources.map(s => `${s.path}=${s.entity}.${s.column}`)])).toEqual([
            ['Product.description', 'row', 1, ['name=Product.name', 'price.amount=Product.price_amount', 'price.currency=Product.price_currency']],
            ['Payment.failureReason', 'pool', 3, ['method=Payment.method', 'order.status=Order.status']],
        ]);
        expect(without.inferences).toBeUndefined();
    });

    it('is whole under `off`, the default: no call, no change', async () => {
        const model = counting();
        const off = await enrich(base, { inferrer: model.inferrer });
        expect(off.dataset).toBe(base);
        expect([off.report.policy, off.report.asked, model.calls()]).toEqual(['off', 0, 0]);
    });

    it('states what a live run would ask before any call is made, and what each prompt sends', () => {
        const estimate = inferenceEstimate(base);
        expect(estimate.map(e => [e.field, e.shape, e.rows, e.texts, e.toAsk])).toEqual([
            ['Product.description', 'row', 52, 52, 52],
            // a pool: 3 texts for each of the 15 combinations of method and status the rows hold, whatever their number
            ['Payment.failureReason', 'pool', 968, 45, 45],
        ]);
        expect(estimate[1].sends).toEqual([{ path: 'method', from: 'Payment.method' }, { path: 'order.status', from: 'Order.status' }]);
    });

    it('`live` asks for each text once, in batches, and replaces the field; nothing else of the dataset changes', async () => {
        const model = counting();
        const live = await enrich(base, { policy: 'live', inferrer: model.inferrer, batch: 25 });
        expect([live.report.asked, live.report.calls, model.calls(), live.lock.size]).toEqual([97, 5, 5, 97]);
        expect(live.report.fields.map(f => [f.field, f.rows, f.inferred, f.fallback, f.retried])).toEqual([['Product.description', 52, 52, 0, 0], ['Payment.failureReason', 968, 968, 0, 0]]);
        const names = column(base, 'Product', 'name');
        expect(column(live.dataset, 'Product', 'description').slice(0, 2)).toEqual(names.slice(0, 2).map((n, i) => `Describe the product ${String(n)}, sold ${String(column(base, 'Product', 'price_amount')[i])} EUR, in one sentence.`));
        // a pool: each row holds one of the three texts of its own values
        // (an optional field the run left empty stays empty: the deterministic pass decides that it is there)
        const reasons = new Set((column(live.dataset, 'Payment', 'failureReason') as (string | null)[]).filter((r): r is string => r !== null));
        expect(column(live.dataset, 'Payment', 'failureReason').map(r => r === null)).toEqual(column(base, 'Payment', 'failureReason').map(r => r === null));
        expect(reasons.size).toBeGreaterThan(15);
        expect(reasons.size).toBeLessThanOrEqual(45);
        expect([...reasons].every(r => /^\(\d\/3\) Why a \w+ payment of an order that is \w+ failed/.test(r))).toBe(true);
        // every other column, every fact and every question as they were
        for (const t of base.tables) {
            const after = live.dataset.tables.find(x => x.name === t.name)!;
            const skip = t.name === 'Product' ? 'description' : t.name === 'Payment' ? 'failureReason' : undefined;
            expect(after.rows.map(r => ({ ...r, ...(skip ? { [skip]: null } : {}) }))).toEqual(t.rows.map(r => ({ ...r, ...(skip ? { [skip]: null } : {}) })));
        }
        expect(live.dataset.facts).toBe(base.facts);
        // the manifest marks the column and counts
        const marked = live.dataset.manifest.tables.flatMap(t => t.columns.filter(c => c.inferred).map(c => [t.name, c.name, c.inferred]));
        expect(marked.sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
            ['Payment', 'failureReason', { shape: 'pool', rows: 968, fallback: 0, retried: 0 }],
            ['Product', 'description', { shape: 'row', rows: 52, fallback: 0, retried: 0 }],
        ]);
        expect(base.manifest.tables.flatMap(t => t.columns.filter(c => c.inferred))).toEqual([]);
    });

    it('`live` then `pinned` give the same dataset and the same generation, byte for byte; a second live run asks nothing', async () => {
        const model = counting();
        const live = await enrich(base, { policy: 'live', inferrer: model.inferrer });
        const lockText = live.lock.print();
        const silent = counting();
        const pinned = await enrich(generate(orders, parseScenario(doc)), { policy: 'pinned', lock: lockText, inferrer: silent.inferrer });
        expect(silent.calls()).toBe(0);
        expect(pinned.report.missing).toBe(0);
        expect(bytes(pinned.dataset)).toBe(bytes(live.dataset));
        expect(bytes(live.dataset)).not.toBe(bytes(base));
        const generationOf = (ds: Dataset) => JSON.stringify(toGeneration(ds, orders, { createdAt: '2026-12-02T00:00:00Z', scenario: { inline: doc } }));
        expect(generationOf(pinned.dataset)).toBe(generationOf(live.dataset));
        // without waiting, the same
        expect(bytes(enrichPinned(base, lockText).dataset)).toBe(bytes(live.dataset));
        const again = await enrich(base, { policy: 'live', lock: lockText, inferrer: silent.inferrer });
        expect([silent.calls(), again.report.asked, again.lock.added.length]).toEqual([0, 0, 0]);
        expect(bytes(again.dataset)).toBe(bytes(live.dataset));
    });

    it('adding a column, a rule or an outcome to the scenario makes no call: the values a prompt carries come from anchored streams', async () => {
        const live = await enrich(base, { policy: 'live', inferrer: counting().inferrer });
        const more = scenarioJson([DESCRIPTION, REASON], d => {
            d.vocabulary.words = [...(d.vocabulary.words ?? []), { field: 'Customer.name', values: ['Ada Lovelace', 'Grace Hopper', 'Edsger Dijkstra', 'Barbara Liskov'] }];
            d.distributions = [...(d.distributions ?? []), { field: 'Product.rating', shape: 'among', values: [4, 5] }];
        });
        const changed = generate(orders, parseScenario(more));
        expect(bytes(changed)).not.toBe(bytes(base));
        const silent = counting();
        const second = await enrich(changed, { policy: 'live', lock: live.lock.print(), inferrer: silent.inferrer });
        expect([silent.calls(), second.report.asked]).toEqual([0, 0]);
        expect(column(second.dataset, 'Product', 'description')).toEqual(column(live.dataset, 'Product', 'description'));
    });

    it('`pinned` reports the keys its lock lacks, and their rows keep the fallback', async () => {
        const live = await enrich(base, { policy: 'live', inferrer: counting().inferrer });
        const kept = live.lock.entries().filter(e => e.field !== 'Product.description' || e.values.name !== column(base, 'Product', 'name')[0]);
        const pinned = await enrich(base, { policy: 'pinned', lock: new InferenceLock(kept) });
        expect(pinned.report.missing).toBe(1);
        expect(pinned.report.fields[0]).toMatchObject({ inferred: 51, fallback: 1 });
        expect(column(pinned.dataset, 'Product', 'description')[0]).toBe(column(base, 'Product', 'description')[0]);
        // no lock at all: every row keeps its fallback, the bytes of the tables are the run's own
        const empty = await enrich(base, { policy: 'pinned' });
        expect(empty.report.missing).toBe(97);
        expect(empty.dataset.tables).toEqual(base.tables);
        await expect(enrich(base, { policy: 'live' })).rejects.toThrow(/give an `inferrer`/);
    });

    it('a text that breaks the field\'s bounds is asked again, then the fallback stands, and both are counted', async () => {
        // maxLength(500) on Payment.failureReason: the first text of each pool is too long once, the second always
        const long = 'x'.repeat(501);
        const model = counting(r => (r.field !== 'Payment.failureReason' ? r.prompt : r.variant!.index === 1 ? long : r.variant!.index === 0 && r.attempt === 1 ? long : `fits (${r.attempt})`));
        const live = await enrich(base, { policy: 'live', inferrer: model.inferrer, batch: 1000 });
        const second = model.seen.filter(r => r.attempt === 2);
        expect(second.length).toBe(30);
        expect(second.every(r => r.refused === 'longer than maxLength(500)' && r.previous === long)).toBe(true);
        const f = live.report.fields[1];
        expect(f.inferred + f.fallback).toBe(968);
        expect(f.fallback).toBeGreaterThan(0);
        expect(f.retried).toBeGreaterThan(f.fallback);
        const reasons = (column(live.dataset, 'Payment', 'failureReason') as (string | null)[]).filter((r): r is string => r !== null);
        expect(reasons.every(r => r.length <= 500)).toBe(true);
        expect(reasons.filter(r => r === 'fits (2)').length).toBe(f.retried - f.fallback);
        // the lock records the refusal: the pinned run writes the same bytes and the same counts, and nobody is asked a third time
        const refused = live.lock.entries().filter(e => e.text === null);
        expect(refused.length).toBe(15);
        expect(refused[0]).toMatchObject({ refused: 'longer than maxLength(500)', attempts: 2 });
        const pinned = enrichPinned(base, live.lock.print());
        expect(bytes(pinned.dataset)).toBe(bytes(live.dataset));
        expect(pinned.report.fields).toEqual(live.report.fields);
        const silent = counting();
        await enrich(base, { policy: 'live', lock: live.lock.print(), inferrer: silent.inferrer });
        expect(silent.calls()).toBe(0);
        // a lock edited by hand is held to the same bounds
        const edited = new InferenceLock(live.lock.entries().map(e => (e.field === 'Product.description' ? { ...e, text: 'y'.repeat(2001) } : e)));
        expect(enrichPinned(base, edited).report.fields[0]).toMatchObject({ inferred: 0, fallback: 52 });
    });

    it('per row, a limit sends the rows beyond it to the fallback, and a model that says nothing leaves it too', async () => {
        const limited = generate(orders, parseScenario(scenarioJson([{ ...DESCRIPTION, limit: 10 }])));
        expect(inferenceEstimate(limited)[0]).toMatchObject({ rows: 52, texts: 10 });
        const model = counting();
        const live = await enrich(limited, { policy: 'live', inferrer: model.inferrer });
        expect([model.seen.length, live.report.fields[0].inferred, live.report.fields[0].fallback]).toEqual([10, 10, 42]);
        expect(column(live.dataset, 'Product', 'description').slice(10)).toEqual(column(limited, 'Product', 'description').slice(10));
        const mute = await enrich(limited, { policy: 'live', inferrer: counting(() => null).inferrer });
        expect(mute.report.fields[0]).toMatchObject({ inferred: 0, fallback: 52, retried: 10 });
        await expect(enrich(limited, { policy: 'live', inferrer: async () => ['one'] })).rejects.toThrow(/answered 1 texts for 10 prompts/);
    });

    it('another model\'s texts are another lock\'s: the model\'s name is part of every key', async () => {
        const a = await enrich(base, { policy: 'live', inferrer: counting().inferrer, model: 'model-a' });
        const b = counting();
        const second = await enrich(base, { policy: 'live', inferrer: b.inferrer, model: 'model-b', lock: a.lock.print() });
        expect(b.seen.length).toBe(97);
        expect(second.lock.size).toBe(194);
        expect(inferenceKey('m', 'E.f', 'p', { a: 1, b: 2 })).toBe(inferenceKey('m', 'E.f', 'p', { b: 2, a: 1 }));
        expect(inferenceKey('m', 'E.f', 'p', { a: 1 })).not.toBe(inferenceKey('m', 'E.f', 'p', { a: 1 }, 0));
    });
});

describe('in a generation', () => {
    const doc = scenarioJson([DESCRIPTION, REASON]);
    const base = generate(orders, parseScenario(doc));

    it('the creation of an inferred slot says who wrote it, and the recipe names the lock', async () => {
        const live = await enrich(base, { policy: 'live', inferrer: counting().inferrer });
        const g = toGeneration(live.dataset, orders, { createdAt: '2026-12-02T00:00:00Z', scenario: { inline: doc }, exact: exactOption(orders, doc) });
        const inferred = (g.log ?? []).flatMap(s => (s.changes ?? []).filter(c => c.by === 'inferred'));
        expect(inferred.length).toBe(968);
        expect(new Set(inferred.map(c => `${c.target.$ref}.${c.path}`))).toEqual(new Set(['Payment.failureReason']));
        expect(inferencesOf(g)).toEqual({ sha256: live.lock.digest(), model: 'model', texts: 97 });
        // without enrich, nothing of the kind
        const plain = toGeneration(base, orders, { createdAt: '2026-12-02T00:00:00Z', scenario: { inline: doc }, exact: exactOption(orders, doc) });
        expect(inferencesOf(plain)).toBeUndefined();
        expect((plain.log ?? []).some(s => (s.changes ?? []).some(c => c.by === 'inferred'))).toBe(false);
    }, 120_000);

    it('is produced again from its recipe and its lock, byte for byte; without the lock, canProduceAgain says so', async () => {
        const live = await enrich(base, { policy: 'live', inferrer: counting().inferrer });
        const g = toGeneration(live.dataset, orders, { createdAt: '2026-12-02T00:00:00Z', scenario: { inline: doc } });
        expect(canProduceAgain(g)).toMatch(/a language model wrote 97 of its texts: the recipe gives them again only with their lock/);
        expect(canProduceAgain(g, { inferences: live.lock })).toBeUndefined();
        const without = produceAgain(g, orders);
        expect(without.ok).toBe(false);
        const again = produceAgain(g, orders, { inferences: live.lock.print() });
        expect(again.ok && sorted(again.generation)).toBe(sorted(g));
        // a lock that has grown since holds the same texts: the same generation
        const grown = new InferenceLock([...live.lock.entries(), { key: 'another', field: 'Product.description', model: 'model', values: {}, text: 'unused' }]);
        const fromGrown = produceAgain(g, orders, { inferences: grown });
        expect(fromGrown.ok && sorted(fromGrown.generation)).toBe(sorted(g));
        // one that lacks a text is refused, with the two digests
        const short = produceAgain(g, orders, { inferences: new InferenceLock(live.lock.entries().slice(1)) });
        expect(!short.ok && short.reason).toMatch(/the lock given lacks 1 of the texts the recipe names/);
    }, 120_000);
});

describe('check refuses a field a model cannot write (SYN-E030)', () => {
    const refusal = (infers: Infer[], more?: (doc: Record<string, any>) => void) => errors(scenarioJson(infers, more)).map(c => `${c.code} ${c.message}`);

    it('accepts a text field of the entity that nothing reads', () => {
        expect(refusal([DESCRIPTION, REASON])).toEqual([]);
    });

    it('refuses what is not a text field of the entity itself, an identity, a field inferred twice', () => {
        expect(refusal([{ field: 'Product.rating', prompt: 'a rating' }])[0]).toMatch(/^SYN-E030 An inferred field is a text field of the entity itself; Product.rating is a int/);
        expect(refusal([{ field: 'Order.status', prompt: 'a status' }])[0]).toMatch(/Order.status is a OrderStatus/);
        expect(refusal([{ field: 'Customer.shippingAddress.city', prompt: 'a city' }])[0]).toMatch(/inside a value/);
        expect(refusal([{ field: 'Product.nothing', prompt: 'x' }])[0]).toMatch(/not a field of the model/);
        expect(refusal([{ field: 'Basket.note', prompt: 'x' }])[0]).toMatch(/Basket is not an entity the scenario generates/);
        expect(refusal([DESCRIPTION, { ...DESCRIPTION, prompt: 'again' }])[0]).toMatch(/Product.description is inferred twice/);
    });

    it('refuses a prompt that reads what the row does not reach', () => {
        expect(refusal([{ ...DESCRIPTION, prompt: 'about {colour}' }])[0]).toMatch(/reads \{colour\}, which is not a field of Product/);
        expect(refusal([{ ...REASON, prompt: 'for {order.customer.name}' }])[0]).toMatch(/reads \{order.customer.name\}, which crosses a second reference/);
        expect(refusal([{ ...DESCRIPTION, prompt: 'like {description}' }])[0]).toMatch(/reads \{description\}, the field itself/);
        expect(refusal([{ field: 'Product.name', prompt: 'a name for {description}' }, DESCRIPTION])[0]).toMatch(/another inferred field/);
        // the row's own field, with or without the entity's name; a per parent's by its name
        expect(refusal([{ ...DESCRIPTION, prompt: '{Product.name} {name}' }])).toEqual([]);
    });

    it('refuses a field the scenario itself reads: a condition, a grammar\'s `by`', () => {
        const read = refusal([{ field: 'Product.name', prompt: 'a product name' }], d => {
            d.distributions = [...(d.distributions ?? []), { field: 'Product.rating', when: { field: 'Product.name', value: 'Oak Notebook' }, shape: 'among', values: [5] }];
        });
        expect(read.some(m => /^SYN-E030 Product.name is read by distributions: Product.rating: what a model writes there would decide a fact/.test(m))).toBe(true);
    });

    /** A model of one aggregate, whose invariant is the expression given. */
    const evaluations = (expression: unknown): DomainModel =>
        ({
            ...orders,
            modules: undefined,
            organizations: [{ name: 'O', contexts: [{ name: 'C', modules: [{ name: 'M', definitions: { aggregates: [{ kind: 'aggregate', name: 'Evaluation', identity: { name: 'id', type: 'uuid' }, fields: [{ name: 'conclusion', type: 'string' }, { name: 'actions', type: 'string', constraints: ['optional'] }], invariants: [{ name: 'actionsWhenNotConfirmed', expression, enforcement: 'rejection' }] }] } }] }] }],
        }) as unknown as DomainModel;
    const evaluationScenario = { name: 'Evaluations', seed: 1, asOf: '2026-01-01T00:00:00Z', horizon: { from: '2025-01-01', to: '2026-01-01' }, populations: [{ entity: 'Evaluation', count: 5 }], vocabulary: { infers: [{ field: 'Evaluation.actions', prompt: 'The actions planned after the conclusion {conclusion}', shape: 'row' }] } };

    it('refuses a field a rule of the model reads, and says which; generate refuses with it', () => {
        const read = evaluations({ left: { path: 'Evaluation.actions' }, op: '!=', right: { kind: 'string', value: 'none' } });
        const found = errors(evaluationScenario, read);
        expect(found.map(c => c.code)).toEqual(['SYN-E030']);
        expect(found[0].message).toBe('Evaluation.actions is read by invariant actionsWhenNotConfirmed: what a model writes there would decide a fact.');
        expect(found[0].remedy).toMatch(/A rule may ask whether the field is defined, never what it says/);
        expect(() => generate(read, parseScenario(evaluationScenario))).toThrow(/SYN-E030/);
    });

    it('accepts a field a rule only asks to be defined: the run decides that it is there, the model writes the text', async () => {
        const defined = evaluations({ left: { left: { path: 'Evaluation.conclusion' }, op: '=', right: { kind: 'string', value: 'confirmed' } }, op: 'or', right: { kind: 'isDefined', path: 'Evaluation.actions' } });
        expect(errors(evaluationScenario, defined)).toEqual([]);
        const ds = generate(defined, parseScenario(evaluationScenario));
        const live = await enrich(ds, { policy: 'live', inferrer: counting().inferrer });
        const before = column(ds, 'Evaluation', 'actions');
        const after = column(live.dataset, 'Evaluation', 'actions');
        expect(after.map(a => a === null)).toEqual(before.map(a => a === null));
        expect(after.filter(a => a !== null).every(a => /^The actions planned after the conclusion /.test(String(a)))).toBe(true);
    });

    it('a rule may ask whether the field is defined, never what it says', () => {
        const evaluation = (expression: unknown, clause?: unknown): ConstructModel =>
            ({
                kind: 'aggregate',
                name: 'Evaluation',
                identity: { name: 'id', type: 'uuid' },
                fields: [{ name: 'conclusion', type: 'string' }, { name: 'actions', type: 'string', constraints: ['optional'] }],
                invariants: [{ name: 'actionsWhenNotConfirmed', expression: expression as never }],
                operations: clause ? [{ name: 'Evaluate', detail: [clause as never] }] : [],
            }) as ConstructModel;
        const index = (c: ConstructModel) => new DomainIndex({ organizations: [{ name: 'O', contexts: [{ name: 'C', modules: [{ name: 'M', definitions: { aggregates: [c] } }] }] }] } as unknown as DomainModel);
        const defined = evaluation({ left: { left: { path: 'Evaluation.conclusion' }, op: '=', right: { kind: 'string', value: 'confirmed' } }, op: 'or', right: { kind: 'isDefined', path: 'Evaluation.actions' } });
        expect(readersOf(index(defined), defined, 'actions')).toEqual([]);
        expect(readersOf(index(defined), defined, 'conclusion')).toEqual(['invariant actionsWhenNotConfirmed']);
        const read = evaluation({ left: { path: 'actions' }, op: '!=', right: { kind: 'string', value: '' } });
        expect(readersOf(index(read), read, 'actions')).toEqual(['invariant actionsWhenNotConfirmed']);
        // an assignment writes the field, and a command's field of the same name is the command's
        const written = evaluation({ kind: 'isDefined', path: 'Evaluation.actions' }, { kind: 'creates', type: 'Evaluation', assignments: [{ field: 'actions', value: { path: 'command.actions' } }] });
        expect(readersOf(index(written), written, 'actions')).toEqual([]);
        const copied = evaluation({ kind: 'isDefined', path: 'Evaluation.actions' }, { kind: 'sets', type: 'Evaluation', assignments: [{ field: 'conclusion', value: { path: 'Evaluation.actions' } }] });
        expect(readersOf(index(copied), copied, 'actions')).toEqual(['operation "Evaluate", sets']);
    });
});

describe('the declaration', () => {
    it('is read from JSON with its defaults, and refused where it is not one', () => {
        const s = parseScenario(scenarioJson([DESCRIPTION, REASON]));
        expect(s.vocabulary!.infers).toEqual([DESCRIPTION, REASON]);
        const bad = (x: unknown) => {
            try {
                parseScenario(scenarioJson([x as Infer]));
            } catch (e) {
                return e instanceof ScenarioFormatError ? e.message : String(e);
            }
            return 'accepted';
        };
        expect(bad({ field: 'Product', prompt: 'x' })).toMatch(/vocabulary.infers\[0\].field: a text field of an entity/);
        expect(bad({ field: 'Product.description' })).toMatch(/vocabulary.infers\[0\].prompt/);
        expect(bad({ field: 'Product.description', prompt: 'x', shape: 'each' })).toMatch(/shape: pool or row/);
        expect(bad({ field: 'Product.description', prompt: 'x', shape: 'row', count: 3 })).toMatch(/a pool states how many texts it holds/);
        expect(bad({ field: 'Product.description', prompt: 'x', limit: 3 })).toMatch(/only `shape: row` has a limit/);
        expect(bad({ field: 'Product.description', prompt: 'x', count: 0 })).toMatch(/count: a whole number from 1 to 1000/);
        expect(bad({ field: 'Product.description', prompt: 'x', temperature: 1 })).toMatch(/temperature/);
    });

    it('has no .synth form yet: the printer says so rather than drop it', () => {
        expect(() => printScenario(parseScenario(scenarioJson([DESCRIPTION])))).toThrow(/Product.description infer: an inferred field has no .synth form yet: keep this scenario as JSON or YAML/);
    });

    it('a prompt names its values between braces; a lock is one line of JSON per text', () => {
        expect(placeholdersOf('{a} and {b.c}, {a} again, {not a path}, {}')).toEqual(['a', 'b.c']);
        expect(renderPrompt('{a} and {b.c} and {d}', { a: 1, 'b.c': { x: true }, d: null })).toBe('1 and {"x":true} and ');
        expect(boundBroken('ok', { minLength: 2, pattern: '[a-z]+' })).toBeUndefined();
        expect([boundBroken('', {}), boundBroken(null, {}), boundBroken('a', { minLength: 2 }), boundBroken('A1', { pattern: '[a-z]+' })]).toEqual(['an empty text', 'no text', 'shorter than minLength(2)', 'not matching pattern([a-z]+)']);
        const lock = new InferenceLock([{ key: 'k1', field: 'E.f', model: 'm', values: { a: 1 }, text: 'one' }, { key: 'k2', field: 'E.f', model: 'm', values: {}, variant: 2, text: null, refused: 'no text', attempts: 2 }]);
        const text = lock.print();
        expect(text.split('\n').length).toBe(3);
        expect(InferenceLock.parse(text).print()).toBe(text);
        expect(InferenceLock.parse(text).digest()).toBe(lock.digest());
        expect(() => InferenceLock.parse('{"key":"k"}\n')).toThrow(/inferences, line 1: an object/);
        expect(() => InferenceLock.parse('\n{ not json\n')).toThrow(/inferences, line 2: not JSON/);
        expect(InferenceLock.parse('').size).toBe(0);
    });
});

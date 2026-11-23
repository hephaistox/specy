/**
 * Generations: a dataset written as the generation document of the metamodels repo
 * (src/metamodels/GENERATION-METAMODEL.md). Every document validates against the
 * schema (schema/generation.schema.json, a copy of metamodels' src/schemas/, synced
 * by npm run sync:fixtures) with the Ajv options metamodels validates with, and keeps
 * the rules the schema cannot state: every individual once, every reference naming an
 * individual of the document, steps numbered from 1 without gaps and never going back
 * in time, causes before their effects, and a log whose last change of a slot is the
 * value the individual carries. Then the orders teaching example in detail, the
 * nesting and contexts of retail-media, determinism, `individuals: none`, and the
 * command line (`synthesis generation`, `synthesis show`) with its exit codes.
 */
import { exactOption } from '../src/interpreter/index.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { generate } from '../src/engine/generate.js';
import { parseScenario } from '../src/scenario/load.js';
import { starterScenario } from '../src/scenario/starter.js';
import { allIndividuals, findIndividuals, historyOf, modelDigest, toGeneration, GENERATION_SCHEMA_ID, type Generation, type GenerationRef } from '../src/emit/generation.js';
import type { DomainModel } from '../src/domain/model.js';
import { findParser } from '../src/node/inputs.js';
import { ordersDomain, ordersScenario } from './helpers.js';

const root = resolve(import.meta.dirname, '..');
const schemaFile = resolve(root, 'schema/generation.schema.json');
const sourceFile = resolve(root, '../metamodels/src/schemas/generation.schema.json');
const schema = JSON.parse(readFileSync(schemaFile, 'utf8'));

/** `format: date-time` as metamodels checks it (src/formats/kit/schema.ts): RFC 3339, an offset required. */
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[Tt\s](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;
const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
function isDateTime(s: string): boolean {
    const m = DATE_TIME.exec(s);
    if (!m) return false;
    const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    if (month < 1 || month > 12 || day < 1 || day > (month === 2 && !leap ? 28 : DAYS[month - 1])) return false;
    return hour <= 23 && minute <= 59 && second <= 59;
}
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
ajv.addFormat('date-time', { type: 'string', validate: isDateTime });
const validate = ajv.compile(schema);
const schemaErrors = (doc: unknown) => (validate(doc) ? [] : (validate.errors ?? []).slice(0, 10).map(e => `${e.instancePath || '/'} ${e.message}`));

const CREATED = '2026-11-10T09:00:00Z';
const teachingScenario = () => parseScenario(JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8')));
const fixture = (name: string) => JSON.parse(readFileSync(resolve(root, `test/fixtures/domains/${name}.domain.json`), 'utf8')) as DomainModel;
const keyOf = (r: { $ref?: string; $entity?: string; $context?: string; id?: unknown; $id?: unknown }) => `${r.$ref ?? r.$entity}|${r.$context ?? ''}|${String(r.id ?? r.$id)}`;

/** Every `{ $ref, id }` in a value, wherever it sits. */
function refsIn(x: unknown, out: GenerationRef[] = []): GenerationRef[] {
    if (Array.isArray(x)) for (const y of x) refsIn(y, out);
    else if (x && typeof x === 'object') {
        if ('$ref' in x && 'id' in x) out.push(x as GenerationRef);
        else for (const v of Object.values(x)) refsIn(v, out);
    }
    return out;
}

/** A slot by dotted path. */
const at = (o: unknown, path: string): unknown => path.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), o);

/** The rules of the document the schema cannot state; returns what breaks them. */
function ruleBreaks(gen: Generation): string[] {
    // a generation the CLI writes holds its history run through the interpreter (exact); the emitter alone, the plan
    const exact = !(gen.log ?? []).some(s => s.exact === false);
    const out: string[] = [];
    const all = allIndividuals(gen);
    const keys = all.map(f => keyOf(f.individual));
    const known = new Set(keys);
    if (known.size !== keys.length) out.push(`${keys.length - known.size} individual(s) appear more than once`);
    // a step may be about an instance the individuals no longer hold: that step, or a later one, removed it
    for (const s of gen.log ?? []) for (const r of (s as { removed?: { $entity: string; $id: unknown; $context?: string }[] }).removed ?? []) known.add(keyOf(r));
    // a reference and an individual name one instance when their contexts are equal or one is left out (rule 2)
    const known2 = new Set([...known].map(k => k.replace(/\|[^|]*\|/, '||')));
    const resolves = (r: GenerationRef) => known.has(keyOf(r)) || ((r as { $context?: string }).$context === undefined ? known2.has(keyOf(r)) : known.has(keyOf({ ...r, $context: undefined } as never)));
    for (const r of refsIn([gen.individuals, gen.log, gen.checks, gen.sameValues])) if (!resolves(r)) out.push(`dangling reference ${keyOf(r)}`);
    const log = gen.log ?? [];
    log.forEach((s, i) => {
        if (s.step !== i + 1) out.push(`step ${i + 1} is numbered ${s.step}`);
        if (i > 0 && Date.parse(s.at) < Date.parse(log[i - 1].at)) out.push(`step ${s.step} goes back in time`);
        if (s.causedBy) {
            if (s.causedBy.step >= s.step) out.push(`step ${s.step} is caused by a later step`);
            const cause = log[s.causedBy.step - 1];
            if (s.causedBy.event && !(cause?.events ?? []).some(e => e.name === s.causedBy!.event)) out.push(`step ${s.step}: step ${s.causedBy.step} emits no ${s.causedBy.event}`);
        }
        // the plan, read from the generator's log: an accepted command step says exact: false; the history run through the
        // interpreter: every step exact, every command step with its arguments
        if (!exact && s.kind === 'command' && s.outcome === 'accepted' && s.exact !== false) out.push(`step ${s.step}: read from synthy's log, it must say exact: false`);
        if (exact && s.kind === 'command' && s.command && !s.command.arguments) out.push(`step ${s.step}: an exact history's command step carries its arguments`);
        if (s.kind === 'command' && !s.operation && !s.command) out.push(`step ${s.step}: a command step names its operation or its command`);
    });
    // the individuals are the state after the last step: a slot's last change is the value it carries
    const byKey = new Map(all.map(f => [keyOf(f.individual), f.individual]));
    const last = new Map<string, unknown>();
    for (const s of log) for (const c of s.changes ?? []) last.set(`${keyOf(c.target)}#${c.path}`, c.to);
    for (const [k, to] of last) {
        const [ref, path] = k.split('#');
        // by value: a value or a reference is the same when it reads the same
        if (JSON.stringify(at(byKey.get(ref), path)) !== JSON.stringify(to)) out.push(`${ref}.${path}: the log ends at ${JSON.stringify(to)}, the individual holds ${JSON.stringify(at(byKey.get(ref), path))}`);
    }
    // a command reaches an instance only once it exists
    const createdAt = new Map<string, number>();
    for (const s of log) for (const r of s.created ?? []) if (!createdAt.has(keyOf(r))) createdAt.set(keyOf(r), s.step);
    for (const s of log) if (s.kind === 'command' && s.about && createdAt.has(keyOf(s.about)) && s.step < createdAt.get(keyOf(s.about))!) out.push(`step ${s.step} acts on ${keyOf(s.about)} before step ${createdAt.get(keyOf(s.about))} creates it`);
    return out.slice(0, 20);
}

describe('the generation schema', () => {
    it('is the schema the metamodels repo owns', () => {
        expect(schema.$id).toBe(GENERATION_SCHEMA_ID);
        if (existsSync(sourceFile)) expect(readFileSync(schemaFile, 'utf8')).toBe(readFileSync(sourceFile, 'utf8'));
    });
});

describe('toGeneration', () => {
    const domain = ordersDomain();
    const teaching = toGeneration(generate(domain, teachingScenario()), domain, { createdAt: CREATED, name: 'teaching' });

    it('writes the orders teaching example as a valid generation', () => {
        expect(schemaErrors(teaching)).toEqual([]);
        expect(ruleBreaks(teaching)).toEqual([]);
        expect(teaching).toMatchObject({ $schema: GENERATION_SCHEMA_ID, name: 'teaching', kind: 'dataset', synthetic: true, createdAt: CREATED });
        expect(teaching.model.digest).toMatch(/^[0-9a-f]{64}$/);
        expect(teaching.model.parser?.name).toBe('specy-domain');
        expect(teaching.recipe).toMatchObject({ tool: 'specy-synthy', seed: '12', asOf: '2025-07-01T00:00:00Z', horizon: { from: '2025-06-01T00:00:00Z', to: '2025-07-01T00:00:00Z' } });
        // the orders example after M3 reads every rule (a line's product is a reference): no warning
        expect(teaching.warnings).toBeUndefined();
        // two customers, three products, three orders, three payments; the lines live inside their order
        const count = (e: string) => teaching.individuals!.filter(i => i.$entity === e).length;
        expect([count('Customer'), count('Product'), count('Order'), count('Payment'), count('OrderLine')]).toEqual([2, 3, 3, 3, 0]);
    });

    it("digests the model as every Specy tool does: SHA-256 of its canonical JSON, whatever the key order", () => {
        const sortKeys = (v: unknown): unknown => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys((v as Record<string, unknown>)[k])])) : v);
        const { $schema, parser, ...rest } = domain as DomainModel & { $schema?: string };
        void $schema;
        void parser;
        expect(teaching.model.digest).toBe(createHash('sha256').update(JSON.stringify(sortKeys(rest))).digest('hex'));
        // the same model with its keys in another order, a $schema and another parser stamp: the same digest
        const reversed = (v: unknown): unknown => (Array.isArray(v) ? v.map(reversed) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).reverse().map(k => [k, reversed((v as Record<string, unknown>)[k])])) : v);
        const other = { ...(reversed(domain) as DomainModel), $schema: 'https://specy.ai/schemas/domain-model/1.json', parser: { name: 'specy-domain', version: '9.9.9' } };
        expect(modelDigest(other)).toBe(teaching.model.digest);
    });

    it('nests value types and owned collections, and writes references as { $ref, id }', () => {
        const order = teaching.individuals!.find(i => i.$entity === 'Order' && i.status === 'delivered')!;
        expect(Object.keys(order)).not.toContain('id');
        expect(Object.keys(order)).not.toContain('customer_id');
        expect(order.totalAmount).toEqual({ amount: expect.any(Number), currency: 'EUR' });
        expect(order.customer).toEqual({ $ref: 'Customer', id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
        expect(order.placedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
        expect(order.cancelledAt).toBeNull();
        // a line is a child entity of its order (orders after M3): an individual inside it, its product a reference
        const lines = order.lines as Record<string, unknown>[];
        expect(lines.length).toBeGreaterThanOrEqual(1);
        for (const l of lines) {
            expect(Object.keys(l).sort()).toEqual(['$entity', '$id', 'product', 'productPrice', 'quantity', 'total']);
            expect(l).toMatchObject({ $entity: 'OrderLine', product: { $ref: 'Product', id: expect.stringMatching(/^[0-9a-f-]{36}$/) } });
        }
        const payment = teaching.individuals!.find(i => i.$entity === 'Payment' && (i.order as GenerationRef).id === order.$id)!;
        expect(payment.order).toEqual({ $ref: 'Order', id: order.$id });
        // the scenario's rollup holds on the order
        const sum = lines.reduce((s, l) => s + (l.total as { amount: number }).amount, 0);
        expect(Math.round(sum * 100)).toBe(Math.round((order.totalAmount as { amount: number }).amount * 100));
    });

    it('logs each command with its transition, events, changes and cause, and each refusal with its reason', () => {
        const order = teaching.individuals!.find(i => i.$entity === 'Order' && i.status === 'delivered')!;
        const ref: GenerationRef = { $ref: 'Order', id: order.$id };
        const history = historyOf(teaching, ref);
        const walked = history.filter(s => s.transition).map(s => `${s.transition!.from}>${s.transition!.to}`);
        expect(walked).toEqual(['[*]>draft', 'draft>confirmed', 'confirmed>shipped', 'shipped>delivered']);
        const place = history.find(s => s.transition?.from === '[*]')!;
        // the order and its lines, which it owns from its creation
        const lineRefs = (order.lines as { $id: unknown }[]).map(l => ({ $ref: 'OrderLine', id: l.$id }));
        expect(place).toMatchObject({ kind: 'command', outcome: 'accepted', exact: false, operation: 'Place a new order', command: { name: 'PlaceOrder' }, created: [ref, ...lineRefs] });
        expect(place.events?.map(e => e.name)).toEqual(['OrderPlaced']);
        // M2: the order's creation sets createdAt = now() as well
        expect(place.changes).toEqual([
            { target: ref, path: 'status', from: null, to: 'draft' },
            { target: ref, path: 'placedAt', from: null, to: order.placedAt },
            { target: ref, path: 'createdAt', from: null, to: order.createdAt },
        ]);
        const confirm = history.find(s => s.command?.name === 'ConfirmOrder' && s.outcome === 'accepted')!;
        expect(confirm.changes).toEqual([
            { target: ref, path: 'status', from: 'draft', to: 'confirmed' },
            { target: ref, path: 'confirmedAt', from: null, to: order.confirmedAt },
        ]);
        // a reaction's command names the step whose event triggered it
        const notify = history.find(s => s.command?.name === 'NotifyOrderConfirmation')!;
        expect(notify.causedBy).toEqual({ step: confirm.step, event: 'OrderConfirmed' });
        expect(notify.transition).toBeUndefined();
        // refused commands, with the precondition and the reason the model gives
        const refused = teaching.log!.filter(s => s.outcome === 'rejected');
        expect(refused.length).toBe(6);
        expect(refused.find(s => s.command?.name === 'ConfirmOrder')).toMatchObject({
            kind: 'command',
            operation: 'Confirm an order after payment',
            rejection: { precondition: 'paymentMustBeCaptured', condition: 'Payment.status = captured', state: 'draft', reason: 'An order is only confirmed once its payment has been captured' },
        });
        expect(refused.every(s => s.exact === undefined && !s.changes)).toBe(true);
    });

    it('keeps a field set again by a later step only when the row carries that value', () => {
        // "Process payment for an order" ([*] → pending) sets processedAt = now(); here "Capture a payment" (pending →
        // captured) sets it again: the row keeps the first instant, so the log lists only the first change
        const d = ordersDomain();
        const payment0 = (function find(o: unknown): { name?: string; kind?: string; operations?: { name: string; detail?: unknown[] }[] } | undefined {
            if (!o || typeof o !== 'object') return undefined;
            const x = o as { name?: string; kind?: string };
            if (x.kind === 'entity' && x.name === 'Payment') return x as never;
            for (const v of Object.values(o)) {
                const hit = find(v);
                if (hit) return hit;
            }
            return undefined;
        })(d)!;
        payment0.operations!.find(op => op.name === 'Capture a payment')!.detail!.unshift({ kind: 'sets', type: 'Payment', assignments: [{ field: 'processedAt', value: { kind: 'call', path: { path: 'now' }, args: { args: [] } } }] });
        const twice = toGeneration(generate(d, teachingScenario()), d, { createdAt: CREATED, name: 'teaching' });
        const payment = twice.individuals!.find(i => i.$entity === 'Payment' && i.status === 'captured')!;
        const history = historyOf(twice, { $ref: 'Payment', id: payment.$id });
        const processedAt = history.flatMap(s => (s.changes ?? []).filter(c => c.path === 'processedAt'));
        expect(processedAt).toEqual([{ target: { $ref: 'Payment', id: payment.$id }, path: 'processedAt', from: null, to: payment.processedAt }]);
    });

    it('evaluates the rollup, the product and the equality through a reference on each instance', () => {
        const labels = new Set(teaching.checks!.map(c => c.label));
        expect([...labels].sort()).toEqual(['amount = order.totalAmount', 'total = productPrice × quantity', 'totalAmount = Σ lines.total']);
        expect(teaching.checks!.every(c => c.holds)).toBe(true);
        const rollup = teaching.checks!.find(c => c.label.startsWith('totalAmount'))!;
        // a scenario rollup is a derivation: it carries no enforcement
        expect(rollup.source).toEqual({ kind: 'derivation', name: expect.stringContaining('rollup Order.totalAmount.amount from OrderLine.total.amount') });
        expect(rollup.enforcement).toBeUndefined();
        expect(rollup.detail).toMatch(/^\d+\.\d\d = \d+\.\d\d( \+ \d+\.\d\d)*$/);
        // an order line is a child entity of its order (orders after M3): the check is about the line itself
        const product = teaching.checks!.find(c => c.label.startsWith('total ='))!;
        expect(product.about.$ref).toBe('OrderLine');
        expect(product.path).toBeUndefined();
        expect(product.source).toEqual({ kind: 'invariant', name: 'OrderLine.lineTotalConsistency' });
        expect(teaching.sameValues).toHaveLength(3);
        expect(teaching.sameValues![0]).toMatchObject({ from: { $ref: 'Payment' }, to: { $ref: 'Order' }, pairs: [['amount.amount', 'totalAmount.amount']], label: 'amount = order.totalAmount' });
    });

    it('a check that does not hold says so', () => {
        const ds = generate(domain, teachingScenario());
        const order = ds.tables.find(t => t.name === 'Order')!;
        order.rows[0].totalAmount_amount = Number(order.rows[0].totalAmount_amount) + 1;
        const gen = toGeneration(ds, domain, { createdAt: CREATED });
        const broken = gen.checks!.filter(c => !c.holds);
        expect(broken.map(c => c.label).sort()).toEqual(['amount = order.totalAmount', 'totalAmount = Σ lines.total']);
        expect(gen.sameValues).toHaveLength(2);
    });

    it('gives the same document, byte for byte, for the same dataset and options', () => {
        const again = toGeneration(generate(domain, teachingScenario()), domain, { createdAt: CREATED, name: 'teaching' });
        expect(JSON.stringify(again)).toBe(JSON.stringify(teaching));
        const later = toGeneration(generate(domain, teachingScenario()), domain, { createdAt: '2026-11-11T00:00:00Z', name: 'teaching' });
        expect(JSON.stringify({ ...later, createdAt: CREATED })).toBe(JSON.stringify(teaching));
    });

    it('with individuals: none, keeps the recipe and leaves out the instances and what is read off them', () => {
        const gen = toGeneration(generate(domain, teachingScenario()), domain, { createdAt: CREATED, individuals: 'none', model: { id: 'orders', file: 'orders.domain', sha256: 'a'.repeat(64) }, scenario: { file: 'teaching.synth', sha256: 'b'.repeat(64) } });
        expect(schemaErrors(gen)).toEqual([]);
        expect(Object.keys(gen)).not.toEqual(expect.arrayContaining(['individuals']));
        for (const k of ['individuals', 'log', 'checks', 'sameValues']) expect(gen).not.toHaveProperty(k);
        expect(gen.model).toMatchObject({ id: 'orders', file: 'orders.domain', sha256: 'a'.repeat(64), digest: teaching.model.digest });
        expect(gen.recipe.scenario).toEqual({ file: 'teaching.synth', sha256: 'b'.repeat(64), digest: teaching.recipe.scenario!.digest });
    });

    it('writes the full orders example (1 200 orders) as a valid generation', () => {
        const gen = toGeneration(generate(domain, ordersScenario()), domain, { createdAt: CREATED });
        expect(schemaErrors(gen)).toEqual([]);
        expect(ruleBreaks(gen)).toEqual([]);
        expect(gen.individuals!.filter(i => i.$entity === 'Order')).toHaveLength(1200);
        expect(gen.log!.filter(s => s.outcome === 'rejected').length).toBeGreaterThan(0);
        expect(gen.checks!.length).toBeGreaterThan(1200 * 3);
    });
});

describe('every example domain as a generation', () => {
    const dir = resolve(root, 'test/fixtures/domains');
    const names = readdirSync(dir).filter(f => f.endsWith('.domain.json')).map(f => f.replace(/\.domain\.json$/, '')).sort();

    for (const name of names) {
        it(`${name}: valid, every individual once, every reference resolved, steps in order`, () => {
            const domain = fixture(name);
            const gen = toGeneration(generate(domain, starterScenario(domain, { until: new Date(Date.UTC(2026, 0, 1)) })), domain, { createdAt: CREATED, name });
            expect(schemaErrors(gen)).toEqual([]);
            expect(ruleBreaks(gen)).toEqual([]);
        });
    }

    it('retail-media: child entities inside their aggregate, $context where two contexts declare a name', () => {
        const domain = fixture('retail-media');
        const gen = toGeneration(generate(domain, starterScenario(domain, { until: new Date(Date.UTC(2026, 0, 1)) })), domain, { createdAt: CREATED });
        const entry = gen.individuals!.find(i => i.$entity === 'JournalEntry')!;
        const lines = entry.lines as Record<string, unknown>[];
        expect(lines.length).toBeGreaterThan(0);
        expect(lines[0]).toMatchObject({ $entity: 'JournalLine', $id: expect.any(String) });
        expect(gen.individuals!.some(i => i.$entity === 'JournalLine')).toBe(false);
        const campaign = gen.individuals!.find(i => i.$entity === 'Campaign')!;
        expect((campaign.lineItems as { $entity: string }[]).every(l => l.$entity === 'LineItem')).toBe(true);
        // synthy's own columns (a synthetic state or clock) are not slots of the model
        expect(campaign).not.toHaveProperty('_state');
        expect(campaign).not.toHaveProperty('_at');
        // Account is declared by Sales and by Treasury: individuals and references name the context
        const account = gen.individuals!.find(i => i.$entity === 'Account')!;
        expect(account.$context).toBe('Treasury');
        expect(gen.individuals!.find(i => i.$entity === 'JournalEntry')!.$context).toBeUndefined();
        expect(findIndividuals(gen, 'JournalLine', String(lines[0].$id))[0].owners).toEqual([{ $ref: 'JournalEntry', id: entry.$id }]);
    });

    it("names a child entity the aggregate lists without a collection as the model's expressions do, else with a lower-case initial", () => {
        const domain = fixture('retail-media');
        // Contract lists `entities { Signatory }` and declares no collection of them
        const scenario = starterScenario(domain, { until: new Date(Date.UTC(2026, 0, 1)) });
        scenario.populations = scenario.populations.map(p => (p.entity === 'Signatory' ? { entity: 'Signatory', per: 'Contract', min: 1, max: 2 } : p));
        const plain = toGeneration(generate(domain, scenario), domain, { createdAt: CREATED });
        expect(schemaErrors(plain)).toEqual([]);
        expect(ruleBreaks(plain)).toEqual([]);
        expect(plain.individuals!.some(i => i.$entity === 'Signatory')).toBe(false);
        const contract = plain.individuals!.find(i => i.$entity === 'Contract')!;
        expect((contract.signatory as { $entity: string }[]).length).toBeGreaterThanOrEqual(1);
        expect((contract.signatory as { $entity: string }[]).every(s => s.$entity === 'Signatory')).toBe(true);
        // an operation of Contract that reads `signatories`: that is the collection's name
        const withExpr = JSON.parse(JSON.stringify(domain)) as DomainModel;
        const visit = (x: unknown): void => {
            if (Array.isArray(x)) x.forEach(visit);
            else if (x && typeof x === 'object') {
                const c = x as { kind?: string; name?: string; operations?: unknown[] };
                if (c.kind === 'aggregate' && c.name === 'Contract') (c.operations ??= []).push({ name: 'Countersign', detail: [{ kind: 'precondition', name: 'signed', condition: { path: 'signatories' } }] });
                else Object.values(x).forEach(visit);
            }
        };
        visit(withExpr);
        const named = toGeneration(generate(withExpr, scenario), withExpr, { createdAt: CREATED });
        const c2 = named.individuals!.find(i => i.$entity === 'Contract')!;
        expect(c2).not.toHaveProperty('signatory');
        expect((c2.signatories as unknown[]).length).toBe((contract.signatory as unknown[]).length);
    });

    it('url-shortener: an operation that declares no command runs as a step naming the operation alone', () => {
        const domain = fixture('url-shortener');
        const gen = toGeneration(generate(domain, starterScenario(domain, { until: new Date(Date.UTC(2026, 0, 1)) })), domain, { createdAt: CREATED });
        const bare = gen.log!.filter(s => s.kind === 'command' && !s.command);
        expect(bare.length).toBeGreaterThan(0);
        expect(bare.every(s => s.transition && s.operation && s.exact === false && s.outcome === 'accepted')).toBe(true);
        expect(gen.log!.filter(s => s.kind === 'event').length).toBeGreaterThan(0);
    });
});

const cli = resolve(root, 'dist/cli.js');

function run(...args: string[]) {
    const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
    return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) as Record<string, any> };
}

describe.skipIf(!existsSync(cli))('synthesis generation and synthesis show', () => {
    let tmp: string;
    const domainFile = resolve(root, 'examples/orders/orders.domain.json');
    const teachingFile = resolve(root, 'examples/orders/teaching.synth.json');
    beforeAll(() => {
        tmp = mkdtempSync(join(tmpdir(), 'synthy-generation-'));
    });
    afterAll(() => {
        rmSync(tmp, { recursive: true, force: true });
    });

    it('writes a generation from a scenario, the same bytes for the same seed, with a status document under --json', () => {
        const out = join(tmp, 'teaching.generation.json');
        const r = run('generation', domainFile, teachingFile, '--out', out, '--created-at', CREATED, '--json');
        expect(r.code, r.err).toBe(0);
        expect(r.json()).toMatchObject({ command: 'generation', ok: true, out, name: 'teaching', individuals: 16, steps: expect.any(Number), checks: 11 });
        expect(r.err).toContain('generation teaching');
        const text = readFileSync(out, 'utf8');
        const gen = JSON.parse(text) as Generation;
        expect(schemaErrors(gen)).toEqual([]);
        expect(ruleBreaks(gen)).toEqual([]);
        // provenance: the files read, relative to the generation file, with their SHA-256
        expect(gen.model).toMatchObject({ id: 'orders', sha256: expect.stringMatching(/^[0-9a-f]{64}$/), digest: expect.any(String) });
        expect(resolve(tmp, gen.model.file!)).toBe(domainFile);
        expect(resolve(tmp, gen.recipe.scenario!.file!)).toBe(teachingFile);
        expect(gen.recipe.scenario!.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(gen.description).toContain('three orders');
        run('generation', domainFile, teachingFile, '--out', out, '--created-at', CREATED);
        expect(readFileSync(out, 'utf8')).toBe(text);
    });

    it('derives the starter scenario when none is given, inline in the recipe, and records the model the caller names', () => {
        const sha = 'c'.repeat(64);
        const r = run('generation', domainFile, '--count', '4', '--reference-count', '2', '--seed', '3', '--created-at', CREATED, '--model-id', 'shop', '--model-file', 'orders.domain.md', '--model-sha256', sha);
        expect(r.code, r.err).toBe(0);
        const gen = r.json() as Generation;
        expect(schemaErrors(gen)).toEqual([]);
        expect(ruleBreaks(gen)).toEqual([]);
        expect(gen.model).toMatchObject({ id: 'shop', file: 'orders.domain.md', sha256: sha });
        expect(gen.recipe.seed).toBe('3');
        expect(gen.recipe.scenario!.inline).toMatchObject({ seed: 3, domain: 'orders.domain' });
        expect(gen.recipe.scenario!.file).toBeUndefined();
        expect(gen.individuals!.filter(i => i.$entity === 'Order')).toHaveLength(4);
        // the inline scenario reproduces the individuals: its history, run through the interpreter as the CLI does
        const scenario = parseScenario(gen.recipe.scenario!.inline);
        const again = toGeneration(generate(ordersDomain(), scenario), ordersDomain(), { createdAt: CREATED, exact: exactOption(ordersDomain(), scenario) });
        expect(JSON.stringify(again.individuals)).toBe(JSON.stringify(gen.individuals));
        expect(again.recipe.scenario!.digest).toBe(gen.recipe.scenario!.digest);
    });

    it('a generation from the starter scenario is made again from its recipe alone: same individuals, same log', () => {
        const first = run('generation', domainFile, '--count', '6', '--months', '2', '--seed', '11', '--created-at', CREATED);
        expect(first.code, first.err).toBe(0);
        const gen = first.json() as Generation;
        const inline = gen.recipe.scenario!.inline!;
        // the horizon and as-of the starter chose (they follow the current month) travel with the recipe
        expect(inline.horizon).toEqual({ from: expect.any(String), to: expect.any(String) });
        expect(Date.parse(gen.recipe.horizon!.from)).toBe(Date.parse(String((inline.horizon as { from: string }).from)));
        expect(gen.recipe.asOf).toBeDefined();
        // regenerate from the recorded scenario and seed only, as a later run (next month) would
        const file = join(tmp, 'recorded.synth.json');
        writeFileSync(file, JSON.stringify(inline));
        const second = run('generation', domainFile, file, '--seed', gen.recipe.seed!, '--created-at', CREATED);
        expect(second.code, second.err).toBe(0);
        const again = second.json() as Generation;
        expect(again.individuals!.length).toBeGreaterThan(0);
        expect(again.log!.length).toBeGreaterThan(0);
        expect(JSON.stringify(again.individuals)).toBe(JSON.stringify(gen.individuals));
        expect(JSON.stringify(again.log)).toBe(JSON.stringify(gen.log));
        expect(again.recipe).toMatchObject({ seed: gen.recipe.seed, asOf: gen.recipe.asOf, horizon: gen.recipe.horizon, scenario: { digest: gen.recipe.scenario!.digest } });
    });

    it('gives a model the same digest whether synthy parses the .domain or reads a key-sorted copy of the parsed JSON', () => {
        const domainSource = resolve(root, 'examples/orders/orders.domain');
        // what synthy reads for orders.domain: the parser's output, or (no parser here) the parsed copy next to it
        const parser = findParser();
        const parsed = parser
            ? JSON.parse(spawnSync(process.execPath, [parser, 'parse', domainSource, '--strict'], { encoding: 'utf8', maxBuffer: 1 << 28 }).stdout)
            : JSON.parse(readFileSync(domainFile, 'utf8'));
        const sortKeys = (v: unknown): unknown => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys((v as Record<string, unknown>)[k])])) : v);
        const sortedFile = join(tmp, 'sorted', 'orders.domain.json');
        mkdirSync(join(tmp, 'sorted'), { recursive: true });
        writeFileSync(sortedFile, JSON.stringify(sortKeys(parsed)));
        const fromDsl = run('generation', domainSource, '--individuals', 'none', '--created-at', CREATED);
        const fromSorted = run('generation', sortedFile, '--individuals', 'none', '--created-at', CREATED);
        expect(fromDsl.code, fromDsl.err).toBe(0);
        expect(fromSorted.code, fromSorted.err).toBe(0);
        const a = fromDsl.json() as Generation;
        const b = fromSorted.json() as Generation;
        expect(a.model.digest).toMatch(/^[0-9a-f]{64}$/);
        expect(b.model.digest).toBe(a.model.digest);
        expect(b.model.digest).toBe(modelDigest(parsed));
        // the files differ, and the generation says so
        expect(b.model.sha256).not.toBe(a.model.sha256);
    });

    it('records the scenario file the caller names (specy instances writes through a temporary file)', () => {
        const out = join(tmp, 'elsewhere', 'teaching.generation.json');
        const r = run('generation', domainFile, teachingFile, '--out', out, '--created-at', CREATED, '--scenario-file', '../shop/teaching.synth', '--model-file', '../shop/orders.domain');
        expect(r.code, r.err).toBe(0);
        const gen = JSON.parse(readFileSync(out, 'utf8')) as Generation;
        expect(gen.recipe.scenario).toMatchObject({ file: '../shop/teaching.synth', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
        expect(gen.model.file).toBe('../shop/orders.domain');
        // the starter scenario has no file to name
        expect(run('generation', domainFile, '--scenario-file', 'x.synth').code).toBe(2);
    });

    it('--individuals none writes the recipe alone', () => {
        const r = run('generation', teachingFile, '--individuals', 'none', '--created-at', CREATED);
        expect(r.code, r.err).toBe(0);
        const gen = r.json() as Generation;
        expect(schemaErrors(gen)).toEqual([]);
        expect(gen).not.toHaveProperty('individuals');
        expect(gen).not.toHaveProperty('log');
        expect(gen.recipe.seed).toBe('12');
        writeFileSync(join(tmp, 'none.generation.json'), r.out);
        const show = run('show', join(tmp, 'none.generation.json'), 'Order', 'x');
        expect(show.code).toBe(2);
        expect(show.err).toContain('carries no individuals');
    });

    it('--view lays a view file over the view it writes: the document carries how it reads, the recipe nothing of it', () => {
        const shop = resolve(root, 'test/fixtures/shop/shop.domain.json');
        const story = resolve(root, 'test/fixtures/shop/story.synth.json');
        const viewFile = join(tmp, 'shop.view.json');
        writeFileSync(viewFile, JSON.stringify({
            timeZone: 'Europe/Paris',
            formats: { Money: '{amount} {currency}', 'Product.stock': 'unit:pcs' },
            // a title laid over the context synthy lists; a context it does not list, after it
            contexts: [{ context: 'Storefront', name: 'The storefront', subtitle: 'what customers see' }, { context: 'Catalogue', name: 'The catalogue' }],
            hide: { 'Product:b6f0c1e2-2f0d-4c55-9d9e-6a1f3f5b7c11': ['available'] },
        }));
        const plain = run('generation', shop, story, '--created-at', CREATED);
        const viewed = run('generation', shop, story, '--created-at', CREATED, '--view', viewFile);
        expect(viewed.code, viewed.err).toBe(0);
        const a = plain.json() as Generation;
        const g = viewed.json() as Generation;
        expect(schemaErrors(g)).toEqual([]);
        expect(ruleBreaks(g)).toEqual([]);
        expect(g.view).toMatchObject({ timeZone: 'Europe/Paris', formats: { Money: '{amount} {currency}', 'Product.stock': 'unit:pcs' }, hide: { 'Product:b6f0c1e2-2f0d-4c55-9d9e-6a1f3f5b7c11': ['available'] } });
        // the lens synthy writes for the pins stays (the file gives none); the contexts in the file's order, with its titles
        expect(g.view!.lens).toEqual(a.view!.lens);
        expect(g.view!.contexts).toEqual([{ context: 'Storefront', name: 'The storefront', subtitle: 'what customers see' }, { context: 'Catalogue', name: 'The catalogue' }]);
        // the same instances, the same recipe: a view reproduces nothing
        expect(g.recipe).toEqual(a.recipe);
        expect({ ...g, view: undefined }).toEqual({ ...a, view: undefined });
        // a file that gives a lens wins; one that names a context synthy does not list keeps both
        writeFileSync(viewFile, JSON.stringify({ view: { lens: { roots: [{ $ref: 'Shelf', id: 'W-01' }], depth: 1 }, contexts: [{ context: 'Elsewhere', name: 'Elsewhere' }] } }));
        const g2 = run('generation', shop, story, '--created-at', CREATED, '--view', viewFile).json() as Generation;
        expect(g2.view!.lens).toEqual({ roots: [{ $ref: 'Shelf', id: 'W-01' }], depth: 1 });
        expect((g2.view!.contexts as { context: string }[]).map(c => c.context)).toEqual(['Elsewhere', 'Catalogue', 'Storefront']);
        // not a view
        writeFileSync(viewFile, '[1, 2]');
        expect(run('generation', shop, story, '--view', viewFile).code).toBe(2);
        writeFileSync(viewFile, JSON.stringify({ contexts: ['Catalogue'] }));
        expect(run('generation', shop, story, '--view', viewFile).code).toBe(2);
    });

    it('exits 1 when the declarations cannot all hold, writing nothing', () => {
        const s = JSON.parse(readFileSync(resolve(root, 'examples/orders/orders.synth.json'), 'utf8'));
        s.outcomes.find((o: { kind: string }) => o.kind === 'share').values = { creditCard: 0.7, paypal: 0.5 };
        writeFileSync(join(tmp, 'broken.synth.json'), JSON.stringify(s));
        const r = run('generation', domainFile, join(tmp, 'broken.synth.json'), '--out', join(tmp, 'never.json'), '--json');
        expect(r.code).toBe(1);
        expect(r.json()).toMatchObject({ command: 'generation', ok: false });
        expect(existsSync(join(tmp, 'never.json'))).toBe(false);
    });

    it('exits 2 on usage and input problems', () => {
        expect(run('generation').code).toBe(2);
        expect(run('generation', domainFile, '--individuals', 'some').code).toBe(2);
        expect(run('generation', domainFile, '--created-at', 'yesterday').code).toBe(2);
        expect(run('generation', domainFile, '--created-at', '2026-11-10T09:00:00').code).toBe(2);
        expect(run('generation', domainFile, '--model-sha256', 'abc').code).toBe(2);
        expect(run('generation', domainFile, '--name', '-x').code).toBe(2);
        expect(run('generation', teachingFile, '--count', '4').code).toBe(2);
        const missing = run('generation', join(tmp, 'missing.domain.json'), '--json');
        expect(missing.code).toBe(2);
        expect(missing.json()).toMatchObject({ command: 'generation', ok: false, error: { code: 'usage' } });
        expect(run('help').err).toContain('synthesis generation');
    });

    it('show prints one individual with its checks and its history, and finds a nested one', () => {
        const file = join(tmp, 'teaching.generation.json');
        if (!existsSync(file)) run('generation', domainFile, teachingFile, '--out', file, '--created-at', CREATED);
        const gen = JSON.parse(readFileSync(file, 'utf8')) as Generation;
        const order = gen.individuals!.find(i => i.$entity === 'Order' && i.status === 'delivered')!;
        const r = run('show', file, 'Order', String(order.$id).slice(0, 8));
        expect(r.code, r.err).toBe(0);
        expect(r.out).toContain(`Order:${String(order.$id)}`);
        expect(r.out).toContain('✓ totalAmount = Σ lines.total');
        expect(r.out).toContain('PlaceOrder ("Place a new order")  [*] → draft');
        expect(r.out).toContain('ConfirmOrder REFUSED');
        expect(r.out).toMatch(/caused by #\d+ OrderConfirmed/);
        const j = run('show', file, `Order:${String(order.$id)}`, '--json');
        expect(j.code).toBe(0);
        expect(j.json()).toMatchObject({ command: 'show', ok: true, individual: { $entity: 'Order', $id: order.$id }, owners: [] });
        expect(j.json().history.map((s: { step: number }) => s.step)).toEqual(historyOf(gen, { $ref: 'Order', id: order.$id }).map(s => s.step));
        expect(run('show', file, 'Order', 'zzz').code).toBe(2);
        expect(run('show', file, 'Nope', '1').code).toBe(2);
        expect(run('show', file, 'Order').code).toBe(2);
        expect(run('show', domainFile, 'Order', '1').code).toBe(2);
    });

    it('show finds an individual nested in its aggregate', () => {
        const domain = fixture('retail-media');
        const gen = toGeneration(generate(domain, starterScenario(domain, { until: new Date(Date.UTC(2026, 0, 1)) })), domain, { createdAt: CREATED });
        const file = join(tmp, 'retail.generation.json');
        writeFileSync(file, JSON.stringify(gen));
        const line = (gen.individuals!.find(i => i.$entity === 'JournalEntry')!.lines as { $id: string }[])[0];
        const r = run('show', file, 'JournalLine', line.$id, '--json');
        expect(r.code, r.err).toBe(0);
        expect(r.json().owners[0].$ref).toBe('JournalEntry');
    });
});

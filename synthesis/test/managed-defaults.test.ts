/**
 * A field the lifecycle owns (a transition's operation sets it to a literal, now() or
 * today()) holds its declared default from the row's creation until a step sets it,
 * and is null only when it declares none. A fictional variant of the orders model:
 *
 *   giftWrapped : boolean required default(false)   set to true by "Confirm an order after payment"
 *   flagged     : boolean required default(false)   set to true only by a confirmed → confirmed loop,
 *                                                    which no walk takes
 *   reviewNote  : string optional                    set by the same loop; no default
 *   depositAmount : decimal required min(0)          taken from the command at creation, which synthy
 *                                                    cannot evaluate; set to 0 by either cancellation
 *   revision    : int default(1)                     1 at creation, `revision + 1` on shipping
 *
 * and "Deliver a shipped order" requires `flagged = false`, which holds only if the
 * default is what the row holds before anything set it. Checked in the rows, in the
 * certificate (the not-null questions of the two required fields, answered by DuckDB),
 * and in the generation's log (`from: false, to: true`). The neighbouring cases: a
 * default on an entity with no machine, a value type's member with a default. Then
 * every example: no column of a field declared `required` holds a null.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { generate } from '../src/engine/generate.js';
import { parseScenario } from '../src/scenario/load.js';
import { certify } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import type { SqlEngine } from '../src/verify/sql-engine.js';
import { questionsFromFacts } from '../src/verify/questions.js';
import { historyOf, toGeneration } from '../src/emit/generation.js';
import type { ConstructModel, DomainModel, FieldModel } from '../src/domain/model.js';
import { DomainIndex } from '../src/domain/index.js';
import { starterScenario } from '../src/scenario/starter.js';
import type { Scenario } from '../src/scenario/model.js';
import { findSynthParser, loadInputs } from '../src/node/inputs.js';
import type { Dataset } from '../src/emit/dataset.js';
import { ordersDomain } from './helpers.js';

const root = resolve(import.meta.dirname, '..');
const teaching = () => parseScenario(JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8')));

function findEntity(model: DomainModel, name: string): ConstructModel {
    let hit: ConstructModel | undefined;
    const visit = (x: unknown): void => {
        if (hit) return;
        if (Array.isArray(x)) x.forEach(visit);
        else if (x && typeof x === 'object') {
            const c = x as ConstructModel;
            if ((c.kind === 'entity' || c.kind === 'aggregate') && c.name === name) hit = c;
            else Object.values(x).forEach(visit);
        }
    };
    visit(model);
    if (!hit) throw new Error(`no entity ${name}`);
    return hit;
}

/** The orders model with three walk-set fields: two required with a default, one optional without. */
function fictionalModel(): DomainModel {
    const model = ordersDomain();
    const order = findEntity(model, 'Order');
    order.fields!.push(
        { name: 'giftWrapped', type: 'boolean', constraints: ['required', 'default(false)'] },
        { name: 'flagged', type: 'boolean', constraints: ['required', 'default(false)'] },
        { name: 'reviewNote', type: 'string', optional: true, constraints: ['optional'] },
        { name: 'depositAmount', type: 'decimal', constraints: ['required', 'min(0)'] },
        { name: 'revision', type: 'int', constraints: ['default(1)'] },
    );
    const op = (name: string) => order.operations!.find(o => o.name === name)!;
    type Assigning = { assignments: { field: string; value: unknown }[] };
    const clause = (name: string, kind: string) => op(name).detail!.find(c => c.kind === kind) as Assigning;
    clause('Confirm an order after payment', 'sets').assignments.push({ field: 'giftWrapped', value: { kind: 'boolean', value: true } });
    // taken from the command at creation (synthy cannot evaluate it), set to a literal by a later step some orders take
    clause('Place a new order', 'creates').assignments.push({ field: 'depositAmount', value: { path: 'placeOrder.deposit' } }, { field: 'revision', value: { kind: 'number', value: '1' } });
    for (const cancel of ['Cancel an order', 'Cancel an order on payment failure']) clause(cancel, 'sets').assignments.push({ field: 'depositAmount', value: { kind: 'number', value: '0' } });
    // computed from what the walk knows
    clause('Ship a confirmed order', 'sets').assignments.push({ field: 'revision', value: { left: { path: 'revision' }, op: '+', right: { kind: 'number', value: '1' } } });
    op('Deliver a shipped order').detail!.unshift({ kind: 'precondition', name: 'notFlagged', exprs: [{ left: { path: 'Order.flagged' }, op: '=', right: { kind: 'boolean', value: false } }], reason: 'A flagged order is held for review' });
    order.operations!.push({ name: 'Flag an order for review', on: 'FlagOrder', detail: [{ kind: 'sets', type: 'Order', assignments: [{ field: 'flagged', value: { kind: 'boolean', value: true } }, { field: 'reviewNote', value: { kind: 'string', value: 'held for review' } }] }] });
    order.stateMachines![0].transitions!.push({ from: 'confirmed', to: 'confirmed', on: 'Flag an order for review' });
    return model;
}

describe('a walk-set field with a declared default', () => {
    const model = fictionalModel();
    let dataset: Dataset;
    let engine: SqlEngine;

    beforeAll(async () => {
        dataset = generate(model, teaching());
        engine = await createNodeEngine();
    }, 60_000);
    afterAll(async () => {
        await engine?.close();
    });

    it('holds its default until a step sets it, and is null only without a default', () => {
        const orders = dataset.tables.find(t => t.name === 'Order')!.rows;
        expect(orders).toHaveLength(3);
        const confirmedOnce = (status: unknown) => ['confirmed', 'shipped', 'delivered'].includes(String(status));
        for (const o of orders) {
            // set by the confirmation on the orders that took it, the default on the others
            expect(o.giftWrapped, String(o.status)).toBe(confirmedOnce(o.status));
            // no walk takes the confirmed → confirmed loop: the default throughout
            expect(o.flagged).toBe(false);
            // the same loop sets it, and it declares no default: absent
            expect(o.reviewNote).toBeNull();
        }
        // the delivered order exists: "Deliver a shipped order" requires flagged = false, read before anything set it
        expect(orders.some(o => o.status === 'delivered')).toBe(true);
    });

    it('passes the certificate, the not-null questions of the two required fields included', async () => {
        const questions = questionsFromFacts(dataset.facts);
        for (const column of ['giftWrapped', 'flagged']) {
            expect(dataset.facts.some(f => f.kind === 'not_null' && f.table === 'Order' && f.column === column), column).toBe(true);
        }
        const cert = await certify(dataset, engine);
        expect(cert.hard.filter(r => !r.passed).map(r => `${r.id} ${r.description}`)).toEqual([]);
        const notNull = cert.hard.filter(r => /giftWrapped|flagged/.test(r.description) && r.sql.includes('IS NULL'));
        expect(notNull.length).toBeGreaterThanOrEqual(2);
        expect(notNull.every(r => r.passed)).toBe(true);
        expect(questions.length).toBe(cert.hard.length + cert.advisory.length + (cert.plausibility?.length ?? 0));
    });

    it('logs the change from the default in the generation', () => {
        const gen = toGeneration(dataset, model, { createdAt: '2026-11-10T09:00:00Z' });
        for (const o of gen.individuals!.filter(i => i.$entity === 'Order')) {
            const changes = historyOf(gen, { $ref: 'Order', id: o.$id }).flatMap(s => s.changes ?? []).filter(c => c.path === 'giftWrapped');
            if (o.giftWrapped) expect(changes).toEqual([{ target: { $ref: 'Order', id: o.$id }, path: 'giftWrapped', from: false, to: true }]);
            else expect(changes).toEqual([]);
            expect(o.flagged).toBe(false);
            expect(o.reviewNote).toBeNull();
        }
    });

    it('neighbours: a field the creation takes from a command argument is drawn, and a later literal overrides it', () => {
        const orders = dataset.tables.find(t => t.name === 'Order')!.rows;
        const transitions = dataset.tables.find(t => t.name === 'synthy_transitions')!.rows;
        for (const o of orders) {
            const took = transitions.filter(t => t.entity === 'Order' && t.entity_id === o.id).map(t => String(t.on_label));
            if (took.some(l => l.startsWith('Cancel an order'))) expect(o.depositAmount, String(o.status)).toBe(0);
            else {
                // `depositAmount = placeOrder.deposit` at creation: a value of its type within its constraints, never null
                expect(typeof o.depositAmount, String(o.status)).toBe('number');
                expect(o.depositAmount as number).toBeGreaterThanOrEqual(0);
            }
            // `revision = revision + 1` on shipping, from the 1 the creation set
            expect(o.revision).toBe(took.includes('Ship a confirmed order') ? 2 : 1);
        }
    });

    it('logs what can be known of such a field: the drawn value when it stays, the literal that overrides it', () => {
        const gen = toGeneration(dataset, model, { createdAt: '2026-11-10T09:00:00Z' });
        for (const o of gen.individuals!.filter(i => i.$entity === 'Order')) {
            const history = historyOf(gen, { $ref: 'Order', id: o.$id });
            const deposit = history.flatMap(s => (s.changes ?? []).filter(c => c.path === 'depositAmount').map(c => ({ ...c, operation: s.operation })));
            const cancel = history.find(s => s.operation?.startsWith('Cancel an order'));
            if (cancel) {
                // the value drawn at creation was overridden and is not kept: the change says what it became, not what it was
                expect(deposit).toEqual([{ target: { $ref: 'Order', id: o.$id }, path: 'depositAmount', to: 0, operation: cancel.operation }]);
            } else {
                expect(deposit).toEqual([{ target: { $ref: 'Order', id: o.$id }, path: 'depositAmount', from: null, to: o.depositAmount, operation: 'Place a new order' }]);
            }
            const revision = history.flatMap(s => (s.changes ?? []).filter(c => c.path === 'revision'));
            expect(revision.at(-1)?.to).toBe(o.revision);
            if (o.revision === 2) expect(revision.at(-1)).toMatchObject({ from: 1, to: 2 });
        }
    });

    it('neighbours: a default on an entity with no machine, and a value type member with a default, are never null', () => {
        // Customer has no machine: `status : CustomerStatus default(active)` is drawn (here held active by a rate), never null
        expect(dataset.tables.find(t => t.name === 'Customer')!.rows.every(r => r.status === 'active')).toBe(true);
        // Product has no machine either: `available : boolean default(true)` is drawn, never null
        expect(dataset.tables.find(t => t.name === 'Product')!.rows.every(r => typeof r.available === 'boolean')).toBe(true);
        // Money.currency default(EUR), a member of a value type: present wherever the value is
        for (const t of dataset.tables) {
            for (const col of t.columns.filter(c => c.path.length > 1 && c.path[c.path.length - 1] === 'currency')) {
                const amount = t.columns.find(c => c.path.join('.') === [...col.path.slice(0, -1), 'amount'].join('.'))!;
                for (const r of t.rows) if (r[amount.name] !== null) expect(r[col.name], `${t.name}.${col.name}`).toBe('EUR');
            }
        }
    });
});

describe('every example: a field declared required is never null', () => {
    const dir = resolve(root, 'test/fixtures/domains');
    const runs: [string, () => { domain: DomainModel; scenario: Scenario }][] = readdirSync(dir)
        .filter(f => f.endsWith('.domain.json'))
        .sort()
        .map(f => [`${f.replace(/\.domain\.json$/, '')} (starter)`, () => {
            const domain = JSON.parse(readFileSync(resolve(dir, f), 'utf8')) as DomainModel;
            return { domain, scenario: starterScenario(domain, { until: new Date(Date.UTC(2026, 0, 1)) }) };
        }]);
    const orders = ['orders.synth.json', 'teaching.synth.json', 'rules.synth.json', 'links.synth.json', ...(findSynthParser() ? ['bad-quarter.synth', 'catalogue.synth'] : [])];
    for (const s of orders) runs.push([`orders ${s}`, () => loadInputs({ scenario: resolve(root, 'examples/orders', s) })]);

    for (const [name, inputs] of runs) {
        it(name, () => {
            const { domain, scenario } = inputs();
            const index = new DomainIndex(domain);
            const ds = generate(index, scenario);
            const nulls: string[] = [];
            for (const t of ds.tables) {
                const owner = t.entity ? index.rowSource(t.entity) : undefined;
                if (!owner) continue;
                for (const col of t.columns) {
                    // the field the column holds, through the value types it nests in
                    let at: ConstructModel | undefined = owner;
                    let field: FieldModel | undefined;
                    for (const seg of col.path) {
                        field = at ? index.fieldOf(at, seg) : undefined;
                        if (!field) break;
                        const type = index.typeOf(field.type);
                        at = type.kind === 'value' ? index.values.get(type.name) : undefined;
                    }
                    if (!field || !index.constraintsOf(field).required) continue;
                    // a member of a value that is absent altogether is absent with it
                    const siblings = t.columns.filter(c => c !== col && c.path.length === col.path.length && c.path.slice(0, -1).join('.') === col.path.slice(0, -1).join('.'));
                    const missing = t.rows.filter(r => (r[col.name] === null || r[col.name] === undefined) && (col.path.length === 1 || siblings.some(c => r[c.name] !== null && r[c.name] !== undefined)));
                    if (missing.length) nulls.push(`${t.name}.${col.path.join('.')}: ${missing.length}/${t.rows.length} null`);
                }
            }
            expect(nulls).toEqual([]);
        });
    }
});

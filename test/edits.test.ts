/**
 * Hand edits on a generation (GENERATION-METAMODEL.md, Patch; src/edits): on the orders
 * teaching example, with a variant of the model that adds a rule of each kind and a child entity.
 *
 * 1. Each operation applies, and is refused for each structural reason; a refusal makes no patch.
 * 2. The slot descriptions say what applyPatch refuses: the operations a slot takes, the values
 *    that fit it; the rules they show are not the structure (breaking one applies, the check fails).
 * 3. What an edit leaves behind: the step, the patch, the checks of what it touched evaluated
 *    again with their enforcement, the references a deletion leaves dangling.
 * 4. Undo: apply then undo gives the same individuals, log and patches.
 * 5. Produce again: on the same model the edited generation comes back (createdAt aside); on a
 *    changed model the patches that no longer fit are skipped with their reason, the later ones
 *    still tried; the recipe form round-trips.
 * 6. The CLI (`synthesis generation --from`) and the metamodels' validator on every document written,
 *    each skipped when not built.
 * 7. The two generator gaps the evaluator exposed: a state invariant on a field the lifecycle owns,
 *    invariants of a value type held as a field.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { generate } from '../src/engine/generate.js';
import { parseScenario } from '../src/scenario/load.js';
import { starterScenario } from '../src/scenario/starter.js';
import { toGeneration, type Generation, type GenerationCheck, type GenerationIndividual, type GenerationRef } from '../src/emit/generation.js';
import { evaluateChecks } from '../src/rules/checks.js';
import { applyPatch, type Patch } from '../src/edits/apply.js';
import { describePath, describeSlots, fits, type SlotDescription } from '../src/edits/slots.js';
import { removePatch, undoLastPatch, undoStep } from '../src/edits/undo.js';
import { canProduceAgain, produceAgain, toRecipeForm } from '../src/edits/replay.js';
import { duplicatePatch } from '../src/edits/duplicate.js';
import { proposeIndividual } from '../src/edits/propose.js';
import type { ConstructModel, DomainModel } from '../src/domain/model.js';
import { valueLinesDomain as ordersDomain } from './helpers.js';
import { DomainIndex } from '../src/domain/index.js';
import { sameValue } from '../src/emit/instances.js';

const root = resolve(import.meta.dirname, '..');
const CREATED = '2026-11-10T09:00:00Z';
const AT = '2026-11-10T10:00:00Z';
const teachingJson = () => JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8')) as Record<string, unknown> & { populations: unknown[] };

function construct(model: DomainModel, name: string): ConstructModel {
    let hit: ConstructModel | undefined;
    const visit = (x: unknown): void => {
        if (hit) return;
        if (Array.isArray(x)) x.forEach(visit);
        else if (x && typeof x === 'object') {
            const c = x as ConstructModel;
            if (typeof c.kind === 'string' && c.name === name && c.kind !== 'agreement') hit = c;
            else Object.values(x).forEach(visit);
        }
    };
    visit(model);
    return hit!;
}

/** The orders model with one rule more of the kinds the teaching model lacks, and a child entity (Order owns its shipments). */
function ordersPlus(): DomainModel {
    const model = ordersDomain();
    const defs = model.modules![0].definitions!;
    const order = construct(model, 'Order');
    order.stateMachines![0].states!.find(s => s.name === 'delivered')!.invariants = [{ name: 'deliveredHasInstant', expression: { kind: 'isDefined', path: 'deliveredAt' }, enforcement: 'rejection' }];
    order.entities = ['Shipment'];
    const product = construct(model, 'Product');
    product.invariants = [...(product.invariants ?? []), { name: 'stockUnderAMillion', expression: { left: { path: 'stockQuantity' }, op: '<', right: { kind: 'number', value: '1000000' } }, enforcement: 'compensation' }];
    (defs.entities as ConstructModel[]).push({ kind: 'entity', name: 'Shipment', identity: { name: 'id', type: 'uuid' }, fields: [{ name: 'carrier', type: 'string', constraints: ['required'] }] } as ConstructModel);
    defs.agreements = [
        {
            kind: 'agreement',
            name: 'EveryOrderPaid',
            participants: ['Order', 'Payment'],
            predicate: { kind: 'every', variable: 'order', collection: 'Orders', body: { kind: 'exists', variable: 'p', collection: 'Payments', predicate: { left: { path: 'p.order' }, op: '=', right: { path: 'order' } } } },
        } as ConstructModel,
    ];
    return model;
}

const MODEL = ordersPlus();
const SCENARIO = (() => {
    const s = teachingJson();
    s.populations.push({ entity: 'Shipment', per: 'Order', min: 1, max: 2 });
    return s;
})();
const BASE: Generation = (() => {
    const g = toGeneration(generate(MODEL, parseScenario(SCENARIO)), MODEL, { createdAt: CREATED, scenario: { inline: SCENARIO } });
    return { ...g, view: { cursor: g.log!.length } };
})();
const fresh = () => JSON.parse(JSON.stringify(BASE)) as Generation;

type Ind = GenerationIndividual;
const of = (g: Generation, e: string) => g.individuals!.filter(i => i.$entity === e);
const ref = (i: Ind): GenerationRef => ({ $ref: i.$entity, id: i.$id });
const keyOf = (r: { $ref?: string; $entity?: string; id?: unknown; $id?: unknown }) => `${r.$ref ?? r.$entity}:${String(r.id ?? r.$id)}`;
const money = (x: unknown) => x as { amount: number; currency: string };
const orderOf = (g: Generation, p: Ind) => of(g, 'Order').find(o => o.$id === (p.order as GenerationRef).id)!;
const paymentOf = (g: Generation, o: Ind) => of(g, 'Payment').find(p => (p.order as GenerationRef).id === o.$id)!;
const shipments = (o: Ind) => o.shipment as Ind[];
const apply = (g: Generation, p: Patch) => applyPatch(g, MODEL, { at: AT, ...p });
const applied = (g: Generation, p: Patch): Generation => {
    const r = apply(g, p);
    if (!r.ok) throw new Error(r.reason);
    return r.generation;
};
const checkKey = (c: GenerationCheck) => `${c.source?.kind} ${c.source?.name}`;
const NEW_ID = '00000000-0000-4000-8000-000000000001';

// the patches that apply, one per operation and shape of path
const APPLY: [string, (g: Generation) => Patch, (before: Generation, after: Generation) => void][] = [
    ['set a scalar', g => ({ op: 'set', target: ref(of(g, 'Product')[0]), path: 'name', value: 'Lamp' }), (_, a) => expect(of(a, 'Product')[0].name).toBe('Lamp')],
    ['set a member of a value', g => ({ op: 'set', target: ref(of(g, 'Order')[0]), path: 'totalAmount.amount', value: 12.5 }), (_, a) => expect(money(of(a, 'Order')[0].totalAmount).amount).toBe(12.5)],
    ['set a whole value', g => ({ op: 'set', target: ref(of(g, 'Order')[0]), path: 'shippingAddress', value: { street: '1 rue Haute', city: 'Lyon', zipCode: '69001', country: 'FR' } }), (_, a) => expect(of(a, 'Order')[0].shippingAddress).toMatchObject({ city: 'Lyon' })],
    ['set a member of an element of an owned collection of values', g => ({ op: 'set', target: ref(of(g, 'Order')[0]), path: 'lines[1].quantity', value: 7 }), (_, a) => expect((of(a, 'Order')[0].lines as { quantity: number }[])[0].quantity).toBe(7)],
    ['set an element of a list', g => ({ op: 'set', target: ref(of(g, 'Product').find(p => Array.isArray(p.tags) && p.tags.length)!), path: 'tags[1]', value: 'sturdy' }), (b, a) => expect((a.individuals!.find(i => i.$id === of(b, 'Product').find(p => Array.isArray(p.tags) && p.tags.length)!.$id)!.tags as string[])[0]).toBe('sturdy')],
    ['set a whole list', g => ({ op: 'set', target: ref(of(g, 'Product')[0]), path: 'tags', value: ['a', 'b'] }), (_, a) => expect(of(a, 'Product')[0].tags).toEqual(['a', 'b'])],
    ['set to null', g => ({ op: 'set', target: ref(of(g, 'Order')[0]), path: 'confirmedAt', value: null }), (_, a) => expect(of(a, 'Order')[0].confirmedAt).toBeNull()],
    ['set the label', g => ({ op: 'set', target: ref(of(g, 'Customer')[0]), path: '$label', value: 'Ivana' }), (_, a) => expect(of(a, 'Customer')[0].$label).toBe('Ivana')],
    ['set a slot of an owned individual', g => ({ op: 'set', target: ref(shipments(of(g, 'Order')[0])[0]), path: 'carrier', value: 'UPS' }), (_, a) => expect(shipments(of(a, 'Order')[0])[0].carrier).toBe('UPS')],
    ['relink', g => ({ op: 'relink', target: ref(of(g, 'Order')[0]), path: 'customer', value: ref(of(g, 'Customer').find(c => c.$id !== (of(g, 'Order')[0].customer as GenerationRef).id)!) }), (b, a) => expect((of(a, 'Order')[0].customer as GenerationRef).id).not.toBe((of(b, 'Order')[0].customer as GenerationRef).id)],
    [
        'add an instance of its own',
        () => ({ op: 'add', target: { $ref: 'Customer', id: NEW_ID }, value: { $entity: 'Customer', $id: NEW_ID, name: 'Nadia', email: { value: 'nadia@example.org' }, status: 'active', createdAt: '2025-06-02T00:00:00Z' } }),
        (b, a) => expect(of(a, 'Customer')).toHaveLength(of(b, 'Customer').length + 1),
    ],
    [
        'add to an owned collection of values',
        g => ({ op: 'add', target: ref(of(g, 'Order')[0]), path: 'lines', value: { productId: of(g, 'Product')[0].$id, quantity: 1, productPrice: { amount: 2, currency: 'EUR' }, total: { amount: 2, currency: 'EUR' } } }),
        (b, a) => expect((of(a, 'Order')[0].lines as unknown[]).length).toBe((of(b, 'Order')[0].lines as unknown[]).length + 1),
    ],
    ['add an owned individual', g => ({ op: 'add', target: ref(of(g, 'Order')[0]), path: 'shipment', value: { $entity: 'Shipment', $id: NEW_ID, carrier: 'DHL' } }), (b, a) => expect(shipments(of(a, 'Order')[0]).at(-1)).toEqual({ $entity: 'Shipment', $id: NEW_ID, carrier: 'DHL' })],
    ['add to a list', g => ({ op: 'add', target: ref(of(g, 'Product').find(p => Array.isArray(p.tags))!), path: 'tags', value: 'new' }), (b, a) => expect(a.individuals!.find(i => i.$id === of(b, 'Product').find(p => Array.isArray(p.tags))!.$id)!.tags).toContain('new')],
    ['remove an element by its position', g => ({ op: 'remove', target: ref(of(g, 'Order').find(o => (o.lines as unknown[]).length > 1)!), path: 'lines[1]' }), (b, a) => expect((a.individuals!.find(i => i.$id === of(b, 'Order').find(o => (o.lines as unknown[]).length > 1)!.$id)!.lines as unknown[]).length).toBe((of(b, 'Order').find(o => (o.lines as unknown[]).length > 1)!.lines as unknown[]).length - 1)],
    ['remove an owned individual', g => ({ op: 'remove', target: ref(shipments(of(g, 'Order')[0])[0]) }), (b, a) => expect(shipments(of(a, 'Order')[0])).toHaveLength(shipments(of(b, 'Order')[0]).length - 1)],
    ['remove an instance of its own', g => ({ op: 'remove', target: ref(of(g, 'Product')[0]) }), (b, a) => expect(of(a, 'Product')).toHaveLength(of(b, 'Product').length - 1)],
];

describe('applyPatch: each operation applies', () => {
    for (const [name, make, then] of APPLY) {
        it(name, () => {
            const before = fresh();
            const text = JSON.stringify(before);
            const patch = make(before);
            const r = apply(before, patch);
            expect(r.ok, r.ok ? '' : r.reason).toBe(true);
            if (!r.ok) return;
            // the input is never changed
            expect(JSON.stringify(before)).toBe(text);
            then(before, r.generation);
            // the patch appended as given, its at the editor's; its step last, at the generation's clock
            expect(r.generation.patches).toEqual([{ ...patch, at: AT }]);
            const log = r.generation.log!;
            expect(log).toHaveLength(before.log!.length + 1);
            expect(log.slice(0, -1)).toEqual(before.log);
            expect(log.at(-1)).toMatchObject({ step: before.log!.length + 1, kind: 'edit', patch: 0, about: patch.target, at: before.log!.at(-1)!.at });
            expect(r.step).toEqual(log.at(-1));
            // the cursor that stood on the last step follows it
            expect(r.generation.view).toEqual({ cursor: log.length });
            expect(r.dangling).toEqual([]);
        });
    }

    it('records what undoes it: from and to of each change, what it created, what it removed', () => {
        const g = fresh();
        const p = of(g, 'Product')[0];
        const set = apply(g, { op: 'set', target: ref(p), path: 'name', value: 'Lamp' });
        expect(set.ok && set.step.changes).toEqual([{ target: ref(p), path: 'name', from: p.name, to: 'Lamp' }]);
        const removed = apply(g, { op: 'remove', target: ref(p) });
        expect(removed.ok && removed.step.removed).toEqual([p]);
        const added = apply(g, APPLY.find(x => x[0] === 'add an instance of its own')![1](g));
        expect(added.ok && added.step.created).toEqual([{ $ref: 'Customer', id: NEW_ID }]);
        // a slot the instance did not hold: a change without from
        const o = of(g, 'Order')[0];
        const label = apply(g, { op: 'set', target: ref(o), path: '$label', value: 'first' });
        expect(label.ok && label.step.changes).toEqual([{ target: ref(o), path: '$label', to: 'first' }]);
    });

    it('takes the editor clock from the options when the patch carries no at, and numbers its patches in order', () => {
        const g = fresh();
        const r = applyPatch(g, MODEL, { op: 'set', target: ref(of(g, 'Product')[0]), path: 'name', value: 'Lamp' }, { at: new Date(Date.UTC(2026, 10, 10, 11)) });
        expect(r.ok && r.generation.patches![0].at).toBe('2026-11-10T11:00:00Z');
        const second = apply((r as { generation: Generation }).generation, { op: 'set', target: ref(of(g, 'Product')[1]), path: 'name', value: 'Desk', by: 'ana' });
        expect(second.ok && second.step.patch).toBe(1);
        expect(second.ok && second.generation.patches![1]).toEqual({ op: 'set', target: ref(of(g, 'Product')[1]), path: 'name', value: 'Desk', by: 'ana', at: AT });
    });

    it('duplicates an instance as an add: new identities, the copy pointing at its own parts', () => {
        const g = fresh();
        const o = of(g, 'Order')[0];
        o.$label = 'the first order';
        o.$text = { 'totalAmount.amount': '47,80 €' };
        shipments(o)[0].$label = 'by sea';
        const d = duplicatePatch(g, ref(o), { newId: (_e, id) => `${String(id).slice(0, 8)}-0000-4000-8000-00000000000${shipments(o).findIndex(s => s.$id === id) + 2}` });
        expect(d.ok).toBe(true);
        if (!d.ok) return;
        const r = apply(g, d.patch);
        expect(r.ok, r.ok ? '' : r.reason).toBe(true);
        const copy = (r as { generation: Generation }).generation.individuals!.at(-1)!;
        expect(copy.$id).not.toBe(o.$id);
        expect(shipments(copy).map(s => s.$id)).not.toEqual(shipments(o).map(s => s.$id));
        expect(copy.customer).toEqual(o.customer);
        // the copy keeps the display texts and loses the labels: telling it from the original is its caller's to do
        expect(copy.$text).toEqual(o.$text);
        expect(copy.$label).toBeUndefined();
        expect(shipments(copy).every(x => x.$label === undefined)).toBe(true);
        expect(o.$label).toBe('the first order');
        const owned = duplicatePatch(g, ref(shipments(o)[0]));
        expect(owned.ok && owned.patch).toMatchObject({ op: 'add', target: ref(o), path: 'shipment' });
    });
});

// the patches refused, one per structural reason: [why, patch, reason matched]
const REFUSE: [string, (g: Generation) => Patch, RegExp][] = [
    ['the target is not a reference', () => ({ op: 'set', target: { id: 1 } as unknown as GenerationRef, path: 'name', value: 'x' }), /the target is a reference/],
    ['an operation that does not exist', g => ({ op: 'move' as Patch['op'], target: ref(of(g, 'Product')[0]), path: 'name', value: 'x' }), /not an operation/],
    ['a set without value', g => ({ op: 'set', target: ref(of(g, 'Product')[0]), path: 'name' }), /a set has a path and a value/],
    ['a relink without path', g => ({ op: 'relink', target: ref(of(g, 'Order')[0]), value: ref(of(g, 'Customer')[0]) }), /a relink has a path and a value/],
    ['an add without value', g => ({ op: 'add', target: ref(of(g, 'Order')[0]), path: 'lines' }), /an add has a value/],
    ['a remove with a value', g => ({ op: 'remove', target: ref(of(g, 'Product')[0]), value: 1 }), /a remove has no value/],
    ['a class the model does not declare', () => ({ op: 'set', target: { $ref: 'Invoice', id: 1 }, path: 'x', value: 1 }), /declares no entity Invoice/],
    ['a value type as target', () => ({ op: 'set', target: { $ref: 'Money', id: 1 }, path: 'amount', value: 1 }), /declares no entity Money/],
    ['an instance the generation does not hold', () => ({ op: 'set', target: { $ref: 'Product', id: NEW_ID }, path: 'name', value: 'x' }), /is not among the individuals/],
    ['the identity, by the format', g => ({ op: 'set', target: ref(of(g, 'Product')[0]), path: '$id', value: NEW_ID }), /no patch changes an instance's identity/],
    ['the identity, by its slot', g => ({ op: 'set', target: ref(of(g, 'Product')[0]), path: 'id', value: NEW_ID }), /is the identity of Product/],
    ['a member of the format other than label and description', g => ({ op: 'set', target: ref(of(g, 'Product')[0]), path: '$count', value: {} }), /member of the format/],
    ['a label that is not a text', g => ({ op: 'set', target: ref(of(g, 'Product')[0]), path: '$label', value: 3 }), /\$label is a text/],
    ['not a slot path', g => ({ op: 'set', target: ref(of(g, 'Order')[0]), path: 'lines[0].quantity', value: 1 }), /is not a slot path/],
    ['a slot the class does not declare', g => ({ op: 'set', target: ref(of(g, 'Product')[0]), path: 'colour', value: 'red' }), /declares no slot colour/],
    ['a member a value does not declare', g => ({ op: 'set', target: ref(of(g, 'Order')[0]), path: 'totalAmount.cents', value: 1 }), /declares no slot cents/],
    ['a path through a reference', g => ({ op: 'set', target: ref(of(g, 'Order')[0]), path: 'customer.name', value: 'x' }), /never leaves its instance/],
    ['a path into a null value', g => ({ op: 'set', target: ref(of(g, 'Product').find(p => p.tags === null) ?? of(g, 'Product')[0]), path: 'tags[1]', value: 'x' }), /no position 1|not held|null/],
    ['a path into an owned individual', g => ({ op: 'set', target: ref(of(g, 'Order')[0]), path: 'shipment[1].carrier', value: 'x' }), /enters an owned individual of Shipment/],
    ['a position beyond the list', g => ({ op: 'set', target: ref(of(g, 'Order')[0]), path: 'lines[9].quantity', value: 1 }), /there is no position 9/],
    ['a set of a reference', g => ({ op: 'set', target: ref(of(g, 'Order')[0]), path: 'customer', value: ref(of(g, 'Customer')[0]) }), /is a reference: it changes by relink/],
    ['a set of a collection of child entities', g => ({ op: 'set', target: ref(of(g, 'Order')[0]), path: 'shipment', value: [] }), /changes by add and remove/],
    ['a value of another kind', g => ({ op: 'set', target: ref(of(g, 'Product')[0]), path: 'stockQuantity', value: 'many' }), /holds an integer, not "many"/],
    ['a decimal where an integer goes', g => ({ op: 'set', target: ref(of(g, 'Product')[0]), path: 'stockQuantity', value: 2.5 }), /holds an integer, not 2.5/],
    ['a date where an instant goes', g => ({ op: 'set', target: ref(of(g, 'Order')[0]), path: 'placedAt', value: '2025-06-01' }), /holds an instant with its offset/],
    ['an enum value that is not a member', g => ({ op: 'set', target: ref(of(g, 'Order')[0]), path: 'status', value: 'lost' }), /member of OrderStatus/],
    ['a value missing a member it requires, or with one it does not declare', g => ({ op: 'set', target: ref(of(g, 'Order')[0]), path: 'totalAmount', value: { amount: 1, currency: 'EUR', rate: 2 } }), /rate/],
    ['a duplicate in a set', g => ({ op: 'set', target: ref(of(g, 'Product')[0]), path: 'tags', value: ['a', 'a'] }), /set/],
    ['a relink of what is not a reference', g => ({ op: 'relink', target: ref(of(g, 'Order')[0]), path: 'status', value: 'confirmed' }), /not a reference: a relink names a reference/],
    ['a relink to a class the reference does not accept', g => ({ op: 'relink', target: ref(of(g, 'Order')[0]), path: 'customer', value: ref(of(g, 'Product')[0]) }), /customer accepts Customer, not Product/],
    ['an add with path to what is not a collection', g => ({ op: 'add', target: ref(of(g, 'Order')[0]), path: 'status', value: 'confirmed' }), /not a collection/],
    ['an add with a position', g => ({ op: 'add', target: ref(of(g, 'Order')[0]), path: 'lines[1]', value: {} }), /without a position/],
    ['an add to a list the generation does not hold', g => ({ op: 'add', target: ref(of(g, 'Product').find(p => p.tags === null)!), path: 'tags', value: 'x' }), /does not hold tags/],
    ['an add of an element that does not fit', g => ({ op: 'add', target: ref(of(g, 'Order')[0]), path: 'lines', value: { quantity: 'two' } }), /quantity holds an integer/],
    ['an add of a null element', g => ({ op: 'add', target: ref(of(g, 'Product').find(p => Array.isArray(p.tags))!), path: 'tags', value: null }), /no null element/],
    ['an add of what a set holds already', g => ({ op: 'add', target: ref(of(g, 'Product').find(p => Array.isArray(p.tags) && p.tags.length)!), path: 'tags', value: (of(g, 'Product').find(p => Array.isArray(p.tags) && p.tags.length)!.tags as string[])[0] }), /is a set: it holds/],
    ['an owned individual of another class', g => ({ op: 'add', target: ref(of(g, 'Order')[0]), path: 'shipment', value: { $entity: 'Product', $id: NEW_ID, name: 'x' } }), /is not an individual of Shipment/],
    ['an owned individual whose identity is taken', g => ({ op: 'add', target: ref(of(g, 'Order')[0]), path: 'shipment', value: { $entity: 'Shipment', $id: shipments(of(g, 'Order')[1])[0].$id, carrier: 'x' } }), /identity an individual of that class holds already/],
    ['an add of its own whose value is not the target', g => ({ op: 'add', target: { $ref: 'Customer', id: NEW_ID }, value: { $entity: 'Customer', $id: 'other', name: 'x' } }), /the value of an add without path is the individual its target names/],
    ['an add of its own that exists already', g => ({ op: 'add', target: ref(of(g, 'Customer')[0]), value: { ...of(g, 'Customer')[0] } }), /exists already/],
    ['an add of its own of a child entity', () => ({ op: 'add', target: { $ref: 'Shipment', id: NEW_ID }, value: { $entity: 'Shipment', $id: NEW_ID, carrier: 'x' } }), /child entity: it is added to the collection of its owner/],
    ['an add of its own with a slot the class does not declare', () => ({ op: 'add', target: { $ref: 'Customer', id: NEW_ID }, value: { $entity: 'Customer', $id: NEW_ID, nickname: 'x' } }), /declares no slot nickname/],
    ['an add of its own with its identity as a slot', () => ({ op: 'add', target: { $ref: 'Customer', id: NEW_ID }, value: { $entity: 'Customer', $id: NEW_ID, id: NEW_ID } }), /writes it as \$id/],
    ['a remove with path and no position', g => ({ op: 'remove', target: ref(of(g, 'Order')[0]), path: 'lines' }), /ends with a position/],
    ['a remove by position of an owned individual', g => ({ op: 'remove', target: ref(of(g, 'Order')[0]), path: 'shipment[1]' }), /enters an owned individual|never removed by its position/],
    ['a remove by position beyond the list', g => ({ op: 'remove', target: ref(of(g, 'Order')[0]), path: 'lines[9]' }), /there is no position 9/],
];

describe('applyPatch: refusals', () => {
    for (const [why, make, reason] of REFUSE) {
        it(why, () => {
            const g = fresh();
            const text = JSON.stringify(g);
            const r = apply(g, make(g));
            expect(r.ok).toBe(false);
            if (!r.ok) expect(r.reason).toMatch(reason);
            // a refusal makes no patch and changes nothing
            expect(JSON.stringify(g)).toBe(text);
        });
    }

    it('a generation in recipe form, and an at that is not an instant', () => {
        const recipe = toRecipeForm(fresh());
        expect(recipe.ok).toBe(true);
        const r = applyPatch((recipe as { generation: Generation }).generation, MODEL, { op: 'set', target: ref(of(BASE, 'Product')[0]), path: 'name', value: 'x', at: AT });
        expect(r).toEqual({ ok: false, reason: expect.stringMatching(/recipe form/) });
        expect(apply(fresh(), { op: 'set', target: ref(of(BASE, 'Product')[0]), path: 'name', value: 'x', at: '2026-11-10' })).toEqual({ ok: false, reason: expect.stringMatching(/not an instant/) });
    });

    it('a target two contexts share, without its $context', () => {
        const g = fresh();
        const p = of(g, 'Product')[0];
        g.individuals!.push({ ...JSON.parse(JSON.stringify(p)), $context: 'Elsewhere' }, { ...JSON.parse(JSON.stringify(p)), $context: 'Other' });
        g.individuals = g.individuals!.filter(i => i !== p);
        expect(apply(g, { op: 'set', target: ref(p), path: 'name', value: 'x' })).toEqual({ ok: false, reason: expect.stringMatching(/names 2 instances: give its \$context/) });
    });

    it('a rule broken is not the structure: the patch applies and the check fails', () => {
        const g = fresh();
        const p = of(g, 'Product')[0];
        expect(describePath(MODEL, 'Product', 'stockQuantity')!.rules).toEqual({ min: 0 });
        const r = apply(g, { op: 'set', target: ref(p), path: 'stockQuantity', value: -1 });
        expect(r.ok).toBe(true);
        const failing = (r as { generation: Generation }).generation.checks!.filter(c => !c.holds).map(checkKey);
        expect(failing).toEqual(['constraint Product.stockQuantity min(0)']);
    });
});

describe('the slot descriptions say what applyPatch refuses', () => {
    const g = fresh();
    const instances = ['Customer', 'Product', 'Order', 'Payment'].map(e => of(g, e)[0]).concat([shipments(of(g, 'Order')[0])[0]]);
    /** Every slot path of an instance as described: the members of values, the elements of lists by position. */
    const pathsOf = (ind: Ind) => {
        const out: { path: string; desc: SlotDescription }[] = [];
        const walk = (slots: SlotDescription[], prefix: string, holder: Record<string, unknown> | undefined) => {
            for (const d of slots) {
                const path = `${prefix}${d.name}`;
                out.push({ path, desc: d });
                const v = holder?.[d.name];
                if (d.members && v && typeof v === 'object' && !Array.isArray(v)) walk(d.members, `${path}.`, v as Record<string, unknown>);
                const el = d.list?.element ?? d.owned?.element;
                if (el && Array.isArray(v) && v.length) {
                    out.push({ path: `${path}[1]`, desc: el });
                    if (el.members && v[0] && typeof v[0] === 'object') walk(el.members, `${path}[1].`, v[0] as Record<string, unknown>);
                }
            }
        };
        walk(describeSlots(MODEL, ind.$entity), '', ind as Record<string, unknown>);
        return out;
    };

    it('describes each slot: kind, members, accepted classes, cardinality, identity', () => {
        const order = new Map(describeSlots(MODEL, 'Order').map(d => [d.path, d]));
        expect(order.get('id')).toMatchObject({ identity: true, edit: [] });
        expect(order.get('status')).toMatchObject({ kind: 'enum', enum: { name: 'OrderStatus', members: ['draft', 'confirmed', 'shipped', 'delivered', 'cancelled'] }, edit: ['set'] });
        expect(order.get('customer')).toMatchObject({ kind: 'reference', reference: { accepts: ['Customer'], several: false, min: 1, max: 1 }, edit: ['relink'] });
        expect(order.get('totalAmount')).toMatchObject({ kind: 'value', type: 'Money' });
        expect(order.get('totalAmount')!.members!.map(m => [m.path, m.kind])).toEqual([['totalAmount.amount', 'decimal'], ['totalAmount.currency', 'text']]);
        expect(order.get('lines')).toMatchObject({ kind: 'owned', owned: { holds: 'OrderLine', of: 'value', min: 1 }, edit: ['set', 'add', 'remove'] });
        expect(order.get('shipment')).toMatchObject({ kind: 'owned', owned: { holds: 'Shipment', of: 'entity', min: 0 }, edit: ['add'] });
        expect(order.get('placedAt')).toMatchObject({ kind: 'instant', optional: true });
        expect(order.get('estimatedDelivery')).toMatchObject({ kind: 'date', optional: true });
        expect(describePath(MODEL, 'Product', 'tags')).toMatchObject({ kind: 'list', list: { set: true, element: { kind: 'text' } }, edit: ['set', 'add', 'remove'] });
        expect(describePath(MODEL, 'Customer', 'name')).toMatchObject({ kind: 'text', optional: false, rules: { minLength: 1, maxLength: 100 } });
        expect(describePath(MODEL, 'Customer', 'email.value')).toMatchObject({ kind: 'text', rules: { pattern: '^[^@]+@[^@]+\\.[^@]+$' } });
        expect(describePath(MODEL, 'Product', 'rating')).toMatchObject({ kind: 'integer', rules: { min: 1, max: 5 } });
        expect(describePath(MODEL, 'Order', 'lines[2].quantity')).toMatchObject({ kind: 'integer', rules: { min: 1, max: 1000 } });
        expect(describePath(MODEL, 'Order', '$label')).toMatchObject({ kind: 'text', edit: ['set'] });
        expect(describePath(MODEL, 'Order', 'nothing')).toBeUndefined();
    });

    it('an operation applies to a slot exactly when its description lists it', () => {
        const tried: string[] = [];
        for (const ind of instances) {
            for (const { path, desc } of pathsOf(ind)) {
                const held = path.split(/[.[]/)[0] in ind || path.startsWith('$');
                const current = (() => {
                    let v: unknown = ind;
                    for (const s of path.match(/[^.[\]]+|\[\d+\]/g) ?? []) v = s.startsWith('[') ? (v as unknown[])?.[Number(s.slice(1, -1)) - 1] : (v as Record<string, unknown>)?.[s];
                    return v;
                })();
                const list = desc.kind === 'list' || desc.kind === 'owned';
                const probes: Record<string, Patch> = {
                    set: { op: 'set', target: ref(ind), path, value: current === undefined ? null : current },
                    relink: { op: 'relink', target: ref(ind), path, value: current ?? null },
                    add: { op: 'add', target: ref(ind), path, value: desc.owned?.of === 'entity' ? { $entity: desc.owned.holds, $id: NEW_ID, carrier: 'x' } : Array.isArray(current) && current.length ? (desc.list?.set ? `${String(current[0])}-other` : current[0]) : 'x' },
                    remove: { op: 'remove', target: ref(ind), path: `${path}[1]` },
                };
                for (const op of ['set', 'relink', 'add', 'remove'] as const) {
                    if (desc.identity || !held || current === null) continue;
                    if ((op === 'add' || op === 'remove') && !(Array.isArray(current) && current.length)) continue;
                    if (op === 'set' && desc.kind === 'owned' && desc.owned!.of === 'entity') {
                        expect(apply(g, probes.set).ok, `${ind.$entity}.${path} set`).toBe(false);
                        continue;
                    }
                    const r = apply(g, probes[op]);
                    const listed = desc.edit.includes(op) && !(op === 'remove' && desc.owned?.of === 'entity');
                    tried.push(`${ind.$entity}.${path} ${op}`);
                    expect(r.ok, `${ind.$entity}.${path} ${op}: ${r.ok ? 'applied' : r.reason} (described ${desc.edit.join('/') || 'none'})`).toBe(listed);
                    void list;
                }
            }
            // the identity: shown, never edited
            const id = describeSlots(MODEL, ind.$entity).find(d => d.identity)!;
            expect(id.edit).toEqual([]);
            expect(apply(g, { op: 'set', target: ref(ind), path: id.path, value: ind.$id }).ok).toBe(false);
        }
        expect(tried.length).toBeGreaterThan(60);
    });

    it('a value applies exactly when it fits the slot, for every kind', () => {
        const pool: unknown[] = [null, '', 'text', 0, 3, -1, 2.5, true, '2025-06-01', '2025-06-01T10:00:00Z', '2025-06-01T10:00:00', { amount: 1, currency: 'EUR' }, { amount: 'x', currency: 'EUR' }, { street: 'a', city: 'b', zipCode: 'c', country: 'd' }, [], ['a'], ['a', 'a'], ['a', 2], 'active', 'confirmed', 'creditCard', 'nobody', { value: 'a@b.c' }, { $ref: 'Customer', id: 'x' }];
        let agreed = 0;
        for (const ind of instances) {
            for (const { path, desc } of pathsOf(ind)) {
                if (desc.identity || !desc.edit.includes('set') || path.startsWith('$')) continue;
                if (!(path.split(/[.[]/)[0] in ind)) continue;
                // a member path below a null value cannot be reached: not what this test is about
                const parent = path.includes('.') ? path.slice(0, path.lastIndexOf('.')) : undefined;
                if (parent && apply(g, { op: 'set', target: ref(ind), path: parent, value: null }).ok && (() => {
                    let v: unknown = ind;
                    for (const s of parent.match(/[^.[\]]+|\[\d+\]/g) ?? []) v = s.startsWith('[') ? (v as unknown[])?.[Number(s.slice(1, -1)) - 1] : (v as Record<string, unknown>)?.[s];
                    return v === null || v === undefined;
                })()) continue;
                for (const v of pool) {
                    const fit = fits({ ...desc, path }, v) === undefined;
                    const r = apply(g, { op: 'set', target: ref(ind), path, value: v });
                    expect(r.ok, `${ind.$entity}.${path} = ${JSON.stringify(v)}: fits says ${fit}, apply ${r.ok ? 'applied' : `refused (${r.reason})`}`).toBe(fit);
                    agreed++;
                }
            }
        }
        expect(agreed).toBeGreaterThan(500);
    });
});

describe('what an edit leaves behind', () => {
    // an edit that breaks one rule of each kind: the check about it fails, with its enforcement
    const cases: [string, (g: Generation) => Patch, string, GenerationCheck['enforcement'] | undefined][] = [
        ['a constraint', g => ({ op: 'set', target: ref(of(g, 'Customer')[0]), path: 'name', value: null }), 'constraint Customer.name required', 'rejection'],
        ['an invariant (rejection)', g => ({ op: 'set', target: ref(of(g, 'Payment').find(p => money(orderOf(g, p).totalAmount).amount < 50)!), path: 'method', value: 'bankTransfer' }), 'invariant Payment.bankTransferMinimum', 'rejection'],
        ['an invariant (alert)', g => ({ op: 'set', target: ref(of(g, 'Order')[0]), path: 'totalAmount.amount', value: 20000 }), 'invariant Order.maxOrderAmount', 'alert'],
        ['an invariant (compensation)', g => ({ op: 'set', target: ref(of(g, 'Product')[0]), path: 'stockQuantity', value: 2_000_000 }), 'invariant Product.stockUnderAMillion', 'compensation'],
        ['a state invariant', g => ({ op: 'set', target: ref(of(g, 'Order').find(o => o.status === 'delivered')!), path: 'deliveredAt', value: null }), 'invariant Order.delivered.deliveredHasInstant', 'rejection'],
        ['a value-type invariant', g => ({ op: 'set', target: ref(of(g, 'Order')[0]), path: 'lines[1].total.amount', value: 0.01 }), 'invariant OrderLine.lineTotalConsistency', 'rejection'],
        ['a derivation (the scenario rollup)', g => ({ op: 'set', target: ref(of(g, 'Order')[0]), path: 'totalAmount.amount', value: money(of(g, 'Order')[0].totalAmount).amount + 1 }), 'derivation scenario rollup Order.totalAmount.amount from OrderLine.total.amount', undefined],
        ['an agreement (a deletion read by the other participant)', g => ({ op: 'remove', target: ref(of(g, 'Payment')[0]) }), 'agreement EveryOrderPaid', undefined],
    ];
    for (const [kind, make, broken, enforcement] of cases) {
        it(`breaking ${kind} fails its check, with its enforcement`, () => {
            const g = fresh();
            const r = apply(g, make(g));
            expect(r.ok, r.ok ? '' : r.reason).toBe(true);
            const after = (r as { generation: Generation }).generation;
            const failed = after.checks!.filter(c => !c.holds && checkKey(c) === broken);
            expect(failed.length, `${broken} among ${[...new Set(after.checks!.filter(c => !c.holds).map(checkKey))].join(', ')}`).toBeGreaterThan(0);
            for (const c of failed) expect(c.enforcement).toBe(enforcement);
            // each check once: the one evaluated again replaces the one the writer made
            const keys = after.checks!.map(c => `${keyOf(c.about)} ${c.path ?? ''} ${checkKey(c)} ${c.label}`);
            expect(keys.length).toBe(new Set(keys).size);
            // and the checks of what the edit did not reach are those the writer made
            const reached = new Set([...r.ok ? r.touched.map(keyOf) : []]);
            expect(after.checks!.filter(c => !reached.has(keyOf(c.about)))).toEqual(g.checks!.filter(c => !reached.has(keyOf(c.about)) && after.individuals!.some(i => keyOf(i) === keyOf(c.about))));
        });
    }

    it('a deletion reports the references it leaves pointing at what it deleted', () => {
        const g = fresh();
        const p = of(g, 'Payment')[0];
        const o = orderOf(g, p);
        const r = apply(g, { op: 'remove', target: ref(o) });
        expect(r.ok && r.dangling).toEqual([{ from: ref(p), path: 'order', to: ref(o) }]);
        // a dangling reference is allowed (rule 2): it decides nothing, so the payment has no check about it
        expect((r as { generation: Generation }).generation.checks!.some(c => keyOf(c.about) === keyOf(p) && checkKey(c) === 'constraint Payment.order : Order 1..1 names an instance')).toBe(false);
        expect(g.checks!.length).toBeGreaterThan(0);
        // the checks about the deleted order go with it
        expect((r as { generation: Generation }).generation.checks!.some(c => keyOf(c.about) === keyOf(o))).toBe(false);
        // removing an owner removes what it owns, and what referred to the owned parts dangles too
        const owner = of(g, 'Order')[1];
        const withRef = applied(g, { op: 'set', target: ref(of(g, 'Customer')[0]), path: '$description', value: 'see the shipment' });
        const r2 = apply(withRef, { op: 'remove', target: ref(owner) });
        expect(r2.ok && r2.step.removed).toEqual([owner]);
    });

    it('looks for dangling references inside owned individuals, lists of references and values, $context given on either side or not', () => {
        // Shipment (owned by Order) insures some customers: a list of references inside an owned individual
        const model = ordersPlus();
        construct(model, 'Shipment').references = [{ name: 'insuredFor', target: 'Customer', cardinality: '0..N' }];
        // (the generator cannot fill such a list: written by hand, as a story would)
        const g = fresh();
        const customer = of(g, 'Customer')[0];
        // the customer in a context, the references to it without one
        customer.$context = 'Shop';
        const holder = shipments(of(g, 'Order')[0])[0];
        holder.insuredFor = [{ $ref: 'Customer', id: of(g, 'Customer')[1].$id }, { $ref: 'Customer', id: customer.$id }];
        const r = applyPatch(g, model, { op: 'remove', target: { $ref: 'Customer', id: customer.$id, $context: 'Shop' }, at: AT });
        expect(r.ok, r.ok ? '' : r.reason).toBe(true);
        if (!r.ok) return;
        expect(r.dangling).toContainEqual({ from: ref(holder), path: 'insuredFor[2]', to: { $ref: 'Customer', id: customer.$id } });
        // and the single references of the orders, which leave its context out too
        for (const o of of(g, 'Order').filter(x => (x.customer as GenerationRef).id === customer.$id)) expect(r.dangling).toContainEqual({ from: ref(o), path: 'customer', to: o.customer });
        // the evaluator follows a reference to an individual whatever side leaves the $context out
        const ev = evaluateChecks(g, model, { about: [ref(of(g, 'Order').find(x => (x.customer as GenerationRef).id === customer.$id)!)] });
        expect(ev.checks.some(c => c.source?.name === 'Order.customer : Customer 1..1 names an instance' && c.holds)).toBe(true);
        expect(ev.unreadable.some(u => /names an instance/.test(u.source.name ?? ''))).toBe(false);
    });

    it('finds the references to a deleted instance that leave out its $context, in a list of several too', () => {
        // every individual in a context, every reference without it (the name is unique: $context may be left out)
        const g = fresh();
        const inContext = (i: Ind) => {
            i.$context = 'Shop';
            for (const [k, v] of Object.entries(i)) if (!k.startsWith('$') && Array.isArray(v)) for (const x of v) if (x && typeof x === 'object' && '$entity' in x) inContext(x as Ind);
        };
        g.individuals!.forEach(inContext);
        g.checks = g.checks!.map(c => ({ ...c, about: { ...c.about, $context: 'Shop' } }));
        g.sameValues = g.sameValues!.map(v => ({ ...v, from: { ...v.from, $context: 'Shop' }, to: { ...v.to, $context: 'Shop' } }));
        const p = of(g, 'Payment')[0];
        const o = orderOf(g, p);
        // a list of several references naming the order too, without its context
        const c = of(g, 'Customer')[0];
        (c as Record<string, unknown>).$description = 'favourite orders below';
        const r = apply(g, { op: 'remove', target: { $ref: 'Order', id: o.$id, $context: 'Shop' } });
        expect(r.ok && r.dangling).toEqual([{ from: { $ref: 'Payment', id: p.$id, $context: 'Shop' }, path: 'order', to: { $ref: 'Order', id: o.$id } }]);
        // the checks about the deleted order go, wherever their about leaves out the context or not
        expect((r as { generation: Generation }).generation.checks!.some(x => x.about.id === o.$id)).toBe(false);
        // a target without its context is found, and so are the references to it
        const r2 = apply(g, { op: 'remove', target: { $ref: 'Order', id: o.$id } });
        expect(r2.ok && r2.dangling).toHaveLength(1);
        // a duplicate follows a reference to the original that leaves out the context
        const owner = of(g, 'Order')[1];
        shipments(owner)[0].carrier = 'x';
        const withRef = JSON.parse(JSON.stringify(owner)) as Ind;
        const d = duplicatePatch({ individuals: [withRef] }, { $ref: 'Order', id: owner.$id, $context: 'Shop' });
        expect(d.ok).toBe(true);
    });

    it('scrubs the display texts and same values the edit made untrue, keeps the notes it did not reach', () => {
        const g = fresh();
        const o = of(g, 'Order')[0];
        o.$text = { 'totalAmount.amount': '47,80 €', status: 'confirmed', 'lines[1].quantity': 'five' };
        g.checks!.push({ about: ref(o), path: 'status', label: 'a note', holds: true, source: { kind: 'note', name: 'reviewer' } }, { about: ref(o), path: 'totalAmount', label: 'a note on the amount', holds: true, source: { kind: 'note', name: 'reviewer' } });
        const r = apply(g, { op: 'set', target: ref(o), path: 'totalAmount.amount', value: 1 });
        const after = (r as { generation: Generation }).generation;
        const o2 = of(after, 'Order')[0];
        expect(o2.$text).toEqual({ status: 'confirmed', 'lines[1].quantity': 'five' });
        const notes = after.checks!.filter(c => c.source?.kind === 'note').map(c => c.label);
        expect(notes).toEqual(['a note']);
        // the pair amount = order.totalAmount no longer holds for its payment: it goes; the others stay
        const pay = paymentOf(g, o);
        expect(after.sameValues!.some(s => keyOf(s.from) === keyOf(pay) && keyOf(s.to) === keyOf(o))).toBe(false);
        expect(after.sameValues!.length).toBe(g.sameValues!.length - 1);
        // a list whose membership changed: the texts under it go
        const r2 = apply(g, { op: 'remove', target: ref(o), path: 'lines[1]' });
        expect(of((r2 as { generation: Generation }).generation, 'Order')[0].$text).toEqual({ 'totalAmount.amount': '47,80 €', status: 'confirmed' });
    });

    it('keeps a same value held as text on one side and a number on the other (214 and "214"), not 110 and "110.00"', () => {
        expect(sameValue(214, '214')).toBe(true);
        expect(sameValue(110, '110.00')).toBe(false);
        expect(sameValue(true, 'true')).toBe(true);
        expect(sameValue(2.8666666666, 2.866667)).toBe(true);
        expect(sameValue(2.866667, '2.866667')).toBe(true);
        // the tolerance is for two numbers; across kinds, the texts must be the same
        expect(sameValue(214.0000001, 214)).toBe(true);
        expect(sameValue('214', 214.0000001)).toBe(false);
        expect(sameValue({ a: 1, b: [1, '2'] }, { b: ['1', 2], a: '1' })).toBe(true);
        expect(sameValue({ a: 1 }, { a: 1, b: null })).toBe(false);
        expect(sameValue(null, undefined)).toBe(true);
        const g = fresh();
        const [c, p, q] = [of(g, 'Customer')[0], of(g, 'Product')[0], of(g, 'Product')[1]];
        c.name = '214';
        p.stockQuantity = 214;
        q.stockQuantity = 110;
        const textCopy = { from: ref(c), to: ref(p), pairs: [['name', 'stockQuantity']] as [string, string][], label: 'name = stock' };
        const badCopy = { from: ref(c), to: ref(q), pairs: [['name', 'stockQuantity']] as [string, string][], label: 'name = other stock' };
        g.sameValues = [...(g.sameValues ?? []), textCopy];
        // an edit elsewhere keeps it
        const r = apply(g, { op: 'set', target: ref(of(g, 'Order')[0]), path: '$label', value: 'elsewhere' });
        expect((r as { generation: Generation }).generation.sameValues).toContainEqual(textCopy);
        c.name = '110.00';
        g.sameValues = [...g.sameValues.filter(v => v !== textCopy), badCopy];
        const r2 = apply(g, { op: 'set', target: ref(of(g, 'Order')[0]), path: '$label', value: 'elsewhere' });
        expect((r2 as { generation: Generation }).generation.sameValues).not.toContainEqual(badCopy);
    });

    it('$count follows an add and a remove, and goes when the whole list is set; undo puts it back', () => {
        const g = fresh();
        const o = of(g, 'Order')[0];
        const n = shipments(o).length;
        o.$count = { shipment: n + 40, lines: (o.lines as unknown[]).length + 10 };
        const check = (after: Generation, expected: Record<string, number> | undefined) => {
            expect(of(after, 'Order')[0].$count).toEqual(expected);
            const u = undoLastPatch(after, MODEL);
            expect(u.ok && u.generation.individuals).toEqual(g.individuals);
        };
        const added = applied(g, APPLY.find(x => x[0] === 'add an owned individual')![1](g));
        check(added, { shipment: n + 41, lines: (o.lines as unknown[]).length + 10 });
        // the step records what undoes it: the list, and $count.<slot>
        expect(added.log!.at(-1)!.changes!.map(c => c.path)).toEqual(['shipment', '$count.shipment']);
        check(applied(g, { op: 'remove', target: ref(shipments(o)[0]) }), { shipment: n + 39, lines: (o.lines as unknown[]).length + 10 });
        check(applied(g, { op: 'remove', target: ref(o), path: 'lines[1]' }), { shipment: n + 40, lines: (o.lines as unknown[]).length + 9 });
        // a whole list set is complete: its $count goes (and $count with it when nothing is left)
        const set = applied(g, { op: 'set', target: ref(o), path: 'lines', value: [(o.lines as unknown[])[0]] });
        check(set, { shipment: n + 40 });
        expect(set.log!.at(-1)!.changes!.find(c => c.path === '$count.lines')).toEqual({ target: ref(o), path: '$count.lines', from: (o.lines as unknown[]).length + 10, to: null });
        const g2 = fresh();
        of(g2, 'Order')[0].$count = { lines: 99 };
        const set2 = applied(g2, { op: 'set', target: ref(o), path: 'lines', value: [] });
        expect(of(set2, 'Order')[0].$count).toBeUndefined();
        expect(undoLastPatch(set2, MODEL).ok && (undoLastPatch(set2, MODEL) as { generation: Generation }).generation.individuals).toEqual(g2.individuals);
    });

    describe('an edit removes a check only when it may have changed what the check says', () => {
        // on the first order, one check of each kind synthy does not evaluate, with a path and without
        const order = () => of(BASE, 'Order')[0];
        const unevaluated = (): GenerationCheck[] => {
            const about = ref(order());
            return [
                { about, path: 'shippingAddress', label: 'address checked', holds: true, source: { kind: 'note', name: 'reviewer' } },
                { about, label: 'looks right', holds: true, source: { kind: 'note', name: 'reviewer' } },
                { about, path: 'placedAt', label: 'placed before confirming', holds: true, source: { kind: 'precondition', name: 'Confirm an order after payment.orderMustBePlaced' }, enforcement: 'rejection' },
                { about, label: 'was a draft', holds: true, source: { kind: 'precondition', name: 'Confirm an order after payment.orderMustBeDraft' }, enforcement: 'rejection' },
                // a rule synthy cannot read (it calls an operation): written by another tool
                { about, path: 'lines', label: 'products available', holds: true, source: { kind: 'invariant', name: 'Order.productMustBeAvailable' }, enforcement: 'rejection' },
                { about, label: 'products available', holds: true, source: { kind: 'invariant', name: 'Order.productMustBeAvailable' }, enforcement: 'rejection' },
                { about, path: 'totalAmount.currency', label: 'in euros', holds: true, source: { kind: 'note', name: 'reviewer' } },
            ];
        };
        const withChecks = () => {
            const g = fresh();
            g.checks = [...(g.checks ?? []), ...unevaluated()];
            return g;
        };
        const left = (g: Generation) => g.checks!.filter(c => c.about.id === order().$id && unevaluated().some(u => u.label === c.label && u.path === c.path)).map(c => `${c.source!.kind}@${c.path ?? '-'}`).sort();
        const withPath = ['invariant@lines', 'note@shippingAddress', 'note@totalAmount.currency', 'precondition@placedAt'];

        it('an edit of another slot keeps exactly those with a path; those without go, being about the instance as a whole', () => {
            expect(left(applied(withChecks(), { op: 'set', target: ref(order()), path: 'estimatedDelivery', value: '2025-07-20' }))).toEqual(withPath);
        });

        it('an edit of the slot a path names, of a slot under it, or of one it lies under, removes it', () => {
            const g = withChecks();
            expect(left(applied(g, { op: 'set', target: ref(order()), path: 'shippingAddress', value: { street: '1 rue Haute', city: 'Lyon', zipCode: '69001', country: 'FR' } }))).toEqual(withPath.filter(x => x !== 'note@shippingAddress'));
            expect(left(applied(g, { op: 'set', target: ref(order()), path: 'shippingAddress.city', value: 'Lyon' }))).toEqual(withPath.filter(x => x !== 'note@shippingAddress'));
            expect(left(applied(g, { op: 'set', target: ref(order()), path: 'totalAmount', value: { amount: 47.8, currency: 'EUR' } }))).toEqual(withPath.filter(x => x !== 'note@totalAmount.currency'));
            // a list whose membership changed: what is said under it goes
            expect(left(applied(g, { op: 'remove', target: ref(order()), path: 'lines[1]' }))).toEqual(withPath.filter(x => x !== 'invariant@lines'));
        });

        it('an edit of another instance that this one reads changes none of its slots: all stay', () => {
            const g = withChecks();
            const r = apply(g, { op: 'set', target: (order().customer as GenerationRef), path: 'name', value: 'Ivana' });
            expect(r.ok && r.touched.some(t => t.id === order().$id)).toBe(true);
            expect(left((r as { generation: Generation }).generation)).toEqual([...withPath, 'invariant@-', 'note@-', 'precondition@-'].sort());
        });

        it('a format member (a label) is no slot a rule reads: nothing goes', () => {
            expect(left(applied(withChecks(), { op: 'set', target: ref(order()), path: '$label', value: 'first' }))).toEqual([...withPath, 'invariant@-', 'note@-', 'precondition@-'].sort());
        });

        it('a story\'s hand-labelled check of a rule synthy reads is replaced by its verdict, not doubled', () => {
            const g = withChecks();
            g.checks!.push({ about: ref(order()), label: 'the total is not zero (story)', holds: false, source: { kind: 'invariant', name: 'Order.orderTotalPositive' }, enforcement: 'rejection' });
            const after = applied(g, { op: 'set', target: ref(order()), path: 'estimatedDelivery', value: '2025-07-20' });
            const mine = after.checks!.filter(c => c.about.id === order().$id && c.source?.name === 'Order.orderTotalPositive');
            expect(mine).toHaveLength(1);
            expect(mine[0].label).not.toBe('the total is not zero (story)');
            expect(mine[0].holds).toBe(true);
            // a story may name the rule without the class: still the same rule
            const g2 = withChecks();
            g2.checks!.push({ about: ref(order()), path: 'totalAmount', label: 'total > 0 (story)', holds: false, source: { kind: 'invariant', name: 'orderTotalPositive' }, enforcement: 'rejection' });
            const after2 = applied(g2, { op: 'set', target: ref(order()), path: 'estimatedDelivery', value: '2025-07-20' });
            expect(after2.checks!.filter(c => c.about.id === order().$id && /orderTotalPositive$/.test(c.source?.name ?? '')).map(c => c.source!.name)).toEqual(['Order.orderTotalPositive']);
        });

        it('without evaluation, every check of the edited instance follows the rule for those it cannot evaluate', () => {
            const g = withChecks();
            const r = applyPatch(g, MODEL, { op: 'set', target: ref(order()), path: 'totalAmount.amount', value: 1, at: AT }, { evaluate: false });
            const after = (r as { generation: Generation }).generation.checks!.filter(c => c.about.id === order().$id);
            // the writer's checks of the order: the rollup has no path (it goes), and nothing is evaluated in its place
            expect(after.some(c => c.source?.kind === 'derivation')).toBe(false);
            expect(after.filter(c => c.path === undefined)).toEqual([]);
            // totalAmount.currency is a slot the edit of totalAmount.amount left alone: its note stays
            expect(left((r as { generation: Generation }).generation)).toEqual(withPath);
        });

        it('undo follows the same rule', () => {
            const g = withChecks();
            const edited = applied(g, { op: 'set', target: ref(order()), path: 'estimatedDelivery', value: '2025-07-20' });
            const u = undoLastPatch(edited, MODEL);
            expect(u.ok && left(u.generation)).toEqual(withPath);
        });
    });
});

/** Individuals compared as a set when an instance of its own was removed: undo puts it back last. */
const sorted = (xs: Ind[]) => [...xs].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));

describe('undo', () => {
    for (const [name, make] of APPLY) {
        it(`apply then undo: ${name}`, () => {
            const g = fresh();
            const r = apply(g, make(g));
            expect(r.ok).toBe(true);
            const u = undoLastPatch((r as { generation: Generation }).generation, MODEL);
            expect(u.ok, u.ok ? '' : u.reason).toBe(true);
            if (!u.ok) return;
            if (name === 'remove an instance of its own') expect(sorted(u.generation.individuals!)).toEqual(sorted(g.individuals!));
            else expect(u.generation.individuals).toEqual(g.individuals);
            expect(u.generation.log).toEqual(g.log);
            expect(u.generation.patches).toEqual(g.patches);
            expect(u.generation.view).toEqual(g.view);
            // the checks of what came back are evaluated again: none fails
            expect(u.generation.checks!.filter(c => !c.holds)).toEqual([]);
        });
    }

    it('undoes several patches in turn, last first', () => {
        let g = fresh();
        for (const [, make] of APPLY.slice(0, 6)) g = applied(g, make(g));
        for (let k = 0; k < 6; k++) {
            const u = undoLastPatch(g, MODEL);
            expect(u.ok).toBe(true);
            g = (u as { generation: Generation }).generation;
        }
        expect(g.individuals).toEqual(BASE.individuals);
        expect(g.log).toEqual(BASE.log);
        expect(g.patches).toBeUndefined();
    });

    it('refuses when there is nothing to undo, or when a step came after the edit', () => {
        expect(undoLastPatch(fresh(), MODEL)).toEqual({ ok: false, reason: 'the generation holds no patch to undo' });
        const g = applied(fresh(), APPLY[0][1](fresh()));
        // an operation invoked after the edit (the page's other way to change the instances)
        const later = { ...g, log: [...g.log!, { ...BASE.log!.find(s => s.kind === 'event')!, step: g.log!.length + 1 }] };
        expect(undoLastPatch(later, MODEL)).toEqual({ ok: false, reason: expect.stringMatching(/came after the edit of patch 0: it can no longer be undone; fork/) });
    });

    it('removes a skipped patch wherever it stands, and renumbers the edit steps after it', () => {
        let g = fresh();
        g = applied(g, APPLY[0][1](g));
        g = applied(g, APPLY[1][1](g));
        g.patches = [{ op: 'set', target: ref(of(g, 'Order')[0]), path: 'gone', value: 1, at: AT, skipped: 'Order declares no slot gone' }, ...g.patches!];
        g.log = g.log!.map(s => (s.kind === 'edit' ? { ...s, patch: (s.patch as number) + 1 } : s));
        const r = removePatch(g, MODEL, 0);
        expect(r.ok).toBe(true);
        const after = (r as { generation: Generation }).generation;
        expect(after.patches!.map(p => p.path)).toEqual(['name', 'totalAmount.amount']);
        expect(after.log!.filter(s => s.kind === 'edit').map(s => s.patch)).toEqual([0, 1]);
        expect(after.individuals).toEqual(g.individuals);
        // an applied patch that is not the last: refused
        expect(removePatch(g, MODEL, 1)).toEqual({ ok: false, reason: expect.stringMatching(/came after the edit of patch 1/) });
    });

    it('undoStep: the state before a step of the generator, a transition put back by its state field', () => {
        const g = fresh();
        const last = [...g.log!].reverse().find(s => s.kind === 'command' && s.transition && s.about && s.transition.from !== '[*]')!;
        const before = undoStep(g.individuals!, last, MODEL);
        const now = g.individuals!.find(i => keyOf(i) === keyOf(last.about!))!;
        const then = before.find(i => keyOf(i) === keyOf(last.about!))!;
        expect(now.status).toBe(last.transition!.to);
        expect(then.status).toBe(last.transition!.from);
        for (const c of last.changes ?? []) if ('from' in c && c.target.id === now.$id && !c.path.includes('.')) expect(then[c.path]).toEqual(c.from);
        // pure: the individuals given are not changed
        expect(g.individuals).toEqual(BASE.individuals);
        // a step that created instances: undone, they no longer exist
        const creating = g.log!.find(s => (s.created ?? []).length)!;
        const without = undoStep(g.individuals!, creating, MODEL);
        for (const c of creating.created!) expect(without.some(i => keyOf(i) === keyOf(c))).toBe(false);
    });
});

/** The changed model of the replay tests: a slot removed, an enum member removed, a reference that accepts another class. */
function changedModel(): DomainModel {
    const model = ordersPlus();
    const order = construct(model, 'Order');
    order.fields = order.fields!.filter(f => f.name !== 'requiredDeliveryBy');
    order.references!.find(r => r.name === 'customer')!.target = 'Product';
    const status = construct(model, 'CustomerStatus');
    status.values = status.values!.filter(v => v.name !== 'closed');
    return model;
}

describe('produce again and replay', () => {
    const edits = (g: Generation): Patch[] => [
        { op: 'set', target: ref(of(g, 'Order')[0]), path: 'requiredDeliveryBy', value: '2025-08-01' },
        { op: 'set', target: ref(of(g, 'Customer')[0]), path: 'status', value: 'closed' },
        { op: 'relink', target: ref(of(g, 'Order')[1]), path: 'customer', value: ref(of(g, 'Customer')[0]) },
        { op: 'set', target: ref(of(g, 'Product')[0]), path: 'name', value: 'Lamp' },
        { op: 'add', target: ref(of(g, 'Order')[0]), path: 'shipment', value: { $entity: 'Shipment', $id: NEW_ID, carrier: 'DHL' } },
        { op: 'remove', target: ref(of(g, 'Order')[2]), path: 'lines[1]' },
        { op: 'add', target: { $ref: 'Customer', id: NEW_ID }, value: { $entity: 'Customer', $id: NEW_ID, name: 'Nadia', email: { value: 'nadia@example.org' }, status: 'active', createdAt: '2025-06-02T00:00:00Z' } },
        { op: 'remove', target: ref(of(g, 'Product')[2]) },
    ];
    const edited = (() => {
        let g = fresh();
        for (const p of edits(g)) g = applied(g, p);
        return g;
    })();

    it('on the same model, the recipe and the patches give the edited generation again (createdAt aside)', () => {
        const recipe = toRecipeForm(edited);
        expect(recipe.ok).toBe(true);
        const r = produceAgain((recipe as { generation: Generation }).generation, MODEL, { createdAt: '2026-12-01T00:00:00Z' });
        expect(r.ok, r.ok ? '' : r.reason).toBe(true);
        if (!r.ok) return;
        expect(r.skipped).toEqual([]);
        expect(r.generation.createdAt).toBe('2026-12-01T00:00:00Z');
        expect({ ...r.generation, createdAt: edited.createdAt }).toEqual(edited);
        // from the carried form too, byte for byte with the stored createdAt
        const again = produceAgain(edited, MODEL);
        expect(again.ok && JSON.stringify(again.generation)).toBe(JSON.stringify(edited));
    });

    it('on a changed model, skips exactly the patches that no longer fit, with their reason, and still tries the later ones', () => {
        const model = changedModel();
        const r = produceAgain(toRecipeForm(edited).ok ? (toRecipeForm(edited) as { generation: Generation }).generation : edited, model);
        expect(r.ok, r.ok ? '' : r.reason).toBe(true);
        if (!r.ok) return;
        expect(r.skipped).toEqual([
            { patch: 0, reason: 'Order declares no slot requiredDeliveryBy' },
            { patch: 1, reason: 'status holds a member of CustomerStatus (active, suspended), not "closed"' },
            { patch: 2, reason: 'customer accepts Product, not Customer' },
        ]);
        const g = r.generation;
        expect(g.patches!.map(p => p.skipped)).toEqual([r.skipped[0].reason, r.skipped[1].reason, r.skipped[2].reason, undefined, undefined, undefined, undefined, undefined]);
        // a skipped patch has no step; the later ones applied, in array order
        expect(g.log!.filter(s => s.kind === 'edit').map(s => s.patch)).toEqual([3, 4, 5, 6, 7]);
        expect(of(g, 'Product').some(p => p.name === 'Lamp')).toBe(true);
        expect(of(g, 'Customer').some(c => c.$id === NEW_ID)).toBe(true);
        // undo removes a skipped patch like any other last patch; produced again on the first model, every patch applies and `skipped` goes
        const back = produceAgain(g, MODEL);
        expect(back.ok && back.skipped).toEqual([]);
        expect(back.ok && back.generation.patches!.every(p => p.skipped === undefined)).toBe(true);
        expect(back.ok && JSON.stringify(back.generation)).toBe(JSON.stringify(edited));
    });

    it('the recipe form round-trips: stored, produced again, stored again', () => {
        const first = toRecipeForm(edited);
        expect(first.ok).toBe(true);
        const rf = (first as { generation: Generation }).generation;
        expect(Object.keys(rf)).not.toContain('individuals');
        for (const k of ['log', 'checks', 'sameValues'] as const) expect(rf[k]).toBeUndefined();
        expect(rf.patches).toEqual(edited.patches);
        expect(rf.view).toEqual(edited.view);
        const again = produceAgain(rf, MODEL);
        const second = again.ok ? toRecipeForm(again.generation) : again;
        expect(second.ok && second.generation).toEqual(rf);
    });

    it('says why a generation cannot be produced again, and then neither produces it nor stores it as a recipe', () => {
        const cases: [string, Generation, RegExp][] = [
            ['a fork', { ...edited, parent: { name: 'teaching', step: 4 } }, /a fork of teaching/],
            ['stubs', { ...edited, stubs: [{ operation: 'x' }] as unknown as Generation['stubs'] }, /stubs/],
            ['another tool', { ...edited, recipe: { ...edited.recipe, tool: 'other' } }, /not specy-synthy/],
            ['an operation invoked by hand', { ...edited, log: [...edited.log!, { ...BASE.log!.find(s => s.kind === 'command')!, step: edited.log!.length + 1 }] }, /invoked by hand/],
        ];
        for (const [what, g, reason] of cases) {
            expect(canProduceAgain(g), what).toMatch(reason);
            expect(produceAgain(g, MODEL), what).toEqual({ ok: false, reason: expect.stringMatching(reason) });
            expect(toRecipeForm(g), what).toEqual({ ok: false, reason: expect.stringMatching(reason) });
        }
        expect(canProduceAgain(edited)).toBeUndefined();
        // a scenario stored as a file: produced again only when the caller gives it
        const fileOnly = { ...edited, recipe: { ...edited.recipe, scenario: { file: 'teaching.synth.json' } } };
        expect(produceAgain(fileOnly, MODEL)).toEqual({ ok: false, reason: expect.stringMatching(/pass the scenario/) });
        expect(produceAgain(fileOnly, MODEL, { scenario: SCENARIO }).ok).toBe(true);
    });

    it('records the checks it wrote in recipe.options, and writes them again when it produces the generation again', () => {
        expect(BASE.recipe.options).toEqual({ checks: 'facts' });
        const rules = toGeneration(generate(MODEL, parseScenario(SCENARIO)), MODEL, { createdAt: CREATED, scenario: { inline: SCENARIO }, checks: 'rules' });
        expect(rules.recipe.options).toEqual({ checks: 'rules' });
        const again = produceAgain((toRecipeForm(rules) as { generation: Generation }).generation, MODEL);
        expect(again.ok && again.generation.checks).toEqual(rules.checks);
        expect(again.ok && again.generation.recipe.options).toEqual({ checks: 'rules' });
        const none = toGeneration(generate(MODEL, parseScenario(SCENARIO)), MODEL, { createdAt: CREATED, scenario: { inline: SCENARIO }, checks: false });
        const noneAgain = produceAgain(none, MODEL);
        expect(noneAgain.ok && noneAgain.generation.checks).toBeUndefined();
        // the caller may still ask for others
        const facts = produceAgain(rules, MODEL, { checks: 'facts' });
        expect(facts.ok && facts.generation.checks).toEqual(BASE.checks);
    });

    it("gives the generator's conflicts when the recipe no longer fits the model", () => {
        // the scenario populates Shipment, which the newer model no longer declares
        const model = ordersPlus();
        const defs = model.modules![0].definitions!;
        defs.entities = (defs.entities as ConstructModel[]).filter(e => e.name !== 'Shipment');
        construct(model, 'Order').entities = [];
        const r = produceAgain(fresh(), model);
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.reason).toMatch(/the recipe no longer gives instances of this model/);
        expect(r.conflicts!.some(c => c.severity === 'error' && c.message.includes('Shipment') && /^SYN-E\d{3}$/.test(c.code))).toBe(true);
        for (const c of r.conflicts!) expect(Object.keys(c)).toEqual(expect.arrayContaining(['code', 'severity', 'message', 'declarations']));
    });
});

// ---------------------------------------------------------------------------
// What a valid document holds, every patch function takes
// ---------------------------------------------------------------------------

/** Every slot path an individual holds, as a reader names them: members of values, the first element of each list and its members. */
function heldPaths(ind: Ind): { path: string; value: unknown }[] {
    const out: { path: string; value: unknown }[] = [];
    const isIndividual = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v) && typeof (v as Ind).$entity === 'string';
    const isRef = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v) && '$ref' in (v as object);
    const walk = (obj: Record<string, unknown>, prefix: string) => {
        for (const [k, v] of Object.entries(obj)) {
            if (k.startsWith('$')) continue;
            const path = `${prefix}${k}`;
            out.push({ path, value: v });
            if (Array.isArray(v) && v.length) {
                out.push({ path: `${path}[1]`, value: v[0] });
                if (v[0] && typeof v[0] === 'object' && !isIndividual(v[0]) && !isRef(v[0])) walk(v[0] as Record<string, unknown>, `${path}[1].`);
            } else if (v && typeof v === 'object' && !Array.isArray(v) && !isRef(v)) walk(v as Record<string, unknown>, `${path}.`);
        }
    };
    walk(ind as Record<string, unknown>, '');
    return out;
}

/** Each individual of a generation, owned ones included. */
function everyIndividual(g: Generation): Ind[] {
    const out: Ind[] = [];
    const visit = (i: Ind) => {
        out.push(i);
        for (const [k, v] of Object.entries(i)) if (!k.startsWith('$') && Array.isArray(v)) for (const x of v) if (x && typeof x === 'object' && typeof (x as Ind).$entity === 'string') visit(x as Ind);
    };
    (g.individuals ?? []).forEach(visit);
    return out;
}

/** What a reader of a valid document must be able to describe and keep: every path described, every reference fitting. */
function coverage(model: DomainModel | DomainIndex, g: Generation) {
    const index = model instanceof DomainIndex ? model : new DomainIndex(model);
    const undescribed: string[] = [];
    const unfit: string[] = [];
    let paths = 0;
    let references = 0;
    for (const ind of everyIndividual(g)) {
        for (const { path, value } of heldPaths(ind)) {
            paths++;
            const desc = describePath(index, ind.$entity, path, ind as Record<string, unknown>);
            if (!desc) {
                undescribed.push(`${ind.$entity}.${path}`);
                continue;
            }
            if (desc.kind === 'reference' && !desc.editedBy) {
                references++;
                const why = fits({ ...desc, path }, value);
                if (why) unfit.push(`${ind.$entity}.${path}: ${why}`);
            }
        }
    }
    return { paths, references, undescribed: [...new Set(undescribed)], unfit };
}

const fixtureModel = (name: string) => JSON.parse(readFileSync(resolve(root, `test/fixtures/domains/${name}.domain.json`), 'utf8')) as DomainModel;

describe('a patch never refuses what a valid document holds', () => {
    it('every slot path of every generation synthy writes is described, every reference fits', () => {
        const names = ['all-constructs', 'business-loan', 'driver-management', 'geolocation-routing', 'orders', 'payment', 'retail-media', 'ride-management', 'rider-management', 'url-shortener'];
        for (const name of names) {
            const m = fixtureModel(name);
            const g = toGeneration(generate(m, starterScenario(m, { until: new Date(Date.UTC(2026, 0, 1)) })), m, { createdAt: CREATED });
            const c = coverage(m, g);
            expect(c.undescribed, name).toEqual([]);
            expect(c.unfit, name).toEqual([]);
            expect(c.paths, name).toBeGreaterThan(100);
        }
        const c = coverage(MODEL, BASE);
        expect(c.undescribed).toEqual([]);
        expect(c.unfit).toEqual([]);
    });

    // the properties a hand-written story needs, checked on the orders example's generation; a client's story is
    // checked beside its model, in the private app repository
    describe("on the orders example's generation", () => {
        const model = JSON.parse(readFileSync(resolve(root, 'examples/orders/orders.domain.json'), 'utf8')) as DomainModel;
        const index = new DomainIndex(model);
        const story = toGeneration(generate(model, parseScenario(JSON.parse(readFileSync(resolve(root, 'examples/orders/orders.synth.json'), 'utf8')))), model, { createdAt: CREATED });

        it('describes every slot path of every instance, every reference fits', () => {
            const c = coverage(index, story);
            expect(c.undescribed).toEqual([]);
            expect(c.unfit).toEqual([]);
            expect(c.paths).toBeGreaterThan(300);
            expect(c.references).toBeGreaterThan(10);
        });

        it('a relink the document already holds applies again, for every reference of every class', () => {
            const seen = new Set<string>();
            for (const ind of everyIndividual(story)) {
                for (const d of describeSlots(index, ind.$entity, ind as Record<string, unknown>)) {
                    if (d.kind !== 'reference' || !(d.edit ?? []).includes('relink') || seen.has(`${ind.$entity}.${d.path}`) || ind[d.name] === undefined) continue;
                    seen.add(`${ind.$entity}.${d.path}`);
                    const r = applyPatch(story, index, { op: 'relink', target: { $ref: ind.$entity, id: ind.$id }, path: d.path, value: ind[d.name], at: AT });
                    expect(r.ok, `${ind.$entity}.${d.path}: ${r.ok ? '' : r.reason}`).toBe(true);
                }
            }
            expect(seen.size).toBeGreaterThan(2);
        });

        it('deleting an instance others reference reports each reference as dangling, not as a broken rule', () => {
            const product = story.individuals!.find(i => i.$entity === 'Product' && everyIndividual(story).some(x => x.$entity === 'OrderLine' && (x.product as GenerationRef | undefined)?.id === i.$id))!;
            const r = applyPatch(story, index, { op: 'remove', target: { $ref: 'Product', id: product.$id }, at: AT });
            expect(r.ok, r.ok ? '' : r.reason).toBe(true);
            if (!r.ok) return;
            const holders = everyIndividual(story).filter(x => x.$entity === 'OrderLine' && (x.product as GenerationRef | undefined)?.id === product.$id);
            expect(r.dangling.length).toBe(holders.length);
            for (const d of r.dangling) expect(d.to).toMatchObject({ $ref: 'Product', id: product.$id });
        });

        it('a plausible new individual of every class it holds: its add applies and breaks no rule', () => {
            const firsts = new Map<string, { ind: Ind; owner?: Ind }>();
            const visit = (i: Ind, owner?: Ind) => {
                if (!firsts.has(i.$entity)) firsts.set(i.$entity, { ind: i, ...(owner ? { owner } : {}) });
                for (const [k, v] of Object.entries(i)) if (!k.startsWith('$') && Array.isArray(v)) for (const x of v) if (x && typeof x === 'object' && '$entity' in x) visit(x as Ind, i);
            };
            story.individuals!.forEach(i => visit(i));
            for (const [cls, { owner }] of firsts) {
                const p = proposeIndividual(story, index, cls, owner ? { owner: { $ref: owner.$entity, id: owner.$id } } : {});
                expect(p.ok, `${cls}: ${p.ok ? '' : p.reason}`).toBe(true);
                if (!p.ok) continue;
                const r = applyPatch(story, index, { ...p.patch, at: AT });
                expect(r.ok, `${cls}: ${r.ok ? '' : r.reason}`).toBe(true);
                if (!r.ok) continue;
                // an agreement needs other instances: a new order has no payment yet
                const broken = r.generation.checks!.filter(c => !c.holds && c.about.$ref === cls && c.about.id === p.individual.$id && c.source?.kind !== 'agreement').map(checkKey);
                expect(broken, cls).toEqual([]);
            }
            expect(firsts.size).toBeGreaterThanOrEqual(4);
        });
    });
});

describe('proposeIndividual: a plausible new individual for an add', () => {
    it('for every class: a fresh identity, its required slots drawn, the initial state, required references only; the add applies and breaks no rule', () => {
        const g = fresh();
        for (const cls of ['Customer', 'Product', 'Order', 'Payment', 'Shipment']) {
            const owner = cls === 'Shipment' ? ref(of(g, 'Order')[0]) : undefined;
            const p = proposeIndividual(g, MODEL, cls, owner ? { owner } : {});
            expect(p.ok, p.ok ? '' : p.reason).toBe(true);
            if (!p.ok) continue;
            const ind = p.individual;
            expect(everyIndividual(g).some(i => i.$entity === cls && i.$id === ind.$id)).toBe(false);
            const r = apply(g, p.patch);
            expect(r.ok, r.ok ? '' : r.reason).toBe(true);
            const after = (r as { generation: Generation }).generation;
            const broken = after.checks!.filter(c => !c.holds && c.about.$ref === cls && c.about.id === ind.$id).map(checkKey);
            // an agreement needs other instances: a new order has no payment yet
            expect(broken, cls).toEqual(cls === 'Order' ? ['agreement EveryOrderPaid'] : []);
            if (owner) expect(p.patch).toMatchObject({ op: 'add', target: owner, path: 'shipment' });
            else expect(p.patch).toMatchObject({ op: 'add', target: { $ref: cls, id: ind.$id } });
        }
        // an add brings an individual that holds every slot its class declares, a value or null, and so do its values
        const holdsEvery = (ind: Ind) => {
            for (const d of describeSlots(MODEL, ind.$entity)) {
                if (d.identity || d.name.startsWith('$')) continue;
                expect(ind, `${ind.$entity}.${d.name}`).toHaveProperty([d.name]);
                const v = ind[d.name];
                const values = d.kind === 'value' && v ? [v] : d.owned?.of === 'value' && Array.isArray(v) ? v : [];
                for (const x of values) for (const m of (d.members ?? d.owned!.element!.members ?? [])) expect(x as Record<string, unknown>, `${ind.$entity}.${d.name}.${m.name}`).toHaveProperty([m.name]);
                if (d.owned?.of === 'entity' && Array.isArray(v)) (v as Ind[]).forEach(holdsEvery);
            }
        };
        for (const cls of ['Customer', 'Product', 'Order', 'Payment']) holdsEvery((proposeIndividual(g, MODEL, cls) as { individual: Ind }).individual);
        holdsEvery((proposeIndividual(g, MODEL, 'Shipment', { owner: ref(of(g, 'Order')[0]) }) as { individual: Ind }).individual);
        const order = proposeIndividual(g, MODEL, 'Order') as { individual: Ind };
        // the start of its machine; optional slots null; the one reference the model requires, to an instance the generation holds
        expect(order.individual.status).toBe('draft');
        expect(order.individual.confirmedAt).toBeNull();
        expect(of(g, 'Customer').map(c => c.$id)).toContain((order.individual.customer as GenerationRef).id);
        // the lines the model requires (1..N), their totals made consistent, the order's total their sum (the scenario's rollup)
        const lines = order.individual.lines as { quantity: number; productPrice: { amount: number }; total: { amount: number } }[];
        expect(lines.length).toBeGreaterThanOrEqual(1);
        for (const l of lines) expect(l.total.amount).toBeCloseTo(l.productPrice.amount * l.quantity, 2);
        expect(money(order.individual.totalAmount).amount).toBeCloseTo(lines.reduce((t, l) => t + l.total.amount, 0), 2);
        // a payment copies its order's total through the reference (paymentMatchesOrder)
        const pay = proposeIndividual(g, MODEL, 'Payment') as { individual: Ind };
        const its = of(g, 'Order').find(o => o.$id === (pay.individual.order as GenerationRef).id)!;
        expect(pay.individual.amount).toEqual(its.totalAmount);
    });

    it('is the same for the same seed, and refuses what it cannot place', () => {
        const g = fresh();
        expect(proposeIndividual(g, MODEL, 'Customer', { seed: 7 })).toEqual(proposeIndividual(g, MODEL, 'Customer', { seed: 7 }));
        expect(proposeIndividual(g, MODEL, 'Customer', { seed: 7 })).not.toEqual(proposeIndividual(g, MODEL, 'Customer', { seed: 8 }));
        expect(proposeIndividual(g, MODEL, 'Shipment')).toEqual({ ok: false, reason: expect.stringMatching(/child entity of Order: give the owner/) });
        expect(proposeIndividual(g, MODEL, 'Money')).toEqual({ ok: false, reason: 'the model declares no entity Money' });
    });
});

// ---------------------------------------------------------------------------
// Files: the CLI and the metamodels' validator
// ---------------------------------------------------------------------------

const cli = resolve(root, 'dist/cli.js');
const validator = resolve(root, '../metamodels/src/langium/specy-domain/out/cli/specy.js');
const run = (bin: string, ...args: string[]) => {
    const r = spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
    return { code: r.status, out: r.stdout, err: r.stderr };
};

describe('documents written after edits', () => {
    let tmp: string;
    const written: string[] = [];
    const write = (name: string, g: Generation) => {
        const file = join(tmp, `${name}.generation.json`);
        writeFileSync(file, JSON.stringify(g, null, 2) + '\n');
        written.push(file);
        return file;
    };
    beforeAll(() => {
        tmp = mkdtempSync(join(tmpdir(), 'synthy-edits-'));
    });
    afterAll(() => {
        rmSync(tmp, { recursive: true, force: true });
    });

    const modelFile = () => {
        const file = join(tmp, 'orders-plus.domain.json');
        if (!existsSync(file)) writeFileSync(file, JSON.stringify(MODEL));
        return file;
    };
    const edited = () => {
        let g = fresh();
        for (const [, make] of APPLY) {
            const r = apply(g, make(g));
            if (r.ok) g = r.generation;
        }
        return g;
    };

    it.skipIf(!existsSync(cli))('synthesis generation --from: produced again from a generation file, the patches replayed; --individuals none stores the recipe', () => {
        const g = { ...edited(), model: { ...BASE.model, file: relative(tmp, modelFile()) } };
        const from = write('edited', g);
        const out = join(tmp, 'again.generation.json');
        // the model named by model.file, relative to the generation file
        const r = run(cli, 'generation', '--from', from, '--out', out, '--created-at', CREATED);
        expect(r.code, r.err).toBe(0);
        expect(r.err).toMatch(/produced again from .*: \d+ patch\(es\) applied, 0 skipped/);
        const again = JSON.parse(readFileSync(out, 'utf8')) as Generation;
        written.push(out);
        expect(again.individuals).toEqual(g.individuals);
        expect(again.log).toEqual(g.log);
        expect(again.patches).toEqual(g.patches);
        // the model given on the command line, a newer one: the patches it no longer takes are skipped
        const changed = join(tmp, 'changed.domain.json');
        writeFileSync(changed, JSON.stringify(changedModel()));
        const out2 = join(tmp, 'changed.generation.json');
        const r2 = run(cli, 'generation', changed, '--from', from, '--out', out2, '--created-at', CREATED, '--json');
        expect(r2.code, r2.err).toBe(0);
        expect(JSON.parse(r2.out)).toMatchObject({ command: 'generation', ok: true, from, skipped: expect.any(Array) });
        written.push(out2);
        // --individuals none: the recipe form
        const out3 = join(tmp, 'recipe.generation.json');
        const r3 = run(cli, 'generation', '--from', from, '--out', out3, '--individuals', 'none', '--created-at', CREATED);
        expect(r3.code, r3.err).toBe(0);
        const recipe = JSON.parse(readFileSync(out3, 'utf8')) as Generation;
        written.push(out3);
        expect(recipe.individuals).toBeUndefined();
        expect(recipe.log).toBeUndefined();
        expect(recipe.patches).toEqual(g.patches);
        // and the recipe form produced again
        const out4 = join(tmp, 'from-recipe.generation.json');
        const r4 = run(cli, 'generation', modelFile(), '--from', out3, '--out', out4, '--created-at', CREATED);
        expect(r4.code, r4.err).toBe(0);
        expect((JSON.parse(readFileSync(out4, 'utf8')) as Generation).individuals).toEqual(g.individuals);
        written.push(out4);
        // a fork cannot be produced again: an input error
        const fork = write('fork', { ...g, parent: { name: 'teaching', step: 3 } });
        const r5 = run(cli, 'generation', modelFile(), '--from', fork, '--out', join(tmp, 'never.json'));
        expect(r5.code).toBe(2);
        expect(r5.err).toMatch(/cannot be produced again: it is a fork of teaching/);
        written.pop();
    });

    it.skipIf(!existsSync(validator))('every document written after edits passes the metamodels validator (GEN-*)', () => {
        let g = fresh();
        write('base', g);
        for (const [name, make] of APPLY) {
            const r = apply(g, make(g));
            if (!r.ok) continue;
            g = r.generation;
            write(`after-${name.replace(/[^a-z]+/g, '-')}`, g);
        }
        const u = undoLastPatch(g, MODEL);
        if (u.ok) write('undone', u.generation);
        const rf = toRecipeForm(g);
        if (rf.ok) write('recipe', rf.generation);
        const changed = produceAgain(g, changedModel());
        if (changed.ok) write('replayed-on-changed-model', changed.generation);
        // a collection held in part: $count grows with an add, goes with a whole list set; and a duplicate
        const counted = fresh();
        const co = of(counted, 'Order')[0];
        co.$count = { shipment: shipments(co).length + 4, lines: (co.lines as unknown[]).length + 2 };
        write('counted', counted);
        let c1 = applied(counted, APPLY.find(x => x[0] === 'add an owned individual')![1](counted));
        write('counted-add', c1);
        c1 = applied(c1, { op: 'set', target: ref(co), path: 'lines', value: [(co.lines as unknown[])[0]] });
        write('counted-set', c1);
        const dup = duplicatePatch(c1, ref(of(c1, 'Order')[1]));
        if (dup.ok) write('duplicated', applied(c1, dup.patch));
        const proposed = proposeIndividual(c1, MODEL, 'Order');
        if (proposed.ok) write('proposed', applied(c1, proposed.patch));
        const garden = resolve(root, '../metamodels/src/langium/specy-domain/test/fixtures/garden.generation.json');
        if (existsSync(garden)) written.push(garden);
        const failures = written.map(f => ({ f, r: run(validator, 'validate', f) })).filter(x => x.r.code !== 0);
        expect(failures.map(x => `${x.f}: ${x.r.out}${x.r.err}`)).toEqual([]);
        expect(written.length).toBeGreaterThan(APPLY.length);
    });
});

// ---------------------------------------------------------------------------
// The generator gaps the evaluator exposed
// ---------------------------------------------------------------------------

describe('generator: what a card shows ✗ on is a rule the data was made to break, or a warning says why', () => {
    it('a state invariant on a field the lifecycle owns: the walk that never set it leaves it null, and the repair reads it so', () => {
        // a cancelled order was never confirmed when it was cancelled from draft: confirmedAt (set by "Confirm an order
        // after payment") stays null, so the invariant asks requiredDeliveryBy to be absent
        const model = ordersDomain();
        const order = construct(model, 'Order');
        order.stateMachines![0].states!.find(s => s.name === 'cancelled')!.invariants = [
            { name: 'noPromiseUnconfirmed', expression: { left: { kind: 'isDefined', path: 'confirmedAt' }, op: 'or', right: { kind: 'isNotDefined', path: 'requiredDeliveryBy' } }, enforcement: 'rejection' },
        ];
        const scenario = parseScenario(JSON.parse(readFileSync(resolve(root, 'examples/orders/orders.synth.json'), 'utf8')));
        const gen = toGeneration(generate(model, scenario), model, { createdAt: CREATED });
        const cancelled = of(gen, 'Order').filter(o => o.status === 'cancelled' && o.confirmedAt === null);
        expect(cancelled.length).toBeGreaterThan(10);
        expect(cancelled.every(o => o.requiredDeliveryBy === null)).toBe(true);
        // elsewhere the field keeps its draws
        expect(of(gen, 'Order').some(o => o.requiredDeliveryBy !== null)).toBe(true);
        const failing = evaluateChecks(gen, model).checks.filter(c => !c.holds && c.source?.name === 'Order.cancelled.noPromiseUnconfirmed');
        expect(failing).toEqual([]);
    });

    it('invariants of a value type held as a field: derived under a condition, a quotient within its bounds, an order between two members', () => {
        const fixture = (name: string) => JSON.parse(readFileSync(resolve(root, `test/fixtures/domains/${name}.domain.json`), 'utf8')) as DomainModel;
        const dm = fixture('driver-management');
        const gen = toGeneration(generate(dm, starterScenario(dm, { until: new Date(Date.UTC(2026, 0, 1)) })), dm, { createdAt: CREATED });
        const ratings = of(gen, 'Driver').map(d => d.averageRating as { value: number; totalRatings: number; ratingSum: number } | null).filter(Boolean) as { value: number; totalRatings: number; ratingSum: number }[];
        expect(ratings.length).toBeGreaterThan(50);
        for (const a of ratings) {
            // written with six decimals, the quotient equals what it was computed from (within half a millionth)
            if (a.totalRatings > 0) expect(Math.abs(a.value - a.ratingSum / a.totalRatings)).toBeLessThanOrEqual(5e-7);
            expect(a.value).toBeGreaterThanOrEqual(1);
            expect(a.value).toBeLessThanOrEqual(5);
        }
        // the averages spread over the range rather than pile on its ends
        expect(new Set(ratings.map(a => Math.round(a.value))).size).toBeGreaterThanOrEqual(4);
        const inspections = of(gen, 'Vehicle').map(v => v.inspection as { inspectedAt: string; expiresAt: string } | null).filter(Boolean) as { inspectedAt: string; expiresAt: string }[];
        expect(inspections.length).toBeGreaterThan(20);
        for (const i of inspections) expect(Date.parse(i.expiresAt)).toBeGreaterThan(Date.parse(i.inspectedAt));
        const rm = fixture('retail-media');
        const rgen = toGeneration(generate(rm, starterScenario(rm, { until: new Date(Date.UTC(2026, 0, 1)) })), rm, { createdAt: CREATED });
        const flights = rgen.individuals!.flatMap(i => ['flight'].map(k => i[k] as { startDate: string; endDate: string } | null | undefined)).filter(Boolean) as { startDate: string; endDate: string }[];
        expect(flights.length).toBeGreaterThan(20);
        for (const f of flights) expect(f.startDate <= f.endDate).toBe(true);
    });

    it('an invariant of a value type the generator cannot make hold is said (SYN-W012), not left silent', () => {
        const model = ordersDomain();
        const address = construct(model, 'Address');
        address.invariants = [...(address.invariants ?? []), { name: 'neverHolds', expression: { left: { path: 'zipCode' }, op: '!=', right: { path: 'zipCode' } }, enforcement: 'rejection' }];
        const ds = generate(model, parseScenario(JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8'))));
        const w = ds.warnings.find(x => x.code === 'SYN-W012' && x.message.includes('Address.neverHolds'));
        expect(w, JSON.stringify(ds.warnings.map(x => x.message))).toBeDefined();
        expect(w!.message).toMatch(/Invariants of value types the generator could not make hold on every value: Address\.neverHolds \(zipCode != zipCode; false on \d+ values of [A-Za-z., ]+\)/);
        expect(w!.declarations).toEqual(['Address.invariants.neverHolds']);
        // the generation carries the warning that explains the ✗ its checks show
        const gen = toGeneration(ds, model, { createdAt: CREATED, checks: 'rules' });
        expect(gen.warnings!.some(x => x.code === 'SYN-W012' && x.message.includes('Address.neverHolds'))).toBe(true);
        expect(gen.checks!.some(c => !c.holds && c.source?.name === 'Address.neverHolds')).toBe(true);
        // an alert-level one is the data's to break: no warning
        address.invariants[address.invariants.length - 1].enforcement = 'alert';
        const ds2 = generate(model, parseScenario(JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8'))));
        expect(ds2.warnings.some(x => x.message.includes('Address.neverHolds'))).toBe(false);
    });
});

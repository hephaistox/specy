/**
 * Every machine of an entity (docs/OPERATION_SEMANTICS.md R4.3, R4.8): the walk of the first machine carries the others
 * along, each step taking its transition in every machine its operation takes part in, and so does a command a
 * reaction issues. A path another machine refuses is no walk; what is not walked is said (SYN-W022). Checked on
 * variants of the orders example, against the interpreter's replay and the certificate.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { check } from '../src/check/index.js';
import { generate } from '../src/engine/generate.js';
import { toGeneration } from '../src/emit/generation.js';
import { checkProbes, replay } from '../src/interpreter/index.js';
import { certify } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import type { SqlEngine } from '../src/verify/sql-engine.js';
import type { DomainModel } from '../src/domain/model.js';
import { ordersDomain, ordersScenario } from './helpers.js';

type Row = Record<string, unknown>;
type Definitions = { enums: unknown[]; aggregates: { fields: unknown[]; stateMachines: unknown[] }[] };

/** The orders example's Order with a second machine over a field of its own. */
function withMachine(enumName: string, field: string, machine: { name: string; states: string[]; transitions: [string, string, string][] }, fieldDefault?: string): DomainModel {
    const d = ordersDomain();
    const m = (d as unknown as { modules: { definitions: Definitions }[] }).modules[0].definitions;
    m.enums.push({ kind: 'enum', name: enumName, values: machine.states.map(name => ({ name })) });
    m.aggregates[0].fields.push({ name: field, type: enumName, ...(fieldDefault ? { constraints: [`default(${fieldDefault})`] } : {}) });
    m.aggregates[0].stateMachines.push({
        name: machine.name,
        states: machine.states.map(name => ({ name, kind: 'state' })),
        transitions: machine.transitions.map(([from, to, on]) => ({ from, to, on })),
    });
    return d;
}

const fulfilment = () =>
    withMachine(
        'FulfilmentStatus',
        'fulfilment',
        {
            name: 'Fulfilment',
            states: ['pending', 'packed', 'handedOver'],
            transitions: [
                ['[*]', 'pending', 'Place a new order'],
                ['pending', 'packed', 'Ship a confirmed order'],
                ['packed', 'handedOver', 'Deliver a shipped order'],
            ],
        },
        'pending',
    );

const table = (ds: { tables: { name: string; rows: Row[] }[] }, name: string) => ds.tables.find(t => t.name === name)!.rows;

// each case generates the orders example and replays its whole log (about 30 s alone): a timeout of five minutes,
// so that a loaded machine slows it without failing it
describe('every machine of an entity', { timeout: 300_000 }, () => {
    let engine: SqlEngine;
    beforeAll(async () => {
        engine = await createNodeEngine();
    });
    afterAll(async () => {
        await engine.close();
    });

    it('takes a shared operation in both machines: one step, two transitions, both state fields, as the interpreter does', async () => {
        const d = fulfilment();
        expect(check(d, ordersScenario()).conflicts.filter(c => c.code === 'SYN-W022')).toEqual([]);
        const ds = generate(d, ordersScenario());
        // the second state field follows the first: an order is packed once shipped, handed over once delivered
        const allowed: Record<string, string> = { draft: 'pending', confirmed: 'pending', cancelled: 'pending', shipped: 'packed', delivered: 'handedOver' };
        for (const o of table(ds, 'Order')) expect(`${String(o.status)}/${String(o.fulfilment)}`).toBe(`${String(o.status)}/${allowed[String(o.status)]}`);
        expect(new Set(table(ds, 'synthy_transitions').filter(t => t.entity === 'Order').map(t => t.machine))).toEqual(new Set(['OrderLifecycle', 'Fulfilment']));
        const g = toGeneration(ds, d, { createdAt: '2026-01-01T00:00:00Z' });
        const ship = g.log!.find(s => s.operation === 'Ship a confirmed order')!;
        expect(ship.transition).toBeUndefined();
        expect(ship.transitions).toEqual([
            { machine: 'OrderLifecycle', from: 'confirmed', to: 'shipped' },
            { machine: 'Fulfilment', from: 'pending', to: 'packed' },
        ]);
        expect(ship.changes!.map(c => `${c.path}: ${String(c.from)} → ${String(c.to)}`)).toEqual(expect.arrayContaining(['status: confirmed → shipped', 'fulfilment: pending → packed']));
        expect((replay(d, g).messages ?? []).map(m => m.message)).toEqual([]);
        expect((checkProbes(d, g).messages ?? []).map(m => m.message)).toEqual([]);
        const cert = await certify(ds, engine);
        expect(cert.hard.filter(r => !r.passed).map(r => r.description)).toEqual([]);
    }, 300_000);

    it('moves a second machine by the command a reaction issues on the row', () => {
        const d = withMachine('NoticeStatus', 'notice', {
            name: 'Notice',
            states: ['quiet', 'notified'],
            transitions: [
                ['[*]', 'quiet', 'Place a new order'],
                ['quiet', 'notified', 'Notify customer when order is confirmed'],
            ],
        });
        expect(check(d, ordersScenario()).conflicts.filter(c => c.code === 'SYN-W022')).toEqual([]);
        const ds = generate(d, ordersScenario());
        const notified = new Set(table(ds, 'synthy_commands').filter(c => c.name === 'NotifyOrderConfirmation').map(c => c.about_id));
        expect(notified.size).toBeGreaterThan(0);
        for (const o of table(ds, 'Order')) expect(o.notice).toBe(notified.has(String(o.id)) ? 'notified' : 'quiet');
        const g = toGeneration(ds, d, { createdAt: '2026-01-01T00:00:00Z' });
        const step = g.log!.find(s => s.command?.name === 'NotifyOrderConfirmation')!;
        expect(step.transition).toEqual({ machine: 'Notice', from: 'quiet', to: 'notified' });
        expect(step.changes!.map(c => `${c.path}: ${String(c.from)} → ${String(c.to)}`)).toEqual(['notice: quiet → notified']);
        expect((replay(d, g).messages ?? []).map(m => m.message)).toEqual([]);
    }, 300_000);

    it('walks no path a second machine refuses, and says why a state is then unreachable', () => {
        // shipping needs the customer notified, which only the delivery notification does: never before shipping
        const d = withMachine('NoticeStatus', 'notice', {
            name: 'Notice',
            states: ['quiet', 'notified'],
            transitions: [
                ['[*]', 'quiet', 'Place a new order'],
                ['quiet', 'notified', 'Notify customer of delivery'],
                ['notified', 'notified', 'Ship a confirmed order'],
            ],
        });
        const r = check(d, ordersScenario());
        expect(r.ok).toBe(false);
        expect(r.conflicts.filter(c => c.code === 'SYN-E017').map(c => c.message).join('\n')).toMatch(/no walk reaches shipped: "Ship a confirmed order" takes part in Notice, which has no transition on it from quiet: the interpreter refuses that step \(R4\.8\)/);
    });

    it('says which operations of a second machine are not walked, and the states they alone reach', () => {
        const d = withMachine('ArchiveStatus', 'archive', {
            name: 'Archive',
            states: ['live', 'archived'],
            transitions: [
                ['[*]', 'live', 'Place a new order'],
                ['live', 'archived', 'Archive an order'],
            ],
        });
        expect(check(d, ordersScenario()).conflicts.filter(c => c.code === 'SYN-W022').map(c => c.message)).toEqual([
            'Order.Archive is walked along OrderLifecycle, by the operations they share, those reactions issue and its own without a precondition; its own operation "Archive an order" (it names no operation) is not walked, so archived is never reached.',
        ]);
    });

    // an operation of the order's own, archiving it: no precondition, no reaction issues it
    const withArchiving = (transitions: [string, string, string][], states: string[]) => {
        const d = withMachine('ArchiveStatus', 'archive', { name: 'Archive', states, transitions }) as unknown as { modules: { definitions: Defs & { aggregates: { operations: unknown[] }[] } }[] };
        const defs = d.modules[0].definitions;
        defs.aggregates[0].operations.push({ name: 'Archive an order', on: 'ArchiveOrder', trigger: { command: 'ArchiveOrder' }, safety: 'unsafe', detail: [] });
        defs.aggregates[0].operations.push({ name: 'Ready an order', on: 'ReadyOrder', trigger: { command: 'ReadyOrder' }, safety: 'unsafe', detail: [] });
        defs.commands.push({ kind: 'command', name: 'ArchiveOrder', identity: { name: 'commandId', type: 'uuid' }, fields: [{ name: 'orderId', type: 'uuid' }] });
        defs.commands.push({ kind: 'command', name: 'ReadyOrder', identity: { name: 'commandId', type: 'uuid' }, fields: [{ name: 'orderId', type: 'uuid' }] });
        return d as unknown as DomainModel;
    };

    it("walks a second machine's own operations: after the row's steps, and before a shared step that needs them", () => {
        // shipping needs the order ready, which only its own "Ready an order" makes it; archiving is its own too
        const d = withArchiving(
            [
                ['[*]', 'live', 'Place a new order'],
                ['live', 'ready', 'Ready an order'],
                ['ready', 'shipping', 'Ship a confirmed order'],
                ['shipping', 'archived', 'Archive an order'],
                ['live', 'archived', 'Archive an order'],
            ],
            ['live', 'ready', 'shipping', 'archived'],
        );
        const r = check(d, ordersScenario());
        expect(r.ok).toBe(true);
        expect(r.conflicts.filter(c => c.code === 'SYN-W022')).toEqual([]);
        const ds = generate(d, ordersScenario());
        expect(ds.warnings.filter(w => w.code === 'SYN-W022')).toEqual([]);
        const g = toGeneration(ds, d, { createdAt: '2026-01-01T00:00:00Z' });
        const log = g.log!;
        // every shipment follows a "Ready an order" on that order, a step of the second machine only
        const ships = log.filter(s => s.operation === 'Ship a confirmed order');
        expect(ships.length).toBeGreaterThan(0);
        for (const s of ships) {
            const ready = log.find(x => x.operation === 'Ready an order' && x.about?.id === s.about?.id);
            expect(ready && ready.step < s.step, `order ${String(s.about?.id)}`).toBe(true);
            expect(ready!.transition).toEqual({ machine: 'Archive', from: 'live', to: 'ready' });
        }
        // and some orders are archived after their last step, from either state
        expect(log.some(s => s.operation === 'Archive an order')).toBe(true);
        const archived = new Set(log.filter(s => s.operation === 'Archive an order').map(s => s.about!.id));
        for (const o of g.individuals!.filter(i => i.$entity === 'Order')) expect(o.archive === 'archived', String(o.$id)).toBe(archived.has(o.$id));
        expect((replay(d, g).messages ?? []).map(m => m.message)).toEqual([]);
        expect((checkProbes(d, g).messages ?? []).map(m => m.message)).toEqual([]);
    }, 300_000);

    it('says when a command a reaction issues finds a second machine with no transition for it', () => {
        // the confirmation notice is only possible once the delivery one was sent: the reaction comes too early
        const d = withMachine('NoticeStatus', 'notice', {
            name: 'Notice',
            states: ['quiet', 'notified'],
            transitions: [
                ['[*]', 'quiet', 'Place a new order'],
                ['quiet', 'notified', 'Notify customer of delivery'],
                ['notified', 'notified', 'Notify customer when order is confirmed'],
            ],
        });
        const ds = generate(d, ordersScenario());
        const said = ds.warnings.filter(w => w.code === 'SYN-W022').map(w => w.message);
        expect(said).toHaveLength(1);
        const n = Number(/(\d+) steps? the log holds/.exec(said[0])![1]);
        expect(n).toBeGreaterThan(0);
        // exactly the steps the interpreter refuses on replay
        const g = toGeneration(ds, d, { createdAt: '2026-01-01T00:00:00Z' });
        expect(replay(d, g).messages ?? []).toHaveLength(n);
    }, 300_000);
});

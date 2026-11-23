/**
 * Joint walks: a precondition or a reaction that joins two rows is made to
 * hold on the generated data, refused at check time when a declared figure
 * makes it impossible, and certified by a question that fails when the data
 * breaks it.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check } from '../src/check/index.js';
import { generate } from '../src/engine/generate.js';
import { certify } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import type { SqlEngine } from '../src/verify/sql-engine.js';
import type { Dataset } from '../src/emit/dataset.js';
import type { DomainModel } from '../src/domain/model.js';
import type { MixOutcome, ShareOutcome } from '../src/scenario/model.js';
import { starterScenario } from '../src/scenario/starter.js';
import { Stn } from '../src/engine/stn.js';
import { interleavings } from '../src/engine/joint.js';
import { parseCron, occurrences } from '../src/engine/cron.js';
import { addCalendar } from '../src/core/expr.js';
import { checkProbes, replay } from '../src/interpreter/index.js';
import { toGeneration } from '../src/emit/generation.js';
import { parseScenario } from '../src/scenario/load.js';
import { ordersDomain, ordersScenario, clone, cloneDataset } from './helpers.js';

type Row = Record<string, unknown>;
const table = (ds: Dataset, name: string) => ds.tables.find(t => t.name === name)!.rows as Row[];
const fixture = (name: string) => JSON.parse(readFileSync(resolve(import.meta.dirname, `fixtures/domains/${name}.domain.json`), 'utf8')) as DomainModel;
const starter = (d: DomainModel) => starterScenario(d, { until: new Date(Date.UTC(2025, 6, 1)) });

/** The state a row was in strictly before `at`, from the transition log. */
function stateAt(ds: Dataset, entity: string, id: unknown, at: Date): string | undefined {
    let state: string | undefined;
    let last = -Infinity;
    for (const t of table(ds, 'synthy_transitions')) {
        if (t.entity !== entity || t.entity_id !== String(id)) continue;
        const ms = (t.at as Date).getTime();
        if (ms < at.getTime() && ms > last) {
            last = ms;
            state = String(t.to_state);
        }
    }
    return state;
}

describe('the temporal network', () => {
    it('places every step inside its window, in order, with the declared gaps', () => {
        const stn = new Stn(3);
        stn.within(1, 100, 100);
        stn.within(2, 101, 200);
        stn.within(3, 150, 400);
        stn.between(1, 2, 5, Infinity);
        stn.between(2, 3, 1, 30);
        expect(stn.solve()).toBe(true);
        const t = stn.place((k, lo, hi) => (lo + hi) / 2);
        expect(t[0]).toBe(100);
        expect(t[1] - t[0]).toBeGreaterThanOrEqual(5);
        expect(t[2] - t[1]).toBeGreaterThanOrEqual(1);
        expect(t[2] - t[1]).toBeLessThanOrEqual(30);
        expect(t[2]).toBeGreaterThanOrEqual(150);
    });

    it('detects contradictions', () => {
        const stn = new Stn(2);
        stn.within(1, 100, 100);
        stn.within(2, 0, 150);
        stn.between(1, 2, 60, Infinity);
        expect(stn.solve()).toBe(false);
    });

    it('enumerates interleavings of child steps among parent steps', () => {
        expect(interleavings(2, 3, 1)).toHaveLength(6);
        expect(interleavings(3, 0, 0)).toEqual([[0, 0, 0]]);
        expect(interleavings(4, 20, 1, 100)).toBeUndefined();
    });

    it('reads five-field cron schedules', () => {
        const jan = [new Date(Date.UTC(2025, 0, 1)), new Date(Date.UTC(2025, 1, 1))] as const;
        expect(occurrences(parseCron('0 0 * * MON')!, ...jan)).toHaveLength(4);
        expect(occurrences(parseCron('0 */6 * * *')!, ...jan)).toHaveLength(124);
        expect(parseCron('0 0 * *')).toBeUndefined();
    });
});

describe('orders: a payment walked against its order', () => {
    let engine: SqlEngine;
    let ds: Dataset;
    beforeAll(async () => {
        engine = await createNodeEngine();
        ds = generate(ordersDomain(), ordersScenario());
    });
    afterAll(async () => {
        await engine.close();
    });

    it('raises no SYN-W007: every cross-entity precondition of the example is enforced', () => {
        expect(ds.warnings.map(w => w.code)).not.toContain('SYN-W007');
    });

    it('gives every confirmed or shipped order a payment captured before, and refunds only payments of cancelled orders', () => {
        const pays = new Map(table(ds, 'Payment').map(p => [String(p.order_id), p]));
        for (const t of table(ds, 'synthy_transitions')) {
            if (t.entity === 'Order' && (t.on_label === 'Confirm an order after payment' || t.on_label === 'Ship a confirmed order')) {
                expect(stateAt(ds, 'Payment', pays.get(String(t.entity_id))!.id, t.at as Date)).toBe('captured');
            }
            if (t.entity === 'Payment' && t.on_label === 'Refund a captured payment') {
                const pay = table(ds, 'Payment').find(p => String(p.id) === t.entity_id)!;
                expect(stateAt(ds, 'Order', pay.order_id, t.at as Date)).toBe('cancelled');
            }
        }
        const orders = new Map(table(ds, 'Order').map(o => [String(o.id), o]));
        for (const p of table(ds, 'Payment')) {
            const o = orders.get(String(p.order_id))!;
            if (['confirmed', 'shipped', 'delivered'].includes(String(o.status))) expect(p.status).toBe('captured');
            if (p.status === 'refunded') expect(o.status).toBe('cancelled');
        }
    });

    it('places orders only for customers the precondition allows', () => {
        const active = new Set(table(ds, 'Customer').filter(c => c.status === 'active').map(c => String(c.id)));
        expect(table(ds, 'Order').every(o => active.has(String(o.customer_id)))).toBe(true);
    });

    it('records PaymentFailed as the cause of a failure and cancels the draft order within the latency', () => {
        const events = table(ds, 'synthy_events');
        const commands = table(ds, 'synthy_commands');
        const failed = events.filter(e => e.name === 'PaymentFailed');
        expect(failed.length).toBeGreaterThan(0);
        const byCause = new Map(commands.filter(c => c.caused_by).map(c => [`${c.caused_by}|${c.name}`, c]));
        for (const e of failed) {
            const handled = byCause.get(`${e.id}|HandlePaymentFailure`);
            expect(handled, 'the failure itself').toBeDefined();
            const pay = table(ds, 'Payment').find(p => String(p.id) === e.about_id)!;
            const orderState = stateAt(ds, 'Order', pay.order_id, new Date((e.at as Date).getTime() + 1));
            if (orderState === 'draft' || orderState === 'confirmed') {
                const cancel = byCause.get(`${e.id}|CancelAfterPaymentFailure`);
                expect(cancel, `order ${pay.order_id} cancelled after ${e.id}`).toBeDefined();
                expect((cancel!.at as Date).getTime() - (e.at as Date).getTime()).toBeLessThanOrEqual(60_000);
            }
        }
        expect(commands.filter(c => c.name === 'CancelAfterPaymentFailure').every(c => c.caused_by)).toBe(true);
        expect(commands.filter(c => c.name === 'NotifyOrderConfirmation').length).toBe(commands.filter(c => c.name === 'ConfirmOrder').length);
    });

    it('certifies, and every precondition question fails on data that breaks it', async () => {
        const cert = await certify(ds, engine);
        expect(cert.hard.filter(r => !r.passed).map(r => r.description)).toEqual([]);
        expect(cert.hard.filter(r => /held when it fired/.test(r.description))).toHaveLength(6);

        const broken = cloneDataset(ds);
        const tr = table(broken, 'synthy_transitions');
        const confirm = tr.find(r => r.entity === 'Order' && r.on_label === 'Confirm an order after payment')!;
        const pay = table(broken, 'Payment').find(p => String(p.order_id) === confirm.entity_id)!;
        // the payment captured after the order is confirmed (paymentMustBeCaptured), and created only once the order
        // has left draft (orderMustBeDraft, which "Process payment for an order" requires as it creates it, M1)
        // (whole seconds: the tables keep instants to the second)
        tr.find(r => r.entity === 'Payment' && r.entity_id === String(pay.id) && r.to_state === 'captured')!.at = new Date((confirm.at as Date).getTime() + 3000);
        tr.find(r => r.entity === 'Payment' && r.entity_id === String(pay.id) && r.from_state === '[*]')!.at = new Date((confirm.at as Date).getTime() + 2000);
        table(broken, 'Customer').find(c => c.id === table(broken, 'Order')[0].customer_id)!.status = 'closed';
        const bad = await certify(broken, engine);
        const failed = bad.hard.filter(r => !r.passed).map(r => r.description);
        expect(failed.some(d => d.includes('paymentMustBeCaptured'))).toBe(true);
        expect(failed.some(d => d.includes('orderMustBeDraft'))).toBe(true);
        expect(failed.some(d => d.includes('customerMustBeActive'))).toBe(true);
    });
});

describe('declared figures the coupling makes impossible', () => {
    const withPaymentMix = (values: Record<string, number>) => {
        const s = clone(ordersScenario());
        s.outcomes!.push({ kind: 'mix', machine: 'Payment', values } as MixOutcome);
        return s;
    };

    it('refuses a payment mix that refunds more payments than there are cancelled orders (SYN-E017)', () => {
        const r = check(ordersDomain(), withPaymentMix({ captured: 0.8, refunded: 0.15, pending: 0.05 }));
        expect(r.ok).toBe(false);
        const c = r.conflicts.find(x => x.code === 'SYN-E017')!;
        expect(c.message).toContain('refunded (15%) only under an Order that ends cancelled (10%)');
    });

    it('meets a feasible payment mix exactly', () => {
        const ds = generate(ordersDomain(), withPaymentMix({ captured: 0.9, refunded: 0.05, pending: 0.03, failed: 0.02 }));
        const counts: Record<string, number> = {};
        for (const p of table(ds, 'Payment')) counts[String(p.status)] = (counts[String(p.status)] ?? 0) + 1;
        expect(counts).toEqual({ captured: 1080, refunded: 60, pending: 36, failed: 24 });
    });

    it('refuses a declared state no walk can reach once preconditions are read (SYN-E017)', () => {
        const d = ordersDomain();
        const json = JSON.stringify(d).replace('"right":{"path":"captured"}', '"right":{"path":"failed"}');
        const r = check(JSON.parse(json) as DomainModel, ordersScenario());
        expect(r.ok).toBe(false);
        const msg = r.conflicts.filter(x => x.code === 'SYN-E017').map(x => x.message).join('\n');
        expect(msg).toMatch(/Order\.OrderLifecycle: no walk reaches (confirmed|shipped|delivered)/);
    });

    it('lets a share respect the customers orders need', () => {
        const s = clone(ordersScenario());
        s.outcomes!.push({ kind: 'share', dimension: 'Customer.status', values: { active: 0.5, suspended: 0.3, closed: 0.2 } } as ShareOutcome);
        const ds = generate(ordersDomain(), s);
        const status = new Map(table(ds, 'Customer').map(c => [String(c.id), c.status]));
        expect(table(ds, 'Customer').filter(c => c.status === 'active')).toHaveLength(100);
        expect(table(ds, 'Order').every(o => status.get(String(o.customer_id)) === 'active')).toBe(true);
    });
});

describe("a parent's precondition on its children's drawn fields (childPin)", () => {
    // shipping requires every line of the order to hold at most five units, and one at least to be a single unit
    const variant = (pre: unknown) => {
        const d = ordersDomain() as unknown as { modules: { definitions: { aggregates: { operations: { name: string; detail: unknown[] }[] }[] } }[] };
        d.modules[0].definitions.aggregates[0].operations.find(o => o.name === 'Ship a confirmed order')!.detail.unshift({ kind: 'precondition', name: 'smallLines', exprs: [pre] });
        return d as unknown as DomainModel;
    };
    const every = { kind: 'every', variable: 'l', collection: { path: 'orderLines' }, body: { left: { path: 'l.quantity' }, op: '<=', right: { kind: 'number', value: '5' } } };
    const exists = { kind: 'exists', variable: 'l', collection: { path: 'orderLines' }, predicate: { left: { path: 'l.quantity' }, op: '=', right: { kind: 'number', value: '1' } } };
    let engine: SqlEngine;
    beforeAll(async () => {
        engine = await createNodeEngine();
    });
    afterAll(async () => {
        await engine.close();
    });

    it('is enforced on every child, or on one for exists, announced nowhere, and certified', async () => {
        for (const [pre, quantifier] of [[every, 'every'], [exists, 'exists']] as const) {
            const d = variant(pre);
            const r = check(d, ordersScenario());
            expect(r.conflicts.filter(c => c.code === 'SYN-W007').map(c => c.message).join('\n'), quantifier).not.toMatch(/smallLines/);
            const ds = generate(d, ordersScenario());
            const lines = table(ds, 'OrderLine');
            const fk = Object.keys(lines[0]).find(k => /order/i.test(k) && k !== 'id')!;
            const shipped = new Set(table(ds, 'synthy_transitions').filter(t => t.entity === 'Order' && t.on_label === 'Ship a confirmed order').map(t => String(t.entity_id)));
            expect(shipped.size).toBeGreaterThan(0);
            for (const id of shipped) {
                const mine = lines.filter(l => String(l[fk]) === id).map(l => Number(l.quantity));
                if (quantifier === 'every') expect(mine.every(q => q <= 5), `order ${id}: ${mine}`).toBe(true);
                else expect(mine.some(q => q === 1), `order ${id}: ${mine}`).toBe(true);
            }
            // the orders that never shipped keep lines drawn as before
            expect(lines.some(l => !shipped.has(String(l[fk])) && Number(l.quantity) > 5)).toBe(true);
            const cert = await certify(ds, engine);
            expect(cert.hard.filter(x => !x.passed).map(x => x.description)).toEqual([]);
            expect(cert.hard.some(x => x.description.includes('smallLines held when it fired'))).toBe(true);
        }
    }, 240_000);
});

describe('a precondition on the targets of a list of references (links)', () => {
    // an order lists favourite products; shipping requires them all well rated, or one at five
    const variant = (pre: unknown) => {
        const d = ordersDomain() as unknown as { modules: { definitions: { aggregates: { references: unknown[]; operations: { name: string; detail: unknown[] }[] }[] } }[] };
        const order = d.modules[0].definitions.aggregates[0];
        order.references.push({ name: 'favourites', target: 'Product', cardinality: '0..N' });
        order.operations.find(o => o.name === 'Ship a confirmed order')!.detail.unshift({ kind: 'precondition', name: 'wellRated', exprs: [pre] });
        return d as unknown as DomainModel;
    };
    const every = { kind: 'every', variable: 'p', collection: { path: 'favourites' }, body: { left: { path: 'p.rating' }, op: '>=', right: { kind: 'number', value: '4' } } };
    const exists = { kind: 'exists', variable: 'p', collection: { path: 'favourites' }, predicate: { left: { path: 'p.rating' }, op: '=', right: { kind: 'number', value: '5' } } };
    let engine: SqlEngine;
    beforeAll(async () => {
        engine = await createNodeEngine();
    });
    afterAll(async () => {
        await engine.close();
    });

    it('links only targets that satisfy it on the rows that walk the step, and certifies it', async () => {
        for (const [pre, quantifier] of [[every, 'every'], [exists, 'exists']] as const) {
            const d = variant(pre);
            expect(check(d, ordersScenario()).conflicts.filter(c => c.code === 'SYN-W007').map(c => c.message).join('\n'), quantifier).not.toMatch(/wellRated/);
            const ds = generate(d, ordersScenario());
            expect(ds.warnings.filter(w => /wellRated/.test(w.message))).toEqual([]);
            const rating = new Map(table(ds, 'Product').map(p => [String(p.id), Number(p.rating)]));
            const links = table(ds, 'Order__favourites');
            const shipped = new Set(table(ds, 'synthy_transitions').filter(t => t.entity === 'Order' && t.on_label === 'Ship a confirmed order').map(t => String(t.entity_id)));
            expect(shipped.size).toBeGreaterThan(0);
            for (const id of shipped) {
                const mine = links.filter(l => String(l.owner) === id).map(l => rating.get(String(l.target)));
                if (quantifier === 'every') expect(mine.every(r => r !== undefined && r >= 4), `order ${id}: ${mine}`).toBe(true);
                else expect(mine.some(r => r === 5), `order ${id}: ${mine}`).toBe(true);
            }
            // the orders that never shipped keep links drawn among every product
            expect(links.some(l => !shipped.has(String(l.owner)) && (rating.get(String(l.target)) ?? 0) < 4)).toBe(true);
            const cert = await certify(ds, engine);
            expect(cert.hard.filter(x => !x.passed).map(x => x.description)).toEqual([]);
            expect(cert.hard.some(x => x.description.includes('wellRated held when it fired'))).toBe(true);
        }
    }, 240_000);
});

describe("a precondition on the child a resolves binds (the latest, D7)", () => {
    it("pins it on every child of the rows that walk the step, so the latest holds it, and the replay agrees", () => {
        const suite = JSON.parse(readFileSync(resolve(import.meta.dirname, 'fixtures/operation-semantics/operation-semantics.conformance.json'), 'utf8')) as { models: Record<string, { parsed: DomainModel }> };
        const d = structuredClone(suite.models.claims.parsed);
        const scenario = parseScenario({
            $schema: 'https://specy.ai/schemas/synth-scenario/1.json',
            name: 'ClaimsQ1',
            options: { rejections: 8 },
            domain: 'claims.domain',
            seed: 11,
            horizon: { from: '2026-01-01', to: '2026-04-01' },
            asOf: '2026-04-01T00:00:00Z',
            populations: [
                { entity: 'Claim', count: 60 },
                { entity: 'Assessment', per: 'Claim', min: 1, max: 3 },
            ],
            outcomes: [{ kind: 'mix', machine: 'Claim.ClaimLifecycle', values: { open: 0.4, settled: 0.6 } }],
        });
        expect(check(d, scenario).conflicts.filter(c => c.code === 'SYN-W007')).toEqual([]);
        const ds = generate(d, scenario);
        const settled = new Set(table(ds, 'Claim').filter(c => c.status === 'settled').map(c => String(c.id)));
        expect(settled.size).toBeGreaterThan(0);
        const assessments = table(ds, 'Assessment');
        const fk = Object.keys(assessments[0]).find(k => /claim/i.test(k))!;
        expect(assessments.filter(a => settled.has(String(a[fk]))).every(a => a.verdict === 'approved')).toBe(true);
        expect(assessments.some(a => !settled.has(String(a[fk])) && a.verdict !== 'approved')).toBe(true);
        const g = toGeneration(ds, d, { createdAt: '2026-04-01T00:00:00Z' });
        expect((replay(d, g).messages ?? []).map(m => m.message)).toEqual([]);
        // and its probes break the latest assessment of an open claim: the interpreter refuses every one
        const probes = g.log!.filter(st => st.probe && st.operation === 'Settle a claim');
        expect(probes.length).toBeGreaterThan(0);
        expect((checkProbes(d, g).messages ?? []).map(m => m.message)).toEqual([]);
    });
});

describe('reactions and deadlines on one row', () => {
    it('cancels a ride for rider no-show exactly when its boarding deadline passes, never before', () => {
        const d = fixture('ride-management');
        const ds = generate(d, starter(d));
        const events = new Map(table(ds, 'synthy_events').map(e => [e.id, e]));
        const noShows = table(ds, 'synthy_commands').filter(c => c.name === 'CancelRideRiderNoShow');
        expect(noShows.length).toBeGreaterThan(0);
        for (const c of noShows) {
            const deadline = events.get(c.caused_by)!;
            expect(deadline.name).toBe('RiderBoardingDeadlineElapsed');
            const arrived = events.get(deadline.caused_by)!;
            expect(arrived.name).toBe('DriverArrived');
            expect((deadline.at as Date).getTime() - (arrived.at as Date).getTime()).toBe(300_000);
        }
        // a ride that started did so before its deadline
        for (const t of table(ds, 'synthy_transitions').filter(t => t.entity === 'Ride' && t.on_label === 'Start ride')) {
            const arrival = table(ds, 'synthy_transitions').find(a => a.entity === 'Ride' && a.entity_id === t.entity_id && a.on_label === 'Driver arrives at pickup')!;
            expect((t.at as Date).getTime() - (arrival.at as Date).getTime()).toBeLessThan(300_000);
        }
    });

    it('places a calendar deadline on the calendar, as the interpreter does, and certifies it there', async () => {
        const engine = await createNodeEngine();
        try {
            for (const [amount, unit, nominalDays] of [['1', 'businessDay', 1], ['1', 'months', 30]] as const) {
                const d = fixture('payment');
                // the example's guard never holds when its countdown ends (the release refunds the payment): dropped, so it fires
                const v = (x: unknown): void => {
                    if (!x || typeof x !== 'object') return;
                    const o = x as Record<string, unknown>;
                    if (o.name === 'PreAuthReleaseDeadline') {
                        delete o.guard;
                        o.anchor = { ...(o.anchor as object), offset: { kind: 'duration', amount, unit } };
                    }
                    Object.values(o).forEach(v);
                };
                v(d);
                const ds = generate(d, starter(d));
                const events = new Map(table(ds, 'synthy_events').map(e => [e.id, e]));
                const deadlines = table(ds, 'synthy_events').filter(e => e.name === 'PreAuthReleaseDeadline');
                expect(deadlines.length).toBeGreaterThan(0);
                const gaps = deadlines.map(e => {
                    const released = (events.get(e.caused_by)!.at as Date).getTime();
                    expect((e.at as Date).getTime()).toBe(addCalendar(released, Number(amount), unit));
                    return ((e.at as Date).getTime() - released) / 86_400_000;
                });
                // a business day from a Saturday is the Monday; a month from a January is 31 days, from a February 28
                expect(gaps.some(g => g !== nominalDays)).toBe(true);
                const cert = await certify(ds, engine);
                expect(cert.hard.filter(r => !r.passed).map(r => r.description)).toEqual([]);
                expect(cert.hard.filter(r => r.description.startsWith(`PreAuthReleaseDeadline fires exactly ${amount} ${unit} after`))).toHaveLength(1);
                // placed at the nominal length instead, a deadline breaks the certificate
                const broken = cloneDataset(ds);
                const at = gaps.findIndex(g => g !== nominalDays);
                const moved = table(broken, 'synthy_events').find(e => e.id === deadlines[at].id)!;
                moved.at = new Date((events.get(moved.caused_by)!.at as Date).getTime() + nominalDays * 86_400_000);
                const bad = await certify(broken, engine);
                expect(bad.hard.filter(r => !r.passed).map(r => r.description)).toContain(`PreAuthReleaseDeadline fires exactly ${amount} ${unit} after the Payment step that starts its countdown`);
            }
        } finally {
            await engine.close();
        }
    }, 120_000);

    it('says when a calendar deadline would drive a transition the planner cannot force', () => {
        const d = fixture('ride-management');
        const v = (x: unknown): void => {
            if (!x || typeof x !== 'object') return;
            const o = x as Record<string, unknown>;
            if (o.name === 'RiderBoardingDeadlineElapsed') o.anchor = { ...(o.anchor as object), offset: { kind: 'duration', amount: '1', unit: 'businessDay' } };
            Object.values(o).forEach(v);
        };
        v(d);
        const ds = generate(d, starter(d));
        expect(ds.warnings.filter(w => w.code === 'SYN-W011').map(w => w.message).join('\n')).toMatch(/RiderBoardingDeadlineElapsed's offset is 1 businessDay, whose length depends on the day the countdown starts/);
        // the deadline still fires on the calendar; no cancellation is said to follow from it (a walk may take the
        // no-show transition as a step of its own)
        const events = new Map(table(ds, 'synthy_events').map(e => [e.id, e]));
        expect(table(ds, 'synthy_events').filter(e => e.name === 'RiderBoardingDeadlineElapsed').length).toBeGreaterThan(0);
        expect(table(ds, 'synthy_commands').filter(c => c.name === 'CancelRideRiderNoShow' && events.get(c.caused_by)?.name === 'RiderBoardingDeadlineElapsed')).toHaveLength(0);
    });

    it('provisions SSL within the latency after a domain is verified', () => {
        const d = fixture('url-shortener');
        const ds = generate(d, starter(d));
        const events = new Map(table(ds, 'synthy_events').map(e => [e.id, e]));
        const caused = table(ds, 'synthy_commands').filter(c => c.name === 'ProvisionSsl' && c.caused_by);
        expect(caused.length).toBeGreaterThan(0);
        for (const c of caused) expect(events.get(c.caused_by)!.name).toBe('DomainVerified');
    });

    it('pins the field a walked precondition reads: riders who add a payment method have a verified phone', () => {
        const d = fixture('rider-management');
        const ds = generate(d, starter(d));
        const added = new Set(table(ds, 'synthy_transitions').filter(t => t.entity === 'Rider' && t.on_label === 'Add payment method').map(t => t.entity_id));
        expect(added.size).toBeGreaterThan(0);
        for (const r of table(ds, 'Rider')) if (added.has(String(r.id))) expect(r.phoneVerified).toBe(true);
    });

    it('reports what it cannot carry out as SYN-W011', () => {
        const d = fixture('ride-management');
        const r = check(d, starter(d));
        expect(r.ok).toBe(true);
        const w = r.conflicts.find(c => c.code === 'SYN-W011')!;
        expect(w.message).toContain('estimatedDriverArrivalTime');
    });
});

/**
 * The model's rules evaluated on the individuals of a generation (`evaluateChecks`),
 * without a dataset: what the app's instance page shows ✓ or ✗ after a hand edit.
 *
 * 1. Every example domain's starter generation: no hard rule fails but the ones listed
 *    in KNOWN, each a gap of the generator named with its cause; what cannot be read is
 *    listed per domain in UNREADABLE.
 * 2. Hand edits on the orders teaching example (and a variant of the model that adds a
 *    state invariant, an `every` body, a sum derivation and an agreement): each edit
 *    breaks one rule of one kind, and exactly that check fails.
 * 3. `about` gives, for those instances, the checks of the full run.
 * 4. `toGeneration({ checks: 'rules' })` writes them; the default is unchanged.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { generate } from '../src/engine/generate.js';
import { parseScenario } from '../src/scenario/load.js';
import { starterScenario } from '../src/scenario/starter.js';
import { toGeneration, type Generation, type GenerationCheck, type GenerationIndividual, type GenerationRef } from '../src/emit/generation.js';
import { evaluateChecks } from '../src/rules/checks.js';
import { parseExpr } from '../src/domain/expr.js';
import { equals } from '../src/core/expr.js';
import { DomainIndex } from '../src/domain/index.js';
import type { ConstructModel, DomainModel } from '../src/domain/model.js';
import { ordersDomain } from './helpers.js';

const root = resolve(import.meta.dirname, '..');
const CREATED = '2026-11-10T09:00:00Z';
const fixture = (name: string) => JSON.parse(readFileSync(resolve(root, `test/fixtures/domains/${name}.domain.json`), 'utf8')) as DomainModel;
const starterGeneration = (d: DomainModel) => toGeneration(generate(d, starterScenario(d, { until: new Date(Date.UTC(2026, 0, 1)) })), d, { createdAt: CREATED });
const keyOf = (c: Pick<GenerationCheck, 'source'>) => `${c.source!.kind} ${c.source!.name}`;
/** An advisory rule: an agreement, an alert-level invariant; the others gate. */
const advisory = (c: GenerationCheck) => c.source!.kind === 'agreement' || c.enforcement === 'alert';
const failing = (checks: GenerationCheck[], opts: { all?: boolean } = {}) => [...new Set(checks.filter(c => !c.holds && (opts.all || !advisory(c))).map(keyOf))].sort();
const required = (...slots: string[]) => slots.map(s => `constraint ${s} required`);

/**
 * The hard rules a starter generation breaks, by domain: the generator's gaps, each with its cause.
 * A rule that starts failing elsewhere, or stops failing here, fails the test.
 */
const KNOWN: Record<string, { failing: string[]; why: string }> = {
    'business-loan': { failing: required('CollectionEscalation.loanId'), why: 'a deferred back-reference through an inferred key: the escalations no loan points at keep loanId null (ROADMAP backlog)' },
    payment: {
        failing: required(
            'DriverBalance.availableBalance', 'DriverBalance.instantPayoutsTodayAmount', 'DriverBalance.pendingBalance', 'DriverBalance.totalEarnings', 'DriverBalance.totalPayouts',
            'FareBreakdown.baseFare', 'FareBreakdown.distanceCharge', 'FareBreakdown.fees', 'FareBreakdown.promotionDiscount', 'FareBreakdown.surgeCharge', 'FareBreakdown.timeCharge', 'FareBreakdown.tolls', 'FareBreakdown.total',
            'Payment.committedFare', 'Payment.refundedAmount', 'Receipt.originalTotal', 'Receipt.refundAmount', 'RefundRequest.requestedAmount', 'RiderAccount.outstandingDebt',
        ),
        why: '`Amount` is declared in another file (the shared kernel): the generator writes null (ROADMAP backlog)',
    },
    'retail-media': {
        failing: ['invariant JournalEntry.balanced'],
        why: 'JournalEntry.balanced (a sum over the lines) is checked, not enforced (SYN-W012)',
    },
    'ride-management': {
        failing: required('FareEstimate.amount', 'FareEstimate.distance', 'FareEstimate.duration', 'FinalFare.actualDistance', 'FinalFare.actualDuration', 'FinalFare.amount'),
        why: '`Amount`, `Distance`, `Duration` are declared in another file: the generator writes null (ROADMAP backlog)',
    },
    'url-shortener': {
        failing: required(
            'ApiClient.publisherId', 'Bookmark.publisherId', 'Bookmark.shortLinkId', 'Click.shortLinkId', 'ConsumerSafetyReport.shortLinkId', 'CustomDomain.publisherId', 'Folder.publisherId',
            'LinkAnalytics.publisherId', 'LinkAnalytics.shortLinkId', 'SharedCollection.createdBy', 'SharedCollection.workspaceId', 'SharedLink.contributorId', 'SharedLink.sharedCollectionId',
            'SharedLink.shortLinkId', 'ShortLink.publisherId', 'Workspace.createdBy', 'WorkspaceInvitation.invitedBy', 'WorkspaceInvitation.workspaceId', 'WorkspaceMember.publisherId', 'WorkspaceMember.workspaceId',
        ),
        why: '`PublisherId`, `ShortLinkId`, `WorkspaceId` are declared in no file (the model uses them without declaring them, as metamodels/examples/url-shortener does): a field of an undeclared type, the generator writes null',
    },
};

/**
 * The advisory rules (agreements, alert-level invariants) a starter generation breaks, by domain, and why: they
 * gate nothing, but a reading that moves shows here.
 */
const ADVISORY: Record<string, { failing: string[]; why: string }> = {
    'business-loan': { failing: ['invariant Collateral.ltvThresholdRule'], why: 'an alert: drawn LTV ratios above their threshold are what it alerts on' },
    // driver-management's verifiedHasNoOpenAppeal holds: the walk follows `appeal = null` (a null literal since parser 2.1.0)
    'ride-management': { failing: ['agreement RideRequestRideConsistency'], why: 'count(RideRequest.matched) = count(Ride.rideRequestId): the starter does not make one ride per matched request' },
    'url-shortener': {
        failing: ['agreement AnalyticsClickConsistency', 'agreement BookmarkLinkConsistency', 'agreement LinkSafetyConsistency'],
        // moved with the ruling of 2026-11-10: they held as unknown before
        why: '`exists … where` reads as SQL: the starter writes the ShortLinkId references null (an undeclared type), so no analytics, bookmark or scan carries the link, as the certificate already says',
    },
};

/** What each domain's starter generation leaves unreadable, and why (the reasons are in the result's `reason`). */
const UNREADABLE: Record<string, string[]> = {
    'all-constructs': ['agreement StockMatchesOrders'], // compares a sum with every product's price: a list with a single value
    'business-loan': [
        // collections of value types the generator does not store (json columns)
        'constraint Collateral.allocations required', 'constraint CollectionEscalation.chainConfiguration required', 'constraint CreditAnalysis.financialRatios required',
        'constraint Loan.contractHistory required', 'constraint LoanApplication.checklist required', 'constraint ProductConfiguration.checklist required', 'constraint Schedule.installments required',
        'invariant ProductConfiguration.productConfigurationMustBeValid',
    ],
    // collections of values the starter does not generate (a program's content links, a session's cohort and
    // attendances, scores and ratings): the rules that read them are not decided
    trainings: [
        'constraint LearnerEvaluation.skillScores required', 'constraint Program.contentLinks required', 'constraint SatisfactionSurvey.ratings required',
        'constraint Session.attendances required', 'constraint Session.cohort required', 'constraint Session.progress required', 'constraint Session.trainerAssignments required',
        'invariant EvaluationDesBesoins.submittedCarriesAnswers', 'invariant Session.done.cohortFrozen', 'invariant Session.done.hasAtLeastOneTrainer',
        'invariant Session.enrollmentWithinCapacity', 'invariant Session.planned.capacityRespected',
    ],
    payment: [
        'constraint RiderAccount.paymentMethods required',
        // read members of `Amount`, declared in another file
        'invariant DriverBalance.balanceNonNegative', 'invariant DriverBalance.earningsConsistency', 'invariant FareBreakdown.componentsSumToTotal', 'invariant FareBreakdown.currenciesAligned',
        'invariant Payment.refundDoesNotExceedCapture', 'invariant RiderAccount.debtNonNegative',
    ],
    'ride-management': ['constraint Ride.tripSharingLinks required'],
    'rider-management': ['constraint Rider.paymentMethods required', 'constraint Rider.savedAddresses required', 'invariant Rider.readyToRideRequiresVerifiedPhoneAndPayment'],
    'url-shortener': [
        'agreement GdprRightToErasure', // quantifies over PublisherDeletionRequests, which names no participant
        'constraint Bookmark.tags required', 'constraint LinkAnalytics.channelBreakdown required',
        'invariant Slug.slugMaxLength', // `value.length`: the language counts with size()
        // a bare name is never a text: `clickContext not contains PII` and `channelBreakdown not contains PII` name no PII,
        // `retentionPeriod >= 24 months` no retentionPeriod (they read "PII" and "retentionPeriod" as texts before, and held)
        'invariant Click.AggregateAnalyticsNoPii', 'invariant LinkAnalytics.NoPiiInAnalytics', 'invariant LinkAnalytics.AnalyticsRetention',
    ],
};

describe("a rule that reads through a reference is enforced by the choice of the reference's target", () => {
    // since M3 an order line references its product: `every line in lines { line.product.available = true }` is
    // read, and the generator draws each line's product among the available ones (seed 42 is the one the pane met)
    for (const seed of [42, 7]) {
        it(`orders, seed ${seed}: productMustBeAvailable is decided on every order, and holds`, () => {
            const d = fixture('orders');
            const g = toGeneration(generate(d, starterScenario(d, { seed, until: new Date(Date.UTC(2026, 0, 1)) })), d, { createdAt: CREATED });
            const r = evaluateChecks(g, d);
            const rule = r.checks.filter(c => c.source?.name === 'Order.productMustBeAvailable');
            // an `every` rule of the order is written about the order, narrowed to each line it reads
            const lines = g.individuals!.filter(i => i.$entity === 'Order').reduce((n, o) => n + ((o.lines as unknown[] | undefined)?.length ?? 0), 0);
            expect(lines).toBeGreaterThan(0);
            expect(rule.length).toBe(lines);
            expect(rule.every(c => /^lines\[\d+\]$/.test(c.path ?? ''))).toBe(true);
            expect(rule.filter(c => !c.holds)).toEqual([]);
            expect(r.checks.filter(c => !c.holds && c.enforcement === 'rejection')).toEqual([]);
        });
    }
});

describe('every example domain: a starter generation fits its model', () => {
    const names = readdirSync(resolve(root, 'test/fixtures/domains')).filter(f => f.endsWith('.domain.json')).map(f => f.replace(/\.domain\.json$/, '')).sort();
    for (const name of names) {
        it(name, () => {
            const domain = fixture(name);
            const gen = starterGeneration(domain);
            const r = evaluateChecks(gen, domain);
            expect(r.checks.length).toBe(name === 'shared' ? 0 : r.checks.length || -1);
            expect(failing(r.checks), KNOWN[name]?.why).toEqual([...(KNOWN[name]?.failing ?? [])].sort());
            expect(failing(r.checks.filter(advisory), { all: true }), ADVISORY[name]?.why).toEqual([...(ADVISORY[name]?.failing ?? [])].sort());
            expect([...new Set(r.unreadable.map(u => `${u.source.kind} ${u.source.name}`))].sort(), JSON.stringify(r.unreadable.map(u => `${u.rule}: ${u.reason}`))).toEqual([...(UNREADABLE[name] ?? [])].sort());
            // a full dataset holds every instance its references name: none is left undecided for pointing beyond it
            expect(r.unreadable.filter(u => u.source.name?.endsWith('names an instance')).reduce((n, u) => n + (u.instances ?? 0), 0)).toBe(0);
            for (const c of r.checks) {
                expect([...c.label].length, c.label).toBeLessThanOrEqual(26);
                expect(c.detail).toBeTruthy();
                // an enforcement on what gates (constraints, preconditions, invariants), none on an agreement or a derivation
                if (c.source!.kind === 'agreement' || c.source!.kind === 'derivation') expect(c.enforcement, keyOf(c)).toBeUndefined();
                else expect(['rejection', 'compensation', 'alert'], keyOf(c)).toContain(c.enforcement);
            }
        });
    }
});

// ---------------------------------------------------------------------------
// Hand edits
// ---------------------------------------------------------------------------

function entity(model: DomainModel, name: string): ConstructModel {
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
    return hit!;
}

/** The orders model with one rule more of each kind the edits below break. */
function ordersPlus(): DomainModel {
    const model = ordersDomain();
    const order = entity(model, 'Order');
    order.invariants = [
        ...(order.invariants ?? []),
        { name: 'linesUnderAHundred', expression: { kind: 'every', variable: 'line', collection: 'lines', body: { left: { path: 'line.quantity' }, op: '<=', right: { kind: 'number', value: '100' } } }, enforcement: 'rejection' },
        { name: 'totalIsSumOfLines', expression: { left: { path: 'totalAmount' }, op: '=', right: { kind: 'call', path: { path: 'sum' }, args: { args: [{ path: 'lines.total' }] } } }, enforcement: 'rejection' },
    ];
    const delivered = order.stateMachines![0].states!.find(s => s.name === 'delivered')!;
    delivered.invariants = [{ name: 'deliveredHasInstant', expression: { kind: 'isDefined', path: 'deliveredAt' }, enforcement: 'rejection' }];
    const mod = (model.modules ?? [])[0];
    mod.definitions!.agreements = [
        ...(mod.definitions!.agreements ?? []),
        {
            kind: 'agreement',
            name: 'EveryOrderPaid',
            participants: ['Order', 'Payment'],
            predicate: { kind: 'every', variable: 'order', collection: 'Orders', body: { kind: 'exists', variable: 'p', collection: 'Payments', predicate: { left: { path: 'p.order' }, op: '=', right: { path: 'order' } } } },
        },
    ];
    return model;
}

describe('a hand edit breaks exactly the rule it breaks', () => {
    const model = ordersPlus();
    const teaching = parseScenario(JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8')));
    const base = toGeneration(generate(model, teaching), model, { createdAt: CREATED });
    const fresh = () => JSON.parse(JSON.stringify(base)) as Generation;
    const of = (gen: Generation, e: string) => gen.individuals!.filter(i => i.$entity === e);
    const ref = (i: GenerationIndividual): GenerationRef => ({ $ref: i.$entity, id: i.$id });
    const orderOf = (gen: Generation, p: GenerationIndividual) => of(gen, 'Order').find(o => o.$id === (p.order as GenerationRef).id)!;
    const paymentOf = (gen: Generation, o: GenerationIndividual) => of(gen, 'Payment').find(p => (p.order as GenerationRef).id === o.$id)!;
    const money = (x: unknown) => x as { amount: number; currency: string };
    const lines = (o: GenerationIndividual) => o.lines as { quantity: number; productPrice: { amount: number }; total: { amount: number } }[];
    const run = (gen: Generation) => evaluateChecks(gen, model);

    it('holds everywhere before the edit, the added rules included', () => {
        const r = run(base);
        expect(failing(r.checks, { all: true })).toEqual([]);
        for (const k of ['invariant Order.linesUnderAHundred', 'invariant Order.totalIsSumOfLines', 'invariant Order.delivered.deliveredHasInstant', 'agreement EveryOrderPaid']) expect(r.checks.some(c => keyOf(c) === k), k).toBe(true);
        // the orders example after M3: a line's product is a reference, so productMustBeAvailable is read
        expect(r.unreadable.map(u => u.source.name)).toEqual([]);
    });

    const cases: [string, (gen: Generation) => void, string[]][] = [
        ['required', g => (of(g, 'Customer')[0].name = null), ['constraint Customer.name required']],
        ['a bound', g => (of(g, 'Product')[0].stockQuantity = -1), ['constraint Product.stockQuantity min(0)']],
        ['a length', g => (of(g, 'Customer')[0].name = 'x'.repeat(101)), ['constraint Customer.name minLength(1) maxLength(100)']],
        ['a pattern', g => ((of(g, 'Customer')[0].email as { value: string }).value = 'nobody'), ['constraint EmailAddress.value pattern(^[^@]+@[^@]+\\.[^@]+$)']],
        ['an enum member', g => (of(g, 'Payment')[0].method = 'cheque'), ['constraint Payment.method : PaymentMethod']],
        ['unique', g => (of(g, 'Customer')[1].email = JSON.parse(JSON.stringify(of(g, 'Customer')[0].email))), ['constraint Customer.email unique']],
        [
            'a row invariant',
            g => {
                // a bank transfer under 50: bankTransferMinimum
                const p = of(g, 'Payment').find(x => money(orderOf(g, x).totalAmount).amount < 50)!;
                p.method = 'bankTransfer';
            },
            ['invariant Payment.bankTransferMinimum'],
        ],
        ['a state invariant', g => (of(g, 'Order').find(o => o.status === 'delivered')!.deliveredAt = null), ['invariant Order.delivered.deliveredHasInstant']],
        [
            'an every body',
            g => {
                // 150 of the first line, its total, the order's and the payment's kept consistent: only the quantity rule breaks
                const o = of(g, 'Order')[0];
                const l = lines(o)[0];
                const delta = l.productPrice.amount * 150 - l.total.amount;
                l.quantity = 150;
                l.total.amount = Number((l.productPrice.amount * 150).toFixed(2));
                money(o.totalAmount).amount = Number((money(o.totalAmount).amount + delta).toFixed(2));
                money(paymentOf(g, o).amount).amount = money(o.totalAmount).amount;
            },
            ['invariant Order.linesUnderAHundred'],
        ],
        [
            'a value type invariant (a product)',
            g => {
                const o = of(g, 'Order')[0];
                lines(o)[0].total.amount += 1;
                money(o.totalAmount).amount = Number((money(o.totalAmount).amount + 1).toFixed(2));
                money(paymentOf(g, o).amount).amount = money(o.totalAmount).amount;
            },
            ['invariant OrderLine.lineTotalConsistency'],
        ],
        [
            'a derivation (a sum over the owned lines)',
            g => {
                const o = of(g, 'Order')[0];
                money(o.totalAmount).amount = Number((money(o.totalAmount).amount + 1).toFixed(2));
                money(paymentOf(g, o).amount).amount = money(o.totalAmount).amount;
            },
            ['invariant Order.totalIsSumOfLines'],
        ],
        ['an equality through a reference', g => (money(of(g, 'Payment')[0].amount).amount += 1), ['invariant Payment.paymentMatchesOrder']],
        [
            'an agreement',
            g => {
                const p = of(g, 'Payment')[0];
                g.individuals = g.individuals!.filter(i => i !== p);
            },
            ['agreement EveryOrderPaid'],
        ],
    ];

    for (const [kind, edit, expected] of cases) {
        it(kind, () => {
            const gen = fresh();
            edit(gen);
            const r = run(gen);
            expect(failing(r.checks, { all: true })).toEqual(expected);
        });
    }

    it('a reference pointing beyond the generation is not decided: no check, an unreadable entry counted by instance (rule 2)', () => {
        const gen = fresh();
        const o = of(gen, 'Order')[0];
        o.customer = { $ref: 'Customer', id: '00000000-0000-4000-8000-000000000000' };
        const r = run(gen);
        expect(failing(r.checks, { all: true })).toEqual([]);
        expect(r.checks.some(c => keyOf(c) === 'constraint Order.customer : Customer 1..1 names an instance' && c.about.id === o.$id)).toBe(false);
        expect(r.unreadable.filter(u => u.source.name === 'Order.customer : Customer 1..1 names an instance')).toEqual([
            expect.objectContaining({ entity: 'Order', instances: 1, cause: 'beyond', slot: 'customer', about: [ref(o)], reason: expect.stringMatching(/does not hold \(rule 2\): not decided/) }),
        ]);
        // the other orders' references still name an instance
        expect(r.checks.filter(c => keyOf(c) === 'constraint Order.customer : Customer 1..1 names an instance').length).toBe(of(gen, 'Order').length - 1);
    });

    it('names where the broken rule sits: the instance and the slot; an owned child entity is an instance of its own', () => {
        const gen = fresh();
        const o = of(gen, 'Order')[0];
        lines(o)[0].quantity = 0;
        const line = (o.lines as GenerationIndividual[])[0];
        const broken = run(gen).checks.filter(c => !c.holds);
        // after M3 a line is a child entity of the order: its checks are about it, by its identity
        const bound = broken.find(c => keyOf(c) === 'constraint OrderLine.quantity min(1) max(1000)')!;
        expect(bound).toMatchObject({ about: ref(line), path: 'quantity', label: 'quantity in 1..1000', detail: 'quantity = 0; min(1) max(1000)' });
        const positive = broken.find(c => keyOf(c) === 'invariant OrderLine.positiveQuantity')!;
        expect(positive).toMatchObject({ about: ref(line), label: 'quantity > 0' });
        expect(positive.detail).toContain('rejection');
    });

    it('reads an unknown invariant as holding, and says so', () => {
        const gen = fresh();
        // deliveryOnTime (alert): if estimatedDelivery is defined { estimatedDelivery > today() }; a null estimate leaves it unknown
        const o = of(gen, 'Order')[0];
        o.estimatedDelivery = null;
        const c = run(gen).checks.find(x => keyOf(x) === 'invariant Order.deliveryOnTime' && x.about.id === o.$id)!;
        expect(c.holds).toBe(true);
        const gen2 = fresh();
        of(gen2, 'Order')[0].totalAmount = null;
        const t = run(gen2).checks.find(x => keyOf(x) === 'invariant Order.orderTotalPositive' && x.about.id === o.$id)!;
        expect(t.holds).toBe(true);
        expect(t.detail).toContain('unknown');
    });

    it('cannot decide a rule on a slot the generation leaves out, and says which', () => {
        const gen = fresh();
        delete (of(gen, 'Payment')[0] as Record<string, unknown>).method;
        const r = run(gen);
        expect(r.checks.some(c => c.about.id === of(gen, 'Payment')[0].$id && c.source!.name === 'Payment.bankTransferMinimum')).toBe(false);
        expect(r.unreadable).toContainEqual(expect.objectContaining({ source: { kind: 'invariant', name: 'Payment.bankTransferMinimum' }, instances: 1, cause: 'not-held', slot: 'method', about: [ref(of(gen, 'Payment')[0])], reason: 'the generation holds no method for some Payment' }));
    });

    it('an instance known only by identity is no subject of the rules; a rule that reads one is not decided, as partial', () => {
        const gen = fresh();
        const [first, second] = of(gen, 'Customer');
        // the first customer is only named: no rule is about it, and an order's rule that reads it says why
        for (const k of Object.keys(first)) if (!k.startsWith('$')) delete (first as Record<string, unknown>)[k];
        first.$partial = true;
        // an order's rule that reads its customer's name
        const m = ordersDomain();
        const order = entity(m, 'Order');
        order.invariants = [...(order.invariants ?? []), { name: 'customerNamed', expression: { left: { path: 'customer.name' }, op: '!=', right: { kind: 'string', value: '' } }, enforcement: 'rejection' }];
        const r = evaluateChecks(gen, m);
        expect(r.checks.some(c => c.about.id === first.$id)).toBe(false);
        expect(r.unreadable.some(u => u.about?.some(a => a.id === first.$id))).toBe(false);
        expect(r.checks.some(c => c.about.id === second.$id)).toBe(true);
        const theirs = of(gen, 'Order').filter(o => (o.customer as GenerationRef | null)?.id === first.$id);
        expect(theirs.length).toBeGreaterThan(0);
        expect(r.unreadable.find(u => u.source.name === 'Order.customerNamed')).toMatchObject({ cause: 'partial', slot: 'name', instances: theirs.length, about: theirs.map(ref), reason: expect.stringMatching(/known only by identity/) });
    });

});

// ---------------------------------------------------------------------------
// About, now, and the writer's option
// ---------------------------------------------------------------------------

describe('options', () => {
    it('about: the checks of the full run, for those instances only, and fast', () => {
        const domain = fixture('retail-media');
        const gen = starterGeneration(domain);
        const full = evaluateChecks(gen, domain);
        const entry = gen.individuals!.find(i => i.$entity === 'JournalEntry')!;
        const campaign = gen.individuals!.find(i => i.$entity === 'Campaign')!;
        const account = gen.individuals!.find(i => i.$entity === 'Account')!;
        const item = (campaign.lineItems as GenerationIndividual[])[0];
        const about: GenerationRef[] = [entry, campaign, account, item].map(i => ({ $ref: i.$entity, id: i.$id, ...(i.$context ? { $context: i.$context } : {}) }));
        const t0 = performance.now();
        const some = evaluateChecks(gen, domain, { about });
        const ms = performance.now() - t0;
        const wanted = new Set(about.map(a => `${a.$context ?? ''}|${a.$ref}|${String(a.id)}`));
        const expected = full.checks.filter(c => wanted.has(`${c.about.$context ?? ''}|${c.about.$ref}|${String(c.about.id)}`));
        expect(some.checks.length).toBeGreaterThan(0);
        expect(some.checks).toEqual(expected);
        expect(ms).toBeLessThan(250);
        // keys work too: `Entity:id`, `Context.Entity:id`
        const byKey = evaluateChecks(gen, domain, { about: [`JournalEntry:${String(entry.$id)}`, `${account.$context}.Account:${String(account.$id)}`] });
        expect(byKey.checks).toEqual(full.checks.filter(c => (c.about.$ref === 'JournalEntry' && c.about.id === entry.$id) || (c.about.$ref === 'Account' && c.about.id === account.$id)));
    });

    it('now: today() reads it (default: the recipe as-of)', () => {
        const domain = ordersDomain();
        const gen = toGeneration(generate(domain, parseScenario(JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8')))), domain, { createdAt: CREATED });
        const o = gen.individuals!.find(i => i.$entity === 'Order' && i.estimatedDelivery !== null)!;
        const on = (now?: string) => evaluateChecks(gen, domain, { about: [{ $ref: 'Order', id: o.$id }], ...(now ? { now } : {}) }).checks.find(c => c.source!.name === 'Order.deliveryOnTime')!.holds;
        expect(on()).toBe(true);
        expect(on('2030-01-01T00:00:00Z')).toBe(false);
    });

    it("toGeneration({ checks: 'rules' }) writes the evaluated checks; the default keeps the facts' checks", () => {
        const domain = ordersDomain();
        const ds = generate(domain, parseScenario(JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8'))));
        const facts = toGeneration(ds, domain, { createdAt: CREATED });
        const rules = toGeneration(ds, domain, { createdAt: CREATED, checks: 'rules' });
        expect(rules.checks).toEqual(evaluateChecks(rules, domain).checks);
        expect(rules.checks!.length).toBeGreaterThan(facts.checks!.length);
        expect(facts.checks!.every(c => c.source!.kind === 'derivation' || c.source!.kind === 'invariant')).toBe(true);
        // a check that comes from an invariant carries its enforcement; a scenario rollup (a derivation) none
        for (const c of facts.checks!) expect(c.source!.kind === 'invariant' ? c.enforcement : undefined).toBe(c.enforcement);
        expect(rules.sameValues).toEqual(facts.sameValues);
        expect(JSON.stringify(toGeneration(ds, domain, { createdAt: CREATED, checks: true }))).toBe(JSON.stringify(facts));
    });
});

describe('one reading of the language, whichever side an operand stands on', () => {
    const model = ordersDomain();
    const order = entity(model, 'Order');
    order.invariants = [
        ...(order.invariants ?? []),
        // a number minus a measure is a measure: compared with a number on its amount, not unknown
        { name: 'underACap', expression: { left: { left: { kind: 'number', value: '100000' }, op: '-', right: { path: 'totalAmount' } }, op: '>', right: { kind: 'number', value: '0' } }, enforcement: 'rejection' },
        // a measure on the right of a comparison reads as one too
        { name: 'positiveTotal', expression: { left: { kind: 'number', value: '0' }, op: '<', right: { path: 'totalAmount' } }, enforcement: 'rejection' },
    ];
    // more than three lines, as a story may hold some of them only ($count)
    order.invariants.push({ name: 'fewLines', expression: { left: { kind: 'call', path: { path: 'count' }, args: { args: [{ path: 'lines' }] } }, op: '<=', right: { kind: 'number', value: '3' } }, enforcement: 'alert' });
    order.invariants.push({ name: 'everyLineSmall', expression: { kind: 'every', variable: 'l', collection: 'lines', body: { left: { path: 'l.quantity' }, op: '<=', right: { kind: 'number', value: '100' } } }, enforcement: 'alert' });
    const product = entity(model, 'Product');
    // count leaves the nulls out, as SQL's COUNT and the other aggregates do
    product.invariants = [...(product.invariants ?? []), { name: 'oneTagAtMost', expression: { left: { kind: 'call', path: { path: 'count' }, args: { args: [{ path: 'tags' }] } }, op: '<=', right: { kind: 'number', value: '1' } }, enforcement: 'rejection' }];
    // a decimal compared as written: a quotient that does not end, with six decimals
    product.invariants.push({ name: 'aFifteenth', expression: { left: { path: 'price.amount' }, op: '<=', right: { left: { kind: 'number', value: '43' }, op: '/', right: { kind: 'number', value: '15' } } }, enforcement: 'alert' });
    product.invariants.push({ name: 'exactlyAFifteenth', expression: { left: { path: 'price.amount' }, op: '=', right: { left: { kind: 'number', value: '43' }, op: '/', right: { kind: 'number', value: '15' } } }, enforcement: 'alert' });
    const base = toGeneration(generate(model, parseScenario(JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8')))), model, { createdAt: CREATED });
    const fresh = () => JSON.parse(JSON.stringify(base)) as Generation;
    const verdict = (gen: Generation, name: string, id: unknown) => evaluateChecks(gen, model).checks.find(c => c.source!.name === name && c.about.id === id);

    it('a number minus a measure, and a measure on the right of a comparison, are decided on its amount', () => {
        const gen = fresh();
        const o = gen.individuals!.find(i => i.$entity === 'Order')!;
        expect(verdict(gen, 'Order.underACap', o.$id)).toMatchObject({ holds: true, detail: expect.not.stringContaining('unknown') });
        expect(verdict(gen, 'Order.positiveTotal', o.$id)).toMatchObject({ holds: true, detail: expect.not.stringContaining('unknown') });
        (o.totalAmount as { amount: number }).amount = 200000;
        expect(verdict(gen, 'Order.underACap', o.$id)!.holds).toBe(false);
        (o.totalAmount as { amount: number }).amount = -5;
        expect(verdict(gen, 'Order.positiveTotal', o.$id)!.holds).toBe(false);
    });

    it('compares decimals as they are written: within half a millionth', () => {
        const gen = fresh();
        const p = gen.individuals!.find(i => i.$entity === 'Product')!;
        const price = p.price as { amount: number };
        price.amount = 2.866667; // 43 / 15 written with six decimals
        expect(verdict(gen, 'Product.exactlyAFifteenth', p.$id)!.holds).toBe(true);
        expect(verdict(gen, 'Product.aFifteenth', p.$id)!.holds).toBe(true);
        price.amount = 2.866668;
        expect(verdict(gen, 'Product.exactlyAFifteenth', p.$id)!.holds).toBe(false);
        expect(verdict(gen, 'Product.aFifteenth', p.$id)!.holds).toBe(false);
    });

    it('a collection held in part ($count): its count is $count, what reads its elements is not decided', () => {
        const gen = fresh();
        const o = gen.individuals!.find(i => i.$entity === 'Order')!;
        const held = (o.lines as unknown[]).length;
        o.$count = { lines: 152 };
        const r = evaluateChecks(gen, model, { about: [{ $ref: 'Order', id: o.$id }] });
        expect(r.checks.find(c => c.source!.name === 'Order.fewLines')!.holds).toBe(false);
        expect(r.checks.find(c => c.source!.name === 'Order.lines : OrderLine 1..N')).toMatchObject({ holds: true, detail: `lines holds 152 (${held} in the generation); 1..N` });
        // every line is small: the 150 lines it does not hold may not be
        expect(r.checks.some(c => c.source!.name === 'Order.everyLineSmall' && c.path === undefined)).toBe(false);
        expect(r.unreadable.find(u => u.source.name === 'Order.everyLineSmall')).toMatchObject({ instances: 1, cause: 'not-held', slot: 'lines', reason: expect.stringMatching(new RegExp(`holds ${held} of the 152 elements of lines`)) });
    });

    it('`x = null` is a null test (Q18), and a number never equals a text (Q21), an instance its identity value aside', () => {
        const m = ordersDomain();
        const c = entity(m, 'Customer');
        const lit = (kind: string, value: unknown) => ({ kind, value });
        c.invariants = [
            ...(c.invariants ?? []),
            { name: 'noBirthDate', expression: { left: { path: 'birthDate' }, op: '=', right: { path: 'null' } }, enforcement: 'alert' },
            { name: 'someName', expression: { left: { path: 'name' }, op: '!=', right: lit('null', null) }, enforcement: 'alert' },
            { name: 'textIsNumber', expression: { left: { path: 'name' }, op: '=', right: lit('number', '1') }, enforcement: 'alert' },
        ];
        const gen = toGeneration(generate(m, parseScenario(JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8')))), m, { createdAt: CREATED });
        const r = evaluateChecks(gen, m);
        const customers = gen.individuals!.filter(i => i.$entity === 'Customer');
        for (const cu of customers) {
            const of = (name: string) => r.checks.find(x => x.source!.name === `Customer.${name}` && x.about.id === cu.$id);
            expect(of('noBirthDate')!.holds).toBe(cu.birthDate === null || cu.birthDate === undefined);
            expect(of('someName')!.holds).toBe(true);
            // a text compared with a number: unknown, which an invariant reads as holding, never true by their written forms
            expect(of('textIsNumber')).toMatchObject({ holds: true, detail: expect.stringContaining('unknown') });
        }
        expect(equals('1', 1, new DomainIndex(m), { k: 'any' })).toBeUndefined();
        expect(equals(true, 'true', new DomainIndex(m), { k: 'any' })).toBeUndefined();
        expect(equals({ $ref: 'Order', id: 'a' }, 'a', new DomainIndex(m), { k: 'any' })).toBe(true);
        expect(equals({ $entity: 'Order', $id: 7 }, 7, new DomainIndex(m), { k: 'any' })).toBe(true);
    });

    it('a rule that quantifies is labelled by its name: its head alone (`some l in lines`) says nothing on a card', () => {
        const m = ordersDomain();
        const order = entity(m, 'Order');
        order.invariants = [...(order.invariants ?? []), { name: 'atLeastOneUnit', expression: { kind: 'exists', variable: 'l', collection: 'lines', predicate: { left: { path: 'l.quantity' }, op: '>=', right: { kind: 'number', value: '1' } } }, enforcement: 'alert' }];
        const gen = toGeneration(generate(m, parseScenario(JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8')))), m, { createdAt: CREATED });
        const checks = evaluateChecks(gen, m).checks.filter(c => c.source!.name === 'Order.atLeastOneUnit');
        expect(checks.length).toBeGreaterThan(0);
        for (const c of checks) expect(c).toMatchObject({ label: 'at least one unit', detail: expect.stringMatching(/^atLeastOneUnit · alert: exists l in lines where l\.quantity >= 1/) });
    });

    it('a set written `in { … }` reads its members as the parser writes them: bare names and tagged literals', () => {
        const m = ordersDomain();
        const c = entity(m, 'Customer');
        const names = { values: [{ path: 'active' }, { path: 'suspended' }, { path: 'closed' }] };
        c.invariants = [
            ...(c.invariants ?? []),
            { name: 'knownStatus', expression: { kind: 'in', path: 'status', values: names }, enforcement: 'rejection' },
            { name: 'quotedStatus', expression: { kind: 'in', path: 'status', values: { values: names.values.map(v => ({ kind: 'string', value: v.path })) } }, enforcement: 'rejection' },
            { name: 'noStatus', expression: { kind: 'notIn', path: 'status', values: names }, enforcement: 'alert' },
        ];
        const gen = toGeneration(generate(m, parseScenario(JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8')))), m, { createdAt: CREATED });
        const r = evaluateChecks(gen, m);
        const of = (name: string) => r.checks.filter(x => x.source!.name === `Customer.${name}`);
        expect(of('knownStatus').length).toBeGreaterThan(0);
        expect(of('knownStatus').every(x => x.holds)).toBe(true);
        expect(of('quotedStatus').every(x => x.holds)).toBe(true);
        expect(of('noStatus').every(x => x.holds === false)).toBe(true);
        expect(of('knownStatus')[0].detail).not.toContain('object');
        // the generator's own reading: its parsed set holds the names
        expect(parseExpr({ kind: 'in', path: 'status', values: names })).toEqual({ k: 'in', path: 'status', values: ['active', 'suspended', 'closed'] });
        expect(parseExpr({ kind: 'in', path: 'n', values: { values: [{ kind: 'number', value: '2' }, { value: 'true' }] } })).toEqual({ k: 'in', path: 'n', values: [2, true] });
    });

    it('a bare name that resolves to nothing is never a text: the rule is unreadable, not checked', () => {
        const m = ordersDomain();
        const c = entity(m, 'Customer');
        // `status = blocked`: blocked is no member of CustomerStatus, nor anything else the model declares
        c.invariants = [...(c.invariants ?? []), { name: 'notBlocked', expression: { left: { path: 'status' }, op: '!=', right: { path: 'blocked' } }, enforcement: 'rejection' }, { name: 'quoted', expression: { left: { path: 'name' }, op: '!=', right: { kind: 'string', value: 'blocked' } }, enforcement: 'rejection' }];
        const gen = toGeneration(generate(m, parseScenario(JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8')))), m, { createdAt: CREATED });
        const r = evaluateChecks(gen, m);
        expect(r.checks.some(x => x.source!.name === 'Customer.notBlocked')).toBe(false);
        expect(r.unreadable.find(u => u.source.name === 'Customer.notBlocked')).toMatchObject({ cause: 'unreadable-rule', reason: expect.stringMatching(/"blocked" names nothing the model declares here/) });
        expect(r.unreadable.find(u => u.source.name === 'Customer.notBlocked')!.instances).toBeUndefined();
        // a quoted text is a text
        expect(r.checks.filter(x => x.source!.name === 'Customer.quoted').every(x => x.holds)).toBe(true);
        expect(r.checks.some(x => x.source!.name === 'Customer.quoted')).toBe(true);
    });

    it('count leaves the nulls of a list out', () => {
        const gen = fresh();
        const p = gen.individuals!.find(i => i.$entity === 'Product')!;
        p.tags = [null, 'sturdy'];
        expect(verdict(gen, 'Product.oneTagAtMost', p.$id)!.holds).toBe(true);
        p.tags = ['a', 'sturdy'];
        expect(verdict(gen, 'Product.oneTagAtMost', p.$id)!.holds).toBe(false);
    });
});

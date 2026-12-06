/**
 * Realism through references (M13): a copy through a reference (`from`), a
 * condition or a grammar's `by` through one, and the late fields they make.
 * None of it may cost conformance or anchoring: a copy changes the columns it
 * names and nothing else, scenarios without the new constructs are byte-identical,
 * the model still wins, and the certificate asks each copy and each condition
 * through the join.
 */
import { describe, it, expect } from 'vitest';
import { check } from '../src/check/index.js';
import type { DomainModel } from '../src/domain/model.js';
import { generate } from '../src/engine/generate.js';
import type { Dataset } from '../src/emit/dataset.js';
import { parseScenario } from '../src/scenario/load.js';
import { printScenario } from '../src/scenario/print.js';
import { readScenario, writeScenario } from '../src/scenario/format.js';
import type { Scenario } from '../src/scenario/model.js';
import { certify } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import { clone, ordersDomain, ordersScenario, valueLinesDomain } from './helpers.js';

type Distribution = NonNullable<Scenario['distributions']>[number];
type Grammar = NonNullable<NonNullable<Scenario['vocabulary']>['grammars']>[number];

const table = (ds: Dataset, name: string) => ds.tables.find(t => t.name === name)!;
const rowsById = (ds: Dataset, name: string) => new Map(table(ds, name).rows.map(r => [r.id, r]));
const codes = (s: Scenario, code: string, domain = ordersDomain()) => check(domain, s).conflicts.filter(c => c.code === code).map(c => c.message);
const errors = (s: Scenario, domain = ordersDomain()) => check(domain, s).conflicts.filter(c => c.code.startsWith('SYN-E')).map(c => c.message);

/** Customers split between active and suspended, so that rules through `Order.customer.status` select enough rows. */
const customerStatus: Scenario['outcomes'] = [{ kind: 'share', dimension: 'Customer.status', values: { active: 0.6, suspended: 0.4 } }];

/** The orders scenario plus rules, a vocabulary and outcomes; `noShare` drops the payment-method share so rules on it apply. */
function scenario(opts: { distributions?: Distribution[]; vocabulary?: Scenario['vocabulary']; outcomes?: Scenario['outcomes']; noShare?: boolean } = {}): Scenario {
    const base = clone(ordersScenario());
    if (opts.noShare) base.outcomes = base.outcomes?.filter(o => o.kind !== 'share');
    if (opts.outcomes) base.outcomes = [...(base.outcomes ?? []), ...opts.outcomes];
    return parseScenario({ ...base, ...(opts.distributions ? { distributions: opts.distributions } : {}), ...(opts.vocabulary ? { vocabulary: opts.vocabulary } : {}) });
}

/** The orders model with `Customer.lastOrder : Order 0..1` on top: a reference cycle the planner breaks by deferring it (SYN-W008). */
function cyclicDomain(): DomainModel {
    const domain = clone(ordersDomain());
    const visit = (o: unknown): void => {
        if (!o || typeof o !== 'object') return;
        if (Array.isArray(o)) return o.forEach(visit);
        const c = o as Record<string, unknown>;
        if (c.kind === 'entity' && c.name === 'Customer') c.references = [{ name: 'lastOrder', target: 'Order', cardinality: '0..1' }];
        Object.values(c).forEach(visit);
    };
    visit(domain);
    return domain;
}

/** Columns whose values differ between two datasets of the same scenario, by table. */
function changed(a: Dataset, b: Dataset): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const ta of a.tables) {
        const tb = table(b, ta.name);
        expect(tb.rows.length).toBe(ta.rows.length);
        const cols = ta.columns.filter(c => ta.rows.some((r, i) => JSON.stringify(r[c.name]) !== JSON.stringify(tb.rows[i][c.name])));
        if (cols.length) out[ta.name] = cols.map(c => c.name);
    }
    return out;
}

const ADDRESS = ['shippingAddress_street', 'shippingAddress_city', 'shippingAddress_zipCode', 'shippingAddress_country'];
const ORDER_FIELDS = ['status', 'totalAmount', 'shippingAddress', 'estimatedDelivery', 'requiredDeliveryBy', 'placedAt', 'confirmedAt', 'shippedAt', 'deliveredAt', 'cancelledAt', 'createdAt'];

describe('a copy through a reference', () => {
    const address: Distribution = { field: 'Order.shippingAddress', shape: 'from', source: 'Order.customer.shippingAddress' };

    it("makes every order's address its customer's, keeps the drawn one where the customer has none, and the certificate asks it through the join", async () => {
        const s = scenario({ distributions: [address] });
        const report = check(ordersDomain(), s);
        expect(errors(s)).toEqual([]);
        expect(report.plan!.lateFields.get('Order')).toEqual(new Set(['shippingAddress']));
        expect(report.plan!.fieldOrder.get('Order')).toEqual(ORDER_FIELDS);
        const ds = generate(ordersDomain(), s);
        const customers = rowsById(ds, 'Customer');
        const orders = table(ds, 'Order').rows;
        const withAddress = orders.filter(o => customers.get(o.customer_id)!.shippingAddress_street !== null);
        const without = orders.filter(o => customers.get(o.customer_id)!.shippingAddress_street === null);
        expect(withAddress.length).toBeGreaterThan(800);
        expect(without.length).toBeGreaterThan(50);
        for (const o of withAddress) for (const col of ADDRESS) expect(o[col]).toBe(customers.get(o.customer_id)![col]);
        for (const o of without) expect(typeof o.shippingAddress_street).toBe('string');
        const cert = await certify(ds, await createNodeEngine());
        expect(cert.summary.hard.passed).toBe(cert.summary.hard.total);
        const q = cert.plausibility.find(x => x.description.startsWith('Order.shippingAddress from Order.customer.shippingAddress: every row carries its Customer\'s value'));
        expect(q).toMatchObject({ passed: true, expected: 0 });
        expect(q!.sql).toContain('JOIN "Customer" r ON t."customer_id" = r."id"');
        expect(q!.sql).toContain('t."shippingAddress_city" IS DISTINCT FROM r."shippingAddress_city"');
    });

    it('changes the columns it names and nothing else (anchoring), and is the same bytes for the same seed', () => {
        const base = generate(ordersDomain(), scenario());
        const copied = generate(ordersDomain(), scenario({ distributions: [address] }));
        expect(changed(base, copied)).toEqual({ Order: ADDRESS });
        expect(changed(copied, generate(ordersDomain(), scenario({ distributions: [address] })))).toEqual({});
    });

    it('copies a primitive (a date) and keeps the drawn value where the source is null', () => {
        const s = scenario({ distributions: [{ field: 'Order.estimatedDelivery', shape: 'from', source: 'Order.customer.birthDate' }] });
        expect(errors(s)).toEqual([]);
        const ds = generate(ordersDomain(), s);
        const customers = rowsById(ds, 'Customer');
        const orders = table(ds, 'Order').rows;
        const dated = orders.filter(o => customers.get(o.customer_id)!.birthDate !== null);
        expect(dated.length).toBeGreaterThan(500);
        for (const o of dated) expect(String(o.estimatedDelivery)).toBe(String(customers.get(o.customer_id)!.birthDate));
        const undated = orders.filter(o => customers.get(o.customer_id)!.birthDate === null);
        expect(undated.some(o => o.estimatedDelivery !== null)).toBe(true);
        expect(changed(generate(ordersDomain(), scenario()), ds)).toEqual({ Order: ['estimatedDelivery'] });
    });

    it('carries a condition: only the rows it selects are copied, and the question is scoped by it', async () => {
        const s = scenario({ distributions: [{ ...address, when: { field: 'Order.status', value: 'cancelled' } }] });
        const report = check(ordersDomain(), s);
        expect(errors(s)).toEqual([]);
        // the row-level condition still orders the fields: status before shippingAddress (declaration order already)
        expect(report.plan!.fieldOrder.get('Order')!.indexOf('status')).toBeLessThan(report.plan!.fieldOrder.get('Order')!.indexOf('shippingAddress'));
        const ds = generate(ordersDomain(), s);
        const customers = rowsById(ds, 'Customer');
        const orders = table(ds, 'Order').rows;
        const cancelled = orders.filter(o => o.status === 'cancelled' && customers.get(o.customer_id)!.shippingAddress_street !== null);
        const others = orders.filter(o => o.status !== 'cancelled');
        expect(cancelled.length).toBeGreaterThan(50);
        for (const o of cancelled) expect(o.shippingAddress_city).toBe(customers.get(o.customer_id)!.shippingAddress_city);
        expect(others.filter(o => o.shippingAddress_city !== customers.get(o.customer_id)!.shippingAddress_city).length).toBeGreaterThan(others.length / 2);
        const cert = await certify(ds, await createNodeEngine());
        const q = cert.plausibility.find(x => x.description.startsWith('Order.shippingAddress when Order.status = cancelled from Order.customer.shippingAddress: every row carries its Customer\'s value'));
        expect(q).toMatchObject({ passed: true });
        expect(q!.sql).toContain(`t."status" IS NOT DISTINCT FROM 'cancelled'`);
        expect(q!.sql).toContain('JOIN "Customer" r ON t."customer_id" = r."id"');
    });

    it('never applies on a column an outcome owns (SYN-W013), and the model still wins', () => {
        expect(codes(scenario({ distributions: [{ field: 'Order.totalAmount', shape: 'from', source: 'Order.customer.shippingAddress' }] }), 'SYN-W013')).toEqual([
            "The from shape of Order.totalAmount never applies: curve Order.totalAmount.amount fixes the column's sum, which a copy cannot meet.",
        ]);
        expect(codes(scenario({ distributions: [{ field: 'Payment.method', shape: 'from', source: 'Payment.order.status' }] }), 'SYN-W013')).toEqual([
            'The from shape of Payment.method never applies: share Payment.method sets the column.',
        ]);
    });

    it('refuses what is not a copy, with the arithmetic of why (SYN-E025)', () => {
        const refused = (d: Distribution, domain?: DomainModel) => codes(scenario({ noShare: true, distributions: [d] }), 'SYN-E025', domain);
        expect(refused({ field: 'Order.shippingAddress', shape: 'from', source: 'Order.status' })).toEqual(['from does not fit Order.shippingAddress: the source stays on the row; a copy reads through a reference (Order.customer.shippingAddress).']);
        expect(refused({ field: 'Payment.failureReason', shape: 'from', source: 'Payment.order.customer.shippingAddress' })).toEqual(['from does not fit Payment.failureReason: the source crosses two references; one is read.']);
        // an inferred key: the orders example before M3, whose lines carried a productId and no reference
        expect(refused({ field: 'OrderLine.quantity', shape: 'from', source: 'OrderLine.productId.stockQuantity' }, valueLinesDomain())).toEqual(['from does not fit OrderLine.quantity: the source is an inferred key; a declared reference is read.']);
        expect(refused({ field: 'Order.shippingAddress', shape: 'from', source: 'Order.lines.total' })).toEqual(['from does not fit Order.shippingAddress: a collection is not copied.']);
        expect(refused({ field: 'Order.shippingAddress', shape: 'from', source: 'Order.customer.email' })).toEqual(['from does not fit Order.shippingAddress: the source is a EmailAddress while the field is a Address.']);
        expect(refused({ field: 'Order.estimatedDelivery', shape: 'from', source: 'Order.customer.name' })).toEqual(['from does not fit Order.estimatedDelivery: the source is a string while the field is a date.']);
        expect(refused({ field: 'Order.shippingAddress', shape: 'from', source: 'Order.customer' })).toEqual(['from does not fit Order.shippingAddress: the source is a Customer while the field is a Address.']);
        expect(refused({ field: 'Order.id', shape: 'from', source: 'Order.customer.id' })).toEqual(['from does not fit Order.id: the identity is not copied.']);
        expect(refused({ field: 'Order.customer', shape: 'from', source: 'Order.customer.id' })).toEqual(['from does not fit Order.customer: a reference takes uniform or zipf.']);
        expect(refused({ field: 'Payment.failureReason', shape: 'from', source: 'Order.customer.shippingAddress' })).toEqual(['from does not fit Payment.failureReason: the source is a path from Order, not from Payment.']);
        expect(refused({ field: 'Order.shippingAddress', shape: 'from', source: 'Order.customer.address' })).toEqual([]);
        expect(codes(scenario({ distributions: [{ field: 'Order.shippingAddress', shape: 'from', source: 'Order.customer.address' }] }), 'SYN-E005')).toEqual(['Path "Order.customer.address" does not resolve in the domain.']);
        // a reference the generator fills after both tables exist (SYN-W008): the source is not there when the row is made
        const cyclic = cyclicDomain();
        expect(codes(scenario(), 'SYN-W008', cyclic)).toEqual(['Customer and Order reference each other; Customer.lastOrder_id is filled after both tables exist, from the Order row that points back when there is one.']);
        expect(refused({ field: 'Customer.shippingAddress', shape: 'from', source: 'Customer.lastOrder.shippingAddress' }, cyclic)).toEqual(['from does not fit Customer.shippingAddress: the source crosses Customer.lastOrder, which is filled after both tables exist (SYN-W008); the row is made before its target.']);
        expect(refused({ field: 'Customer.status', when: { field: 'Customer.lastOrder.status', value: 'cancelled' }, shape: 'among', values: ['suspended'] }, cyclic)).toEqual(['The rule on Customer.status reads Customer.lastOrder.status, through Customer.lastOrder, which is filled after both tables exist (SYN-W008).']);
    });
});

/**
 * The orders model whose customers are identified by a number held as a value type, which each order also carries
 * (`Order.customerNumber : CustomerNumber`); with `members` above 1 the value type has more than its number.
 */
function numberedDomain(members = 1): DomainModel {
    const domain = clone(ordersDomain());
    const number = { kind: 'value', name: 'CustomerNumber', fields: [{ name: 'value', type: 'string', constraints: ['pattern(^C[0-9]{8}$)'] }, ...(members > 1 ? [{ name: 'series', type: 'string' }] : [])] };
    const visit = (o: unknown): void => {
        if (!o || typeof o !== 'object') return;
        if (Array.isArray(o)) return o.forEach(visit);
        const c = o as Record<string, unknown>;
        if (Array.isArray(c.values) && c.values.some(v => (v as { kind?: string })?.kind === 'value')) c.values.push(number);
        if (c.kind === 'entity' && c.name === 'Customer') c.identity = { name: 'id', type: 'CustomerNumber' };
        if (c.kind === 'aggregate' && c.name === 'Order') (c.fields as unknown[]).push({ name: 'customerNumber', type: 'CustomerNumber' });
        Object.values(c).forEach(visit);
    };
    visit(domain);
    return domain;
}

describe('a copy of an identity held as a value type', () => {
    const number: Distribution = { field: 'Order.customerNumber', shape: 'from', source: 'Order.customer.id' };

    it("gives every order its customer's number, the value's member taking the identity, and the certificate asks it on the identity's column", async () => {
        const domain = numberedDomain();
        const s = scenario({ distributions: [number] });
        expect(errors(s, domain)).toEqual([]);
        const ds = generate(domain, s);
        const orders = table(ds, 'Order').rows;
        expect(table(ds, 'Order').columns.map(c => c.name)).toContain('customerNumber_value');
        for (const o of orders) {
            expect(o.customerNumber_value).toMatch(/^C[0-9]{8}$/);
            expect(o.customerNumber_value).toBe(o.customer_id);
        }
        expect(new Set(orders.map(o => o.customerNumber_value)).size).toBeGreaterThan(100);
        const cert = await certify(ds, await createNodeEngine());
        expect(cert.hard.filter(r => !r.passed).map(r => r.description)).toEqual([]);
        const q = cert.plausibility.find(x => x.description.startsWith("Order.customerNumber from Order.customer.id: every row carries its Customer's value"));
        expect(q).toMatchObject({ passed: true, expected: 0 });
        expect(q!.sql).toContain('JOIN "Customer" r ON t."customer_id" = r."id"');
        expect(q!.sql).toContain('t."customerNumber_value" IS DISTINCT FROM r."id"');
    });

    it('refuses an identity whose value type has several members: a row keeps it as one value (SYN-E025)', () => {
        expect(codes(scenario({ distributions: [number] }), 'SYN-E025', numberedDomain(2))).toEqual(['from does not fit Order.customerNumber: Customer.id is the identity, which a row keeps as one value, and CustomerNumber has 2 members.']);
    });
});

describe('a condition through a reference', () => {
    // the customer's country, not its status: the walk's `place` precondition lets only active customers order, so the model
    // leaves a rule on `Order.customer.status = suspended` no row to select
    const currencyByCountry: Distribution = { field: 'Order.totalAmount.currency', when: { field: 'Order.customer.shippingAddress.country', value: 'GB' }, shape: 'among', values: ['GBP'] };
    const british = (ds: Dataset) => {
        const customers = rowsById(ds, 'Customer');
        return (o: Record<string, unknown>) => customers.get(o.customer_id)!.shippingAddress_country === 'GB';
    };

    it('holds on the rows it selects, drawn late, and the question joins the referenced table', async () => {
        const s = scenario({ distributions: [currencyByCountry] });
        const report = check(ordersDomain(), s);
        expect(errors(s)).toEqual([]);
        expect(report.plan!.lateFields.get('Order')).toEqual(new Set(['totalAmount']));
        expect(report.plan!.fieldOrder.get('Order')).toEqual(ORDER_FIELDS);
        const ds = generate(ordersDomain(), s);
        const isBritish = british(ds);
        const orders = table(ds, 'Order').rows;
        const gb = orders.filter(isBritish);
        const others = orders.filter(o => !isBritish(o));
        expect(gb.length).toBeGreaterThan(40);
        expect(new Set(gb.map(o => o.totalAmount_currency))).toEqual(new Set(['GBP']));
        expect(new Set(others.map(o => o.totalAmount_currency))).toEqual(new Set(['EUR']));
        // the curve still fixes the amounts: the late pass fills the currency around the pinned amount
        expect(orders.reduce((sum, o) => sum + Math.round(Number(o.totalAmount_amount) * 100), 0)).toBe(128000000);
        const cert = await certify(ds, await createNodeEngine());
        expect(cert.summary.hard.passed).toBe(cert.summary.hard.total);
        const q = cert.plausibility.find(x => x.description.startsWith('Order.totalAmount.currency when Order.customer.shippingAddress.country = GB: every value is one of "GBP"'));
        expect(q).toMatchObject({ passed: true });
        expect(q!.sql).toContain('JOIN "Customer" r ON t."customer_id" = r."id"');
        expect(q!.sql).toContain(`r."shippingAddress_country" IS NOT DISTINCT FROM 'GB'`);
    });

    it('selects nothing where the model leaves nothing: no order is placed by a suspended customer', () => {
        const s = scenario({ outcomes: customerStatus, distributions: [{ field: 'Order.totalAmount.currency', when: { field: 'Order.customer.status', value: 'suspended' }, shape: 'among', values: ['GBP'] }] });
        expect(errors(s)).toEqual([]);
        const ds = generate(ordersDomain(), s);
        const customers = rowsById(ds, 'Customer');
        expect(table(ds, 'Customer').rows.filter(c => c.status === 'suspended').length).toBe(80);
        expect(table(ds, 'Order').rows.filter(o => customers.get(o.customer_id)!.status === 'suspended')).toEqual([]);
        expect(new Set(table(ds, 'Order').rows.map(o => o.totalAmount_currency))).toEqual(new Set(['EUR']));
    });

    it('makes the field whose rule reads a late field late too, in order, and both still hold', () => {
        const s = scenario({
            distributions: [currencyByCountry, { field: 'Order.shippingAddress.country', when: { field: 'Order.totalAmount.currency', value: 'GBP' }, shape: 'among', values: ['GB'] }],
        });
        const report = check(ordersDomain(), s);
        expect(errors(s)).toEqual([]);
        expect(report.plan!.lateFields.get('Order')).toEqual(new Set(['totalAmount', 'shippingAddress']));
        const order = report.plan!.fieldOrder.get('Order')!;
        expect(order.indexOf('totalAmount')).toBeLessThan(order.indexOf('shippingAddress'));
        const orders = table(generate(ordersDomain(), s), 'Order').rows;
        const gbp = orders.filter(o => o.totalAmount_currency === 'GBP');
        expect(gbp.length).toBeGreaterThan(40);
        expect(new Set(gbp.map(o => o.shippingAddress_country))).toEqual(new Set(['GB']));
        expect(new Set(orders.filter(o => o.totalAmount_currency !== 'GBP').map(o => o.shippingAddress_country)).size).toBeGreaterThan(1);
    });

    it("reads through the per parent's reference, which was chosen with the parent (not late)", async () => {
        const s = scenario({ distributions: [{ field: 'OrderLine.quantity', when: { field: 'Order.customer.shippingAddress.country', value: 'GB' }, shape: 'among', values: [1] }] });
        const report = check(ordersDomain(), s);
        expect(errors(s)).toEqual([]);
        expect(report.plan!.lateFields.has('OrderLine')).toBe(false);
        const ds = generate(ordersDomain(), s);
        const isBritish = british(ds);
        const orders = rowsById(ds, 'Order');
        const lines = table(ds, 'OrderLine').rows;
        const gb = lines.filter(l => isBritish(orders.get(l.order_id)!));
        expect(gb.length).toBeGreaterThan(80);
        expect(new Set(gb.map(l => l.quantity))).toEqual(new Set([1]));
        expect(lines.filter(l => Number(l.quantity) > 1).length).toBeGreaterThan(100);
        const cert = await certify(ds, await createNodeEngine());
        const q = cert.plausibility.find(x => x.description.startsWith('OrderLine.quantity when Order.customer.shippingAddress.country = GB'));
        expect(q).toMatchObject({ passed: true });
        expect(q!.sql).toContain('JOIN "Order" p ON t."order_id" = p."id" JOIN "Customer" r ON p."customer_id" = r."id"');
    });

    it('names the start symbol of a grammar through a reference', () => {
        const s = scenario({ vocabulary: { grammars: [{ field: 'Payment.failureReason', rules: { origin: ['n/a'], cancelled: ['Order cancelled'] }, by: 'Payment.order.status' }] } });
        const report = check(ordersDomain(), s);
        expect(errors(s)).toEqual([]);
        expect(report.plan!.lateFields.get('Payment')).toEqual(new Set(['failureReason']));
        const ds = generate(ordersDomain(), s);
        const orders = rowsById(ds, 'Order');
        const payments = table(ds, 'Payment').rows.filter(p => p.failureReason !== null);
        expect(payments.length).toBeGreaterThan(100);
        for (const p of payments) expect(p.failureReason).toBe(orders.get(p.order_id)!.status === 'cancelled' ? 'Order cancelled' : 'n/a');
        expect(payments.some(p => p.failureReason === 'Order cancelled')).toBe(true);
    });

    it('refuses two references, an inferred key and a collection (SYN-E025)', () => {
        const refused = (d: Distribution, domain?: DomainModel) => codes(scenario({ noShare: true, distributions: [d] }), 'SYN-E025', domain);
        expect(refused({ field: 'Payment.method', when: { field: 'Payment.order.customer.status', value: 'suspended' }, shape: 'among', values: ['paypal'] })).toEqual(['The rule on Payment.method reads Payment.order.customer.status, which crosses two references.']);
        // an inferred key: the orders example before M3 (test/fixtures/orders-values)
        expect(refused({ field: 'OrderLine.quantity', when: { field: 'OrderLine.productId.available', value: false }, shape: 'among', values: [1] }, valueLinesDomain())).toEqual(['The rule on OrderLine.quantity reads OrderLine.productId.available, through an inferred key; a declared reference is read.']);
        expect(refused({ field: 'Order.totalAmount.currency', when: { field: 'Order.lines.quantity', value: 1 }, shape: 'among', values: ['EUR'] })).toEqual(['The rule on Order.totalAmount.currency reads Order.lines.quantity, through a collection.']);
        expect(refused({ field: 'Order.totalAmount.currency', when: { field: 'Order.customer.createdAt', value: '2025-01-01' }, shape: 'among', values: ['EUR'] })).toEqual(['The rule on Order.totalAmount.currency reads Order.customer.createdAt, a datetime: conditions read enums, booleans, whole numbers and text.']);
        const grammar = (g: Grammar) => codes(scenario({ vocabulary: { grammars: [g] } }), 'SYN-E025');
        expect(grammar({ field: 'Payment.failureReason', rules: { origin: ['n/a'] }, by: 'Payment.order.customer.status' })).toEqual(['The grammar of Payment.failureReason reads Payment.order.customer.status, which crosses two references.']);
    });
});

describe('the document', () => {
    const copy = { field: 'Order.shippingAddress', shape: 'from', source: 'Order.customer.shippingAddress' };
    const doc = { ...clone(ordersScenario()), distributions: [copy, { ...copy, when: { field: 'Order.status', value: 'cancelled' } }] };

    it('reads from and source, refuses a from without one and a source elsewhere, and round-trips', () => {
        const s = parseScenario(doc);
        expect(s.distributions![0]).toEqual({ field: 'Order.shippingAddress', shape: 'from', source: 'Order.customer.shippingAddress' });
        const problems = (d: Record<string, unknown>) => {
            try {
                parseScenario({ ...doc, distributions: [d] });
                return [];
            } catch (e) {
                return (e as { problems?: string[] }).problems ?? [String(e)];
            }
        };
        expect(problems({ field: 'Order.shippingAddress', shape: 'from' })).toEqual(['distributions[0].source: from needs the path it copies, through one reference of the entity, such as Order.customer.shippingAddress']);
        expect(problems({ field: 'Order.shippingAddress', shape: 'zipf', source: 'Order.customer.shippingAddress' })).toEqual(['distributions[0].source: zipf takes exponent']);
        expect(problems({ ...copy, values: ['x'] })).toEqual(['distributions[0].values: from takes source']);
        expect(problems({ ...copy, source: 'customer' })).toEqual(['distributions[0].source: from needs the path it copies, through one reference of the entity, such as Order.customer.shippingAddress']);
        const text = printScenario(s);
        expect(text).toMatch(/Order\.shippingAddress\s+from Order\.customer\.shippingAddress/);
        expect(text).toMatch(/Order\.shippingAddress when Order\.status = cancelled\s+from Order\.customer\.shippingAddress/);
        const json = JSON.parse(writeScenario(s, 'json')) as Record<string, any>;
        expect(Object.keys(json.distributions[0])).toEqual(['field', 'shape', 'source']);
        expect(Object.keys(json.distributions[1])).toEqual(['field', 'when', 'shape', 'source']);
        expect(readScenario(writeScenario(s, 'yaml'), { format: 'yaml' }).distributions).toEqual(s.distributions);
        expect(readScenario(writeScenario(s, 'json'), { format: 'json' }).distributions).toEqual(s.distributions);
    });
});

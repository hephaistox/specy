/**
 * Conditional realism and grammars (M11): a field's rules are its conditional
 * distribution, drawn attribute by attribute in an order the planner fixes from
 * the scenario alone; an `among` draws fixed values; a grammar composes text,
 * once written as data. None of it may cost conformance or anchoring: a rule
 * changes the column it names and nothing else, an outcome still wins, the
 * certificate's plausibility section observes each rule where it applies.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { check } from '../src/check/index.js';
import { generate } from '../src/engine/generate.js';
import type { Dataset } from '../src/emit/dataset.js';
import { parseScenario } from '../src/scenario/load.js';
import { printScenario } from '../src/scenario/print.js';
import { readScenario, writeScenario } from '../src/scenario/format.js';
import type { Scenario } from '../src/scenario/model.js';
import { certify } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import { compileGrammar, expandGrammar, modify } from '../src/vocab/grammar.js';
import { Vocabulary, slug } from '../src/vocab/index.js';
import { Stream } from '../src/rng/stream.js';
import { inputFiles, loadInputs } from '../src/node/inputs.js';
import { clone, ordersDomain, ordersScenario } from './helpers.js';

const root = resolve(import.meta.dirname, '..');
const table = (ds: Dataset, name: string) => ds.tables.find(t => t.name === name)!;
const codes = (s: Scenario, code: string) => check(ordersDomain(), s).conflicts.filter(c => c.code === code).map(c => c.message);
/** The errors a scenario raises (the orders example carries warnings of its own). */
const errors = (s: Scenario) => check(ordersDomain(), s).conflicts.filter(c => c.code.startsWith('SYN-E'));

/** The orders scenario plus rules and a vocabulary; `noShare` drops the payment-method share so rules on it apply. */
function scenario(opts: { distributions?: Scenario['distributions']; vocabulary?: Scenario['vocabulary']; noShare?: boolean; products?: number } = {}): Scenario {
    const base = clone(ordersScenario());
    if (opts.noShare) base.outcomes = base.outcomes?.filter(o => o.kind !== 'share');
    if (opts.products) base.populations = base.populations.map(p => (p.entity === 'Product' ? { ...p, count: opts.products! } : p));
    return parseScenario({ ...base, ...(opts.distributions ? { distributions: opts.distributions } : {}), ...(opts.vocabulary ? { vocabulary: opts.vocabulary } : {}) });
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

const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
};

describe('conditional rules', () => {
    const currencyByCountry: Scenario['distributions'] = [
        { field: 'Order.totalAmount.currency', when: { field: 'Order.shippingAddress.country', value: 'GB' }, shape: 'among', values: ['GBP'] },
        { field: 'Order.totalAmount.currency', when: { field: 'Order.shippingAddress.country', value: 'DE' }, shape: 'among', values: ['EUR', 'CHF'] },
    ];

    it('draws a field among fixed values where its condition holds, and leaves the other rows to the default', () => {
        const ds = generate(ordersDomain(), scenario({ distributions: currencyByCountry }));
        const orders = table(ds, 'Order').rows;
        const gb = orders.filter(r => r.shippingAddress_country === 'GB');
        const de = orders.filter(r => r.shippingAddress_country === 'DE');
        const rest = orders.filter(r => r.shippingAddress_country !== 'GB' && r.shippingAddress_country !== 'DE');
        expect(gb.length).toBeGreaterThan(10);
        expect(de.length).toBeGreaterThan(10);
        expect(new Set(gb.map(r => r.totalAmount_currency))).toEqual(new Set(['GBP']));
        expect([...new Set(de.map(r => r.totalAmount_currency))].sort()).toEqual(['CHF', 'EUR']);
        expect(new Set(rest.map(r => r.totalAmount_currency))).toEqual(new Set(['EUR']));
    });

    it('changes the column it names and nothing else (anchoring), whatever order the fields are drawn in', () => {
        const base = generate(ordersDomain(), scenario());
        const ruled = generate(ordersDomain(), scenario({ distributions: currencyByCountry }));
        expect(changed(base, ruled)).toEqual({ Order: ['totalAmount_currency'], synthy_events: ['payload'] }); // the OrderPlaced payload carries the total
        const report = check(ordersDomain(), scenario({ distributions: currencyByCountry }));
        const order = report.plan!.fieldOrder.get('Order')!;
        expect(order.indexOf('shippingAddress')).toBeLessThan(order.indexOf('totalAmount'));
        expect(report.plan!.fieldOrder.has('Customer')).toBe(false);
    });

    it('is the same bytes for the same seed', () => {
        const a = generate(ordersDomain(), scenario({ distributions: currencyByCountry }));
        const b = generate(ordersDomain(), scenario({ distributions: currencyByCountry }));
        expect(changed(a, b)).toEqual({});
    });

    it('shapes a number conditionally: the price of five-star products around another median', () => {
        const s = scenario({
            products: 400,
            distributions: [
                { field: 'Product.price.amount', shape: 'lognormal', median: 20, sigma: 0.3 },
                { field: 'Product.price.amount', when: { field: 'Product.rating', value: 5 }, shape: 'lognormal', median: 300, sigma: 0.3 },
            ],
        });
        const report = check(ordersDomain(), s);
        expect(report.conflicts.filter(c => c.code.startsWith("SYN-E"))).toEqual([]);
        const order = report.plan!.fieldOrder.get('Product')!;
        expect(order.indexOf('rating')).toBeLessThan(order.indexOf('price'));
        const products = table(generate(ordersDomain(), s), 'Product').rows;
        const five = products.filter(r => r.rating === 5).map(r => Number(r.price_amount));
        const others = products.filter(r => r.rating !== 5).map(r => Number(r.price_amount));
        expect(five.length).toBeGreaterThan(30);
        expect(median(five)).toBeGreaterThan(200);
        expect(median(five)).toBeLessThan(450);
        expect(median(others)).toBeGreaterThan(13);
        expect(median(others)).toBeLessThan(30);
    });

    it('reads the per parent: every payment of a cancelled order is a bank transfer', async () => {
        const s = scenario({ noShare: true, distributions: [{ field: 'Payment.method', when: { field: 'Order.status', value: 'cancelled' }, shape: 'among', values: ['bankTransfer'] }] });
        expect(errors(s)).toEqual([]);
        const ds = generate(ordersDomain(), s);
        const orders = new Map(table(ds, 'Order').rows.map(r => [r.id, r]));
        const payments = table(ds, 'Payment').rows;
        const cancelled = payments.filter(p => orders.get(p.order_id)!.status === 'cancelled');
        const others = payments.filter(p => orders.get(p.order_id)!.status !== 'cancelled');
        expect(cancelled.length).toBeGreaterThan(50);
        expect(cancelled.filter(p => p.method === 'bankTransfer').length).toBeGreaterThanOrEqual(cancelled.length - 3);
        expect(new Set(others.map(p => p.method)).size).toBe(3);
        // the certificate asks the rule over the rows the condition selects, through the parent
        const cert = await certify(ds, await createNodeEngine());
        // the rejection-level invariant bankTransferMinimum (a bank transfer needs a total of 50) wins on a few small orders: the question says on how many
        const q = cert.plausibility.find(x => x.description.startsWith('Payment.method when Order.status = cancelled: every value is one of "bankTransfer"'));
        expect(q).toMatchObject({ passed: true });
        expect(q!.description).toMatch(/every value is one of "bankTransfer"( \(\d+ rows? keeps? the value the model requires\))?$/);
        expect(new Set(cancelled.map(p => p.method)).size).toBeLessThanOrEqual(2);
        expect(q!.sql).toContain('JOIN "Order" p ON t."order_id" = p."id"');
    });

    it('weights an among, and the certificate observes the heaviest value where no condition holds', async () => {
        const s = scenario({
            noShare: true,
            distributions: [
                { field: 'Payment.method', shape: 'among', values: { creditCard: 0.9, paypal: 0.1 } },
                { field: 'Payment.method', when: { field: 'Order.status', value: 'cancelled' }, shape: 'among', values: ['bankTransfer'] },
            ],
        });
        expect(errors(s)).toEqual([]);
        const ds = generate(ordersDomain(), s);
        const orders = new Map(table(ds, 'Order').rows.map(r => [r.id, r]));
        const live = table(ds, 'Payment').rows.filter(p => orders.get(p.order_id)!.status !== 'cancelled');
        const cards = live.filter(p => p.method === 'creditCard').length / live.length;
        expect(live.filter(p => p.method === 'bankTransfer').length).toBeLessThan(5);
        expect(cards).toBeGreaterThan(0.8);
        expect(cards).toBeLessThan(0.97);
        const cert = await certify(ds, await createNodeEngine());
        expect(cert.plausibility.find(x => x.description.startsWith('Payment.method where no condition holds: "creditCard" takes 90.0%'))).toMatchObject({ passed: true });
    });

    it('still lets the outcome win: a rule on a column a share sets never applies (SYN-W013)', () => {
        const s = scenario({ distributions: [{ field: 'Payment.method', when: { field: 'Order.status', value: 'cancelled' }, shape: 'among', values: ['bankTransfer'] }] });
        expect(codes(s, 'SYN-W013')).toEqual(['The among shape of Payment.method when Order.status = cancelled never applies: share Payment.method sets the column.']);
        const ds = generate(ordersDomain(), s);
        expect(table(ds, 'Payment').rows.filter(p => p.method === 'bankTransfer').length).toBe(120);
    });

    it('refuses what a condition cannot read, and values the field cannot hold (SYN-E025)', () => {
        const refused = (d: NonNullable<Scenario['distributions']>[number]) => codes(scenario({ noShare: true, distributions: [d] }), 'SYN-E025');
        expect(refused({ field: 'OrderLine.quantity', when: { field: 'Product.rating', value: 5 }, shape: 'among', values: [1] })).toEqual(['The rule on OrderLine.quantity reads Product.rating, which is not a field of OrderLine nor of its parent Order.']);
        expect(refused({ field: 'Order.totalAmount.currency', when: { field: 'Order.customer', value: 'x' }, shape: 'among', values: ['EUR'] })).toEqual(['The rule on Order.totalAmount.currency reads Order.customer, a reference.']);
        expect(refused({ field: 'Order.totalAmount.currency', when: { field: 'Order.placedAt', value: '2025-01-01' }, shape: 'among', values: ['EUR'] })).toEqual(['The rule on Order.totalAmount.currency reads Order.placedAt, a datetime: conditions read enums, booleans, whole numbers and text.']);
        expect(refused({ field: 'Order.shippingAddress.city', when: { field: 'Order.shippingAddress.country', value: 'GB' }, shape: 'among', values: ['London'] })).toEqual(['The rule on Order.shippingAddress.city reads Order.shippingAddress.country, inside the value it decides.']);
        expect(refused({ field: 'Payment.method', when: { field: 'Payment.status', value: 'sent' }, shape: 'among', values: ['paypal'] })).toEqual(['The rule on Payment.method compares Payment.status with sent: sent is not a member of PaymentStatus (pending, captured, failed, refunded).']);
        expect(refused({ field: 'Payment.method', shape: 'among', values: ['cash'] })).toEqual(['among on Payment.method: cash is not a member of PaymentMethod (creditCard, bankTransfer, paypal).']);
        expect(refused({ field: 'Payment.method', shape: 'among', values: { creditCard: 0.5, paypal: 0.3 } })).toEqual(['among on Payment.method: the weights sum to 0.8, not 1.']);
        expect(refused({ field: 'Product.rating', shape: 'among', values: [0, 6] })).toEqual(['among on Product.rating: 0, 6 lie outside its bounds [1, 5].']);
        expect(refused({ field: 'Order.customer', when: { field: 'Order.status', value: 'draft' }, shape: 'zipf' })).toEqual(['zipf does not fit Order.customer when Order.status = draft: a reference takes a shape without a condition.']);
        expect(refused({ field: 'Order.placedAt', shape: 'among', values: ['2025-01-01'] })).toEqual(['among does not fit Order.placedAt: it is a datetime; among draws enum members, booleans, numbers or texts.']);
        const twice = scenario({ noShare: true, distributions: [{ field: 'Payment.method', when: { field: 'Order.status', value: 'draft' }, shape: 'among', values: ['paypal'] }, { field: 'Payment.method', when: { field: 'Order.status', value: 'draft' }, shape: 'uniform' }] });
        expect(codes(twice, 'SYN-E025')).toEqual(['Payment.method has two distributions for Order.status = draft.']);
    });

    it('refuses rules that read each other in a cycle (SYN-E026)', () => {
        const s = scenario({
            distributions: [
                { field: 'Order.totalAmount.currency', when: { field: 'Order.shippingAddress.country', value: 'GB' }, shape: 'among', values: ['GBP'] },
                { field: 'Order.shippingAddress.country', when: { field: 'Order.totalAmount.currency', value: 'GBP' }, shape: 'among', values: ['GB'] },
            ],
        });
        expect(codes(s, 'SYN-E026')).toEqual(['The rules on Order read each other in a cycle: totalAmount reads shippingAddress, shippingAddress reads totalAmount.']);
    });

    it('accepts a boolean condition and an int among, and observes them in the certificate', async () => {
        const s = scenario({
            products: 200,
            distributions: [
                { field: 'Product.stockQuantity', when: { field: 'Product.available', value: false }, shape: 'among', values: [0] },
                { field: 'Product.rating', shape: 'among', values: { 5: 0.5, 4: 0.3, 3: 0.2 } },
            ],
        });
        expect(errors(s)).toEqual([]);
        const ds = generate(ordersDomain(), s);
        const products = table(ds, 'Product').rows;
        expect(products.filter(p => p.available === false).every(p => p.stockQuantity === 0)).toBe(true);
        expect(products.filter(p => p.available === true).some(p => Number(p.stockQuantity) > 0)).toBe(true);
        expect([...new Set(products.filter(p => p.rating !== null).map(p => p.rating))].sort()).toEqual([3, 4, 5]);
        const cert = await certify(ds, await createNodeEngine());
        expect(cert.plausibility.filter(x => x.description.startsWith('Product.stockQuantity when Product.available = false') || x.description.startsWith('Product.rating: 5 takes 50.0%')).map(x => x.passed)).toEqual([true, true]);
    });
});

describe('grammars', () => {
    const names = { origin: ['#adj.capitalize# #thing#', '#thing.capitalize# of #city#'], adj: ['bright', 'quiet'], thing: ['lamp', 'chair'] };

    it('composes a text field from a grammar, deterministically, and changes that column only', () => {
        const s = scenario({ vocabulary: { grammars: [{ field: 'Product.name', rules: names }] } });
        expect(errors(s)).toEqual([]);
        const ds = generate(ordersDomain(), s);
        const products = table(ds, 'Product').rows;
        for (const p of products) expect(String(p.name)).toMatch(/^((Bright|Quiet) (lamp|chair)|(Lamp|Chair) of .+)$/);
        expect(new Set(products.map(p => p.name)).size).toBeGreaterThan(4);
        expect(changed(generate(ordersDomain(), scenario()), ds)).toEqual({ Product: ['name'] });
        expect(changed(ds, generate(ordersDomain(), s))).toEqual({});
    });

    it('names the row\'s own person: a grammar\'s #first# #last# agree with the email', () => {
        const s = scenario({ vocabulary: { grammars: [{ field: 'Customer.name', rules: { origin: ['#last.upper#, #first#'] } }] } });
        const customers = table(generate(ordersDomain(), s), 'Customer').rows;
        for (const c of customers.slice(0, 50)) {
            const [last, first] = String(c.name).split(', ');
            expect(String(c.email_value).startsWith(`${slug(first)}.${slug(last)}`)).toBe(true);
        }
    });

    it('starts from the symbol the `by` field names, origin otherwise', () => {
        const rules = { origin: ['Unknown'], true: ['In stock: #thing#'], false: ['Sold out'], thing: ['lamp'] };
        const s = scenario({ vocabulary: { grammars: [{ field: 'Product.description', rules, by: 'Product.available' }] } });
        const report = check(ordersDomain(), s);
        expect(report.conflicts.filter(c => c.code.startsWith("SYN-E"))).toEqual([]);
        const order = report.plan!.fieldOrder.get('Product')!;
        expect(order.indexOf('available')).toBeLessThan(order.indexOf('description'));
        const products = table(generate(ordersDomain(), s), 'Product').rows.filter(p => p.description !== null);
        expect(products.length).toBeGreaterThan(20);
        for (const p of products) expect(p.description).toBe(p.available ? 'In stock: lamp' : 'Sold out');
        // an enum: a symbol per member, origin for the rest
        const byStatus = scenario({ noShare: true, vocabulary: { grammars: [{ field: 'Payment.failureReason', rules: { origin: ['n/a'], failed: ['Card declined'] }, by: 'Payment.status' }] } });
        expect(errors(byStatus)).toEqual([]);
        const payments = table(generate(ordersDomain(), byStatus), 'Payment').rows.filter(p => p.failureReason !== null);
        for (const p of payments) expect(p.failureReason).toBe(p.status === 'failed' ? 'Card declined' : 'n/a');
    });

    it('refuses a grammar that is not one, or that cannot start (SYN-E024)', () => {
        const refused = (g: NonNullable<NonNullable<Scenario['vocabulary']>['grammars']>[number], words?: NonNullable<Scenario['vocabulary']>['words']) => codes(scenario({ vocabulary: { grammars: [g], ...(words ? { words } : {}) } }), 'SYN-E024');
        expect(refused({ field: 'Product.name', rules: { origin: ['#adjective# lamp'] } })).toEqual(['The grammar of Product.name is not one: symbol "origin" names "#adjective#", which the grammar does not define (built-ins: first, last, city, region, country, word, noun, line, company, number).']);
        expect(refused({ field: 'Product.name', rules: { origin: ['#thing.plural#'], thing: ['lamp'] } })).toEqual(['The grammar of Product.name is not one: symbol "origin" applies ".plural", which is not a modifier (capitalize, capitalizeAll, lower, upper, a, s).']);
        expect(refused({ field: 'Product.name', rules: { start: ['lamp'] } })).toEqual(['The grammar of Product.name has no origin symbol.']);
        expect(refused({ field: 'Product.description', rules: { true: ['yes'] }, by: 'Product.available' })).toEqual(['The grammar of Product.description has no symbol for Product.available = false, and no origin to fall back on.']);
        expect(refused({ field: 'Product.rating', rules: { origin: ['5'] } })).toEqual(['A grammar applies to a text field; Product.rating is a int.']);
        expect(refused({ field: 'Product.name', rules: names }, [{ field: 'Product.name', values: ['Lamp'] }])).toEqual(['Product.name has both a word list and a grammar.']);
        expect(refused({ field: 'Product.name', file: 'names.json' })).toEqual(['The grammar file "names.json" was not read.']);
    });

    it('expands with modifiers and built-in symbols', () => {
        const rng = () => new Stream([1, 2, 3, 4]);
        const persona = Vocabulary.resolve('en-GB').persona(rng());
        const g = compileGrammar({ origin: ['#thing.a# and #thing.s#, #first# #last# of #city#, #n.upper#'], thing: ['owl'], n: ['x'] }).grammar!;
        expect(expandGrammar(g, 'origin', rng(), persona)).toBe(`an owl and owls, ${persona.first} ${persona.last} of ${persona.place.city}, X`);
        expect(modify('box', 's')).toBe('boxes');
        expect(modify('city', 's')).toBe('cities');
        expect(modify('red sky', 'capitalizeAll')).toBe('Red Sky');
        expect(compileGrammar({ origin: ['a \\# sign'] }).grammar && expandGrammar(compileGrammar({ origin: ['a \\# sign'] }).grammar!, 'origin', rng(), persona)).toBe('a # sign');
        expect(compileGrammar({ loop: ['#loop#'] }).grammar && expandGrammar(compileGrammar({ loop: ['#loop#'] }).grammar!, 'loop', rng(), persona)).toBe('');
        expect(compileGrammar([]).problems).toEqual(['a grammar is a JSON object: each key a symbol, each value a list of rules (texts)']);
        expect(compileGrammar({ origin: [] }).problems).toEqual(['symbol "origin" must hold a non-empty list of texts']);
    });

    it('reads a grammar file next to the scenario and records it among the inputs', () => {
        const dir = mkdtempSync(join(tmpdir(), 'synthy-grammar-'));
        writeFileSync(join(dir, 'names.json'), JSON.stringify(names));
        const s = { ...clone(ordersScenario()), domain: resolve(root, 'examples/orders/orders.domain.json'), vocabulary: { grammars: [{ field: 'Product.name', file: 'names.json', by: 'Product.available' }] } };
        writeFileSync(join(dir, 's.synth.json'), JSON.stringify(s));
        const inputs = loadInputs({ scenario: join(dir, 's.synth.json') });
        expect(inputs.scenario.vocabulary?.grammars?.[0]).toEqual({ field: 'Product.name', rules: names, by: 'Product.available' });
        expect(inputFiles(inputs).map(f => f.role)).toContain('grammar');
        expect(check(inputs.domain, inputs.scenario).conflicts.filter(c => c.code.startsWith("SYN-E"))).toEqual([]);
    });
});

describe('the rules example', () => {
    it('checks, generates and certifies examples/orders/rules.synth with its grammar files', async () => {
        const inputs = loadInputs({ scenario: resolve(root, 'examples/orders/rules.synth') });
        expect(inputs.scenario.vocabulary?.grammars?.map(g => [g.field, Object.keys(g.rules ?? {}).length, g.by])).toEqual([
            ['Product.name', 4, undefined],
            ['Product.description', 7, 'Product.available'],
        ]);
        expect(inputFiles(inputs).filter(f => f.role === 'grammar').map(f => f.of)).toEqual(['Product.name', 'Product.description']);
        const report = check(inputs.domain, inputs.scenario);
        expect(report.conflicts.filter(c => c.code.startsWith('SYN-E'))).toEqual([]);
        // declaration order, except that a field waits for the ones its rules read (price for rating, description for available)
        expect(report.plan!.fieldOrder.get('Product')).toEqual(['name', 'tags', 'rating', 'available', 'stockQuantity', 'description', 'price']);
        const ds = generate(inputs.domain, inputs.scenario);
        const products = table(ds, 'Product').rows;
        for (const p of products) expect(String(p.name)).toMatch(/^([A-Z][a-z]+ [a-z]+|[A-Z][a-z]+ [A-Za-z ]+ \d+|The [a-z]+ [a-z]+ of .+|[A-Z][a-z]+ .+)$/);
        for (const p of products.filter(x => x.description !== null)) expect(String(p.description)).toMatch(p.available ? /ships from .+\.$/ : /sold out\.$/);
        expect(products.filter(p => p.available === false).every(p => p.stockQuantity === 0)).toBe(true);
        const orders = table(ds, 'Order').rows;
        expect(orders.filter(o => o.shippingAddress_country === 'GB').every(o => o.totalAmount_currency === 'GBP')).toBe(true);
        const cert = await certify(ds, await createNodeEngine());
        expect(cert.summary.hard.passed).toBe(cert.summary.hard.total);
        const rules = cert.plausibility.filter(q => q.source.startsWith('distributions:'));
        expect(rules.map(q => q.description.split(':')[0])).toEqual([
            'Product.price.amount when Product.rating = 5',
            'Product.price.amount where no condition holds',
            'Product.stockQuantity when Product.available = false',
            'Order.totalAmount.currency when Order.shippingAddress.country = GB',
            'Payment.method when Order.status = cancelled',
            'Payment.method where no condition holds',
        ]);
        expect(rules.filter(q => !q.passed).map(q => q.description)).toEqual([]);
    });
});

describe('the document', () => {
    const doc = {
        ...clone(ordersScenario()),
        vocabulary: { locale: 'fr', grammars: [{ field: 'Product.name', file: 'names.json', by: 'Product.available', description: 'composed' }] },
        distributions: [
            { field: 'Product.price.amount', shape: 'lognormal', median: 20, sigma: 0.3 },
            { field: 'Order.totalAmount.currency', when: { field: 'Order.shippingAddress.country', value: 'GB' }, shape: 'among', values: ['GBP'] },
            { field: 'Payment.method', when: { field: 'Order.status', value: 'cancelled' }, shape: 'among', values: { bankTransfer: '80%', paypal: 0.2 } },
            { field: 'Product.stockQuantity', when: { field: 'Product.available', value: false }, shape: 'among', values: [0] },
        ],
    };

    it('reads when, among and grammars, and refuses what is not one', () => {
        const s = parseScenario(doc);
        expect(s.distributions?.[2]).toEqual({ field: 'Payment.method', when: { field: 'Order.status', value: 'cancelled' }, shape: 'among', values: { bankTransfer: 0.8, paypal: 0.2 } });
        const problems = (d: Record<string, unknown>) => {
            try {
                parseScenario({ ...doc, distributions: [d] });
                return [];
            } catch (e) {
                return (e as { problems?: string[] }).problems ?? [String(e)];
            }
        };
        expect(problems({ field: 'Payment.method', shape: 'among' })).toEqual(['distributions[0].values: among needs values, a non-empty array of texts, numbers or booleans, or a map of value → fraction']);
        expect(problems({ field: 'Payment.method', shape: 'zipf', values: ['a'] })).toEqual(['distributions[0].values: zipf takes exponent']);
        expect(problems({ field: 'Payment.method', shape: 'uniform', when: { field: 'Order.status' } })).toEqual(['distributions[0].when.value: a text, a number or a boolean']);
        expect(problems({ field: 'Payment.method', shape: 'uniform', when: { field: 'Order.status', value: 'x', op: '=' } })).toEqual(['distributions[0].when: unknown key "op". Known: field, value.']);
    });

    it('prints the .synth form and writes JSON and YAML in canonical key order', () => {
        const s = parseScenario(doc);
        const text = printScenario(s);
        expect(text).toContain('Product.name grammar "names.json" by Product.available :: "composed"');
        expect(text).toContain('Order.totalAmount.currency when Order.shippingAddress.country = GB among [ GBP ]');
        expect(text).toMatch(/Payment\.method when Order\.status = cancelled\s+among \[ bankTransfer: 80%, paypal: 20% \]/);
        expect(text).toMatch(/Product\.stockQuantity when Product\.available = false\s+among \[ 0 \]/);
        const json = JSON.parse(writeScenario(s, 'json')) as Record<string, any>;
        expect(Object.keys(json.distributions[1])).toEqual(['field', 'when', 'shape', 'values']);
        expect(Object.keys(json.vocabulary)).toEqual(['locale', 'grammars']);
        expect(Object.keys(json.vocabulary.grammars[0])).toEqual(['field', 'file', 'by', 'description']);
        const back = readScenario(writeScenario(s, 'yaml'), { format: 'yaml' });
        expect(back.distributions).toEqual(s.distributions);
        expect(back.vocabulary).toEqual(s.vocabulary);
    });
});

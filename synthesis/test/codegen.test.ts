/**
 * Generators from the model (M10): the spec read off the plan, the fast-check
 * module emitted from it (type-checked with strict settings against fast-check
 * alone, and drawn from), and the agreement between the emitted kinds and
 * synthy's: what one generates, the other accepts, value by value.
 *
 * The emitted code is written under test/.codegen (ignored by git): vitest
 * transforms TypeScript there and fast-check resolves from node_modules.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as fc from 'fast-check';
import { buildSpec, codegen, type ElementSpec, type GeneratorSpec, type TypeSpec, type FieldSpec } from '../src/codegen/index.js';
import { KIND_FUNCTIONS, runtimeText } from '../src/codegen/runtime-fc.js';
import { KINDS, type KindName, type TextKind } from '../src/kinds/index.js';
import { Vocabulary } from '../src/vocab/index.js';
import { Anchor } from '../src/rng/anchor.js';
import type { DomainModel } from '../src/domain/model.js';
import type { Scenario } from '../src/scenario/model.js';
import { ordersDomain, ordersScenario } from './helpers.js';

const root = resolve(import.meta.dirname, '..');
const out = resolve(root, 'test/.codegen');
const fixtures = resolve(root, 'test/fixtures/domains');
const domains = readdirSync(fixtures).filter(f => f.endsWith('.domain.json')).map(f => f.replace(/\.domain\.json$/, '')).sort();
const domainOf = (name: string) => JSON.parse(readFileSync(resolve(fixtures, `${name}.domain.json`), 'utf8')) as DomainModel;

interface Emitted {
    arbitraries: Record<string, () => fc.Arbitrary<unknown>>;
    checks: Record<string, (x: unknown) => string[]>;
    [name: string]: unknown;
}

function emit(name: string, domain: DomainModel, scenario?: Scenario): { spec: GeneratorSpec; dir: string } {
    const r = codegen(domain, scenario, { to: 'fast-check', domainFile: `${name}.domain`, ...(scenario ? { scenarioFile: `${name}.synth` } : {}) });
    const dir = join(out, name);
    mkdirSync(dir, { recursive: true });
    for (const f of r.files) writeFileSync(join(dir, f.path), f.text);
    return { spec: r.spec, dir };
}

// no query string on the URL: vite reads the loader off the extension, and would parse `?t=…` as JavaScript
const load = async (dir: string, file = 'arbitraries.ts'): Promise<Emitted> => (await import(pathToFileURL(join(dir, file)).href)) as Emitted;
const rejections = (problems: string[]) => problems.filter(m => !m.startsWith('alert: '));
const field = (el: ElementSpec, name: string): FieldSpec => el.fields.find(f => f.name === name)!;
const get = (x: unknown, segs: string[]) => segs.reduce<unknown>((o, s) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[s] : undefined), x);

/** What synthy itself says of an individual: its kinds' validators, the patterns, the lengths, the bounds, the enum members. */
function synthyProblems(spec: GeneratorSpec, el: ElementSpec, x: unknown, at = ''): string[] {
    const problems: string[] = [];
    const o = x as Record<string, unknown>;
    const check = (f: FieldSpec, t: TypeSpec, v: unknown, where: string) => {
        if (v === null || v === undefined) {
            if (!f.optional) problems.push(`${where}: null`);
            return;
        }
        switch (t.of) {
            case 'string': {
                const s = String(v);
                const tx = f.text ?? {};
                if (tx.kind && tx.kind in KINDS) {
                    const why = (KINDS[tx.kind as KindName] as TextKind).problem?.(s);
                    if (why) problems.push(`${where}: ${s} ${why}`);
                }
                if (tx.pattern && !new RegExp(tx.pattern).test(s)) problems.push(`${where}: ${s} does not match ${tx.pattern}`);
                if (tx.minLength !== undefined && s.length < tx.minLength) problems.push(`${where}: shorter than ${tx.minLength}`);
                if (tx.maxLength !== undefined && s.length > tx.maxLength) problems.push(`${where}: longer than ${tx.maxLength}`);
                break;
            }
            case 'int':
            case 'decimal': {
                const n = Number(v);
                if (f.number?.min !== undefined && n < f.number.min) problems.push(`${where}: ${n} below ${f.number.min}`);
                if (f.number?.max !== undefined && n > f.number.max) problems.push(`${where}: ${n} above ${f.number.max}`);
                if (t.of === 'int' && !Number.isInteger(n)) problems.push(`${where}: ${n} not an integer`);
                break;
            }
            case 'enum':
                if (!t.literals.includes(String(v))) problems.push(`${where}: ${String(v)} not a member`);
                break;
            case 'value': {
                const inner = spec.elements.find(e => e.name === t.name)!;
                problems.push(...synthyProblems(spec, inner, v, `${where}.`));
                break;
            }
            case 'list':
                for (const [i, item] of (v as unknown[]).entries()) check({ ...f, optional: false }, t.element, item, `${where}[${i}]`);
                break;
            default:
                break;
        }
    };
    for (const f of el.fields) check(f, f.type, o[f.name], at + f.name);
    return problems;
}

describe('the spec of the orders model', () => {
    const spec = buildSpec(ordersDomain(), ordersScenario(), { domainFile: 'orders.domain' });
    const el = (name: string) => spec.elements.find(e => e.name === name)!;

    it('lists value types before entities, and the kinds in use', () => {
        // the orders example after M3: OrderLine an entity of the Order aggregate, LineRequest the value a command carries
        expect(spec.elements.map(e => e.kind)).toEqual(['value', 'value', 'value', 'value', 'entity', 'entity', 'entity', 'entity', 'entity']);
        expect(spec.elements.map(e => e.name).sort()).toEqual(['Address', 'Customer', 'EmailAddress', 'LineRequest', 'Money', 'Order', 'OrderLine', 'Payment', 'Product']);
        expect(spec.kinds).toEqual(['email', 'postcode']);
        expect(spec.currency).toBe('EUR');
        expect(spec.decimals).toBe(2);
    });

    it('reads kinds, patterns, bounds and the currency off the plan', () => {
        const email = field(el('EmailAddress'), 'value');
        expect(email.text).toMatchObject({ kind: 'email', pattern: '^[^@]+@[^@]+\\.[^@]+$' });
        expect(field(el('Money'), 'amount')).toMatchObject({ type: { of: 'decimal' }, number: { min: 0 } });
        expect(field(el('Money'), 'currency').text).toMatchObject({ currency: 'EUR', maxLength: 3 });
        expect(field(el('Address'), 'zipCode').text?.kind).toBe('postcode');
        expect(field(el('Customer'), 'shippingAddress')).toMatchObject({ type: { of: 'value', name: 'Address' }, optional: true });
        expect(field(el('Customer'), 'email')).toMatchObject({ type: { of: 'value', name: 'EmailAddress' }, unique: true });
    });

    it('weights states by the mix, references by id, collections inline', () => {
        const status = field(el('Order'), 'status');
        expect(status.role).toBe('state');
        expect(status.weights).toEqual({ draft: 0.04, confirmed: 0.08, shipped: 0.06, delivered: 0.72, cancelled: 0.1 });
        expect(field(el('Order'), 'customerId')).toMatchObject({ type: { of: 'reference', target: 'Customer' }, role: 'fk', optional: false });
        // a line is an individual of its own (an entity of the Order aggregate after M3), not a collection inline
        expect(el('Order').fields.some(f => f.name === 'lines')).toBe(false);
        expect(el('Order').notes).toContain('lines: OrderLine rows are individuals of their own, drawn with arbOrderLine({ orderId }).');
        expect(field(el('OrderLine'), 'productId')).toMatchObject({ type: { of: 'reference', target: 'Product' }, role: 'fk', optional: false });
        expect(field(el('Payment'), 'method').weights).toEqual({ creditCard: 0.6, paypal: 0.3, bankTransfer: 0.1 });
    });

    it('carries the derivations and invariants an individual holds, and names what it cannot', () => {
        expect(el('OrderLine').derivations.map(d => [d.target.join('.'), d.text])).toEqual([['total.amount', 'total.amount = productPrice.amount * quantity']]);
        expect(el('OrderLine').invariants.map(i => i.name)).toEqual(['positiveQuantity']);
        // the rollup the scenario declares, over lines that are individuals of their own: said, not derived
        expect(el('Order').derivations).toEqual([]);
        expect(el('Order').notes).toContain('rollup totalAmount.amount = sum(OrderLine.total.amount): OrderLine rows are individuals of their own; the sum holds across them, in synthy\'s data.');
        expect(el('Order').invariants.map(i => [i.name, i.enforcement])).toEqual(expect.arrayContaining([['orderTotalPositive', 'rejection'], ['maxOrderAmount', 'alert']]));
        // rules over the lines, which an order does not carry
        expect(el('Order').notes.some(n => n.includes('productMustBeAvailable') && n.includes('individuals of their own'))).toBe(true);
        expect(el('Order').notes.some(n => n.includes('maxOrderLines') && n.includes('individuals of their own'))).toBe(true);
        // rules through a reference or over another row
        expect(el('Payment').notes.some(n => n.includes('paymentMatchesOrder') && n.includes('through a reference'))).toBe(true);
        expect(el('Payment').notes.some(n => n.includes('bankTransferMinimum') && n.includes('another row'))).toBe(true);
        expect(el('Payment').invariants.map(i => i.name)).not.toContain('paymentMatchesOrder');
    });

    it('without a scenario, kinds still come from names and nothing is weighted', () => {
        const bare = buildSpec(ordersDomain());
        expect(bare.kinds).toEqual(['email', 'postcode']);
        expect(field(bare.elements.find(e => e.name === 'Order')!, 'status').weights).toBeUndefined();
        expect(bare.notes).toEqual([]);
    });
});

describe('the emitted fast-check module (orders)', () => {
    let spec: GeneratorSpec;
    let dir: string;
    let mod: Emitted;

    beforeAll(async () => {
        ({ spec, dir } = emit('orders', ordersDomain(), ordersScenario()));
        mod = await load(dir);
    });

    it('type-checks with strict settings against fast-check alone', () => {
        writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, noUnusedLocals: true, noEmit: true, skipLibCheck: true, types: [] }, include: ['*.ts'] }));
        const r = spawnSync(process.execPath, [resolve(root, 'node_modules/typescript/bin/tsc'), '-p', dir], { encoding: 'utf8' });
        expect(r.status, r.stdout + r.stderr).toBe(0);
        const code = readFileSync(join(dir, 'arbitraries.ts'), 'utf8');
        expect(code).not.toMatch(/from ['"]\.\.\//);
        expect(code).not.toContain('specy-synthy/');
    }, 120_000);

    it('every element: 1000 draws pass the emitted check and synthy\'s own validators', async () => {
        for (const el of spec.elements) {
            const xs = (await fc.sample(mod.arbitraries[el.name](), { numRuns: 1000 }));
            expect(xs).toHaveLength(1000);
            const bad = xs.map(x => rejections(mod.checks[el.name](x))).filter(p => p.length);
            expect(bad.slice(0, 3), `${el.name}: emitted check`).toEqual([]);
            const synthy = xs.map(x => synthyProblems(spec, el, x)).filter(p => p.length);
            expect(synthy.slice(0, 3), `${el.name}: synthy's validators`).toEqual([]);
        }
    }, 120_000);

    it('derives: a line\'s total is price × quantity (the sum over an order\'s lines, individuals of their own, is synthy\'s)', async () => {
        for (const l of (await fc.sample(mod.arbitraries.OrderLine(), { numRuns: 300 })) as Record<string, any>[]) expect(l.total.amount).toBeCloseTo(Math.round(l.productPrice.amount * l.quantity * 100) / 100, 2);
        for (const o of (await fc.sample(mod.arbitraries.Order(), { numRuns: 300 })) as Record<string, any>[]) expect(o.totalAmount.amount).toBeGreaterThanOrEqual(0);
    });

    it('draws one persona per individual: the email is the customer\'s name, the postcode the city\'s country', async () => {
        for (const c of (await fc.sample(mod.arbitraries.Customer(), { numRuns: 200 })) as Record<string, any>[]) {
            const first = String(c.name).split(' ')[0];
            const slug = first.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
            expect(String(c.email.value).startsWith(slug), `${c.name} / ${c.email.value}`).toBe(true);
            if (c.shippingAddress) expect(typeof c.shippingAddress.zipCode).toBe('string');
        }
    });

    it('follows the scenario\'s mix and takes the ids a test holds', async () => {
        const orders = (await fc.sample(mod.arbitraries.Order(), { numRuns: 2000 })) as Record<string, any>[];
        const delivered = orders.filter(o => o.status === 'delivered').length / orders.length;
        expect(delivered).toBeGreaterThan(0.62);
        expect(delivered).toBeLessThan(0.82);
        const arbOrder = mod.arbOrder as (opts: { customerId?: string[] }) => fc.Arbitrary<Record<string, unknown>>;
        for (const o of (await fc.sample(arbOrder({ customerId: ['a', 'b'] }), { numRuns: 50 }))) expect(['a', 'b']).toContain(o.customerId);
    });

    it('the emitted property test passes under vitest', () => {
        // CI runners colour vitest's output; the summary is matched without the escapes.
        const r = spawnSync(process.execPath, [resolve(root, 'node_modules/vitest/vitest.mjs'), 'run', '--root', dir, '--dir', dir, 'arbitraries.test.ts'], { encoding: 'utf8', cwd: dir, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } });
        const out = (r.stdout + r.stderr).replace(/\x1b\[[0-9;]*m/g, '');
        expect(r.status, out).toBe(0);
        // one property per element: nine after M3 (LineRequest)
        expect(out).toMatch(/Tests\s+9 passed/);
    }, 180_000);
});

describe('every example domain emits a module that draws', () => {
    for (const name of domains) {
        it(name, async () => {
            const { spec, dir } = emit(name, domainOf(name));
            const mod = await load(dir);
            expect(spec.elements.length).toBeGreaterThan(0);
            for (const el of spec.elements) {
                const xs = (await fc.sample(mod.arbitraries[el.name](), { numRuns: 40 }));
                const bad = xs.map(x => rejections(mod.checks[el.name](x))).filter(p => p.length);
                expect(bad.slice(0, 2), `${name}.${el.name}: emitted check`).toEqual([]);
                const synthy = xs.map(x => synthyProblems(spec, el, x)).filter(p => p.length);
                expect(synthy.slice(0, 2), `${name}.${el.name}: synthy's validators`).toEqual([]);
            }
        }, 120_000);
    }
});

describe('the emitted kinds agree with synthy\'s', () => {
    let mod: Emitted;
    const kinds = Object.keys(KIND_FUNCTIONS) as (keyof typeof KIND_FUNCTIONS)[];

    beforeAll(async () => {
        // a runtime with every kind, over the orders vocabulary
        const { dir: orders } = emit('orders', ordersDomain(), ordersScenario());
        const dir = join(out, 'kinds-all');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'vocabulary.ts'), readFileSync(join(orders, 'vocabulary.ts'), 'utf8'));
        writeFileSync(join(dir, 'kinds.ts'), runtimeText(kinds));
        mod = await load(dir, 'kinds.ts');
    });

    it('what the emitted generators draw, synthy\'s validators accept', async () => {
        const personas = (await fc.sample((mod.arbPersona as () => fc.Arbitrary<unknown>)(), { numRuns: 25 }));
        for (const k of kinds) {
            const { arb } = KIND_FUNCTIONS[k];
            const make = mod[arb] as (p: unknown) => fc.Arbitrary<string>;
            for (const p of personas) {
                for (const v of (await fc.sample(make(p), { numRuns: 12 }))) {
                    const why = (KINDS[k] as TextKind).problem?.(v);
                    expect(why, `${k}: ${v}`).toBeUndefined();
                }
            }
        }
    });

    it('what synthy generates, the emitted validators accept', () => {
        const anchor = new Anchor('codegen');
        for (const locale of ['fr-FR', 'de-DE', 'en-GB', 'es-ES', 'it-IT', 'nl-NL', 'en-US', 'intl']) {
            const vocab = Vocabulary.resolve(locale);
            for (const k of kinds) {
                const is = mod[KIND_FUNCTIONS[k].is] as (s: string) => boolean;
                const kind = KINDS[k] as TextKind;
                for (let i = 0; i < 40; i++) {
                    const rng = anchor.stream(locale, k, i);
                    const persona = vocab.persona(rng);
                    const v = kind.generate!(rng, { persona, prefix: '' });
                    expect(is(v), `${locale} ${k}: ${v}`).toBe(true);
                }
            }
        }
    });
});

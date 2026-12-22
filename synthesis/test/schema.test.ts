/**
 * The JSON Schema of the scenario document (schema/synth-scenario.schema.json,
 * a copy of the metamodels repo's src/schemas/) and synthy must agree, or an editor would
 * underline what synthy runs, or bless what synthy refuses.
 *
 *   1. synthy accepts ⇒ the schema accepts (no false alarm in an editor);
 *   2. the loader refuses ⇒ the schema refuses, except the few rules a JSON
 *      Schema cannot state (orders between fields, calendar dates), listed here;
 *   3. what the schema refuses beyond the loader, check refuses with its code.
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { parseScenario, ScenarioFormatError, SCENARIO_SCHEMA_ID } from '../src/scenario/load.js';
import { readDocument, readScenario, writeScenario } from '../src/scenario/format.js';
import { starterScenario } from '../src/scenario/starter.js';
import { check } from '../src/check/index.js';
import type { DomainModel } from '../src/domain/model.js';
import { ordersDomain } from './helpers.js';
import { scenarioDocument } from './arbitraries.js';

const root = resolve(import.meta.dirname, '..');
const schemaFile = resolve(root, 'schema/synth-scenario.schema.json');
const sourceFile = resolve(root, '../metamodels/src/schemas/synth-scenario.schema.json');
const schema = JSON.parse(readFileSync(schemaFile, 'utf8'));
// strictRequired only lints `required` inside oneOf/not branches; every other strict rule applies
const validate = new Ajv2020({ allErrors: true, strict: true, strictRequired: false }).compile(schema);
const schemaErrors = (doc: unknown) => (validate(doc) ? [] : (validate.errors ?? []).map(e => `${e.instancePath || '/'} ${e.message}`));
const orders = ordersDomain();
const ordersDoc = () => JSON.parse(readFileSync(resolve(root, 'examples/orders/orders.synth.json'), 'utf8')) as Record<string, any>;

/** What synthy says: refused by the loader (malformed), refused by check (with codes), or accepted. */
function synthy(doc: unknown): { loader: boolean; check: boolean; codes: string[] } {
    let s;
    try {
        s = parseScenario(doc);
    } catch (e) {
        if (e instanceof ScenarioFormatError) return { loader: false, check: false, codes: ['SYN-E022'] };
        throw e;
    }
    const report = check(orders, s);
    return { loader: true, check: report.ok, codes: report.conflicts.filter(c => c.severity === 'error').map(c => c.code) };
}

describe('the vendored schema', () => {
    it('is the schema the metamodels repo owns', () => {
        expect(schema.$id).toBe(SCENARIO_SCHEMA_ID);
        if (existsSync(sourceFile)) expect(readFileSync(schemaFile, 'utf8')).toBe(readFileSync(sourceFile, 'utf8'));
    });

    it('validates every scenario the examples and the starter produce', () => {
        expect(schemaErrors(ordersDoc())).toEqual([]);
        expect(schemaErrors(readScenarioText('orders.synth.yaml'))).toEqual([]);
        const dir = resolve(root, 'test/fixtures/domains');
        const names = readdirSync(dir).filter(f => f.endsWith('.domain.json'));
        expect(names.length).toBeGreaterThanOrEqual(11);
        for (const f of names) {
            const domain = JSON.parse(readFileSync(resolve(dir, f), 'utf8')) as DomainModel;
            const s = starterScenario(domain, { until: new Date(Date.UTC(2025, 6, 1)) });
            for (const format of ['json', 'yaml'] as const) {
                const doc = format === 'json' ? JSON.parse(writeScenario({ ...s, domain: f.replace('.json', '') }, 'json')) : rawYaml(writeScenario(s, 'yaml'));
                expect(schemaErrors(doc), `${f} ${format}`).toEqual([]);
            }
        }
    });

    it('accepts every document the loader accepts (random documents)', async () => {
        await fc.assert(
            fc.property(scenarioDocument, raw => {
                const s = parseScenario(raw);
                expect(schemaErrors(JSON.parse(writeScenario(s, 'json')))).toEqual([]);
                expect(schemaErrors(raw)).toEqual([]);
            }),
            { numRuns: 300 },
        );
    });
});

function readScenarioText(name: string): unknown {
    return rawYaml(readFileSync(resolve(root, 'examples/orders', name), 'utf8'));
}

/** The YAML tree as it is, before the loader normalises percentages: what an editor validates. */
function rawYaml(text: string): unknown {
    readScenario(text); // and synthy reads it
    return readDocument(text, { format: 'yaml' });
}

type Mutation = [label: string, mutate: (d: Record<string, any>) => void];

describe('the loader, check and the schema agree', () => {
    const run = (m: Mutation) => {
        const doc = ordersDoc();
        m[1](doc);
        return { label: m[0], schema: schemaErrors(doc), synthy: synthy(doc) };
    };

    it('all accept the forms the language allows', () => {
        const valid: Mutation[] = [
            ['the orders scenario', () => {}],
            ['percentage strings', d => { d.outcomes[2].values = { creditCard: '60%', paypal: '30%', bankTransfer: '10%' }; d.options.nullRate = '5%'; }],
            ['ISO and long-hand durations', d => { d.options.defaultDwell = 'PT2H30M'; d.options.dwell['draft->confirmed'] = '45 minutes'; }],
            ['a local copy of the schema in $schema', d => { d.$schema = '../../schema/synth-scenario.schema.json'; }],
            ['no $schema, no parser', d => { delete d.$schema; delete d.parser; }],
            ['requirement ids', d => { d.satisfies = ['REQ-ORD-001']; d.outcomes[3].satisfies = ['REQ-FIN-002', 'REQ-FIN-003']; }],
            ['options at their bounds', d => { d.options.alpha = 0.5; d.options.decimals = 0; d.options.nullRate = 1; }],
            ['a date-time horizon without offset (UTC)', d => { d.horizon = { from: '2025-01-01T00:00', to: '2025-07-01T00:00' }; }],
        ];
        for (const m of valid) {
            const r = run(m);
            expect(r.schema, r.label).toEqual([]);
            expect(r.synthy, r.label).toMatchObject({ loader: true, check: true });
        }
    });

    it('all refuse the structural mistakes', () => {
        const invalid: Mutation[] = [
            ['unknown top-level key', d => { d.seeed = 1; }],
            ['unknown population key', d => { d.populations[0].cout = 3; }],
            ['unknown outcome key', d => { d.outcomes[0].periods = 'month'; }],
            ['unknown kind', d => { d.outcomes[2].kind = 'shares'; }],
            ['count and per', d => { d.populations[0].per = 'Order'; }],
            ['per without cardinality', d => { delete d.populations[4].exactly; }],
            ['per with exactly and a range', d => { d.populations[4].min = 1; d.populations[4].max = 2; }],
            ['count with exactly', d => { d.populations[0].exactly = 2; }],
            ['fractional count', d => { d.populations[0].count = 2.5; }],
            ['unknown period', d => { d.outcomes[0].period = 'decade'; }],
            ['values not a map', d => { d.outcomes[1].values = [0.5, 0.5]; }],
            ['fraction as words', d => { d.outcomes[2].values.paypal = 'thirty percent'; }],
            ['fractional row counts', d => { d.outcomes[0].counts = Object.fromEntries(Object.keys(d.outcomes[0].values).map(k => [k, 200.5])); }],
            ['requirement id shape', d => { d.satisfies = ['ORD-1']; }],
            ['scenario name with a space', d => { d.name = 'Orders H1'; }],
            ['outcome name with a dash', d => { d.outcomes[0].name = 'monthly-revenue'; }],
            ['entity-qualified dwell key', d => { d.options.dwell['Order.draft->confirmed'] = '1d'; }],
            ['non-ISO horizon', d => { d.horizon.from = 'January 1, 2025'; }],
            ['non-ISO asOf', d => { d.asOf = '07/01/2025'; }],
            ['description not a string', d => { d.description = 42; }],
            ['empty domain', d => { d.domain = ''; }],
            ['a given with two sources', d => { d.givens = [{ entity: 'Product', csv: 'p.csv', json: 'p.json' }]; }],
            ['given rows not objects', d => { d.givens = [{ entity: 'Product', rows: [1, 2] }]; }],
            ['parser with an extra key', d => { d.parser.date = 'today'; }],
            ['rate per period without by', d => { d.outcomes[4].values = { '2025-01': 0.5 }; }],
            ['null description', d => { d.description = null; }],
        ];
        for (const m of invalid) {
            const r = run(m);
            expect(r.synthy.loader, `${r.label}: the loader should refuse it`).toBe(false);
            expect(r.schema.length, `${r.label}: the schema should refuse it`).toBeGreaterThan(0);
        }
    });

    it('what the schema refuses beyond the loader, check refuses with its code', () => {
        const semantic: [string, (d: Record<string, any>) => void, string][] = [
            ['share above 1', d => { d.outcomes[2].values = { creditCard: 1.2, paypal: -0.2 }; }, 'SYN-E007'],
            ['mix below 0', d => { d.outcomes[1].values = { delivered: 1.1, cancelled: -0.1 }; }, 'SYN-E008'],
            ['rate above 1', d => { d.outcomes[4].values = 1.5; }, 'SYN-E009'],
            ['percentage above 100', d => { d.outcomes[4].values = '150%'; }, 'SYN-E009'],
            ['alpha zero', d => { d.options.alpha = 0; }, 'SYN-E015'],
            ['curve alpha negative', d => { d.outcomes[0].alpha = -1; }, 'SYN-E011'],
            ['decimals beyond 9', d => { d.options.decimals = 12; }, 'SYN-E015'],
            ['fractional decimals', d => { d.options.decimals = 1.5; }, 'SYN-E015'],
            ['null rate above 1', d => { d.options.nullRate = 1.5; }, 'SYN-E015'],
            ['unreadable duration', d => { d.options.defaultDwell = '4 parsecs'; }, 'SYN-E015'],
            ['an empty ISO duration', d => { d.options.dwell['draft->confirmed'] = 'P'; }, 'SYN-E015'],
            ['period key shape', d => { d.outcomes[0].values['2025-1'] = 5; }, 'SYN-E010'],
            ['path shape', d => { d.outcomes[3].total = 'Order..totalAmount'; }, 'SYN-E006'],
            ['entity name with a space', d => { d.populations[0].entity = 'Cust omer'; }, 'SYN-E001'],
        ];
        for (const [label, mutate, code] of semantic) {
            const r = run([label, mutate]);
            expect(r.schema.length, `${label}: the schema should refuse it`).toBeGreaterThan(0);
            expect(r.synthy.loader, `${label}: structurally fine for the loader`).toBe(true);
            expect(r.synthy.codes, label).toContain(code);
        }
    });

    it('a JSON Schema cannot state these; the loader refuses them alone', () => {
        const loaderOnly: Mutation[] = [
            ['horizon from after to', d => { d.horizon = { from: '2025-07-01', to: '2025-01-01' }; }],
            ['min above max', d => { d.populations[3].min = 6; }],
            ['a date the calendar does not have', d => { d.horizon.to = '2025-02-30'; }],
        ];
        for (const m of loaderOnly) {
            const r = run(m);
            expect(r.schema, r.label).toEqual([]);
            expect(r.synthy.loader, r.label).toBe(false);
        }
    });
});

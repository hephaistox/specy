/**
 * One scenario document, three encodings: detection, the hardened YAML reader,
 * the canonical writer (same bytes as `specy-synth parse`, minus its parser
 * header), round trips between .synth, JSON and YAML, and a property over
 * random documents: read(write(s)) = s in both JSON and YAML.
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { detectFormat, readScenario, writeScenario, canonicalScenario, formatOfFile } from '../src/scenario/format.js';
import { parseScenario, ScenarioFormatError, SCENARIO_SCHEMA_ID } from '../src/scenario/load.js';
import { printScenario } from '../src/scenario/print.js';
import { check } from '../src/check/index.js';
import { ordersDomain } from './helpers.js';
import { scenarioDocument } from './arbitraries.js';

const root = resolve(import.meta.dirname, '..');
const examples = resolve(root, 'examples/orders');
const ordersJson = readFileSync(resolve(examples, 'orders.synth.json'), 'utf8');
const ordersYaml = readFileSync(resolve(examples, 'orders.synth.yaml'), 'utf8');
const ordersSynth = readFileSync(resolve(examples, 'orders.synth'), 'utf8');
const synthCli = process.env.SPECY_SYNTH_CLI ?? resolve(root, '../metamodels/src/langium/specy-domain/out/cli/synth.js');

/** The scenario as specy-synth parses .synth text (needs the metamodels repo built next to this checkout). */
function parseSynthText(text: string) {
    const dir = mkdtempSync(join(tmpdir(), 'synthy-format-'));
    try {
        copyFileSync(resolve(examples, 'orders.domain'), join(dir, 'orders.domain'));
        writeFileSync(join(dir, 's.synth'), text);
        const r = spawnSync(process.execPath, [synthCli, 'parse', join(dir, 's.synth'), '--strict'], { encoding: 'utf8' });
        if (r.status !== 0) throw new Error(r.stderr);
        return parseScenario(JSON.parse(r.stdout));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

const problemsOf = (fn: () => unknown): string[] => {
    try {
        fn();
    } catch (e) {
        if (e instanceof ScenarioFormatError) return e.problems;
        throw e;
    }
    return [];
};

describe('detectFormat', () => {
    it('trusts the file name first', () => {
        expect(detectFormat('{}', 'a.synth')).toBe('synth');
        expect(detectFormat('scenario X {}', 'a.synth.json')).toBe('json');
        expect(detectFormat('', 'a.synth.yaml')).toBe('yaml');
        expect(detectFormat('', 'a.YML')).toBe('yaml');
        expect(formatOfFile('a.txt')).toBeUndefined();
    });

    it('reads the content otherwise: scenario keyword, brace, else YAML', () => {
        expect(detectFormat(ordersSynth)).toBe('synth');
        expect(detectFormat('// a comment\n/* another\n */\nscenario X { }')).toBe('synth');
        expect(detectFormat('﻿  {"populations": []}')).toBe('json');
        expect(detectFormat(ordersYaml)).toBe('yaml');
        expect(detectFormat('populations: []')).toBe('yaml');
        expect(detectFormat('scenarios: 3')).toBe('yaml');
    });
});

describe('readScenario', () => {
    it('reads the orders scenario identically from JSON and YAML', () => {
        expect(readScenario(ordersYaml)).toEqual(readScenario(ordersJson));
        expect(readScenario(ordersJson).$schema).toBe(SCENARIO_SCHEMA_ID);
    });

    it('takes percentages wherever .synth does, and normalises them', () => {
        const s = readScenario(`populations: [{ entity: Payment, count: 10 }]
outcomes:
  - kind: share
    dimension: Payment.method
    values: { creditCard: 60%, paypal: "30%", bankTransfer: 0.1 }
options:
  nullRate: 5%
`);
        expect(s.outcomes![0]).toMatchObject({ values: { creditCard: 0.6, paypal: 0.3, bankTransfer: 0.1 } });
        expect(s.options!.nullRate).toBe(0.05);
    });

    it('keeps YAML 1.1 lookalikes as the strings they are in YAML 1.2', () => {
        const s = readScenario(`name: s
description: yes
seed: on
horizon: { from: 2025-01-01, to: 2025-07-01 }
populations: [{ entity: Product, count: 2 }]
outcomes:
  - kind: share
    dimension: Product.available
    values: { true: 0.9, false: 0.1 }
`);
        expect(s.description).toBe('yes');
        expect(s.seed).toBe('on');
        expect(s.horizon).toEqual({ from: '2025-01-01', to: '2025-07-01' });
        expect(s.outcomes![0]).toMatchObject({ values: { true: 0.9, false: 0.1 } });
        expect(check(ordersDomain(), s).conflicts.filter(c => c.severity === 'error')).toEqual([]);
    });

    it('refuses what would make a YAML file mean different things to different readers', () => {
        const cases: [string, string][] = [
            ['populations: []\npopulations: []\n', 'Map keys must be unique'],
            ['populations: []\n---\nname: x\n', 'multiple documents'],
            ['seed: !!timestamp 2025-01-01\npopulations: []\n', 'tag tag:yaml.org,2002:timestamp is not part of the YAML 1.2 core schema'],
            ['seed: !secret x\npopulations: []\n', 'tag !secret'],
            ['base: &b { entity: Order, count: 1 }\npopulations:\n  - <<: *b\n', 'merge keys (<<) are YAML 1.1'],
            ['populations:\n\t- entity: Order\n', 'YAML:'],
        ];
        for (const [text, expected] of cases) expect(problemsOf(() => readScenario(text)).join('\n'), text).toContain(expected);
    });

    it('accepts anchors and aliases, which mean the same thing everywhere', () => {
        const s = readScenario('dwell: &d 4h\npopulations: [{ entity: Order, count: 1 }]\noptions: { defaultDwell: *d }\n'.replace('dwell: &d 4h\n', 'description: &d 4h\n'));
        expect(s.options!.defaultDwell).toBe('4h');
    });

    it('names unknown keys and the closest known one', () => {
        expect(problemsOf(() => readScenario('{"seeed": 1, "populations": []}'))).toEqual(['scenario: unknown key "seeed". Did you mean "seed"?']);
        expect(problemsOf(() => readScenario('populations: [{ entity: Order, cout: 3 }]'))).toEqual([
            'populations[0] (Order): unknown key "cout". Did you mean "count"?',
            'populations[0] (Order): needs either count or per',
        ]);
        expect(problemsOf(() => readScenario('populations: []\noutcomes: [{ kind: shares }]'))[0]).toBe('outcomes[0].kind: one of curve, total, share, mix, rate, rollup. Did you mean "share"?');
    });

    it('reports JSON syntax errors with a position, and refuses .synth text', () => {
        expect(problemsOf(() => readScenario('{"populations": [}'))[0]).toMatch(/^JSON: .*(line 1|position 17)/);
        expect(problemsOf(() => readScenario(ordersSynth))[0]).toContain('is .synth: parse it with specy-synth');
    });
});

describe('writeScenario', () => {
    it('writes the same JSON bytes as specy-synth parse --pretty, minus its parser header', () => {
        const doc = JSON.parse(ordersJson);
        delete doc.parser;
        expect(writeScenario(readScenario(ordersJson), 'json')).toBe(JSON.stringify(doc, null, 2) + '\n');
    });

    it('writes the same YAML bytes as specy-synth parse -f yaml, minus its parser header', () => {
        const fromParser = ordersYaml
            .split('\n')
            .filter(l => !l.startsWith('# yaml-language-server'))
            .join('\n')
            .replace(/^parser:\n( {2}.*\n)+/m, '');
        expect(writeScenario(readScenario(ordersYaml), 'yaml')).toBe(fromParser);
    });

    for (const [name, check] of [
        ['rules', (doc: Record<string, any>) => expect(doc.distributions.some((d: { when?: unknown }) => d.when) && doc.vocabulary.grammars.length === 2).toBe(true)],
        ['links', (doc: Record<string, any>) => expect(doc.distributions.map((d: { shape: string; source?: string }) => [d.shape, d.source])).toEqual([['from', 'Order.customer.shippingAddress'], ['among', undefined]])],
    ] as const) {
        it.skipIf(!existsSync(synthCli))(`writes the same bytes as specy-synth parse for ${name}.synth, and prints .synth it parses back`, () => {
            const text = readFileSync(resolve(examples, `${name}.synth`), 'utf8');
            const dir = mkdtempSync(join(tmpdir(), 'synthy-format-'));
            try {
                copyFileSync(resolve(examples, 'orders.domain'), join(dir, 'orders.domain'));
                writeFileSync(join(dir, `${name}.synth`), text);
                const run = (...args: string[]) => {
                    const r = spawnSync(process.execPath, [synthCli, 'parse', join(dir, `${name}.synth`), '--strict', ...args], { encoding: 'utf8' });
                    if (r.status !== 0) throw new Error(r.stderr);
                    return r.stdout;
                };
                const json = run('--pretty');
                const yaml = run('-f', 'yaml');
                const doc = JSON.parse(json);
                delete doc.parser;
                check(doc);
                expect(writeScenario(readScenario(json), 'json')).toBe(JSON.stringify(doc, null, 2) + '\n');
                expect(writeScenario(readScenario(yaml), 'yaml')).toBe(yaml.replace(/^parser:\n( {2}.*\n)+/m, ''));
                const printed = parseSynthText(printScenario(readScenario(json)));
                expect(canonicalScenario(printed, { schema: false })).toEqual(canonicalScenario(readScenario(json), { schema: false }));
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        });
    }

    it('is canonical: $schema first, one key order, no parser, no empty blocks', () => {
        const s = parseScenario({ populations: [{ count: 3, entity: 'Order' }], outcomes: [], options: {}, name: 'n', parser: { name: 'specy-synth', version: '1.3.0' } });
        expect(writeScenario(s, 'json')).toBe(`{
  "$schema": "${SCENARIO_SCHEMA_ID}",
  "name": "n",
  "populations": [
    {
      "entity": "Order",
      "count": 3
    }
  ]
}
`);
        expect(Object.keys(canonicalScenario(s, { schema: false }))).toEqual(['name', 'populations']);
        expect(writeScenario(s, 'yaml', { modeline: 'schema.json' }).split('\n')[0]).toBe('# yaml-language-server: $schema=schema.json');
    });

    it('quotes every scalar a YAML 1.1 reader would retype', () => {
        const s = parseScenario({
            description: 'yes',
            seed: 'on',
            populations: [{ entity: 'Order', count: 1 }],
            givens: [{ entity: 'Country', rows: [{ code: 'NO', since: '2025-01-01', ratio: '1:20', '<<': 'x', plain: 'Oslo' }] }],
        });
        const yaml = writeScenario(s, 'yaml');
        for (const quoted of ['description: "yes"', 'seed: "on"', 'code: "NO"', 'since: "2025-01-01"', 'ratio: "1:20"', '"<<": x', 'plain: Oslo']) expect(yaml).toContain(quoted);
        expect(readScenario(yaml)).toEqual({ ...s, $schema: SCENARIO_SCHEMA_ID });
    });
});

describe('round trips', () => {
    it('json → yaml → json is the identity on the orders scenario', () => {
        const s = readScenario(ordersJson);
        const yaml = writeScenario(s, 'yaml');
        const json = writeScenario(readScenario(yaml), 'json');
        expect(readScenario(json)).toEqual({ ...s, parser: undefined });
        expect(writeScenario(readScenario(json), 'yaml')).toBe(yaml);
    });

    it.skipIf(!existsSync(synthCli))('.synth → yaml → .synth → yaml keeps the bytes', () => {
        const fromSynth = parseSynthText(ordersSynth);
        const yaml = writeScenario(fromSynth, 'yaml');
        const again = parseSynthText(writeScenario(readScenario(yaml), 'synth'));
        expect(writeScenario(again, 'yaml')).toBe(yaml);
    });

    it('read(write(s)) = s for random documents, in JSON and in YAML', async () => {
        await fc.assert(
            fc.property(scenarioDocument, raw => {
                const s = parseScenario(raw);
                const expected = JSON.parse(JSON.stringify({ ...s, $schema: SCENARIO_SCHEMA_ID, parser: undefined }));
                for (const format of ['json', 'yaml'] as const) {
                    const text = writeScenario(s, format);
                    const back = readScenario(text, { format });
                    expect(JSON.parse(JSON.stringify(back))).toEqual(expected);
                    expect(writeScenario(back, format)).toBe(text);
                }
            }),
            { numRuns: 400 },
        );
    });
});

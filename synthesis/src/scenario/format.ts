/**
 * One scenario document, three encodings.
 *
 *   .synth  the language people edit, with dot-paths checked in the editor
 *           (parsed by specy-synth; printed by printScenario)
 *   JSON    what programs store and exchange
 *   YAML    the same tree, for people who prefer it to JSON and for LLMs
 *
 * The document is the one `specy-synth parse` emits and
 * schema/synth-scenario.schema.json describes. YAML is never a second language:
 * no YAML-only construct, outcomes stay an array discriminated by `kind`.
 *
 * Reading YAML follows the 1.2 core schema (2025-01-01 and `yes` stay strings)
 * and refuses what would make a file mean different things to different
 * readers: duplicate keys, several documents, tags outside the core schema
 * (!!timestamp, !!binary, custom tags), YAML 1.1 merge keys (<<). Writing is
 * canonical: one key order (the parser's), two-space indentation, block style,
 * no anchors, and double quotes on every scalar a YAML 1.1 reader such as
 * PyYAML would retype. The same scenario gives the same bytes from synthy and
 * from `specy-synth parse`, minus the parser header only the parser writes.
 */
import { Document, LineCounter, parseDocument, visit } from 'yaml';
import type { Given, Options, Outcome, Population, Scenario, VocabularyDecl } from './model.js';
import { parseScenario, ScenarioFormatError, SCENARIO_SCHEMA_ID } from './load.js';
import { printScenario } from './print.js';

export type ScenarioFormat = 'synth' | 'json' | 'yaml';

export const SCENARIO_FORMATS: ScenarioFormat[] = ['synth', 'json', 'yaml'];

/** The format a file name says: .synth, .json (incl. .synth.json), .yaml / .yml (incl. .synth.yaml). */
export function formatOfFile(fileName: string): ScenarioFormat | undefined {
    const f = fileName.toLowerCase();
    if (f.endsWith('.synth')) return 'synth';
    if (f.endsWith('.json')) return 'json';
    if (f.endsWith('.yaml') || f.endsWith('.yml')) return 'yaml';
    return undefined;
}

/** The file extension a format is written with: orders.synth, orders.synth.json, orders.synth.yaml. */
export function scenarioExtension(format: ScenarioFormat): string {
    return format === 'synth' ? '.synth' : `.synth.${format}`;
}

/** By file name first, then by content: `scenario …` is .synth, `{` is JSON, anything else YAML. */
export function detectFormat(text: string, fileName?: string): ScenarioFormat {
    const named = fileName ? formatOfFile(fileName) : undefined;
    if (named) return named;
    let body = text.replace(/^﻿/, '');
    // .synth comments (// and /* */) may precede the scenario keyword; a YAML comment starts with #
    for (;;) {
        const trimmed = body.replace(/^\s+/, '');
        if (trimmed.startsWith('//')) body = trimmed.replace(/^\/\/[^\n]*/, '');
        else if (trimmed.startsWith('/*')) body = trimmed.replace(/^\/\*[\s\S]*?(\*\/|$)/, '');
        else {
            body = trimmed;
            break;
        }
    }
    if (/^scenario\b/.test(body)) return 'synth';
    if (body.startsWith('{')) return 'json';
    return 'yaml';
}

export interface ReadOptions {
    /** Skip detection. */
    format?: ScenarioFormat;
    /** Used for detection and in messages. */
    fileName?: string;
}

/**
 * Read a JSON or YAML scenario into the validated `Scenario` (the loader's
 * structural checks included). `.synth` text needs the specy-synth parser:
 * the CLI spawns it, the browser calls SpecyDomainLangium.parseSynth.
 */
export function readScenario(text: string, opts: ReadOptions = {}): Scenario {
    return parseScenario(readDocument(text, opts));
}

/** The raw document tree of a JSON or YAML scenario, before the loader's checks. */
export function readDocument(text: string, opts: ReadOptions = {}): unknown {
    const format = opts.format ?? detectFormat(text, opts.fileName);
    if (format === 'synth') {
        throw new ScenarioFormatError([`${opts.fileName ?? 'the text'} is .synth: parse it with specy-synth (synthy does so on the command line; in a browser, SpecyDomainLangium.parseSynth)`]);
    }
    return format === 'json' ? readJson(text) : readYaml(text);
}

function readJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch (e) {
        const msg = String((e as Error).message);
        throw new ScenarioFormatError([`JSON: ${msg}${/line \d+/.test(msg) ? '' : jsonErrorPosition(text, msg)}`]);
    }
}

/**
 * Where JSON.parse failed. Older engines say "at position 17"; newer ones quote
 * the text instead, so ask the YAML parser (JSON is a subset of YAML 1.2), which
 * reports a line and column for most JSON syntax errors.
 */
function jsonErrorPosition(text: string, msg: string): string {
    const lineCounter = new LineCounter();
    const pos = /position (\d+)/.exec(msg);
    let offset = pos ? Number(pos[1]) : parseDocument(text, { schema: 'json', lineCounter }).errors[0]?.pos?.[0];
    if (offset === undefined) return '';
    if (pos) {
        const before = text.slice(0, offset);
        return ` (line ${before.split('\n').length}, column ${offset - before.lastIndexOf('\n')})`;
    }
    const { line, col } = lineCounter.linePos(offset);
    return ` (line ${line}, column ${col})`;
}

/** The tags of the YAML 1.2 core schema; anything else would let a file smuggle in a type the document does not have. */
const CORE_TAGS = new Set(['str', 'int', 'float', 'bool', 'null', 'map', 'seq'].map(t => `tag:yaml.org,2002:${t}`));

function readYaml(text: string): unknown {
    const lineCounter = new LineCounter();
    const doc = parseDocument(text, { version: '1.2', schema: 'core', uniqueKeys: true, lineCounter, prettyErrors: false });
    const problems: string[] = [];
    const at = (offset: number | undefined) => {
        if (offset === undefined) return '';
        const { line, col } = lineCounter.linePos(offset);
        return ` (line ${line}, column ${col})`;
    };
    for (const e of [...doc.errors, ...doc.warnings]) problems.push(`YAML: ${e.message.split('\n')[0]}${/line \d+/.test(e.message) ? '' : at(e.pos?.[0])}`);
    visit(doc, {
        Node(_key, node) {
            if (node.tag && !CORE_TAGS.has(node.tag)) problems.push(`YAML: tag ${node.tag} is not part of the YAML 1.2 core schema; write the value plainly${at(node.range?.[0])}`);
        },
        Pair(_key, pair) {
            const k = pair.key as { value?: unknown; type?: string; range?: [number, number, number] } | null;
            if (k && k.value === '<<' && k.type === 'PLAIN') problems.push(`YAML: merge keys (<<) are YAML 1.1; write the keys out${at(k.range?.[0])}`);
        },
    });
    if (problems.length) throw new ScenarioFormatError(problems);
    return doc.toJS({ maxAliasCount: 100 });
}

export interface WriteOptions {
    /** The `$schema` to write: the scenario schema by default; false leaves it out. */
    schema?: string | false;
    /** YAML only: a first line `# yaml-language-server: $schema=<modeline>`, so an editor validates the file offline. */
    modeline?: string;
    /** `.synth` only: `domain-source` when the scenario has no `domain`. */
    domain?: string;
}

/** The scenario in one of the three encodings. JSON and YAML are canonical; `.synth` is printScenario. */
export function writeScenario(s: Scenario, format: ScenarioFormat, opts: WriteOptions = {}): string {
    if (format === 'synth') return printScenario(s, { domain: opts.domain });
    const doc = canonicalScenario(s, opts);
    if (format === 'json') return JSON.stringify(doc, null, 2) + '\n';
    const body = toYaml(doc);
    return opts.modeline ? `# yaml-language-server: $schema=${opts.modeline}\n${body}` : body;
}

const ORDER = {
    top: ['$schema', 'parser', 'name', 'description', 'domain', 'requirementsSource', 'satisfies', 'seed', 'horizon', 'asOf', 'populations', 'outcomes', 'givens', 'vocabulary', 'distributions', 'options'],
    population: ['entity', 'count', 'per', 'exactly', 'min', 'max', 'since', 'clock', 'description'],
    outcome: {
        curve: ['kind', 'name', 'measure', 'by', 'period', 'alpha', 'values', 'counts', 'description', 'satisfies'],
        total: ['kind', 'name', 'measure', 'value', 'alpha', 'description', 'satisfies'],
        share: ['kind', 'name', 'dimension', 'given', 'values', 'description', 'satisfies'],
        mix: ['kind', 'name', 'machine', 'values', 'description', 'satisfies'],
        rate: ['kind', 'name', 'predicate', 'by', 'period', 'values', 'description', 'satisfies'],
        rollup: ['kind', 'name', 'total', 'parts', 'description', 'satisfies'],
    } as Record<Outcome['kind'], string[]>,
    given: ['entity', 'rows', 'csv', 'json', 'columns', 'description'],
    vocabulary: ['locale', 'pack', 'words', 'grammars', 'bindings'],
    words: ['field', 'file', 'values', 'description'],
    grammars: ['field', 'file', 'rules', 'by', 'description'],
    bindings: ['target', 'kind', 'description'],
    distribution: ['field', 'when', 'shape', 'median', 'sigma', 'exponent', 'source', 'values', 'description'],
    when: ['field', 'value'],
    options: ['alpha', 'decimals', 'nullRate', 'defaultDwell', 'dwell', 'reactionLatency', 'rejections'],
};

/**
 * The document in canonical form: `$schema` first, keys in one order, nothing
 * undefined, no empty outcomes, givens or options, and no `parser` header
 * (provenance that only specy-synth writes).
 */
export function canonicalScenario(s: Scenario, opts: Pick<WriteOptions, 'schema'> = {}): Record<string, unknown> {
    const schema = opts.schema === undefined ? SCENARIO_SCHEMA_ID : opts.schema;
    const options = s.options && Object.values(s.options).some(v => v !== undefined) ? ordered(s.options as Options & Record<string, unknown>, ORDER.options) : undefined;
    return ordered(
        {
            ...s,
            $schema: schema === false ? undefined : schema,
            parser: undefined,
            horizon: s.horizon ? { from: s.horizon.from, to: s.horizon.to } : undefined,
            populations: s.populations.map((p: Population) => ordered(p as unknown as Record<string, unknown>, ORDER.population)),
            outcomes: s.outcomes?.length ? s.outcomes.map(o => ordered(o as unknown as Record<string, unknown>, ORDER.outcome[o.kind] ?? Object.keys(o))) : undefined,
            givens: s.givens?.length ? s.givens.map((g: Given) => ordered(g as unknown as Record<string, unknown>, ORDER.given)) : undefined,
            vocabulary: vocabularyOf(s.vocabulary),
            distributions: s.distributions?.length ? s.distributions.map(d => ordered({ ...d, when: d.when ? ordered(d.when as unknown as Record<string, unknown>, ORDER.when) : undefined } as unknown as Record<string, unknown>, ORDER.distribution)) : undefined,
            options,
        } as Record<string, unknown>,
        ORDER.top,
    );
}

function vocabularyOf(v: VocabularyDecl | undefined): Record<string, unknown> | undefined {
    if (!v || (v.locale === undefined && v.pack === undefined && !v.words?.length && !v.grammars?.length && !v.bindings?.length)) return undefined;
    return ordered(
        {
            ...v,
            words: v.words?.length ? v.words.map(w => ordered(w as unknown as Record<string, unknown>, ORDER.words)) : undefined,
            grammars: v.grammars?.length ? v.grammars.map(g => ordered(g as unknown as Record<string, unknown>, ORDER.grammars)) : undefined,
            bindings: v.bindings?.length ? v.bindings.map(b => ordered(b as unknown as Record<string, unknown>, ORDER.bindings)) : undefined,
        } as Record<string, unknown>,
        ORDER.vocabulary,
    );
}

/** Known keys in order, then any others (the loader refuses those, the writer does not invent order for them). */
function ordered(o: Record<string, unknown>, keys: string[]): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
    for (const k of Object.keys(o)) if (!keys.includes(k) && o[k] !== undefined) out[k] = o[k];
    return out;
}

/**
 * Plain scalars a YAML 1.1 reader (PyYAML, older tools) would read as a boolean,
 * null, number, date or merge key. The 1.2 core schema the writer follows
 * already quotes 1.2's own (true, 12, 0x1F); these are quoted on top.
 * Kept identical to toYaml in the metamodels repo's specy-synth CLI.
 */
const YAML11_RETYPED = /^(y|n|yes|no|on|off|true|false|null|~|<<|[-+]?(0b[01_]+|0x[0-9a-fA-F_]+|0[0-7_]+|[0-9][0-9_]*(:[0-5]?[0-9])+(\.[0-9_]*)?|[0-9][0-9_]*(\.[0-9_]*)?([eE][-+]?[0-9]+)?|\.[0-9_]+([eE][-+]?[0-9]+)?|\.inf)|\.nan|\d{4}-\d{1,2}-\d{1,2}([Tt ].*)?)$/i;

export function toYaml(value: unknown): string {
    const doc = new Document(value, { version: '1.2' });
    visit(doc, {
        Scalar(_key, node) {
            if (typeof node.value === 'string' && YAML11_RETYPED.test(node.value)) node.type = 'QUOTE_DOUBLE';
        },
    });
    return doc.toString({ indent: 2, lineWidth: 0, minContentWidth: 0 });
}

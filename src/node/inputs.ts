/**
 * Reading what the CLI and the MCP server are given: the parsed model, a
 * scenario in any encoding, an output folder. Node only (files, the Langium
 * parsers as child processes).
 */
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import type { DomainModel } from '../domain/model.js';
import { parserCompatibility } from '../domain/parser-version.js';
import { parseScenario, ScenarioFormatError, SCENARIO_FORMAT_CODE } from '../scenario/load.js';
import { givenOrigin, type Scenario, type Given } from '../scenario/model.js';
import type { VocabularyPack } from '../vocab/index.js';
import { formatOfFile, readScenario, type ScenarioFormat } from '../scenario/format.js';
import { parseCsv, coerceCell } from '../emit/csv.js';
import { fromJsonRows } from '../emit/json.js';
import type { Column, Dataset, Manifest, Table, TableFormat } from '../emit/dataset.js';
import type { Question } from '../verify/questions.js';
import type { Certificate } from '../verify/certificate.js';

/** A problem with what was given: a missing file, an unreadable document, a refused model. */
export class InputError extends Error {
    constructor(message: string, readonly code?: string, readonly problems?: string[], readonly diagnostics?: Diagnostic[]) {
        super(message);
        this.name = 'InputError';
    }
}

/** One diagnostic of the .synth parser: where, how bad, its SYN code when it has one. */
export interface Diagnostic {
    line: number;
    column: number;
    severity: 'error' | 'warning' | 'info' | 'hint';
    code?: string;
    message: string;
}

const DIAGNOSTIC = /^.*?:(\d+):(\d+) \[(error|warning|info|hint)(?: (SYN-[EW]\d{3}))?\] (.*)$/;

/** The diagnostics `specy-synth` prints, one per line: `<file>:<line>:<col> [error SYN-E003] message`. */
export function parseDiagnostics(output: string): Diagnostic[] {
    const out: Diagnostic[] = [];
    for (const line of output.split('\n')) {
        const m = DIAGNOSTIC.exec(line.trim());
        if (m) out.push({ line: Number(m[1]), column: Number(m[2]), severity: m[3] as Diagnostic['severity'], ...(m[4] ? { code: m[4] } : {}), message: m[5] });
    }
    return out;
}

export interface InputOptions {
    /** Path to specy-domain's out/cli/index.js; synth.js is looked up next to it. */
    parser?: string;
    /** Notes about fallbacks taken (a parsed copy read instead of a .domain, say). */
    note?: (message: string) => void;
}

export function findParser(explicit?: string): string | undefined {
    const candidates = [
        explicit,
        process.env.SPECY_DOMAIN_CLI,
        path.resolve(process.cwd(), '../specy-skill/src/langium/specy-domain/out/cli/index.js'),
        path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../specy-skill/src/langium/specy-domain/out/cli/index.js'),
    ].filter((p): p is string => !!p);
    return candidates.find(p => existsSync(p));
}

/** The .synth parser ships next to the .domain parser: out/cli/synth.js beside out/cli/index.js. */
export function findSynthParser(explicit?: string): string | undefined {
    const domainParser = findParser(explicit);
    const candidates = [process.env.SPECY_SYNTH_CLI, domainParser && path.join(path.dirname(domainParser), 'synth.js')].filter((p): p is string => !!p);
    return candidates.find(p => existsSync(p));
}

export const isSynth = (file: string) => file.endsWith('.synth');
const isYaml = (file: string) => /\.ya?ml$/i.test(file);

export function readJson(file: string, what: string): unknown {
    if (!existsSync(file)) throw new InputError(`${what} file not found: ${file}`);
    try {
        return JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
        throw new InputError(`${file} is not valid JSON: ${(e as Error).message}`);
    }
}

/** The domain JSON or YAML (`specy-domain parse -f yaml`). */
function readModel(file: string): unknown {
    if (!isYaml(file)) return readJson(file, 'domain');
    if (!existsSync(file)) throw new InputError(`domain file not found: ${file}`);
    try {
        return parseYaml(readFileSync(file, 'utf8'), { schema: 'core', maxAliasCount: 100 });
    } catch (e) {
        throw new InputError(`${file} is not valid YAML: ${(e as Error).message.split('\n')[0]}`);
    }
}

/**
 * A .domain parsed by specy-domain, or the model it already parsed (JSON or YAML).
 * A missing .domain, or one no parser can read here, falls back to a parsed copy
 * next to it (orders.domain.json, orders.domain.yaml), which is how a scenario
 * travels without specy-skill.
 */
export function loadDomain(file: string, opts: InputOptions = {}): DomainModel {
    let model: DomainModel;
    if (file.endsWith('.domain')) {
        const parser = findParser(opts.parser);
        const parsedCopy = ['.json', '.yaml', '.yml'].map(ext => file + ext).find(f => existsSync(f));
        if ((!parser || !existsSync(file)) && parsedCopy) {
            opts.note?.(`${!existsSync(file) ? `${file} not found` : 'no specy-domain parser here'}; reading ${parsedCopy}.`);
            return loadDomain(parsedCopy, opts);
        }
        if (!parser) throw new InputError(`Cannot parse ${file}: no specy-domain parser found. Pass --parser <path to out/cli/index.js> or set SPECY_DOMAIN_CLI, or put the parsed model next to it (${path.basename(file)}.json).`);
        if (!existsSync(file)) throw new InputError(`domain file not found: ${file}`);
        const r = spawnSync(process.execPath, [parser, 'parse', path.resolve(file), '--strict'], { encoding: 'utf8', maxBuffer: 1 << 28 });
        if (r.status !== 0) throw new InputError(`specy-domain could not parse ${file}:\n${(r.stderr || r.stdout).trim()}`);
        model = JSON.parse(r.stdout) as DomainModel;
    } else {
        model = readModel(file) as DomainModel;
    }
    const compat = parserCompatibility(model);
    if (!compat.ok) throw new InputError(`${file}: ${compat.message}\n  remedy: ${compat.remedy}`, 'SYN-E021');
    return model;
}

/** `specy-synth parse --strict`: the .synth is checked against its domain-source before synthy sees it. */
function parseSynthFile(file: string, opts: InputOptions): unknown {
    const parser = findSynthParser(opts.parser);
    if (!parser) throw new InputError(`Cannot parse ${file}: no specy-synth parser found. Build specy-skill/src/langium/specy-domain, or pass --parser <path to out/cli/index.js> (synth.js is looked up next to it), or give the scenario as JSON or YAML.`);
    if (!existsSync(file)) throw new InputError(`scenario file not found: ${file}`);
    const r = spawnSync(process.execPath, [parser, 'parse', path.resolve(file), '--strict'], { encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.status !== 0) {
        const output = (r.stderr || r.stdout).trim();
        const diagnostics = parseDiagnostics(output);
        const problems = diagnostics.map(d => `${d.line}:${d.column} [${d.severity}${d.code ? ` ${d.code}` : ''}] ${d.message}`);
        throw new InputError(`specy-synth could not parse ${file}:\n${output}`, diagnostics.find(d => d.severity === 'error')?.code, problems.length ? problems : undefined, diagnostics.length ? diagnostics : undefined);
    }
    return JSON.parse(r.stdout);
}

/** The scenario in any encoding, validated. Givens' CSV and JSON files are read in unless `keepFiles` (convert keeps them as references). */
export function loadScenario(file: string, opts: InputOptions & { keepFiles?: boolean } = {}): Scenario {
    let scenario: Scenario;
    try {
        if (isSynth(file)) scenario = parseScenario(parseSynthFile(file, opts));
        else {
            if (!existsSync(file)) throw new InputError(`scenario file not found: ${file}`);
            scenario = readScenario(readFileSync(file, 'utf8'), { fileName: file, format: formatOfFile(file) ?? undefined });
        }
    } catch (e) {
        if (e instanceof ScenarioFormatError) throw new InputError(`${file}: ${e.message}`, SCENARIO_FORMAT_CODE, e.problems);
        throw e;
    }
    if (!opts.keepFiles) resolveGivens(scenario, path.dirname(path.resolve(file)));
    return scenario;
}

/** A JSON or YAML scenario given as text (the MCP server's inline form); givens' files resolve against `baseDir`. */
export function loadScenarioText(text: string, format: Exclude<ScenarioFormat, 'synth'> | undefined, baseDir: string): Scenario {
    let scenario: Scenario;
    try {
        scenario = readScenario(text, { format });
    } catch (e) {
        if (e instanceof ScenarioFormatError) throw new InputError(`scenario: ${e.message}`, SCENARIO_FORMAT_CODE, e.problems);
        throw e;
    }
    resolveGivens(scenario, baseDir);
    return scenario;
}

function resolveGivens(scenario: Scenario, dir: string): void {
    for (const g of scenario.givens ?? []) resolveGiven(g, dir);
    resolveVocabulary(scenario, dir);
}

function resolveGiven(g: Given, dir: string): void {
    if (g.rows) return;
    if (g.json) {
        const rows = readJson(path.resolve(dir, g.json), `given ${g.entity}`);
        if (!Array.isArray(rows)) throw new InputError(`given ${g.entity}: ${g.json} must hold a JSON array of objects, one per row`);
        givenOrigin.set(g, g.json);
        g.rows = rows as Record<string, unknown>[];
        delete g.json;
    } else if (g.csv) {
        const file = path.resolve(dir, g.csv);
        if (!existsSync(file)) throw new InputError(`given ${g.entity}: file not found: ${file}`);
        const { header, rows } = parseCsv(readFileSync(file, 'utf8'));
        givenOrigin.set(g, g.csv);
        g.rows = rows.map(r => Object.fromEntries(header.map((h, i) => [h, r[i] === '' || r[i] === undefined ? null : r[i]])));
        delete g.csv;
    }
}

/** A pack file becomes the pack document; a word list file becomes its values (one per line, or a JSON array). */
function resolveVocabulary(scenario: Scenario, dir: string): void {
    const v = scenario.vocabulary;
    if (!v) return;
    if (typeof v.pack === 'string') {
        const pack = readJson(path.resolve(dir, v.pack), 'vocabulary pack');
        if (!pack || typeof pack !== 'object' || Array.isArray(pack)) throw new InputError(`vocabulary: ${v.pack} must hold a JSON object (a vocabulary pack)`);
        v.pack = pack as VocabularyPack;
    }
    for (const w of v.words ?? []) {
        if (w.values || w.file === undefined) continue;
        const file = path.resolve(dir, w.file);
        if (!existsSync(file)) throw new InputError(`vocabulary: word list of ${w.field}: file not found: ${file}`);
        if (/\.json$/i.test(file)) {
            const list = readJson(file, `word list of ${w.field}`);
            if (!Array.isArray(list) || list.some(x => typeof x !== 'string')) throw new InputError(`vocabulary: ${w.file} must hold a JSON array of strings`);
            w.values = list as string[];
        } else {
            w.values = readFileSync(file, 'utf8').split(/\r?\n/).map(l => l.trim()).filter(l => l !== '' && !l.startsWith('#'));
        }
        delete w.file;
    }
}

export interface Inputs {
    domain: DomainModel;
    scenario: Scenario;
    /** The scenario file, when there is one: requirements-source and givens resolve next to it. */
    scenarioFile?: string;
    /** The model file actually read. */
    domainFile?: string;
}

/**
 * The model and the scenario. A scenario names its model (domain-source in
 * .synth, the `domain` key in JSON and YAML), resolved relative to the scenario
 * file, so `domain` may be omitted.
 */
export function loadInputs(given: { domain?: string; scenario: string }, opts: InputOptions = {}): Inputs {
    const scenario = loadScenario(given.scenario, opts);
    if (given.domain) {
        if (scenario.domain && path.basename(scenario.domain, '.domain') !== path.basename(given.domain).replace(/\.domain(\.json|\.ya?ml)?$/, '')) {
            opts.note?.(`${given.scenario} was written against ${scenario.domain}; checking it against ${given.domain}.`);
        }
        return { domain: loadDomain(given.domain, opts), scenario, scenarioFile: given.scenario, domainFile: given.domain };
    }
    if (!scenario.domain) throw new InputError(`${given.scenario} names no model (domain-source in .synth, "domain" in JSON or YAML); pass the domain explicitly.`);
    const domainFile = path.resolve(path.dirname(path.resolve(given.scenario)), scenario.domain);
    return { domain: loadDomain(domainFile, opts), scenario, scenarioFile: given.scenario, domainFile };
}

function readTable(dir: string, t: Manifest['tables'][number], format: TableFormat): Table {
    const known: Column[] = t.columns.map(c => ({ name: c.name, type: c.type, path: [c.name], nullable: true }));
    if (format === 'json') {
        const rows = readJson(path.join(dir, `${t.name}.json`), 'table') as Record<string, unknown>[];
        return { name: t.name, entity: t.entity, columns: known, rows: fromJsonRows(known, rows) };
    }
    const file = path.join(dir, `${t.name}.csv`);
    if (!existsSync(file)) throw new InputError(`table file not found: ${file}`);
    const { header, rows } = parseCsv(readFileSync(file, 'utf8'));
    const columns = header.map(h => known.find(c => c.name === h) ?? ({ name: h, type: 'string', path: [h], nullable: true } as Column));
    return { name: t.name, entity: t.entity, columns, rows: rows.map(r => Object.fromEntries(columns.map((c, i) => [c.name, coerceCell(r[i] ?? '', c.type)]))) };
}

export interface OutputFolder {
    dir: string;
    manifest: Manifest & { plan: Dataset['plan'] };
    questions: Question[];
    format: TableFormat;
    /** The certificate written there, when there is one. */
    certificate?: Certificate;
    /** The tables, read only when asked for. */
    dataset?: Dataset;
}

/** What `synthy generate` wrote: manifest, questions, certificate, and the tables when `tables` is set. */
export function readOutputFolder(dir: string, opts: { tables?: boolean } = {}): OutputFolder {
    const abs = path.resolve(dir);
    if (!existsSync(path.join(abs, 'manifest.json'))) throw new InputError(`${dir} holds no manifest.json: not a folder synthy generate wrote`);
    const manifest = readJson(path.join(abs, 'manifest.json'), 'manifest') as OutputFolder['manifest'];
    const questions = readJson(path.join(abs, 'questions.json'), 'questions') as Question[];
    const format: TableFormat = manifest.format ?? 'csv';
    const certFile = path.join(abs, 'certificate.json');
    const certificate = existsSync(certFile) ? (readJson(certFile, 'certificate') as Certificate) : undefined;
    const folder: OutputFolder = { dir: abs, manifest, questions, format, certificate };
    if (opts.tables) {
        const tables = manifest.tables.map(t => readTable(abs, t, format));
        folder.dataset = { tables, facts: [], manifest, warnings: [], plan: manifest.plan };
    }
    return folder;
}

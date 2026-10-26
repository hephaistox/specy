#!/usr/bin/env node
/**
 * synthy check    <domain> <scenario.json> [--json]
 * synthy generate <domain> <scenario.json> [--out DIR] [--seed S] [--format csv|json] [--no-verify] [--dry-run] [--json]
 * synthy verify   <out-dir> [--json]
 * synthy starter  <domain> [--seed S] [--count N] [--reference-count N] [--months N]
 *
 * <domain> is the JSON from `specy-domain parse` (1.1.0 or newer), or a .domain
 * file when the parser is reachable (--parser, $SPECY_DOMAIN_CLI, ../specy-skill).
 *
 * Exit codes: 0 done · 1 the declarations cannot all hold (conflict, infeasible
 * generation, failed certificate) · 2 usage or input problem · 3 unexpected error.
 * Human output goes to stderr. With --json, stdout carries one JSON document.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { DomainModel } from './domain/model.js';
import { parserCompatibility } from './domain/parser-version.js';
import { parseScenario, ScenarioFormatError } from './scenario/load.js';
import type { Scenario, Given } from './scenario/model.js';
import { starterScenario } from './scenario/starter.js';
import { check, type CheckReport } from './check/index.js';
import { formatConflict, InfeasibleScenario, type Conflict } from './check/conflicts.js';
import { generate, GenerationInfeasible } from './engine/generate.js';
import { parseCsv, coerceCell } from './emit/csv.js';
import { fromJsonRows } from './emit/json.js';
import { datasetFiles } from './emit/bundle.js';
import type { Column, Dataset, Manifest, Table, TableFormat } from './emit/dataset.js';
import { questionsFromFacts, type Question } from './verify/questions.js';
import { certify, type Certificate } from './verify/certificate.js';
import { createNodeEngine } from './verify/duckdb-node.js';
import { VERSION } from './version.js';

export const EXIT = { ok: 0, conflict: 1, usage: 2, internal: 3 } as const;

class CliError extends Error {
    constructor(message: string, readonly code: number = EXIT.usage) {
        super(message);
        this.name = 'CliError';
    }
}

interface Args {
    command: string;
    positional: string[];
    flags: Record<string, string | boolean>;
}

/** Flags that never take a value, so `--dry-run <positional>` keeps the positional. */
const BOOLEAN_FLAGS = new Set(['json', 'dry-run', 'verify', 'help', 'version']);

function parseArgs(argv: string[]): Args {
    const [command = '', ...rest] = argv;
    const positional: string[] = [];
    const flags: Record<string, string | boolean> = {};
    for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (!a.startsWith('--')) {
            positional.push(a);
            continue;
        }
        const eq = a.indexOf('=');
        if (eq > 0) {
            flags[a.slice(2, eq)] = a.slice(eq + 1);
            continue;
        }
        const key = a.slice(2);
        if (key.startsWith('no-')) flags[key.slice(3)] = false;
        else if (!BOOLEAN_FLAGS.has(key) && i + 1 < rest.length && !rest[i + 1].startsWith('--')) flags[key] = rest[++i];
        else flags[key] = true;
    }
    return { command, positional, flags };
}

const USAGE = `specy-synthy ${VERSION}

  synthy check    <domain> <scenario.json> [--json]
  synthy generate <domain> <scenario.json> [--out DIR] [--seed S] [--format csv|json] [--no-verify] [--dry-run] [--json]
  synthy verify   <out-dir> [--json]
  synthy starter  <domain> [--seed S] [--count N] [--reference-count N] [--months N]

<domain> is the JSON from "specy-domain parse" (1.1.0 or newer), or a .domain file when a
parser is reachable (--parser <out/cli/index.js>, $SPECY_DOMAIN_CLI, or ../specy-skill).

Exit codes: 0 done · 1 the declarations cannot all hold · 2 usage or input · 3 unexpected error.
Human output goes to stderr; with --json, stdout carries one JSON document.`;

function usage(problem?: string): never {
    throw new CliError(problem ? `${problem}\n\n${USAGE}` : USAGE, EXIT.usage);
}

const log = (...xs: unknown[]): void => console.error(...xs);

function emit(payload: unknown): void {
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

function findParser(explicit?: string): string | undefined {
    const candidates = [
        explicit,
        process.env.SPECY_DOMAIN_CLI,
        path.resolve(process.cwd(), '../specy-skill/src/langium/specy-domain/out/cli/index.js'),
        path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../specy-skill/src/langium/specy-domain/out/cli/index.js'),
    ].filter((p): p is string => !!p);
    return candidates.find(p => existsSync(p));
}

function readJson(file: string, what: string): unknown {
    if (!existsSync(file)) throw new CliError(`${what} file not found: ${file}`);
    try {
        return JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
        throw new CliError(`${file} is not valid JSON: ${(e as Error).message}`);
    }
}

function loadDomain(file: string, parserFlag?: string): DomainModel {
    let model: DomainModel;
    if (file.endsWith('.domain')) {
        const parser = findParser(parserFlag);
        if (!parser) throw new CliError(`Cannot parse ${file}: no specy-domain parser found. Pass --parser <path to out/cli/index.js> or set SPECY_DOMAIN_CLI.`);
        if (!existsSync(file)) throw new CliError(`domain file not found: ${file}`);
        const r = spawnSync(process.execPath, [parser, 'parse', path.resolve(file), '--strict'], { encoding: 'utf8', maxBuffer: 1 << 28 });
        if (r.status !== 0) throw new CliError(`specy-domain could not parse ${file}:\n${(r.stderr || r.stdout).trim()}`);
        model = JSON.parse(r.stdout) as DomainModel;
    } else {
        model = readJson(file, 'domain') as DomainModel;
    }
    const compat = parserCompatibility(model);
    if (!compat.ok) throw new CliError(`${file}: ${compat.message}\n  remedy: ${compat.remedy}`);
    return model;
}

function loadScenario(file: string): Scenario {
    let scenario: Scenario;
    try {
        scenario = parseScenario(readJson(file, 'scenario'));
    } catch (e) {
        if (e instanceof ScenarioFormatError) throw new CliError(`${file}: ${e.message}`);
        throw e;
    }
    const dir = path.dirname(path.resolve(file));
    for (const g of scenario.givens ?? []) resolveGiven(g, dir);
    return scenario;
}

function resolveGiven(g: Given, dir: string): void {
    if (g.rows) return;
    if (g.json) {
        g.rows = readJson(path.resolve(dir, g.json), `given ${g.entity}`) as Record<string, unknown>[];
        delete g.json;
    } else if (g.csv) {
        const file = path.resolve(dir, g.csv);
        if (!existsSync(file)) throw new CliError(`given ${g.entity}: file not found: ${file}`);
        const { header, rows } = parseCsv(readFileSync(file, 'utf8'));
        g.rows = rows.map(r => Object.fromEntries(header.map((h, i) => [h, r[i] === '' ? null : r[i]])));
        delete g.csv;
    }
}

function numberFlag(flags: Args['flags'], key: string): number | undefined {
    if (flags[key] === undefined) return undefined;
    const n = Number(flags[key]);
    if (!Number.isFinite(n)) usage(`--${key} needs a number, got "${String(flags[key])}"`);
    return n;
}

// ---------------------------------------------------------------------------
// Outputs
// ---------------------------------------------------------------------------

function printConflicts(conflicts: Conflict[]): void {
    for (const c of conflicts) log(formatConflict(c));
}

function finishCheck(report: CheckReport, json: boolean, command: string, extra: Record<string, unknown> = {}): number {
    const errors = report.conflicts.filter(c => c.severity === 'error').length;
    if (json) emit({ command, ok: report.ok, conflicts: report.conflicts, summary: report.summary, ...extra });
    else {
        printConflicts(report.conflicts);
        if (report.summary) console.log(JSON.stringify(report.summary, null, 2));
    }
    log(report.ok ? `OK: scenario is sound and feasible (${report.conflicts.length} warning(s)).` : `FAILED: ${errors} conflict(s).`);
    return report.ok ? EXIT.ok : EXIT.conflict;
}

function reportCertificate(cert: Certificate): void {
    for (const r of [...cert.hard, ...cert.advisory]) {
        if (r.passed) continue;
        log(`  ${r.tier === 'hard' ? 'FAIL' : 'warn'} ${r.id} ${r.description}\n       expected ${JSON.stringify(r.expected)} observed ${JSON.stringify(r.observed)}${r.error ? ` (${r.error})` : ''}\n       ${r.sql}`);
    }
    log(`certificate: ${cert.passed ? 'PASSED' : 'FAILED'} — hard ${cert.summary.hard.passed}/${cert.summary.hard.total}, advisory ${cert.summary.advisory.passed}/${cert.summary.advisory.total} (${cert.engine})`);
}

function readTable(dir: string, t: Manifest['tables'][number], format: TableFormat): Table {
    const known: Column[] = t.columns.map(c => ({ name: c.name, type: c.type, path: [c.name], nullable: true }));
    if (format === 'json') {
        const rows = readJson(path.join(dir, `${t.name}.json`), 'table') as Record<string, unknown>[];
        return { name: t.name, entity: t.entity, columns: known, rows: fromJsonRows(known, rows) };
    }
    const file = path.join(dir, `${t.name}.csv`);
    if (!existsSync(file)) throw new CliError(`table file not found: ${file}`);
    const { header, rows } = parseCsv(readFileSync(file, 'utf8'));
    const columns = header.map(h => known.find(c => c.name === h) ?? ({ name: h, type: 'string', path: [h], nullable: true } as Column));
    return { name: t.name, entity: t.entity, columns, rows: rows.map(r => Object.fromEntries(columns.map((c, i) => [c.name, coerceCell(r[i] ?? '', c.type)]))) };
}

async function withEngine<T>(fn: (engine: Awaited<ReturnType<typeof createNodeEngine>>) => Promise<T>): Promise<T> {
    const engine = await createNodeEngine();
    try {
        return await fn(engine);
    } finally {
        await engine.close();
    }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function main(argv: string[]): Promise<number> {
    const args = parseArgs(argv);
    const json = args.flags.json === true;
    const parserFlag = typeof args.flags.parser === 'string' ? args.flags.parser : undefined;
    const t0 = Date.now();

    switch (args.command) {
        case 'check': {
            if (args.positional.length < 2) usage('check needs <domain> and <scenario.json>');
            const domain = loadDomain(args.positional[0], parserFlag);
            const scenario = loadScenario(args.positional[1]);
            return finishCheck(check(domain, scenario), json, 'check');
        }

        case 'generate': {
            if (args.positional.length < 2) usage('generate needs <domain> and <scenario.json>');
            const format = String(args.flags.format ?? 'csv');
            if (format !== 'csv' && format !== 'json') usage(`--format must be csv or json, got "${format}"`);
            const domain = loadDomain(args.positional[0], parserFlag);
            const scenario = loadScenario(args.positional[1]);
            const out = path.resolve(String(args.flags.out ?? 'synthy-out'));
            const seed = args.flags.seed !== undefined ? String(args.flags.seed) : undefined;
            if (args.flags['dry-run'] === true) {
                return finishCheck(check(domain, scenario), json, 'generate', { dryRun: true, out, format });
            }
            let dataset: Dataset;
            try {
                dataset = generate(domain, scenario, { seed });
            } catch (e) {
                if (e instanceof InfeasibleScenario) {
                    if (json) emit({ command: 'generate', ok: false, conflicts: e.conflicts });
                    else printConflicts(e.conflicts);
                    log(`FAILED: ${e.conflicts.filter(c => c.severity === 'error').length} conflict(s).`);
                    return EXIT.conflict;
                }
                if (e instanceof GenerationInfeasible) {
                    if (json) emit({ command: 'generate', ok: false, error: { kind: 'generation', message: e.message, details: e.details } });
                    log(`[error] GENERATION: ${e.message}`);
                    if (Object.keys(e.details).length) log(`    details: ${JSON.stringify(e.details)}`);
                    return EXIT.conflict;
                }
                throw e;
            }
            printConflicts(dataset.warnings);
            mkdirSync(out, { recursive: true });
            const questions = questionsFromFacts(dataset.facts);
            // the same files the browser packs into its zip (src/emit/bundle.ts)
            for (const f of datasetFiles(dataset, { questions, scenario, format })) writeFileSync(path.join(out, f.path), f.text);
            for (const t of dataset.tables) log(`  ${t.name.padEnd(24)} ${String(t.rows.length).padStart(8)} rows  ${t.columns.length} columns`);
            log(`  ${dataset.facts.length} facts → ${questions.length} questions written to ${out} (${format})`);
            let certificate: Certificate | undefined;
            if (args.flags.verify !== false) {
                certificate = await withEngine(engine => certify(dataset, engine, { questions }));
                writeFileSync(path.join(out, 'certificate.json'), JSON.stringify(certificate, null, 2) + '\n');
                reportCertificate(certificate);
            }
            const ok = certificate ? certificate.passed : true;
            if (json) {
                emit({
                    command: 'generate',
                    ok,
                    out,
                    format,
                    seed: dataset.manifest.seed,
                    tables: dataset.tables.map(t => ({ name: t.name, entity: t.entity, rows: t.rows.length, columns: t.columns.length })),
                    facts: dataset.facts.length,
                    warnings: dataset.warnings,
                    verified: certificate !== undefined,
                    certificate,
                });
            }
            log(`done in ${Date.now() - t0} ms${certificate ? '' : ' (not verified)'}`);
            return ok ? EXIT.ok : EXIT.conflict;
        }

        case 'verify': {
            if (args.positional.length < 1) usage('verify needs <out-dir>');
            const dir = path.resolve(args.positional[0]);
            const manifest = readJson(path.join(dir, 'manifest.json'), 'manifest') as Manifest & { plan: Dataset['plan'] };
            const questions = readJson(path.join(dir, 'questions.json'), 'questions') as Question[];
            const format: TableFormat = manifest.format ?? 'csv';
            const tables = manifest.tables.map(t => readTable(dir, t, format));
            const dataset: Dataset = { tables, facts: [], manifest, warnings: [], plan: manifest.plan };
            const cert = await withEngine(engine => certify(dataset, engine, { questions }));
            writeFileSync(path.join(dir, 'certificate.json'), JSON.stringify(cert, null, 2) + '\n');
            reportCertificate(cert);
            if (json) emit({ command: 'verify', ok: cert.passed, dir, format, certificate: cert });
            log(`verified ${tables.length} tables (${format}) in ${Date.now() - t0} ms`);
            return cert.passed ? EXIT.ok : EXIT.conflict;
        }

        case 'starter': {
            if (args.positional.length < 1) usage('starter needs <domain>');
            const domain = loadDomain(args.positional[0], parserFlag);
            const rawSeed = args.flags.seed;
            const seed = rawSeed === undefined ? undefined : /^\d+$/.test(String(rawSeed)) ? Number(rawSeed) : String(rawSeed);
            const scenario = starterScenario(domain, { seed, count: numberFlag(args.flags, 'count'), referenceCount: numberFlag(args.flags, 'reference-count'), months: numberFlag(args.flags, 'months') });
            emit(scenario); // the scenario is the output, JSON or not
            const report = check(domain, scenario);
            printConflicts(report.conflicts);
            log(report.ok ? `starter: ${scenario.populations.length} population(s), horizon ${scenario.horizon!.from} .. ${scenario.horizon!.to}, seed ${String(scenario.seed)}` : 'starter: not feasible as written (see conflicts above)');
            return report.ok ? EXIT.ok : EXIT.conflict;
        }

        case 'version':
        case '--version':
            console.log(VERSION);
            return EXIT.ok;

        case 'help':
        case '--help':
        case '-h':
            log(USAGE);
            return EXIT.ok;

        default:
            return usage(args.command ? `unknown command "${args.command}"` : undefined);
    }
}

main(process.argv.slice(2))
    .then(code => process.exit(code))
    .catch(e => {
        if (e instanceof CliError) {
            console.error(e.message);
            process.exit(e.code);
        }
        console.error(e instanceof Error ? e.stack ?? e.message : String(e));
        process.exit(EXIT.internal);
    });

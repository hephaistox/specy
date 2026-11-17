#!/usr/bin/env node
/**
 * synthesis check    [<domain>] <scenario> [--json]
 * synthesis generate [<domain>] <scenario> [--out DIR] [--seed S] [--format csv|json] [--no-verify] [--dry-run] [--json]
 * synthesis verify   <out-dir> [--json]
 * synthesis trace    <out-dir> [--json]
 * synthesis export   <out-dir> --to files|dbt|edn|postgres|parquet|evalpack --dest DIR [--format csv|json] [--prefix P] [--force] [--json]
 * synthesis codegen  <domain> [<scenario>] --to fast-check --dest DIR [--json]
 * synthesis explain  <code>... | --all [--json]
 * synthesis convert  <scenario> [--to synth|json|yaml] [--out FILE] [--schema URI | --no-schema] [--modeline PATH]
 * synthesis starter  <domain> [--format synth|json|yaml] [--schema URI | --no-schema] [--modeline PATH] [--seed S] [--count N] [--reference-count N] [--months N]
 * synthesis mcp      (a Model Context Protocol server on stdio)
 *
 * <domain> is the model as `specy-domain parse` writes it (JSON or YAML, 1.1.0 or
 * newer), or a .domain file when the parser is reachable (--parser,
 * $SPECY_DOMAIN_CLI, ../metamodels). <scenario> is one document in any of three
 * encodings: .synth (parsed by `specy-synth`, found next to the domain parser),
 * JSON or YAML. A scenario names its model (`domain-source`, the `domain` key),
 * so <domain> may be omitted.
 *
 * Exit codes: 0 done · 1 the declarations cannot all hold (conflict, infeasible
 * generation, failed certificate) · 2 usage or input problem · 3 unexpected error.
 * Human output goes to stderr. With --json, stdout carries one JSON document.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { DomainModel } from './domain/model.js';
import { starterScenario } from './scenario/starter.js';
import { detectFormat, formatOfFile, writeScenario, SCENARIO_FORMATS, type ScenarioFormat, type WriteOptions } from './scenario/format.js';
import type { Scenario } from './scenario/model.js';
import { check, type CheckReport } from './check/index.js';
import { formatConflict, InfeasibleScenario, type Conflict } from './check/conflicts.js';
import { CODES, explain, formatExplanation } from './check/codes.js';
import { GenerationInfeasible } from './engine/generate.js';
import type { TableFormat } from './emit/dataset.js';
import type { Certificate } from './verify/certificate.js';
import { formatTrace } from './verify/trace.js';
import { InputError, isSynth, loadDomain, loadInputs, loadScenario, readOutputFolder, type InputOptions } from './node/inputs.js';
import { refreshTrace, runGenerate, verifyDirectory } from './node/run.js';
import { exportFixtures, ExportRefused, EXPORT_TARGETS, type ExportTarget } from './node/export.js';
import { codegen, CODEGEN_TARGETS, type CodegenTarget } from './codegen/index.js';
import { serveMcp } from './mcp/server.js';
import { VERSION } from './version.js';
import { KINDS, KIND_NAMES } from './kinds/index.js';
import { fakerPack, fakerWords, FakerUnavailable } from './node/faker.js';

export const EXIT = { ok: 0, conflict: 1, usage: 2, internal: 3 } as const;

class CliError extends Error {
    constructor(message: string, readonly code: number = EXIT.usage, readonly detail: { conflict?: string; problems?: string[] } = {}) {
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
const BOOLEAN_FLAGS = new Set(['json', 'dry-run', 'verify', 'help', 'version', 'force', 'all']);

function parseArgs(argv: string[]): Args {
    const [command = '', ...rest] = argv;
    const positional: string[] = [];
    const flags: Record<string, string | boolean> = {};
    for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        // -n N: how many words (synthesis vocab words)
        if (a === '-n' && i + 1 < rest.length) {
            flags.count = rest[++i];
            continue;
        }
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

  synthesis check    [<domain>] <scenario> [--json]
  synthesis generate [<domain>] <scenario> [--out DIR] [--seed S] [--format csv|json] [--no-verify] [--dry-run] [--json]
  synthesis verify   <out-dir> [--json]
  synthesis trace    <out-dir> [--json]
  synthesis export   <out-dir> --to files|dbt|edn|postgres|parquet|evalpack --dest DIR [--format csv|json] [--prefix P] [--force] [--json]
  synthesis codegen  <domain> [<scenario>] --to fast-check --dest DIR [--json]
                  generators of individuals (one arbitrary and one check per value type and entity) for a project's own tests
  synthesis explain  <code>... | --all [--json]
  synthesis convert  <scenario> [--to synth|json|yaml] [--out FILE] [--schema URI | --no-schema] [--modeline PATH]
  synthesis starter  <domain> [--format synth|json|yaml] [--schema URI | --no-schema] [--modeline PATH] [--seed S] [--count N] [--reference-count N] [--months N]
  synthesis vocab    kinds [--json]                     the kinds of typed values a vocabulary binds (Iban as iban)
  synthesis vocab    words --faker <module.method> [--locale L] [-n N] [--seed S] [--out FILE]
  synthesis vocab    pack --faker <locale> [--size N] [--seed S] [--out FILE]
                  compile word lists and pack files from @faker-js/faker (installed separately), once
  synthesis mcp      serve check, generate, certify, explain_conflict… to an agent (Model Context Protocol, stdio)

<domain> is the model as "specy-domain parse" writes it (JSON or YAML, 1.1.0 or newer), or
a .domain file when a parser is reachable (--parser <out/cli/index.js>, $SPECY_DOMAIN_CLI,
or ../metamodels). <scenario> is one document in three encodings: .synth, JSON
(.synth.json) or YAML (.synth.yaml). A scenario names its model (domain-source, the
"domain" key), so <domain> may be omitted: synthesis check orders.synth.yaml.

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
// Inputs (src/node/inputs.ts reads them; the MCP server shares it)
// ---------------------------------------------------------------------------

function inputOptions(flags: Args['flags']): InputOptions {
    return { parser: typeof flags.parser === 'string' ? flags.parser : undefined, note: m => log(`note: ${m}`) };
}

/** `check <domain> <scenario>` or `check <scenario>`: a scenario names its model. */
function loadPair(positional: string[], flags: Args['flags'], command: string) {
    if (positional.length >= 2) return loadInputs({ domain: positional[0], scenario: positional[1] }, inputOptions(flags));
    if (positional.length === 1) {
        try {
            return loadInputs({ scenario: positional[0] }, inputOptions(flags));
        } catch (e) {
            if (e instanceof InputError && /names no model/.test(e.message)) usage(`${e.message.replace(/; pass the domain explicitly\.$/, '')}; pass it explicitly: ${command} <domain> <scenario>`);
            throw e;
        }
    }
    return usage(`${command} needs <domain> and <scenario>, or a scenario that names its model`);
}

/** --schema <uri> writes that $schema (a local copy, say), --no-schema none; --modeline <path> heads a YAML file for yaml-language-server. */
function writeFlags(flags: Args['flags']): WriteOptions {
    return {
        schema: flags.schema === false ? false : typeof flags.schema === 'string' ? flags.schema : undefined,
        modeline: typeof flags.modeline === 'string' ? flags.modeline : undefined,
    };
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
    for (const r of cert.plausibility ?? []) {
        if (r.passed) continue;
        log(`  note ${r.id} ${r.description}\n       expected ${JSON.stringify(r.expected)} observed ${JSON.stringify(r.observed)}${r.error ? ` (${r.error})` : ''}`);
    }
    const p = cert.summary.plausibility;
    log(`certificate: ${cert.passed ? 'PASSED' : 'FAILED'} — hard ${cert.summary.hard.passed}/${cert.summary.hard.total}, advisory ${cert.summary.advisory.passed}/${cert.summary.advisory.total}${p?.total ? `, plausibility ${p.passed}/${p.total}` : ''} (${cert.engine})`);
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function main(argv: string[]): Promise<number> {
    const args = parseArgs(argv);
    const json = args.flags.json === true;
    const t0 = Date.now();

    switch (args.command) {
        case 'check': {
            const { domain, scenario } = loadPair(args.positional, args.flags, 'check');
            return finishCheck(check(domain, scenario), json, 'check');
        }

        case 'generate': {
            const format = String(args.flags.format ?? 'csv');
            if (format !== 'csv' && format !== 'json') usage(`--format must be csv or json, got "${format}"`);
            const inputs = loadPair(args.positional, args.flags, 'generate');
            const out = path.resolve(String(args.flags.out ?? 'synthy-out'));
            const seed = args.flags.seed !== undefined ? String(args.flags.seed) : undefined;
            if (args.flags['dry-run'] === true) {
                return finishCheck(check(inputs.domain, inputs.scenario), json, 'generate', { dryRun: true, out, format });
            }
            let run: Awaited<ReturnType<typeof runGenerate>>;
            try {
                run = await runGenerate(inputs, { out, seed, format: format as TableFormat, verify: args.flags.verify !== false, note: m => log(`note: ${m}`) });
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
            const { dataset, certificate } = run;
            printConflicts(dataset.warnings);
            for (const t of dataset.tables) log(`  ${t.name.padEnd(24)} ${String(t.rows.length).padStart(8)} rows  ${t.columns.length} columns`);
            log(`  ${dataset.facts.length} facts → ${run.questions.length} questions written to ${out} (${format})`);
            if (certificate) reportCertificate(certificate);
            if (run.trace.requirements.length) log(`  traceability: ${traceLine(run.trace.summary)}`);
            if (json) {
                emit({
                    command: 'generate',
                    ok: run.ok,
                    out,
                    format,
                    seed: dataset.manifest.seed,
                    tables: dataset.tables.map(t => ({ name: t.name, entity: t.entity, rows: t.rows.length, columns: t.columns.length })),
                    facts: dataset.facts.length,
                    warnings: dataset.warnings,
                    verified: certificate !== undefined,
                    certificate,
                    traceability: run.trace,
                });
            }
            log(`done in ${Date.now() - t0} ms${certificate ? '' : ' (not verified)'}`);
            return run.ok ? EXIT.ok : EXIT.conflict;
        }

        case 'verify': {
            if (args.positional.length < 1) usage('verify needs <out-dir>');
            const { folder, certificate: cert, trace } = await verifyDirectory(args.positional[0], { write: true });
            reportCertificate(cert);
            if (json) emit({ command: 'verify', ok: cert.passed, dir: folder.dir, format: folder.format, certificate: cert, traceability: trace });
            log(`verified ${folder.manifest.tables.length} tables (${folder.format}) in ${Date.now() - t0} ms`);
            return cert.passed ? EXIT.ok : EXIT.conflict;
        }

        case 'trace': {
            if (args.positional.length < 1) usage('trace needs <out-dir>');
            const folder = readOutputFolder(args.positional[0]);
            const trace = refreshTrace(folder, folder.certificate);
            if (json) emit({ command: 'trace', ok: true, dir: folder.dir, traceability: trace });
            else process.stdout.write(trace.requirements.length ? formatTrace(trace) : 'No outcome or domain element of this run names a requirement (satisfies [REQ-…]).\n');
            if (!folder.certificate) log('note: no certificate.json here; statuses are "unverified" until synthesis verify runs.');
            return EXIT.ok;
        }

        case 'export': {
            if (args.positional.length < 1) usage('export needs <out-dir>');
            const to = String(args.flags.to ?? '');
            if (!(EXPORT_TARGETS as readonly string[]).includes(to)) usage(`export needs --to ${EXPORT_TARGETS.join('|')}`);
            if (typeof args.flags.dest !== 'string') usage('export needs --dest DIR');
            const format = args.flags.format === undefined ? undefined : String(args.flags.format);
            if (format !== undefined && format !== 'csv' && format !== 'json') usage(`--format must be csv or json, got "${format}"`);
            try {
                const r = await exportFixtures(args.positional[0], {
                    to: to as ExportTarget,
                    dest: args.flags.dest as string,
                    format: format as TableFormat | undefined,
                    prefix: typeof args.flags.prefix === 'string' ? args.flags.prefix : undefined,
                    force: args.flags.force === true,
                });
                reportCertificate(r.certificate);
                if (r.evalpack) log(`  evalpack: ${r.evalpack.items} questions (${r.evalpack.byCategory.aggregate} aggregate, ${r.evalpack.byCategory.integrity} integrity)${r.evalpack.unverified.length ? `; left out, their plain answer did not verify: ${r.evalpack.unverified.join(', ')}` : ''}`);
                log(`exported ${r.files.length} files to ${r.dest} (${to})${r.removed.length ? `, removed ${r.removed.length} left by an earlier export` : ''}${r.ok ? '' : ' — the certificate FAILS (--force)'}`);
                if (json) emit({ command: 'export', ok: r.ok, to, dest: r.dest, files: r.files, removed: r.removed, seeds: r.seeds, evalpack: r.evalpack, summary: r.certificate.summary, traceability: r.trace.summary });
                return r.ok ? EXIT.ok : EXIT.conflict;
            } catch (e) {
                if (e instanceof ExportRefused) {
                    log(e.message);
                    for (const f of e.failed.slice(0, 20)) log(`  FAIL ${f}`);
                    if (json) emit({ command: 'export', ok: false, error: { code: 'certificate', message: e.message, problems: e.failed } });
                    return EXIT.conflict;
                }
                throw e;
            }
        }

        case 'codegen': {
            if (args.positional.length < 1) usage('codegen needs <domain> [<scenario>]');
            const to = String(args.flags.to ?? 'fast-check');
            if (!(CODEGEN_TARGETS as readonly string[]).includes(to)) usage(`codegen --to must be ${CODEGEN_TARGETS.join('|')}, got "${to}"`);
            if (typeof args.flags.dest !== 'string') usage('codegen needs --dest DIR');
            const [domainArg, scenarioArg] = args.positional;
            const domainModel = loadDomain(domainArg, inputOptions(args.flags));
            const scenarioDoc = scenarioArg ? loadScenario(scenarioArg, inputOptions(args.flags)) : undefined;
            const r = codegen(domainModel, scenarioDoc, { to: to as CodegenTarget, domainFile: path.basename(domainArg), ...(scenarioArg ? { scenarioFile: path.basename(scenarioArg) } : {}) });
            const dest = path.resolve(args.flags.dest);
            mkdirSync(dest, { recursive: true });
            for (const f of r.files) writeFileSync(path.join(dest, f.path), f.text);
            const values = r.spec.elements.filter(el => el.kind === 'value').length;
            const notes = r.spec.elements.reduce((n, el) => n + el.notes.length, 0) + r.spec.notes.length;
            for (const n of r.spec.notes) log(`note: ${n}`);
            log(`${r.spec.elements.length} elements (${values} value types, ${r.spec.elements.length - values} entities), kinds ${r.spec.kinds.join(', ') || 'none'}; ${notes} note(s) on what is not carried`);
            log(`wrote ${r.files.map(f => f.path).join(', ')} to ${dest} (${to})`);
            if (json) emit({ command: 'codegen', ok: true, to, dest, files: r.files.map(f => f.path), elements: r.spec.elements.map(el => ({ name: el.name, kind: el.kind, fields: el.fields.length, derivations: el.derivations.length, invariants: el.invariants.length, notes: el.notes })), kinds: r.spec.kinds, notes: r.spec.notes });
            return EXIT.ok;
        }

        case 'explain': {
            const codes = args.flags.all === true ? Object.keys(CODES) : args.positional;
            if (!codes.length) usage('explain needs a code (SYN-E017, E017) or --all');
            const found = codes.map(c => ({ asked: c, x: explain(c) }));
            const unknown = found.filter(f => !f.x).map(f => f.asked);
            if (unknown.length) usage(`unknown code${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}; synthesis explain --all lists them`);
            if (json) emit({ command: 'explain', ok: true, codes: found.map(f => f.x) });
            else if (args.flags.all === true) process.stdout.write(found.map(f => `${f.x!.code}  ${f.x!.severity.padEnd(7)}  ${f.x!.title}`).join('\n') + '\n');
            else process.stdout.write(found.map(f => formatExplanation(f.x!)).join('\n\n---\n\n') + '\n');
            return EXIT.ok;
        }

        case 'starter': {
            if (args.positional.length < 1) usage('starter needs <domain>');
            const domain: DomainModel = loadDomain(args.positional[0], inputOptions(args.flags));
            const rawSeed = args.flags.seed;
            const seed = rawSeed === undefined ? undefined : /^\d+$/.test(String(rawSeed)) ? Number(rawSeed) : String(rawSeed);
            const scenario = starterScenario(domain, { seed, count: numberFlag(args.flags, 'count'), referenceCount: numberFlag(args.flags, 'reference-count'), months: numberFlag(args.flags, 'months') });
            const starterFormat = String(args.flags.format ?? 'json') as ScenarioFormat;
            if (!SCENARIO_FORMATS.includes(starterFormat)) usage(`--format must be synth, json or yaml, got "${starterFormat}"`);
            // the scenario names its model, so `synthesis check starter.synth.yaml` needs nothing else
            const domainFile = path.basename(args.positional[0]).replace(/\.(json|ya?ml)$/i, '');
            scenario.domain = domainFile.endsWith('.domain') ? domainFile : `${domainFile}.domain`;
            process.stdout.write(writeScenario(scenario, starterFormat, writeFlags(args.flags))); // the scenario is the output, whatever --json says
            const report = check(domain, scenario);
            printConflicts(report.conflicts);
            log(report.ok ? `starter: ${scenario.populations.length} population(s), horizon ${scenario.horizon!.from} .. ${scenario.horizon!.to}, seed ${String(scenario.seed)}` : 'starter: not feasible as written (see conflicts above)');
            return report.ok ? EXIT.ok : EXIT.conflict;
        }

        case 'convert': {
            if (args.positional.length !== 1) usage('convert needs one <scenario>');
            const input = args.positional[0];
            const outFile = typeof args.flags.out === 'string' ? args.flags.out : undefined;
            const to = (typeof args.flags.to === 'string' ? args.flags.to : outFile ? formatOfFile(outFile) : undefined) as ScenarioFormat | undefined;
            if (!to || !SCENARIO_FORMATS.includes(to)) usage(`convert needs --to synth, json or yaml${outFile ? ` (cannot tell from ${outFile})` : ''}`);
            const from = isSynth(input) ? 'synth' : (formatOfFile(input) ?? (existsSync(input) ? detectFormat(readFileSync(input, 'utf8')) : 'json'));
            const scenario: Scenario = loadScenario(input, { ...inputOptions(args.flags), keepFiles: true });
            const text = writeScenario(scenario, to!, { domain: scenario.domain, ...writeFlags(args.flags) });
            if (outFile) {
                writeFileSync(outFile, text);
                log(`${input} (${from}) → ${outFile} (${to})`);
                if (json) emit({ command: 'convert', ok: true, from, to, input, out: path.resolve(outFile) });
            } else process.stdout.write(text);
            return EXIT.ok;
        }

        case 'vocab': {
            const [sub, ...more] = args.positional;
            const out = typeof args.flags.out === 'string' ? args.flags.out : undefined;
            const seed = numberFlag(args.flags, 'seed') ?? 1;
            const write = (text: string, what: string) => {
                if (out) {
                    writeFileSync(out, text);
                    log(`${what} → ${out}`);
                } else process.stdout.write(text);
            };
            try {
                if (sub === 'kinds') {
                    const kinds = KIND_NAMES.map(k => KINDS[k]);
                    if (json) emit({ command: 'vocab', ok: true, kinds: kinds.map(k => ({ name: k.name, of: k.of, description: k.description, ...(k.of === 'text' && k.length ? { length: k.length } : {}), ...(k.of === 'text' && k.check ? { check: k.check.algorithm } : {}), ...(k.of === 'text' && k.example ? { example: k.example } : {}) })) });
                    else process.stdout.write(kinds.map(k => `${k.name.padEnd(11)} ${k.description}${k.of === 'text' && k.example ? `: ${k.example}` : ''}`).join('\n') + '\n');
                    return EXIT.ok;
                }
                if (sub === 'words') {
                    const name = typeof args.flags.faker === 'string' ? args.flags.faker : more[0];
                    if (!name || args.flags.faker === undefined) usage('vocab words needs --faker <module.method>, e.g. --faker commerce.productName');
                    const locale = typeof args.flags.locale === 'string' ? args.flags.locale : 'en';
                    const n = numberFlag(args.flags, 'count') ?? 200;
                    const words = await fakerWords(name, locale, n, seed);
                    write(`# ${name}, Faker locale ${locale}, seed ${seed}: ${words.length} values\n${words.join('\n')}\n`, `${words.length} values of ${name} (${locale})`);
                    if (words.length < n) log(`note: Faker gave ${words.length} distinct values, fewer than the ${n} asked`);
                    if (json && out) emit({ command: 'vocab', ok: true, out: path.resolve(out), count: words.length });
                    return EXIT.ok;
                }
                if (sub === 'pack') {
                    const locale = typeof args.flags.faker === 'string' ? args.flags.faker : typeof args.flags.locale === 'string' ? args.flags.locale : more[0];
                    if (!locale || args.flags.faker === undefined) usage('vocab pack needs --faker <locale>, e.g. --faker pt-BR');
                    const pack = await fakerPack(locale, numberFlag(args.flags, 'size') ?? 400, seed);
                    write(JSON.stringify(pack, null, 2) + '\n', `pack ${pack.locale}, extending ${pack.extends}`);
                    if (json && out) emit({ command: 'vocab', ok: true, out: path.resolve(out), locale: pack.locale, extends: pack.extends });
                    return EXIT.ok;
                }
            } catch (e) {
                if (e instanceof FakerUnavailable) throw new CliError(e.message, EXIT.usage);
                throw e;
            }
            return usage(sub ? `unknown vocab command "${sub}": kinds, words, pack` : 'vocab needs kinds, words or pack');
        }

        case 'mcp':
            await serveMcp({ parser: typeof args.flags.parser === 'string' ? args.flags.parser : undefined });
            return EXIT.ok;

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

function traceLine(s: { requirements: number; verified: number; failed: number; advisory: number; unverified: number; uncovered: number }): string {
    return `${s.requirements} requirement(s): ${s.verified} verified, ${s.failed} failed, ${s.advisory} advisory only, ${s.unverified} not certified, ${s.uncovered} not covered (synthesis trace <out>)`;
}

/**
 * Exit once stdout and stderr are flushed: on macOS a pipe is written
 * asynchronously, and exiting at once would cut a large --json document short.
 */
function exitWhenFlushed(code: number): void {
    process.stdout.write('', () => process.stderr.write('', () => process.exit(code)));
}

main(process.argv.slice(2))
    .then(code => exitWhenFlushed(code))
    .catch(e => {
        if (e instanceof InputError) e = new CliError(e.message, EXIT.usage, { conflict: e.code, problems: e.problems });
        if (e instanceof CliError) {
            console.error(e.message);
            // with --json, a failure is a document too: the conflict code when there is one
            if (process.argv.includes('--json')) {
                const [command = ''] = process.argv.slice(2);
                emit({ command, ok: false, error: { code: e.detail.conflict ?? 'usage', message: e.message.split('\n\n')[0], problems: e.detail.problems } });
            }
            exitWhenFlushed(e.code);
            return;
        }
        console.error(e instanceof Error ? e.stack ?? e.message : String(e));
        exitWhenFlushed(EXIT.internal);
    });

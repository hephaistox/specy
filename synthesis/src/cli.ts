#!/usr/bin/env node
/**
 * synthesis check    [<domain>] <scenario> [--json]
 * synthesis generate [<domain>] <scenario> [--out DIR] [--seed S] [--format csv|json] [--no-verify] [--dry-run] [--history exact|planned] [--inferences off|pinned] [--json]
 * synthesis verify   <out-dir> [--json]
 * synthesis trace    <out-dir> [--json]
 * synthesis export   <out-dir> --to files|dbt|edn|postgres|parquet|evalpack --dest DIR [--format csv|json] [--prefix P] [--force] [--json]
 * synthesis codegen  <domain> [<scenario>] --to fast-check --dest DIR [--json]
 * synthesis explain  <code>... | --all [--json]
 * synthesis convert  <scenario> [--to synth|json|yaml] [--out FILE] [--schema URI | --no-schema] [--modeline PATH]
 * synthesis starter  <domain> [--format synth|json|yaml] [--schema URI | --no-schema] [--modeline PATH] [--seed S] [--count N] [--reference-count N] [--months N]
 * synthesis generation --from <file.generation.json> [<domain>] [--out FILE] [--individuals all|none] [--created-at ISO] [--checks facts|rules|none] [--view FILE] [--json]
 * synthesis generation [<domain>] [<scenario>] [--name N] [--seed S] [--out FILE] [--individuals all|none] [--model-id ID] [--model-file PATH]
 *                  [--model-sha256 HEX] [--scenario-file PATH] [--created-at ISO] [--checks facts|rules|none] [--view FILE] [--count N] [--reference-count N] [--months N] [--json]
 * synthesis show     <generation.json> <Entity> <id> [--context C] [--json]
 * synthesis twin     <domain> [<scenario>] --twin FILE [--openapi FILE] [--port 4010] [--empty] [--seed S] [--as-of ISO] [--clock manual|wall] [--control PREFIX] [--store DIR]
 * synthesis twin bind  <openapi> <domain> [--out FILE] [--json]
 * synthesis twin check <twin> <domain> [--openapi FILE] [--json]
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
import { parse as parseYaml } from 'yaml';
import type { DomainModel } from './domain/model.js';
import { starterScenario } from './scenario/starter.js';
import { canonicalScenario, detectFormat, formatOfFile, readScenario, writeScenario, SCENARIO_FORMATS, type ScenarioFormat, type WriteOptions } from './scenario/format.js';
import type { Scenario } from './scenario/model.js';
import { check, type CheckReport } from './check/index.js';
import { formatConflict, InfeasibleScenario, type Conflict } from './check/conflicts.js';
import { CODES, explain, formatExplanation } from './check/codes.js';
import { generate, GenerationInfeasible } from './engine/generate.js';
import type { TableFormat } from './emit/dataset.js';
import type { Certificate } from './verify/certificate.js';
import { formatTrace } from './verify/trace.js';
import { InputError, inputFiles, isSynth, nodeSha256, loadDomain, loadInputs, loadScenario, readJson, readOutputFolder, type InputOptions, type Inputs } from './node/inputs.js';
import { allIndividuals, checksOf, findIndividuals, generationName, historyOf, instantText, mergeView, toGeneration, type Generation, type GenerationRef, type GenerationStep } from './emit/generation.js';
import { canProduceAgain, produceAgain, toRecipeForm } from './edits/replay.js';
import { inferencesFile, refreshTrace, runGenerate, verifyDirectory } from './node/run.js';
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
const BOOLEAN_FLAGS = new Set(['json', 'dry-run', 'verify', 'help', 'version', 'force', 'all', 'empty']);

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
  synthesis generate [<domain>] <scenario> [--out DIR] [--seed S] [--format csv|json] [--no-verify] [--dry-run] [--history exact|planned] [--inferences off|pinned] [--json]
                  the tables hold what a system running the model holds after the planned history (--history exact, the
                  default); --history planned writes the generator's rows, as the scenario drew them
  synthesis verify   <out-dir> [--json]
  synthesis trace    <out-dir> [--json]
  synthesis export   <out-dir> --to files|dbt|edn|postgres|parquet|evalpack --dest DIR [--format csv|json] [--prefix P] [--force] [--json]
  synthesis codegen  <domain> [<scenario>] --to fast-check --dest DIR [--json]
                  generators of individuals (one arbitrary and one check per value type and entity) for a project's own tests
  synthesis explain  <code>... | --all [--json]
  synthesis convert  <scenario> [--to synth|json|yaml] [--out FILE] [--schema URI | --no-schema] [--modeline PATH]
  synthesis starter  <domain> [--format synth|json|yaml] [--schema URI | --no-schema] [--modeline PATH] [--seed S] [--count N] [--reference-count N] [--months N]
  synthesis generation [<domain>] [<scenario>] [--name N] [--seed S] [--out FILE] [--individuals all|none]
                  [--model-id ID] [--model-file PATH] [--model-sha256 HEX] [--scenario-file PATH] [--created-at ISO]
                  [--checks facts|rules|none] [--view FILE] [--history exact|planned]
                  [--count N] [--reference-count N] [--months N] [--json]
                  the instances as one generation document (https://specy.ai/schemas/generation/1.json): individuals,
                  the log of what happened to them, checks; without a scenario, from the model's starter scenario;
                  --view lays a view file (JSON: timeZone, formats, contexts' titles, hide…) over the view it writes;
                  the history the generator plans is run through the interpreter, and the generation holds what it
                  gives (its exact log, the instances a system running the model would hold); --history planned
                  writes the plan instead
  synthesis generation --from <file.generation.json> [<domain>] [--out FILE] [--individuals all|none] [--created-at ISO]
                  [--checks facts|rules|none] [--view FILE] [--json]
                  a stored generation produced again from its recipe, its patches replayed in order, each one
                  that no longer applies marked skipped (the model: <domain>, else the file model.file names)
  synthesis show     <generation.json> <Entity> <id> [--context C] [--json]
                  one individual of a generation, with its checks and its history from the log
  synthesis run      <domain> <generation.json> --out FILE [--model-file P] [--model-sha256 H]
                  (--command JSON|@file | --steps N | --until-idle) [--at ISO] [--stubs DIR] [--json]
                  the operations of the model run on a stored generation (docs/OPERATION_SEMANTICS.md 1.0): one command
                  at the clock, the next N agenda items, or what is due until nothing is; steps are appended to the
                  log; --at moves the clock first (never back); the written stubs are those the generation lists and
                  those of <model>.stubs/, next to the generation file (else the model), or in DIR (the folder that
                  holds <model>.stubs/, or that folder itself); a stub's file is listed relative to the generation's
                  folder, and a listed file that is not there is said
  synthesis twin     <domain> [<scenario>] --twin FILE [--openapi FILE] [--port 4010] [--host H] [--empty | --generation FILE]
                  [--seed S] [--as-of ISO] [--clock manual|wall] [--control PREFIX] [--store DIR] [--stubs DIR]
                  [--history exact|planned] [--inferences off|pinned] [--force] [--json]
                  the model served as its API: the routes of an OpenAPI description, each bound by the twin document to
                  a command, a read or a list. The world is seeded once (the scenario, else the starter one; --empty:
                  nothing; --generation: a document), then each request is the interpreter's. --control /_twin adds
                  the clock, reset, snapshot, log and due routes; a header x-twin-session names a session of its own.
                  --inferences pinned answers the scenario's inferred fields with the texts of <scenario>.inferences.jsonl.
  synthesis twin bind  <openapi> <domain> [--out FILE] [--context C] [--json]
                  a first twin document from the names (an operationId and a command, a path and an entity)
  synthesis twin check <twin> [<domain>] [--openapi FILE] [--json]
                  the twin document read against the model and the description (TWIN-E…, TWIN-W…); exit 1 on an error
  synthesis report   <domain> [--stubs DIR] [--all] [--json]
                  the executability report (docs/OPERATION_SEMANTICS.md §10): each operation, reaction, event,
                  projection, invariant and machine, executable, with a stub, or not, and why; the written stubs
                  of <model>.stubs/ next to the model, or in DIR (the folder that holds it, or that folder itself);
                  --all lists the elements that carry no code too
  synthesis stub-types <domain> [--out FILE] [--model-file P] [--json]
                  <model>.stub-types.ts (docs/OPERATION_SEMANTICS.md §11, R11.2): the types a stub of the model is
                  written against, generated, which nobody edits; next to the model unless --out names the file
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
    if (json) emit({ command, ok: report.ok, conflicts: report.conflicts, summary: report.summary, ...(report.inferences?.length ? { inferences: report.inferences } : {}), ...extra });
    else {
        printConflicts(report.conflicts);
        if (report.summary) console.log(JSON.stringify(report.summary, null, 2));
    }
    // what a language model would be asked and sent (M15), before any call is made: `off` and `pinned` send nothing
    for (const f of report.inferences ?? []) {
        log(`infer ${f.field} (${f.shape}): ${f.texts}; each prompt sends ${f.sends.length ? f.sends.map(s => `${s.from}${s.given ? ` (from ${s.given})` : ''}`).join(', ') : 'no value of the row'}`);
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
            const history = typeof args.flags.history === 'string' ? args.flags.history : 'exact';
            if (history !== 'exact' && history !== 'planned') usage(`--history needs exact or planned, got "${history}"`);
            let run: Awaited<ReturnType<typeof runGenerate>>;
            try {
                // the texts a language model wrote (M15): read from the lock beside the scenario; the command line asks no model
                const inferences = typeof args.flags.inferences === 'string' ? args.flags.inferences : 'off';
                if (inferences === 'live') usage('--inferences live asks a model, and the command line has none: call `enrich` from a program with an inferrer, then generate with --inferences pinned');
                if (inferences !== 'off' && inferences !== 'pinned') usage(`--inferences needs off or pinned, got "${inferences}"`);
                run = await runGenerate(inputs, { out, seed, format: format as TableFormat, verify: args.flags.verify !== false, history, note: m => log(`note: ${m}`), ...(inferences === 'pinned' ? { inferences: { policy: 'pinned' as const, ...(typeof args.flags['inference-model'] === 'string' ? { model: args.flags['inference-model'] } : {}) } } : {}) });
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
            if (run.inferences) {
                for (const f of run.inferences.report.fields) log(`  ${f.field}: ${f.inferred} of ${f.rows} rows hold an inferred text (${f.shape}), ${f.fallback} keep the fallback`);
                if (run.inferences.report.missing) log(`  note: ${path.basename(run.inferences.file)} lacks ${run.inferences.report.missing} text(s): their rows keep the fallback`);
            } else if (dataset.inferences?.length) log(`  note: ${dataset.inferences.length} inferred field(s) hold their fallback: --inferences pinned reads the lock beside the scenario`);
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
                    ...(run.inferences ? { inferences: { file: run.inferences.file, ...run.inferences.report } } : {}),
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

        case 'generation':
            return generationCommand(args, json);

        case 'show':
            return showCommand(args, json);

        case 'run':
            return runCommand(args, json);

        case 'report':
            return reportCommand(args, json);

        case 'stub-types':
            return stubTypesCommand(args, json);

        case 'twin':
            return twinCommand(args, json);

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

// ---------------------------------------------------------------------------
// Generations
// ---------------------------------------------------------------------------

/** A scenario by its name (`.synth`, `.synth.json`, `.synth.yaml`), or a JSON/YAML document with populations; a model otherwise. */
function looksLikeScenario(file: string): boolean {
    if (isSynth(file) || /\.synth\.(json|ya?ml)$/i.test(file)) return true;
    if (/\.domain(\.(json|ya?ml))?$/i.test(file) || !existsSync(file)) return false;
    try {
        const text = readFileSync(file, 'utf8');
        const doc = /\.ya?ml$/i.test(file) ? parseYaml(text) : JSON.parse(text);
        return !!doc && typeof doc === 'object' && 'populations' in doc;
    } catch {
        return false;
    }
}

/** The stem a model goes by: `orders` for orders.domain, orders.domain.json, .yaml or .md. */
function modelStem(file: string): string {
    return path.basename(file).replace(/\.(json|ya?ml|md|markdown)$/i, '').replace(/\.domain$/, '');
}

/** A path as a generation records it: relative to the generation file's folder, with forward slashes. */
function relativeTo(dir: string, file: string): string {
    return path.relative(dir, file).split(path.sep).join('/');
}

/**
 * `--view <file.json>`: a view (the `view` member of a generation: timeZone, formats, contexts, hide, …), or a
 * document holding one under `view`.
 */
function viewFlag(f: Args['flags']): Record<string, unknown> | undefined {
    if (f.view === undefined) return undefined;
    if (typeof f.view !== 'string') usage('--view needs a file');
    const raw = readJson(path.resolve(f.view as string), 'view');
    const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
    if (!isObject(raw)) throw new InputError(`${f.view} is not a view: a JSON object (timeZone, formats, contexts, hide, …) is expected`);
    const view = isObject(raw.view) && (raw.synthetic === true || raw.individuals !== undefined || Object.keys(raw).length === 1) ? raw.view : raw;
    if (view.contexts !== undefined && !(Array.isArray(view.contexts) && view.contexts.every(c => isObject(c) && typeof c.context === 'string'))) throw new InputError(`${f.view}: contexts must be a list of { context, name?, subtitle? }`);
    for (const k of ['formats', 'hide', 'explode', 'lens', 'positions', 'sizes', 'levels'] as const) if (view[k] !== undefined && !isObject(view[k])) throw new InputError(`${f.view}: ${k} must be an object`);
    for (const k of ['timeZone', 'locale'] as const) if (view[k] !== undefined && typeof view[k] !== 'string') throw new InputError(`${f.view}: ${k} must be a text`);
    return view;
}

const ISO_INSTANT = /^\d{4}-\d\d-\d\d[Tt ]\d\d:\d\d(:\d\d(\.\d+)?)?([Zz]|[+-]\d\d:\d\d)$/;

async function generationCommand(args: Args, json: boolean): Promise<number> {
    const f = args.flags;
    const individuals = String(f.individuals ?? 'all');
    if (individuals !== 'all' && individuals !== 'none') usage(`--individuals must be all or none, got "${individuals}"`);
    // --from reads the checks its recipe names (recipe.options) unless --checks says otherwise
    const checksFlag = String(f.checks ?? (f.from !== undefined ? '' : 'facts'));
    if (!['facts', 'rules', 'none'].includes(checksFlag) && !(checksFlag === '' && f.from !== undefined)) usage(`--checks must be facts, rules or none, got "${checksFlag}"`);
    const outFile = typeof f.out === 'string' ? path.resolve(f.out) : undefined;
    if (f.out !== undefined && !outFile) usage('--out needs a file');
    let createdAt: string | undefined;
    if (f['created-at'] !== undefined) {
        const raw = String(f['created-at']);
        if (!ISO_INSTANT.test(raw) || Number.isNaN(Date.parse(raw))) usage(`--created-at needs an ISO 8601 instant with its offset (2026-11-10T09:00:00Z), got "${raw}"`);
        createdAt = instantText(raw);
    }
    const modelSha = f['model-sha256'] === undefined ? undefined : String(f['model-sha256']).toLowerCase();
    if (modelSha !== undefined && !/^[0-9a-f]{64}$/.test(modelSha)) usage(`--model-sha256 needs 64 hexadecimal digits, got "${String(f['model-sha256'])}"`);
    for (const k of ['name', 'model-id', 'model-file', 'scenario-file']) if (f[k] !== undefined && typeof f[k] !== 'string') usage(`--${k} needs a value`);
    if (typeof f.name === 'string' && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(f.name)) usage(`--name must start with a letter or digit and hold letters, digits, ".", "_" and "-" only, got "${f.name}"`);
    const view = viewFlag(f);

    if (f.from !== undefined) return fromCommand(args, json, { individuals, checksFlag, createdAt, modelSha, outFile, view });

    // the inputs: <domain> <scenario>, a scenario naming its model, or a model alone (its starter scenario)
    const [first, second] = args.positional;
    if (!first) usage('generation needs <domain>, <domain> <scenario>, a scenario that names its model, or --from <file.generation.json>');
    const knobs = (['count', 'reference-count', 'months'] as const).filter(k => f[k] !== undefined);
    let inputs: Inputs;
    let starter = false;
    if (second || looksLikeScenario(first)) {
        if (knobs.length) usage(`--${knobs.join(', --')} shape${knobs.length > 1 ? '' : 's'} the starter scenario derived when no scenario is given`);
        inputs = loadPair(args.positional, f, 'generation');
    } else {
        if (f['scenario-file'] !== undefined) usage('--scenario-file names the scenario given; none is given (the starter scenario is derived and kept inline)');
        const domain = loadDomain(first, inputOptions(f));
        const rawSeed = f.seed;
        const seed = rawSeed === undefined ? undefined : /^\d+$/.test(String(rawSeed)) ? Number(rawSeed) : String(rawSeed);
        const derived = starterScenario(domain, { seed, count: numberFlag(f, 'count'), referenceCount: numberFlag(f, 'reference-count'), months: numberFlag(f, 'months') });
        derived.domain = `${modelStem(first)}.domain`;
        // read back from its JSON form, as anyone reproducing it from the inline copy will
        inputs = { domain, scenario: readScenario(writeScenario(derived, 'json')), domainFile: first };
        starter = true;
    }

    let dataset: ReturnType<typeof generate>;
    try {
        dataset = generate(inputs.domain, inputs.scenario, { seed: !starter && f.seed !== undefined ? String(f.seed) : undefined });
    } catch (e) {
        if (e instanceof InfeasibleScenario) {
            if (json) emit({ command: 'generation', ok: false, conflicts: e.conflicts });
            else printConflicts(e.conflicts);
            log(`FAILED: ${e.conflicts.filter(c => c.severity === 'error').length} conflict(s).`);
            return EXIT.conflict;
        }
        if (e instanceof GenerationInfeasible) {
            if (json) emit({ command: 'generation', ok: false, error: { kind: 'generation', message: e.message, details: e.details } });
            log(`[error] GENERATION: ${e.message}`);
            return EXIT.conflict;
        }
        throw e;
    }

    // provenance: what the user gave when the caller says so (specy instances), else the files read here
    const base = outFile ? path.dirname(outFile) : process.cwd();
    const read = inputFiles({ domain: inputs.domain, scenario: inputs.scenario });
    const domainRead = read.find(r => r.role === 'domain');
    const scenarioRead = read.find(r => r.role === 'scenario');
    const modelFile = typeof f['model-file'] === 'string' ? f['model-file'] : domainRead ? relativeTo(base, path.resolve(domainRead.file)) : undefined;
    // a --model-file given without its digest is hashed where the generation's path says it is
    const givenModel = typeof f['model-file'] === 'string' ? path.resolve(base, f['model-file']) : undefined;
    const sha256 = modelSha ?? (givenModel ? (existsSync(givenModel) ? sha256File(givenModel) : undefined) : domainRead?.sha256);
    const modelId = typeof f['model-id'] === 'string' ? f['model-id'] : modelStem(typeof f['model-file'] === 'string' ? f['model-file'] : inputs.domainFile ?? first);
    const scenarioStem = inputs.scenarioFile ? path.basename(inputs.scenarioFile).replace(/\.(json|ya?ml)$/i, '').replace(/\.synth$/, '') : undefined;
    const name = typeof f.name === 'string' ? f.name : generationName((outFile ? path.basename(outFile).replace(/(\.generation)?\.json$/i, '') : undefined) ?? scenarioStem ?? modelId);

    // the history the generator planned, run through the interpreter (phase 9): unless --history planned asks for the plan
    const historyFlag = typeof f.history === 'string' ? f.history : 'exact';
    if (historyFlag !== 'exact' && historyFlag !== 'planned') usage(`--history needs exact or planned, got "${historyFlag}"`);
    // the model's written stubs, next to the model unless --stubs names their folder (R11.9): the planned history runs
    // with them, so that a rule a stub answers (a derived slug, a minted identifier) is decided as a run decides it
    const stubEnv = inputs.domainFile ? stubPlaces(inputs.domainFile, outFile ?? path.resolve(process.cwd(), 'generation.json'), f) : {};
    const exact = historyFlag === 'exact' ? (await import('./interpreter/index.js')).exactOption(inputs.domain, inputs.scenario, stubEnv) : undefined;
    const gen = toGeneration(dataset, inputs.domain, {
        name,
        ...(exact ? { exact } : {}),
        ...(inputs.scenario.description ? { description: inputs.scenario.description } : {}),
        createdAt,
        model: { id: modelId, ...(modelFile !== undefined ? { file: modelFile } : {}), ...(sha256 ? { sha256 } : {}) },
        scenario: starter
            ? { inline: canonicalScenario(inputs.scenario) }
            : {
                  ...(typeof f['scenario-file'] === 'string' ? { file: f['scenario-file'] } : scenarioRead ? { file: relativeTo(base, path.resolve(scenarioRead.file)) } : {}),
                  ...(scenarioRead ? { sha256: scenarioRead.sha256 } : {}),
              },
        individuals: individuals as 'all' | 'none',
        checks: checksFlag === 'none' ? false : (checksFlag as 'facts' | 'rules'),
    });
    if (view) gen.view = mergeView(gen.view, view);
    const text = JSON.stringify(gen, null, 2) + '\n';
    if (outFile) {
        mkdirSync(path.dirname(outFile), { recursive: true });
        writeFileSync(outFile, text);
    } else process.stdout.write(text);

    printConflicts(dataset.warnings);
    const count = allIndividuals(gen).length;
    log(`generation ${gen.name}: ${individuals === 'none' ? 'recipe only (no individuals, no log)' : `${count} individuals, ${gen.log?.length ?? 0} steps, ${gen.checks?.length ?? 0} checks`}, ${gen.warnings?.length ?? 0} warning(s), seed ${gen.recipe.seed}${starter ? ', starter scenario' : ''} → ${outFile ?? 'stdout'} (${Buffer.byteLength(text)} bytes)`);
    if (json && outFile) {
        emit({ command: 'generation', ok: true, out: outFile, name: gen.name, kind: gen.kind, model: gen.model, recipe: { seed: gen.recipe.seed, scenario: gen.recipe.scenario?.file ?? 'inline', digest: gen.recipe.scenario?.digest }, individuals: individuals === 'none' ? 0 : count, steps: gen.log?.length ?? 0, checks: gen.checks?.length ?? 0, warnings: gen.warnings ?? [], bytes: Buffer.byteLength(text) });
    }
    return EXIT.ok;
}

/**
 * `synthesis generation --from <file.generation.json> [<domain>]`: the stored generation produced again from its
 * recipe, on the model given or the one `model.file` names (relative to the generation file), its patches
 * replayed; written in the carried form, or in the recipe form with `--individuals none`.
 */
async function fromCommand(args: Args, json: boolean, o: { individuals: string; checksFlag: string; createdAt?: string; modelSha?: string; outFile?: string; view?: Record<string, unknown> }): Promise<number> {
    const f = args.flags;
    if (typeof f.from !== 'string') usage('--from needs a generation file');
    const genFile = path.resolve(f.from as string);
    const stored = readJson(genFile, 'generation') as Generation;
    if (!stored || typeof stored !== 'object' || typeof stored.recipe !== 'object' || stored.synthetic !== true) throw new InputError(`${f.from} is not a generation document (https://specy.ai/schemas/generation/1.json)`);
    const why = canProduceAgain(stored);
    if (why) throw new InputError(`${f.from} cannot be produced again: ${why}`);
    const dir = path.dirname(genFile);
    const domainArg = args.positional[0] ?? (stored.model.file ? path.resolve(dir, stored.model.file) : undefined);
    if (!domainArg) usage(`${f.from} names no model file (model.file): pass the model, synthesis generation --from ${f.from} <domain>`);
    const domain = loadDomain(domainArg!, inputOptions(f));
    let scenario: Scenario | undefined;
    if (!stored.recipe.scenario?.inline) {
        const file = stored.recipe.scenario?.file;
        if (!file) throw new InputError(`${f.from} names no scenario (recipe.scenario has neither file nor inline)`);
        scenario = loadScenario(path.resolve(dir, file), inputOptions(f));
    }
    const base = o.outFile ? path.dirname(o.outFile) : process.cwd();
    const read = inputFiles({ domain, scenario: {} as Scenario }).find(r => r.role === 'domain');
    const model = {
        id: typeof f['model-id'] === 'string' ? f['model-id'] : stored.model.id,
        file: typeof f['model-file'] === 'string' ? f['model-file'] : read ? relativeTo(base, path.resolve(read.file)) : stored.model.file,
        sha256: o.modelSha ?? read?.sha256 ?? stored.model.sha256,
    };
    const r = produceAgain(stored, domain, { ...(scenario ? { scenario } : {}), ...(o.createdAt ? { createdAt: o.createdAt } : {}), model, ...(o.checksFlag ? { checks: o.checksFlag === 'none' ? false : (o.checksFlag as 'facts' | 'rules') } : {}) });
    if (!r.ok) {
        if (json) emit({ command: 'generation', ok: false, error: { code: 'generation', message: r.reason, ...(r.conflicts ? { conflicts: r.conflicts } : {}), ...(r.details ? { details: r.details } : {}) } });
        log(`[error] ${r.reason}`);
        for (const c of (r.conflicts ?? []).filter(c => c.severity === 'error')) log(formatConflict(c));
        return EXIT.conflict;
    }
    let gen = r.generation;
    if (typeof f.name === 'string') gen = { ...gen, name: f.name };
    if (o.individuals === 'none') {
        const recipe = toRecipeForm(gen);
        if (!recipe.ok) throw new InputError(recipe.reason);
        gen = recipe.generation;
    }
    if (o.view) gen = { ...gen, view: mergeView(gen.view, o.view) };
    const text = JSON.stringify(gen, null, 2) + '\n';
    if (o.outFile) {
        mkdirSync(path.dirname(o.outFile), { recursive: true });
        writeFileSync(o.outFile, text);
    } else process.stdout.write(text);
    for (const s of r.skipped) log(`patch ${s.patch} skipped: ${s.reason}`);
    const applied = (gen.patches?.length ?? 0) - r.skipped.length;
    log(`generation ${gen.name} produced again from ${path.relative(process.cwd(), genFile) || genFile}: ${applied} patch(es) applied, ${r.skipped.length} skipped → ${o.outFile ?? 'stdout'} (${Buffer.byteLength(text)} bytes)`);
    if (json && o.outFile) emit({ command: 'generation', ok: true, out: o.outFile, name: gen.name, from: genFile, applied, skipped: r.skipped, individuals: o.individuals === 'none' ? 0 : allIndividuals(gen).length, bytes: Buffer.byteLength(text) });
    return EXIT.ok;
}

function sha256File(file: string): string {
    return nodeSha256(readFileSync(file));
}

/**
 * `synthesis run <domain.json> <generation.json> --out F [--model-file P] [--model-sha256 H] (--command J | --steps N |
 * --until-idle) [--at I]`: the interpreter on a stored generation (docs/OPERATION_SEMANTICS.md 1.0). `--at` moves the
 * clock to I first (never back), running what falls due up to it; `--command` invokes one command at the clock (JSON:
 * `{ command, arguments?, operation?, from? }`, or `@file`); `--steps N` executes the next N agenda items;
 * `--until-idle` executes what is due at or before the clock, and what that adds, until nothing is. The steps are
 * appended to the log, the earlier ones unchanged; the run options stay in `run`.
 */
async function runCommand(args: Args, json: boolean): Promise<number> {
    const f = args.flags;
    const [domainFile, genFile] = args.positional;
    if (!domainFile || !genFile) usage('run needs <domain> <generation.json>');
    const modes = ['command', 'steps', 'until-idle'].filter(k => f[k] !== undefined);
    if (modes.length !== 1) usage('run needs one of --command <json>, --steps <n>, --until-idle');
    const domain = loadDomain(domainFile, inputOptions(f));
    let g = readJson(path.resolve(genFile), 'generation') as Generation;
    const interp = await import('./interpreter/index.js');
    const before = g.log?.length ?? 0;
    // the stubs: those the generation lists, next to it, and the model's folder of stubs (R11.9)
    const places = stubPlaces(domainFile, genFile, f, g);
    let clock: string | undefined;
    if (f.at !== undefined) {
        const at = String(f.at);
        if (!ISO_INSTANT.test(at)) usage(`--at needs an ISO 8601 instant with its offset, got "${at}"`);
        const now = interp.clockOf(g);
        if (Date.parse(at) < Date.parse(now)) usage(`--at ${at} is before the run's clock ${now}: the clock never goes back`);
        const r = interp.runUntil(domain, g, { until: at }, places);
        g = r.generation;
        clock = at;
    }
    const env = { ...places, ...(clock ? { clock } : {}) };
    let error: { code: string; message: string } | undefined;
    let messages: { code: string; message: string }[] = [];
    if (f.command !== undefined) {
        const raw = String(f.command);
        const inv = JSON.parse(raw.startsWith('@') ? readFileSync(path.resolve(raw.slice(1)), 'utf8') : raw) as { command: string; arguments?: Record<string, unknown>; operation?: string; from?: GenerationRef };
        const r = interp.applyCommand(domain, g, inv, env);
        g = r.generation;
        error = r.error;
    } else if (f.steps !== undefined) {
        const n = Number(f.steps);
        if (!Number.isInteger(n) || n < 1) usage(`--steps needs a positive integer, got "${String(f.steps)}"`);
        for (let i = 0; i < n; i++) {
            const r = interp.next(domain, g, {}, env);
            if ((r.generation.log?.length ?? 0) === (g.log?.length ?? 0)) break;
            g = r.generation;
            messages = [...messages, ...(r.messages ?? [])];
        }
    } else {
        const r = interp.runUntilQuiet(domain, g, {}, env);
        g = r.generation;
        messages = r.messages ?? [];
    }
    if (typeof f['model-file'] === 'string' || typeof f['model-sha256'] === 'string') g = { ...g, model: { ...g.model, ...(typeof f['model-file'] === 'string' ? { file: f['model-file'] } : {}), ...(typeof f['model-sha256'] === 'string' ? { sha256: f['model-sha256'] } : {}) } };
    const text = JSON.stringify(g, null, 2) + '\n';
    const outFile = typeof f.out === 'string' ? path.resolve(f.out) : undefined;
    if (outFile) writeFileSync(outFile, text);
    else process.stdout.write(text);
    const appended = (g.log?.length ?? 0) - before;
    log(`run ${g.name}: ${appended} step(s) appended${error ? `, refused: ${error.code} ${error.message}` : ''}${messages.length ? `, ${messages.map(m => m.code).join(' ')}` : ''} → ${outFile ?? 'stdout'}`);
    if (json && outFile) emit({ command: 'run', ok: !error, out: outFile, appended, ...(error ? { error } : {}), messages });
    return error ? EXIT.conflict : EXIT.ok;
}

/** The stem of a model's file, which names its stubs folder (R11.9): `orders` for `orders.domain` or `orders.domain.json`. */
function modelStemOf(file: string): string {
    return path.basename(file).replace(/\.(json|ya?ml)$/, '').replace(/\.domain$/, '');
}

/**
 * Where a run reads its written stubs (R11.9): the files the generation lists, relative to its folder, and
 * `<model>.stubs/` in that folder, else next to the model; `<model>` the stem of the generation's model file, else
 * of --model-file, else of the model given.
 */
function stubPlaces(domainFile: string, genFile: string, f: Args['flags'], g?: Generation): { dir: string; stem: string; modelDir?: string; stubsDir?: string } {
    const stem = modelStemOf(typeof f['model-file'] === 'string' ? f['model-file'] : domainFile);
    // a file the generation lists is relative to the generation's folder, read and recorded so (R11.7)
    const dir = path.dirname(path.resolve(genFile));
    const listed = ((g?.stubs ?? []) as { operation: string; file?: string | null; author?: string }[]).filter(s => s.file && s.author !== 'default');
    for (const s of listed) if (!existsSync(path.resolve(dir, s.file!))) log(`synthesis: the generation lists ${s.file} for ${s.operation}, which is not in ${dir}; the default stub answers ${s.operation}`);
    // --stubs DIR: the folder that holds <model>.stubs/, or that folder itself; it says only where that folder is
    if (typeof f.stubs === 'string') {
        const own = g?.model?.file ?? g?.model?.id;
        return { dir, stem, stubsDir: stubsFolder(f.stubs, own ? modelStemOf(String(own)) : stem, listed.length ? 'only the stubs the generation lists are read' : 'every service is answered by its default') };
    }
    return { dir, stem, modelDir: path.dirname(path.resolve(domainFile)) };
}

/**
 * The folder that holds `<stem>.stubs/`, from a --stubs that names it or names the stubs folder itself (R11.9); a
 * note on stderr when it holds none, so that a wrong folder is never ignored silently.
 */
function stubsFolder(flag: string, stem: string, otherwise: string): string {
    const given = path.resolve(flag);
    const dir = path.basename(given).endsWith('.stubs') ? path.dirname(given) : given;
    if (!existsSync(path.join(dir, `${stem}.stubs`))) log(`synthesis: no ${stem}.stubs/ in ${dir}; ${otherwise}`);
    return dir;
}

/** `synthesis stub-types <domain>`: the generated types of the model's stubs (R11.2), next to the model unless --out. */
async function stubTypesCommand(args: Args, json: boolean): Promise<number> {
    const [domainFile] = args.positional;
    if (!domainFile) usage('stub-types needs <domain>');
    const domain = loadDomain(domainFile, inputOptions(args.flags));
    const { stubTypes } = await import('./interpreter/stub-types.js');
    // the model as its author names it: --model-file when another tool hands over a parsed copy
    const modelFile = path.basename(typeof args.flags['model-file'] === 'string' ? args.flags['model-file'] : domainFile).replace(/\.json$|\.ya?ml$/, '');
    const base = modelFile.replace(/\.domain$/, '');
    const out = typeof args.flags.out === 'string' ? path.resolve(args.flags.out) : path.join(path.dirname(path.resolve(domainFile)), `${base}.stub-types.ts`);
    const text = stubTypes(domain, { modelFile: modelFile.endsWith('.domain') ? modelFile : `${base}.domain` });
    writeFileSync(out, text);
    if (json) emit({ command: 'stub-types', ok: true, file: out, lines: text.split('\n').length });
    else log(`stub-types: ${out} (${text.split('\n').length} lines)`);
    return EXIT.ok;
}

/** `synthesis report <domain>`: the executability report (§10), from the model alone. */
async function reportCommand(args: Args, json: boolean): Promise<number> {
    const [domainFile] = args.positional;
    if (!domainFile) usage('report needs <domain>');
    const domain = loadDomain(domainFile, inputOptions(args.flags));
    const interp = await import('./interpreter/index.js');
    // the written stubs of <model>.stubs/, next to the model unless --stubs names the folder that holds it (R11.9)
    const stem = modelStemOf(typeof args.flags['model-file'] === 'string' ? args.flags['model-file'] : domainFile);
    const stubs = typeof args.flags.stubs === 'string' ? stubsFolder(args.flags.stubs, stem, 'every service is answered by its default') : path.dirname(path.resolve(domainFile));
    const entries = interp.report(domain, { dir: stubs, stem });
    const counts = { executable: 0, 'with a stub': 0, 'not executable': 0 } as Record<string, number>;
    for (const e of entries) if (e.class) counts[e.class]++;
    if (json) {
        emit({ command: 'report', ok: true, counts, elements: entries });
        return EXIT.ok;
    }
    const shown = args.flags.all ? entries : entries.filter(e => e.codes.length || e.class === 'not executable');
    for (const e of shown) {
        console.log(`${e.element}${e.class ? ` — ${e.class}` : ''}${e.codes.length ? ` [${e.codes.join(', ')}]` : ''}`);
        for (const m of e.messages) console.log(`    ${m.code}  ${m.message}`);
    }
    log(`report: ${counts.executable} executable, ${counts['with a stub']} with a stub, ${counts['not executable']} not executable (of ${entries.filter(e => e.class).length} classified elements; ${entries.length - shown.length} without a code not shown${args.flags.all ? '' : ', --all lists them'})`);
    return EXIT.ok;
}

/**
 * `synthesis twin <domain> [<scenario>] --twin FILE`: the model served as its API (ROADMAP, M14), on a port, until
 * interrupted. `twin bind <openapi> <domain>` writes a first twin document from the names; `twin check <twin>
 * <domain>` reads one against the model and the description.
 */
async function twinCommand(args: Args, json: boolean): Promise<number> {
    const f = args.flags;
    const { bindTwin, checkTwin, createTwin, summarizeTwin } = await import('./twin/index.js');
    const { fileStore, loadTwinFiles, readTwinFile, serveTwin } = await import('./node/twin.js');
    const printFindings = (findings: { code: string; severity: string; operation?: string; at?: string; message: string }[]) => {
        for (const x of findings) log(`[${x.severity}] ${x.code}${x.at ? ` ${x.at}` : ''}: ${x.message}`);
    };
    const [first, second, third] = args.positional;

    if (first === 'bind') {
        if (!second || !third) usage('twin bind needs <openapi> <domain>');
        const domain = loadDomain(third, inputOptions(f));
        const openapi = readTwinFile(path.resolve(second));
        const out = typeof f.out === 'string' ? path.resolve(f.out) : undefined;
        const from = out ? path.dirname(out) : process.cwd();
        const doc = bindTwin(domain, openapi, { openapi: relativeTo(from, path.resolve(second)), model: relativeTo(from, path.resolve(third)), ...(typeof f.context === 'string' ? { context: f.context } : {}) });
        const findings = checkTwin(domain, openapi, doc);
        const text = JSON.stringify(doc, null, 2) + '\n';
        if (out) {
            mkdirSync(path.dirname(out), { recursive: true });
            writeFileSync(out, text);
        } else if (!json) process.stdout.write(text);
        const s = summarizeTwin(openapi, doc);
        if (json) emit({ command: 'twin bind', ok: true, ...(out ? { out } : { document: doc }), summary: s, findings });
        else printFindings(findings);
        log(`twin bind: ${s.operations} operations, ${s.commands} commands, ${s.reads} reads, ${s.lists} lists, ${s.unbound} left unbound; ${findings.filter(x => x.severity === 'error').length} to complete${out ? ` → ${out}` : ''}`);
        return EXIT.ok;
    }

    if (first === 'check') {
        if (!second) usage('twin check needs <twin> [<domain>]');
        const files = loadTwinFiles(second, typeof f.openapi === 'string' ? { openapi: f.openapi } : {});
        const domainFile = third ?? files.modelFile;
        if (!domainFile) usage('twin check needs <domain>: the twin document names no model');
        const domain = loadDomain(domainFile, inputOptions(f));
        const findings = checkTwin(domain, files.openapi, files.document);
        const errors = findings.filter(x => x.severity === 'error').length;
        const s = summarizeTwin(files.openapi, files.document);
        if (json) emit({ command: 'twin check', ok: errors === 0, summary: s, findings });
        else printFindings(findings);
        log(`${errors ? 'FAILED' : 'OK'}: ${s.operations} operations, ${s.commands} commands, ${s.reads} reads, ${s.lists} lists, ${s.evaluations} evaluated, ${s.unbound} unbound; ${errors} error(s), ${findings.length - errors} warning(s).`);
        return errors ? EXIT.conflict : EXIT.ok;
    }

    if (!first) usage('twin needs <domain> [<scenario>] --twin FILE, or twin bind <openapi> <domain>, or twin check <twin> <domain>');
    if (typeof f.twin !== 'string') usage('twin needs --twin FILE, the twin document (synthesis twin bind writes a first one)');
    const files = loadTwinFiles(f.twin, typeof f.openapi === 'string' ? { openapi: f.openapi } : {});
    const inputs = second ? loadInputs({ domain: first, scenario: second }, inputOptions(f)) : undefined;
    const domain = inputs?.domain ?? loadDomain(first, inputOptions(f));
    const findings = checkTwin(domain, files.openapi, files.document);
    printFindings(findings);
    if (findings.some(x => x.severity === 'error') && f.force !== true) {
        log(`FAILED: the twin document has ${findings.filter(x => x.severity === 'error').length} error(s); --force serves it as it is.`);
        return EXIT.conflict;
    }
    const clock = typeof f.clock === 'string' ? f.clock : 'manual';
    if (clock !== 'manual' && clock !== 'wall') usage(`--clock needs manual or wall, got "${clock}"`);
    // the model's written stubs, next to the model unless --stubs names their folder (R11.9); never a request's (R11.5)
    const env = stubPlaces(first, files.documentFile, f);
    const seed = typeof f.seed === 'string' ? f.seed : undefined;
    const asOf = typeof f['as-of'] === 'string' ? f['as-of'] : undefined;
    const generation = typeof f.generation === 'string' ? (readJson(path.resolve(f.generation), 'generation') as Generation) : undefined;
    const history = typeof f.history === 'string' ? f.history : 'exact';
    if (history !== 'exact' && history !== 'planned') usage(`--history needs exact or planned, got "${history}"`);
    // the texts a language model wrote for the scenario's inferred fields (M15, M16): read from the lock beside the
    // scenario; the command line asks no model, so an instance whose text the lock lacks answers with its fallback
    const inferences = typeof f.inferences === 'string' ? f.inferences : 'off';
    if (inferences === 'live') usage('--inferences live asks a model, and the command line has none: create the twin from a program with an inferrer (createTwin), then serve its lock with --inferences pinned');
    if (inferences !== 'off' && inferences !== 'pinned') usage(`--inferences needs off or pinned, got "${inferences}"`);
    const lockFile = inferences === 'pinned' && inputs?.scenarioFile ? inferencesFile(inputs.scenarioFile) : undefined;
    if (inferences === 'pinned' && (!lockFile || !existsSync(lockFile))) log(`note: --inferences pinned reads ${lockFile ? path.basename(lockFile) : 'the lock beside the scenario'}, which is not there: every inferred field answers with its fallback`);
    const twin = createTwin(domain, {
        twin: files.document,
        openapi: files.openapi,
        ...(generation ? { generation } : f.empty === true ? { world: 'empty' as const } : { ...(inputs ? { parsed: inputs.scenario } : {}), ...(history === 'planned' ? { history: 'planned' as const } : {}) }),
        ...(lockFile && existsSync(lockFile) ? { inferences: { policy: 'pinned' as const, lock: readFileSync(lockFile, 'utf8'), ...(typeof f['inference-model'] === 'string' ? { model: f['inference-model'] } : {}) } } : {}),
        ...(seed !== undefined ? { seed } : {}),
        ...(asOf ? { asOf } : {}),
        env,
        clock,
        ...(typeof f.control === 'string' ? { control: f.control } : {}),
        ...(typeof f.store === 'string' ? { store: fileStore(path.resolve(f.store)) } : {}),
    });
    const world = await twin.snapshot();
    const s = summarizeTwin(files.openapi, files.document);
    const served = await serveTwin(twin, { port: numberFlag(f, 'port') ?? 4010, ...(typeof f.host === 'string' ? { host: f.host } : {}) });
    const base = (files.document.base ?? twin.api.base) || '/';
    const url = `http://${typeof f.host === 'string' ? f.host : '127.0.0.1'}:${served.port}${base}`;
    if (json) emit({ command: 'twin', ok: true, url, port: served.port, summary: s, world: { individuals: allIndividuals(world).length, steps: world.log?.length ?? 0, seed: world.recipe.seed, clock: await twin.clock() } });
    log(`twin: ${url} — ${s.commands} commands, ${s.reads} reads, ${s.lists} lists, ${s.unbound} unbound of ${s.operations} operations; world of ${allIndividuals(world).length} individuals and ${world.log?.length ?? 0} steps, seed ${world.recipe.seed ?? '0'}, ${clock} clock at ${await twin.clock()}${typeof f.control === 'string' ? `; control routes under ${f.control}` : ''}`);
    await new Promise<void>(resolve => {
        process.once('SIGINT', resolve);
        process.once('SIGTERM', resolve);
    });
    await served.close();
    return EXIT.ok;
}

async function showCommand(args: Args, json: boolean): Promise<number> {
    const [file, entityArg, idArg] = args.positional;
    if (!file || !entityArg) usage('show needs <generation.json> <Entity> <id> (or <Entity>:<id>)');
    let entity = entityArg;
    let id = idArg;
    if (id === undefined && entityArg.includes(':')) [entity, id] = [entityArg.slice(0, entityArg.indexOf(':')), entityArg.slice(entityArg.indexOf(':') + 1)];
    if (!id) usage('show needs <generation.json> <Entity> <id> (or <Entity>:<id>)');
    const gen = readJson(file, 'generation') as Generation;
    if (!gen || typeof gen !== 'object' || typeof gen.recipe !== 'object' || gen.synthetic !== true) throw new InputError(`${file} is not a generation document (https://specy.ai/schemas/generation/1.json)`);
    if (!gen.individuals) throw new InputError(`${file} carries no individuals (written with --individuals none); its recipe makes them again: synthesis generation with seed ${gen.recipe.seed ?? '?'}`);
    const context = typeof args.flags.context === 'string' ? args.flags.context : undefined;
    const found = findIndividuals(gen, entity, id, context);
    if (!found.length) {
        const entities = [...new Set(allIndividuals(gen).map(x => x.individual.$entity))].sort();
        throw new InputError(entities.includes(entity) ? `no ${entity} ${id} in ${file}` : `no individual of ${entity} in ${file}; it holds ${entities.join(', ') || 'none'}`);
    }
    if (found.length > 1) throw new InputError(`${entity} ${id} names ${found.length} individuals: ${found.slice(0, 8).map(x => `${x.individual.$context ? `${x.individual.$context}.` : ''}${String(x.individual.$id)}`).join(', ')}${found.length > 8 ? ', …' : ''}; give more of the identity${found.some(x => x.individual.$context) ? ' or --context' : ''}`);
    const { individual, owners } = found[0];
    const ref: GenerationRef = { $ref: individual.$entity, id: individual.$id, ...(individual.$context !== undefined ? { $context: individual.$context } : {}) };
    const history = historyOf(gen, ref);
    const checks = checksOf(gen, ref);
    if (json) {
        emit({ command: 'show', ok: true, file: path.resolve(file), generation: gen.name, individual, owners, checks, history });
        return EXIT.ok;
    }
    const key = (r: GenerationRef) => `${r.$context ? `${r.$context}.` : ''}${r.$ref}:${String(r.id)}`;
    const lines: string[] = [];
    lines.push(`${key(ref)}${owners.length ? `  (inside ${owners.map(key).join(' › ')})` : ''}`);
    lines.push(`  synthetic, from generation ${gen.name} (seed ${gen.recipe.seed ?? '?'}, model ${gen.model.id ?? gen.model.digest ?? '?'})`);
    lines.push('');
    lines.push(JSON.stringify(individual, null, 2));
    if (checks.length) {
        lines.push('', 'checks');
        for (const c of checks) lines.push(`  ${c.holds ? '✓' : '✗'} ${c.path ? `${c.path}: ` : ''}${c.label}${c.detail ? `   ${c.detail}` : ''}`);
    }
    lines.push('', history.length ? `history (${history.length} step${history.length > 1 ? 's' : ''})` : 'history: no step of the log is about it');
    for (const s of history) lines.push(...stepLines(s, ref));
    if (history.some(s => s.exact === false)) lines.push('', 'Steps read from synthy\'s log are not exact: they list the state and the fields a transition sets to now(), today() or a literal; a slot they do not list shows its final value.');
    process.stdout.write(lines.join('\n') + '\n');
    return EXIT.ok;
}

/** One step of an instance's history, as `show` prints it. */
function stepLines(s: GenerationStep, ref: GenerationRef): string[] {
    const when = s.at.replace('T', ' ').replace(/Z$/, '');
    const head = `  #${String(s.step).padEnd(6)}${when}  `;
    const pad = ' '.repeat(head.length);
    const out: string[] = [];
    const sameRef = (r?: GenerationRef) => !!r && r.$ref === ref.$ref && String(r.id) === String(ref.id);
    const about = s.about && !sameRef(s.about) ? `  about ${s.about.$ref}:${String(s.about.id)}` : '';
    if (s.kind === 'command' && s.outcome === 'rejected') {
        out.push(`${head}${s.command?.name ?? `"${s.operation ?? 'operation'}"`} REFUSED${s.rejection?.state ? ` in state ${s.rejection.state}` : ''}${about}`);
        const r = s.rejection ?? {};
        out.push(`${pad}${[r.precondition, r.condition].filter(Boolean).join(': ')}${r.reason ? ` — "${r.reason}"` : ''}`);
    } else if (s.kind === 'command') {
        const what = s.command ? `${s.command.name}${s.operation ? ` ("${s.operation}")` : ''}` : `"${s.operation ?? 'operation'}" (no command)`;
        out.push(`${head}${what}${s.transition ? `  ${s.transition.from} → ${s.transition.to}` : ''}${about}`);
        const changes = (s.changes ?? []).filter(c => sameRef(c.target)).map(c => `${c.path}: ${c.from === undefined ? '?' : c.from === null ? '—' : String(c.from)} → ${c.to === null ? '—' : String(c.to)}`);
        if (changes.length) out.push(`${pad}${changes.join(', ')}`);
    } else {
        out.push(`${head}${s.kind} ${(s.events ?? []).map(e => e.name).join(', ')}${about}`);
    }
    if (s.kind !== 'event' && s.events?.length) out.push(`${pad}emits ${s.events.map(e => e.name).join(', ')}`);
    if (s.causedBy) out.push(`${pad}caused by #${s.causedBy.step}${s.causedBy.event ? ` ${s.causedBy.event}` : ''}`);
    return out;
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

/**
 * `synthesis mcp`: the engine as Model Context Protocol tools, over stdio
 * (newline-delimited JSON-RPC 2.0). An agent writes scenarios and calls
 * `check` until they are sound; it never writes a row. `generate` certifies
 * with DuckDB, `explain_conflict` turns a code into what to change, `export`
 * writes fixtures where a stack expects them.
 *
 * No SDK: the protocol surface used here (initialize, ping, tools, resources)
 * is small, and test/mcp.test.ts drives it with the official client.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { check } from '../check/index.js';
import { InfeasibleScenario, type Conflict } from '../check/conflicts.js';
import { CODES, explain, formatExplanation } from '../check/codes.js';
import { GenerationInfeasible } from '../engine/generate.js';
import { starterScenario } from '../scenario/starter.js';
import { writeScenario, SCENARIO_FORMATS, type ScenarioFormat } from '../scenario/format.js';
import type { Certificate } from '../verify/certificate.js';
import { formatTrace } from '../verify/trace.js';
import { InputError, loadDomain, loadInputs, loadScenario, loadScenarioText, readOutputFolder, type Inputs, type InputOptions } from '../node/inputs.js';
import { refreshTrace, runGenerate, verifyDirectory } from '../node/run.js';
import { exportFixtures, ExportRefused, EXPORT_TARGETS, type ExportTarget } from '../node/export.js';
import { codegen, CODEGEN_TARGETS, type CodegenTarget } from '../codegen/index.js';
import { VERSION } from '../version.js';

/** Newest first; an unknown requested version is answered with the newest. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const INSTRUCTIONS = `synthy generates data that satisfies a Specy .domain model and a declared scenario, with a certificate DuckDB verifies.
Work this way: write the scenario yourself (.synth, or JSON/YAML per the synthy://schema/synth-scenario.json resource), naming only entities, fields, states and members of the .domain; call check until ok is true; read every warning (it says what the certificate will not cover); then generate. Never write rows yourself: the data comes from generate only.
On a conflict, change the declarations it names, guided by its arithmetic and remedy; explain_conflict gives the rule and an example. Paths are resolved against the server's working directory; prefer absolute paths.`;

type Json = Record<string, unknown>;

interface Tool {
    name: string;
    title: string;
    description: string;
    inputSchema: Json;
    annotations?: Json;
    run(args: Json, ctx: Context): Promise<ToolResult>;
}

interface ToolResult {
    /** Structured result; also sent as JSON text for clients that read text only. */
    data: Json;
    /** A human summary put first in the text content. */
    text?: string;
    isError?: boolean;
}

interface Context {
    input: InputOptions;
    notes: string[];
}

const str = (description: string) => ({ type: 'string', description });
const SCENARIO_ARGS = {
    scenario: str('Path to the scenario: .synth, .synth.json or .synth.yaml. Its domain-source (or "domain" key) names the model, resolved next to it.'),
    domain: str('Path to the .domain (or its parsed .domain.json/.yaml), when the scenario does not name it or you want another one.'),
    scenarioText: str('The scenario as JSON or YAML text, instead of a file (a .synth must be a file). Needs domain.'),
    format: { type: 'string', enum: ['json', 'yaml'], description: 'Encoding of scenarioText (detected when absent).' },
};

function inputsOf(args: Json, ctx: Context): Inputs {
    const scenario = typeof args.scenario === 'string' ? args.scenario : undefined;
    const domain = typeof args.domain === 'string' ? args.domain : undefined;
    if (scenario) return loadInputs({ scenario, domain }, ctx.input);
    if (typeof args.scenarioText === 'string') {
        if (!domain) throw new InputError('scenarioText needs domain: the path to the .domain it is written against.');
        const format = args.format === 'json' || args.format === 'yaml' ? args.format : undefined;
        const base = path.dirname(path.resolve(domain));
        return { domain: loadDomain(domain, ctx.input), scenario: loadScenarioText(args.scenarioText, format, base) };
    }
    throw new InputError('Give scenario (a path) or scenarioText (JSON or YAML) with domain.');
}

/** The certificate without its tables and passing questions: what an agent needs to act on. */
function certificateDigest(cert: Certificate): Json {
    const brief = (r: Certificate['hard'][number]) => ({ id: r.id, description: r.description, expected: r.expected, observed: r.observed, ...(r.error ? { error: r.error } : {}), source: r.source, ...(r.satisfies ? { satisfies: r.satisfies } : {}) });
    return {
        passed: cert.passed,
        engine: cert.engine,
        summary: cert.summary,
        failedHard: cert.hard.filter(r => !r.passed).map(brief),
        failedAdvisory: cert.advisory.filter(r => !r.passed).map(brief),
        plausibilityNotes: (cert.plausibility ?? []).filter(r => !r.passed).map(brief),
    };
}

const conflictLine = (c: Conflict) => `[${c.severity}] ${c.code}: ${c.message}${c.arithmetic ? ` (${c.arithmetic})` : ''}${c.remedy ? ` remedy: ${c.remedy}` : ''}`;

const TOOLS: Tool[] = [
    {
        name: 'check',
        title: 'Check a scenario',
        description: 'Check a scenario against its .domain without generating anything: is it sound (every name resolves) and feasible (the figures can all hold)? Returns ok, the conflicts (errors block generation; each names the declarations, the arithmetic and a remedy; warnings say what the certificate will not cover) and the plan summary, the same document as `synthesis check --json`. Call it after every edit until ok is true.',
        inputSchema: { type: 'object', properties: SCENARIO_ARGS },
        annotations: { readOnlyHint: true, openWorldHint: false },
        async run(args, ctx) {
            let inputs: Inputs;
            try {
                inputs = inputsOf(args, ctx);
            } catch (e) {
                // a .synth the parser refuses is a scenario to fix, like a conflict: same answer shape
                if (e instanceof InputError && e.diagnostics) {
                    const lines = e.diagnostics.map(d => `${d.line}:${d.column} [${d.severity}${d.code ? ` ${d.code}` : ''}] ${d.message}`);
                    return { data: { ok: false, parsed: false, diagnostics: e.diagnostics }, text: `NOT OK: the .synth does not parse against its domain.\n${lines.join('\n')}` };
                }
                throw e;
            }
            const report = check(inputs.domain, inputs.scenario);
            const errors = report.conflicts.filter(c => c.severity === 'error');
            const text = report.ok
                ? `OK: sound and feasible, ${report.conflicts.length} warning(s).${report.conflicts.length ? '\n' + report.conflicts.map(conflictLine).join('\n') : ''}`
                : `NOT OK: ${errors.length} conflict(s).\n${report.conflicts.map(conflictLine).join('\n')}\nexplain_conflict gives the rule behind a code.`;
            return { data: { ok: report.ok, conflicts: report.conflicts, summary: report.summary }, text };
        },
    },
    {
        name: 'generate',
        title: 'Generate and certify',
        description: 'Generate the rows a scenario declares into a folder (one CSV or JSON file per table, the log tables, questions, load.sql, verify.py, traceability.json, report.md) and certify them with DuckDB. Returns the tables, the warnings, the certificate digest (failed questions only) and the traceability summary. The scenario must pass check first.',
        inputSchema: {
            type: 'object',
            properties: {
                ...SCENARIO_ARGS,
                out: str('Output folder (created). Default: synthy-out/<scenario name> next to the scenario.'),
                seed: str('Override the scenario seed.'),
                tableFormat: { type: 'string', enum: ['csv', 'json'], description: 'Table files as CSV (default) or JSON rows.' },
                verify: { type: 'boolean', description: 'Certify with DuckDB (default true).' },
            },
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async run(args, ctx) {
            const inputs = inputsOf(args, ctx);
            const out = typeof args.out === 'string' ? args.out : path.join(inputs.scenarioFile ? path.dirname(path.resolve(inputs.scenarioFile)) : process.cwd(), 'synthy-out', inputs.scenario.name ?? 'scenario');
            try {
                const run = await runGenerate(inputs, {
                    out,
                    seed: typeof args.seed === 'string' || typeof args.seed === 'number' ? String(args.seed) : undefined,
                    format: args.tableFormat === 'json' ? 'json' : 'csv',
                    verify: args.verify !== false,
                    note: m => ctx.notes.push(m),
                });
                const cert = run.certificate ? certificateDigest(run.certificate) : undefined;
                const data: Json = {
                    ok: run.ok,
                    out: run.out,
                    seed: run.dataset.manifest.seed,
                    tables: run.dataset.tables.map(t => ({ name: t.name, entity: t.entity, rows: t.rows.length, columns: t.columns.length })),
                    warnings: run.dataset.warnings.map(c => ({ code: c.code, message: c.message })),
                    certificate: cert,
                    traceability: run.trace.summary,
                    files: run.files,
                };
                const rows = run.dataset.tables.reduce((n, t) => n + t.rows.length, 0);
                const text = `${run.ok ? 'Generated' : 'Generated, but the certificate FAILS'}: ${rows} rows in ${run.dataset.tables.length} tables under ${run.out}.${run.certificate ? ` Certificate ${run.certificate.passed ? 'PASSED' : 'FAILED'}: hard ${run.certificate.summary.hard.passed}/${run.certificate.summary.hard.total}, advisory ${run.certificate.summary.advisory.passed}/${run.certificate.summary.advisory.total}, plausibility ${run.certificate.summary.plausibility?.passed ?? 0}/${run.certificate.summary.plausibility?.total ?? 0}.` : ' Not certified.'}`;
                return { data, text, isError: !run.ok };
            } catch (e) {
                if (e instanceof InfeasibleScenario) return { data: { ok: false, conflicts: e.conflicts }, text: `Not generated: the declarations cannot all hold.\n${e.conflicts.map(conflictLine).join('\n')}`, isError: true };
                if (e instanceof GenerationInfeasible) return { data: { ok: false, error: { kind: 'generation', message: e.message, details: e.details } }, text: `Not generated: ${e.message}`, isError: true };
                throw e;
            }
        },
    },
    {
        name: 'certify',
        title: 'Re-certify an output folder',
        description: 'Re-run every question of an output folder (questions.json) against its table files with DuckDB, as a stranger would, and rewrite certificate.json and traceability.json. Returns the certificate digest: failed questions only, with expected and observed answers and their SQL source.',
        inputSchema: { type: 'object', properties: { out: str('The folder generate (or export --to files) wrote.') }, required: ['out'] },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        async run(args) {
            const { folder, certificate, trace } = await verifyDirectory(String(args.out), { write: true });
            const text = `Certificate ${certificate.passed ? 'PASSED' : 'FAILED'} for ${folder.dir}: hard ${certificate.summary.hard.passed}/${certificate.summary.hard.total}, advisory ${certificate.summary.advisory.passed}/${certificate.summary.advisory.total}, plausibility ${certificate.summary.plausibility?.passed ?? 0}/${certificate.summary.plausibility?.total ?? 0}.`;
            return { data: { ok: certificate.passed, out: folder.dir, certificate: certificateDigest(certificate), traceability: trace.summary }, text, isError: !certificate.passed };
        },
    },
    {
        name: 'explain_conflict',
        title: 'Explain a conflict',
        description: 'Explain a SYN code, or a conflict exactly as check returned it: what the rule says, the usual causes, what to change, and a .synth before/after. Pass code (SYN-E017, E017) or conflict; with neither, lists every code.',
        inputSchema: {
            type: 'object',
            properties: {
                code: str('A code such as SYN-E011 or E011.'),
                conflict: { type: 'object', description: 'A conflict object from check: { code, severity, message, declarations, arithmetic?, remedy? }.' },
            },
        },
        annotations: { readOnlyHint: true, openWorldHint: false },
        async run(args) {
            if (!args.code && !args.conflict) {
                const list = Object.values(CODES).map(c => ({ code: c.code, severity: c.severity, title: c.title }));
                return { data: { codes: list }, text: list.map(c => `${c.code} ${c.severity}: ${c.title}`).join('\n') };
            }
            const x = args.conflict && typeof args.conflict === 'object' ? explain(args.conflict as unknown as Conflict) : explain(String(args.code));
            if (!x) return { data: { ok: false }, text: `Unknown code ${String(args.code ?? (args.conflict as Json)?.code)}. Call explain_conflict with no argument for the list.`, isError: true };
            return { data: x as unknown as Json, text: formatExplanation(x) };
        },
    },
    {
        name: 'starter',
        title: 'Starter scenario',
        description: 'A feasible first scenario derived from a .domain: one population per entity, children per parent, a horizon. A starting point to edit, not a design: rename it and replace its outcomes with what the user asked for.',
        inputSchema: {
            type: 'object',
            properties: {
                domain: str('Path to the .domain (or its parsed .domain.json/.yaml).'),
                format: { type: 'string', enum: [...SCENARIO_FORMATS], description: 'Encoding of the scenario returned (default synth).' },
                count: { type: 'integer', description: 'Rows per root entity.' },
                referenceCount: { type: 'integer', description: 'Rows per referenced (master data) entity.' },
                months: { type: 'integer', description: 'Horizon length in months.' },
                seed: { type: ['integer', 'string'], description: 'Seed.' },
                out: str('Write the scenario to this file as well.'),
            },
            required: ['domain'],
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        async run(args, ctx) {
            const domainFile = String(args.domain);
            const domain = loadDomain(domainFile, ctx.input);
            const num = (k: string) => (typeof args[k] === 'number' ? (args[k] as number) : undefined);
            const scenario = starterScenario(domain, { seed: args.seed as number | string | undefined, count: num('count'), referenceCount: num('referenceCount'), months: num('months') });
            const base = path.basename(domainFile).replace(/\.(json|ya?ml)$/i, '');
            scenario.domain = base.endsWith('.domain') ? base : `${base}.domain`;
            const format = (typeof args.format === 'string' ? args.format : 'synth') as ScenarioFormat;
            if (!SCENARIO_FORMATS.includes(format)) throw new InputError(`format must be synth, json or yaml, got "${format}"`);
            const text = writeScenario(scenario, format);
            if (typeof args.out === 'string') writeFileSync(args.out, text);
            const report = check(domain, scenario);
            return { data: { ok: report.ok, format, scenario: text, conflicts: report.conflicts, ...(typeof args.out === 'string' ? { written: path.resolve(args.out) } : {}) }, text };
        },
    },
    {
        name: 'convert',
        title: 'Convert a scenario',
        description: 'The same scenario in another encoding (.synth, JSON, YAML), canonical and lossless.',
        inputSchema: {
            type: 'object',
            properties: { scenario: str('Path to the scenario.'), to: { type: 'string', enum: [...SCENARIO_FORMATS] }, out: str('Write the result to this file as well.') },
            required: ['scenario', 'to'],
        },
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        async run(args, ctx) {
            const to = String(args.to) as ScenarioFormat;
            if (!SCENARIO_FORMATS.includes(to)) throw new InputError(`to must be synth, json or yaml, got "${to}"`);
            const scenario = loadScenario(String(args.scenario), { ...ctx.input, keepFiles: true });
            const text = writeScenario(scenario, to, { domain: scenario.domain });
            if (typeof args.out === 'string') writeFileSync(args.out, text);
            return { data: { ok: true, to, scenario: text, ...(typeof args.out === 'string' ? { written: path.resolve(args.out) } : {}) }, text };
        },
    },
    {
        name: 'trace',
        title: 'Requirement traceability',
        description: 'The requirement → fixture → question map of an output folder: for every requirement id an outcome or a domain element cites (satisfies [REQ-…]), the declarations, the tables holding the evidence, the questions and what the certificate answered.',
        inputSchema: { type: 'object', properties: { out: str('The folder generate or export wrote.') }, required: ['out'] },
        annotations: { readOnlyHint: true, openWorldHint: false },
        async run(args) {
            const folder = readOutputFolder(String(args.out));
            const trace = refreshTrace(folder, folder.certificate);
            return { data: trace as unknown as Json, text: trace.requirements.length ? formatTrace(trace) : 'No outcome or domain element of this run names a requirement.' };
        },
    },
    {
        name: 'export',
        title: 'Export fixtures',
        description: `Write a certified output folder where a project's tests read it: "files" copies tables (CSV or JSON), questions, certificate, load.sql, verify.py and the traceability map to dest (Java, TypeScript); "edn" adds Clojure data (edn/<table>.edn, edn/questions.edn); "postgres" adds postgres.sql (CREATE TABLE and INSERTs, for psql or a Testcontainers init script); "parquet" writes the tables as Parquet through DuckDB; "dbt" writes seeds and one singular test per question into the dbt project at dest; "evalpack" writes a text-to-SQL test (questions.jsonl, gold.jsonl, schema.sql, run.py) of the hard questions that have a plain form and verified. Re-certifies first and refuses uncertified data unless force; the certificate written records the SHA-256 of the files it holds for.`,
        inputSchema: {
            type: 'object',
            properties: {
                out: str('The folder generate wrote.'),
                to: { type: 'string', enum: [...EXPORT_TARGETS] },
                dest: str('Fixtures folder (files, edn, postgres, parquet, evalpack) or dbt project root (dbt).'),
                tableFormat: { type: 'string', enum: ['csv', 'json'], description: 'files: table encoding (default: the folder\'s).' },
                prefix: str('dbt: seed name prefix (default synthy_).'),
                force: { type: 'boolean', description: 'Export even when the certificate fails.' },
            },
            required: ['out', 'to', 'dest'],
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        async run(args) {
            try {
                const r = await exportFixtures(String(args.out), {
                    to: String(args.to) as ExportTarget,
                    dest: String(args.dest),
                    format: args.tableFormat === 'json' ? 'json' : args.tableFormat === 'csv' ? 'csv' : undefined,
                    prefix: typeof args.prefix === 'string' ? args.prefix : undefined,
                    force: args.force === true,
                });
                const text = `Exported ${r.files.length} files to ${r.dest} (${r.to}); certificate ${r.ok ? 'PASSED' : 'FAILED (forced)'}.`;
                return { data: { ok: r.ok, to: r.to, dest: r.dest, files: r.files, removed: r.removed, seeds: r.seeds, evalpack: r.evalpack, certificate: certificateDigest(r.certificate), traceability: r.trace.summary }, text, isError: !r.ok };
            } catch (e) {
                if (e instanceof ExportRefused) return { data: { ok: false, failed: e.failed }, text: e.message, isError: true };
                throw e;
            }
        },
    },
    {
        name: 'codegen',
        title: 'Generators from the model',
        description: `Emit generators of individuals from the model, for a project's own tests: one fast-check arbitrary, one type and one check per value type and entity (arbitraries.ts), the kinds the model uses as a runtime (kinds.ts), the pack's vocabulary, a vitest property test and a README. The emitted code depends on fast-check alone. With a scenario, its mixes, shares, distribution hints and bindings weight the draws; derivations and invariants an individual holds on its own are carried, rules across rows and population outcomes are not (each arbitrary says what it leaves out).`,
        inputSchema: {
            type: 'object',
            properties: {
                domain: str('Path to the .domain (or its parsed JSON/YAML).'),
                scenario: str('Path to a scenario, for weights, hints and bindings (optional).'),
                to: { type: 'string', enum: [...CODEGEN_TARGETS], description: 'The target (default fast-check).' },
                dest: str('The folder to write the generators into.'),
            },
            required: ['domain', 'dest'],
        },
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
        async run(args, ctx) {
            const to = (typeof args.to === 'string' ? args.to : 'fast-check') as CodegenTarget;
            if (!(CODEGEN_TARGETS as readonly string[]).includes(to)) return { data: { ok: false }, text: `codegen: --to must be ${CODEGEN_TARGETS.join('|')}, got "${to}".`, isError: true };
            const domainFile = String(args.domain);
            const domain = loadDomain(domainFile, ctx.input);
            const scenario = typeof args.scenario === 'string' ? loadScenario(args.scenario, ctx.input) : undefined;
            const r = codegen(domain, scenario, { to, domainFile: path.basename(domainFile), ...(typeof args.scenario === 'string' ? { scenarioFile: path.basename(args.scenario) } : {}) });
            const dest = path.resolve(String(args.dest));
            mkdirSync(dest, { recursive: true });
            for (const f of r.files) writeFileSync(path.join(dest, f.path), f.text);
            const elements = r.spec.elements.map(el => ({ name: el.name, kind: el.kind, fields: el.fields.length, derivations: el.derivations.length, invariants: el.invariants.length, notes: el.notes }));
            return { data: { ok: true, to, dest, files: r.files.map(f => f.path), elements, kinds: r.spec.kinds, notes: r.spec.notes }, text: `Wrote ${r.files.length} files to ${dest} (${to}): ${r.spec.elements.length} elements, kinds ${r.spec.kinds.join(', ') || 'none'}.` };
        },
    },
];

const RESOURCES = [
    { uri: 'synthy://schema/synth-scenario.json', name: 'synth-scenario.schema.json', title: 'Scenario JSON Schema', description: 'The JSON Schema of a scenario document (JSON or YAML encoding).', mimeType: 'application/schema+json' },
    { uri: 'synthy://codes', name: 'codes.json', title: 'SYN codes', description: 'Every conflict and warning code with its rule, causes, remedies and example.', mimeType: 'application/json' },
];

function schemaText(): string {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const file = [path.resolve(here, '../../schema/synth-scenario.schema.json')].find(f => existsSync(f));
    if (!file) throw new Error('synth-scenario.schema.json not found next to the package');
    return readFileSync(file, 'utf8');
}

class RpcError extends Error {
    constructor(readonly code: number, message: string) {
        super(message);
    }
}

export interface McpOptions {
    parser?: string;
    input?: NodeJS.ReadableStream;
    output?: NodeJS.WritableStream;
}

/** One request or notification; undefined for notifications. */
export async function handle(msg: Json, opts: { parser?: string } = {}): Promise<Json | undefined> {
    const id = msg.id as string | number | undefined;
    const isRequest = id !== undefined && id !== null;
    try {
        if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') throw new RpcError(-32600, 'Invalid Request');
        const result = await dispatch(msg.method, (msg.params ?? {}) as Json, opts);
        return isRequest ? { jsonrpc: '2.0', id, result } : undefined;
    } catch (e) {
        if (!isRequest) return undefined;
        const err = e instanceof RpcError ? { code: e.code, message: e.message } : { code: -32603, message: e instanceof Error ? e.message : String(e) };
        return { jsonrpc: '2.0', id, error: err };
    }
}

async function dispatch(method: string, params: Json, opts: { parser?: string }): Promise<Json> {
    switch (method) {
        case 'initialize': {
            const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : PROTOCOL_VERSIONS[0];
            return {
                protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
                capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
                serverInfo: { name: 'synthy', title: 'synthy: spec-conformant synthetic data', version: VERSION },
                instructions: INSTRUCTIONS,
            };
        }
        case 'ping':
            return {};
        case 'tools/list':
            return { tools: TOOLS.map(t => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, ...(t.annotations ? { annotations: t.annotations } : {}) })) };
        case 'tools/call': {
            const tool = TOOLS.find(t => t.name === params.name);
            if (!tool) throw new RpcError(-32602, `Unknown tool: ${String(params.name)}`);
            const ctx: Context = { input: { parser: opts.parser, note: m => ctx.notes.push(m) }, notes: [] };
            try {
                const r = await tool.run((params.arguments ?? {}) as Json, ctx);
                const data = ctx.notes.length ? { ...r.data, notes: ctx.notes } : r.data;
                return {
                    content: [{ type: 'text', text: `${r.text ? `${r.text}\n\n` : ''}${JSON.stringify(data)}` }],
                    structuredContent: data,
                    isError: r.isError === true,
                };
            } catch (e) {
                // a tool's failure is a result the model can read, not a protocol error
                const problem = e instanceof InputError ? { code: e.code ?? 'input', message: e.message, ...(e.problems ? { problems: e.problems } : {}) } : { code: 'internal', message: e instanceof Error ? e.message : String(e) };
                return { content: [{ type: 'text', text: `${problem.message}${'problems' in problem && problem.problems ? `\n${problem.problems.join('\n')}` : ''}` }], structuredContent: { ok: false, error: problem }, isError: true };
            }
        }
        case 'resources/list':
            return { resources: RESOURCES };
        case 'resources/templates/list':
            return { resourceTemplates: [] };
        case 'resources/read': {
            const uri = String(params.uri);
            if (uri === RESOURCES[0].uri) return { contents: [{ uri, mimeType: RESOURCES[0].mimeType, text: schemaText() }] };
            if (uri === RESOURCES[1].uri) return { contents: [{ uri, mimeType: RESOURCES[1].mimeType, text: JSON.stringify(Object.values(CODES), null, 2) }] };
            throw new RpcError(-32002, `Resource not found: ${uri}`);
        }
        default:
            if (method.startsWith('notifications/')) return {};
            throw new RpcError(-32601, `Method not found: ${method}`);
    }
}

/** Serve on stdio until the input closes. Tool calls run one at a time; logs go to stderr. */
export function serveMcp(opts: McpOptions = {}): Promise<void> {
    const input = opts.input ?? process.stdin;
    const output = opts.output ?? process.stdout;
    const send = (m: unknown) => output.write(JSON.stringify(m) + '\n');
    let queue = Promise.resolve();
    const rl = createInterface({ input, crlfDelay: Infinity });
    rl.on('line', line => {
        if (!line.trim()) return;
        let msg: unknown;
        try {
            msg = JSON.parse(line);
        } catch {
            send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
            return;
        }
        const one = async (m: unknown) => (m && typeof m === 'object' && !Array.isArray(m) ? handle(m as Json, opts) : { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
        const answer = async () => {
            if (Array.isArray(msg)) {
                const replies = (await Promise.all(msg.map(one))).filter(Boolean);
                if (replies.length) send(replies);
            } else {
                const reply = await one(msg);
                if (reply) send(reply);
            }
        };
        // pings and lists answer at once; tool calls wait their turn
        if (!Array.isArray(msg) && (msg as Json)?.method === 'tools/call') queue = queue.then(answer, answer);
        else void answer();
    });
    return new Promise(resolve => rl.on('close', () => void queue.then(resolve, resolve)));
}

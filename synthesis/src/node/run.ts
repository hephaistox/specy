/**
 * The generate and verify pipelines the CLI and the MCP server share: generate,
 * write the folder, certify with DuckDB, write the certificate and the
 * traceability map.
 */
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { generate } from '../engine/generate.js';
import { exactDataset } from '../interpreter/index.js';
import { datasetBundle } from '../emit/bundle.js';
import { loadSql, storedLoadStatements } from '../emit/loadsql.js';
import { tableFiles, type Dataset, type TableFormat } from '../emit/dataset.js';
import type { FileDigests, InputFile } from '../emit/formats.js';
import { enrich, type InferencePolicy, type InferenceReport, type Inferrer } from '../infer/index.js';
import { questionsFromFacts, type Question } from '../verify/questions.js';
import { certificateDocument, certify, type Certificate } from '../verify/certificate.js';
import { createNodeEngine } from '../verify/duckdb-node.js';
import { traceability, type Requirement, type TraceMap } from '../verify/trace.js';
import { describeData, reportMarkdown, type DataReport } from '../verify/report.js';
import { readRequirementsFile } from './sysreq.js';
import { inputFiles, nodeSha256, readJson, readOutputFolder, type Inputs, type OutputFolder } from './inputs.js';

export async function withEngine<T>(fn: (engine: Awaited<ReturnType<typeof createNodeEngine>>) => Promise<T>): Promise<T> {
    const engine = await createNodeEngine();
    try {
        return await fn(engine);
    } finally {
        await engine.close();
    }
}

/** The requirements the scenario's requirements-source declares, resolved next to the scenario file. */
export function scenarioRequirements(inputs: Pick<Inputs, 'scenario' | 'scenarioFile'>, note?: (m: string) => void): { source?: string; requirements?: Requirement[] } {
    const source = inputs.scenario.requirementsSource;
    if (!source) return {};
    const file = inputs.scenarioFile ? path.resolve(path.dirname(path.resolve(inputs.scenarioFile)), source) : path.resolve(source);
    const requirements = readRequirementsFile(file);
    if (!requirements) note?.(`requirements-source ${source} not found at ${file}; the traceability map lists ids without titles.`);
    return { source, requirements };
}

/** The lock of a scenario's inferences: beside it, `<scenario>.inferences.jsonl`. */
export function inferencesFile(scenarioFile: string): string {
    const dir = path.dirname(path.resolve(scenarioFile));
    const stem = path.basename(scenarioFile).replace(/\.(synth\.json|synth\.ya?ml|synth|json|ya?ml)$/i, '');
    return path.join(dir, `${stem}.inferences.jsonl`);
}

export interface GenerateOptions {
    out: string;
    seed?: string;
    format?: TableFormat;
    /** Certify with DuckDB (default true). */
    verify?: boolean;
    /**
     * `exact` (the default): the tables hold what a system running the model holds after the planned history
     * (`interpreter.exactDataset`), and the certificate checks them; `planned`: the generator's rows.
     */
    history?: 'exact' | 'planned';
    note?: (m: string) => void;
    /**
     * The texts a language model writes (M15), from the lock beside the scenario (`<scenario>.inferences.jsonl`):
     * `pinned` reads it alone; `live` asks `inferrer` for the texts it lacks and writes them to it. Left out: `off`.
     */
    inferences?: { policy: InferencePolicy; inferrer?: Inferrer; model?: string };
}

export interface GenerateRun {
    ok: boolean;
    out: string;
    format: TableFormat;
    dataset: Dataset;
    questions: Question[];
    certificate?: Certificate;
    trace: TraceMap;
    /** How the data looks (report.md), when it was certified. */
    report?: DataReport;
    files: string[];
    /** What the inferences wrote, and the lock they were read from, when the run inferred. */
    inferences?: { file: string; report: InferenceReport };
}

/** report.json and report.md, when there is a report. */
const reportFiles = (report: DataReport | undefined) => (report ? [{ path: 'report.json', text: JSON.stringify(report, null, 2) + '\n' }, { path: 'report.md', text: reportMarkdown(report) }] : []);

/** Generate into `out`. Throws InfeasibleScenario or GenerationInfeasible when the declarations cannot hold. */
export async function runGenerate(inputs: Inputs, opts: GenerateOptions): Promise<GenerateRun> {
    const format = opts.format ?? 'csv';
    const out = path.resolve(opts.out);
    const drawn = generate(inputs.domain, inputs.scenario, { seed: opts.seed });
    let dataset = opts.history === 'planned' ? drawn : exactDataset(inputs.domain, inputs.scenario, drawn).dataset;
    // the inferred fields, after the deterministic pass: from the lock, and from the host's model under `live`
    let inferences: GenerateRun['inferences'];
    const read: InputFile[] = inputFiles(inputs);
    if (opts.inferences && opts.inferences.policy !== 'off' && dataset.inferences?.length) {
        const file = inferencesFile(inputs.scenarioFile ?? path.join(process.cwd(), String(inputs.scenario.name ?? 'scenario')));
        const before = existsSync(file) ? readFileSync(file, 'utf8') : '';
        const enriched = await enrich(dataset, { policy: opts.inferences.policy, lock: before, inferrer: opts.inferences.inferrer, model: opts.inferences.model });
        const after = enriched.lock.print();
        if (opts.inferences.policy === 'live' && after !== before) writeFileSync(file, after);
        dataset = enriched.dataset;
        inferences = { file, report: enriched.report };
        if (after) read.push({ role: 'inferences', file: path.relative(inputs.scenarioFile ? path.dirname(path.resolve(inputs.scenarioFile)) : process.cwd(), file).split(path.sep).join('/'), sha256: nodeSha256(after) });
    }
    const questions = questionsFromFacts(dataset.facts);
    let certificate: Certificate | undefined;
    let report: DataReport | undefined;
    // the report is read from the tables the certificate just loaded
    if (opts.verify !== false) ({ certificate, report } = await withEngine(async engine => ({ certificate: await certify(dataset, engine, { questions }), report: await describeData(dataset.manifest, engine) })));
    const req = scenarioRequirements(inputs, opts.note);
    const trace = traceability(questions, { ...dataset.manifest, format }, { certificate, requirements: req.requirements, requirementsSource: req.source, scenario: inputs.scenario });
    mkdirSync(out, { recursive: true });
    // the same files the browser packs into its zip (src/emit/bundle.ts), plus load.sql and the map
    const bundle = datasetBundle(dataset, { questions, scenario: inputs.scenario, format, certificate, inputs: read, hash: nodeSha256 });
    const files = [
        ...bundle.files,
        { path: 'load.sql', text: loadSql({ ...dataset.manifest, format }) },
        { path: 'traceability.json', text: JSON.stringify(trace, null, 2) + '\n' },
        ...reportFiles(report),
    ];
    for (const f of files) writeFileSync(path.join(out, f.path), f.text);
    return { ok: certificate ? certificate.passed : true, out, format, dataset, questions, certificate: bundle.certificate, trace, ...(report ? { report } : {}), files: files.map(f => f.path), ...(inferences ? { inferences } : {}) };
}

export interface VerifyRun {
    folder: OutputFolder;
    certificate: Certificate;
    trace: TraceMap;
    report?: DataReport;
}

/**
 * Re-run every question of a folder against its table files. With `write`, the
 * certificate and the traceability map are rewritten there (the CLI's verify);
 * without, nothing is written (a project's test run).
 */
export async function verifyDirectory(dir: string, opts: { write?: boolean } = {}): Promise<VerifyRun> {
    const head = readOutputFolder(dir);
    // Parquet is read by the engine itself; CSV and JSON rows by synthy
    const stored = head.format === 'parquet';
    const folder = stored ? head : readOutputFolder(dir, { tables: true });
    const dataset: Dataset = folder.dataset ?? { tables: [], facts: [], manifest: folder.manifest, warnings: [], plan: folder.manifest.plan };
    const { asked, report } = await withEngine(async engine => {
        if (stored) for (const sql of storedLoadStatements(folder.manifest, folder.dir)) await engine.scalar(sql);
        return { asked: await certify(dataset, engine, { questions: folder.questions, load: !stored }), report: await describeData(folder.manifest, engine) };
    });
    const certificate = certificateDocument(asked, folderDigests(folder), folder.manifest);
    const trace = refreshTrace(folder, certificate);
    if (opts.write) {
        writeFileSync(path.join(folder.dir, 'certificate.json'), JSON.stringify(certificate, null, 2) + '\n');
        writeFileSync(path.join(folder.dir, 'traceability.json'), JSON.stringify(trace, null, 2) + '\n');
        for (const f of reportFiles(report)) writeFileSync(path.join(folder.dir, f.path), f.text);
    }
    return { folder, certificate, trace, ...(report ? { report } : {}) };
}

/** SHA-256 of a folder's table files and questions.json, as they are on disk. */
export function folderDigests(folder: Pick<OutputFolder, 'dir' | 'manifest'>): FileDigests {
    const out: FileDigests = {};
    for (const f of [...tableFiles(folder.manifest), 'questions.json']) {
        const file = path.join(folder.dir, f);
        if (existsSync(file)) out[f] = nodeSha256(readFileSync(file));
    }
    return out;
}

/** The map of a folder recomputed for a certificate, keeping the requirement titles it was written with. */
export function refreshTrace(folder: OutputFolder, certificate: Certificate | undefined, fileOf?: (table: string) => string): TraceMap {
    const prev = existsSync(path.join(folder.dir, 'traceability.json')) ? (readJson(path.join(folder.dir, 'traceability.json'), 'traceability') as TraceMap) : undefined;
    const scenarioFile = path.join(folder.dir, 'scenario.json');
    const scenario = existsSync(scenarioFile) ? (readJson(scenarioFile, 'scenario') as { name?: string; satisfies?: string[] }) : undefined;
    const requirements = prev?.requirementsSource
        ? prev.requirements.filter(e => e.declared !== false).map(e => ({ id: e.id, ...(e.title ? { title: e.title } : {}) }))
        : undefined;
    return traceability(folder.questions, folder.manifest, { certificate, requirements, requirementsSource: prev?.requirementsSource, scenario, fileOf });
}

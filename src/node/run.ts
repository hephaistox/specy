/**
 * The generate and verify pipelines the CLI and the MCP server share: generate,
 * write the folder, certify with DuckDB, write the certificate and the
 * traceability map.
 */
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { generate } from '../engine/generate.js';
import { datasetFiles } from '../emit/bundle.js';
import { loadSql } from '../emit/loadsql.js';
import type { Dataset, TableFormat } from '../emit/dataset.js';
import { questionsFromFacts, type Question } from '../verify/questions.js';
import { certify, type Certificate } from '../verify/certificate.js';
import { createNodeEngine } from '../verify/duckdb-node.js';
import { traceability, type Requirement, type TraceMap } from '../verify/trace.js';
import { readRequirementsFile } from './sysreq.js';
import { readJson, readOutputFolder, type Inputs, type OutputFolder } from './inputs.js';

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

export interface GenerateOptions {
    out: string;
    seed?: string;
    format?: TableFormat;
    /** Certify with DuckDB (default true). */
    verify?: boolean;
    note?: (m: string) => void;
}

export interface GenerateRun {
    ok: boolean;
    out: string;
    format: TableFormat;
    dataset: Dataset;
    questions: Question[];
    certificate?: Certificate;
    trace: TraceMap;
    files: string[];
}

/** Generate into `out`. Throws InfeasibleScenario or GenerationInfeasible when the declarations cannot hold. */
export async function runGenerate(inputs: Inputs, opts: GenerateOptions): Promise<GenerateRun> {
    const format = opts.format ?? 'csv';
    const out = path.resolve(opts.out);
    const dataset = generate(inputs.domain, inputs.scenario, { seed: opts.seed });
    const questions = questionsFromFacts(dataset.facts);
    let certificate: Certificate | undefined;
    if (opts.verify !== false) certificate = await withEngine(engine => certify(dataset, engine, { questions }));
    const req = scenarioRequirements(inputs, opts.note);
    const trace = traceability(questions, { ...dataset.manifest, format }, { certificate, requirements: req.requirements, requirementsSource: req.source, scenario: inputs.scenario });
    mkdirSync(out, { recursive: true });
    // the same files the browser packs into its zip (src/emit/bundle.ts), plus load.sql and the map
    const files = [
        ...datasetFiles(dataset, { questions, scenario: inputs.scenario, format, certificate }),
        { path: 'load.sql', text: loadSql({ ...dataset.manifest, format }) },
        { path: 'traceability.json', text: JSON.stringify(trace, null, 2) + '\n' },
    ];
    for (const f of files) writeFileSync(path.join(out, f.path), f.text);
    return { ok: certificate ? certificate.passed : true, out, format, dataset, questions, certificate, trace, files: files.map(f => f.path) };
}

export interface VerifyRun {
    folder: OutputFolder;
    certificate: Certificate;
    trace: TraceMap;
}

/**
 * Re-run every question of a folder against its table files. With `write`, the
 * certificate and the traceability map are rewritten there (the CLI's verify);
 * without, nothing is written (a project's test run).
 */
export async function verifyDirectory(dir: string, opts: { write?: boolean } = {}): Promise<VerifyRun> {
    const folder = readOutputFolder(dir, { tables: true });
    const certificate = await withEngine(engine => certify(folder.dataset!, engine, { questions: folder.questions }));
    const trace = refreshTrace(folder, certificate);
    if (opts.write) {
        writeFileSync(path.join(folder.dir, 'certificate.json'), JSON.stringify(certificate, null, 2) + '\n');
        writeFileSync(path.join(folder.dir, 'traceability.json'), JSON.stringify(trace, null, 2) + '\n');
    }
    return { folder, certificate, trace };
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

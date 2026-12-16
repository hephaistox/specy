/**
 * The files a generation leaves behind, as one list the CLI writes to a folder
 * and the browser packs into a zip. Same names, same contents, wherever it ran:
 * `synthesis verify <dir>` re-certifies either.
 */
import type { Dataset } from './dataset.js';
import { toCsv } from './csv.js';
import { toJson } from './json.js';
import type { TableFormat } from './dataset.js';
import { zipStore } from './zip.js';
import type { Question } from '../verify/questions.js';
import { questionsFromFacts } from '../verify/questions.js';
import { certificateDocument, type Certificate } from '../verify/certificate.js';
import type { Scenario } from '../scenario/model.js';
import { writeScenario } from '../scenario/format.js';
import type { Manifest, PlanSummary, StoredFormat } from './dataset.js';
import type { Conflict } from '../check/conflicts.js';
import { dataDigests, MANIFEST_SCHEMA_ID, type Hasher, type InputFile } from './formats.js';
import { VERIFY_PY } from './verifypy.js';

export interface OutputFile {
    path: string;
    text: string;
}

export interface BundleOptions {
    questions?: Question[];
    certificate?: Certificate;
    /** Included as scenario.json (canonical, with $schema) when given, so the archive carries its own declaration. */
    scenario?: Scenario;
    /** Table files as CSV (default) or JSON rows. `synthesis verify` reads either. */
    format?: TableFormat;
    /** The files read to make the data (node runs), recorded in the manifest with their SHA-256. */
    inputs?: InputFile[];
    /** SHA-256 of a file's text for the certificate's digests: Node passes its native one, the default is src/emit/sha256.ts. */
    hash?: Hasher;
}

/** manifest.json as a folder holds it: keys in a fixed order, `$schema` first. */
export function manifestDocument(manifest: Manifest, extra: { format?: StoredFormat; database?: string; inputs?: InputFile[]; plan?: PlanSummary; warnings?: Conflict[] } = {}): Manifest & { plan?: PlanSummary; warnings?: Conflict[] } {
    const set = Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== undefined));
    const { $schema, tool, version, seed, scenarioDigest, domainDigest, inputs, asOf, horizon, tables, facts, ...rest } = { ...manifest, ...set } as Manifest & { plan?: PlanSummary; warnings?: Conflict[] };
    return { $schema: $schema ?? MANIFEST_SCHEMA_ID, tool, version, seed, scenarioDigest, domainDigest, ...(inputs ? { inputs } : {}), asOf, ...(horizon ? { horizon } : {}), tables, facts, ...rest };
}

export function questionsSql(questions: Question[]): string {
    const lines: string[] = ['-- synthy questions: run each against the CSVs; the comment states the expected answer'];
    for (const q of questions) {
        lines.push('', `-- ${q.id} [${q.tier}] ${q.description}`, `-- expected: ${JSON.stringify(q.expected)}`, `${q.sql};`);
    }
    return lines.join('\n') + '\n';
}

export interface Bundle {
    files: OutputFile[];
    manifest: Manifest;
    /** The certificate as certificate.json holds it, with the digests of the files above. */
    certificate?: Certificate;
}

/** The files of a generation, and the manifest and certificate as they were written. */
export function datasetBundle(dataset: Dataset, opts: BundleOptions = {}): Bundle {
    const questions = opts.questions ?? questionsFromFacts(dataset.facts);
    const format: TableFormat = opts.format ?? 'csv';
    const files: OutputFile[] = dataset.tables.map(t => (format === 'json' ? { path: `${t.name}.json`, text: toJson(t) } : { path: `${t.name}.csv`, text: toCsv(t) }));
    // manifest.json also carries the format, the plan and the warnings: `synthesis verify <dir>` reads them back
    const manifest = manifestDocument(dataset.manifest, { format, inputs: opts.inputs, plan: dataset.plan, warnings: dataset.warnings });
    files.push({ path: 'manifest.json', text: JSON.stringify(manifest, null, 2) + '\n' });
    files.push({ path: 'questions.json', text: JSON.stringify(questions, null, 2) + '\n' });
    files.push({ path: 'questions.sql', text: questionsSql(questions) });
    let certificate: Certificate | undefined;
    if (opts.certificate) {
        certificate = certificateDocument(opts.certificate, dataDigests(files, dataset.tables.map(t => `${t.name}.${format}`), opts.hash), manifest);
        files.push({ path: 'certificate.json', text: JSON.stringify(certificate, null, 2) + '\n' });
    }
    if (opts.scenario) files.push({ path: 'scenario.json', text: writeScenario(opts.scenario, 'json') });
    files.push({ path: 'verify.py', text: VERIFY_PY });
    return { files, manifest, certificate };
}

export function datasetFiles(dataset: Dataset, opts: BundleOptions = {}): OutputFile[] {
    return datasetBundle(dataset, opts).files;
}

/** A zip of `datasetFiles`, byte-reproducible for the same dataset. */
export function datasetArchive(dataset: Dataset, opts: BundleOptions = {}): Uint8Array {
    return zipStore(datasetFiles(dataset, opts).map(f => ({ path: f.path, data: f.text })));
}

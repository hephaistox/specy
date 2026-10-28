/**
 * The files a generation leaves behind, as one list the CLI writes to a folder
 * and the browser packs into a zip. Same names, same contents, wherever it ran:
 * `synthy verify <dir>` re-certifies either.
 */
import type { Dataset } from './dataset.js';
import { toCsv } from './csv.js';
import { toJson } from './json.js';
import type { TableFormat } from './dataset.js';
import { zipStore } from './zip.js';
import type { Question } from '../verify/questions.js';
import { questionsFromFacts } from '../verify/questions.js';
import type { Certificate } from '../verify/certificate.js';
import type { Scenario } from '../scenario/model.js';
import { writeScenario } from '../scenario/format.js';

export interface OutputFile {
    path: string;
    text: string;
}

export interface BundleOptions {
    questions?: Question[];
    certificate?: Certificate;
    /** Included as scenario.json (canonical, with $schema) when given, so the archive carries its own declaration. */
    scenario?: Scenario;
    /** Table files as CSV (default) or JSON rows. `synthy verify` reads either. */
    format?: TableFormat;
}

export function questionsSql(questions: Question[]): string {
    const lines: string[] = ['-- synthy questions: run each against the CSVs; the comment states the expected answer'];
    for (const q of questions) {
        lines.push('', `-- ${q.id} [${q.tier}] ${q.description}`, `-- expected: ${JSON.stringify(q.expected)}`, `${q.sql};`);
    }
    return lines.join('\n') + '\n';
}

export function datasetFiles(dataset: Dataset, opts: BundleOptions = {}): OutputFile[] {
    const questions = opts.questions ?? questionsFromFacts(dataset.facts);
    const format: TableFormat = opts.format ?? 'csv';
    const files: OutputFile[] = dataset.tables.map(t => (format === 'json' ? { path: `${t.name}.json`, text: toJson(t) } : { path: `${t.name}.csv`, text: toCsv(t) }));
    // manifest.json also carries the format, the plan and the warnings: `synthy verify <dir>` reads them back
    files.push({ path: 'manifest.json', text: JSON.stringify({ ...dataset.manifest, format, plan: dataset.plan, warnings: dataset.warnings }, null, 2) + '\n' });
    files.push({ path: 'questions.json', text: JSON.stringify(questions, null, 2) + '\n' });
    files.push({ path: 'questions.sql', text: questionsSql(questions) });
    if (opts.certificate) files.push({ path: 'certificate.json', text: JSON.stringify(opts.certificate, null, 2) + '\n' });
    if (opts.scenario) files.push({ path: 'scenario.json', text: writeScenario(opts.scenario, 'json') });
    return files;
}

/** A zip of `datasetFiles`, byte-reproducible for the same dataset. */
export function datasetArchive(dataset: Dataset, opts: BundleOptions = {}): Uint8Array {
    return zipStore(datasetFiles(dataset, opts).map(f => ({ path: f.path, data: f.text })));
}

/**
 * Fixtures for a project: a certified output folder rewritten where a stack
 * expects test data. The rows are never touched, only re-encoded: `files`
 * copies the folder (CSV or JSON tables), `edn` adds Clojure data next to the
 * CSVs, `postgres` a PostgreSQL script, `dbt` writes seeds and turns every
 * question into a dbt singular test, `parquet` stores the tables through
 * DuckDB, `evalpack` makes a text-to-SQL test of the questions.
 * The data is re-certified first; uncertified data is not exported, and the
 * certificate written records the SHA-256 of the files it holds for.
 */
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Column, ColumnType, Manifest, Table, TableFormat } from '../emit/dataset.js';
import { quoteIdent, sqlType, tableFile } from '../emit/dataset.js';
import { toCsv } from '../emit/csv.js';
import { toJson } from '../emit/json.js';
import { formatCell } from '../emit/csv.js';
import { loadSql } from '../emit/loadsql.js';
import { manifestDocument, questionsSql } from '../emit/bundle.js';
import { postgresSql } from '../emit/postgres.js';
import { evalCategory, evalpackReadme, evalpackSchema, RUN_PY, type EvalCategory, type EvalItem, type GoldItem } from '../emit/evalpack.js';
import { VERIFY_PY } from '../emit/verifypy.js';
import type { FileDigests } from '../emit/formats.js';
import { certificateDocument, certify, type Certificate } from '../verify/certificate.js';
import { allowedDeviation, type Question } from '../verify/questions.js';
import type { SqlEngine } from '../verify/sql-engine.js';
import { tablesRead, type TraceMap } from '../verify/trace.js';
import { readOutputFolder, InputError, nodeSha256, type OutputFolder } from './inputs.js';
import { refreshTrace, withEngine } from './run.js';

export const EXPORT_TARGETS = ['files', 'dbt', 'edn', 'postgres', 'parquet', 'evalpack'] as const;
export type ExportTarget = (typeof EXPORT_TARGETS)[number];

export interface ExportOptions {
    to: ExportTarget;
    /** Where to write: the fixtures folder (files, edn, postgres, parquet, evalpack) or the dbt project root (dbt). */
    dest: string;
    /** files: the table encoding (default: the folder's). */
    format?: TableFormat;
    /** dbt: the seed name prefix (default `synthy_`). */
    prefix?: string;
    /** Export even when the certificate fails (the result says so). */
    force?: boolean;
}

export interface ExportResult {
    ok: boolean;
    to: ExportTarget;
    dest: string;
    certificate: Certificate;
    trace: TraceMap;
    /** Written files, relative to dest. */
    files: string[];
    /** Files of an earlier export at dest that this one no longer writes, removed. */
    removed: string[];
    /** dbt: seed name of each table. */
    seeds?: Record<string, string>;
    /** evalpack: the questions it holds, by category, and those left out because their answer did not verify. */
    evalpack?: { items: number; byCategory: Record<EvalCategory, number>; unverified: string[] };
}

export async function exportFixtures(dir: string, opts: ExportOptions): Promise<ExportResult> {
    if (!(EXPORT_TARGETS as readonly string[]).includes(opts.to)) throw new InputError(`export --to must be one of ${EXPORT_TARGETS.join(', ')}, got "${opts.to}"`);
    const folder = readOutputFolder(dir, { tables: true });
    // the engine stays open after certifying: Parquet and the evalpack's answers go through it
    return withEngine(engine => exportWith(engine, folder, dir, opts));
}

async function exportWith(engine: SqlEngine, folder: OutputFolder, dir: string, opts: ExportOptions): Promise<ExportResult> {
    const dataset = folder.dataset!;
    const asked = await certify(dataset, engine, { questions: folder.questions });
    const dest = path.resolve(opts.dest);
    const previous = previousExport(dest, opts.to);
    const written: string[] = [];
    const write = (rel: string, text: string) => {
        const file = path.join(dest, rel);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, text);
        written.push(rel);
    };
    if (!asked.passed && !opts.force) {
        const failed = asked.hard.filter(r => !r.passed).map(r => `${r.id} ${r.description}`);
        throw new ExportRefused(`${dir}: the certificate fails (${failed.length} hard question(s)); nothing exported. Pass --force to export anyway.`, failed);
    }
    let certificate = asked;
    // manifest, scenario, questions, then the certificate with the digests of the table files and questions.json
    const meta = (base: string, manifest: Manifest, tableFilesRel: string[], trace: () => TraceMap) => {
        write(`${base}manifest.json`, JSON.stringify(manifestDocument(manifest), null, 2) + '\n');
        const scenarioFile = path.join(folder.dir, 'scenario.json');
        if (existsSync(scenarioFile)) write(`${base}scenario.json`, readFileSync(scenarioFile, 'utf8'));
        write(`${base}questions.json`, JSON.stringify(folder.questions, null, 2) + '\n');
        certificate = certificateDocument(asked, digestsAt(dest, base, [...tableFilesRel, `${base}questions.json`]), manifest);
        write(`${base}certificate.json`, JSON.stringify(certificate, null, 2) + '\n');
        write(`${base}traceability.json`, JSON.stringify(trace(), null, 2) + '\n');
    };
    let seeds: Record<string, string> | undefined;
    let trace: TraceMap | undefined;
    let evalpack: ExportResult['evalpack'];
    if (opts.to === 'dbt') {
        seeds = seedNames(dataset.tables.map(t => t.name), opts.prefix ?? 'synthy_');
        const seedFile = (t: string) => `seeds/synthy/${seeds![t]}.csv`;
        for (const t of dataset.tables) write(seedFile(t.name), toCsv(t));
        write('seeds/synthy/_synthy__seeds.yml', seedsYaml(dataset.tables, seeds, folder.manifest));
        for (const q of folder.questions) write(`tests/synthy/synthy_${q.id.toLowerCase()}.sql`, dbtTest(q, seeds));
        meta('synthy/', folder.manifest, dataset.tables.map(t => seedFile(t.name)), () => (trace = refreshTrace(folder, certificate, seedFile)));
        write('synthy/README.md', dbtReadme(folder.manifest, seeds));
    } else if (opts.to === 'evalpack') {
        evalpack = await writeEvalpack(engine, folder, asked, write);
    } else {
        const format = opts.to === 'parquet' ? 'parquet' : opts.to === 'files' ? (opts.format ?? folder.format) : 'csv';
        const manifest: Manifest = { ...folder.manifest, format };
        if (format === 'parquet') for (const t of dataset.tables) await copyOut(engine, dest, `${t.name}.parquet`, `COPY ${quoteIdent(t.name)} TO %FILE% (FORMAT parquet)`, written);
        else for (const t of dataset.tables) write(`${t.name}.${format}`, format === 'json' ? toJson(t) : toCsv(t));
        write('load.sql', loadSql(manifest));
        write('questions.sql', questionsSql(folder.questions));
        meta('', manifest, dataset.tables.map(t => tableFile(manifest, t.name)), () => (trace = refreshTrace({ ...folder, manifest: { ...folder.manifest, ...manifest } }, certificate)));
        write('verify.py', VERIFY_PY);
        if (opts.to === 'edn') {
            for (const t of dataset.tables) write(`edn/${t.name}.edn`, tableEdn(t));
            write('edn/questions.edn', questionsEdn(folder.questions));
        }
        if (opts.to === 'postgres') {
            const columns = (t: string) => folder.manifest.tables.find(m => m.name === t)?.columns ?? [];
            write('postgres.sql', postgresSql(dataset.tables, columns, [`synthy: ${dataset.tables.length} tables generated and certified by specy-synthy ${folder.manifest.version} (seed ${folder.manifest.seed}).`, 'psql -v ON_ERROR_STOP=1 -f postgres.sql loads them; the CSVs next to this file hold the same rows, and verify.py re-verifies the certificate on them.']));
        }
    }
    // what an earlier export wrote and this one did not: a table or a question that no longer exists
    const removed = previous.filter(f => !written.includes(f));
    for (const f of removed) rmSync(path.join(dest, f), { force: true });
    return { ok: asked.passed, to: opts.to, dest, certificate, trace: trace ?? refreshTrace(folder, certificate), files: written, removed, ...(seeds ? { seeds } : {}), ...(evalpack ? { evalpack } : {}) };
}

/** SHA-256 of files written under dest, keyed by their path relative to the folder holding the certificate (`base`). */
function digestsAt(dest: string, base: string, files: string[]): FileDigests {
    const out: FileDigests = {};
    for (const f of files) out[path.posix.relative(base || '.', f) || f] = nodeSha256(readFileSync(path.join(dest, f)));
    return out;
}

const sqlStr = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** A file DuckDB writes itself (in Node it reads and writes the real file system), readable by all like the rest. */
async function copyOut(engine: SqlEngine, dest: string, rel: string, sql: string, written: string[]): Promise<void> {
    const file = path.join(dest, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    rmSync(file, { force: true });
    await engine.scalar(sql.replace('%FILE%', sqlStr(file)));
    chmodSync(file, 0o644);
    written.push(rel);
}

/**
 * The evalpack: entity tables only (synthy's own logs are not what an agent is
 * asked about), every hard question with a plain form whose answer the engine
 * confirms on the data, and run.py to score an agent.
 */
async function writeEvalpack(engine: SqlEngine, folder: OutputFolder, cert: Certificate, write: (rel: string, text: string) => void): Promise<NonNullable<ExportResult['evalpack']>> {
    const dataset = folder.dataset!;
    const tables = folder.manifest.tables.filter(t => !t.name.startsWith('synthy_'));
    const known = new Set(tables.map(t => t.name));
    const all = new Set(folder.manifest.tables.map(t => t.name));
    const passed = new Set(cert.hard.filter(r => r.passed).map(r => r.id));
    const items: EvalItem[] = [];
    const gold: GoldItem[] = [];
    const unverified: string[] = [];
    for (const q of folder.questions) {
        if (!q.ask || q.tier !== 'hard' || !passed.has(q.id)) continue;
        const sql = q.ask.sql ?? q.sql;
        const read = tablesRead(sql, all);
        if (!read.length || read.some(t => !known.has(t))) continue;
        const answer = q.ask.answer ?? q.expected;
        const within = q.ask.within ?? (typeof answer === 'number' ? allowedDeviation(q) : undefined);
        let observed: unknown;
        try {
            observed = await engine.scalar(sql);
        } catch {
            observed = undefined;
        }
        if (!answers(observed, answer, within ?? 1e-9)) {
            unverified.push(q.id);
            continue;
        }
        items.push({ id: q.id, question: q.ask.question, category: evalCategory(q.kind) });
        gold.push({ id: q.id, sql, answer, ...(within !== undefined && within > 1e-9 ? { within } : {}), kind: q.kind, source: q.source });
    }
    for (const t of dataset.tables) if (known.has(t.name)) write(`${t.name}.csv`, toCsv(t));
    const manifest: Manifest = { ...folder.manifest, format: 'csv', tables };
    write('manifest.json', JSON.stringify(manifestDocument(manifest), null, 2) + '\n');
    write('load.sql', loadSql(manifest));
    write('schema.sql', evalpackSchema(tables));
    write('questions.jsonl', items.map(i => JSON.stringify(i)).join('\n') + (items.length ? '\n' : ''));
    write('gold.jsonl', gold.map(g => JSON.stringify(g)).join('\n') + (gold.length ? '\n' : ''));
    write('run.py', RUN_PY);
    const byCategory: Record<EvalCategory, number> = { aggregate: items.filter(i => i.category === 'aggregate').length, integrity: items.filter(i => i.category === 'integrity').length };
    const scenarioFile = path.join(folder.dir, 'scenario.json');
    const scenario = existsSync(scenarioFile) ? (JSON.parse(readFileSync(scenarioFile, 'utf8')) as { name?: string }).name : undefined;
    write('README.md', evalpackReadme({ scenario, seed: folder.manifest.seed, version: folder.manifest.version, tables, items: items.length, byCategory }));
    return { items: items.length, byCategory, unverified };
}

/** run.py's rule: numbers within the tolerance, the rest as text. */
function answers(observed: unknown, answer: number | string | boolean, within: number): boolean {
    if (observed === undefined) return false;
    const o = typeof observed === 'bigint' ? Number(observed) : observed;
    if (typeof answer === 'number') return o !== null && Math.abs(Number(o) - answer) <= Math.max(within, 1e-9);
    return String(o) === String(answer);
}

/**
 * Files an earlier export left at dest, so a new one can remove those it does
 * not rewrite. Only files synthy names: the tables its manifest lists, the
 * seeds and singular tests in the folders `--to dbt` owns.
 */
function previousExport(dest: string, to: ExportTarget): string[] {
    const list = (dir: string, re: RegExp) => (existsSync(path.join(dest, dir)) ? readdirSync(path.join(dest, dir)).filter(f => re.test(f)).map(f => `${dir}/${f}`) : []);
    if (to === 'dbt') return [...list('seeds/synthy', /\.csv$/), ...list('tests/synthy', /^synthy_q\d+\.sql$/)];
    const file = path.join(dest, 'manifest.json');
    if (!existsSync(file)) return [];
    let manifest: { tool?: string; tables?: { name: string }[] };
    try {
        manifest = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
        return [];
    }
    if (manifest.tool !== 'specy-synthy') return [];
    return (manifest.tables ?? []).flatMap(t => [`${t.name}.csv`, `${t.name}.json`, `${t.name}.parquet`, `edn/${t.name}.edn`]).filter(f => existsSync(path.join(dest, f)));
}

export class ExportRefused extends Error {
    constructor(message: string, readonly failed: string[]) {
        super(message);
        this.name = 'ExportRefused';
    }
}

// ---------------------------------------------------------------------------
// dbt
// ---------------------------------------------------------------------------

const snake = (s: string) =>
    s
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
        .replace(/[^A-Za-z0-9_]+/g, '_')
        .toLowerCase();

/** Seed names: lower snake case under one prefix; the log tables keep theirs (they start with synthy_ already). */
export function seedNames(tables: string[], prefix: string): Record<string, string> {
    const out: Record<string, string> = {};
    const taken = new Map<string, string>();
    for (const t of tables) {
        const name = t.startsWith('synthy_') ? t : `${prefix}${snake(t)}`;
        if (taken.has(name)) throw new InputError(`tables ${taken.get(name)} and ${t} would both be seeded as ${name}; pass another --prefix`);
        taken.set(name, t);
        out[t] = name;
    }
    return out;
}

const FROM_TABLE = /\b(FROM|JOIN)(\s+)"((?:[^"]|"")+)"/gi;

/** A question's SQL with every table it reads replaced by `{{ ref('seed') }}`, and Jinja delimiters in the text neutralised. */
export function dbtSql(sql: string, seeds: Record<string, string>): string {
    const escaped = sql.replace(/\{\{|\{%|\{#/g, m => `{{ '${m}' }}`);
    return escaped.replace(FROM_TABLE, (whole, kw: string, sp: string, name: string) => {
        const t = name.replace(/""/g, '"');
        return seeds[t] ? `${kw}${sp}{{ ref('${seeds[t]}') }}` : whole;
    });
}

const sqlLiteral = (v: number | string | boolean) => (typeof v === 'number' ? String(v) : typeof v === 'boolean' ? (v ? 'true' : 'false') : `'${v.replace(/'/g, "''")}'`);
const jinjaStr = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
const comment = (s: string) => s.replace(/\r?\n/g, ' ');

/** A dbt singular test: it returns a row, and fails, when the observed answer is not the expected one. */
export function dbtTest(q: Question, seeds: Record<string, string>): string {
    const meta = [`'synthy_question': ${jinjaStr(q.id)}`, ...(q.satisfies?.length ? [`'satisfies': [${q.satisfies.map(jinjaStr).join(', ')}]`] : [])];
    return [
        `-- ${q.id} [${q.tier}] ${comment(q.description)}`,
        `-- source: ${comment(q.source)}`,
        `-- generated by synthesis export --to dbt; do not edit: re-export instead`,
        `{{ config(severity = '${q.tier === 'hard' ? 'error' : 'warn'}', tags = ['synthy', 'synthy_${q.tier}'], meta = {${meta.join(', ')}}) }}`,
        '',
        `select observed, ${sqlLiteral(q.expected)} as expected`,
        'from (select (',
        dbtSql(q.sql, seeds),
        ') as observed) as answer',
        `where ${mismatch(q.expected, allowedDeviation(q))}`,
        '',
    ].join('\n');
}

/** The certificate's comparison (src/verify/certificate.ts `same`) in SQL: numbers within 1e-9, the rest as text. */
function mismatch(expected: number | string | boolean, allowed = 1e-9): string {
    if (typeof expected === 'number') return allowed > 1e-9 ? `observed is null or abs(cast(observed as double) - ${expected}) > ${allowed}` : `observed is null or abs(cast(observed as double) - ${expected}) >= 1e-9`;
    if (typeof expected === 'boolean') return `observed is null or cast(observed as varchar) <> '${expected}'`;
    return `observed is null or cast(observed as varchar) <> ${sqlLiteral(expected)}`;
}

const yamlStr = (s: string) => JSON.stringify(s);

function seedsYaml(tables: Table[], seeds: Record<string, string>, manifest: { seed: string; scenarioDigest: string }): string {
    const lines = ['# generated by synthesis export --to dbt; do not edit: re-export instead', 'version: 2', '', 'seeds:'];
    for (const t of tables) {
        lines.push(`  - name: ${seeds[t.name]}`);
        lines.push(`    description: ${yamlStr(`${t.entity ? `${t.entity} rows` : t.name} generated by synthy (seed ${manifest.seed}); certified, see synthy/certificate.json`)}`);
        lines.push('    config:');
        lines.push('      column_types:');
        for (const c of t.columns) lines.push(`        ${yamlStr(c.name)}: ${sqlType(c.type).toLowerCase()}`);
    }
    return lines.join('\n') + '\n';
}

function dbtReadme(manifest: { seed: string; tables: { name: string; rows: number }[] }, seeds: Record<string, string>): string {
    return [
        '# synthy fixtures',
        '',
        'Generated and certified by synthy; re-export rather than edit.',
        '',
        '- `seeds/synthy/`: one seed per table; `dbt seed --select path:seeds/synthy` loads them.',
        '- `tests/synthy/`: one singular test per certificate question; `dbt test --select tag:synthy` re-verifies them.',
        '  Hard questions fail the run; advisory and plausibility ones warn. They are written for dbt-duckdb.',
        '- `synthy/`: manifest, questions, certificate, traceability.',
        '',
        '| Table | Seed | Rows |',
        '|---|---|---|',
        ...manifest.tables.map(t => `| ${t.name} | ${seeds[t.name]} | ${t.rows} |`),
        '',
    ].join('\n');
}

// ---------------------------------------------------------------------------
// EDN
// ---------------------------------------------------------------------------

const ednStr = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`;

/** A keyword for a column name: kept as written when it is a valid EDN symbol, else a string key. */
function ednKey(name: string): string {
    return /^[A-Za-z*+!_?<>=-][A-Za-z0-9*+!_?<>=.-]*$/.test(name) ? `:${name}` : ednStr(name);
}

function ednCell(v: unknown, type: ColumnType): string {
    if (v === null || v === undefined) return 'nil';
    switch (type) {
        case 'int':
            return String(Math.trunc(Number(v)));
        case 'decimal':
            return `${formatCell(v, 'decimal')}M`;
        case 'boolean':
            return v ? 'true' : 'false';
        case 'uuid':
            return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v)) ? `#uuid ${ednStr(String(v))}` : ednStr(String(v));
        case 'date':
            return `#inst ${ednStr(formatCell(v, 'date'))}`;
        case 'datetime':
            return `#inst ${ednStr(formatCell(v, 'datetime').replace(' ', 'T') + 'Z')}`;
        default:
            return ednStr(formatCell(v, type));
    }
}

/** One map per row, one row per line. Decimals are BigDecimals (`12.50M`), instants `#inst` in UTC, ids `#uuid`. */
export function tableEdn(t: Table): string {
    const cols: Column[] = t.columns;
    if (!t.rows.length) return '[]\n';
    return '[' + t.rows.map(r => `{${cols.map(c => `${ednKey(c.name)} ${ednCell(r[c.name], c.type)}`).join(', ')}}`).join('\n ') + ']\n';
}

function ednValue(v: unknown): string {
    if (v === null || v === undefined) return 'nil';
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'nil';
    if (typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) return `[${v.map(ednValue).join(' ')}]`;
    return ednStr(String(v));
}

export function questionsEdn(questions: Question[]): string {
    const row = (q: Question) =>
        `{:id ${ednStr(q.id)} :tier :${q.tier} :kind ${ednStr(q.kind)} :description ${ednStr(q.description)} :sql ${ednStr(q.sql)} :expected ${ednValue(q.expected)} :source ${ednStr(q.source)}${q.satisfies?.length ? ` :satisfies ${ednValue(q.satisfies)}` : ''}${q.tolerance ? ` :allowed ${allowedDeviation(q)}` : ''}}`;
    return '[' + questions.map(row).join('\n ') + ']\n';
}

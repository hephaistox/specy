/**
 * The advisory report: how the data looks, column by column, so a reader can
 * judge plausibility apart from conformance. Distribution summaries (DuckDB's
 * SUMMARIZE), null rates, and how much of an enum's members or a machine's
 * states the rows cover. It asserts nothing and never gates: the certificate
 * says whether the data conforms, this says what it looks like.
 */
import type { ColumnType, Manifest } from '../emit/dataset.js';
import { quoteIdent } from '../emit/dataset.js';
import type { SqlEngine } from './sql-engine.js';

export interface ColumnReport {
    name: string;
    type: ColumnType;
    role?: string;
    /** Share of rows where the column is null, 0..1. */
    nulls: number;
    /** Distinct non-null values. */
    distinct: number;
    /** Numbers, dates and instants: the range, the quartiles, and for numbers the mean and standard deviation. */
    min?: string;
    max?: string;
    quartiles?: [string, string, string];
    mean?: string;
    std?: number;
    /** Booleans: share of true among the non-null rows. */
    trueShare?: number;
    /** Columns whose values the model lists (enum members, states): how many rows hold each, and those no row holds. */
    coverage?: { declared: number; seen: number; missing: string[]; counts: Record<string, number> };
}

export interface TableReport {
    name: string;
    entity?: string;
    rows: number;
    columns: ColumnReport[];
}

export interface DataReport {
    tool: 'specy-synthy';
    version: string;
    engine: string;
    tables: TableReport[];
}

const RANGED = new Set<ColumnType>(['int', 'decimal', 'date', 'datetime']);
const NUMERIC = new Set<ColumnType>(['int', 'decimal']);

const str = (v: unknown) => (v === null || v === undefined ? undefined : String(v));
const num = (v: unknown) => (v === null || v === undefined || v === '' ? undefined : Number(v));

/** The report of the tables an engine holds (loaded as the manifest lists them); synthy's own logs are left out. */
export async function describeData(manifest: Pick<Manifest, 'tables' | 'version'>, engine: SqlEngine): Promise<DataReport | undefined> {
    if (!engine.rows) return undefined;
    const rows = engine.rows.bind(engine);
    const tables: TableReport[] = [];
    for (const t of manifest.tables.filter(x => x.entity && !x.name.startsWith('synthy_'))) {
        const summary = new Map((await rows(`SELECT column_name, min, max, avg, std, q25, q50, q75, CAST(null_percentage AS DOUBLE) AS null_percentage FROM (SUMMARIZE ${quoteIdent(t.name)})`)).map(r => [String(r.column_name), r]));
        // SUMMARIZE's distinct count is an estimate; one exact pass reads better (1,200 ids, not 1,426)
        const [distinct] = t.columns.length ? await rows(`SELECT ${t.columns.map((c, i) => `COUNT(DISTINCT ${quoteIdent(c.name)}) AS c${i}`).join(', ')} FROM ${quoteIdent(t.name)}`) : [{}];
        const columns: ColumnReport[] = [];
        for (const [i, c] of t.columns.entries()) {
            const s = summary.get(c.name);
            if (!s) continue;
            const col: ColumnReport = { name: c.name, type: c.type, ...(c.role ? { role: c.role } : {}), nulls: (num(s.null_percentage) ?? 0) / 100, distinct: num(distinct[`c${i}`]) ?? 0 };
            if (RANGED.has(c.type) && t.rows > 0) {
                Object.assign(col, { min: str(s.min), max: str(s.max), quartiles: [str(s.q25), str(s.q50), str(s.q75)] });
                if (NUMERIC.has(c.type)) Object.assign(col, { mean: str(s.avg), ...(num(s.std) !== undefined ? { std: num(s.std) } : {}) });
            }
            if (c.type === 'boolean' && t.rows > 0) {
                const share = await engine.scalar(`SELECT AVG(CASE WHEN ${quoteIdent(c.name)} THEN 1.0 ELSE 0.0 END) FROM ${quoteIdent(t.name)} WHERE ${quoteIdent(c.name)} IS NOT NULL`);
                if (share !== null && share !== undefined) col.trueShare = Number(share);
            }
            if (c.values?.length) {
                const seen = await rows(`SELECT CAST(${quoteIdent(c.name)} AS VARCHAR) AS v, COUNT(*) AS n FROM ${quoteIdent(t.name)} WHERE ${quoteIdent(c.name)} IS NOT NULL GROUP BY 1 ORDER BY 2 DESC, 1`);
                const counts = Object.fromEntries(seen.map(r => [String(r.v), Number(r.n)]));
                col.coverage = { declared: c.values.length, seen: c.values.filter(v => counts[v]).length, missing: c.values.filter(v => !counts[v]), counts };
            }
            columns.push(col);
        }
        tables.push({ name: t.name, ...(t.entity ? { entity: t.entity } : {}), rows: t.rows, columns });
    }
    return { tool: 'specy-synthy', version: manifest.version, engine: engine.name, tables };
}

const pct = (x: number) => (x === 0 ? '0%' : x < 0.001 ? '<0.1%' : `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}%`);
const short = (s: string | undefined) => (s === undefined ? '' : /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/.test(s) ? s.slice(0, 16) : /^-?\d+\.\d{3,}$/.test(s) ? Number(s).toFixed(2) : s);
const cell = (s: string) => s.replace(/\|/g, '\\|');

function notes(c: ColumnReport, rows: number): string {
    const out: string[] = [];
    if (c.coverage) {
        const { declared, seen, missing, counts } = c.coverage;
        const top = Object.entries(counts)
            .slice(0, 6)
            .map(([v, n]) => `${v} ${pct(n / Math.max(1, rows))}`);
        out.push(`${seen} of ${declared} values seen${missing.length ? `; never ${missing.join(', ')}` : ''}: ${top.join(', ')}${Object.keys(counts).length > 6 ? ', …' : ''}`);
    }
    if (c.mean !== undefined) out.push(`mean ${short(c.mean)}${c.std !== undefined ? ` ± ${short(String(c.std))}` : ''}`);
    if (c.trueShare !== undefined) out.push(`true ${pct(c.trueShare)}`);
    if (c.role === 'identity' || c.role === 'fk') out.push(c.role === 'fk' ? 'reference' : 'identity');
    return out.join('; ');
}

/** report.md: one table of columns per entity. */
export function reportMarkdown(r: DataReport): string {
    const lines = [
        '# Data report',
        '',
        'Advisory: how the data looks, column by column, so its plausibility can be judged apart from its conformance.',
        'The certificate says whether the data holds what was declared; this report asserts nothing and never gates.',
        `Computed with ${r.engine} (specy-synthy ${r.version}).`,
        '',
    ];
    for (const t of r.tables) {
        lines.push(`## ${t.name}${t.entity && t.entity !== t.name ? ` (${t.entity})` : ''}: ${t.rows.toLocaleString('en-US')} rows`, '');
        lines.push('| Column | Type | Nulls | Distinct | Min | Median | Max | Notes |', '|---|---|---|---|---|---|---|---|');
        for (const c of t.columns) lines.push(`| ${cell(c.name)} | ${c.type} | ${pct(c.nulls)} | ${c.distinct} | ${cell(short(c.min))} | ${cell(short(c.quartiles?.[1]))} | ${cell(short(c.max))} | ${cell(notes(c, t.rows))} |`);
        lines.push('');
    }
    return lines.join('\n');
}

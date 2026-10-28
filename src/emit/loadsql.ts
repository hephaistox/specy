/**
 * `load.sql`: the DuckDB statements that load an output folder's tables with
 * their exact column types, so any DuckDB client (JDBC, Python, the CLI) can
 * re-run `questions.json` without synthy. Paths are relative: run it from the
 * folder, or `SET file_search_path = '<folder>'` first.
 */
import type { ColumnType, Manifest, TableFormat } from './dataset.js';
import { quoteIdent, sqlType } from './dataset.js';

const str = (s: string) => `'${s.replace(/'/g, "''")}'`;

export interface LoadSqlOptions {
    format?: TableFormat;
    /** The file a table is read from (default `<table>.<format>`). */
    fileOf?: (table: string) => string;
    /** The relation a table is loaded as (default its own name). */
    nameOf?: (table: string) => string;
}

export function loadStatement(table: { name: string; columns: { name: string; type: ColumnType }[] }, opts: LoadSqlOptions = {}): string {
    const format = opts.format ?? 'csv';
    const file = opts.fileOf?.(table.name) ?? `${table.name}.${format}`;
    const relation = quoteIdent(opts.nameOf?.(table.name) ?? table.name);
    const columns = `{${table.columns.map(c => `${str(c.name)}: ${str(sqlType(c.type))}`).join(', ')}}`;
    const reader =
        format === 'json'
            ? `read_json(${str(file)}, format = 'array', columns = ${columns}, dateformat = '%Y-%m-%d', timestampformat = '%Y-%m-%d %H:%M:%S')`
            : `read_csv(${str(file)}, header = true, columns = ${columns}, nullstr = '', timestampformat = '%Y-%m-%d %H:%M:%S')`;
    return `CREATE OR REPLACE TABLE ${relation} AS SELECT * FROM ${reader};`;
}

export function loadSql(manifest: Pick<Manifest, 'tables'> & { format?: TableFormat }, opts: LoadSqlOptions = {}): string {
    const format = opts.format ?? manifest.format ?? 'csv';
    const lines = [
        '-- synthy: load this folder\'s tables into DuckDB with their exact column types.',
        "-- Run it from this folder, or first: SET file_search_path = '<this folder>';",
        '-- Then run each question of questions.json and compare with its expected answer.',
    ];
    for (const t of manifest.tables) lines.push(loadStatement(t, { ...opts, format }));
    return lines.join('\n') + '\n';
}

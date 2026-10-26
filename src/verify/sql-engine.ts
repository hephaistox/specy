import type { Table } from '../emit/dataset.js';
import { quoteIdent, sqlType } from '../emit/dataset.js';
import { toCsv } from '../emit/csv.js';

/**
 * The verifier talks to SQL through this interface so the same questions run
 * against DuckDB in Node, DuckDB-wasm in the browser, or anything else that
 * shares no code with the generator.
 */
export interface SqlEngine {
    readonly name: string;
    loadTable(table: Table): Promise<void>;
    /** First column of the first row of the result. */
    scalar(sql: string): Promise<unknown>;
    close(): Promise<void>;
}

/** CSV text plus the DuckDB statement that loads it with explicit column types. */
export function csvLoadPlan(table: Table): { fileName: string; csv: string; sql: string } {
    const fileName = `${table.name}.csv`;
    const columns = table.columns.map(c => `'${c.name.replace(/'/g, "''")}': '${sqlType(c.type)}'`).join(', ');
    const sql = `CREATE OR REPLACE TABLE ${quoteIdent(table.name)} AS SELECT * FROM read_csv('${fileName}', header = true, columns = {${columns}}, nullstr = '', timestampformat = '%Y-%m-%d %H:%M:%S')`;
    return { fileName, csv: toCsv(table), sql };
}

export function scalarFromArrow(result: { numRows: number; getChildAt(i: number): { get(i: number): unknown } | null } | undefined): unknown {
    if (!result || result.numRows === 0) return undefined;
    const v = result.getChildAt(0)?.get(0);
    if (typeof v === 'bigint') return Number(v);
    return v;
}

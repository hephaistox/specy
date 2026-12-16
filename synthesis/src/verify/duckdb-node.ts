/**
 * DuckDB-wasm in Node, blocking bindings. Used by the CLI and the tests.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Table } from '../emit/dataset.js';
import { csvLoadPlan, rowsFromArrow, scalarFromArrow, type SqlEngine } from './sql-engine.js';

export async function createNodeEngine(): Promise<SqlEngine> {
    const require = createRequire(import.meta.url);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const duckdb = require('@duckdb/duckdb-wasm/blocking') as typeof import('@duckdb/duckdb-wasm/blocking');
    const dist = path.dirname(require.resolve('@duckdb/duckdb-wasm'));
    const bundles = {
        mvp: { mainModule: path.join(dist, 'duckdb-mvp.wasm'), mainWorker: path.join(dist, 'duckdb-node-mvp.worker.cjs') },
        eh: { mainModule: path.join(dist, 'duckdb-eh.wasm'), mainWorker: path.join(dist, 'duckdb-node-eh.worker.cjs') },
    };
    const db = await duckdb.createDuckDB(bundles, new duckdb.VoidLogger(), duckdb.NODE_RUNTIME);
    await db.instantiate();
    const conn = db.connect();
    const version = db.getVersion();
    return {
        name: `duckdb-wasm ${version} (node, blocking)`,
        async loadTable(table: Table) {
            const { fileName, csv, sql } = csvLoadPlan(table);
            db.registerFileText(fileName, csv);
            conn.query(sql);
        },
        async scalar(sql: string) {
            return scalarFromArrow(conn.query(sql) as unknown as Parameters<typeof scalarFromArrow>[0]);
        },
        async rows(sql: string) {
            return rowsFromArrow(conn.query(sql) as unknown as Parameters<typeof rowsFromArrow>[0]);
        },
        async close() {
            conn.close();
        },
    };
}

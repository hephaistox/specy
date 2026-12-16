/**
 * DuckDB-wasm in the browser (async, worker-backed). The Specy app imports this
 * to verify a generation without leaving the page.
 *
 * The worker and the wasm module come from jsDelivr by default. A page that
 * self-hosts them passes `bundles` with absolute or page-relative URLs; a
 * same-origin worker is started directly, a cross-origin one through a
 * same-origin blob shim (browsers refuse `new Worker(<other origin>)`).
 */
import * as duckdb from '@duckdb/duckdb-wasm';
import type { Table } from '../emit/dataset.js';
import { csvLoadPlan, rowsFromArrow, scalarFromArrow, type SqlEngine } from './sql-engine.js';

export interface BrowserEngineOptions {
    /** Defaults to the jsDelivr bundles; pass your own for self-hosting. */
    bundles?: duckdb.DuckDBBundles;
    logger?: duckdb.Logger;
    /** Called as the engine comes up: 'selecting', 'loading', 'ready'. */
    onProgress?: (stage: 'selecting' | 'loading' | 'ready', detail: string) => void;
}

function absolute(url: string): string {
    return new URL(url, typeof location !== 'undefined' ? location.href : 'http://localhost/').href;
}

export async function createBrowserEngine(opts: BrowserEngineOptions = {}): Promise<SqlEngine> {
    const progress = opts.onProgress ?? (() => undefined);
    progress('selecting', 'choosing a DuckDB build for this browser');
    const bundles = opts.bundles ?? duckdb.getJsDelivrBundles();
    const bundle = await duckdb.selectBundle(bundles);
    if (!bundle.mainWorker) throw new Error('No DuckDB worker bundle available for this browser');
    const workerUrl = absolute(bundle.mainWorker);
    const mainModule = absolute(bundle.mainModule);
    const pthreadWorker = bundle.pthreadWorker ? absolute(bundle.pthreadWorker) : undefined;
    const sameOrigin = typeof location !== 'undefined' && new URL(workerUrl).origin === location.origin;
    const shimUrl = sameOrigin ? undefined : URL.createObjectURL(new Blob([`importScripts(${JSON.stringify(workerUrl)});`], { type: 'text/javascript' }));
    progress('loading', `fetching ${mainModule.split('/').pop()}`);
    const worker = new Worker(shimUrl ?? workerUrl);
    const db = new duckdb.AsyncDuckDB(opts.logger ?? new duckdb.VoidLogger(), worker);
    try {
        await db.instantiate(mainModule, pthreadWorker);
    } catch (e) {
        worker.terminate();
        if (shimUrl) URL.revokeObjectURL(shimUrl);
        throw e;
    }
    const conn = await db.connect();
    const version = await db.getVersion();
    progress('ready', version);
    return {
        name: `duckdb-wasm ${version} (browser)`,
        async loadTable(table: Table) {
            const { fileName, csv, sql } = csvLoadPlan(table);
            await db.registerFileText(fileName, csv);
            await conn.query(sql);
        },
        async scalar(sql: string) {
            const result = await conn.query(sql);
            return scalarFromArrow(result as unknown as Parameters<typeof scalarFromArrow>[0]);
        },
        async rows(sql: string) {
            return rowsFromArrow((await conn.query(sql)) as unknown as Parameters<typeof rowsFromArrow>[0]);
        },
        async close() {
            await conn.close();
            await db.terminate();
            worker.terminate();
            if (shimUrl) URL.revokeObjectURL(shimUrl);
        },
    };
}

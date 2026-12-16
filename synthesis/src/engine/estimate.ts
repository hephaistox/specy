/**
 * How many rows a plan will produce, before generating anything. The browser
 * build uses it to refuse scenarios that belong on the CLI; the CLI could use
 * it for a dry run.
 */
import type { PlanSummary } from '../emit/dataset.js';
import type { Conflict } from '../check/conflicts.js';

export interface RowEstimate {
    total: number;
    byEntity: Record<string, number>;
}

export function estimateRows(summary: PlanSummary): RowEstimate {
    const byEntity: Record<string, number> = {};
    for (const e of summary.entities) {
        let n = 0;
        if (e.mode === 'count') n = e.count ?? 0;
        else if (e.mode === 'per' && e.per) n = (byEntity[e.per.parent] ?? 0) * (e.per.exactly ?? e.per.max);
        else n = e.count ?? 0;
        byEntity[e.name] = n;
    }
    return { total: Object.values(byEntity).reduce((a, b) => a + b, 0), byEntity };
}

export interface Caps {
    /** Rows across all entity tables, upper bound (per populations count their max). */
    maxRows: number;
}

/** What a browser tab can take comfortably, generation and DuckDB-wasm verification included. */
export const BROWSER_CAPS: Caps = { maxRows: 50_000 };

/** A conflict when the estimate exceeds the caps, else undefined. */
export function capsConflict(summary: PlanSummary, caps: Caps = BROWSER_CAPS): Conflict | undefined {
    const est = estimateRows(summary);
    if (est.total <= caps.maxRows) return undefined;
    const biggest = Object.entries(est.byEntity).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k}: ${v.toLocaleString('en-US')}`);
    return {
        code: 'SYN-E020',
        severity: 'error',
        message: `This scenario would produce up to ${est.total.toLocaleString('en-US')} rows; the in-browser build stops at ${caps.maxRows.toLocaleString('en-US')}.`,
        declarations: biggest,
        remedy: 'Lower the counts here, or run the same scenario from the command line: synthesis generate <domain> <scenario> --out <dir>',
    };
}

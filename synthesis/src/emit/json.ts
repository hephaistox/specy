/**
 * JSON rows for a table: the same cells as the CSV, typed where JSON can carry
 * the type (numbers, booleans, nested json), dates and datetimes as the CSV
 * text so both formats read back identically.
 */
import type { Column, ColumnType, Table } from './dataset.js';
import { coerceCell, formatCell } from './csv.js';

export function jsonCell(v: unknown, type: ColumnType): unknown {
    if (v === null || v === undefined) return null;
    switch (type) {
        case 'date':
        case 'datetime':
            return formatCell(v, type);
        case 'int':
            return Math.trunc(Number(v));
        case 'decimal':
            return typeof v === 'number' ? Number(v.toFixed(6)) : Number(v);
        case 'boolean':
            return !!v;
        case 'json':
            if (typeof v !== 'string') return v;
            try {
                return JSON.parse(v);
            } catch {
                return v;
            }
        default:
            return String(v);
    }
}

export function toJsonRows(table: Table): Record<string, unknown>[] {
    return table.rows.map(r => Object.fromEntries(table.columns.map(c => [c.name, jsonCell(r[c.name], c.type)])));
}

/** One row per line: diffs stay readable, the file stays valid JSON. */
export function toJson(table: Table): string {
    const rows = toJsonRows(table);
    if (rows.length === 0) return '[]\n';
    return '[\n' + rows.map(r => '  ' + JSON.stringify(r)).join(',\n') + '\n]\n';
}

/** Rows read back from a JSON table file, cells typed as the columns say. */
export function fromJsonRows(columns: Column[], rows: Record<string, unknown>[]): Record<string, unknown>[] {
    return rows.map(r =>
        Object.fromEntries(
            columns.map(c => {
                const v = r[c.name];
                if (v === null || v === undefined) return [c.name, null];
                if (typeof v === 'string') return [c.name, c.type === 'json' ? v : coerceCell(v, c.type)];
                return [c.name, v];
            }),
        ),
    );
}

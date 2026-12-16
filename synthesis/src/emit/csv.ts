import type { Column, ColumnType, Table } from './dataset.js';

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export function formatDate(d: Date): string {
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function formatDateTime(d: Date): string {
    return `${formatDate(d)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

/** Canonical text for a cell. Dates in UTC, decimals as plain numbers, nulls empty. */
export function formatCell(v: unknown, type: ColumnType): string {
    if (v === null || v === undefined) return '';
    switch (type) {
        case 'date':
            return v instanceof Date ? formatDate(v) : String(v);
        case 'datetime':
            return v instanceof Date ? formatDateTime(v) : String(v);
        case 'boolean':
            return v ? 'true' : 'false';
        case 'int':
            return String(Math.trunc(Number(v)));
        case 'decimal':
            return typeof v === 'number' ? String(Number(v.toFixed(6))) : String(v);
        case 'json':
            return typeof v === 'string' ? v : JSON.stringify(v);
        default:
            return String(v);
    }
}

function escapeCsv(s: string): string {
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(table: Table): string {
    const header = table.columns.map(c => escapeCsv(c.name)).join(',');
    const lines = [header];
    for (const row of table.rows) {
        lines.push(table.columns.map(c => escapeCsv(formatCell(row[c.name], c.type))).join(','));
    }
    return lines.join('\n') + '\n';
}

/** Minimal RFC 4180 reader for givens and for re-verification of emitted files. */
export function parseCsv(text: string): { header: string[]; rows: string[][] } {
    const rows: string[][] = [];
    let row: string[] = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (quoted) {
            if (ch === '"') {
                if (text[i + 1] === '"') {
                    cell += '"';
                    i++;
                } else quoted = false;
            } else cell += ch;
            continue;
        }
        if (ch === '"') quoted = true;
        else if (ch === ',') {
            row.push(cell);
            cell = '';
        } else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && text[i + 1] === '\n') i++;
            row.push(cell);
            cell = '';
            rows.push(row);
            row = [];
        } else cell += ch;
    }
    if (cell.length > 0 || row.length > 0) {
        row.push(cell);
        rows.push(row);
    }
    const header = rows.shift() ?? [];
    return { header, rows: rows.filter(r => !(r.length === 1 && r[0] === '')) };
}

export function coerceCell(text: string, type: ColumnType): unknown {
    if (text === '') return null;
    switch (type) {
        case 'int':
            return Number.parseInt(text, 10);
        case 'decimal':
            return Number(text);
        case 'boolean':
            return text === 'true' || text === '1';
        case 'date':
        case 'datetime':
            return new Date(text.includes('T') || text.includes(' ') ? text.replace(' ', 'T') + (text.endsWith('Z') ? '' : 'Z') : text + 'T00:00:00Z');
        case 'json':
            try {
                return JSON.parse(text);
            } catch {
                return text;
            }
        default:
            return text;
    }
}

export function columnsFromCsvHeader(header: string[], known?: Column[]): Column[] {
    return header.map(name => known?.find(c => c.name === name) ?? { name, type: 'string', path: [name], nullable: true });
}

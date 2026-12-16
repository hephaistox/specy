/**
 * `postgres.sql`: the tables as one PostgreSQL script, CREATE TABLE then
 * INSERT, in a transaction: `psql -f postgres.sql`, a Testcontainers init
 * script, a migration tool's seed. Identities become primary keys; references
 * get no foreign-key constraint, since an advisory reference may dangle by
 * design and two entities may reference each other.
 *
 * The questions stay DuckDB SQL: the certificate is re-verified on the CSVs
 * next to this file (verify.py), whose rows these are.
 */
import type { ColumnType, ManifestColumn, Table } from './dataset.js';
import { quoteIdent } from './dataset.js';
import { formatCell } from './csv.js';

const PG_TYPES: Record<ColumnType, string> = { string: 'TEXT', uuid: 'UUID', json: 'JSONB', int: 'BIGINT', decimal: 'NUMERIC', boolean: 'BOOLEAN', date: 'DATE', datetime: 'TIMESTAMP' };

/** Rows per INSERT statement: large enough to load fast, small enough for any client. */
const BATCH = 500;

const text = (s: string) => `'${s.replace(/'/g, "''")}'`;

function pgValue(v: unknown, type: ColumnType): string {
    if (v === null || v === undefined || v === '') return 'NULL';
    switch (type) {
        case 'int':
        case 'decimal': {
            const s = formatCell(v, type);
            return /^-?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(s) ? s : 'NULL';
        }
        case 'boolean':
            return v ? 'TRUE' : 'FALSE';
        default:
            return text(formatCell(v, type));
    }
}

export function createTable(name: string, columns: ManifestColumn[]): string {
    const ids = columns.filter(c => c.role === 'identity');
    const lines = columns.map(c => `    ${quoteIdent(c.name)} ${PG_TYPES[c.type]}${c.nullable === false ? ' NOT NULL' : ''}`);
    if (ids.length === 1) lines.push(`    PRIMARY KEY (${quoteIdent(ids[0].name)})`);
    return `CREATE TABLE ${quoteIdent(name)} (\n${lines.join(',\n')}\n);`;
}

export function insertRows(table: Table): string[] {
    const out: string[] = [];
    const cols = table.columns.map(c => quoteIdent(c.name)).join(', ');
    for (let i = 0; i < table.rows.length; i += BATCH) {
        const rows = table.rows.slice(i, i + BATCH).map(r => `    (${table.columns.map(c => pgValue(r[c.name], c.type)).join(', ')})`);
        out.push(`INSERT INTO ${quoteIdent(table.name)} (${cols}) VALUES\n${rows.join(',\n')};`);
    }
    return out;
}

/** The script for these tables; `columns` gives each table's manifest columns (types, nullability, identity). */
export function postgresSql(tables: Table[], columns: (table: string) => ManifestColumn[], header: string[] = []): string {
    const parts = [...header.map(h => `-- ${h}`), 'BEGIN;', ''];
    for (const t of tables) parts.push(createTable(t.name, columns(t.name)), '');
    for (const t of tables) parts.push(...insertRows(t), '');
    parts.push('COMMIT;');
    return parts.join('\n') + '\n';
}

import type { Conflict } from '../check/conflicts.js';
import type { Fact } from '../engine/facts.js';
import type { InputFile } from './formats.js';

export type ColumnType = 'string' | 'int' | 'decimal' | 'boolean' | 'uuid' | 'date' | 'datetime' | 'json';

export interface Column {
    name: string;
    type: ColumnType;
    /** Path inside the row object this column was flattened from. */
    path: string[];
    nullable: boolean;
    /** Domain-level role for readers of the manifest. */
    role?: 'identity' | 'fk' | 'state' | 'clock' | 'field' | 'synthetic';
    /** fk: the entity the column points at. */
    target?: string;
}

/** A column as the manifest describes it: enough for a reader to map it back to the domain. */
export interface ManifestColumn {
    name: string;
    type: ColumnType;
    nullable?: boolean;
    role?: Column['role'];
    /** The field path inside the entity when the column flattens a value type (`totalAmount.amount` → ["totalAmount", "amount"]). */
    path?: string[];
    target?: string;
    /** The values the model allows (an enum's members, a machine's states), as the column stores them. */
    values?: string[];
}

export function manifestColumn(c: Column): ManifestColumn {
    return {
        name: c.name,
        type: c.type,
        nullable: c.nullable,
        ...(c.role ? { role: c.role } : {}),
        ...(c.path.length > 1 || (c.path.length === 1 && c.path[0] !== c.name) ? { path: c.path } : {}),
        ...(c.target ? { target: c.target } : {}),
    };
}

export interface Table {
    name: string;
    entity?: string;
    columns: Column[];
    rows: Record<string, unknown>[];
}

export interface PlanSummaryEntity {
    name: string;
    table: string;
    mode: 'count' | 'per' | 'given';
    count?: number;
    per?: { parent: string; exactly?: number; min: number; max: number };
    clock?: string;
    machine?: string;
    stateField?: string;
    periods?: { by: string; period: string; counts: Record<string, number> };
    dependsOn: string[];
}

export interface PlanSummary {
    order: string[];
    entities: PlanSummaryEntity[];
    horizon?: { from: string; to: string };
    asOf: string;
    seed: string;
}

export interface Manifest {
    /** The output format (src/emit/formats.ts); absent from folders written before 0.9. */
    $schema?: string;
    tool: 'specy-synthy';
    version: string;
    seed: string;
    /** Short content hashes of the scenario and the model as synthy read them: equal hashes, same declarations. */
    scenarioDigest: string;
    domainDigest: string;
    /** The files read to make the data, with their SHA-256 (node runs; the browser has no files). */
    inputs?: InputFile[];
    asOf: string;
    horizon?: { from: string; to: string };
    tables: { name: string; entity?: string; rows: number; columns: ManifestColumn[] }[];
    facts: number;
    /** How the table files were written: `<Table>.csv` (default), `<Table>.json` or `<Table>.parquet`. Set when the files are written. */
    format?: StoredFormat;
}

/** What synthy generates tables as. */
export type TableFormat = 'csv' | 'json';
/** What an output folder may hold them as: an export also writes Parquet. */
export type StoredFormat = TableFormat | 'parquet';

export interface Dataset {
    tables: Table[];
    facts: Fact[];
    manifest: Manifest;
    warnings: Conflict[];
    plan: PlanSummary;
}

/** The file a table is stored in, relative to its folder. */
export function tableFile(manifest: Pick<Manifest, 'format'>, table: string): string {
    return `${table}.${manifest.format ?? 'csv'}`;
}

/** Every file holding the tables. */
export function tableFiles(manifest: Pick<Manifest, 'format' | 'tables'>): string[] {
    return manifest.tables.map(t => tableFile(manifest, t.name));
}

export function sqlType(t: ColumnType): string {
    switch (t) {
        case 'string':
        case 'uuid':
        case 'json':
            return 'VARCHAR';
        case 'int':
            return 'BIGINT';
        case 'decimal':
            return 'DOUBLE';
        case 'boolean':
            return 'BOOLEAN';
        case 'date':
            return 'DATE';
        case 'datetime':
            return 'TIMESTAMP';
    }
}

export function quoteIdent(name: string): string {
    return `"${name.replace(/"/g, '""')}"`;
}

export function quoteLiteral(v: string | number | boolean): string {
    if (typeof v === 'number') return String(v);
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return `'${v.replace(/'/g, "''")}'`;
}

export function tableByName(ds: Dataset, name: string): Table | undefined {
    return ds.tables.find(t => t.name === name);
}

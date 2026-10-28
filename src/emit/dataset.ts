import type { Conflict } from '../check/conflicts.js';
import type { Fact } from '../engine/facts.js';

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
    tool: 'specy-synthy';
    version: string;
    seed: string;
    scenarioDigest: string;
    domainDigest: string;
    asOf: string;
    horizon?: { from: string; to: string };
    tables: { name: string; entity?: string; rows: number; columns: ManifestColumn[] }[];
    facts: number;
    /** How the table files were written: `<Table>.csv` (default) or `<Table>.json`. Set by the bundle. */
    format?: TableFormat;
}

export type TableFormat = 'csv' | 'json';

export interface Dataset {
    tables: Table[];
    facts: Fact[];
    manifest: Manifest;
    warnings: Conflict[];
    plan: PlanSummary;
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

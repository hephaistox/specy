import type { Conflict } from '../check/conflicts.js';
import type { Fact } from '../engine/facts.js';
import type { InputFile } from './formats.js';
import type { InferPlan } from '../infer/plan.js';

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
    /**
     * Set when a language model wrote the column's texts (`enrich`, M15): how, the rows that hold an inferred text,
     * those that keep the fallback, and those whose text was asked twice.
     */
    inferred?: { shape: 'pool' | 'row'; rows: number; fallback: number; retried: number };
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
    /**
     * The runs of the projections' adapters (SYNTH-METAMODEL.md, Copy): each run's instant, the projection, its
     * source, the adapter, and the projection's rows after the run as table rows. In memory only: the generation's
     * log reads them as `refresh` steps; the folder's tables hold the projection's rows after the last run.
     */
    refreshes?: { at: Date; projection: string; source: string; operation?: string; rows: Record<string, unknown>[] }[];
    /** Which source row each copy is a copy of, and the fields it copies (in memory only): the generation's same values. */
    copies?: { target: string; source: string; fields: { field: string; from?: string }[]; operation?: string; label?: string; pairs: [string | number, string | number][]; instants?: { copied: Date; selected: Date }[] }[];
    /** The text fields a language model writes after the run, as the plan resolved them (in memory only): what `enrich` reads. */
    inferences?: InferPlan[];
    /** The cells that hold an inferred text, by entity and slot (in memory only): a generation says who wrote them. */
    inferredCells?: { entity: string; slot: string; ids: Set<string> }[];
    /** The lock the inferred texts were read from, when `enrich` wrote some (in memory only): the recipe of a generation names it. */
    inferenceLock?: { sha256: string; model: string; texts: number };
    /** The pins (SYNTH-METAMODEL.md, Pin), by row: their label, description, notes and the values taken from another pin (in memory only). */
    pins?: { key: string; order?: number; entity: string; id: string | number; label?: string; description?: string; notes: { path?: string; label: string; detail?: string; holds?: boolean }[]; taken: { path: string; key: string; entity: string; id: string | number; fromPath: string; description?: string }[]; stated?: Record<string, unknown> }[];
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

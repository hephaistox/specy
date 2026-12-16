/**
 * Rows read back as individuals.
 *
 * The tables are flat: a `Money` is two columns, `totalAmount_amount` and
 * `totalAmount_currency`, each carrying its `path` (["totalAmount", "amount"]).
 * `toObject` folds a row back along those paths, so the value type is an object
 * again, and `individual` assembles one entity instance across the tables it
 * touches: its own slots, its owned collections (the `OrderLine` rows `per` it,
 * in `position` order), the rows it references (embedded up to `depth` hops,
 * `{ $ref, id }` stubs beyond), the rows that reference it (`$referencedBy`)
 * and the steps of its walk (`$history`, from `synthy_transitions`).
 *
 * Dependency-free and browser-safe: everything is read from the dataset's own
 * columns (`role`, `target`, `path`, `position`); a DomainIndex, when passed,
 * only adds the model's names for owned collections (`lines` rather than
 * `OrderLine`). The Specy app's object-diagram converter reads these objects.
 */
import type { DomainIndex } from '../domain/index.js';
import type { Column, Dataset, Table } from './dataset.js';
import { jsonCell } from './json.js';

type Row = Record<string, unknown>;

/** A reference not embedded: the entity and the identity of the row it points at. */
export interface Stub {
    $ref: string;
    id: string | number;
}

/** One step of the row's state-machine walk, as `synthy_transitions` logged it. */
export interface HistoryEntry {
    machine: string;
    from: string;
    to: string;
    on: string;
    /** The instant, as the CSV writes it. */
    at: string;
}

/**
 * One entity instance as a nested object. Besides `$entity` and `$id`, its members
 * are the entity's fields (value types as nested objects, an absent optional value
 * as `null`), its references (an embedded Individual, a Stub, or `null`), its owned
 * collections (arrays of Individuals in `position` order, named as the model's
 * reference when a DomainIndex is passed, as the child entity otherwise), then
 * `$referencedBy` (the rows pointing at it, by entity; present while `depth` ≥ 1)
 * and `$history` (present when the entity has a machine and the row walked it).
 */
export interface Individual {
    $entity: string;
    $id: string | number;
    $referencedBy?: Record<string, (Individual | Stub)[]>;
    $history?: HistoryEntry[];
    [slot: string]: unknown;
}

export interface IndividualOptions {
    /** How many reference hops to embed: 1 (the default) embeds what the row points at and what points at it; 0 gives stubs only. */
    depth?: number;
    /** Names owned collections as the model does (`lines`), and tells a value-type table from an entity's. */
    index?: DomainIndex;
}

const TRANSITIONS = 'synthy_transitions';

/**
 * A row un-flattened by the columns' `path`: `totalAmount_amount` and
 * `totalAmount_currency` become `totalAmount: { amount, currency }`. Cells are
 * typed as the JSON table files are (`jsonCell`). A nested value whose members
 * are all null is `null`: the optional value was absent, not an object of nulls.
 * Identity, foreign-key, state, clock and `position` columns stay plain members.
 */
export function toObject(table: Table, row: Row): Row {
    const out: Row = {};
    const nested = new Set<object>();
    for (const c of table.columns) {
        const path = c.path.length ? c.path : [c.name];
        let o = out;
        for (let i = 0; i < path.length - 1; i++) {
            const next = o[path[i]];
            if (next && typeof next === 'object' && nested.has(next)) o = next as Row;
            else {
                const fresh: Row = {};
                nested.add(fresh);
                o[path[i]] = fresh;
                o = fresh;
            }
        }
        o[path[path.length - 1]] = jsonCell(row[c.name], c.type);
    }
    collapse(out, nested);
    return out;
}

/** Every row of the table, un-flattened (see `toObject`). */
export function toObjects(table: Table): Row[] {
    return table.rows.map(r => toObject(table, r));
}

/** Nested values made of nulls only become null, innermost first; `json` cells are left alone. */
function collapse(o: Row, nested: Set<object>): void {
    for (const [k, v] of Object.entries(o)) {
        if (!v || typeof v !== 'object' || !nested.has(v)) continue;
        const inner = v as Row;
        collapse(inner, nested);
        if (Object.values(inner).every(x => x === null)) o[k] = null;
    }
}

/**
 * One instance of `entity` by identity, assembled across the tables (see `Individual`).
 * Undefined when the dataset has no table for the entity or no row with that identity.
 *
 * Owned collections are the tables of value types `per` this entity (a `position`
 * column, or a value type by the index), their rows ordered by `position`; each
 * keeps `position` and drops the foreign key to the owner, which the nesting states.
 * A referencing entity (`Payment.order_id`) is not owned: it appears under
 * `$referencedBy.Payment`. A reference to an individual already on the path back
 * to the root is a stub whatever the depth, so a cycle is never unrolled.
 */
export function individual(dataset: Dataset, entity: string, id: string | number, opts: IndividualOptions = {}): Individual | undefined {
    const reader = new Reader(dataset, opts.index);
    const table = reader.tableOf(entity);
    if (!table) return undefined;
    const row = reader.rowById(table, id);
    if (!row) return undefined;
    return reader.embed(table, row, opts.depth ?? 1, []);
}

/** Lazy per-call lookups over one dataset: tables by entity, rows by column value. */
class Reader {
    private readonly byEntity = new Map<string, Table>();
    private readonly lookups = new Map<Table, Map<string, Map<string, Row[]>>>();

    constructor(
        private readonly dataset: Dataset,
        private readonly index?: DomainIndex,
    ) {
        for (const t of dataset.tables) if (t.entity && !this.byEntity.has(t.entity)) this.byEntity.set(t.entity, t);
    }

    tableOf(entity: string): Table | undefined {
        return this.byEntity.get(entity);
    }

    rowById(table: Table, id: string | number): Row | undefined {
        const idCol = identityColumn(table);
        return idCol ? this.rowsWhere(table, idCol.name, id)[0] : undefined;
    }

    /** The rows whose column equals the value (compared as text: ids are uuids or integers). */
    rowsWhere(table: Table, column: string, value: unknown): Row[] {
        let byColumn = this.lookups.get(table);
        if (!byColumn) this.lookups.set(table, (byColumn = new Map()));
        let byValue = byColumn.get(column);
        if (!byValue) {
            byValue = new Map();
            for (const r of table.rows) {
                const v = r[column];
                if (v === null || v === undefined) continue;
                const k = String(v);
                const rows = byValue.get(k);
                if (rows) rows.push(r);
                else byValue.set(k, [r]);
            }
            byColumn.set(column, byValue);
        }
        return byValue.get(String(value)) ?? [];
    }

    /** A value type `per` an entity: its rows are elements of the owner's collection, not individuals of their own. */
    private isOwnedCollection(t: Table): boolean {
        if (!t.columns.some(c => c.role === 'fk')) return false;
        if (t.columns.some(c => c.role === 'synthetic' && c.name === 'position')) return true;
        return !!t.entity && !!this.index?.values.has(t.entity);
    }

    /** A child entity of `owner`'s aggregate (`entities { OrderLine }`): its rows live inside their owner, by the index. */
    private isChildEntity(t: Table, owner: string): boolean {
        return !!t.entity && !!this.index?.rowSource(owner)?.entities?.includes(t.entity) && this.index.entities.has(t.entity);
    }

    /** The tables of value types and child entities owned by `entity`, with the foreign key that owns them. */
    private owned(entity: string): { table: Table; fk: Column }[] {
        const out: { table: Table; fk: Column }[] = [];
        for (const t of this.dataset.tables) {
            if (!t.entity || t.entity === entity || (!this.isOwnedCollection(t) && !this.isChildEntity(t, entity))) continue;
            for (const fk of t.columns) if (fk.role === 'fk' && fk.target === entity) out.push({ table: t, fk });
        }
        return out;
    }

    /** The entity tables holding a foreign key to `entity`, its own child entities aside. */
    private referencers(entity: string): { table: Table; fk: Column }[] {
        const out: { table: Table; fk: Column }[] = [];
        for (const t of this.dataset.tables) {
            if (!t.entity || this.isOwnedCollection(t) || this.isChildEntity(t, entity)) continue;
            for (const fk of t.columns) if (fk.role === 'fk' && fk.target === entity) out.push({ table: t, fk });
        }
        return out;
    }

    /** The slot an owned collection goes under: the owner's reference or field naming the child type, else the child entity. */
    private collectionName(owner: string, child: string): string {
        const c = this.index?.rowSource(owner);
        if (c) {
            const ref = this.index!.collectionReferences(c).find(r => r.target === child);
            if (ref) return ref.name;
            const field = (c.fields ?? []).find(f => {
                const t = this.index!.typeOf(f.type);
                return t.kind === 'collection' && t.element?.name === child;
            });
            if (field) return field.name;
        }
        return child;
    }

    /** The row as an Individual; `path` holds the `entity:id` keys from the root down to here, `ownerFk` the foreign key nesting states. */
    embed(table: Table, row: Row, depth: number, path: string[], ownerFk?: string): Individual {
        const entity = table.entity ?? table.name;
        const idCol = identityColumn(table);
        const id = idCol ? (jsonCell(row[idCol.name], idCol.type) as string | number) : '';
        const key = `${entity}:${String(id)}`;
        const here = [...path, key];
        const out: Individual = { $entity: entity, $id: id };
        const fks = new Map(table.columns.filter(c => c.role === 'fk' && c.target).map(c => [c.name, c] as const));
        for (const [k, v] of Object.entries(toObject(table, row))) {
            const fk = fks.get(k);
            if (!fk) {
                out[k] = v;
                continue;
            }
            if (k === ownerFk) continue;
            out[k.endsWith('_id') ? k.slice(0, -3) : k] = v === null ? null : this.reference(fk.target!, v as string | number, depth, here);
        }
        for (const { table: child, fk } of this.owned(entity)) {
            const rows = this.rowsWhere(child, fk.name, id);
            out[this.collectionName(entity, child.entity!)] = byPosition(child, rows).map(r => this.embed(child, r, depth, here, fk.name));
        }
        if (depth >= 1) {
            for (const { table: t, fk } of this.referencers(entity)) {
                const rows = this.rowsWhere(t, fk.name, id);
                if (rows.length === 0) continue;
                const list = ((out.$referencedBy ??= {})[t.entity!] ??= []);
                const tid = identityColumn(t);
                for (const r of rows) {
                    const rid = tid ? (jsonCell(r[tid.name], tid.type) as string | number) : '';
                    list.push(path.includes(`${t.entity}:${String(rid)}`) || here.includes(`${t.entity}:${String(rid)}`) ? { $ref: t.entity!, id: rid } : this.embed(t, r, depth - 1, here));
                }
            }
        }
        const history = this.history(entity, id);
        if (history.length) out.$history = history;
        return out;
    }

    /** What a foreign key stands for: the row embedded while depth remains and it is not an ancestor, a stub otherwise. */
    private reference(target: string, id: string | number, depth: number, path: string[]): Individual | Stub {
        const t = this.tableOf(target);
        if (!t || depth <= 0 || path.includes(`${target}:${String(id)}`)) return { $ref: target, id };
        const row = this.rowById(t, id);
        return row ? this.embed(t, row, depth - 1, path) : { $ref: target, id };
    }

    private history(entity: string, id: string | number): HistoryEntry[] {
        const log = this.dataset.tables.find(t => t.name === TRANSITIONS);
        if (!log) return [];
        const at = log.columns.find(c => c.name === 'at');
        const rows = this.rowsWhere(log, 'entity_id', id).filter(r => r.entity === entity);
        const time = (r: Row) => (r.at instanceof Date ? r.at.getTime() : new Date(String(r.at)).getTime());
        return rows
            .map((r, i) => ({ r, i }))
            .sort((a, b) => time(a.r) - time(b.r) || a.i - b.i)
            .map(({ r }) => ({ machine: String(r.machine), from: String(r.from_state), to: String(r.to_state), on: String(r.on_label), at: String(jsonCell(r.at, at?.type ?? 'datetime')) }));
    }
}

function identityColumn(table: Table): Column | undefined {
    return table.columns.find(c => c.role === 'identity');
}

/** Owned rows in `position` order (table order when the column is missing). */
function byPosition(table: Table, rows: Row[]): Row[] {
    if (!table.columns.some(c => c.name === 'position')) return rows;
    return [...rows].sort((a, b) => Number(a.position) - Number(b.position));
}

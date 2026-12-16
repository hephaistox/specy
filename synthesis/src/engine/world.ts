/**
 * The generator's rows read by the semantic core (src/core/expr.ts), the one evaluator of the model's expressions:
 * a row of a table is seen as an individual, its references as `{ $ref, id }` followed to the rows of their tables,
 * its children (the rows generated per it) as its collections, read live, so a view always shows the row as it
 * stands. What the generator evaluates (an invariant it derives a field from, a category rule, an event's payload, a
 * reaction's guard) is evaluated so, with the core's semantics: three truth values, a bare name never a text, `x =
 * null` a null test, no number equal to a text, `exists … where` as SQL, calendar durations, measures.
 */
import type { Node } from '../domain/expr.js';
import { DomainIndex } from '../domain/index.js';
import type { ConstructModel } from '../domain/model.js';
import { compileRule, Duration, Miss, Unreadable, type Compiled, type Individualish, type StaticType, type World } from '../core/expr.js';
import type { EntityPlan } from './plan.js';

type Row = Record<string, unknown>;

/** What the world reads of a table: the plan's rows, identities and children per parent. */
export interface RowsOf {
    plan: EntityPlan;
    rows: Row[];
    ids: (string | number)[];
    byId: Map<string | number, Row>;
    childrenOf: Map<string | number, number[]>;
}

/** The rows of every table the generator holds, as individuals. */
export class RowWorld implements World {
    private readonly views = new WeakMap<Row, Individualish>();
    private readonly owners = new Map<string, { name: string; target: string }[]>();

    constructor(
        private readonly index: DomainIndex,
        private readonly store: Map<string, RowsOf>,
    ) {}

    /** The row as an individual: its fields, its references and its children, each read when it is read. */
    view(data: RowsOf, row: Row): Individualish {
        const hit = this.views.get(row);
        if (hit) return hit;
        const ep = data.plan;
        const c = ep.construct;
        // an element of a collection of values has no identity: the generator's own row id is not a slot
        const v: Individualish = ep.isValueType ? {} : { $entity: ep.name, $id: row[ep.identity.name] };
        const define = (name: string, get: () => unknown) => Object.defineProperty(v, name, { get, enumerable: true, configurable: true });
        for (const f of c.fields ?? []) if (!ep.singleRefs.some(r => r.fieldName === f.name)) define(f.name, () => row[f.name] ?? null);
        if (ep.stateField && !(c.fields ?? []).some(f => f.name === ep.stateField)) define(ep.stateField, () => row[ep.stateField!] ?? null);
        for (const r of ep.singleRefs) {
            const target = r.target;
            define(r.reference?.name ?? r.fieldName!, () => {
                const id = row[r.column];
                return id === null || id === undefined ? null : { $ref: target, id };
            });
        }
        const per = ep.per;
        if (per?.backReference && !ep.singleRefs.some(r => r.reference?.name === per.backReference!.name)) {
            define(per.backReference.name, () => {
                const id = row[per.fkColumn];
                return id === null || id === undefined ? null : { $ref: per.parent, id };
            });
        }
        for (const cr of this.collections(c)) {
            define(cr.name, () => {
                const child = this.store.get(cr.target);
                if (!child) return [];
                return (child.childrenOf.get(row[ep.identity.name] as string | number) ?? []).map(k => this.view(child, child.rows[k]));
            });
        }
        this.views.set(row, v);
        return v;
    }

    /** The collections of a class whose elements are rows generated per it. */
    private collections(c: ConstructModel): { name: string; target: string }[] {
        let hit = this.owners.get(c.name);
        if (!hit) {
            hit = this.index.collectionReferences(c).map(r => ({ name: r.name, target: r.target }));
            this.owners.set(c.name, hit);
        }
        return hit;
    }

    viewAt(entity: string, i: number): Individualish | undefined {
        const data = this.store.get(entity);
        return data && data.rows[i] ? this.view(data, data.rows[i]) : undefined;
    }

    resolve(ref: { $ref: string; id: unknown; $context?: string }): Individualish | undefined {
        const data = this.store.get(ref.$ref);
        if (!data) return undefined;
        const row = data.byId.get(ref.id as string | number) ?? (typeof ref.id === 'string' && /^-?\d+$/.test(ref.id) ? data.byId.get(Number(ref.id)) : undefined);
        return row ? this.view(data, row) : undefined;
    }

    all(entity: string): Individualish[] {
        const data = this.store.get(entity);
        return data ? data.rows.map(r => this.view(data, r)) : [];
    }

    stateOf(ind: Individualish): string | undefined {
        const data = this.store.get(String(ind.$entity));
        const field = data?.plan.stateField;
        if (!data || !field) return undefined;
        const v = ind[field];
        if (v === null || v === undefined) return undefined;
        const literal = data.plan.stateLiteral;
        const hit = literal ? Object.entries(literal).find(([, l]) => l === String(v)) : undefined;
        return hit ? hit[0] : String(v);
    }
}

/** A world that holds nothing: a value type's own rules read the value alone. */
export const NO_WORLD: World = { resolve: () => undefined, all: () => [], stateOf: () => undefined };

/** A name an evaluation binds besides the instance: an event, a command, an instance by its class's name. */
export interface Bound {
    name: string;
    type: StaticType;
    value: unknown;
}

const compiled = new WeakMap<Node, Map<string, Compiled | Unreadable>>();

/** The expression compiled once per class, parameters and bound names; an expression the core cannot read is remembered as such. */
export function compiledFor(index: DomainIndex, node: Node, c: ConstructModel, params: readonly string[] = [], bound: readonly Bound[] = []): Compiled | Unreadable {
    const key = `${c.name}|${params.join(',')}|${bound.map(b => `${b.name}:${JSON.stringify(b.type)}`).join(',')}`;
    let byKey = compiled.get(node);
    if (!byKey) compiled.set(node, (byKey = new Map()));
    let hit = byKey.get(key);
    if (!hit) {
        try {
            hit = compileRule(node, index, c, params, new Map(bound.map(b => [b.name, b.type])));
        } catch (e) {
            if (!(e instanceof Unreadable)) throw e;
            hit = e;
        }
        byKey.set(key, hit);
    }
    return hit;
}

/**
 * An expression evaluated on `self`, an instance or a value of class `c`, at `now`: the core's value, read as the
 * generator stores values (a duration in milliseconds, when it is exact). Undefined when the expression cannot be
 * read, its value is unknown, or a value it needs is not held.
 */
export function evaluateIn(index: DomainIndex, node: Node, c: ConstructModel, self: unknown, now: Date, opts: { params?: readonly string[]; bound?: readonly Bound[]; world?: World } = {}): unknown {
    const rule = compiledFor(index, node, c, opts.params ?? [], opts.bound ?? []);
    if (rule instanceof Unreadable) return undefined;
    const vars = new Map<string, unknown>((opts.bound ?? []).map(b => [b.name, b.value]));
    const v = rule.run({ self, vars, now, world: opts.world ?? NO_WORLD });
    return plain(v);
}

function plain(v: unknown): unknown {
    if (v instanceof Miss) return undefined;
    if (v instanceof Duration) return v.months || v.businessDays ? undefined : v.ms;
    if (Array.isArray(v)) return v.map(plain);
    return v;
}

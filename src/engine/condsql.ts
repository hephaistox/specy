/**
 * Conditions as SQL questions. A precondition the generator enforces becomes
 * a count of the transitions it guards where it does not hold, read from
 * `synthy_transitions` and the entity tables alone: the state a row was in at
 * an instant is the last transition it took strictly before it, a field a walk
 * sets holds the value of the last step that set it, and a row that did not
 * exist yet makes the condition fail.
 */
import { DomainIndex } from '../domain/index.js';
import type { Node } from '../domain/expr.js';
import { quoteIdent as q, quoteLiteral } from '../emit/dataset.js';
import type { EntityPlan } from './plan.js';
import type { Binding, Conjunct, StepRule } from './conditions.js';
import { assignmentOf } from './walk.js';

export const TRANSITIONS = 'synthy_transitions';

/**
 * The column a path is stored in: its flattened name, or for a value-typed
 * field its first leaf (a value type's columns are null together), or for an
 * entity-typed field its `<name>_id` key.
 */
export function columnOf(index: DomainIndex, ep: EntityPlan, segments: string[]): string {
    const r = index.resolve(segments.join('.'), ep.construct);
    if (!r) return segments.join('_');
    if (r.leaf.kind === 'entity' && segments.length === 1) return `${segments[0]}_id`;
    if (r.leaf.kind !== 'value') return segments.join('_');
    // the first leaf of a resolved type, depth first: a value type's columns are null together
    const leaf = (name: string, prefix: string[], depth: number): string[] | undefined => {
        const vt = index.values.get(name);
        if (!vt || depth > 4) return undefined;
        for (const f of vt.fields ?? []) {
            const t = index.typeOf(f.type);
            if (t.kind === 'primitive' || t.kind === 'enum') return [...prefix, f.name];
            if (t.kind === 'value') {
                const deeper = leaf(t.name, [...prefix, f.name], depth + 1);
                if (deeper) return deeper;
            }
        }
        return undefined;
    };
    return (leaf(r.leaf.name, [...segments], 0) ?? segments).join('_');
}

export interface SqlCtx {
    index: DomainIndex;
    byName: Map<string, EntityPlan>;
}

function lit(v: unknown): string {
    if (v === null || v === undefined) return 'NULL';
    if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') return quoteLiteral(v);
    if (v instanceof Date) return `TIMESTAMP '${v.toISOString().replace('T', ' ').replace('Z', '')}'`;
    return quoteLiteral(String(v));
}

/** The state literal a machine state name is stored as, as a SQL CASE over `expr` (a state name or NULL). */
function stateLiteralSql(ep: EntityPlan, expr: string): string {
    const map = ep.stateLiteral ?? {};
    const renamed = Object.entries(map).some(([s, l]) => s !== l);
    if (!renamed) return `NULLIF(${expr}, '[*]')`;
    return `(CASE ${expr} ${Object.entries(map).map(([s, l]) => `WHEN ${quoteLiteral(s)} THEN ${quoteLiteral(l)}`).join(' ')} ELSE NULL END)`;
}

/** The state name a row was in strictly before `at`, or NULL when it did not exist yet. */
export function stateAtSql(entity: string, idExpr: string, atExpr: string): string {
    return `(SELECT arg_max(h."to_state", h."at") FROM ${q(TRANSITIONS)} h WHERE h."entity" = ${quoteLiteral(entity)} AND h."entity_id" = CAST(${idExpr} AS VARCHAR) AND h."at" < ${atExpr})`;
}

/** The value a walk-set field held strictly before `at`: the last step that set it. */
function managedAtSql(ep: EntityPlan, ctx: SqlCtx, field: string, idExpr: string, atExpr: string): string | undefined {
    const cases: string[] = [];
    const labels = new Set<string>();
    for (const t of ep.machine?.transitions ?? []) {
        if (labels.has(t.on)) continue;
        const a = assignmentOf(ep.construct, ctx.index, t.on, field);
        if (!a) continue;
        labels.add(t.on);
        if (a.kind === 'now') cases.push(`WHEN ${quoteLiteral(t.on)} THEN m."at"`);
        else if (a.kind === 'today') cases.push(`WHEN ${quoteLiteral(t.on)} THEN CAST(CAST(m."at" AS DATE) AS TIMESTAMP)`);
        else if (a.kind === 'value') cases.push(`WHEN ${quoteLiteral(t.on)} THEN ${lit(a.value)}`);
    }
    if (!labels.size) return undefined;
    const mixed = cases.some(c => c.includes('m."at"')) && cases.some(c => !c.includes('m."at"'));
    if (mixed) return undefined;
    return `(SELECT arg_max(CASE m."on_label" ${cases.join(' ')} END, m."at") FROM ${q(TRANSITIONS)} m WHERE m."entity" = ${quoteLiteral(ep.name)} AND m."entity_id" = CAST(${idExpr} AS VARCHAR) AND m."at" < ${atExpr} AND m."on_label" IN (${[...labels].map(l => quoteLiteral(l)).join(', ')}))`;
}

/** Translate a condition to a non-null SQL boolean, resolving each path with `col`. */
/**
 * `strict`: every value must positively hold (preconditions; a missing value fails).
 * `check`: SQL CHECK semantics (invariants; a comparison with NULL is unknown, the rule is broken only when FALSE).
 */
export type PredicateMode = 'strict' | 'check';

export function predicateSql(n: Node, col: (path: string) => string | undefined, now?: Date, mode: PredicateMode = 'strict'): string | undefined {
    const check = mode === 'check';
    const val = (x: Node): string | undefined => {
        switch (x.k) {
            case 'lit':
                return lit(x.value);
            case 'path':
                return col(x.path);
            case 'call':
                if (['count', 'size'].includes(x.fn) && x.args.length === 1 && x.args[0].k === 'path') {
                    // a collection reads as its child count; one value counts 0 or 1, and a text's size is its length
                    const c = col(x.args[0].path);
                    if (!c || c.startsWith('(SELECT COUNT(')) return c;
                    return x.fn === 'count' ? `(CASE WHEN ${c} IS NULL THEN 0 ELSE 1 END)` : `LENGTH(CAST(${c} AS VARCHAR))`;
                }
                if (now && x.fn === 'now' && !x.args.length) return lit(now);
                if (now && x.fn === 'today' && !x.args.length) return `CAST(CAST(${lit(now)} AS DATE) AS TIMESTAMP)`;
                return undefined;
            case 'bin':
                if (['+', '-', '*', '/'].includes(x.op)) {
                    const l = val(x.left);
                    const r = val(x.right);
                    return l && r ? `(${l} ${x.op} ${r})` : undefined;
                }
                return undefined;
            default:
                return undefined;
        }
    };
    const bool = (x: Node): string | undefined => {
        switch (x.k) {
            case 'lit':
                return typeof x.value === 'boolean' ? (x.value ? 'TRUE' : 'FALSE') : undefined;
            case 'path': {
                const v = col(x.path);
                return v ? (check ? `(${v})` : `(${v} IS TRUE)`) : undefined;
            }
            case 'not': {
                const b = bool(x.operand);
                return b ? `(NOT ${b})` : undefined;
            }
            case 'call': {
                if (!['isEmpty', 'isNotEmpty'].includes(x.fn) || x.args.length !== 1 || x.args[0].k !== 'path') return undefined;
                void check;
                const v = col(x.args[0].path);
                return v ? (x.fn === 'isEmpty' ? `(COALESCE(${v}, 0) = 0)` : `(COALESCE(${v}, 0) > 0)`) : undefined;
            }
            case 'isDefined':
            case 'isNotNull': {
                const v = col(x.path);
                return v ? `(${v} IS NOT NULL)` : undefined;
            }
            case 'isNotDefined':
            case 'isNull': {
                const v = col(x.path);
                return v ? `(${v} IS NULL)` : undefined;
            }
            case 'in':
            case 'notIn': {
                const v = col(x.path);
                if (!v) return undefined;
                const raw = `CAST(${v} AS VARCHAR) IN (${x.values.map(y => quoteLiteral(String(y))).join(', ')})`;
                const inList = check ? `(${raw})` : `COALESCE(${raw}, FALSE)`;
                return x.k === 'in' ? inList : `(NOT ${inList})`;
            }
            case 'bin': {
                if (x.op === 'and' || x.op === 'or') {
                    const l = bool(x.left);
                    const r = bool(x.right);
                    return l && r ? `(${l} ${x.op.toUpperCase()} ${r})` : undefined;
                }
                const l = val(x.left);
                const r = val(x.right);
                if (!l || !r) return undefined;
                const cast = (s: string, other: Node) =>
                    other.k === 'lit' && typeof other.value === 'string' ? `CAST(${s} AS VARCHAR)` : other.k === 'lit' && typeof other.value === 'number' && s.startsWith('json_extract_string(') ? `TRY_CAST(${s} AS DOUBLE)` : s;
                const L = cast(l, x.right);
                const R = cast(r, x.left);
                switch (x.op) {
                    case '=':
                        return check ? `(${L} = ${R})` : `(${L} IS NOT DISTINCT FROM ${R})`;
                    case '!=':
                        return check ? `(${L} <> ${R})` : `(${L} IS DISTINCT FROM ${R})`;
                    case '<':
                    case '<=':
                    case '>':
                    case '>=':
                        return check ? `(${L} ${x.op} ${R})` : `COALESCE(${L} ${x.op} ${R}, FALSE)`;
                }
                return undefined;
            }
            case 'if': {
                if (!x.body) return undefined;
                const c = bool(x.condition);
                const b = bool(x.body);
                return c && b ? `((NOT ${c}) OR ${b})` : undefined;
            }
            default:
                return undefined;
        }
    };
    return bool(n);
}

/** Where a condition is evaluated: at a transition the walk took, or at a rejected command's instant. */
export interface Site {
    /** The row the site is about, aliased `e` once joined. */
    join: string;
    /** The site's instant. */
    at: string;
    /** The owner's state just before the instant, as a machine state name (NULL before it existed). */
    state: string;
    /** The JSON payload carrying the command's arguments, when the site has one. */
    payload?: string;
}

const transitionSite = (owner: EntityPlan): Site => ({
    join: `JOIN ${q(owner.table)} e ON CAST(e.${q(owner.identity.name)} AS VARCHAR) = t."entity_id"`,
    at: 't."at"',
    state: 't."from_state"',
});

const probeSite = (owner: EntityPlan): Site => ({
    join: `JOIN ${q(owner.table)} e ON CAST(e.${q(owner.identity.name)} AS VARCHAR) = r."about_id"`,
    at: 'r."at"',
    state: stateAtSql(owner.name, 'r."about_id"', 'r."at"'),
    payload: 'r."payload"',
});

/** The command's argument named by `path` (`confirmOrder.reason`) read from the payload. */
function argumentSql(payload: string, path: string, kind: 'number' | 'boolean' | 'string'): string {
    const field = path.split('.').slice(1).join('.');
    const raw = `json_extract_string(${payload}, ${quoteLiteral(`$.${field}`)})`;
    return kind === 'number' ? `TRY_CAST(${raw} AS DOUBLE)` : kind === 'boolean' ? `TRY_CAST(${raw} AS BOOLEAN)` : raw;
}

/**
 * A SQL boolean, never NULL, telling whether conjunct `c` held at the site,
 * with any joins it needs; undefined when the conjunct has a form SQL cannot state.
 */
export function holdsSql(rule: StepRule, c: Conjunct, ctx: SqlCtx, site: Site): { holds: string; joins: string[] } | undefined {
    const owner = ctx.byName.get(rule.entity);
    if (!owner) return undefined;
    const ownerId = `e.${q(owner.identity.name)}`;
    const joins: string[] = [];
    const exists: string[] = [];
    const parentAlias = new Map<string, string>();
    const childPlan = c.child ? ctx.byName.get(c.child) : undefined;

    const aliasFor = (b: Binding): string | undefined => {
        if (b.role !== 'parent') return undefined;
        const key = `${b.entity}:${b.fkColumn}`;
        let a = parentAlias.get(key);
        if (a) return a;
        const pp = ctx.byName.get(b.entity!);
        if (!pp) return undefined;
        a = `p${parentAlias.size + 1}`;
        parentAlias.set(key, a);
        joins.push(`LEFT JOIN ${q(pp.table)} ${a} ON ${a}.${q(pp.identity.name)} = e.${q(b.fkColumn!)}`);
        exists.push(pp.machine ? `${stateAtSql(pp.name, `${a}.${q(pp.identity.name)}`, site.at)} IS NOT NULL` : `${a}.${q(pp.identity.name)} IS NOT NULL`);
        return a;
    };
    const argKind = (path: string): 'number' | 'boolean' | 'string' => {
        const cmd = rule.command ? ctx.index.commands.get(rule.command) : undefined;
        const r = cmd ? ctx.index.resolve(path.split('.').slice(1).join('.'), cmd) : undefined;
        const t = r?.leaf;
        if (t?.kind === 'primitive' && ['int', 'long', 'decimal', 'double', 'float', 'number'].includes(t.primitive!)) return 'number';
        if (t?.kind === 'primitive' && t.primitive === 'boolean') return 'boolean';
        return 'string';
    };

    const col = (path: string): string | undefined => {
        const b = c.bindings.get(path);
        if (!b) return undefined;
        if (b.role === 'literal') return lit(b.literal);
        if (b.role === 'argument') return site.payload ? argumentSql(site.payload, path, argKind(path)) : undefined;
        if (b.role === 'self') {
            if (b.column === 'state') return stateLiteralSql(owner, site.state);
            if (b.column === 'managed') return managedAtSql(owner, ctx, b.segments![0], ownerId, site.at);
            if (b.column === 'children') {
                const ref = ctx.index.referenceOf(owner.construct, b.segments![0]);
                const child = ref ? ctx.byName.get(ref.target) : undefined;
                return child?.per ? `(SELECT COUNT(*) FROM ${q(child.table)} k WHERE k.${q(child.per.fkColumn)} = ${ownerId})` : undefined;
            }
            return `e.${q(columnOf(ctx.index, owner, b.segments!))}`;
        }
        if (b.role === 'parent') {
            const pp = ctx.byName.get(b.entity!);
            const a = aliasFor(b);
            if (!pp || !a) return undefined;
            const id = `${a}.${q(pp.identity.name)}`;
            if (b.column === 'state') return pp.machine ? stateLiteralSql(pp, stateAtSql(pp.name, id, site.at)) : `${a}.${q(columnOf(ctx.index, pp, b.segments!))}`;
            if (b.column === 'managed') return managedAtSql(pp, ctx, b.segments![0], id, site.at);
            return `${a}.${q(columnOf(ctx.index, pp, b.segments!))}`;
        }
        if (b.role === 'child' && childPlan) {
            const id = `c.${q(childPlan.identity.name)}`;
            if (b.column === 'state') return childPlan.machine ? stateLiteralSql(childPlan, stateAtSql(childPlan.name, id, site.at)) : `c.${q(b.segments!.join('_'))}`;
            if (b.column === 'managed') return managedAtSql(childPlan, ctx, b.segments![0], id, site.at);
            return undefined;
        }
        return undefined;
    };

    const pred = predicateSql(c.expr, col);
    if (!pred) return undefined;
    if (childPlan?.per) {
        const childExists = childPlan.machine ? `${stateAtSql(childPlan.name, `c.${q(childPlan.identity.name)}`, site.at)} IS NOT NULL` : 'TRUE';
        const children = `FROM ${q(childPlan.table)} c WHERE c.${q(childPlan.per.fkColumn)} = ${ownerId}`;
        return { holds: `(EXISTS (SELECT 1 ${children}) AND NOT EXISTS (SELECT 1 ${children} AND NOT (${childExists} AND ${pred})))`, joins };
    }
    return { holds: `(${[...exists, pred].join(' AND ')})`, joins };
}

/**
 * SQL counting the transitions guarded by `rule` at which conjunct `c` did not
 * hold, or undefined when the conjunct has a form SQL cannot state.
 */
export function violationsSql(rule: StepRule, c: Conjunct, ctx: SqlCtx): string | undefined {
    const owner = ctx.byName.get(rule.entity);
    if (!owner) return undefined;
    const site = transitionSite(owner);
    const h = holdsSql(rule, c, ctx, site);
    if (!h) return undefined;
    const scope = rule.scope === 'transition' && rule.transition ? ` AND t."from_state" = ${quoteLiteral(rule.transition.from)} AND t."to_state" = ${quoteLiteral(rule.transition.to)}` : '';
    return `SELECT COUNT(*) FROM ${q(TRANSITIONS)} t ${site.join}${h.joins.length ? ' ' + h.joins.join(' ') : ''} WHERE t."entity" = ${quoteLiteral(owner.name)} AND t."on_label" = ${quoteLiteral(rule.label)}${scope} AND NOT ${h.holds}`;
}

export const REJECTIONS = 'synthy_rejections';

/** SQL counting the rejected commands of `rule` at which conjunct `c` held after all: every one must break it. */
export function probesHoldingSql(rule: StepRule, c: Conjunct, ctx: SqlCtx): string | undefined {
    const owner = ctx.byName.get(rule.entity);
    if (!owner) return undefined;
    const site = probeSite(owner);
    const h = holdsSql(rule, c, ctx, site);
    if (!h) return undefined;
    return `SELECT COUNT(*) FROM ${q(REJECTIONS)} r ${site.join}${h.joins.length ? ' ' + h.joins.join(' ') : ''} WHERE r."about" = ${quoteLiteral(owner.name)} AND r."operation" = ${quoteLiteral(rule.label)} AND r."precondition" = ${quoteLiteral(rule.name)} AND r."condition" = ${quoteLiteral(c.text)} AND ${h.holds}`;
}

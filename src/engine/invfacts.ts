/**
 * Invariants and agreements as SQL questions, read on the tables as they stand
 * at as-of. Hard when the generator enforces the invariant (a row repair, a
 * body on every child); advisory when it only checks it (an `exists`, an alert,
 * one reading another row, an agreement across participants).
 */
import { quoteIdent as q, quoteLiteral } from '../emit/dataset.js';
import type { Node } from '../domain/expr.js';
import type { DomainIndex } from '../domain/index.js';
import type { Fact, Tier } from './facts.js';
import type { EntityPlan, Plan } from './plan.js';
import type { GenContext } from './values.js';
import type { Binding } from './conditions.js';
import type { AgreementInfo, RowInvariant } from './invariants.js';
import { columnOf, predicateSql } from './condsql.js';
import { columnsFor } from './columns.js';

function lit(v: unknown): string {
    if (v === null || v === undefined) return 'NULL';
    if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') return quoteLiteral(v);
    return quoteLiteral(String(v));
}

/** A predicate on one row of `ep` aliased `alias`, its references joined on demand. */
function rowPredicate(ep: EntityPlan, plan: Plan, index: DomainIndex, expr: Node, bindings: Map<string, Binding>, alias: string, joins: string[]): string | undefined {
    const parents = new Map<string, string>();
    const col = (path: string): string | undefined => {
        const b = bindings.get(path);
        if (!b) return undefined;
        if (b.role === 'literal') return lit(b.literal);
        if (b.role === 'aggregate' && b.aggregate) {
            const child = plan.byName.get(b.aggregate.child);
            if (!child?.per) return undefined;
            const fn = { sum: 'SUM', count: 'COUNT', size: 'COUNT', min: 'MIN', max: 'MAX', avg: 'AVG' }[b.aggregate.fn] ?? 'SUM';
            const inner = `k.${q(columnOf(index, child, b.aggregate.segments))}`;
            const value = fn === 'SUM' || fn === 'COUNT' ? `COALESCE(${fn}(${inner}), 0)` : `${fn}(${inner})`;
            return `(SELECT ${value} FROM ${q(child.table)} k WHERE k.${q(child.per.fkColumn)} = ${alias}.${q(ep.identity.name)})`;
        }
        if (b.role === 'self') {
            if (b.column === 'children') {
                const ref = plan.byName.get(ep.name) && ep.construct.references?.find(r => r.name === b.segments![0]);
                const child = ref ? plan.byName.get(ref.target) : undefined;
                return child?.per ? `(SELECT COUNT(*) FROM ${q(child.table)} k WHERE k.${q(child.per.fkColumn)} = ${alias}.${q(ep.identity.name)})` : undefined;
            }
            // a slot the table stores in no column (a collection of values) is read by no SQL
            const name = columnOf(index, ep, b.segments!);
            if (!columnsFor(ep, index).some(c => c.name === name)) return undefined;
            return `${alias}.${q(name)}`;
        }
        if (b.role === 'parent') {
            const pp = plan.byName.get(b.entity!);
            if (!pp) return undefined;
            const key = `${b.entity}:${b.fkColumn}`;
            let a = parents.get(key);
            if (!a) {
                a = `${alias}p${parents.size + 1}`;
                parents.set(key, a);
                joins.push(`LEFT JOIN ${q(pp.table)} ${a} ON ${a}.${q(pp.identity.name)} = ${alias}.${q(b.fkColumn!)}`);
            }
            return `${a}.${q(columnOf(index, pp, b.segments!))}`;
        }
        return undefined;
    };
    return predicateSql(expr, col, plan.asOf, 'check');
}

function stateFilter(ep: EntityPlan, state: string | undefined, alias: string): string {
    if (!state || !ep.stateField) return '';
    return ` AND ${alias}.${q(ep.stateField)} = ${quoteLiteral(ep.stateLiteral?.[state] ?? state)}`;
}

export function invariantFacts(plan: Plan, ctx: GenContext, facts: Fact[]): void {
    for (const [entity, list] of plan.invariants.rows) {
        const ep = plan.byName.get(entity);
        if (!ep) continue;
        for (const inv of list) {
            if (inv.source.startsWith('every ')) continue; // the parent's question covers it
            const fact = invariantFact(ep, inv, plan, ctx.index);
            if (fact) facts.push(fact);
        }
    }
    for (const a of plan.invariants.agreements) {
        const sql = agreementSql(a, plan, ctx.index);
        if (!sql) continue;
        facts.push({ kind: 'sql', description: `agreement ${a.name}: ${a.text}`, sql, expected: 0, tier: 'advisory', source: `agreement ${a.name} (${a.participants.join(', ')})`, satisfies: a.satisfies });
    }
}

function invariantFact(ep: EntityPlan, inv: RowInvariant, plan: Plan, index: DomainIndex): Fact | undefined {
    const tier: Tier = inv.kind === 'repair' || inv.kind === 'every' || inv.kind === 'reference' ? 'hard' : 'advisory';
    if (inv.kind === 'derived' || inv.kind === 'unreadable') return undefined;
    const joins: string[] = [];
    let sql: string | undefined;
    let description: string;
    if (inv.every) {
        const child = plan.byName.get(inv.every.child);
        if (!child?.per) return undefined;
        const body = rowPredicate(child, plan, index, inv.every.body, inv.bindings, 'c', joins);
        if (!body) return undefined;
        const children = `FROM ${q(child.table)} c ${joins.join(' ')} WHERE c.${q(child.per.fkColumn)} = e.${q(ep.identity.name)}`;
        const quantifier = inv.expr.k === 'exists' ? 'exists' : 'every';
        sql = quantifier === 'exists'
            ? `SELECT COUNT(*) FROM ${q(ep.table)} e WHERE NOT EXISTS (SELECT 1 ${children} AND ${body})${stateFilter(ep, inv.state, 'e')}`
            : `SELECT COUNT(*) FROM ${q(ep.table)} e WHERE EXISTS (SELECT 1 ${children} AND ${body} IS FALSE)${stateFilter(ep, inv.state, 'e')}`;
        description = `${ep.name}.${inv.name}: ${inv.text}`;
    } else {
        const pred = rowPredicate(ep, plan, index, inv.expr, inv.bindings, 'e', joins);
        if (!pred) return undefined;
        sql = `SELECT COUNT(*) FROM ${q(ep.table)} e ${joins.join(' ')} WHERE ${pred} IS FALSE${stateFilter(ep, inv.state, 'e')}`;
        description = `${ep.name}${inv.state ? ` in ${inv.state}` : ''}: ${inv.name} holds (${inv.text})`;
    }
    return { kind: 'sql', description, sql, expected: 0, tier, source: `${inv.source}${inv.enforcement ? ` (${inv.enforcement})` : ''}${inv.why && tier === 'advisory' ? `: ${inv.why}` : ''}`, satisfies: inv.satisfies };
}

// ---------------------------------------------------------------------------
// Agreements: quantifiers over whole participant tables
// ---------------------------------------------------------------------------

/** `ShortLinks`, `AllLinkAnalytics`, `Clicks`: the participant a collection name means. */
function tableOf(name: string, plan: Plan, participants: string[]): EntityPlan | undefined {
    const candidates = [name, name.replace(/^All/, '')];
    for (const c of candidates) {
        for (const p of participants) {
            const plural = [p, `${p}s`, `${p}es`, p.endsWith('y') ? `${p.slice(0, -1)}ies` : p];
            if (plural.includes(c)) return plan.byName.get(p);
        }
    }
    return undefined;
}

function agreementSql(a: AgreementInfo, plan: Plan, index: DomainIndex): string | undefined {
    const scopes = new Map<string, { ep: EntityPlan; alias: string }>();
    let n = 0;
    const path = (p: string): string | undefined => {
        const segs = p.split('.');
        const s = scopes.get(segs[0]);
        if (s) {
            const rest = segs.slice(1);
            if (rest.length === 1 && rest[0] === 'id') return `${s.alias}.${q(s.ep.identity.name)}`;
            if (!index.resolve(rest.join('.'), s.ep.construct)) return undefined;
            return `${s.alias}.${q(columnOf(index, s.ep, rest))}`;
        }
        // an enum member, bare or qualified by its enum
        if (segs.length === 2 && index.enums.has(segs[0]) && index.enumMembers(segs[0]).includes(segs[1])) return quoteLiteral(index.enumLiteral(segs[0], segs[1]));
        if (segs.length === 1 && [...index.enums.keys()].some(e => index.enumMembers(e).includes(segs[0]))) return quoteLiteral(segs[0]);
        return undefined;
    };
    const aggregate = (x: Node): string | undefined => {
        if (x.k !== 'call' || x.args.length !== 1 || x.args[0].k !== 'path') return undefined;
        const segs = x.args[0].path.split('.');
        const ep = plan.byName.get(segs[0]);
        if (!ep || !a.participants.includes(segs[0])) return undefined;
        const rest = segs.slice(1);
        if (x.fn === 'count' && rest.length === 1 && ep.machine?.states.has(rest[0]) && ep.stateField) {
            return `(SELECT COUNT(*) FROM ${q(ep.table)} WHERE ${q(ep.stateField)} = ${quoteLiteral(ep.stateLiteral?.[rest[0]] ?? rest[0])})`;
        }
        const r = index.resolve(rest.join('.'), ep.construct);
        if ((x.fn === 'count' || x.fn === 'sum') && r && !r.viaReference) {
            const fn = x.fn === 'count' ? 'COUNT' : 'SUM';
            return `(SELECT COALESCE(${fn}(${q(columnOf(index, ep, rest))}), 0) FROM ${q(ep.table)})`;
        }
        return undefined;
    };
    const go = (x: Node): string | undefined => {
        switch (x.k) {
            case 'every':
            case 'exists':
            case 'forall': {
                const ep = tableOf(x.collection, plan, a.participants);
                if (!ep) return undefined;
                const alias = `a${++n}`;
                scopes.set(x.variable, { ep, alias });
                const body = x.k === 'every' ? go(x.body) : x.predicate ? go(x.predicate) : 'TRUE';
                scopes.delete(x.variable);
                if (!body) return undefined;
                return x.k === 'exists' ? `EXISTS (SELECT 1 FROM ${q(ep.table)} ${alias} WHERE ${body})` : `NOT EXISTS (SELECT 1 FROM ${q(ep.table)} ${alias} WHERE (${body}) IS FALSE)`;
            }
            case 'not': {
                const b = go(x.operand);
                return b ? `(NOT ${b})` : undefined;
            }
            case 'bin':
                if (x.op === 'and' || x.op === 'or') {
                    const l = go(x.left);
                    const r = go(x.right);
                    return l && r ? `(${l} ${x.op.toUpperCase()} ${r})` : undefined;
                }
                break;
            case 'if':
                if (x.body) {
                    const c = go(x.condition);
                    const b = go(x.body);
                    return c && b ? `((NOT ${c}) OR ${b})` : undefined;
                }
                return undefined;
            default:
                break;
        }
        const rewritten = rewriteAggregates(x, aggregate);
        if (!rewritten) return undefined;
        return predicateSql(rewritten.node, p => rewritten.aggs.get(p) ?? path(p), plan.asOf, 'check');
    };
    const body = go(a.expr);
    if (!body) return undefined;
    return `SELECT CASE WHEN ${body} IS FALSE THEN 1 ELSE 0 END`;
}

/** Whether an agreement reads as SQL over its participants. */
export function agreementReadable(a: AgreementInfo, plan: Plan, index: DomainIndex): boolean {
    return agreementSql(a, plan, index) !== undefined;
}

/** Replace `count(X.y)` / `sum(X.y)` calls by placeholder paths mapped to SQL subqueries. */
function rewriteAggregates(n: Node, aggregate: (x: Node) => string | undefined): { node: Node; aggs: Map<string, string> } | undefined {
    const aggs = new Map<string, string>();
    let failed = false;
    const go = (x: Node): Node => {
        switch (x.k) {
            case 'call': {
                const sql = aggregate(x);
                if (!sql) {
                    failed = true;
                    return x;
                }
                const key = `__agg${aggs.size}`;
                aggs.set(key, sql);
                return { k: 'path', path: key };
            }
            case 'bin':
                return { ...x, left: go(x.left), right: go(x.right) };
            case 'not':
                return { ...x, operand: go(x.operand) };
            case 'if':
                return { ...x, condition: go(x.condition), body: x.body && go(x.body) };
            case 'every':
            case 'exists':
            case 'forall':
                failed = true;
                return x;
            default:
                return x;
        }
    };
    const node = go(n);
    return failed ? undefined : { node, aggs };
}

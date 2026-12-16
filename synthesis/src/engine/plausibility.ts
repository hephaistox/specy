/**
 * The plausibility section: what the certificate does not prove but a reader
 * would notice. Each check is a SQL question with an expected value and a
 * tolerance; it is reported, never gating. Conformance is the hard questions;
 * this says how the data looks.
 *
 *   - a row reached through a plain reference exists before the row that names
 *     it (customers created before their orders);
 *   - no machine crowds its transitions into the last moments before as-of, as
 *     when a reaction's step is squeezed in before the snapshot;
 *   - each distribution rule, observed against what it declared: the median of
 *     a lognormal field, the share of a Zipf field's most popular value, the
 *     values an `among` draws from, the referenced row's value a `from` copies;
 *     a conditional rule over the rows its condition selects (joined to the per
 *     parent or to the referenced row when it reads one), the default rule over
 *     the others.
 */
import type { DomainIndex } from '../domain/index.js';
import { quoteIdent as q, quoteLiteral as lit } from '../emit/dataset.js';
import { zipfCdf } from '../vocab/index.js';
import { columnsUnder } from './columns.js';
import type { Fact } from './facts.js';
import type { EntityPlan, Plan } from './plan.js';
import { whenText, type Rule, type When } from './realism.js';

interface Measured {
    plan: EntityPlan;
    rows: number;
}

const ts = (d: Date) => `TIMESTAMP ${lit(d.toISOString().slice(0, 19).replace('T', ' '))}`;

export function plausibilityFacts(plan: Plan, index: DomainIndex, tables: Map<string, Measured>, transitions: Map<string, number>, facts: Fact[], expected?: Map<string, number>): void {
    const push = (description: string, sql: string, expected: number, tolerance: { absolute?: number; relative?: number }, source: string) =>
        facts.push({ kind: 'sql', description, sql, expected, tier: 'plausibility', tolerance, source });

    // referenced before referencing
    for (const ep of plan.order) {
        if (!ep.clock) continue;
        const refs = [
            ...ep.singleRefs.filter(r => !(ep.per && r.column === ep.per.fkColumn)).map(r => ({ column: r.column, target: r.target, via: r.reference ? `${ep.name}.references.${r.reference.name}` : `${ep.name}.fields.${r.fieldName}` })),
            ...ep.inferredFks.map(f => ({ column: f.column, target: f.parent, via: `${ep.name}.fields.${f.column} (inferred)` })),
        ];
        for (const r of refs) {
            const target = plan.byName.get(r.target);
            if (!target?.clock || target.name === ep.name) continue;
            const ref = ep.singleRefs.find(x => x.column === r.column);
            const backPointer = !!ref && !ref.required && (target.singleRefs.some(x => x.target === ep.name) || target.inferredFks.some(f => f.parent === ep.name));
            if (backPointer) {
                // an optional reference to a row that names this one back: the follow-up comes after
                push(
                    `${ep.table} rows whose ${target.table} was created before them`,
                    `SELECT COUNT(*) FROM ${q(ep.table)} r JOIN ${q(target.table)} t ON r.${q(r.column)} = t.${q(target.identity.name)} WHERE t.${q(target.clock)} < r.${q(ep.clock)}`,
                    0,
                    { absolute: 0 },
                    `plausibility: ${r.via} names a follow-up → ${target.name}.${target.clock} ≥ ${ep.name}.${ep.clock}`,
                );
                continue;
            }
            push(
                `${ep.table} rows that reference a ${target.table} created after them`,
                `SELECT COUNT(*) FROM ${q(ep.table)} r JOIN ${q(target.table)} t ON r.${q(r.column)} = t.${q(target.identity.name)} WHERE t.${q(target.clock)} > r.${q(ep.clock)}`,
                0,
                { absolute: 0 },
                `plausibility: ${r.via} → ${target.name}.${target.clock} ≤ ${ep.name}.${ep.clock}`,
            );
        }
    }

    // no crowding before as-of
    const span = (plan.asOf.getTime() - plan.horizon.from.getTime()) / 1000;
    const window = Math.max(60, plan.coupling.causality.latencySeconds);
    for (const [entity, n] of transitions) {
        if (n === 0 || span <= window) continue;
        const expected = Math.round((n * window) / span);
        push(
            `${entity} transitions in the last ${window} s before as-of (an even spread puts about ${expected} there)`,
            `SELECT COUNT(*) FROM ${q('synthy_transitions')} WHERE entity = ${lit(entity)} AND from_state <> '[*]' AND "at" > ${ts(new Date(plan.asOf.getTime() - window * 1000))}`,
            expected,
            { absolute: Math.max(2, 3 * expected) },
            `plausibility: steps of ${entity} are not crowded before as-of ${plan.asOf.toISOString()}`,
        );
    }

    // distribution rules, observed: a conditional rule over the rows its condition selects, the default over the rest
    for (const [field, fr] of plan.rules) {
        const head = field.split('.')[0];
        const ep = plan.byName.get(head);
        const measured = ep ? tables.get(ep.name) : undefined;
        if (!ep || !measured || measured.rows === 0) continue;
        // the referenced rows the field's rules read or copy: one alias per reference, `r` for the first
        const vias = [...new Set([...fr.when, fr.default].flatMap(x => [x?.when?.via?.reference, x?.copy?.via.reference]).filter((x): x is string => !!x))];
        const aliasOf = (reference: string) => (vias.indexOf(reference) <= 0 ? 'r' : `r${vias.indexOf(reference) + 1}`);
        const scopes = fr.when.map(rule => ({ rule, scope: conditionScope(ep, plan, rule.when!, aliasOf) })).filter((s): s is { rule: Rule; scope: Scope } => !!s.scope);
        // rows where the model set the field (a walked precondition pinned it, an invariant's repair changed it): the model's, not the rule's
        const pinned = expected?.get(`${field}#model`) ?? 0;
        for (const { rule, scope } of scopes) {
            const check = ruleCheck(ep, field, rule, index, plan, scope, aliasOf, expected?.get(field), pinned);
            if (check) push(check.description, check.sql, check.expected, check.tolerance, `distributions: ${field}${whenText(rule.when)} ${rule.hint.shape}`);
        }
        if (fr.default) {
            const rest: Scope = scopes.length
                ? { join: [...new Set(scopes.map(s => s.scope.join).filter(Boolean))].join(' '), where: scopes.map(s => `NOT (${s.scope.where})`).join(' AND '), text: ` where no condition holds` }
                : { join: '', where: '', text: '' };
            const check = ruleCheck(ep, field, fr.default, index, plan, rest, aliasOf, expected?.get(field), pinned);
            if (check) push(check.description, check.sql, check.expected, check.tolerance, `distributions: ${field} ${fr.default.hint.shape}`);
        }
    }
}

/** The rows a check runs over: a join to the per parent or the referenced row when the condition reads one, and the condition as SQL. */
interface Scope {
    /** The JOIN clauses, space-separated (the table is `t`, the per parent `p`, a referenced row `r`, `r2`, …). */
    join: string;
    where: string;
    /** For the description: ` when country = GB`, ` where no condition holds`, or nothing. */
    text: string;
}

const sqlLit = (v: string | number | boolean): string => (typeof v === 'number' ? String(v) : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : lit(v));

/** The join to the row a declared reference reaches, under its alias, from the table (`t`) or the per parent (`p`). */
function referenceJoin(plan: Plan, via: { column: string; target: string; reference: string }, aliasOf: (reference: string) => string, from = 't'): { alias: string; join: string; target: EntityPlan } | undefined {
    const target = plan.byName.get(via.target);
    if (!target) return undefined;
    const alias = aliasOf(via.reference);
    return { alias, join: `JOIN ${q(target.table)} ${alias} ON ${from}.${q(via.column)} = ${alias}.${q(target.identity.name)}`, target };
}

/** The join to the per parent (`p`). */
function parentJoin(ep: EntityPlan, plan: Plan): string | undefined {
    const parent = ep.per ? plan.byName.get(ep.per.parent) : undefined;
    return parent && ep.per ? `JOIN ${q(parent.table)} p ON t.${q(ep.per.fkColumn)} = p.${q(parent.identity.name)}` : undefined;
}

function conditionScope(ep: EntityPlan, plan: Plan, w: When, aliasOf: (reference: string) => string): Scope | undefined {
    const where = (on: string) => `${on}.${q(w.column)} IS NOT DISTINCT FROM ${sqlLit(w.literal)}`;
    if (!w.parent && !w.via) return { join: '', where: where('t'), text: whenText(w) };
    const parent = w.parent ? parentJoin(ep, plan) : undefined;
    if (w.parent && !parent) return undefined;
    if (!w.via) return { join: parent!, where: where('p'), text: whenText(w) };
    const j = referenceJoin(plan, w.via, aliasOf, w.parent ? 'p' : 't');
    return j ? { join: [parent, j.join].filter(Boolean).join(' '), where: where(j.alias), text: whenText(w) } : undefined;
}

/** A copy: no row, among those whose target carries a value, differs from it on any column of the field. */
function copyCheck(ep: EntityPlan, field: string, rule: Rule, index: DomainIndex, plan: Plan, scope: Scope, aliasOf: (reference: string) => string, pinned: number): { description: string; sql: string; expected: number; tolerance: { absolute: number } } | undefined {
    const copy = rule.copy!;
    const r = index.resolve(field);
    const j = referenceJoin(plan, copy.via, aliasOf);
    if (!r || !j) return undefined;
    // the target's identity is one column under its own name, whatever the value type the field holds
    const pairs = columnsUnder(ep, index, r.segments).map(c => ({ own: `t.${q(c.name)}`, source: `${j.alias}.${q(copy.member !== undefined ? copy.segments[0] : [...copy.segments, ...c.path.slice(r.segments.length)].join('_'))}` }));
    if (!pairs.length) return undefined;
    const joins = [j.join, scope.join].filter((x, i) => x && (i === 0 || !scope.join.includes(j.join))).join(' ');
    const parts = [scope.where, `(${pairs.map(p => `${p.source} IS NOT NULL`).join(' OR ')})`, `(${pairs.map(p => `${p.own} IS DISTINCT FROM ${p.source}`).join(' OR ')})`].filter(Boolean);
    return {
        description: `${field}${scope.text} from ${copy.source}: every row carries its ${copy.via.target}'s value${pinned ? ` (${pinned} ${pinned === 1 ? 'row keeps' : 'rows keep'} the value the model requires)` : ''}`,
        sql: `SELECT COUNT(*) FROM ${q(ep.table)} t ${joins} WHERE ${parts.join(' AND ')}`,
        expected: 0,
        tolerance: { absolute: pinned },
    };
}

function ruleCheck(ep: EntityPlan, field: string, rule: Rule, index: DomainIndex, plan: Plan, scope: Scope, aliasOf: (reference: string) => string, measured?: number, pinned = 0): { description: string; sql: string; expected: number; tolerance: { relative?: number; absolute?: number } } | undefined {
    if (rule.copy) return copyCheck(ep, field, rule, index, plan, scope, aliasOf, pinned);
    const d = rule.hint;
    const r = index.resolve(field);
    if (!r) return undefined;
    let column = r.column;
    let k: number | undefined;
    const ref = ep.singleRefs.find(x => (x.reference?.name ?? x.fieldName) === r.segments[0] && r.segments.length === 1);
    const inferred = ep.inferredFks.find(f => f.column === r.segments[0] && r.segments.length === 1);
    if (ref || inferred) {
        column = ref?.column ?? inferred!.column;
        k = plan.byName.get(ref?.target ?? inferred!.parent)?.count;
    } else if (r.leaf.kind === 'enum') k = index.enumMembers(r.leaf.name).length;
    else if (r.leaf.kind === 'primitive' && (r.leaf.primitive === 'int' || r.leaf.primitive === 'long')) {
        const b = index.effectiveBounds(r.root, r.segments.join('.'), false);
        if (b.min !== undefined && b.max !== undefined) k = Math.floor(b.max) - Math.ceil(b.min) + 1;
    } else if (r.leaf.kind === 'primitive' && (r.leaf.primitive === 'string' || r.leaf.primitive === 'text')) k = rule.among ? rule.among.values.length : plan.words.get(field)?.length;
    if (!column) return undefined;
    const col = `t.${q(column)}`;
    const from = `FROM ${q(ep.table)} t${scope.join ? ` ${scope.join}` : ''}`;
    const where = (...more: string[]) => {
        const parts = [scope.where, ...more].filter(Boolean);
        return parts.length ? ` WHERE ${parts.join(' AND ')}` : '';
    };
    const at = `${field}${scope.text}`;
    if (rule.among) {
        const values = rule.among.values;
        const listed = values.map(sqlLit).join(', ');
        if (!rule.among.cdf) {
            return {
                description: `${at}: every value is one of ${values.map(v => (typeof v === 'string' ? `"${v}"` : String(v))).join(', ')}${pinned ? ` (${pinned} ${pinned === 1 ? 'row keeps' : 'rows keep'} the value the model requires)` : ''}`,
                sql: `SELECT COUNT(*) ${from}${where(`${col} IS NOT NULL`, `${col} NOT IN (${listed})`)}`,
                expected: 0,
                tolerance: { absolute: pinned },
            };
        }
        let top = 0;
        let weight = 0;
        rule.among.cdf.forEach((c, i) => {
            const w = c - (i ? rule.among!.cdf![i - 1] : 0);
            if (w > weight) {
                weight = w;
                top = i;
            }
        });
        return {
            description: `${at}: ${typeof values[top] === 'string' ? `"${values[top]}"` : String(values[top])} takes ${(weight * 100).toFixed(1)}% of the rows (and every value is one of ${values.length} listed)`,
            sql: `SELECT ROUND(COUNT(*) FILTER (WHERE ${col} IS NOT DISTINCT FROM ${sqlLit(values[top])}) * 1.0 / NULLIF(COUNT(*) FILTER (WHERE ${col} IN (${listed})), 0), 3) ${from}${where(`${col} IS NOT NULL`)}`,
            expected: Math.round(weight * 1000) / 1000,
            tolerance: { relative: 0.5 },
        };
    }
    if (d.shape === 'zipf' && k && k > 1) {
        const s = d.exponent ?? 1;
        // a reference picks among the rows that exist at the time: the head Zipf gives over those
        const top = measured ?? zipfCdf(k, s)[0];
        return {
            description: measured !== undefined
                ? `${at}: the most popular row takes ${(top * 100).toFixed(1)}% of rows under Zipf(${s}) over the rows that existed each time`
                : `${at}: the most frequent value takes ${(top * 100).toFixed(1)}% of rows under Zipf(${s}) over ${k} values`,
            sql: `SELECT ROUND(COALESCE(MAX(n), 0) * 1.0 / NULLIF(SUM(n), 0), 3) FROM (SELECT COUNT(*) AS n ${from}${where(`${col} IS NOT NULL`)} GROUP BY ${col})`,
            expected: Math.round(top * 1000) / 1000,
            tolerance: { relative: 0.5 },
        };
    }
    if (d.shape === 'lognormal') {
        // on a column whose sum an outcome fixes, the shape only splits each sum: no marginal to check
        const owned = ep.curves.some(c => c.column === column) || ep.totals.some(c => c.column === column) || (ep.rollupAsChild && ep.rollupAsChild.childPath.join('_') === column);
        if (owned) return undefined;
        if (d.median === undefined) {
            const sigma = d.sigma ?? 0.5;
            const spread = Math.exp(2 * 1.2815515655446004 * sigma);
            return {
                description: `${at}: the 90th percentile is ${spread.toFixed(1)} times the 10th under lognormal(sigma ${sigma})`,
                sql: `SELECT ROUND(quantile_cont(${col}, 0.9) / NULLIF(quantile_cont(${col}, 0.1), 0), 2) ${from}${where(`${col} > 0`)}`,
                expected: Math.round(spread * 100) / 100,
                tolerance: { relative: 0.5 },
            };
        }
        return {
            description: `${at}: the median is ${d.median} under lognormal(median ${d.median}, sigma ${d.sigma ?? 0.5})`,
            sql: `SELECT ROUND(quantile_cont(${col}, 0.5), 2) ${from}${where(`${col} IS NOT NULL`)}`,
            expected: d.median,
            tolerance: { relative: 0.25 },
        };
    }
    return undefined;
}

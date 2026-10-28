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
 *   - each distribution hint, observed against what it declared: the median of
 *     a lognormal field, the share of a Zipf field's most popular value.
 */
import type { DomainIndex } from '../domain/index.js';
import { quoteIdent as q, quoteLiteral as lit } from '../emit/dataset.js';
import type { Distribution } from '../scenario/model.js';
import { zipfCdf } from '../vocab/index.js';
import type { Fact } from './facts.js';
import type { EntityPlan, Plan } from './plan.js';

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

    // distribution hints, observed
    for (const [field, d] of plan.hints) {
        const head = field.split('.')[0];
        const ep = plan.byName.get(head);
        const measured = ep ? tables.get(ep.name) : undefined;
        if (!ep || !measured || measured.rows === 0) continue;
        const check = hintCheck(ep, field, d, index, plan, measured.rows, expected?.get(field));
        if (check) push(check.description, check.sql, check.expected, check.tolerance, `distributions: ${field} ${d.shape}`);
    }
}

function hintCheck(ep: EntityPlan, field: string, d: Distribution, index: DomainIndex, plan: Plan, rows: number, measured?: number): { description: string; sql: string; expected: number; tolerance: { relative?: number; absolute?: number } } | undefined {
    const r = index.resolve(field);
    if (!r) return undefined;
    const last = r.hops[r.hops.length - 1];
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
    } else if (r.leaf.kind === 'primitive' && (r.leaf.primitive === 'string' || r.leaf.primitive === 'text')) k = plan.words.get(field)?.length;
    if (!column) return undefined;
    const col = q(column);
    const table = q(ep.table);
    if (d.shape === 'zipf' && k && k > 1) {
        const s = d.exponent ?? 1;
        // a reference picks among the rows that exist at the time: the head Zipf gives over those
        const top = measured ?? zipfCdf(k, s)[0];
        return {
            description: measured !== undefined
                ? `${field}: the most popular row takes ${(top * 100).toFixed(1)}% of rows under Zipf(${s}) over the rows that existed each time`
                : `${field}: the most frequent value takes ${(top * 100).toFixed(1)}% of rows under Zipf(${s}) over ${k} values`,
            sql: `SELECT ROUND(COALESCE(MAX(n), 0) * 1.0 / NULLIF(SUM(n), 0), 3) FROM (SELECT COUNT(*) AS n FROM ${table} WHERE ${col} IS NOT NULL GROUP BY ${col})`,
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
                description: `${field}: the 90th percentile is ${spread.toFixed(1)} times the 10th under lognormal(sigma ${sigma})`,
                sql: `SELECT ROUND(quantile_cont(${col}, 0.9) / NULLIF(quantile_cont(${col}, 0.1), 0), 2) FROM ${table} WHERE ${col} > 0`,
                expected: Math.round(spread * 100) / 100,
                tolerance: { relative: 0.5 },
            };
        }
        return {
            description: `${field}: the median is ${d.median} under lognormal(median ${d.median}, sigma ${d.sigma ?? 0.5})`,
            sql: `SELECT ROUND(quantile_cont(${col}, 0.5), 2) FROM ${table} WHERE ${col} IS NOT NULL`,
            expected: d.median,
            tolerance: { relative: 0.25 },
        };
    }
    void last;
    void rows;
    return undefined;
}

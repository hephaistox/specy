/**
 * Facts → SQL questions. Each question carries the gold SQL and the expected
 * answer, both derived from declarations. Money-like sums are compared in
 * integer units (ROUND(SUM(x) * 10^decimals)) so exactness is exact.
 */
import type { Fact, Tier, Tolerance } from '../engine/facts.js';
import { tierOf } from '../engine/facts.js';
import { sqlPeriodExpr } from '../engine/periods.js';
import { quoteIdent as q, quoteLiteral as lit } from '../emit/dataset.js';
import { checkDigitSql, re2Pattern } from './checksql.js';

export interface Question {
    id: string;
    kind: Fact['kind'];
    tier: Tier;
    description: string;
    sql: string;
    expected: number | string | boolean;
    source: string;
    /** Requirement ids of the outcome the question verifies, when it declared any. */
    satisfies?: string[];
    /** Plausibility questions: how far the answer may stray from `expected` and still read as expected. */
    tolerance?: Tolerance;
}

/** The largest |observed − expected| a question accepts: 1e-9 unless it carries a tolerance. */
export function allowedDeviation(q: Pick<Question, 'expected' | 'tolerance'>): number {
    if (!q.tolerance || typeof q.expected !== 'number') return 1e-9;
    return Math.max(1e-9, q.tolerance.absolute ?? 0, (q.tolerance.relative ?? 0) * Math.abs(q.expected));
}

const scaled = (expr: string, decimals: number) => `CAST(ROUND((${expr}) * POWER(10, ${decimals})) AS BIGINT)`;

export function questionsFromFacts(facts: Fact[]): Question[] {
    return facts.map((f, i) => ({ ...questionFor(f), id: `Q${String(i + 1).padStart(4, '0')}`, kind: f.kind, tier: tierOf(f), source: f.source, ...(f.satisfies ? { satisfies: f.satisfies } : {}), ...(f.kind === 'sql' && f.tolerance ? { tolerance: f.tolerance } : {}) }));
}

function questionFor(f: Fact): { description: string; sql: string; expected: number | string | boolean } {
    switch (f.kind) {
        case 'row_count':
            return { description: `${f.table} has ${f.count} rows`, sql: `SELECT COUNT(*) FROM ${q(f.table)}`, expected: f.count };
        case 'curve_period':
            return {
                description: `SUM(${f.table}.${f.column}) for ${f.period} ${f.key} = ${f.units / 10 ** f.decimals}`,
                sql: `SELECT COALESCE(${scaled(`SUM(${q(f.column)})`, f.decimals)}, 0) FROM ${q(f.table)} WHERE ${sqlPeriodExpr(q(f.byColumn), f.period)} = ${lit(f.key)}`,
                expected: f.units,
            };
        case 'curve_total':
            return {
                description: `SUM(${f.table}.${f.column}) = ${f.units / 10 ** f.decimals}`,
                sql: `SELECT COALESCE(${scaled(`SUM(${q(f.column)})`, f.decimals)}, 0) FROM ${q(f.table)}`,
                expected: f.units,
            };
        case 'category_count':
            return {
                description: `${f.table}.${f.column} = ${String(f.value)} on ${f.count} rows`,
                sql: `SELECT COUNT(*) FROM ${q(f.table)} WHERE ${q(f.column)} = ${lit(f.value)}`,
                expected: f.count,
            };
        case 'category_count_period':
            return {
                description: `${f.table}.${f.column} = ${String(f.value)} on ${f.count} rows in ${f.key}`,
                sql: `SELECT COUNT(*) FROM ${q(f.table)} WHERE ${q(f.column)} = ${lit(f.value)} AND ${sqlPeriodExpr(q(f.byColumn), f.period)} = ${lit(f.key)}`,
                expected: f.count,
            };
        case 'fk_integrity':
            return {
                description: `${f.table}.${f.column} → ${f.parentTable}.${f.parentColumn} has no orphans`,
                sql: `SELECT COUNT(*) FROM ${q(f.table)} c LEFT JOIN ${q(f.parentTable)} p ON c.${q(f.column)} = p.${q(f.parentColumn)} WHERE c.${q(f.column)} IS NOT NULL AND p.${q(f.parentColumn)} IS NULL`,
                expected: 0,
            };
        case 'cardinality': {
            const cond = Number.isFinite(f.max) ? `NOT BETWEEN ${f.min} AND ${f.max}` : `< ${f.min}`;
            return {
                description: `every ${f.parentTable} has ${f.min}..${Number.isFinite(f.max) ? f.max : 'N'} ${f.childTable}`,
                sql: `SELECT COUNT(*) FROM ${q(f.parentTable)} p WHERE (SELECT COUNT(*) FROM ${q(f.childTable)} c WHERE c.${q(f.fkColumn)} = p.${q(f.parentId)}) ${cond}`,
                expected: 0,
            };
        }
        case 'rollup':
            return {
                description: `${f.parentTable}.${f.parentColumn} = SUM(${f.childTable}.${f.childColumn}) for every parent`,
                sql: `SELECT COUNT(*) FROM ${q(f.parentTable)} p WHERE ${scaled(`p.${q(f.parentColumn)}`, f.decimals)} <> (SELECT COALESCE(${scaled(`SUM(c.${q(f.childColumn)})`, f.decimals)}, 0) FROM ${q(f.childTable)} c WHERE c.${q(f.fkColumn)} = p.${q(f.parentId)})`,
                expected: 0,
            };
        case 'equality_via_parent':
            return {
                description: `${f.table}.${f.column} = ${f.parentTable}.${f.parentColumn} through ${f.fkColumn}`,
                sql: `SELECT COUNT(*) FROM ${q(f.table)} c JOIN ${q(f.parentTable)} p ON c.${q(f.fkColumn)} = p.${q(f.parentId)} WHERE ${scaled(`c.${q(f.column)}`, f.decimals)} <> ${scaled(`p.${q(f.parentColumn)}`, f.decimals)}`,
                expected: 0,
            };
        case 'product_equality':
            return {
                description: `${f.table}.${f.column} = ${f.factorA} × ${f.factorB}`,
                sql: `SELECT COUNT(*) FROM ${q(f.table)} WHERE ${scaled(q(f.column), f.decimals)} <> ${scaled(`${q(f.factorA)} * ${q(f.factorB)}`, f.decimals)}`,
                expected: 0,
            };
        case 'bounds': {
            const parts: string[] = [];
            if (f.min !== undefined) parts.push(`${q(f.column)} < ${f.min}`);
            if (f.max !== undefined) parts.push(`${q(f.column)} > ${f.max}`);
            return {
                description: `${f.table}.${f.column} within [${f.min ?? '-∞'}, ${f.max ?? '∞'}]`,
                sql: `SELECT COUNT(*) FROM ${q(f.table)} WHERE ${q(f.column)} IS NOT NULL AND (${parts.join(' OR ')})`,
                expected: 0,
            };
        }
        case 'allowed_values':
            return {
                description: `${f.table}.${f.column} ∈ {${f.values.join(', ')}}`,
                sql: `SELECT COUNT(*) FROM ${q(f.table)} WHERE ${q(f.column)} IS NOT NULL AND CAST(${q(f.column)} AS VARCHAR) NOT IN (${f.values.map(v => lit(v)).join(', ')})`,
                expected: 0,
            };
        case 'pattern':
            return {
                description: `every ${f.table}.${f.column} matches ${f.pattern}`,
                sql: `SELECT COUNT(*) FROM ${q(f.table)} WHERE ${q(f.column)} IS NOT NULL AND NOT regexp_matches(${q(f.column)}, ${lit(re2Pattern(f.pattern))})`,
                expected: 0,
            };
        case 'length': {
            const parts: string[] = [];
            if (f.min !== undefined) parts.push(`length(${q(f.column)}) < ${f.min}`);
            if (f.max !== undefined) parts.push(`length(${q(f.column)}) > ${f.max}`);
            return {
                description: `${f.table}.${f.column} is ${f.min !== undefined && f.max !== undefined ? `${f.min} to ${f.max}` : f.min !== undefined ? `at least ${f.min}` : `at most ${f.max}`} characters long`,
                sql: `SELECT COUNT(*) FROM ${q(f.table)} WHERE ${q(f.column)} IS NOT NULL AND (${parts.join(' OR ')})`,
                expected: 0,
            };
        }
        case 'check_digit':
            return { description: `every ${f.table}.${f.column} is a valid ${f.valueKind}, check digits included`, sql: checkDigitSql(f.table, f.column, f.valueKind), expected: 0 };
        case 'not_null':
            return { description: `${f.table}.${f.column} is never null`, sql: `SELECT COUNT(*) FROM ${q(f.table)} WHERE ${q(f.column)} IS NULL`, expected: 0 };
        case 'temporal_order':
            return {
                description: `${f.table}.${f.column} ≥ ${f.afterColumn}`,
                sql: `SELECT COUNT(*) FROM ${q(f.table)} WHERE ${q(f.column)} IS NOT NULL AND ${q(f.afterColumn)} IS NOT NULL AND ${q(f.column)} < ${q(f.afterColumn)}`,
                expected: 0,
            };
        case 'child_after_parent':
            return {
                description: `${f.childTable}.${f.childColumn} ≥ ${f.parentTable}.${f.parentColumn}`,
                sql: `SELECT COUNT(*) FROM ${q(f.childTable)} c JOIN ${q(f.parentTable)} p ON c.${q(f.fkColumn)} = p.${q(f.parentId)} WHERE c.${q(f.childColumn)} IS NOT NULL AND p.${q(f.parentColumn)} IS NOT NULL AND c.${q(f.childColumn)} < p.${q(f.parentColumn)}`,
                expected: 0,
            };
        case 'sql':
            return { description: f.description, sql: f.sql, expected: f.expected };
    }
}

/**
 * Facts → SQL questions. Each question carries the gold SQL and the expected
 * answer, both derived from declarations. Money-like sums are compared in
 * integer units (ROUND(SUM(x) * 10^decimals)) so exactness is exact.
 */
import type { Fact, Tier, Tolerance } from '../engine/facts.js';
import type { Period } from '../scenario/model.js';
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
    /** The fact as a plain question, for an evalpack; free-form facts (`sql`) have none. */
    ask?: Ask;
}

/**
 * A question in words whose answer is one value. `sql` and `answer` are given
 * where they differ from the certificate's (a sum asked as an amount rather
 * than in integer units); `within` is how far a numeric answer may stray.
 */
export interface Ask {
    question: string;
    sql?: string;
    answer?: number | string | boolean;
    within?: number;
}

/** The largest |observed − expected| a question accepts: 1e-9 unless it carries a tolerance. */
export function allowedDeviation(q: Pick<Question, 'expected' | 'tolerance'>): number {
    if (!q.tolerance || typeof q.expected !== 'number') return 1e-9;
    return Math.max(1e-9, q.tolerance.absolute ?? 0, (q.tolerance.relative ?? 0) * Math.abs(q.expected));
}

const scaled = (expr: string, decimals: number) => `CAST(ROUND((${expr}) * POWER(10, ${decimals})) AS BIGINT)`;

export function questionsFromFacts(facts: Fact[]): Question[] {
    return facts.map((f, i) => {
        const ask = askFor(f);
        return { ...questionFor(f), id: `Q${String(i + 1).padStart(4, '0')}`, kind: f.kind, tier: tierOf(f), source: f.source, ...(f.satisfies ? { satisfies: f.satisfies } : {}), ...(f.kind === 'sql' && f.tolerance ? { tolerance: f.tolerance } : {}), ...(ask ? { ask } : {}) };
    });
}

/** A column's name in words: `totalAmount_amount` → "total amount", `placedAt` → "placed at". */
export function words(name: string): string {
    const ws = name
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .split(/[\s_.]+/)
        .map(w => (/^[A-Z0-9]+$/.test(w) && w.length > 1 ? w : w.toLowerCase()))
        .filter(Boolean);
    return ws.filter((w, i) => w !== ws[i - 1]).join(' ');
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** A period key in words: `2025-03` → "in March 2025", `2025-Q1` → "in Q1 2025", `2025-W07` → "in ISO week 7 of 2025". */
export function during(key: string, period: Period): string {
    const [y, rest] = key.split('-');
    switch (period) {
        case 'month':
            return `in ${MONTHS[Number(rest) - 1]} ${y}`;
        case 'quarter':
            return `in ${rest} ${y}`;
        case 'week':
            return `in ISO week ${Number(rest.slice(1))} of ${y}`;
        case 'day':
            return `on ${key}`;
        case 'year':
            return `in ${key}`;
    }
}

const CHECKED_LABEL: Record<string, string> = { iban: 'IBAN', siren: 'SIREN', siret: 'SIRET', vat: 'VAT number', isbn: 'ISBN', ean: 'EAN barcode', card: 'card number' };

/** A sum asked as an amount: rounded to the curve's decimals, within half a unit of the last one. */
function amount(sql: string, units: number, decimals: number): Pick<Ask, 'sql' | 'answer' | 'within'> {
    return { sql, answer: units / 10 ** decimals, within: 0.5 / 10 ** decimals };
}

const rounding = (d: number) => (d === 0 ? 'rounded to a whole number' : `rounded to ${d} decimal${d > 1 ? 's' : ''}`);
const valueText = (v: string | boolean) => (typeof v === 'boolean' ? `set to ${v}` : `'${v}'`);

function askFor(f: Fact): Ask | undefined {
    const recs = (t: string) => `${t} records`;
    switch (f.kind) {
        case 'row_count':
            return { question: `How many ${recs(f.table)} are there?` };
        case 'category_count':
            return { question: `How many ${recs(f.table)} have ${words(f.column)} ${valueText(f.value)}?` };
        case 'category_count_period':
            return { question: `How many ${recs(f.table)} have ${words(f.column)} ${valueText(f.value)} and a ${words(f.byColumn)} ${during(f.key, f.period)}?` };
        case 'curve_total':
            return { question: `What is the total ${words(f.column)} over all ${recs(f.table)}, ${rounding(f.decimals)}?`, ...amount(`SELECT ROUND(COALESCE(SUM(${q(f.column)}), 0), ${f.decimals}) FROM ${q(f.table)}`, f.units, f.decimals) };
        case 'curve_period':
            return {
                question: `What is the total ${words(f.column)} of the ${recs(f.table)} with a ${words(f.byColumn)} ${during(f.key, f.period)}, ${rounding(f.decimals)}?`,
                ...amount(`SELECT ROUND(COALESCE(SUM(${q(f.column)}), 0), ${f.decimals}) FROM ${q(f.table)} WHERE ${sqlPeriodExpr(q(f.byColumn), f.period)} = ${lit(f.key)}`, f.units, f.decimals),
            };
        case 'fk_integrity':
            return { question: `How many ${recs(f.table)} have a ${words(f.column)} that matches no ${f.parentTable} ${words(f.parentColumn)}?` };
        case 'cardinality': {
            const bounded = Number.isFinite(f.max);
            if (f.min === 0 && !bounded) return undefined;
            const range = f.min === 0 ? `more than ${f.max}` : bounded ? `fewer than ${f.min} or more than ${f.max}` : `fewer than ${f.min}`;
            return { question: `How many ${recs(f.parentTable)} have ${range} ${recs(f.childTable)}?` };
        }
        case 'rollup':
            return { question: `How many ${recs(f.parentTable)} have a ${words(f.parentColumn)} different from the sum of the ${words(f.childColumn)} of their ${recs(f.childTable)}?` };
        case 'equality_via_parent':
            return { question: `How many ${recs(f.table)} have a ${words(f.column)} different from the ${words(f.parentColumn)} of their ${f.parentTable}?` };
        case 'product_equality':
            return { question: `How many ${recs(f.table)} have a ${words(f.column)} different from ${words(f.factorA)} times ${words(f.factorB)}?` };
        case 'bounds': {
            const out = [f.min !== undefined ? `below ${f.min}` : '', f.max !== undefined ? `above ${f.max}` : ''].filter(Boolean).join(' or ');
            return { question: `How many ${recs(f.table)} have a ${words(f.column)} ${out}?` };
        }
        case 'allowed_values':
            return { question: `How many ${recs(f.table)} have a ${words(f.column)} other than ${f.values.map(v => `'${v}'`).join(', ')}?` };
        case 'not_null':
            return { question: `How many ${recs(f.table)} have no ${words(f.column)}?` };
        case 'temporal_order':
            return { question: `How many ${recs(f.table)} have a ${words(f.column)} earlier than their ${words(f.afterColumn)}?` };
        case 'child_after_parent':
            return { question: `How many ${recs(f.childTable)} have a ${words(f.childColumn)} earlier than the ${words(f.parentColumn)} of their ${f.parentTable}?` };
        case 'pattern':
            return { question: `How many ${recs(f.table)} have a ${words(f.column)} that does not match the regular expression ${f.pattern}?` };
        case 'length': {
            const out = [f.min !== undefined ? `shorter than ${f.min}` : '', f.max !== undefined ? `longer than ${f.max}` : ''].filter(Boolean).join(' or ');
            return { question: `How many ${recs(f.table)} have a ${words(f.column)} ${out} characters?` };
        }
        case 'check_digit':
            return { question: `How many ${recs(f.table)} have a ${words(f.column)} that is not a valid ${CHECKED_LABEL[f.valueKind] ?? f.valueKind}, check digits included?` };
        case 'sql':
            return undefined;
    }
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

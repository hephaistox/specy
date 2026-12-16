/**
 * Facts are the answer key. Each one is written from a declaration (scenario
 * outcome, domain cardinality, invariant, machine) before or while rows are
 * generated, never measured from the data. The verifier turns every fact into a
 * SQL question and runs it on an engine that shares no code with the generator.
 */
import type { Period } from '../scenario/model.js';
import type { CheckedKind } from '../verify/checksql.js';

/**
 * hard: a declaration the data must satisfy; it gates the certificate.
 * advisory: a declaration the data may break by design (alert-level invariants, inferred keys); reported.
 * plausibility: how the data looks, against an expectation with a tolerance; reported, never gating.
 */
export type Tier = 'hard' | 'advisory' | 'plausibility';

/** How far an observed answer may stray from the expected one (plausibility questions only). */
export interface Tolerance {
    absolute?: number;
    relative?: number;
}

/** Requirement ids an outcome carries travel with its facts into the certificate. */
export interface Traceable {
    satisfies?: string[];
}

export type Fact = FactCore & Traceable;

type FactCore =
    | { kind: 'row_count'; table: string; count: number; source: string }
    | { kind: 'curve_period'; table: string; column: string; byColumn: string; period: Period; key: string; units: number; decimals: number; source: string }
    | { kind: 'curve_total'; table: string; column: string; units: number; decimals: number; source: string }
    | { kind: 'category_count'; table: string; column: string; value: string | boolean; count: number; source: string }
    | { kind: 'category_count_period'; table: string; column: string; value: string | boolean; byColumn: string; period: Period; key: string; count: number; source: string }
    | { kind: 'fk_integrity'; table: string; column: string; parentTable: string; parentColumn: string; tier: Tier; source: string }
    | { kind: 'cardinality'; parentTable: string; parentId: string; childTable: string; fkColumn: string; min: number; max: number; source: string }
    | { kind: 'rollup'; parentTable: string; parentId: string; parentColumn: string; childTable: string; fkColumn: string; childColumn: string; decimals: number; source: string }
    | { kind: 'equality_via_parent'; table: string; column: string; fkColumn: string; parentTable: string; parentId: string; parentColumn: string; decimals: number; source: string }
    | { kind: 'product_equality'; table: string; column: string; factorA: string; factorB: string; decimals: number; source: string }
    | { kind: 'bounds'; table: string; column: string; min?: number; max?: number; tier: Tier; source: string }
    | { kind: 'allowed_values'; table: string; column: string; values: string[]; source: string }
    | { kind: 'not_null'; table: string; column: string; source: string }
    | { kind: 'pattern'; table: string; column: string; pattern: string; source: string }
    | { kind: 'length'; table: string; column: string; min?: number; max?: number; source: string }
    | { kind: 'check_digit'; table: string; column: string; valueKind: CheckedKind; source: string }
    | { kind: 'temporal_order'; table: string; column: string; afterColumn: string; source: string }
    | { kind: 'child_after_parent'; childTable: string; childColumn: string; fkColumn: string; parentTable: string; parentId: string; parentColumn: string; source: string }
    | { kind: 'sql'; description: string; sql: string; expected: number | string | boolean; tier: Tier; source: string; tolerance?: Tolerance };

/** Every kind of fact, so the output schema's list of question kinds can be checked against it. */
export const FACT_KINDS = [
    'row_count',
    'curve_period',
    'curve_total',
    'category_count',
    'category_count_period',
    'fk_integrity',
    'cardinality',
    'rollup',
    'equality_via_parent',
    'product_equality',
    'bounds',
    'allowed_values',
    'not_null',
    'pattern',
    'length',
    'check_digit',
    'temporal_order',
    'child_after_parent',
    'sql',
] as const satisfies readonly Fact['kind'][];

// a kind added to Fact and not to FACT_KINDS fails to compile here
const everyKind: Record<Exclude<Fact['kind'], (typeof FACT_KINDS)[number]>, never> = {};
void everyKind;

export function tierOf(f: Fact): Tier {
    return 'tier' in f ? f.tier : 'hard';
}

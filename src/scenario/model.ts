/**
 * The scenario sidecar: what the data must *add up to*.
 *
 * A `.domain` model says what exists and which rules hold. It never says how
 * many orders there are, how revenue moves month to month, or what share pays
 * by card. Those are outcomes, declared here, referencing domain elements by
 * dot-path. The vocabulary deliberately avoids the word "aggregate", which the
 * domain language reserves for the DDD construct.
 */

export type Period = 'day' | 'week' | 'month' | 'quarter' | 'year';

export interface Scenario {
    name?: string;
    description?: string;
    /** Seed for every anchored stream. Same seed and same spec give the same bytes. */
    seed?: string | number;
    /** Time window that clocks fall in (ISO dates, inclusive from, exclusive to). */
    horizon?: { from: string; to: string };
    /** Observation instant of the snapshot tables. Defaults to `horizon.to`. */
    asOf?: string;
    populations: Population[];
    outcomes?: Outcome[];
    givens?: Given[];
    options?: Options;
}

export interface PopulationBase {
    entity: string;
    /** The date/datetime field that places a row in time. Inferred from the start transition when omitted. */
    clock?: string;
    description?: string;
}

/** A fixed number of rows. */
export interface CountPopulation extends PopulationBase {
    count: number;
}

/** Rows per parent row: exactly k, or k drawn in [min, max]. */
export interface PerPopulation extends PopulationBase {
    per: string;
    exactly?: number;
    min?: number;
    max?: number;
}

export type Population = CountPopulation | PerPopulation;

export function isPer(p: Population): p is PerPopulation {
    return typeof (p as PerPopulation).per === 'string';
}

/** SUM(measure) per period of `by` equals the declared value, exactly, in cents. */
export interface CurveOutcome {
    kind: 'curve';
    name?: string;
    measure: string;
    by: string;
    period: Period;
    values: Record<string, number>;
    /** Row counts per period. Derived proportionally to the values when omitted. */
    counts?: Record<string, number>;
    /** Dirichlet concentration: lower is more skewed. Defaults to options.alpha or 2. */
    alpha?: number;
}

/** SUM(measure) over the whole population equals the declared value. */
export interface TotalOutcome {
    kind: 'total';
    name?: string;
    measure: string;
    value: number;
    alpha?: number;
}

/** Fraction of rows per category of an enum or boolean dimension. Counts are made exact. */
export interface ShareOutcome {
    kind: 'share';
    name?: string;
    dimension: string;
    values: Record<string, number>;
}

/** Fraction of rows whose state-machine walk ends in each state. Counts are made exact. */
export interface MixOutcome {
    kind: 'mix';
    name?: string;
    /** `Entity` (first machine) or `Entity.MachineName`. */
    machine: string;
    values: Record<string, number>;
}

/** Fraction of rows satisfying `path = literal` or a boolean path, overall or per period. */
export interface RateOutcome {
    kind: 'rate';
    name?: string;
    predicate: string;
    by?: string;
    period?: Period;
    values: number | Record<string, number>;
}

/** A parent total equals the sum of a child measure: `Order.totalAmount.amount` = Σ `OrderLine.total.amount`. */
export interface RollupOutcome {
    kind: 'rollup';
    name?: string;
    total: string;
    parts: string;
}

export type Outcome = CurveOutcome | TotalOutcome | ShareOutcome | MixOutcome | RateOutcome | RollupOutcome;

/** Reference data supplied rather than generated: enum-like value sets, catalogues, master data. */
export interface Given {
    entity: string;
    rows?: Record<string, unknown>[];
    /** Resolved by the CLI (Node). The browser passes `rows`. */
    csv?: string;
    json?: string;
    description?: string;
}

export interface Options {
    /** Default Dirichlet concentration for exact splits. */
    alpha?: number;
    /** Decimal places for money-like measures (units are 10^decimals). */
    decimals?: number;
    /** Mean dwell per transition, keyed `from->to`, e.g. "PT2H", "3d", "45min". */
    dwell?: Record<string, string>;
    /** Mean dwell when `dwell` has no entry for a transition. Default "1d". */
    defaultDwell?: string;
    /** Probability an optional field is left null when nothing else decides it. Default 0.2. */
    nullRate?: number;
}

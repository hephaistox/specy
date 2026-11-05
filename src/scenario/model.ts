/**
 * The scenario sidecar: what the data must *add up to*.
 *
 * A `.domain` model says what exists and which rules hold. It never says how
 * many orders there are, how revenue moves month to month, or what share pays
 * by card. Those are outcomes, declared here, referencing domain elements by
 * dot-path. The vocabulary deliberately avoids the word "aggregate", which the
 * domain language reserves for the DDD construct.
 */

import type { VocabularyPack } from '../vocab/index.js';

export type Period = 'day' | 'week' | 'month' | 'quarter' | 'year';

export interface Scenario {
    /** The JSON Schema of the document: https://specy.ai/schemas/synth-scenario/1.json (format version 1). */
    $schema?: string;
    /** Written by `specy-synth parse`; absent when the scenario was written as JSON by hand. */
    parser?: { name: string; version: string };
    name?: string;
    description?: string;
    /** The `.domain` the scenario was written against, relative to the scenario file (`domain-source`). */
    domain?: string;
    /** The `.sysreq` the `satisfies` ids come from (`requirements-source`). */
    requirementsSource?: string;
    /** Requirement ids the scenario as a whole evidences. */
    satisfies?: string[];
    /** Seed for every anchored stream. Same seed and same spec give the same bytes. */
    seed?: string | number;
    /** Time window that clocks fall in (ISO dates, inclusive from, exclusive to). */
    horizon?: { from: string; to: string };
    /** Observation instant of the snapshot tables. Defaults to `horizon.to`. */
    asOf?: string;
    populations: Population[];
    outcomes?: Outcome[];
    givens?: Given[];
    vocabulary?: VocabularyDecl;
    distributions?: Distribution[];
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
    /**
     * The rows' clocks fall in [since, horizon end) instead of the horizon: rows that
     * existed before the window (customers who signed up years ago). A date.
     */
    since?: string;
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

/** What every outcome may carry besides its figure: a name for the certificate, prose, requirement ids. */
export interface OutcomeBase {
    name?: string;
    description?: string;
    /** Requirement ids the outcome evidences; copied onto its facts and the certificate's questions. */
    satisfies?: string[];
}

/** SUM(measure) per period of `by` equals the declared value exactly, in the measure's own unit (180000 is 180 000.00 of a decimal amount). */
export interface CurveOutcome extends OutcomeBase {
    kind: 'curve';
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
export interface TotalOutcome extends OutcomeBase {
    kind: 'total';
    measure: string;
    value: number;
    alpha?: number;
}

/**
 * Fraction of rows per category of an enum or boolean dimension. Counts are made exact.
 * With `given`, one split per value of another column of the same rows (the state, or a
 * column another share sets): `values` maps each of its values to a split.
 */
export interface ShareOutcome extends OutcomeBase {
    kind: 'share';
    dimension: string;
    given?: string;
    values: Record<string, number> | Record<string, Record<string, number>>;
}

/** Fraction of rows whose state-machine walk ends in each state. Counts are made exact. */
export interface MixOutcome extends OutcomeBase {
    kind: 'mix';
    /** `Entity` (first machine) or `Entity.MachineName`. */
    machine: string;
    values: Record<string, number>;
}

/**
 * Fraction of rows satisfying a predicate over enum and boolean columns of one entity:
 * `Order.channel = web`, `Order.express`, combined with `and`, `or`, `not`, `!=` and
 * parentheses. Overall or per period.
 */
export interface RateOutcome extends OutcomeBase {
    kind: 'rate';
    predicate: string;
    by?: string;
    period?: Period;
    values: number | Record<string, number>;
}

/** A parent total equals the sum of a child measure: `Order.totalAmount.amount` = Σ `OrderLine.total.amount`. */
export interface RollupOutcome extends OutcomeBase {
    kind: 'rollup';
    total: string;
    parts: string;
}

export type Outcome = CurveOutcome | TotalOutcome | ShareOutcome | MixOutcome | RateOutcome | RollupOutcome;

/**
 * Reference data supplied rather than generated: catalogues, master data, the
 * instances of an `enum X of ValueType`. The rows may supply only some columns:
 * synthy generates the others (the identity, a clock, a default), as for its own rows.
 */
export interface Given {
    /** A row source of the domain, or an enum of a value type. */
    entity: string;
    rows?: Record<string, unknown>[];
    /** Resolved by the CLI (Node). The browser passes `rows`. */
    csv?: string;
    json?: string;
    /**
     * Where a domain path takes its values from: `{ "price.amount": "price_eur" }`.
     * Paths it does not name match a file column spelled like the path (`price.amount`)
     * or like the table column (`price_amount`).
     */
    columns?: Record<string, string>;
    description?: string;
}

/** The file a given's rows were read from (set by the CLI, which replaces `csv`/`json` with `rows`), for messages. */
export const givenOrigin = new WeakMap<Given, string>();

/** Where text columns take their words: a locale pack, a pack file, word lists for single fields. */
export interface VocabularyDecl {
    /** A built-in pack: intl (the default), en-US, en-GB, fr-FR, de-DE, es-ES, it-IT, nl-NL, or a language alone (fr). */
    locale?: string;
    /** A pack document, or (before the CLI reads it) the file that holds one, relative to the scenario. */
    pack?: string | VocabularyPack;
    /** Words for one text field each. */
    words?: WordList[];
    /** Generative grammars for one text field each: `Book.title grammar "titles.json" by Book.genre`. */
    grammars?: Grammar[];
    /** The kind of value a value type or a field holds: `Iban as iban`. */
    bindings?: Binding[];
}

/**
 * A generative grammar for one text field, in the Tracery style: symbols that
 * expand to one of their rules, each rule a text where `#symbol#` names another
 * symbol (`#noun.capitalize#` applies a modifier). The engine expands `origin`
 * from the value's own forked stream; with `by`, the row's value of that field
 * names the start symbol instead (`fantasy`, `scifi`), `origin` when the grammar
 * has no symbol of that name. A language model may write the grammar once; it
 * never writes a row.
 */
export interface Grammar {
    /** `Entity.field`, or a text field inside a value type. */
    field: string;
    /** A JSON file next to the scenario: an object of symbol → list of rules. */
    file?: string;
    /** The rules themselves (the CLI reads `file` into them). */
    rules?: Record<string, string[]>;
    /** An enum, boolean or text field of the same entity (or its `per` parent) whose value names the start symbol. */
    by?: string;
    description?: string;
}

/** The values one text field draws from: a file (one per line, or a JSON list) or the list itself. */
export interface WordList {
    /** `Entity.field`, or a text field inside a value type: `Customer.shippingAddress.city`. */
    field: string;
    file?: string;
    values?: string[];
    description?: string;
}

/**
 * A value type or a field realised by a kind of typed value (src/kinds): `Iban as iban`,
 * `Customer.contact as phone`. Without one, the value type's or the field's name chooses
 * the kind, and its pattern constrains it.
 */
export interface Binding {
    /** A value type (`Iban`), one of its fields (`Iban.value`), or a path from an entity (`Customer.email`). */
    target: string;
    /** email, phone, url, slug, postcode, iban, bic, siren, siret, vat, isbn, ean, card, color, ip, plate, percentage, money, or text (no kind). */
    kind: string;
    description?: string;
}

export type Shape = 'uniform' | 'lognormal' | 'zipf' | 'among' | 'from';

/**
 * The rows a rule applies to: a field of the same entity, of its `per` parent, or
 * of the row one declared reference reaches (`Order.customer.status`), equal to a
 * value (an enum member, a text, a whole number, a boolean). The field is generated
 * before the one the rule shapes; the planner orders them, and draws a field that
 * reads through a reference after the references are chosen.
 */
export interface Condition {
    field: string;
    value: string | number | boolean;
}

/** The values an `among` shape draws from: equally likely (a list), or weighted (value → fraction, summing to 1). */
export type AmongValues = (string | number | boolean)[] | Record<string, number>;

/**
 * How one field's values spread: advisory, never a fact. An outcome that fixes the
 * column's sum keeps its sum, and the shape only decides how it is split. With
 * `when`, the shape holds on the rows the condition selects, and the rule without
 * `when` (if any) on the others: a field's rules are its conditional distribution,
 * one conditioning field per rule. The `from` shape copies the field from the row
 * one declared reference reaches (`Order.shippingAddress from Order.customer.shippingAddress`).
 */
export interface Distribution {
    /** A numeric, date or enum field, a word-listed text field, or a reference (`Order.customer`). */
    field: string;
    shape: Shape;
    /** lognormal: the middle value. */
    median?: number;
    /** lognormal: the spread of log values; 0.25 is tight, 1.5 is wide. */
    sigma?: number;
    /** zipf: how fast popularity falls with rank; 1 is the classic law. */
    exponent?: number;
    /** from: the path copied, through one declared reference of the field's entity, to a field of the same type. */
    source?: string;
    /** among: the values the field draws from (enum members, texts, numbers, booleans). */
    values?: AmongValues;
    /** The rows the rule applies to; absent, the rule is the field's default. */
    when?: Condition;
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
    /** Longest delay between an event and the command a reaction issues in response, e.g. "30s". Default 1 minute. */
    reactionLatency?: string;
    /** Commands to generate per precondition that must be rejected (negative fixtures). Default 3; 0 for none. */
    rejections?: number;
}

/**
 * The scenario loader: the structural half of what makes a scenario document
 * valid, whichever encoding it arrived in (`.synth` through specy-synth, JSON,
 * YAML). The other half, whether names resolve in the domain and the figures
 * can all hold, is `check`.
 *
 * The document is the one the JSON Schema describes
 * (schema/synth-scenario.schema.json, owned by metamodels): every key known,
 * every form one that `.synth` can write back, so conversion between the three
 * encodings is lossless. A key the schema does not know is refused by name, as
 * the schema refuses it in an editor. test/schema.test.ts pins the two together.
 */
import { parsePredicate } from './predicate.js';
import type { AmongValues, Binding, Condition, Copy, Distribution, Given, Pin, Grammar, Infer, Options, Outcome, Period, Population, Scenario, VocabularyDecl, WordList } from './model.js';

/** The format version of the scenario document synthy reads (schema/synth-scenario.schema.json). */
export const SCENARIO_SCHEMA_MAJOR = 1;
export const SCENARIO_SCHEMA_ID = 'https://specy.ai/schemas/synth-scenario/1.json';

/**
 * The major version a `$schema` names: 1 for …/synth-scenario/1.json; 1 too for a
 * local copy of the schema (…/synth-scenario.schema.json); 0 for anything that is
 * not the scenario schema; undefined when there is no $schema.
 */
export function scenarioSchemaMajor($schema: string | undefined): number | undefined {
    if ($schema === undefined) return undefined;
    const m = /synth-scenario\/(\d+)\.json$/.exec($schema);
    if (m) return Number(m[1]);
    return /synth-scenario\.schema\.json$/.test($schema) ? SCENARIO_SCHEMA_MAJOR : 0;
}

/** The conflict code of a malformed scenario document. */
export const SCENARIO_FORMAT_CODE = 'SYN-E022';

export class ScenarioFormatError extends Error {
    readonly code = SCENARIO_FORMAT_CODE;
    constructor(readonly problems: string[]) {
        super(`Scenario is malformed:\n  - ${problems.join('\n  - ')}`);
        this.name = 'ScenarioFormatError';
    }
}

const PERIODS: Period[] = ['day', 'week', 'month', 'quarter', 'year'];
const KINDS = ['curve', 'total', 'share', 'mix', 'rate', 'rollup'] as const;

const TOP_KEYS = ['$schema', 'parser', 'name', 'description', 'domain', 'requirementsSource', 'satisfies', 'seed', 'horizon', 'asOf', 'populations', 'outcomes', 'givens', 'pins', 'copies', 'vocabulary', 'distributions', 'options'];
const PIN_KEYS = ['key', 'entity', 'context', 'copyOf', 'id', 'in', 'label', 'description', 'values', 'links', 'history', 'notes'];
const COPY_KEYS = ['target', 'source', 'where', 'refresh', 'after', 'description', 'fields'];
const COPY_FIELD_KEYS = ['field', 'from', 'drift'];
const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const POPULATION_KEYS = ['entity', 'count', 'per', 'exactly', 'min', 'max', 'since', 'clock', 'description'];
const OUTCOME_KEYS: Record<(typeof KINDS)[number], string[]> = {
    curve: ['kind', 'name', 'measure', 'by', 'period', 'alpha', 'values', 'counts', 'description', 'satisfies'],
    total: ['kind', 'name', 'measure', 'value', 'alpha', 'description', 'satisfies'],
    share: ['kind', 'name', 'dimension', 'given', 'values', 'description', 'satisfies'],
    mix: ['kind', 'name', 'machine', 'values', 'description', 'satisfies'],
    rate: ['kind', 'name', 'predicate', 'by', 'period', 'values', 'description', 'satisfies'],
    rollup: ['kind', 'name', 'total', 'parts', 'description', 'satisfies'],
};
const GIVEN_KEYS = ['entity', 'rows', 'csv', 'json', 'columns', 'description'];
const VOCABULARY_KEYS = ['locale', 'pack', 'words', 'grammars', 'bindings', 'infers'];
const INFER_KEYS = ['field', 'prompt', 'shape', 'count', 'limit', 'description'];
const BINDING_KEYS = ['target', 'kind', 'description'];
const WORD_LIST_KEYS = ['field', 'file', 'values', 'description'];
const GRAMMAR_KEYS = ['field', 'file', 'rules', 'by', 'description'];
const DISTRIBUTION_KEYS = ['field', 'when', 'shape', 'median', 'sigma', 'exponent', 'source', 'values', 'description'];
const CONDITION_KEYS = ['field', 'value'];
const SHAPES = ['uniform', 'lognormal', 'zipf', 'among', 'from'];
/** A path relative to an entity, as `.synth` writes it: `name`, `price.amount`. */
const RELATIVE_PATH = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
/** A path from a row source: `Product.name`, `Customer.shippingAddress.city`. */
const FIELD_PATH = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)+$/;
/** A binding's target: a value type alone, or a path from a value type or an entity. */
const TARGET_PATH = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
/** A locale as `.synth` writes it: an identifier (`fr`) or a quoted tag (`"fr-FR"`). */
const LOCALE = /^[A-Za-z][A-Za-z0-9_-]*$/;
const OPTION_KEYS = ['alpha', 'decimals', 'nullRate', 'defaultDwell', 'dwell', 'reactionLatency', 'rejections', 'recurringEvents'];

/** Scenario and outcome names: `.synth` writes them as identifiers. */
export const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Requirement ids as `.sysreq` and `.synth` write them: REQ-ORD-001. */
export const REQUIREMENT_ID = /^REQ-[A-Z][A-Z0-9]*(-[A-Z][A-Z0-9]*)*-\d{3}$/;
/** An ISO date or date-time; without an offset, UTC. */
export const INSTANT = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;
const PERCENT = /^(\d+(?:\.\d+)?)%$/;
/** `.synth` writes a dwell as `draft --> confirmed : 4h`; the document keys it `draft->confirmed`. */
export const DWELL_KEY = /^\s*[A-Za-z_][A-Za-z0-9_]*\s*->\s*[A-Za-z_][A-Za-z0-9_]*\s*$/;

/** Milliseconds of an ISO date or date-time (UTC when no offset is written), or undefined. */
export function instantMs(text: string | undefined): number | undefined {
    if (typeof text !== 'string') return undefined;
    const t = text.trim();
    if (!INSTANT.test(t)) return undefined;
    const iso = t.length === 10 ? `${t}T00:00:00Z` : /Z|[+-]\d{2}:\d{2}$/.test(t) ? t : `${t}Z`;
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) return undefined;
    // Date.parse rolls 2025-02-30 over to March: refuse what is not a calendar date
    const [y, m, d] = t.slice(0, 10).split('-').map(Number);
    const day = new Date(Date.UTC(y, m - 1, d));
    return day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d ? ms : undefined;
}

/** Structural validation and normalisation (percentages become fractions). Semantic checks against the domain live in `check`. */
export function parseScenario(input: unknown): Scenario {
    const problems: string[] = [];
    const fail = (p: string) => void problems.push(p);
    if (!isObject(input)) throw new ScenarioFormatError(['a scenario is an object with populations, outcomes, givens and options']);
    const s = input;
    unknownKeys(s, TOP_KEYS, 'scenario', fail);

    const optString = (v: unknown, where: string, nonEmpty = false) => {
        if (v !== undefined && (typeof v !== 'string' || (nonEmpty && v.trim() === ''))) fail(`${where}: ${nonEmpty ? 'a non-empty string' : 'a string'}`);
    };
    const optIdentifier = (v: unknown, where: string) => {
        if (v !== undefined && (typeof v !== 'string' || !IDENTIFIER.test(v))) fail(`${where}: an identifier (letters, digits, _), as .synth writes it; got ${JSON.stringify(v)}`);
    };
    const idList = (v: unknown, where: string) => {
        if (v === undefined) return;
        if (!Array.isArray(v)) return fail(`${where}.satisfies: an array of requirement ids`);
        v.forEach((id, i) => {
            if (typeof id !== 'string' || !REQUIREMENT_ID.test(id)) fail(`${where}.satisfies[${i}]: a requirement id such as REQ-ORD-001; got ${JSON.stringify(id)}`);
        });
    };
    const nonNegInt = (v: unknown, where: string) => {
        if (v !== undefined && !(Number.isInteger(v) && (v as number) >= 0)) fail(`${where}: a non-negative integer`);
    };
    const finiteNumber = (v: unknown, where: string) => {
        if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v))) fail(`${where}: a number`);
    };

    // --- header ----------------------------------------------------------------
    optString(s.$schema, '$schema');
    if (s.parser !== undefined) {
        if (!isObject(s.parser) || typeof s.parser.name !== 'string' || typeof s.parser.version !== 'string') fail('parser: { name, version } strings (written by specy-synth)');
        else unknownKeys(s.parser, ['name', 'version'], 'parser', fail);
    }
    optIdentifier(s.name, 'name');
    optString(s.description, 'description');
    optString(s.domain, 'domain', true);
    optString(s.requirementsSource, 'requirementsSource', true);
    idList(s.satisfies, 'scenario');
    if (s.seed !== undefined && typeof s.seed !== 'string' && !(typeof s.seed === 'number' && Number.isFinite(s.seed))) fail('seed: a number or a string');
    if (s.horizon !== undefined) {
        const h = s.horizon;
        if (!isObject(h) || h.from === undefined || h.to === undefined) fail('horizon: { from, to }, ISO dates');
        else {
            unknownKeys(h, ['from', 'to'], 'horizon', fail);
            const from = instantMs(h.from as string);
            const to = instantMs(h.to as string);
            if (from === undefined) fail(`horizon.from: an ISO date such as 2025-01-01 or a date-time; got ${JSON.stringify(h.from)}`);
            if (to === undefined) fail(`horizon.to: an ISO date such as 2025-07-01 or a date-time; got ${JSON.stringify(h.to)}`);
            if (from !== undefined && to !== undefined && from >= to) fail('horizon: from must precede to');
        }
    }
    if (s.asOf !== undefined && instantMs(s.asOf as string) === undefined) fail(`asOf: an ISO date or date-time such as 2025-07-01T00:00:00Z; got ${JSON.stringify(s.asOf)}`);

    // --- populations -----------------------------------------------------------
    const populations: Population[] = [];
    if (!Array.isArray(s.populations)) fail('populations: an array (it may be empty)');
    else s.populations.forEach((p, i) => {
        const at = `populations[${i}]`;
        if (!isObject(p)) return fail(`${at}: an object such as { entity, count }`);
        const label = `${at}${typeof p.entity === 'string' ? ` (${p.entity})` : ''}`;
        unknownKeys(p, POPULATION_KEYS, label, fail);
        if (typeof p.entity !== 'string' || p.entity === '') fail(`${at}.entity: required, the entity name`);
        const hasCount = p.count !== undefined;
        const hasPer = p.per !== undefined;
        if (!hasCount && !hasPer) fail(`${label}: needs either count or per`);
        if (hasCount && hasPer) fail(`${label}: count and per are exclusive`);
        nonNegInt(p.count, `${at}.count`);
        if (hasPer && (typeof p.per !== 'string' || p.per === '')) fail(`${at}.per: the parent entity name`);
        for (const k of ['exactly', 'min', 'max'] as const) nonNegInt(p[k], `${at}.${k}`);
        if (hasCount && (p.exactly !== undefined || p.min !== undefined || p.max !== undefined)) fail(`${label}: exactly, min and max go with per, not count`);
        if (hasPer && !hasCount) {
            const range = p.min !== undefined || p.max !== undefined;
            if (p.exactly !== undefined && range) fail(`${label}: per takes exactly, or min and max, not both`);
            else if (p.exactly === undefined && (p.min === undefined || p.max === undefined)) fail(`${label}: per needs exactly, or min and max (per Order exactly 1, per Order 1..5)`);
            else if (typeof p.min === 'number' && typeof p.max === 'number' && p.min > p.max) fail(`${label}: min exceeds max`);
        }
        if (p.since !== undefined) {
            if (typeof p.since !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(p.since) || instantMs(p.since) === undefined) fail(`${at}.since: a date (YYYY-MM-DD), as .synth writes it`);
            if (hasPer) fail(`${label}: since goes with count; rows per a parent follow the parent's clock`);
        }
        optIdentifier(p.clock, `${at}.clock`);
        optString(p.description, `${at}.description`);
        populations.push(pick(p, POPULATION_KEYS) as unknown as Population);
    });

    // --- outcomes --------------------------------------------------------------
    const outcomes: Outcome[] = [];
    if (s.outcomes !== undefined && !Array.isArray(s.outcomes)) fail('outcomes: an array');
    else (s.outcomes as unknown[] | undefined)?.forEach((oc, i) => {
        const at = `outcomes[${i}]`;
        if (!isObject(oc)) return fail(`${at}: an object with a kind`);
        const kind = oc.kind as (typeof KINDS)[number];
        if (typeof kind !== 'string' || !KINDS.includes(kind)) return fail(`${at}.kind: one of ${KINDS.join(', ')}${typeof kind === 'string' ? suggestion(kind, [...KINDS]) : ''}`);
        const where = `${at} (${kind})`;
        unknownKeys(oc, OUTCOME_KEYS[kind], where, fail);
        optIdentifier(oc.name, `${where}.name`);
        optString(oc.description, `${where}.description`);
        idList(oc.satisfies, where);
        const out = pick(oc, OUTCOME_KEYS[kind]);
        const need = (k: string, t: 'string' | 'number' | 'object') => {
            const v = oc[k];
            if (t === 'object' ? !isObject(v) : typeof v !== t || (t === 'string' && v === '') || (t === 'number' && !Number.isFinite(v))) {
                fail(`${where}.${k}: required ${t === 'object' ? 'map' : t}`);
                return false;
            }
            return true;
        };
        const numbers = (k: string, integer = false) => {
            const v = oc[k];
            if (!isObject(v)) return;
            for (const [key, val] of Object.entries(v)) {
                if (typeof val !== 'number' || !Number.isFinite(val)) fail(`${where}.${k}["${key}"]: a number`);
                else if (integer && !(Number.isInteger(val) && val >= 0)) fail(`${where}.${k}["${key}"]: a non-negative integer (rows)`);
            }
        };
        const fractions = (k: string) => {
            const v = oc[k];
            if (!isObject(v)) return;
            out[k] = Object.fromEntries(Object.entries(v).map(([key, val]) => [key, fraction(val, `${where}.${k}["${key}"]`, fail)]));
        };
        const period = () => {
            if (oc.period !== undefined && !PERIODS.includes(oc.period as Period)) fail(`${where}.period: one of ${PERIODS.join(', ')}`);
        };
        switch (kind) {
            case 'curve':
                need('measure', 'string');
                need('by', 'string');
                if (!PERIODS.includes(oc.period as Period)) fail(`${where}.period: one of ${PERIODS.join(', ')}`);
                if (need('values', 'object')) numbers('values');
                if (oc.counts !== undefined && need('counts', 'object')) numbers('counts', true);
                finiteNumber(oc.alpha, `${where}.alpha`);
                break;
            case 'total':
                need('measure', 'string');
                need('value', 'number');
                finiteNumber(oc.alpha, `${where}.alpha`);
                break;
            case 'share':
                need('dimension', 'string');
                if (oc.given !== undefined) {
                    optString(oc.given, `${where}.given`, true);
                    if (need('values', 'object')) {
                        out.values = Object.fromEntries(Object.entries(oc.values as Record<string, unknown>).map(([group, split]) => {
                            if (!isObject(split)) {
                                fail(`${where}.values["${group}"]: with "given", each value of ${String(oc.given)} maps to a split of ${String(oc.dimension)}`);
                                return [group, {}];
                            }
                            return [group, Object.fromEntries(Object.entries(split).map(([key, val]) => [key, fraction(val, `${where}.values["${group}"]["${key}"]`, fail)]))];
                        }));
                    }
                } else if (need('values', 'object')) fractions('values');
                break;
            case 'mix':
                need('machine', 'string');
                if (need('values', 'object')) fractions('values');
                break;
            case 'rate':
                need('predicate', 'string');
                optString(oc.by, `${where}.by`, true);
                period();
                if (isObject(oc.values)) {
                    fractions('values');
                    if (oc.by === undefined || oc.period === undefined) fail(`${where}: per-period values need "by" and "period"`);
                } else if (oc.values === undefined) fail(`${where}.values: required, a fraction or a map of period to fraction`);
                else out.values = fraction(oc.values, `${where}.values`, fail);
                break;
            case 'rollup':
                need('total', 'string');
                need('parts', 'string');
                break;
        }
        outcomes.push(out as unknown as Outcome);
    });

    // --- givens ----------------------------------------------------------------
    let givens: Given[] | undefined;
    if (s.givens !== undefined) {
        if (!Array.isArray(s.givens)) fail('givens: an array');
        else givens = s.givens.map((g, i) => {
            const at = `givens[${i}]`;
            if (!isObject(g) || typeof g.entity !== 'string' || g.entity === '') {
                fail(`${at}.entity: required, the entity name`);
                return g as unknown as Given;
            }
            unknownKeys(g, GIVEN_KEYS, `${at} (${g.entity})`, fail);
            const sources = ['rows', 'csv', 'json'].filter(k => g[k] !== undefined);
            if (sources.length !== 1) fail(`${at} (${g.entity}): exactly one of rows, csv, json`);
            if (g.rows !== undefined && (!Array.isArray(g.rows) || g.rows.some(r => !isObject(r)))) fail(`${at}.rows: an array of objects`);
            optString(g.csv, `${at}.csv`, true);
            optString(g.json, `${at}.json`, true);
            optString(g.description, `${at}.description`);
            if (g.columns !== undefined) {
                if (!isObject(g.columns)) fail(`${at}.columns: a map of domain path to file column, e.g. { "price.amount": "price_eur" }`);
                else for (const [k, v] of Object.entries(g.columns)) {
                    if (!RELATIVE_PATH.test(k)) fail(`${at}.columns["${k}"]: keys are paths within ${g.entity}, such as name or price.amount`);
                    if (typeof v !== 'string' || v === '') fail(`${at}.columns["${k}"]: the name of a column of the file, a non-empty string`);
                }
            }
            return pick(g, GIVEN_KEYS) as unknown as Given;
        });
    }

    // --- pins ------------------------------------------------------------------
    let pins: Pin[] | undefined;
    if (s.pins !== undefined) {
        const keys = new Set<string>();
        if (!Array.isArray(s.pins)) fail('pins: an array');
        else pins = s.pins.map((p, i) => {
            const at = `pins[${i}]`;
            if (!isObject(p) || typeof p.key !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(p.key)) {
                fail(`${at}.key: required, a name (letters, digits, _)`);
                return p as unknown as Pin;
            }
            if (keys.has(p.key)) fail(`${at}.key: "${p.key}" names two pins`);
            keys.add(p.key);
            unknownKeys(p, PIN_KEYS, `${at} (${p.key})`, fail);
            if (typeof p.entity !== 'string' || p.entity === '') fail(`${at}.entity: required, the entity name`);
            if (p.id !== undefined && !(typeof p.id === 'string' && p.id !== '') && !(typeof p.id === 'number' && Number.isFinite(p.id))) fail(`${at}.id: a text or a number`);
            if (p.in !== undefined && (typeof p.in !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*$/.test(p.in))) fail(`${at}.in: <pinKey>.<collection>`);
            if (p.copyOf !== undefined && (typeof p.copyOf !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(p.copyOf))) fail(`${at}.copyOf: the key of the pin it is a copy of`);
            optString(p.label, `${at}.label`);
            optString(p.description, `${at}.description`);
            optString(p.context, `${at}.context`, true);
            if (p.values !== undefined) {
                if (!isObject(p.values)) fail(`${at}.values: a map of slot paths to values`);
                else for (const k of Object.keys(p.values)) if (!RELATIVE_PATH.test(k)) fail(`${at}.values["${k}"]: a slot path, such as name or price.amount`);
            }
            if (p.links !== undefined) {
                if (!isObject(p.links)) fail(`${at}.links: a map of references to pin keys`);
                else for (const [k, v] of Object.entries(p.links)) {
                    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) fail(`${at}.links["${k}"]: a reference of ${String(p.entity)}`);
                    if (!(v === null || typeof v === 'string' || (Array.isArray(v) && v.every(x => typeof x === 'string')))) fail(`${at}.links.${k}: a pin key, null, or a list of keys`);
                }
            }
            if (p.history !== undefined) {
                if (!Array.isArray(p.history)) fail(`${at}.history: a list of { state, at, on? }`);
                else p.history.forEach((h, j) => {
                    if (!isObject(h) || typeof h.state !== 'string' || typeof h.at !== 'string' || instantMs(h.at) === undefined) fail(`${at}.history[${j}]: { state, at } with an instant at`);
                    else unknownKeys(h, ['state', 'at', 'on'], `${at}.history[${j}]`, fail);
                });
            }
            if (p.notes !== undefined) {
                if (!Array.isArray(p.notes) || p.notes.some(n => !isObject(n) || typeof n.label !== 'string' || n.label === '' || (n.holds !== undefined && typeof n.holds !== 'boolean'))) fail(`${at}.notes: a list of { path?, label, detail?, holds? }`);
            }
            return pick(p, PIN_KEYS) as unknown as Pin;
        });
    }

    // --- copies ----------------------------------------------------------------
    let copies: Copy[] | undefined;
    if (s.copies !== undefined) {
        const entityName = (v: unknown, at: string): boolean => {
            if (typeof v === 'string' && v !== '') return true;
            if (isObject(v) && typeof v.entity === 'string' && v.entity !== '' && (v.context === undefined || typeof v.context === 'string') && Object.keys(v).every(k => k === 'entity' || k === 'context')) return true;
            fail(`${at}: an entity name, or { entity, context }`);
            return false;
        };
        const duration = (v: unknown, at: string) => {
            if (typeof v !== 'string') return fail(`${at}: a duration such as "1d", "6h" or "PT30M"`);
            try {
                parseDuration(v);
            } catch {
                fail(`${at}: a duration such as "1d", "6h" or "PT30M"; got ${JSON.stringify(v)}`);
            }
        };
        if (!Array.isArray(s.copies)) fail('copies: an array');
        else copies = s.copies.map((c, i) => {
            const at = `copies[${i}]`;
            if (!isObject(c)) {
                fail(`${at}: an object with target, source and fields`);
                return c as unknown as Copy;
            }
            unknownKeys(c, COPY_KEYS, at, fail);
            entityName(c.target, `${at}.target`);
            // the source may be left to the model, when its read-only entity names its source entity (checked by the plan)
            if (c.source !== undefined) entityName(c.source, `${at}.source`);
            optString(c.description, `${at}.description`);
            if (c.where !== undefined) {
                if (typeof c.where !== 'string' || c.where.trim() === '') fail(`${at}.where: a predicate over the source row, such as "status = published"`);
                else {
                    try {
                        parsePredicate(c.where);
                    } catch (e) {
                        fail(`${at}.where: ${(e as Error).message}`);
                    }
                }
            }
            if (c.refresh !== undefined && c.after !== undefined) fail(`${at}: refresh (a projection) or after (a re-entry), not both`);
            if (c.refresh !== undefined) {
                if (!isObject(c.refresh)) fail(`${at}.refresh: { every, at? }`);
                else {
                    unknownKeys(c.refresh, ['every', 'at'], `${at}.refresh`, fail);
                    duration(c.refresh.every, `${at}.refresh.every`);
                    if (c.refresh.at !== undefined && (typeof c.refresh.at !== 'string' || !CLOCK_TIME.test(c.refresh.at))) fail(`${at}.refresh.at: a time of day hh:mm, such as "02:00"`);
                }
            }
            if (c.after !== undefined) {
                if (!isObject(c.after)) fail(`${at}.after: { min, max? }`);
                else {
                    unknownKeys(c.after, ['min', 'max'], `${at}.after`, fail);
                    duration(c.after.min, `${at}.after.min`);
                    if (c.after.max !== undefined) duration(c.after.max, `${at}.after.max`);
                }
            }
            // the fields may be left to the model's map too: none written is an empty list
            if (c.fields === undefined) c.fields = [];
            if (!Array.isArray(c.fields)) fail(`${at}.fields: a list of { field, from, drift? }`);
            else c.fields.forEach((f, j) => {
                const fat = `${at}.fields[${j}]`;
                if (!isObject(f) || typeof f.field !== 'string' || !RELATIVE_PATH.test(f.field)) return fail(`${fat}.field: a field of the target`);
                unknownKeys(f, COPY_FIELD_KEYS, fat, fail);
                if (f.from !== undefined && (typeof f.from !== 'string' || !RELATIVE_PATH.test(f.from))) fail(`${fat}.from: a path on the source, such as name or price.amount`);
                if (f.drift !== undefined) {
                    if (!isObject(f.drift) || !['retyped', 'mistyped', 'omitted'].includes(String(f.drift.kind))) fail(`${fat}.drift: { kind: retyped | mistyped | omitted, rate? }`);
                    else {
                        unknownKeys(f.drift, ['kind', 'rate'], `${fat}.drift`, fail);
                        if (f.drift.rate !== undefined) {
                            // a fraction in [0, 1], as the schema has it; 0 is refused against the copy (SYN-E029)
                            const r = fraction(f.drift.rate, `${fat}.drift.rate`, fail);
                            if (!(r >= 0 && r <= 1)) fail(`${fat}.drift.rate: in [0, 1]`);
                            else f.drift.rate = r;
                        }
                        if (f.drift.kind === 'mistyped' && f.drift.rate === undefined) fail(`${fat}.drift.rate: mistyped needs a rate`);
                    }
                }
                // without from: an omitted field, or a field the model maps written with its drift alone (`title retyped 10%`)
                if (f.from === undefined && !isObject(f.drift)) fail(`${fat}.from: required, except for a field written with its drift alone`);
            });
            return pick(c, COPY_KEYS) as unknown as Copy;
        });
    }

    // --- vocabulary ------------------------------------------------------------
    let vocabulary: VocabularyDecl | undefined;
    if (s.vocabulary !== undefined) {
        if (!isObject(s.vocabulary)) fail('vocabulary: a map with locale, pack, words and bindings');
        else {
            const v = s.vocabulary;
            unknownKeys(v, VOCABULARY_KEYS, 'vocabulary', fail);
            if (v.locale !== undefined && (typeof v.locale !== 'string' || !LOCALE.test(v.locale))) fail(`vocabulary.locale: a locale such as fr, "fr-FR" or intl; got ${JSON.stringify(v.locale)}`);
            optString(v.pack, 'vocabulary.pack', true);
            let words: WordList[] | undefined;
            if (v.words !== undefined) {
                if (!Array.isArray(v.words)) fail('vocabulary.words: an array of { field, file | values }');
                else words = v.words.map((w, i) => {
                    const at = `vocabulary.words[${i}]`;
                    if (!isObject(w)) {
                        fail(`${at}: an object { field, file | values }`);
                        return w as unknown as WordList;
                    }
                    unknownKeys(w, WORD_LIST_KEYS, at, fail);
                    if (typeof w.field !== 'string' || !FIELD_PATH.test(w.field)) fail(`${at}.field: a path from an entity, such as Product.name`);
                    if ((w.file === undefined) === (w.values === undefined)) fail(`${at}: exactly one of file, values`);
                    optString(w.file, `${at}.file`, true);
                    if (w.values !== undefined && (!Array.isArray(w.values) || w.values.length === 0 || w.values.some(x => typeof x !== 'string'))) fail(`${at}.values: a non-empty array of strings`);
                    optString(w.description, `${at}.description`);
                    return pick(w, WORD_LIST_KEYS) as unknown as WordList;
                });
            }
            let grammars: Grammar[] | undefined;
            if (v.grammars !== undefined) {
                if (!Array.isArray(v.grammars)) fail('vocabulary.grammars: an array of { field, file | rules, by }');
                else grammars = v.grammars.map((g, i) => {
                    const at = `vocabulary.grammars[${i}]`;
                    if (!isObject(g)) {
                        fail(`${at}: an object { field, file | rules, by }`);
                        return g as unknown as Grammar;
                    }
                    unknownKeys(g, GRAMMAR_KEYS, at, fail);
                    if (typeof g.field !== 'string' || !FIELD_PATH.test(g.field)) fail(`${at}.field: a path from an entity, such as Book.title`);
                    if ((g.file === undefined) === (g.rules === undefined)) fail(`${at}: exactly one of file, rules`);
                    optString(g.file, `${at}.file`, true);
                    if (g.rules !== undefined && (!isObject(g.rules) || Object.keys(g.rules).length === 0 || Object.values(g.rules).some(x => !Array.isArray(x) || x.length === 0 || x.some(t => typeof t !== 'string')))) fail(`${at}.rules: an object of symbol → non-empty array of texts`);
                    if (g.by !== undefined && (typeof g.by !== 'string' || !FIELD_PATH.test(g.by))) fail(`${at}.by: a path from an entity, such as Book.genre`);
                    optString(g.description, `${at}.description`);
                    return pick(g, GRAMMAR_KEYS) as unknown as Grammar;
                });
            }
            let bindings: Binding[] | undefined;
            if (v.bindings !== undefined) {
                if (!Array.isArray(v.bindings)) fail('vocabulary.bindings: an array of { target, kind }');
                else bindings = v.bindings.map((b, i) => {
                    const at = `vocabulary.bindings[${i}]`;
                    if (!isObject(b)) {
                        fail(`${at}: an object { target, kind }`);
                        return b as unknown as Binding;
                    }
                    unknownKeys(b, BINDING_KEYS, at, fail);
                    if (typeof b.target !== 'string' || !TARGET_PATH.test(b.target)) fail(`${at}.target: a value type, or a path such as Iban.value or Customer.email`);
                    if (typeof b.kind !== 'string' || !IDENTIFIER.test(b.kind)) fail(`${at}.kind: a kind such as iban, email or phone`);
                    optString(b.description, `${at}.description`);
                    return pick(b, BINDING_KEYS) as unknown as Binding;
                });
            }
            let infers: Infer[] | undefined;
            if (v.infers !== undefined) {
                if (!Array.isArray(v.infers)) fail('vocabulary.infers: an array of { field, prompt, shape, count, limit }');
                else infers = v.infers.map((x, i) => {
                    const at = `vocabulary.infers[${i}]`;
                    if (!isObject(x)) {
                        fail(`${at}: an object { field, prompt, shape, count, limit }`);
                        return x as unknown as Infer;
                    }
                    unknownKeys(x, INFER_KEYS, at, fail);
                    if (typeof x.field !== 'string' || !FIELD_PATH.test(x.field)) fail(`${at}.field: a text field of an entity, such as Ticket.body`);
                    if (typeof x.prompt !== 'string' || !x.prompt.trim()) fail(`${at}.prompt: what the model is asked, a text`);
                    if (x.shape !== undefined && x.shape !== 'pool' && x.shape !== 'row') fail(`${at}.shape: pool or row; got ${JSON.stringify(x.shape)}`);
                    if (x.count !== undefined && (!Number.isInteger(x.count) || (x.count as number) < 1 || (x.count as number) > 1000)) fail(`${at}.count: a whole number from 1 to 1000`);
                    if (x.limit !== undefined && (!Number.isInteger(x.limit) || (x.limit as number) < 0)) fail(`${at}.limit: a whole number, 0 or more`);
                    if (x.count !== undefined && x.shape === 'row') fail(`${at}.count: a pool states how many texts it holds; a row has one`);
                    if (x.limit !== undefined && x.shape !== 'row') fail(`${at}.limit: only \`shape: row\` has a limit`);
                    optString(x.description, `${at}.description`);
                    return pick(x, INFER_KEYS) as unknown as Infer;
                });
            }
            vocabulary = { ...(pick(v, ['locale', 'pack']) as VocabularyDecl), ...(words?.length ? { words } : {}), ...(grammars?.length ? { grammars } : {}), ...(bindings?.length ? { bindings } : {}), ...(infers?.length ? { infers } : {}) };
            // an empty block says nothing: the writers leave it out, so the reader does too
            if (vocabulary.locale === undefined && vocabulary.pack === undefined && !vocabulary.words && !vocabulary.grammars && !vocabulary.bindings && !vocabulary.infers) vocabulary = undefined;
        }
    }

    // --- distributions -----------------------------------------------------------
    let distributions: Distribution[] | undefined;
    if (s.distributions !== undefined) {
        if (!Array.isArray(s.distributions)) fail('distributions: an array of { field, shape }');
        else distributions = s.distributions.map((d, i) => {
            const at = `distributions[${i}]`;
            if (!isObject(d)) {
                fail(`${at}: an object { field, shape }`);
                return d as unknown as Distribution;
            }
            unknownKeys(d, DISTRIBUTION_KEYS, at, fail);
            if (typeof d.field !== 'string' || !FIELD_PATH.test(d.field)) fail(`${at}.field: a path from an entity, such as Product.price.amount`);
            if (typeof d.shape !== 'string' || !SHAPES.includes(d.shape)) fail(`${at}.shape: one of ${SHAPES.join(', ')}${typeof d.shape === 'string' ? suggestion(d.shape, SHAPES) : ''}`);
            for (const k of ['median', 'sigma', 'exponent']) finiteNumber(d[k], `${at}.${k}`);
            // what .synth can write: median and sigma on lognormal, an exponent on zipf, values on among, a source on from, nothing on uniform
            const takes: Record<string, string[]> = { uniform: [], lognormal: ['median', 'sigma'], zipf: ['exponent'], among: ['values'], from: ['source'] };
            if (typeof d.shape === 'string' && takes[d.shape]) for (const k of ['median', 'sigma', 'exponent', 'source', 'values']) if (d[k] !== undefined && !takes[d.shape].includes(k)) fail(`${at}.${k}: ${d.shape} takes ${takes[d.shape].length ? takes[d.shape].join(' and ') : 'no parameter'}`);
            if (d.shape === 'from' && (typeof d.source !== 'string' || !FIELD_PATH.test(d.source))) fail(`${at}.source: from needs the path it copies, through one reference of the entity, such as Order.customer.shippingAddress`);
            let values: AmongValues | undefined;
            if (d.shape === 'among') {
                if (Array.isArray(d.values)) {
                    if (d.values.length === 0 || d.values.some(x => !isScalar(x))) fail(`${at}.values: a non-empty array of texts, numbers or booleans, or a map of value → fraction`);
                    else values = d.values as AmongValues;
                } else if (isObject(d.values)) {
                    const entries = Object.entries(d.values);
                    if (entries.length === 0) fail(`${at}.values: a non-empty array of texts, numbers or booleans, or a map of value → fraction`);
                    else values = Object.fromEntries(entries.map(([k, v]) => [k, fraction(v, `${at}.values["${k}"]`, fail)]));
                } else fail(`${at}.values: among needs values, a non-empty array of texts, numbers or booleans, or a map of value → fraction`);
            }
            let when: Condition | undefined;
            if (d.when !== undefined) {
                if (!isObject(d.when)) fail(`${at}.when: an object { field, value }`);
                else {
                    unknownKeys(d.when, CONDITION_KEYS, `${at}.when`, fail);
                    if (typeof d.when.field !== 'string' || !FIELD_PATH.test(d.when.field)) fail(`${at}.when.field: a path from an entity, such as Product.category`);
                    if (!isScalar(d.when.value)) fail(`${at}.when.value: a text, a number or a boolean`);
                    when = pick(d.when, CONDITION_KEYS) as unknown as Condition;
                }
            }
            optString(d.description, `${at}.description`);
            return { ...(pick(d, DISTRIBUTION_KEYS) as unknown as Distribution), ...(when ? { when } : {}), ...(values ? { values } : {}) };
        });
    }

    // --- options ---------------------------------------------------------------
    let options: Options = {};
    if (s.options !== undefined) {
        if (!isObject(s.options)) fail('options: a map');
        else {
            const o = s.options;
            unknownKeys(o, OPTION_KEYS, 'options', fail);
            options = pick(o, OPTION_KEYS) as Options;
            finiteNumber(o.alpha, 'options.alpha');
            finiteNumber(o.decimals, 'options.decimals');
            if (o.nullRate !== undefined) options.nullRate = fraction(o.nullRate, 'options.nullRate', fail);
            optString(o.defaultDwell, 'options.defaultDwell');
            optString(o.reactionLatency, 'options.reactionLatency');
            if (o.rejections !== undefined && !(typeof o.rejections === 'number' && Number.isInteger(o.rejections) && o.rejections >= 0)) fail('options.rejections: a non-negative integer (rejected commands per precondition)');
            if (o.recurringEvents !== undefined && o.recurringEvents !== 'all' && o.recurringEvents !== 'with-effects') fail('options.recurringEvents: all or with-effects');
            if (o.dwell !== undefined) {
                if (!isObject(o.dwell)) fail('options.dwell: a map of "from->to" to a duration');
                else for (const [k, v] of Object.entries(o.dwell)) {
                    if (!DWELL_KEY.test(k)) fail(`options.dwell["${k}"]: keys are "from->to" between two states, e.g. "draft->confirmed"`);
                    if (typeof v !== 'string') fail(`options.dwell["${k}"]: a duration string such as "4h"`);
                }
            }
        }
    }

    if (problems.length > 0) throw new ScenarioFormatError(problems);
    return {
        $schema: s.$schema as string | undefined,
        parser: s.parser as Scenario['parser'],
        name: s.name as string | undefined,
        description: s.description as string | undefined,
        domain: s.domain as string | undefined,
        requirementsSource: s.requirementsSource as string | undefined,
        satisfies: s.satisfies as string[] | undefined,
        seed: s.seed as string | number | undefined,
        horizon: s.horizon ? { from: (s.horizon as Record<string, string>).from, to: (s.horizon as Record<string, string>).to } : undefined,
        asOf: s.asOf as string | undefined,
        populations,
        outcomes,
        givens,
        ...(pins ? { pins } : {}),
        ...(copies ? { copies } : {}),
        ...(vocabulary ? { vocabulary } : {}),
        ...(distributions ? { distributions } : {}),
        options,
    };
}

/** 0.72 or "72%" → 0.72 (the same division the .synth parser does). Range is check's business. */
function fraction(v: unknown, where: string, fail: (p: string) => void): number {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string') {
        const m = PERCENT.exec(v.trim());
        if (m) return Number(m[1]) / 100;
    }
    fail(`${where}: a fraction such as 0.72 or a percentage such as "72%"; got ${JSON.stringify(v)}`);
    return NaN;
}

function isScalar(v: unknown): v is string | number | boolean {
    return typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean';
}

function isObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The known keys of `o`, in the canonical order, undefined dropped. */
function pick(o: Record<string, unknown>, keys: string[]): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
    return out;
}

function unknownKeys(o: Record<string, unknown>, known: string[], where: string, fail: (p: string) => void): void {
    for (const k of Object.keys(o)) {
        if (known.includes(k)) continue;
        fail(`${where}: unknown key "${k}"${suggestion(k, known)}`);
    }
}

/** ". Did you mean "seed"?" for a key within two edits of a known one, else the known keys. */
function suggestion(word: string, known: readonly string[]): string {
    let best: string | undefined;
    let bestDistance = Infinity;
    for (const k of known) {
        const d = distance(word.toLowerCase(), k.toLowerCase());
        if (d < bestDistance) [best, bestDistance] = [k, d];
    }
    return best !== undefined && bestDistance <= 2 ? `. Did you mean "${best}"?` : `. Known: ${known.join(', ')}.`;
}

function distance(a: string, b: string): number {
    const row = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        let prev = row[0];
        row[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const tmp = row[j];
            row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
            prev = tmp;
        }
    }
    return row[b.length];
}

/** Parse "PT2H", "P1D", "2h", "45min", "3d", "1w" into milliseconds. */
export function parseDuration(text: string): number {
    const t = text.trim();
    const iso = /^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(t);
    if (iso && /\d/.test(t)) {
        const [, w, d, h, m, s] = iso.map(x => (x === undefined ? 0 : Number(x)));
        return (((w * 7 + d) * 24 + h) * 60 + m) * 60000 + s * 1000;
    }
    const simple = /^(\d+(?:\.\d+)?)\s*(ms|s|sec|secs|seconds?|min|mins|minutes?|m|h|hours?|d|days?|w|weeks?)$/i.exec(t);
    if (!simple) throw new Error(`Cannot parse duration "${text}"`);
    const n = Number(simple[1]);
    const u = simple[2].toLowerCase();
    if (u === 'ms') return n;
    if (u.startsWith('s')) return n * 1000;
    if (u === 'm' || u.startsWith('min')) return n * 60000;
    if (u.startsWith('h')) return n * 3600000;
    if (u.startsWith('d')) return n * 86400000;
    return n * 7 * 86400000;
}

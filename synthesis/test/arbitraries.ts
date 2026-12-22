/**
 * fast-check generators of structurally valid scenario documents: every form
 * the loader accepts, with the strings that trip YAML readers mixed in
 * (yes, on, ~, 2025-01-01, 012, <<, "a: b"…). They need not make sense against
 * a domain; format.test.ts and schema.test.ts use them for round trips and for
 * "the schema accepts whatever the loader accepts".
 */
import * as fc from 'fast-check';

const ident = fc.stringMatching(/^[A-Za-z_][A-Za-z0-9_]{0,8}$/).filter(s => s !== '__proto__');
const path = fc.array(ident, { minLength: 1, maxLength: 3 }).map(a => a.join('.'));
const reqId = fc.tuple(fc.stringMatching(/^[A-Z][A-Z0-9]{0,3}$/), fc.integer({ min: 0, max: 999 })).map(([a, n]) => `REQ-${a}-${String(n).padStart(3, '0')}`);
const tricky = fc.constantFrom('yes', 'No', 'on', 'OFF', 'y', '~', 'null', 'true', '2025-01-01', '2025-1-5 10:00', '012', '0x1F', '1:20', '.inf', '<<', '', ' padded ', "it's", 'a: b', '# hash', '- dash', '@at', '`tick`', 'multi\nline', '72%', '{', '[x]', 'é ü 日本');
const str = fc.oneof(fc.string({ maxLength: 16 }), tricky);
const nonBlank = str.filter(s => s.trim() !== '');
const number = fc.double({ min: -1e9, max: 1e9, noNaN: true, noDefaultInfinity: true }).map(v => v + 0);
const fraction = fc.double({ min: 0, max: 1, noNaN: true }).map(v => v + 0);
const positive = fc.double({ min: 0.01, max: 100, noNaN: true });
const period = fc.constantFrom('day', 'week', 'month', 'quarter', 'year');
const periodKey = fc.constantFrom('2025', '2025-01', '2025-02', '2025-Q1', '2025-W03', '2025-01-15');
const duration = fc.constantFrom('4h', '2d', '45min', '30s', '500ms', '1w', 'PT2H', 'P1DT12H', '3 days', '45 minutes');
const satisfies = fc.array(reqId, { minLength: 1, maxLength: 2 });
const head = { name: ident, description: str, satisfies };
const optional = <T extends Record<string, unknown>>(required: (keyof T)[]) => ({ requiredKeys: required as never[] });

/** A rate predicate in the compound grammar: atoms combined with and, or, not and parentheses. */
const atom = fc.oneof(path, fc.tuple(path, fc.constantFrom('=', '!='), ident).map(([p, op, m]) => `${p} ${op} ${m}`), fc.tuple(path, fc.boolean()).map(([p, b]) => `${p} = ${b}`));
const predicate: fc.Arbitrary<string> = fc.letrec<{ expr: string }>(tie => ({
    expr: fc.oneof({ depthSize: 'small', withCrossShrink: true }, atom, fc.tuple(tie('expr'), fc.constantFrom('and', 'or'), tie('expr')).map(([a, op, b]) => `${a} ${op} ${b}`), tie('expr').map(e => `not (${e})`), tie('expr').map(e => `(${e})`)),
})).expr;

const population = fc.oneof(
    fc.record({ entity: ident, count: fc.nat({ max: 5000 }), since: fc.constantFrom('2020-01-01', '2024-12-31', '2025-03-15'), clock: ident, description: str }, optional(['entity', 'count'])),
    fc.record({ entity: ident, per: ident, exactly: fc.nat({ max: 5 }), clock: ident, description: str }, optional(['entity', 'per', 'exactly'])),
    fc.tuple(fc.nat({ max: 3 }), fc.nat({ max: 6 })).chain(([min, extra]) =>
        fc.record({ entity: ident, per: ident, min: fc.constant(min), max: fc.constant(min + extra), description: str }, optional(['entity', 'per', 'min', 'max']))),
);

const outcome = fc.oneof(
    fc.record({ kind: fc.constant('curve'), ...head, measure: path, by: path, period, alpha: positive, values: fc.dictionary(periodKey, number), counts: fc.dictionary(periodKey, fc.nat({ max: 1000 })) },
        optional(['kind', 'measure', 'by', 'period', 'values'])),
    fc.record({ kind: fc.constant('total'), ...head, measure: path, value: number, alpha: positive }, optional(['kind', 'measure', 'value'])),
    fc.record({ kind: fc.constant('share'), ...head, dimension: path, values: fc.dictionary(ident, fraction) }, optional(['kind', 'dimension', 'values'])),
    fc.record({ kind: fc.constant('share'), ...head, dimension: path, given: path, values: fc.dictionary(ident, fc.dictionary(ident, fraction, { maxKeys: 3 }), { maxKeys: 3 }) }, optional(['kind', 'dimension', 'given', 'values'])),
    fc.record({ kind: fc.constant('mix'), ...head, machine: path, values: fc.dictionary(ident, fraction) }, optional(['kind', 'machine', 'values'])),
    fc.record({ kind: fc.constant('rate'), ...head, predicate, values: fraction }, optional(['kind', 'predicate', 'values'])),
    fc.record({ kind: fc.constant('rate'), ...head, predicate, by: path, period, values: fc.dictionary(periodKey, fraction) }, optional(['kind', 'predicate', 'by', 'period', 'values'])),
    fc.record({ kind: fc.constant('rollup'), ...head, total: path, parts: path }, optional(['kind', 'total', 'parts'])),
);

const rowValue = fc.oneof(str, fc.integer(), fc.boolean(), fc.constant(null), number);
const row = fc.dictionary(str.filter(k => k !== '__proto__'), fc.oneof(rowValue, fc.array(rowValue, { maxLength: 2 })), { maxKeys: 4 });
const columns = fc.dictionary(path.filter(k => k !== '__proto__'), nonBlank, { minKeys: 1, maxKeys: 3 });
const given = fc.oneof(
    fc.record({ entity: ident, rows: fc.array(row, { maxLength: 3 }), columns, description: str }, optional(['entity', 'rows'])),
    fc.record({ entity: ident, csv: nonBlank, columns }, optional(['entity', 'csv'])),
    fc.record({ entity: ident, json: nonBlank }, optional(['entity', 'json'])),
);

const fieldPath = fc.array(ident, { minLength: 2, maxLength: 3 }).map(a => a.join('.'));
const wordList = fc.oneof(
    fc.record({ field: fieldPath, file: nonBlank, description: str }, optional(['field', 'file'])),
    fc.record({ field: fieldPath, values: fc.array(str, { minLength: 1, maxLength: 3 }), description: str }, optional(['field', 'values'])),
);
const vocabulary = fc.record({
    locale: fc.stringMatching(/^[A-Za-z][A-Za-z0-9_-]{0,7}$/),
    pack: nonBlank,
    words: fc.array(wordList, { minLength: 1, maxLength: 2 }),
}, { requiredKeys: [] });
const distribution = fc.oneof(
    fc.record({ field: fieldPath, shape: fc.constant('uniform'), description: str }, optional(['field', 'shape'])),
    fc.record({ field: fieldPath, shape: fc.constant('lognormal'), median: positive, sigma: positive }, optional(['field', 'shape'])),
    fc.record({ field: fieldPath, shape: fc.constant('zipf'), exponent: positive }, optional(['field', 'shape'])),
);

const options = fc.record({
    alpha: positive,
    decimals: fc.integer({ min: 0, max: 9 }),
    nullRate: fraction,
    defaultDwell: duration,
    dwell: fc.dictionary(fc.tuple(ident, ident).map(([a, b]) => `${a}->${b}`), duration, { maxKeys: 3 }),
    reactionLatency: duration,
    rejections: fc.nat({ max: 20 }),
}, { requiredKeys: [] });

/** A scenario document the loader accepts as it is. */
export const scenarioDocument = fc.record({
    name: ident,
    description: str,
    domain: nonBlank,
    requirementsSource: nonBlank,
    satisfies,
    seed: fc.oneof(fc.integer(), number, str),
    horizon: fc.constant({ from: '2025-01-01', to: '2025-07-01' }),
    asOf: fc.constantFrom('2025-01-01', '2025-03-31T12:00:00Z', '2025-06-30T23:59:59.5+02:00', '2025-02-01T08:00'),
    populations: fc.array(population, { maxLength: 4 }),
    outcomes: fc.array(outcome, { minLength: 1, maxLength: 4 }),
    givens: fc.array(given, { minLength: 1, maxLength: 2 }),
    vocabulary,
    distributions: fc.array(distribution, { minLength: 1, maxLength: 3 }),
    options,
}, { requiredKeys: ['populations'] });

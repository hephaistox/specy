import type { Outcome, Period, Population, Scenario } from './model.js';

export class ScenarioFormatError extends Error {
    constructor(readonly problems: string[]) {
        super(`Scenario is malformed:\n  - ${problems.join('\n  - ')}`);
        this.name = 'ScenarioFormatError';
    }
}

const PERIODS: Period[] = ['day', 'week', 'month', 'quarter', 'year'];
const KINDS = new Set(['curve', 'total', 'share', 'mix', 'rate', 'rollup']);

/** Structural validation only. Semantic checks against the domain live in `check`. */
export function parseScenario(input: unknown): Scenario {
    const problems: string[] = [];
    if (!input || typeof input !== 'object') throw new ScenarioFormatError(['scenario must be an object']);
    const s = input as Record<string, unknown>;

    const populations = Array.isArray(s.populations) ? (s.populations as unknown[]) : undefined;
    if (!populations) problems.push('populations: must be an array');
    populations?.forEach((p, i) => {
        if (!p || typeof p !== 'object') return void problems.push(`populations[${i}]: must be an object`);
        const o = p as Record<string, unknown>;
        if (typeof o.entity !== 'string') problems.push(`populations[${i}].entity: required string`);
        const hasCount = typeof o.count === 'number';
        const hasPer = typeof o.per === 'string';
        if (!hasCount && !hasPer) problems.push(`populations[${i}] (${o.entity}): needs either count or per`);
        if (hasCount && hasPer) problems.push(`populations[${i}] (${o.entity}): count and per are exclusive`);
        if (hasCount && (!Number.isInteger(o.count) || (o.count as number) < 0)) problems.push(`populations[${i}].count: non-negative integer`);
        for (const k of ['exactly', 'min', 'max'] as const) {
            if (o[k] !== undefined && (!Number.isInteger(o[k]) || (o[k] as number) < 0)) problems.push(`populations[${i}].${k}: non-negative integer`);
        }
        if (typeof o.min === 'number' && typeof o.max === 'number' && o.min > o.max) problems.push(`populations[${i}]: min > max`);
    });

    const outcomes = s.outcomes === undefined ? [] : Array.isArray(s.outcomes) ? (s.outcomes as unknown[]) : undefined;
    if (outcomes === undefined) problems.push('outcomes: must be an array');
    outcomes?.forEach((oc, i) => {
        if (!oc || typeof oc !== 'object') return void problems.push(`outcomes[${i}]: must be an object`);
        const o = oc as Record<string, unknown>;
        if (typeof o.kind !== 'string' || !KINDS.has(o.kind)) return void problems.push(`outcomes[${i}].kind: one of ${[...KINDS].join(', ')}`);
        const need = (k: string, t: 'string' | 'number' | 'object') => {
            if (typeof o[k] !== t || (t === 'object' && (o[k] === null || Array.isArray(o[k])))) problems.push(`outcomes[${i}] (${o.kind}).${k}: required ${t}`);
        };
        const numericValues = (k: string) => {
            const v = o[k];
            if (!v || typeof v !== 'object') return;
            for (const [key, val] of Object.entries(v as Record<string, unknown>)) {
                if (typeof val !== 'number' || !Number.isFinite(val)) problems.push(`outcomes[${i}] (${o.kind}).${k}["${key}"]: finite number`);
            }
        };
        switch (o.kind) {
            case 'curve':
                need('measure', 'string');
                need('by', 'string');
                if (!PERIODS.includes(o.period as Period)) problems.push(`outcomes[${i}].period: one of ${PERIODS.join(', ')}`);
                need('values', 'object');
                numericValues('values');
                if (o.counts !== undefined) numericValues('counts');
                break;
            case 'total':
                need('measure', 'string');
                need('value', 'number');
                break;
            case 'share':
                need('dimension', 'string');
                need('values', 'object');
                numericValues('values');
                break;
            case 'mix':
                need('machine', 'string');
                need('values', 'object');
                numericValues('values');
                break;
            case 'rate':
                need('predicate', 'string');
                if (typeof o.values !== 'number') {
                    need('values', 'object');
                    numericValues('values');
                    if (o.by !== undefined && typeof o.by !== 'string') problems.push(`outcomes[${i}].by: string`);
                    if (typeof o.values === 'object' && typeof o.by !== 'string') problems.push(`outcomes[${i}] (rate): per-period values need "by" and "period"`);
                    if (typeof o.values === 'object' && !PERIODS.includes(o.period as Period)) problems.push(`outcomes[${i}].period: one of ${PERIODS.join(', ')}`);
                }
                break;
            case 'rollup':
                need('total', 'string');
                need('parts', 'string');
                break;
        }
    });

    if (s.horizon !== undefined) {
        const h = s.horizon as Record<string, unknown>;
        if (!h || typeof h !== 'object' || typeof h.from !== 'string' || typeof h.to !== 'string') problems.push('horizon: { from, to } ISO dates');
        else if (Number.isNaN(Date.parse(h.from)) || Number.isNaN(Date.parse(h.to))) problems.push('horizon: from/to must parse as dates');
        else if (Date.parse(h.from) >= Date.parse(h.to)) problems.push('horizon: from must precede to');
    }
    if (s.asOf !== undefined && (typeof s.asOf !== 'string' || Number.isNaN(Date.parse(s.asOf)))) problems.push('asOf: ISO instant');
    if (s.seed !== undefined && typeof s.seed !== 'string' && typeof s.seed !== 'number') problems.push('seed: string or number');

    if (s.givens !== undefined) {
        if (!Array.isArray(s.givens)) problems.push('givens: must be an array');
        else (s.givens as unknown[]).forEach((g, i) => {
            const o = g as Record<string, unknown>;
            if (!o || typeof o !== 'object' || typeof o.entity !== 'string') return void problems.push(`givens[${i}].entity: required string`);
            const sources = ['rows', 'csv', 'json'].filter(k => o[k] !== undefined);
            if (sources.length !== 1) problems.push(`givens[${i}] (${o.entity}): exactly one of rows, csv, json`);
            if (o.rows !== undefined && !Array.isArray(o.rows)) problems.push(`givens[${i}].rows: array of objects`);
        });
    }

    if (problems.length > 0) throw new ScenarioFormatError(problems);
    return {
        name: s.name as string | undefined,
        description: s.description as string | undefined,
        seed: s.seed as string | number | undefined,
        horizon: s.horizon as Scenario['horizon'],
        asOf: s.asOf as string | undefined,
        populations: populations as Population[],
        outcomes: outcomes as Outcome[],
        givens: s.givens as Scenario['givens'],
        options: (s.options as Scenario['options']) ?? {},
    };
}

/** Parse "PT2H", "P1D", "2h", "45min", "3d", "1w" into milliseconds. */
export function parseDuration(text: string): number {
    const t = text.trim();
    const iso = /^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(t);
    if (iso) {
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

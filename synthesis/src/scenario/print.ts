/**
 * Print a scenario as `.synth` text — the inverse of `specy-synth parse`.
 *
 * The starter scenario is built as an object; the Specy app and `synthesis starter`
 * show it as text the user edits, so the text must be the language, not JSON.
 * Round trip: parse(print(s)) deep-equals s for every scenario the loader
 * accepts (fractions print as percentages only when that is exact).
 */
import { parsePredicate, renderPredicate } from './predicate.js';
import type { Copy, Distribution, EntityName, Given, Outcome, Pin, Population, Scenario, VocabularyDecl } from './model.js';
import { isPer } from './model.js';

export interface PrintOptions {
    /** `domain-source` when the scenario has none: the model's file name. */
    domain?: string;
}

export function printScenario(s: Scenario, opts: PrintOptions = {}): string {
    // never silent: what the .synth grammar cannot write is not dropped
    const qualified = [...(s.pins ?? []).filter(p => p.context !== undefined).map(p => `pin ${p.key}`), ...(s.copies ?? []).filter(c => typeof c.target !== 'string' || typeof c.source !== 'string').map(c => `copy of ${nameOf(c.target)}`)];
    if (qualified.length) throw new Error(`${qualified.join(', ')}: a context has no .synth form yet: keep this scenario as JSON or YAML`);
    // an inferred field (M15): the .synth grammar gains `infer` with the language's own tooling
    const inferred = (s.vocabulary?.infers ?? []).map(x => `${x.field} infer`);
    if (inferred.length) throw new Error(`${inferred.join(', ')}: an inferred field has no .synth form yet: keep this scenario as JSON or YAML`);
    const out: string[] = [];
    const name = identifier(s.name ?? 'Scenario');
    out.push(`scenario ${name}${s.description ? ` :: ${str(s.description)}` : ''} {`);
    if (s.satisfies?.length) out.push(`    satisfies [${s.satisfies.join(', ')}]`);
    out.push(`    domain-source ${str(s.domain ?? opts.domain ?? 'model.domain')}`);
    if (s.requirementsSource) out.push(`    requirements-source ${str(s.requirementsSource)}`);
    if (s.seed !== undefined) out.push(`    seed ${typeof s.seed === 'number' && Number.isFinite(s.seed) ? num(s.seed) : str(String(s.seed))}`);
    if (s.horizon) out.push(`    horizon ${dateOrString(s.horizon.from)} .. ${dateOrString(s.horizon.to)}`);
    if (s.asOf) out.push(`    as-of ${instantOrString(s.asOf)}`);
    out.push('', '    populations {');
    const width = Math.max(0, ...s.populations.map(p => p.entity.length));
    for (const p of s.populations) out.push(`        ${population(p, width)}`);
    out.push('    }');
    if (s.outcomes?.length) {
        out.push('', '    outcomes {');
        s.outcomes.forEach((o, i) => {
            if (i > 0) out.push('');
            for (const line of outcome(o)) out.push(`        ${line}`);
        });
        out.push('    }');
    }
    if (s.givens?.length) {
        out.push('', '    givens {');
        for (const g of s.givens) for (const line of given(g)) out.push(`        ${line}`);
        out.push('    }');
    }
    if (s.pins?.length) {
        out.push('', '    pins {');
        s.pins.forEach((p, i) => {
            if (i > 0) out.push('');
            for (const line of pin(p)) out.push(`        ${line}`);
        });
        out.push('    }');
    }
    if (s.copies?.length) {
        out.push('', '    copies {');
        s.copies.forEach((c, i) => {
            if (i > 0) out.push('');
            for (const line of copy(c)) out.push(`        ${line}`);
        });
        out.push('    }');
    }
    const vocabularyLines = vocabulary(s.vocabulary);
    if (vocabularyLines.length) {
        out.push('', '    vocabulary {');
        for (const line of vocabularyLines) out.push(`        ${line}`);
        out.push('    }');
    }
    if (s.distributions?.length) {
        out.push('', '    distributions {');
        const w = Math.max(...s.distributions.map(d => distributionHead(d).length));
        for (const d of s.distributions) out.push(`        ${distribution(d, w)}`);
        out.push('    }');
    }
    const o = s.options ?? {};
    const optionLines: string[] = [];
    if (o.alpha !== undefined) optionLines.push(`alpha ${num(o.alpha)}`);
    if (o.decimals !== undefined) optionLines.push(`decimals ${num(o.decimals)}`);
    if (o.nullRate !== undefined) optionLines.push(`null-rate ${fraction(o.nullRate)}`);
    if (o.defaultDwell !== undefined) optionLines.push(`default-dwell ${duration(o.defaultDwell)}`);
    if (o.dwell && Object.keys(o.dwell).length) {
        optionLines.push('dwell {');
        const pairs = Object.entries(o.dwell).map(([k, v]) => ({ from: k.split('->')[0].trim(), to: k.split('->')[1]?.trim() ?? '', v }));
        const w1 = Math.max(...pairs.map(p => p.from.length));
        const w2 = Math.max(...pairs.map(p => p.to.length));
        for (const p of pairs) optionLines.push(`    ${p.from.padEnd(w1)} --> ${p.to.padEnd(w2)} : ${duration(p.v)}`);
        optionLines.push('}');
    }
    if (o.reactionLatency !== undefined) optionLines.push(`reaction-latency ${duration(o.reactionLatency)}`);
    if (o.rejections !== undefined) optionLines.push(`rejections ${num(o.rejections)}`);
    if (o.recurringEvents !== undefined) optionLines.push(`recurring-events ${o.recurringEvents}`);
    if (optionLines.length) {
        out.push('', '    options {');
        for (const line of optionLines) out.push(`        ${line}`);
        out.push('    }');
    }
    out.push('}', '');
    return out.join('\n');
}

function population(p: Population, width: number): string {
    const head = p.entity.padEnd(width);
    const body = isPer(p)
        ? `per ${p.per} ${p.exactly !== undefined ? `exactly ${num(p.exactly)}` : `${num(p.min ?? 0)}..${num(p.max ?? p.min ?? 0)}`}`
        : `count ${num(p.count)}${p.since ? ` since ${dateOrString(p.since)}` : ''}`;
    return `${head} ${body}${p.clock ? ` clock ${p.clock}` : ''}${p.description ? ` :: ${str(p.description)}` : ''}`;
}

function outcome(o: Outcome): string[] {
    const name = o.name ? `${identifier(o.name)} ` : '';
    const desc = o.description ? ` :: ${str(o.description)}` : '';
    const sat = o.satisfies?.length ? `satisfies [${o.satisfies.join(', ')}]` : '';
    const block = (head: string, entries: string[]): string[] => {
        const lines = [`${head} {`];
        if (sat) lines.push(`    ${sat}`);
        lines.push(...entries.map(e => `    ${e}`), '}');
        return lines;
    };
    const aligned = (rows: [string, string][]): string[] => {
        const w = Math.max(0, ...rows.map(r => r[0].length));
        return rows.map(([k, v]) => `${(k + ':').padEnd(w + 1)} ${v}`);
    };
    switch (o.kind) {
        case 'curve': {
            const alpha = o.alpha !== undefined ? ` alpha ${num(o.alpha)}` : '';
            return block(`curve ${name}${o.measure} by ${o.by} per ${o.period}${alpha}${desc}`, aligned(Object.entries(o.values).map(([k, v]) => [periodKey(k), `${num(v)}${o.counts ? ` over ${num(o.counts[k])} rows` : ''}`])));
        }
        case 'total': {
            const alpha = o.alpha !== undefined ? ` alpha ${num(o.alpha)}` : '';
            return [`total ${name}${o.measure} = ${num(o.value)}${alpha}${desc}${sat ? ` ${sat}` : ''}`];
        }
        case 'share': {
            if (o.given) {
                const groups = Object.entries(o.values as Record<string, Record<string, number>>);
                const entries: string[] = [];
                for (const [g, split] of groups) {
                    entries.push(`${member(g)}: {`);
                    entries.push(...aligned(Object.entries(split).map(([k, v]) => [member(k), fraction(v)])).map(l => `    ${l}`));
                    entries.push('}');
                }
                return block(`share ${name}${o.dimension} given ${o.given}${desc}`, entries);
            }
            return block(`share ${name}${o.dimension}${desc}`, aligned(Object.entries(o.values as Record<string, number>).map(([k, v]) => [member(k), fraction(v)])));
        }
        case 'mix':
            return block(`mix ${name}${o.machine}${desc}`, aligned(Object.entries(o.values).map(([k, v]) => [member(k), fraction(v)])));
        case 'rate': {
            let predicate: string;
            try {
                predicate = renderPredicate(parsePredicate(o.predicate));
            } catch {
                predicate = o.predicate;
            }
            if (typeof o.values === 'number') return [`rate ${name}${predicate} : ${fraction(o.values)}${desc}${sat ? ` ${sat}` : ''}`];
            return block(`rate ${name}${predicate} by ${o.by} per ${o.period}${desc}`, aligned(Object.entries(o.values).map(([k, v]) => [periodKey(k), fraction(v)])));
        }
        case 'rollup':
            return [`rollup ${name}${o.total} from ${o.parts}${desc}${sat ? ` ${sat}` : ''}`];
    }
}

function given(g: Given): string[] {
    const desc = g.description ? ` :: ${str(g.description)}` : '';
    const columns = Object.entries(g.columns ?? {});
    const tail = columns.length ? ` {` : '';
    const block = () => {
        if (!columns.length) return [];
        const w = Math.max(...columns.map(([k]) => k.length));
        return [...columns.map(([k, v]) => `    ${k.padEnd(w)} from ${str(v)}`), '}'];
    };
    if (g.csv !== undefined) return [`${g.entity} csv ${str(g.csv)}${desc}${tail}`, ...block()];
    if (g.json !== undefined) return [`${g.entity} json ${str(g.json)}${desc}${tail}`, ...block()];
    const rows = g.rows ?? [];
    if (rows.length === 0) return [`${g.entity} rows []${desc}${tail}`, ...block()];
    return [`${g.entity} rows [`, ...rows.map(r => `    ${rowValue(r)}`), `]${desc}${tail}`, ...block()];
}

function vocabulary(v: VocabularyDecl | undefined): string[] {
    if (!v) return [];
    const lines: string[] = [];
    if (v.locale !== undefined) lines.push(`locale ${/^[A-Za-z_][A-Za-z0-9_]*$/.test(v.locale) && !RESERVED.has(v.locale) ? v.locale : str(v.locale)}`);
    if (typeof v.pack === 'string') lines.push(`pack ${str(v.pack)}`);
    const words = v.words ?? [];
    const w = Math.max(0, ...words.map(x => x.field.length));
    for (const x of words) {
        const desc = x.description ? ` :: ${str(x.description)}` : '';
        lines.push(`${x.field.padEnd(w)} words ${x.file !== undefined ? str(x.file) : `[${(x.values ?? []).map(str).join(', ')}]`}${desc}`);
    }
    const grammars = v.grammars ?? [];
    const g = Math.max(0, ...grammars.map(x => x.field.length));
    for (const x of grammars) {
        const desc = x.description ? ` :: ${str(x.description)}` : '';
        // the rules themselves have no .synth form: a file is named, or the document is converted with the rules alongside
        lines.push(`${x.field.padEnd(g)} grammar ${str(x.file ?? `${x.field.replace(/\./g, '-')}.grammar.json`)}${x.by ? ` by ${x.by}` : ''}${desc}`);
    }
    const bindings = v.bindings ?? [];
    const t = Math.max(0, ...bindings.map(x => x.target.length));
    for (const x of bindings) lines.push(`${x.target.padEnd(t)} as ${x.kind}${x.description ? ` :: ${str(x.description)}` : ''}`);
    return lines;
}

// ---------------------------------------------------------------- pins and copies (as metamodels' printer writes them)

function nameOf(n: EntityName): string {
    return typeof n === 'string' ? n : n.entity;
}

/** `{ "$pin": "key.path" }`: a value taken from another pin. */
function pinRef(v: unknown): string | undefined {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
    const keys = Object.keys(v);
    return keys.length === 1 && keys[0] === '$pin' && typeof (v as Record<string, unknown>).$pin === 'string' ? ((v as Record<string, unknown>).$pin as string) : undefined;
}

/** A pin's value: `none` for null, `key.path` for another pin's, a date or an instant bare, every other text quoted. */
function pinValue(v: unknown): string {
    if (v === null || v === undefined) return 'none';
    const from = pinRef(v);
    if (from !== undefined) return from;
    // a value taken from another pin, with the description that labels the same value
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof (v as Record<string, unknown>).$pin === 'string' && typeof (v as Record<string, unknown>).description === 'string' && Object.keys(v).length === 2) {
        return `${(v as Record<string, string>).$pin} :: ${str((v as Record<string, string>).description)}`;
    }
    if (typeof v === 'string') return /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/.test(v) ? v : str(v);
    return rowValue(v);
}

function pin(p: Pin): string[] {
    const id = p.id === undefined ? '' : ` id ${typeof p.id === 'number' ? num(p.id) : str(String(p.id))}`;
    const head = `${p.key} = ${p.entity}${p.copyOf !== undefined ? ` copy of ${p.copyOf}` : ''}${id}${p.in !== undefined ? ` in ${p.in}` : ''}${p.label !== undefined ? ` label ${str(p.label)}` : ''}${p.description ? ` :: ${str(p.description)}` : ''}`;
    const body: string[] = [];
    for (const [path, v] of Object.entries(p.values ?? {})) body.push(`${path} = ${pinValue(v)}`);
    for (const [slot, t] of Object.entries(p.links ?? {})) body.push(`${slot} -> ${t === null ? 'none' : Array.isArray(t) ? `[ ${t.join(', ')} ]` : t}`);
    if (p.history?.length) body.push('history {', ...p.history.map(h => `    ${h.state} at ${instantOrString(h.at)}${h.on !== undefined ? ` on ${str(h.on)}` : ''}`), '}');
    for (const n of p.notes ?? []) body.push(`note${n.path !== undefined ? ` ${n.path}` : ''} ${str(n.label)}${n.detail !== undefined ? ` ${str(n.detail)}` : ''}${n.holds === false ? ' broken' : ''}`);
    return body.length ? [`${head} {`, ...body.map(l => `    ${l}`), '}'] : [head];
}

function copy(c: Copy): string[] {
    // a source the model's read-only entity names may be left out (`ListedBook refreshed daily at 02:00`)
    const parts = [c.source !== undefined ? `${nameOf(c.target)} from ${nameOf(c.source)}` : nameOf(c.target)];
    if (c.where !== undefined) parts.push(`where ${c.where}`);
    if (c.refresh) parts.push(c.refresh.every === '1d' && c.refresh.at !== undefined ? `refreshed daily at ${clock(c.refresh.at)}` : `refreshed every ${duration(c.refresh.every)}${c.refresh.at !== undefined ? ` at ${clock(c.refresh.at)}` : ''}`);
    if (c.after) parts.push(`after ${duration(c.after.min)}${c.after.max !== undefined ? ` .. ${duration(c.after.max)}` : ''}`);
    const head = parts.join(' ') + (c.description ? ` :: ${str(c.description)}` : '');
    const fields = c.fields.map(f => {
        const rate = f.drift?.rate !== undefined ? ` ${fraction(f.drift.rate)}` : '';
        // a field the model maps, written with its drift alone (`title retyped 10%`)
        if (f.from === undefined && f.drift && f.drift.kind !== 'omitted') return `${f.field} ${f.drift.kind}${rate}`;
        if (f.from === undefined) return `${f.field} = omitted${rate}`;
        return `${f.field} = ${f.from}${f.drift ? ` ${f.drift.kind}${rate}` : ''}`;
    });
    // no field list: the model maps them
    if (!fields.length && c.source === undefined) return [head];
    return [`${head} {`, ...fields.map(l => `    ${l}`), '}'];
}

/** `hh:mm` bare, anything else quoted. */
function clock(t: string): string {
    return /^\d{2}:\d{2}$/.test(t) ? t : str(t);
}

/** A condition's or an among's value: a member or a text as an identifier when the grammar reads one, else quoted; numbers and booleans as written. */
function scalar(v: string | number | boolean): string {
    if (typeof v === 'number') return num(v);
    if (typeof v === 'boolean') return String(v);
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(v) && !RESERVED.has(v) && v !== 'true' && v !== 'false' ? v : str(v);
}

function distribution(d: Distribution, width: number): string {
    const params: string[] = [];
    if (d.shape === 'lognormal') {
        if (d.median !== undefined) params.push(`median ${num(d.median)}`);
        if (d.sigma !== undefined) params.push(`sigma ${num(d.sigma)}`);
    } else if (d.shape === 'zipf' && d.exponent !== undefined) params.push(num(d.exponent));
    else if (d.shape === 'from' && d.source !== undefined) params.push(d.source);
    else if (d.shape === 'among') {
        const vs = d.values ?? [];
        params.push(`[ ${Array.isArray(vs) ? vs.map(scalar).join(', ') : Object.entries(vs).map(([k, w]) => `${scalar(k)}: ${fraction(w)}`).join(', ')} ]`);
    }
    const desc = d.description ? ` :: ${str(d.description)}` : '';
    return `${distributionHead(d).padEnd(width)} ${d.shape}${params.length ? ` ${params.join(' ')}` : ''}${desc}`;
}

/** The field and its condition, what the shape is aligned after. */
function distributionHead(d: Distribution): string {
    return d.when ? `${d.field} when ${d.when.field} = ${scalar(d.when.value)}` : d.field;
}

function rowValue(v: unknown): string {
    if (v === null || v === undefined) return 'null';
    if (typeof v === 'string') return str(v);
    if (typeof v === 'number') return num(v);
    if (typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) return `[${v.map(rowValue).join(', ')}]`;
    return `{ ${Object.entries(v as Record<string, unknown>).map(([k, x]) => `${member(k)}: ${rowValue(x)}`).join(', ')} }`;
}

// ---------------------------------------------------------------- lexical helpers

function str(s: string): string {
    return `"${s.replace(/"/g, "'")}"`;
}

function num(n: number | undefined): string {
    if (n === undefined || !Number.isFinite(n)) return '0';
    return String(n);
}

/** 0.72 -> 72%, 0.125 -> 12.5%, 1/3 -> 0.3333333333333333 (exact round trip first). */
function fraction(x: number): string {
    const pct = x * 100;
    const rounded = Math.round(pct * 1e6) / 1e6;
    if (Math.abs(rounded / 100 - x) <= Number.EPSILON * 4 && rounded / 100 === x) return `${rounded}%`;
    return String(x);
}

function duration(d: string): string {
    return /^\d+(\.\d+)?(ms|min|s|h|d|w)$/.test(d) ? d : str(d);
}

function dateOrString(d: string): string {
    return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : str(d);
}

function instantOrString(d: string): string {
    return /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/.test(d) ? d : str(d);
}

function periodKey(k: string): string {
    return /^\d{4}(-(\d{2}(-\d{2})?|W\d{2}|Q[1-4]))?$/.test(k) ? k : str(k);
}

/** A key that the grammar reads as an identifier; anything else is quoted. */
function member(k: string): string {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && !RESERVED.has(k) ? k : str(k);
}

const RESERVED = new Set(['satisfies', 'null']);

/** Scenario and outcome names are identifiers: `orders-h1-2025` becomes `orders_h1_2025`. */
function identifier(name: string): string {
    const cleaned = name.replace(/[^A-Za-z0-9_]/g, '_').replace(/^(\d)/, '_$1');
    return cleaned || 'Scenario';
}

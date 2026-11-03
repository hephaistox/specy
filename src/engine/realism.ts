/**
 * The scenario's realism declarations, checked against the domain and resolved
 * for the generator: the vocabulary (a locale pack, a pack file, word lists for
 * single text fields) and distribution hints. Neither is a fact. The certificate
 * does not verify them beyond the plausibility section, an outcome always wins
 * over a shape, and a declaration that cannot apply is a warning rather than
 * silence (SYN-W013).
 */
import type { DomainIndex, ResolvedPath } from '../domain/index.js';
import { NUMERIC_PRIMITIVES, TEMPORAL_PRIMITIVES } from '../domain/index.js';
import type { Conflicts } from '../check/conflicts.js';
import type { Distribution, Scenario } from '../scenario/model.js';
import { Vocabulary, VocabularyError, builtInLocales, canonicalLocale } from '../vocab/index.js';
import type { EntityPlan } from './plan.js';

export interface RealismPlan {
    vocabulary: Vocabulary;
    /** Word lists by field path. */
    words: Map<string, string[]>;
    /** Distribution hints by field path. */
    hints: Map<string, Distribution>;
}

const SHAPES = new Set(['uniform', 'lognormal', 'zipf']);
const PARAMS: Record<string, string[]> = { uniform: [], lognormal: ['median', 'sigma'], zipf: ['exponent'] };

/** What fixes a column of a generated entity, for SYN-W013. */
export interface ColumnOwner {
    /** An outcome that sets the column's values exactly (share, rate, mix): a shape has nothing left to decide. */
    exact?: string;
    /** An outcome that fixes the column's sum (curve, total, rollup): a shape decides only how it is split. */
    sum?: string;
    /** A given supplies the column. */
    given?: string;
    /** An invariant computes the column from others. */
    derived?: string;
}

/** The pack the scenario names, or the default when it names none it can have (planRealism reports why). */
export function vocabularyOf(scenario: Scenario): Vocabulary {
    const v = scenario.vocabulary;
    try {
        return Vocabulary.resolve(v?.locale, typeof v?.pack === 'object' ? v.pack : undefined);
    } catch {
        return Vocabulary.resolve();
    }
}

export function planRealism(index: DomainIndex, scenario: Scenario, byName: Map<string, EntityPlan>, conflicts: Conflicts, ownerOf: (ep: EntityPlan, column: string) => ColumnOwner): RealismPlan {
    const v = scenario.vocabulary;
    let vocabulary = Vocabulary.resolve();
    if (v?.locale !== undefined && !canonicalLocale(v.locale) && !(typeof v.pack === 'object')) {
        conflicts.error('SYN-E024', `Unknown locale "${v.locale}".`, [`vocabulary: locale ${v.locale}`], { remedy: `Built-in packs: ${builtInLocales().join(', ')}; a language alone (fr, de, en, es, it, nl) names its usual region. For another locale, write a pack file and name it with \`pack\`.` });
    } else if (typeof v?.pack === 'string') {
        conflicts.error('SYN-E024', `The pack file "${v.pack}" was not read.`, [`vocabulary: pack "${v.pack}"`], { remedy: 'The CLI and the MCP server read pack files next to the scenario; in the browser, pass the pack document itself.' });
    } else {
        try {
            vocabulary = Vocabulary.resolve(v?.locale, typeof v?.pack === 'object' ? v.pack : undefined);
        } catch (e) {
            if (!(e instanceof VocabularyError)) throw e;
            conflicts.error('SYN-E024', e.message, [v?.pack ? 'vocabulary: pack' : `vocabulary: locale ${v?.locale}`]);
        }
    }

    const entityOf = (path: string, decl: string): EntityPlan | undefined => {
        const head = path.split('.')[0];
        const ep = byName.get(head);
        if (!ep) {
            conflicts.error(index.rowSource(head) ? 'SYN-E003' : 'SYN-E001', `"${head}" in "${path}" is not a generated entity.`, [decl], {
                remedy: index.rowSource(head) ? `Add a population for ${head}.` : undefined,
            });
        }
        return ep;
    };
    const resolve = (path: string, decl: string): ResolvedPath | undefined => {
        const r = index.resolve(path);
        if (!r || r.segments.length === 0) conflicts.error('SYN-E005', `Path "${path}" does not resolve in the domain.`, [decl]);
        return r && r.segments.length ? r : undefined;
    };

    // --- word lists --------------------------------------------------------------
    const words = new Map<string, string[]>();
    for (const w of v?.words ?? []) {
        const decl = `vocabulary: ${w.field} words${w.file ? ` "${w.file}"` : ''}`;
        if (words.has(w.field)) {
            conflicts.error('SYN-E024', `${w.field} has two word lists.`, [decl]);
            continue;
        }
        const ep = entityOf(w.field, decl);
        const r = resolve(w.field, decl);
        if (!ep || !r) continue;
        const leaf = r.leaf.kind === 'collection' && r.leaf.element ? r.leaf.element : r.leaf;
        if (r.viaReference || !(leaf.kind === 'primitive' && (leaf.primitive === 'string' || leaf.primitive === 'text'))) {
            conflicts.error('SYN-E024', `Words apply to text fields; ${w.field} is ${r.viaReference ? 'reached through a reference' : `a ${r.leaf.raw}`}.`, [decl], {
                remedy: r.viaReference ? 'Declare the list on the entity that owns the field.' : 'Use a distribution for numbers, dates and enums; enum members come from the domain.',
            });
            continue;
        }
        if (w.values === undefined) {
            conflicts.error('SYN-E024', `The word list file "${w.file ?? '?'}" was not read.`, [decl], { remedy: 'The CLI and the MCP server read word list files next to the scenario; elsewhere, give the values inline.' });
            continue;
        }
        const values = w.values.map(x => (typeof x === 'string' ? x.trim() : x)).filter(x => x !== '');
        if (!values.length || values.some(x => typeof x !== 'string')) {
            conflicts.error('SYN-E024', `The word list of ${w.field} must hold at least one text value, and only text.`, [decl]);
            continue;
        }
        const field = r.hops[r.hops.length - 1].field;
        const c = field ? index.constraintsOf(field) : { raw: [] as string[] };
        const offenders: string[] = [];
        let re: RegExp | undefined;
        try {
            re = 'pattern' in c && c.pattern ? new RegExp(c.pattern) : undefined;
        } catch {
            re = undefined;
        }
        for (const x of values as string[]) {
            if ('maxLength' in c && c.maxLength !== undefined && x.length > c.maxLength) offenders.push(`"${x}" is longer than maxLength(${c.maxLength})`);
            else if ('minLength' in c && c.minLength !== undefined && x.length < c.minLength) offenders.push(`"${x}" is shorter than minLength(${c.minLength})`);
            else if (re && !re.test(x)) offenders.push(`"${x}" does not match pattern(${'pattern' in c ? c.pattern : ''})`);
            if (offenders.length > 3) break;
        }
        if (offenders.length) {
            conflicts.error('SYN-E024', `The word list of ${w.field} breaks the field's constraints: ${offenders.slice(0, 3).join('; ')}${offenders.length > 3 ? '; …' : ''}.`, [decl, `${r.root.name}.${r.segments.join('.')} : ${field?.type ?? ''} ${(field?.constraints ?? []).join(' ')}`.trim()]);
            continue;
        }
        const distinct = new Set(values as string[]).size;
        if ('unique' in c && c.unique && ep.mode === 'count' && ep.count !== undefined && distinct < ep.count) {
            conflicts.error('SYN-E024', `${w.field} is unique but its word list has ${distinct} distinct values for ${ep.count} rows.`, [decl, `populations: ${ep.name} count ${ep.count}`], { arithmetic: `${distinct} < ${ep.count}`, remedy: 'Add words, or lower the count.' });
            continue;
        }
        const column = r.column ?? '';
        const own = ownerOf(ep, column);
        if (own.given) conflicts.warning('SYN-W013', `The word list of ${w.field} never applies: ${own.given} supplies the column.`, [decl, own.given]);
        words.set(w.field, values as string[]);
    }

    // --- distribution hints -------------------------------------------------------
    const hints = new Map<string, Distribution>();
    for (const d of scenario.distributions ?? []) {
        const decl = `distributions: ${d.field} ${d.shape}`;
        if (hints.has(d.field)) {
            conflicts.error('SYN-E025', `${d.field} has two distributions.`, [decl]);
            continue;
        }
        if (!SHAPES.has(d.shape)) {
            conflicts.error('SYN-E025', `Unknown shape "${String(d.shape)}".`, [decl], { remedy: 'Shapes: uniform, lognormal, zipf.' });
            continue;
        }
        const extra = (['median', 'sigma', 'exponent'] as const).filter(k => d[k] !== undefined && !PARAMS[d.shape].includes(k));
        if (extra.length) {
            conflicts.error('SYN-E025', `${d.shape} takes ${PARAMS[d.shape].length ? PARAMS[d.shape].join(' and ') : 'no parameter'}, not ${extra.join(' or ')}.`, [decl]);
            continue;
        }
        if (d.sigma !== undefined && !(Number.isFinite(d.sigma) && d.sigma > 0 && d.sigma <= 5)) {
            conflicts.error('SYN-E025', `sigma must be a number in (0, 5], got ${d.sigma}.`, [decl]);
            continue;
        }
        if (d.median !== undefined && !(Number.isFinite(d.median) && d.median > 0)) {
            conflicts.error('SYN-E025', `A lognormal median is a positive number, got ${d.median}.`, [decl]);
            continue;
        }
        if (d.exponent !== undefined && !(Number.isFinite(d.exponent) && d.exponent > 0 && d.exponent <= 5)) {
            conflicts.error('SYN-E025', `A Zipf exponent is a number in (0, 5], got ${d.exponent}.`, [decl]);
            continue;
        }
        const ep = entityOf(d.field, decl);
        const r = resolve(d.field, decl);
        if (!ep || !r) continue;
        const last = r.hops[r.hops.length - 1];
        const reference = (last.reference && r.leaf.kind !== 'collection') || (last.field && r.leaf.kind === 'entity' && r.segments.length === 1) || (r.segments.length === 1 && ep.inferredFks.some(f => f.column === r.segments[0]));
        const refuse = (why: string, remedy?: string) => conflicts.error('SYN-E025', `${d.shape} does not fit ${d.field}: ${why}.`, [decl], remedy ? { remedy } : {});
        if (reference) {
            if (r.segments.length !== 1) refuse('a reference shape is declared on the referencing entity', `Write ${ep.name}.${last.name}.`);
            else if (d.shape === 'lognormal') refuse('a reference takes uniform or zipf (some rows are referenced far more often)');
            else hints.set(d.field, d);
            continue;
        }
        if (r.viaReference || !r.column) {
            refuse('the path crosses a reference', 'Declare the shape on the entity that owns the column.');
            continue;
        }
        const leaf = r.leaf;
        const own = ownerOf(ep, r.column);
        if (own.given) {
            conflicts.warning('SYN-W013', `The ${d.shape} shape of ${d.field} never applies: ${own.given} supplies the column.`, [decl, own.given]);
            continue;
        }
        if (own.derived) {
            conflicts.warning('SYN-W013', `The ${d.shape} shape of ${d.field} never applies: ${own.derived}.`, [decl], { remedy: 'Shape the columns it is computed from instead (for a line price, the order total it is split from).' });
            continue;
        }
        if (leaf.kind === 'primitive' && NUMERIC_PRIMITIVES.has(leaf.name)) {
            const integer = leaf.name === 'int' || leaf.name === 'long';
            const b = index.effectiveBounds(r.root, r.segments.join('.'), false);
            if (d.shape === 'zipf' && !integer) {
                refuse('zipf ranks whole numbers; this is a decimal', 'Use lognormal for skewed amounts.');
                continue;
            }
            if (d.shape === 'zipf' && (b.min === undefined || b.max === undefined) && !own.sum) {
                refuse('zipf needs the field\'s range (min and max)', `Bound ${d.field} in the domain, e.g. range(1, 20).`);
                continue;
            }
            if (d.median !== undefined && ((b.min !== undefined && d.median < b.min) || (b.max !== undefined && d.median > b.max))) {
                conflicts.error('SYN-E025', `The median ${d.median} of ${d.field} lies outside its bounds [${b.min ?? '-∞'}, ${b.max ?? '∞'}].`, [decl, ...b.sources]);
                continue;
            }
            if (own.exact) {
                conflicts.warning('SYN-W013', `The ${d.shape} shape of ${d.field} never applies: ${own.exact} sets the column.`, [decl, own.exact]);
                continue;
            }
            if (own.sum && d.median !== undefined) {
                conflicts.warning('SYN-W013', `The median of ${d.field} is ignored: ${own.sum} fixes the column's sum, so only the shape of the split (sigma) applies.`, [decl, own.sum]);
            }
            hints.set(d.field, d);
            continue;
        }
        if (leaf.kind === 'primitive' && TEMPORAL_PRIMITIVES.has(leaf.name)) {
            if (d.shape !== 'uniform') refuse('dates spread uniformly over the horizon; their periods are set with curves and rates');
            else hints.set(d.field, d);
            continue;
        }
        if (leaf.kind === 'enum') {
            if (d.shape === 'lognormal') refuse('an enum takes zipf (over its members in declared order) or uniform');
            else if (own.exact) conflicts.warning('SYN-W013', `The ${d.shape} shape of ${d.field} never applies: ${own.exact} sets the split exactly.`, [decl, own.exact]);
            else hints.set(d.field, d);
            continue;
        }
        if (leaf.kind === 'primitive' && (leaf.primitive === 'string' || leaf.primitive === 'text')) {
            if (d.shape === 'lognormal') refuse('text takes zipf (over its word list, first word most frequent) or uniform');
            else if (!(v?.words ?? []).some(w => w.field === d.field)) refuse('a text field has a shape only over its word list', `Add \`${d.field} words …\` to the vocabulary.`);
            else hints.set(d.field, d);
            continue;
        }
        refuse(`it is ${leaf.kind === 'primitive' ? `a ${leaf.name}` : `a ${leaf.raw}`}`, 'Shapes apply to numbers, dates, enums, word-listed text and references.');
    }
    return { vocabulary, words, hints };
}

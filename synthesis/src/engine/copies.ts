/**
 * Projections (SYNTH-METAMODEL.md, Copy): a read-only entity whose rows are copies of its source's rows, made at
 * each run of its adapter's schedule, so that it lags its source between runs.
 *
 * Before the projection's rows are generated (`prepareCopy`), the runs are computed from the source's generated
 * rows and walks: at each run, the source rows that exist and satisfy the copy's `where`, with the mapped fields'
 * values. Every source row selected at some run becomes a given row of the projection (its mapped fields supplied,
 * the others drawn by the generator as for any given row). After generation (`finishCopy`), the projection keeps
 * the rows selected at the last run, and the runs are recorded for the generation's log: one `refresh` step per
 * run that changed something.
 *
 * What a run copies: the source row as it stands, its state taken from its walk at the run's instant (a row a
 * walk creates exists from its first step); its other fields at their final value (decision 17's reading).
 */
import type { DomainIndex } from '../domain/index.js';
import { Conflicts } from '../check/conflicts.js';
import type { CopyPinPlan, EntityPlan, Plan } from './plan.js';
import type { WalkResult } from './walk.js';
import { getPath, setPath } from './eval.js';
import { evalPredicate, renderPredicate, type Predicate } from '../scenario/predicate.js';
import type { Stream } from '../rng/stream.js';
import { planGiven } from './givens.js';
import { GenerationInfeasible } from './apportion.js';
import { columnsFor } from './columns.js';

type Row = Record<string, unknown>;

/** What the generator holds of an entity once generated (the fields copies read and change). */
export interface CopyData {
    plan: EntityPlan;
    rows: Row[];
    ids: (string | number)[];
    byId: Map<string | number, Row>;
    parentIds: (string | number | undefined)[];
    childrenOf: Map<string | number, number[]>;
    startAt: (Date | undefined)[];
    walks: (WalkResult | undefined)[];
    pinned: Set<string>[];
    supplied?: Set<string>;
    pinRows?: number[];
}

/** A run of a projection's adapter, as the generation's log reads it: the projection's rows after the run, as table rows. */
export interface RefreshRun {
    at: Date;
    projection: string;
    source: string;
    operation?: string;
    rows: Row[];
}

interface Prepared {
    /** The source rows selected at some run, in the order they were first selected. */
    union: number[];
    /** Per run: its instant, and the source rows it selects with the mapped values they have then. */
    runs: { at: Date; selected: Map<number, Row> }[];
}

const prepared = new WeakMap<EntityPlan, Prepared>();

/** The instants of a projection's runs within the horizon, up to as-of; without a schedule, every instant a source row changes. */
function runInstants(ep: EntityPlan, plan: Plan, source: CopyData): Date[] {
    const copy = ep.copy!;
    const from = plan.horizon.from.getTime();
    const until = Math.min(plan.asOf.getTime(), plan.horizon.to.getTime());
    if (copy.everyMs === undefined) {
        // no schedule: at each change of the source (its rows' first steps and transitions), no lag
        const at = new Set<number>([from]);
        source.walks.forEach((w, i) => {
            for (const s of w?.steps ?? []) if (s.at.getTime() <= until) at.add(s.at.getTime());
            const st = source.startAt[i]?.getTime();
            if (st !== undefined && st <= until) at.add(st);
        });
        return [...at].sort((a, b) => a - b).map(t => new Date(t));
    }
    let first = from;
    if (copy.atMinutes !== undefined) {
        const d = new Date(from);
        first = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) + copy.atMinutes * 60_000;
        while (first < from) first += 86_400_000;
    }
    const out: Date[] = [];
    for (let t = first; t <= until && out.length < 100_000; t += copy.everyMs) out.push(new Date(t));
    return out;
}

/** The source row as it stood at an instant: undefined before it exists; its state from its walk. */
function rowAt(source: CopyData, i: number, at: number): Row | undefined {
    const w = source.walks[i];
    const start = w?.steps[0]?.at.getTime() ?? source.startAt[i]?.getTime();
    if (start !== undefined && start > at) return undefined;
    const field = source.plan.stateField;
    if (!w || !field) return source.rows[i];
    let state: string | undefined;
    for (const s of w.steps) if (s.at.getTime() <= at) state = s.to;
    if (state === undefined) return undefined;
    return { ...source.rows[i], [field]: source.plan.stateLiteral?.[state] ?? state };
}

/** A path on the source row: a field or a member, or a field through one of its references. */
function readSource(index: DomainIndex, source: CopyData, store: Map<string, CopyData>, row: Row, path: string): unknown {
    const segs = path.split('.');
    const ref = source.plan.singleRefs.find(r => (r.reference?.name ?? r.fieldName) === segs[0]);
    if (ref && segs.length > 1) {
        const id = row[ref.column];
        const target = id === null || id === undefined ? undefined : store.get(ref.target)?.byId.get(id as string | number);
        return target ? getPath(target, segs.slice(1)) : null;
    }
    void index;
    return getPath(row, segs);
}

/** A value as a given row spells it: an instant or a date as text, the rest as it is. */
function spelled(v: unknown, date: boolean): unknown {
    if (v instanceof Date) return date ? v.toISOString().slice(0, 10) : v.toISOString();
    return v === undefined ? null : v;
}

/** Compute the runs and make the projection's given rows, before its rows are generated. */
export function prepareCopy(ep: EntityPlan, plan: Plan, index: DomainIndex, store: Map<string, CopyData>, asOf: Date, driftRng?: (field: string, row: number) => Stream): void {
    const copy = ep.copy!;
    const source = store.get(copy.source);
    if (!source) throw new GenerationInfeasible(`${ep.name} copies ${copy.source}, which has no rows.`, {});
    const isDate = new Map(copy.fields.map(f => {
        const r = index.resolve(f.field, ep.construct);
        return [f.field, r?.leaf.kind === 'primitive' && r.leaf.name === 'date'];
    }));
    const runs: Prepared['runs'] = [];
    const firstSeen = new Map<number, number>();
    for (const at of runInstants(ep, plan, source)) {
        const selected = new Map<number, Row>();
        for (let i = 0; i < source.rows.length; i++) {
            const row = rowAt(source, i, at.getTime());
            if (!row) continue;
            if (copy.where && !evalPredicate(copy.where, a => {
                const v = getPath(row, a.path.split('.'));
                return a.op === undefined ? v === true : (String(v) === String(a.value)) === (a.op === '=');
            })) continue;
            const values: Row = {};
            for (const f of copy.fields) {
                if (f.from === undefined) continue;
                let v = spelled(readSource(index, source, store, row, f.from), isDate.get(f.field) ?? false);
                // a deliberate difference the model's map leaves to the copy (`title retyped 10%`): the same rows at every
                // run, each from a stream of its own row and field
                if (f.drift && driftRng) {
                    const st = driftRng(f.field, i);
                    if (f.drift.rate === undefined || st.boolean(f.drift.rate)) {
                        if (f.drift.kind === 'omitted') v = null;
                        else if (f.drift.kind === 'retyped' && typeof v === 'string') v = retype(v, st);
                        else if (f.drift.kind === 'retyped' && typeof v === 'number') v = retypeNumber(v);
                        else if (f.drift.kind === 'mistyped' && (typeof v === 'string' || typeof v === 'number')) v = mistype(v, st);
                    }
                }
                values[f.field] = v;
            }
            selected.set(i, values);
            if (!firstSeen.has(i)) firstSeen.set(i, firstSeen.size);
        }
        runs.push({ at, selected });
    }
    const union = [...firstSeen.keys()];
    // a given row per source row ever selected: the values of the last run that selected it
    const lastValues = new Map<number, Row>();
    for (const r of runs) for (const [i, v] of r.selected) lastValues.set(i, v);
    const rows = union.map(i => {
        const out: Row = {};
        for (const [k, v] of Object.entries(lastValues.get(i)!)) setPath(out, k.split('.'), v);
        return out;
    });
    const conflicts = new Conflicts();
    const t = planGiven(index, ep, { entity: ep.name, rows }, conflicts, asOf, plan.typed);
    if (!t || conflicts.errors.length) {
        throw new GenerationInfeasible(`${copy.decl}: the copied values do not fit ${ep.name}: ${conflicts.errors.map(e => e.message).join(' ')}`, {});
    }
    ep.givenRows = t.rows;
    ep.supplied = t.supplied;
    ep.count = t.rows.length;
    prepared.set(ep, { union, runs });
}

/**
 * Keep the rows the last run selected, and give the runs that changed something to the log, the projection's rows
 * after each as table rows (`refresh` steps). `data` is changed in place.
 */
/** Which source row each copy copies, and the fields: the generation writes the same values from it. */
export interface CopyLink {
    target: string;
    source: string;
    fields: { field: string; from?: string }[];
    operation?: string;
    /** How the generation names the pair: `copied by <adapter>`, `typed again from <source>`. */
    label?: string;
    pairs: [string | number, string | number][];
    /** For a re-entry, aligned with `pairs`: the instant the copy is typed in, and the instant its source row was selected. */
    instants?: { copied: Date; selected: Date }[];
}

export function finishCopy(ep: EntityPlan, data: CopyData, index: DomainIndex, refreshes: RefreshRun[], facts: { kind: string; table?: string; count?: number }[], links: CopyLink[], source: CopyData): void {
    const p = prepared.get(ep);
    if (!p) return;
    const copy = ep.copy!;
    const columns = columnsFor(ep, index);
    const flat = (r: Row): Row => {
        const out: Row = {};
        for (const c of columns) {
            const v = getPath(r, c.path);
            out[c.name] = v === undefined ? null : v;
        }
        return out;
    };
    // the projection's generated row of each source row ever selected, its copied fields as of a run
    const position = new Map(p.union.map((src, k) => [src, k]));
    const versionAt = (k: number, values: Row): Row => {
        const r = { ...data.rows[k] };
        const typed = ep.givenRows?.[k] ?? {};
        for (const [f, v] of Object.entries(values)) {
            // the run saw another value than the last (a state the source left since): it is what the copy held then
            const last = getPath(typed, f.split('.'));
            // an instant or a date is copied as text and held typed: the same when spelled the same
            if (last instanceof Date && typeof v === 'string') {
                if (spelled(last, v.length === 10) === v) continue;
                setPath(r, f.split('.'), new Date(v.length === 10 ? `${v}T00:00:00Z` : v));
                continue;
            }
            if (JSON.stringify(last ?? null) !== JSON.stringify(v ?? null)) setPath(r, f.split('.'), v);
        }
        return r;
    };
    let previous = '';
    for (const run of p.runs) {
        const rows = [...run.selected].map(([src, values]) => flat(versionAt(position.get(src)!, values)));
        const text = JSON.stringify(rows);
        if (text === previous) continue;
        previous = text;
        refreshes.push({ at: run.at, projection: ep.name, source: copy.source, ...(copy.operation ? { operation: copy.operation } : {}), rows });
    }
    // the projection holds what the last run copied
    const last = p.runs[p.runs.length - 1];
    const keep = last ? [...last.selected.keys()].map(src => position.get(src)!) : [];
    const pick = <T>(xs: T[]) => keep.map(k => xs[k]);
    data.rows = keep.map(k => (last ? versionAt(k, last.selected.get(p.union[k])!) : data.rows[k]));
    data.ids = pick(data.ids);
    data.byId = new Map(data.ids.map((id, k) => [id, data.rows[k]]));
    data.parentIds = pick(data.parentIds);
    // a copy begins at the run that created it, the last time it appeared (a row that references it comes after)
    const created = keep.map(k => {
        const src = p.union[k];
        let since: Date | undefined;
        for (let r = p.runs.length - 1; r >= 0 && p.runs[r].selected.has(src); r--) since = p.runs[r].at;
        return since;
    });
    data.startAt = created;
    data.walks = pick(data.walks);
    data.pinned = pick(data.pinned);
    if (ep.givenRows) ep.givenRows = pick(ep.givenRows);
    ep.count = data.rows.length;
    for (const f of facts) if (f.kind === 'row_count' && f.table === ep.table) f.count = data.rows.length;
    links.push({ target: ep.name, source: copy.source, fields: copy.fields, ...(copy.operation ? { operation: copy.operation } : {}), ...(copy.description ? { label: copy.description } : {}), pairs: keep.map((k, j) => [data.ids[j], source.ids[p.union[k]]]) });
}

// ---------------------------------------------------------------------------------------------------------------------
// Re-entries: rows someone types again from another context's, once, after a delay, with the differences hand copies show
// ---------------------------------------------------------------------------------------------------------------------

const reentered = new WeakMap<EntityPlan, { sources: number[]; instants: { copied: Date; selected: Date }[] }>();

/** A text typed again: the same words with a small difference a hand copy shows. */
export function retype(text: string, rng: Stream): string {
    const words = text.split(/\s+/).filter(Boolean);
    const ways: (() => string)[] = [
        () => text.toUpperCase(),
        () => text.toLowerCase(),
        () => text.normalize('NFD').replace(/[\u0300-\u036f]/g, ''),
        () => text.replace(/\s+/g, '  '),
        () => (words.length > 1 ? [...words.slice(1), words[0]].join(' ') : text),
        () => (words.length > 1 ? words.map((w, i) => (i === words.length - 1 && w.length > 4 ? `${w.slice(0, 3)}.` : w)).join(' ') : text),
        () => words.map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' '),
    ];
    // a way that changes the text, else the first that does
    const order = rng.shuffle(ways.map((_, i) => i));
    for (const i of order) {
        const v = ways[i]();
        if (v !== text) return v;
    }
    return `${text} `;
}

/**
 * A number written again by hand: rounded one place coarser (903.75 → 903.8, 903.7 → 904, 128 → 130). A number
 * already round at that place (120, 7) reads the same once retyped.
 */
export function retypeNumber(value: number): number {
    const decimals = (String(value).split('.')[1] ?? '').length;
    if (decimals > 0) return Number(value.toFixed(decimals - 1));
    return Math.abs(value) >= 10 ? Math.round(value / 10) * 10 : value;
}

/** One character or one digit changed. */
export function mistype(value: string | number, rng: Stream): string | number {
    if (typeof value === 'number') {
        const text = String(value);
        const digits = [...text].map((c, i) => (/\d/.test(c) ? i : -1)).filter(i => i >= 0);
        if (!digits.length) return value;
        const at = digits[rng.int(0, digits.length - 1)];
        const d = Number(text[at]);
        // the leading digit of a number of several digits is never typed as 0: 49.9 does not become 9.9
        const leading = at === digits[0] && /\d\d/.test(text.slice(at, at + 2));
        const pool = [...'0123456789'].map(Number).filter(x => x !== d && !(leading && x === 0));
        const next = pool[rng.int(0, pool.length - 1)];
        const v = Number(text.slice(0, at) + String(next) + text.slice(at + 1));
        return Number.isFinite(v) && v !== value ? v : value + 1;
    }
    if (!value.length) return value;
    const at = rng.int(0, value.length - 1);
    const c = value[at];
    const pool = /\d/.test(c) ? '0123456789' : /[A-Z]/.test(c) ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' : 'abcdefghijklmnopqrstuvwxyz';
    let r = pool[rng.int(0, pool.length - 1)];
    if (r === c) r = pool[(pool.indexOf(c) + 1) % pool.length];
    return value.slice(0, at) + r + value.slice(at + 1);
}

/** The first instant a source row exists and satisfies the copy's `where`; undefined when it never does by `until`. */
function selectedAt(source: CopyData, i: number, where: Predicate | undefined, until: number): number | undefined {
    const w = source.walks[i];
    const candidates = new Set<number>();
    const start = w?.steps[0]?.at.getTime() ?? source.startAt[i]?.getTime() ?? 0;
    candidates.add(start);
    for (const s of w?.steps ?? []) candidates.add(s.at.getTime());
    for (const t of [...candidates].sort((a, b) => a - b)) {
        if (t > until) return undefined;
        const row = rowAt(source, i, t);
        if (!row) continue;
        if (!where || evalPredicate(where, a => {
            const v = getPath(row, a.path.split('.'));
            return a.op === undefined ? v === true : (String(v) === String(a.value)) === (a.op === '=');
        })) return t;
    }
    return undefined;
}

/**
 * Make a re-entry's rows before they are generated: one per source row its `where` selects, typed in after a delay
 * drawn in [min, max] (none when that falls after as-of), with the source's values then and the drift. They are the
 * target's pins: fixed values, the copy's instant as their start; the rest is drawn.
 */
export function prepareReentry(ep: EntityPlan, plan: Plan, index: DomainIndex, store: Map<string, CopyData>, rng: Stream, driftRng: (field: string) => Stream): void {
    const r = ep.reentry!;
    const source = store.get(r.source);
    if (!source) throw new GenerationInfeasible(`${ep.name} is typed again from ${r.source}, which has no rows.`, {});
    const until = Math.min(plan.asOf.getTime(), plan.horizon.to.getTime());
    const isDate = new Map(r.fields.map(f => {
        const x = index.resolve(f.field, ep.construct);
        return [f.field, x?.leaf.kind === 'primitive' && x.leaf.name === 'date'];
    }));
    const rows: Row[] = [];
    const sources: number[] = [];
    const starts: Date[] = [];
    const selected: Date[] = [];
    const streams = new Map<string, Stream>();
    const drift = (f: string) => {
        let st = streams.get(f);
        if (!st) streams.set(f, (st = driftRng(f)));
        return st;
    };
    // the pins of the target (`copy of <key>`): the copy of a pinned source row, by that row
    const pinnedCopy = new Map<number, CopyPinPlan>();
    for (const cp of ep.copyPins ?? []) {
        const j = (source.plan.pins ?? []).findIndex(x => x.key === cp.of);
        const row = j >= 0 ? (source.pinRows?.[j] ?? j) : -1;
        if (row < 0 || row >= source.rows.length) throw new GenerationInfeasible(`Pin ${cp.key}: ${cp.of} has no row of ${r.source} to copy.`, {});
        pinnedCopy.set(row, cp);
    }
    const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');
    const pinOf: (CopyPinPlan | undefined)[] = [];
    for (let i = 0; i < source.rows.length; i++) {
        const cp = pinnedCopy.get(i);
        const sel = selectedAt(source, i, r.where, until);
        if (sel === undefined) {
            if (cp) throw new GenerationInfeasible(`Pin ${cp.key}: ${cp.of} is never selected by the copy of ${ep.name} by as-of, so it has no copy.`, {});
            continue;
        }
        const u = rng.uniform();
        let at = Math.floor((sel + r.minMs + u * Math.max(0, r.maxMs - r.minMs)) / 1000) * 1000;
        if (cp) {
            // a pinned copy exists: its delay is drawn as the copy's, no later than as-of
            const lo = sel + r.minMs;
            if (lo > until) throw new GenerationInfeasible(`Pin ${cp.key}: ${cp.of} is selected at ${iso(sel)}, and its copy, typed at the earliest ${iso(lo)}, falls after as-of.`, {});
            at = Math.max(lo, Math.floor((lo + u * Math.max(0, Math.min(sel + r.maxMs, until) - lo)) / 1000) * 1000);
        } else if (at > until) continue;
        const row = rowAt(source, i, at) ?? source.rows[i];
        const out: Row = {};
        for (const f of r.fields) {
            const st = drift(f.field);
            const hit = f.drift?.rate === undefined ? true : st.boolean(f.drift.rate);
            let v: unknown = f.from !== undefined ? spelled(readSource(index, source, store, row, f.from), isDate.get(f.field) ?? false) : null;
            if (f.drift && hit) {
                // drawn on a pinned copy too, so that the other rows' differences do not depend on the pin
                let drifted = v;
                if (f.drift.kind === 'omitted') drifted = null;
                else if (f.drift.kind === 'retyped' && typeof v === 'string') drifted = retype(v, st);
                else if (f.drift.kind === 'retyped' && typeof v === 'number') drifted = retypeNumber(v);
                else if (f.drift.kind === 'mistyped' && (typeof v === 'string' || typeof v === 'number')) drifted = mistype(v, st);
                // a pinned copy says where it differs: its other copied fields are copied as they are
                if (!cp) v = drifted;
            }
            setPath(out, f.field.split('.'), v);
        }
        if (cp) mergeStated(out, cp.values);
        rows.push(out);
        sources.push(i);
        starts.push(new Date(at));
        selected.push(new Date(sel));
        pinOf.push(cp);
    }
    const conflicts = new Conflicts();
    const t = planGiven(index, ep, { entity: ep.name, rows }, conflicts, plan.asOf, plan.typed, { partial: true, rules: () => undefined });
    if (!t || conflicts.errors.length) throw new GenerationInfeasible(`${r.decl}: the values typed again do not fit ${ep.name}: ${conflicts.errors.map(e => e.message).join(' ')}`, {});
    ep.pins = t.rows.map((values, k) => {
        const cp = pinOf[k];
        return {
            key: cp?.key ?? `${ep.name}#${k + 1}`,
            ...(cp ? { order: cp.order } : {}),
            ...(cp?.id !== undefined ? { id: cp.id } : {}),
            values,
            fixed: new Set(Object.keys(values)),
            links: [],
            taken: [],
            ...(cp?.label !== undefined ? { label: cp.label } : {}),
            ...(cp?.description !== undefined ? { description: cp.description } : {}),
            notes: cp?.notes ?? [],
            decl: cp?.decl ?? r.decl,
            startAt: starts[k],
        };
    });
    ep.count = rows.length;
    reentered.set(ep, { sources, instants: starts.map((copied, k) => ({ copied, selected: selected[k] })) });
}

/** A pin's stated values over the copied row: a member path replaces that member, a whole value the whole. */
function mergeStated(out: Row, stated: Record<string, unknown>): void {
    for (const [k, v] of Object.entries(stated)) {
        const cur = out[k];
        if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && cur && typeof cur === 'object' && !Array.isArray(cur) && !(cur instanceof Date)) mergeStated(cur as Row, v as Record<string, unknown>);
        else out[k] = v;
    }
}

/**
 * After a projection's runs: each pin of it (`copy of <key>`) names the copy of a pinned source row, which must be
 * there at the end (the last run before as-of selects it); its label, description and notes go to that row.
 */
export function projectionPins(ep: EntityPlan, links: CopyLink[], source: CopyData): { key: string; order: number; entity: string; id: string | number; label?: string; description?: string; notes: { path?: string; label: string; detail?: string }[]; taken: [] }[] {
    const out: ReturnType<typeof projectionPins> = [];
    const link = links.find(l => l.target === ep.name);
    for (const cp of ep.copyPins ?? []) {
        const j = (source.plan.pins ?? []).findIndex(x => x.key === cp.of);
        const row = j >= 0 ? (source.pinRows?.[j] ?? j) : -1;
        const sourceId = row >= 0 ? source.ids[row] : undefined;
        const pair = sourceId === undefined ? undefined : link?.pairs.find(([, s]) => String(s) === String(sourceId));
        if (!pair) throw new GenerationInfeasible(`Pin ${cp.key}: ${ep.name} holds no copy of ${cp.of} at the end: the last run of its schedule before as-of does not select it${ep.copy?.where ? ` (where ${renderPredicate(ep.copy.where)})` : ''}.`, {});
        out.push({ key: cp.key, order: cp.order, entity: ep.name, id: pair[0], ...(cp.label !== undefined ? { label: cp.label } : {}), ...(cp.description !== undefined ? { description: cp.description } : {}), notes: cp.notes, taken: [] });
    }
    return out;
}

/** After a re-entry's rows are generated: which source row each copies, for the generation's same values. */
export function finishReentry(ep: EntityPlan, data: CopyData, links: CopyLink[], source: CopyData): void {
    const p = reentered.get(ep);
    if (!p) return;
    const r = ep.reentry!;
    links.push({ target: ep.name, source: r.source, fields: r.fields.filter(f => f.from !== undefined).map(f => ({ field: f.field, from: f.from })), label: r.description ?? `typed again from ${r.source}`, pairs: p.sources.map((src, k) => [data.ids[data.pinRows?.[k] ?? k], source.ids[src]]), instants: p.instants });
}

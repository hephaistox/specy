/**
 * `enrich(dataset, options)`: the one asynchronous function of the package (ROADMAP, M15). `generate()` stays
 * synchronous and pure and gives every inferred field its fallback; `enrich` reads the final values of each row and
 * replaces the field by what a language model writes from them, or by what a lock recorded. The host gives the
 * `Inferrer`, as it gives the SQL engine and the stub host: the package ships none and holds no key.
 *
 * Three policies. `off` (the default): fallbacks, no call. `pinned`: the lock alone; a key it lacks takes the
 * fallback and is reported. `live`: the inferrer is asked for the keys the lock lacks, and the lock gains them.
 * What a run writes depends on the dataset and the lock only: `live` then `pinned` write the same bytes.
 */
import type { Dataset, Table } from '../emit/dataset.js';
import { Anchor } from '../rng/anchor.js';
import { inferenceKey, InferenceLock, type LockEntry } from './lock.js';
import { renderPrompt, type InferPlan } from './plan.js';

export type InferencePolicy = 'off' | 'pinned' | 'live';

/** One text asked of the model. */
export interface InferenceRequest {
    key: string;
    field: string;
    /** The prompt with the row's values in place. */
    prompt: string;
    /** The values it carries, by placeholder. */
    values: Record<string, unknown>;
    /** pool: which of the texts for these values this one is, so that a model writes them different. */
    variant?: { index: number; of: number };
    /** row: the identity of the row the text is for. The prompt does not carry it: the host sends it or not. */
    row?: string;
    /** What the text must hold to stand in the field. */
    bounds: { minLength?: number; maxLength?: number; pattern?: string };
    /** 2 when the first answer broke a bound: `refused` says which, `previous` what was answered. */
    attempt: 1 | 2;
    refused?: string;
    previous?: string;
}

/** The host's model: a batch of prompts in, a text for each out, in the same order (null: nothing to say). */
export type Inferrer = (requests: InferenceRequest[]) => Promise<(string | null | undefined)[]> | (string | null | undefined)[];

export interface EnrichOptions {
    policy?: InferencePolicy;
    inferrer?: Inferrer;
    /** The lock, or its text (`<scenario>.inferences.jsonl`). A live run adds to it: `result.lock.print()` is the file to write. */
    lock?: InferenceLock | string;
    /** The name of the host's model: part of every key, so that another model's texts are another lock's. */
    model?: string;
    /** How many prompts one call of the inferrer carries. Default 20. */
    batch?: number;
}

export interface FieldInferences {
    field: string;
    shape: 'pool' | 'row';
    /** The rows that hold a text to infer (an optional field left empty is not one). */
    rows: number;
    /** The distinct texts the rows need: what a live run with an empty lock asks for. */
    texts: number;
    /** The rows that hold an inferred text. */
    inferred: number;
    /** The rows that keep the fallback: no text for their key, a text that breaks a bound, a row beyond the limit. */
    fallback: number;
    /** The rows whose text was asked twice. */
    retried: number;
    /** What each prompt sends: the placeholder, and the given file its values come from when one supplies them. */
    sends: { path: string; from: string; given?: string }[];
}

export interface InferenceReport {
    policy: InferencePolicy;
    /** The prompts sent to the inferrer by this run (0 unless `live`), and the calls that carried them. */
    asked: number;
    calls: number;
    /** The keys the lock lacks, under `pinned`: their rows keep the fallback. */
    missing: number;
    fields: FieldInferences[];
}

export interface EnrichResult {
    dataset: Dataset;
    lock: InferenceLock;
    report: InferenceReport;
}

/** Why a text does not stand in the field, or undefined when it does. */
export function boundBroken(text: unknown, bounds: InferPlan['bounds']): string | undefined {
    if (typeof text !== 'string') return 'no text';
    if (!text.trim()) return 'an empty text';
    if (bounds.minLength !== undefined && text.length < bounds.minLength) return `shorter than minLength(${bounds.minLength})`;
    if (bounds.maxLength !== undefined && text.length > bounds.maxLength) return `longer than maxLength(${bounds.maxLength})`;
    if (bounds.pattern !== undefined && !new RegExp(`^(?:${bounds.pattern})$`, 'u').test(text)) return `not matching pattern(${bounds.pattern})`;
    return undefined;
}

const plain = (v: unknown): unknown => (v instanceof Date ? v.toISOString().replace(/\.000Z$/, 'Z') : v === undefined ? null : v);

interface RowWork {
    row: Record<string, unknown>;
    /** The row's identity, as text. */
    id?: string;
    values: Record<string, unknown>;
    /** row: its one key. pool: the key of the text it draws. */
    key: string;
    variant?: number;
    /** Beyond the limit of a per-row inference: the fallback stands. */
    beyond?: boolean;
}

interface FieldWork {
    plan: InferPlan;
    table: Table;
    rows: RowWork[];
    /** Every text the field needs, each once: a pool's are all of its variants, drawn or not; a row's is its own. */
    wanted: Map<string, { values: Record<string, unknown>; variant?: number; row?: string }>;
}

/** What each inferred field needs, read from the dataset: the values each row's prompt carries, and its key. */
function workOf(dataset: Dataset, plans: readonly InferPlan[], model: string): FieldWork[] {
    const anchor = new Anchor(dataset.manifest.seed);
    const tables = new Map(dataset.tables.map(t => [t.name, t]));
    const byIdentity = new Map<string, Map<string, Record<string, unknown>>>();
    const rowOf = (table: string, id: unknown): Record<string, unknown> | undefined => {
        let m = byIdentity.get(table);
        if (!m) {
            m = new Map();
            const t = tables.get(table);
            const idColumn = t?.columns.find(c => c.role === 'identity')?.name;
            if (t && idColumn) for (const r of t.rows) m.set(String(r[idColumn]), r);
            byIdentity.set(table, m);
        }
        return id === null || id === undefined ? undefined : m.get(String(id));
    };
    const out: FieldWork[] = [];
    for (const plan of plans) {
        const table = tables.get(plan.table);
        if (!table) continue;
        const idColumn = table.columns.find(c => c.role === 'identity')?.name;
        const work: FieldWork = { plan, table, rows: [], wanted: new Map() };
        table.rows.forEach((row, i) => {
            // the deterministic pass decides whether the field is there: an optional field left empty stays empty
            if (row[plan.column] === null || row[plan.column] === undefined) return;
            const values: Record<string, unknown> = {};
            for (const s of plan.sources) {
                const holder = s.through ? rowOf(s.table, row[s.through]) : row;
                values[s.path] = plain(holder?.[s.column]);
            }
            const id = idColumn ? String(row[idColumn]) : String(i);
            if (plan.shape === 'row') {
                // a text of its own for each row, up to the limit: the rows beyond it keep the fallback
                const key = inferenceKey(model, plan.field, plan.prompt, values, undefined, id);
                const beyond = plan.limit !== undefined && work.wanted.size >= plan.limit;
                if (!beyond) work.wanted.set(key, { values, row: id });
                work.rows.push({ row, id, values, key, ...(beyond ? { beyond } : {}) });
                return;
            }
            // a pool: the texts of these values, written once; the row draws one from its own stream
            for (let v = 0; v < plan.count; v++) {
                const k = inferenceKey(model, plan.field, plan.prompt, values, v);
                if (!work.wanted.has(k)) work.wanted.set(k, { values, variant: v });
            }
            const variant = anchor.stream('infer', plan.field, idColumn ? String(row[idColumn]) : i).int(0, plan.count - 1);
            work.rows.push({ row, id, values, key: inferenceKey(model, plan.field, plan.prompt, values, variant), variant });
        });
        out.push(work);
    }
    return out;
}

/**
 * What an inference would ask, before any call is made: for each field, the rows, the distinct texts a live run with
 * an empty lock asks for, and what each prompt sends. `check` states it; `off` and `pinned` send nothing.
 */
export function inferenceEstimate(dataset: Dataset, options: Pick<EnrichOptions, 'model' | 'lock'> = {}): { field: string; shape: 'pool' | 'row'; rows: number; texts: number; toAsk: number; sends: FieldInferences['sends'] }[] {
    const model = options.model ?? 'model';
    const lock = typeof options.lock === 'string' ? InferenceLock.parse(options.lock) : (options.lock ?? new InferenceLock());
    return workOf(dataset, dataset.inferences ?? [], model).map(w => ({
        field: w.plan.field,
        shape: w.plan.shape,
        rows: w.rows.length,
        texts: w.wanted.size,
        toAsk: [...w.wanted.keys()].filter(k => !lock.get(k)).length,
        sends: sendsOf(w.plan),
    }));
}

const sendsOf = (plan: InferPlan): FieldInferences['sends'] => plan.sources.map(s => ({ path: s.path, from: `${s.entity}.${s.column}`, ...(s.given ? { given: s.given } : {}) }));

/** The dataset with each inferred field replaced by its lock's text where there is one that fits; the report of it. */
function apply(dataset: Dataset, work: FieldWork[], lock: InferenceLock, policy: InferencePolicy, asked: number, calls: number, model: string): { dataset: Dataset; report: InferenceReport } {
    const fields: FieldInferences[] = [];
    const cells: NonNullable<Dataset['inferredCells']> = [];
    const used = new Set<string>();
    const replaced = new Map<Table, Table>();
    let missing = 0;
    for (const w of work) {
        const stats: FieldInferences = { field: w.plan.field, shape: w.plan.shape, rows: w.rows.length, texts: w.wanted.size, inferred: 0, fallback: 0, retried: 0, sends: sendsOf(w.plan) };
        const lacked = new Set<string>();
        const next = new Map<Record<string, unknown>, Record<string, unknown>>();
        const idColumn = w.table.columns.find(c => c.role === 'identity')?.name;
        const ids = new Set<string>();
        for (const r of w.rows) {
            const entry = r.beyond ? undefined : lock.get(r.key);
            if (!r.beyond && !entry) lacked.add(r.key);
            if (entry?.attempts === 2) stats.retried++;
            // a text of the lock is held to the field's bounds as an answer is: a lock edited by hand writes no text the field refuses
            if (entry && typeof entry.text === 'string' && !boundBroken(entry.text, w.plan.bounds)) {
                next.set(r.row, { ...r.row, [w.plan.column]: entry.text });
                if (idColumn) ids.add(String(r.row[idColumn]));
                used.add(entry.key);
                stats.inferred++;
            } else stats.fallback++;
        }
        missing += lacked.size;
        fields.push(stats);
        if (ids.size) cells.push({ entity: w.plan.entity, slot: w.plan.field.slice(w.plan.entity.length + 1), ids });
        const base = replaced.get(w.table) ?? w.table;
        const from = w.table.rows;
        replaced.set(w.table, { ...base, rows: base.rows.map((row, i) => next.get(from[i]) ? { ...row, [w.plan.column]: next.get(from[i])![w.plan.column] } : row) });
    }
    const byColumn = new Map(fields.map((f, i) => [`${work[i].plan.table}\u0000${work[i].plan.column}`, f]));
    const out: Dataset = {
        ...dataset,
        tables: dataset.tables.map(t => replaced.get(t) ?? t),
        ...(cells.length ? { inferredCells: cells } : {}),
        // what a recipe names the texts by: the lock's digest, whatever the file is called
        inferenceLock: { sha256: lock.digest(), model, texts: used.size },
        manifest: {
            ...dataset.manifest,
            tables: dataset.manifest.tables.map(t => ({
                ...t,
                columns: t.columns.map(c => {
                    const f = byColumn.get(`${t.name}\u0000${c.name}`);
                    return f ? { ...c, inferred: { shape: f.shape, rows: f.inferred, fallback: f.fallback, retried: f.retried } } : c;
                }),
            })),
        },
    };
    return { dataset: out, report: { policy, asked, calls, missing: policy === 'pinned' ? missing : 0, fields } };
}

/** The request of one text: the prompt with its values in place, and what the text must hold. */
function requestOf(plan: InferPlan, key: string, x: { values: Record<string, unknown>; variant?: number; row?: string }): InferenceRequest {
    return { key, field: plan.field, prompt: renderPrompt(plan.prompt, x.values), values: x.values, ...(x.variant !== undefined ? { variant: { index: x.variant, of: plan.count } } : {}), ...(x.row !== undefined ? { row: x.row } : {}), bounds: plan.bounds, attempt: 1 };
}

/**
 * The texts asked of the host's model, and the lock given what it answered: a text that breaks a bound is asked
 * again once, then the lock records that nothing stands (`text: null`), and nobody is asked a third time. The
 * requests the lock already answers are not sent.
 */
export async function askInferences(requests: readonly InferenceRequest[], lock: InferenceLock, inferrer: Inferrer, options: { model?: string; batch?: number } = {}): Promise<{ asked: number; calls: number }> {
    const model = options.model ?? 'model';
    const size = Math.max(1, options.batch ?? 20);
    let asked = 0;
    let calls = 0;
    const ask = async (list: InferenceRequest[]): Promise<(string | null | undefined)[]> => {
        const answers: (string | null | undefined)[] = [];
        for (let i = 0; i < list.length; i += size) {
            const batch = list.slice(i, i + size);
            const got = await inferrer(batch);
            if (!Array.isArray(got) || got.length !== batch.length) throw new Error(`enrich: the inferrer answered ${Array.isArray(got) ? got.length : 'no'} texts for ${batch.length} prompts`);
            answers.push(...got);
            calls++;
        }
        asked += list.length;
        return answers;
    };
    const first = requests.filter(q => !lock.get(q.key));
    if (!first.length) return { asked, calls };
    const entryOf = (q: InferenceRequest, text: string | null, more: Partial<LockEntry> = {}): LockEntry => ({ key: q.key, field: q.field, model, values: q.values, ...(q.variant ? { variant: q.variant.index } : {}), ...(q.row !== undefined ? { row: q.row } : {}), text, ...more });
    const answers = await ask(first);
    const again: InferenceRequest[] = [];
    first.forEach((q, i) => {
        const broken = boundBroken(answers[i], q.bounds);
        if (!broken) lock.add(entryOf(q, answers[i] as string));
        else again.push({ ...q, attempt: 2, refused: broken, ...(typeof answers[i] === 'string' ? { previous: answers[i] as string } : {}) });
    });
    if (again.length) {
        const second = await ask(again);
        again.forEach((q, i) => {
            const broken = boundBroken(second[i], q.bounds);
            lock.add(broken ? entryOf(q, null, { refused: broken, attempts: 2 }) : entryOf(q, second[i] as string, { attempts: 2 }));
        });
    }
    return { asked, calls };
}

/**
 * One inferred slot of one row, as a twin reads it (M16): the row, the slot, the fallback the deterministic pass
 * gave it, and the request whose answer the lock holds under `key`.
 */
export interface InferenceCell {
    entity: string;
    /** The row's identity, as text. */
    id: string;
    slot: string;
    fallback: unknown;
    key: string;
    request: InferenceRequest;
}

/** Every inferred slot of a dataset, row by row: the keys `enrich` reads, so that a twin and a run share one lock. */
export function inferenceCells(dataset: Dataset, options: Pick<EnrichOptions, 'model'> = {}): InferenceCell[] {
    const out: InferenceCell[] = [];
    for (const w of workOf(dataset, dataset.inferences ?? [], options.model ?? 'model')) {
        const slot = w.plan.field.slice(w.plan.entity.length + 1);
        for (const r of w.rows) {
            if (r.beyond || r.id === undefined) continue;
            out.push({ entity: w.plan.entity, id: r.id, slot, fallback: r.row[w.plan.column], key: r.key, request: requestOf(w.plan, r.key, { values: r.values, ...(r.variant !== undefined ? { variant: r.variant } : { row: r.id }) }) });
        }
    }
    return out;
}

/**
 * The dataset with its inferred fields written (see the module comment). The dataset is one `generate` gave: it
 * carries the plan of its inferences. Nothing else of it changes: no other column, no fact, no question.
 */
export async function enrich(dataset: Dataset, options: EnrichOptions = {}): Promise<EnrichResult> {
    const policy = options.policy ?? 'off';
    const model = options.model ?? 'model';
    const lock = typeof options.lock === 'string' ? InferenceLock.parse(options.lock) : (options.lock ?? new InferenceLock());
    const plans = dataset.inferences ?? [];
    if (policy === 'off' || !plans.length) return { dataset, lock, report: { policy, asked: 0, calls: 0, missing: 0, fields: [] } };
    const work = workOf(dataset, plans, model);
    let asked = 0;
    let calls = 0;
    if (policy === 'live') {
        if (!options.inferrer) throw new Error('enrich: the live policy asks a model: give an `inferrer`, or use `pinned` with a lock');
        for (const w of work) {
            const requests: InferenceRequest[] = [];
            for (const [key, x] of w.wanted) if (!lock.get(key)) requests.push(requestOf(w.plan, key, x));
            const done = await askInferences(requests, lock, options.inferrer, { model, batch: options.batch });
            asked += done.asked;
            calls += done.calls;
        }
    }
    return { ...apply(dataset, work, lock, policy, asked, calls, model), lock };
}

/** `enrich` under `pinned`, without waiting: the lock alone decides, no model is asked (what a recipe runs again). */
export function enrichPinned(dataset: Dataset, lock: InferenceLock | string, options: Pick<EnrichOptions, 'model'> = {}): { dataset: Dataset; report: InferenceReport } {
    const held = typeof lock === 'string' ? InferenceLock.parse(lock) : lock;
    const plans = dataset.inferences ?? [];
    if (!plans.length) return { dataset, report: { policy: 'pinned', asked: 0, calls: 0, missing: 0, fields: [] } };
    return apply(dataset, workOf(dataset, plans, options.model ?? 'model'), held, 'pinned', 0, 0, options.model ?? 'model');
}

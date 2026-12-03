/**
 * The twin: a model served as its API (ROADMAP, M14).
 *
 * A world is seeded once (a generation given, or one generated from a scenario), then every request is the
 * interpreter's: a route bound to a command applies it and appends its step, accepted or refused; a route bound to
 * a read or a list reads the state the steps left. The routes are those of an OpenAPI description, bound by a twin
 * document. Pure and browser-safe: the one entry is `fetch(request)`, on the Fetch API's types.
 */
import { DomainIndex, type TypeInfo } from '../domain/index.js';
import type { ConstructModel, DomainModel } from '../domain/model.js';
import type { Generation, GenerationRef, GenerationStep } from '../emit/generation.js';
import { allIndividuals, modelDigest, toGeneration } from '../emit/generation.js';
import { generate as generateDataset } from '../engine/generate.js';
import { applyCommand, applyCommandInferring, clockOf, dueNow, evaluate, exactOption, runUntil, runUntilInferring, withLoggedStates, type InferringOptions, type RunEnv } from '../interpreter/index.js';
import { askInferences, boundBroken, inferenceCells, InferenceLock, type InferenceCell, type InferencePolicy, type Inferrer } from '../infer/index.js';
import { handlersOf } from '../interpreter/model.js';
import { idText, State } from '../interpreter/state.js';
import { patternGenerator, RegexUnsupported } from '../kinds/regex.js';
import { Anchor } from '../rng/anchor.js';
import type { Stream } from '../rng/stream.js';
import { parseDuration, parseScenario } from '../scenario/load.js';
import type { Scenario } from '../scenario/model.js';
import { starterScenario } from '../scenario/starter.js';
import { VERSION } from '../version.js';
import { DEFAULT_ERROR_BODY, DEFAULT_STATUS, isCommandBinding, isUnbound, parseTwin, type TwinCommandBinding, type TwinDocument, type TwinRefusal, type TwinSource, type TwinView } from './document.js';
import { matchRoute, readOpenApi, successStatus, type Api, type ApiOperation } from './openapi.js';
import { upperSnake, Wire } from './wire.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** What a session holds between two requests: its generation, and its clock (R1.5). */
export interface TwinState {
    generation: Generation;
    clock: string;
}

/** Where the sessions are kept: memory when none is given (`fileStore` of `specy-synthy/node` keeps them in a folder). */
export interface TwinStore {
    load(session: string): TwinState | undefined | Promise<TwinState | undefined>;
    save(session: string, state: TwinState): void | Promise<void>;
    drop?(session: string): void | Promise<void>;
}

export interface TwinOptions {
    /** The twin document (parsed JSON or YAML). */
    twin: unknown;
    /** The OpenAPI description (parsed). */
    openapi: unknown;
    /** The seeded world, given: taken as it is. */
    generation?: Generation;
    /** The scenario the world is generated from, in its JSON form; left out with no generation, the starter scenario. */
    scenario?: unknown;
    /** The same scenario, already read (a `.synth` file the command line parsed), in place of `scenario`. */
    parsed?: Scenario;
    /** `empty`: no instance and no step, in place of a generated world. */
    world?: 'empty';
    seed?: string | number;
    /** The instant an empty world starts at, and the month a starter world ends before; left out, now. */
    asOf?: string;
    /** Where the model's written stubs are, and the host that runs them: the interpreter's own (R11.9). Never a request's. */
    env?: RunEnv;
    /** `manual` (the default) moves only when told; `wall` follows `now` and runs what fell due before each request. */
    clock?: 'manual' | 'wall';
    now?: () => Date | string;
    /** The header that names a session; `x-twin-session` when left out. */
    sessionHeader?: string;
    /** The prefix of the control routes (`/_twin`): the clock, reset, the snapshot, the log's tail, what is due. None when left out. */
    control?: string;
    store?: TwinStore;
    /**
     * `planned`: the world as the scenario's plan gives it, its history not run through the interpreter (its steps
     * say `exact: false`), for a model whose rules the generator does not plan yet. `exact` when left out.
     */
    history?: 'exact' | 'planned';
    /**
     * The fields of the scenario a language model writes (`vocabulary.infers`, M15), read when read (M16). `off`
     * (the default): every one holds its fallback. `pinned`: an instance is read with the texts the lock holds.
     * `live`: the first read of one instance asks the host's `inferrer` for the texts of its per-row fields that
     * the lock lacks, in one call; a list asks nothing, and a pool is read from the lock alone. The lock is the
     * memo: a read appends no step and changes no slot. Needs the world of a scenario (the keys are its rows').
     */
    inferences?: { policy?: InferencePolicy; inferrer?: Inferrer; lock?: InferenceLock | string; model?: string };
}

export interface CommandResult {
    /** The step the command appended; none when the model has no single handler for it (`error`). */
    step?: GenerationStep;
    accepted: boolean;
    error?: { code: string; message: string };
}

export interface TwinSession {
    readonly name: string;
    /** A command with its arguments as the model holds them (`{ value: "acme" }` for a value of one member). */
    command(name: string, args?: Record<string, unknown>, opts?: { operation?: string; at?: string }): Promise<CommandResult>;
    /** An instance as the generation holds it, with the state its machines are in; `null` when there is none. */
    read(ref: { $ref: string; id: unknown; $context?: string }): Promise<Record<string, unknown> | null>;
    /** Every instance of an entity, children included, in the order they were created. */
    list(entity: string): Promise<Record<string, unknown>[]>;
    /** Move the clock: run what falls due up to an instant (`to`) or after a duration (`by`: `P1D`, `90 min`). */
    advance(opts: { to?: string; by?: string }): Promise<{ clock: string; steps: number }>;
    /** A new session that starts from this one's state. */
    fork(name: string): Promise<TwinSession>;
    /** The session's generation document, as `reexecute` and `replay` read it. */
    snapshot(): Promise<Generation>;
    clock(): Promise<string>;
    /** Back to the seeded world. */
    reset(): Promise<void>;
    fetch(input: Request | string | URL, init?: RequestInit): Promise<Response>;
}

export interface Twin extends TwinSession {
    /** The session of a name: a fork of the seeded world made on first use. */
    session(name: string): TwinSession;
    readonly api: Api;
    readonly document: TwinDocument;
    /** The lock of the texts read so far (`lock.print()` is the file to keep), the prompts asked and the calls that carried them. */
    inferences(): { lock: InferenceLock; asked: number; calls: number };
}

/** A world with nothing in it: the generation a twin starts from when it is given none and asked for `empty`. */
export function emptyWorld(model: DomainModel | DomainIndex, opts: { seed?: string | number; asOf?: string; name?: string } = {}): Generation {
    const index = model instanceof DomainIndex ? model : new DomainIndex(model);
    const asOf = opts.asOf ?? new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    return {
        $schema: 'https://specy.ai/schemas/generation/1.json',
        name: opts.name ?? 'twin',
        kind: 'story',
        synthetic: true,
        createdAt: asOf,
        createdBy: `specy-synthy ${VERSION}`,
        model: { digest: modelDigest(index.model) },
        recipe: { tool: 'specy-synthy', version: VERSION, seed: String(opts.seed ?? '0'), asOf },
        individuals: [],
        log: [],
    };
}

/** The world a scenario gives: generated once, its planned history run through the interpreter with the stubs of `env` (`history: 'planned'`: taken as planned). */
export function seededWorld(model: DomainModel | DomainIndex, opts: { scenario?: unknown; parsed?: Scenario; seed?: string | number; asOf?: string; env?: RunEnv; history?: 'exact' | 'planned' } = {}): Generation {
    return worldOf(model, opts).generation;
}

/** The same, with the dataset it was made from: what names the rows a language model writes a field of. */
function worldOf(model: DomainModel | DomainIndex, opts: { scenario?: unknown; parsed?: Scenario; seed?: string | number; asOf?: string; env?: RunEnv; history?: 'exact' | 'planned' } = {}): { generation: Generation; dataset: ReturnType<typeof generateDataset> } {
    const index = model instanceof DomainIndex ? model : new DomainIndex(model);
    let json = opts.scenario;
    if (typeof json === 'string') json = JSON.parse(json);
    const given = opts.parsed ?? (json !== undefined ? parseScenario(json) : undefined);
    const scenario = given ?? starterScenario(index, { ...(opts.seed !== undefined ? { seed: opts.seed } : {}), ...(opts.asOf ? { until: new Date(opts.asOf) } : {}) });
    const dataset = generateDataset(index, scenario, given && opts.seed !== undefined ? { seed: opts.seed } : {});
    const generation = toGeneration(dataset, index, { name: 'twin', createdAt: dataset.manifest.asOf, ...(opts.history === 'planned' ? {} : { exact: exactOption(index, json ?? scenario, opts.env ?? {}) }) });
    return { generation, dataset };
}

interface Committed extends TwinState {
    /** The writes of the session, one at a time: each waits for the one before. */
    tail: Promise<unknown>;
}

interface RequestParts {
    path: Record<string, string>;
    query: URLSearchParams;
    headers: Headers;
    body: unknown;
}

class TwinError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) {
        super(message);
    }
}

export function createTwin(model: DomainModel | DomainIndex, options: TwinOptions): Twin {
    const index = model instanceof DomainIndex ? model : new DomainIndex(model);
    const document = parseTwin(options.twin);
    const api = readOpenApi(options.openapi);
    const base = (document.base ?? api.base).replace(/\/+$/, '');
    const contexts = [...index.classesOfContext.keys()];
    const context = document.context ?? (contexts.length === 1 ? contexts[0] : undefined);
    const wire = new Wire(index, { ...document, context });
    const env: RunEnv = options.env ?? {};
    const header = (options.sessionHeader ?? 'x-twin-session').toLowerCase();
    const control = options.control?.replace(/\/+$/, '');
    const now = (): string => {
        const n = options.now ? options.now() : new Date();
        return (n instanceof Date ? n.toISOString() : new Date(n).toISOString()).replace(/\.000Z$/, 'Z');
    };

    let seeded: TwinState | undefined;
    const seed = (): TwinState => {
        if (!seeded) {
            const generation =
                options.generation ??
                (options.world === 'empty'
                    ? emptyWorld(index, { seed: options.seed, asOf: options.asOf ?? (options.clock === 'wall' ? now() : undefined) })
                    : fromScenario());
            seeded = { generation, clock: clockOf(generation, env) };
        }
        return seeded;
    };
    /** The scenario's world; with it, the slots a language model writes, by instance. */
    const fromScenario = (): Generation => {
        const made = worldOf(index, { scenario: options.scenario, ...(options.parsed ? { parsed: options.parsed } : {}), seed: options.seed, asOf: options.asOf, env, history: options.history });
        if (inferring) {
            cells = new Map();
            for (const c of inferenceCells(made.dataset, { model: inferenceModel })) {
                const k = `${c.entity}\u0000${c.id}`;
                const list = cells.get(k);
                if (list) list.push(c);
                else cells.set(k, [c]);
            }
        }
        return made.generation;
    };

    // -----------------------------------------------------------------------------------------------------------------
    // The texts a language model writes (M16): read when read, kept in the lock
    // -----------------------------------------------------------------------------------------------------------------

    const inferring = options.inferences && (options.inferences.policy ?? 'off') !== 'off' ? options.inferences : undefined;
    if (inferring?.policy === 'live' && !inferring.inferrer) throw new Error('a twin under the live policy asks a model: give `inferences.inferrer`, or use `pinned` with a lock');
    const inferenceModel = options.inferences?.model ?? 'model';
    const lock = typeof options.inferences?.lock === 'string' ? InferenceLock.parse(options.inferences.lock) : (options.inferences?.lock ?? new InferenceLock());
    let cells: Map<string, InferenceCell[]> | undefined;
    /**
     * Under `live`, the model also answers the stubs a prompt stands for (`<Owner>.<operation>.prompt.md`): its
     * answers are kept by call while a step runs again, and stay in the step's `calls`.
     */
    const stubModel: InferringOptions | undefined = inferring?.policy === 'live' ? { inferrer: inferring.inferrer!, model: inferenceModel, lock: new InferenceLock() } : undefined;
    /** The environment a step runs in at an instant: one object for one instant, so that the stubs are read once while the clock stands. */
    const envs = new Map<string, RunEnv>();
    const envAt = (clock: string): RunEnv => {
        let e = envs.get(clock);
        if (!e) {
            if (envs.size >= 64) envs.clear();
            e = { ...env, clock, ...(stubModel ? { answers: stubModel.lock } : {}) };
            envs.set(clock, e);
        }
        return e;
    };
    const told = { asked: 0, calls: 0 };
    /** The inferred slots of an instance that still hold what the deterministic pass gave them: a step that wrote one has the last word. */
    const cellsOf = (ind: Obj): InferenceCell[] => {
        if (!inferring) return [];
        seed();
        return (cells?.get(`${String(ind.$entity)}\u0000${idText(ind.$id)}`) ?? []).filter(c => ind[c.slot] === c.fallback);
    };
    /** An instance as it is read: each inferred slot with the text the lock holds for it, the fallback where it holds none. */
    const dress = <T extends Obj | undefined>(ind: T): T => {
        if (!inferring || !ind) return ind;
        let out: Obj | undefined;
        for (const c of cellsOf(ind)) {
            const e = lock.get(c.key);
            if (!e || typeof e.text !== 'string' || boundBroken(e.text, c.request.bounds)) continue;
            out ??= { ...ind };
            out[c.slot] = e.text;
        }
        return (out ?? ind) as T;
    };
    let filling: Promise<unknown> = Promise.resolve();
    /** Under `live`, the per-row texts of one instance that the lock lacks, asked in one call; one instance at a time, so that none is asked twice. */
    const fill = (ind: Obj | undefined): Promise<void> => {
        if (!ind || inferring?.policy !== 'live') return Promise.resolve();
        const run = filling.then(async () => {
            const requests = cellsOf(ind).filter(c => c.request.row !== undefined && !lock.get(c.key)).map(c => c.request);
            if (!requests.length) return;
            const done = await askInferences(requests, lock, inferring.inferrer!, { model: inferenceModel, batch: requests.length });
            told.asked += done.asked;
            told.calls += done.calls;
        });
        filling = run.catch(() => undefined);
        return run;
    };

    const sessions = new Map<string, Committed | Promise<Committed>>();
    const open = async (name: string): Promise<Committed> => {
        let s = sessions.get(name);
        if (!s) {
            s = (async () => {
                const stored = options.store ? await options.store.load(name) : undefined;
                const c: Committed = { ...(stored ?? seed()), tail: Promise.resolve() };
                sessions.set(name, c);
                return c;
            })();
            sessions.set(name, s);
        }
        return s;
    };
    /** One writer at a time (a read takes the last committed state without waiting). */
    const write = async <T>(name: string, fn: (s: Committed) => T | Promise<T>): Promise<T> => {
        const s = await open(name);
        const run = s.tail.then(async () => {
            const before = s.generation;
            const clock = s.clock;
            const out = await fn(s);
            if (options.store && (s.generation !== before || s.clock !== clock)) await options.store.save(name, { generation: s.generation, clock: s.clock });
            return out;
        });
        s.tail = run.catch(() => undefined);
        return run;
    };
    /** A wall clock follows the host's instant: what fell due since the last request runs first. */
    const catchUp = async (s: Committed): Promise<void> => {
        if (options.clock !== 'wall') return;
        const t = now();
        if (Date.parse(t) > Date.parse(s.clock)) await advanceTo(s, t);
    };
    const advanceTo = async (s: Committed, until: string): Promise<number> => {
        const before = s.generation.log?.length ?? 0;
        const r = stubModel ? await runUntilInferring(index, s.generation, { until }, envAt(s.clock), stubModel) : runUntil(index, s.generation, { until }, envAt(s.clock));
        s.generation = r.generation;
        s.clock = r.clock ?? until;
        return (s.generation.log?.length ?? 0) - before;
    };

    // -----------------------------------------------------------------------------------------------------------------
    // Reading the state
    // -----------------------------------------------------------------------------------------------------------------

    interface Reader {
        get(ref: { $ref: string; id: unknown; $context?: string }): Obj | undefined;
        all(entity: string): Obj[];
        /** What a list view sorted, kept while the generation stands: a list read twice is sorted once. */
        sorted: Map<object, Obj[]>;
    }
    const readers = new WeakMap<Generation, Reader>();
    /**
     * What a request reads of a generation. The state a machine without a state field is in is kept in the log
     * (R1.4): an instance is read with it. One instance is looked up in the state the next step runs on, at the
     * cost of what the last step changed; every instance is read only by a list, once per generation.
     */
    const reader = (g: Generation): Reader => {
        let r = readers.get(g);
        if (!r) {
            const roots = (g.individuals ?? []) as unknown as Obj[];
            const log = g.log ?? [];
            let state: State | undefined;
            let flat: Obj[] | undefined;
            r = {
                get: ref => {
                    state ??= new State(index.view(context), roots as never, context);
                    const hit = state.get({ ...ref, ...(ref.$context === undefined && context !== undefined ? { $context: context } : {}) });
                    return hit ? (withLoggedStates(index, [hit as never], log)[0] as unknown as Obj) : undefined;
                },
                all: entity => {
                    flat ??= allIndividuals({ individuals: withLoggedStates(index, roots as never, log) }).map(f => f.individual as Obj);
                    return flat.filter(i => i.$entity === entity);
                },
                sorted: new Map(),
            };
            readers.set(g, r);
        }
        return r;
    };

    const entityType = (name: string): TypeInfo => ({ kind: 'entity', name, raw: name });

    // -----------------------------------------------------------------------------------------------------------------
    // Sources: where a value of the request comes from
    // -----------------------------------------------------------------------------------------------------------------

    const mint = (type: TypeInfo, rng: Stream): unknown => {
        if (type.kind === 'value') {
            const fields = index.values.get(type.name)?.fields ?? [];
            if (fields.length !== 1) return undefined;
            const c = index.constraintsOf(fields[0]);
            const g = c.pattern ? patternGenerator(c.pattern) : undefined;
            const text = g && !(g instanceof RegexUnsupported) ? g.generate(rng, { minLength: c.minLength, maxLength: c.maxLength }) : undefined;
            return { [fields[0].name]: text ?? mint(index.typeOf(fields[0].type), rng) };
        }
        if (type.kind === 'primitive') {
            if (['int', 'long'].includes(type.name)) return rng.int(1, 2 ** 31 - 1);
            return rng.uuid();
        }
        return rng.uuid();
    };

    const sourceOf = (src: TwinSource | undefined, type: TypeInfo, req: RequestParts, s: TwinState, rng: () => Stream): unknown => {
        if (src === undefined) return undefined;
        if (typeof src === 'string') {
            if (src === 'mint') return mint(type, rng());
            if (src === 'now') return s.clock;
            if (src === 'today') return s.clock.slice(0, 10);
            if (src === 'body') return wire.fromWire(req.body, type);
            const [head, ...rest] = src.split('.');
            const name = rest.join('.');
            if (head === 'path') return wire.fromWire(req.path[name], type, true);
            if (head === 'header') return wire.fromWire(req.headers.get(name) ?? undefined, type, true);
            if (head === 'query') {
                const all = req.query.getAll(name);
                return wire.fromWire(all.length === 0 ? undefined : all.length === 1 ? all[0] : all, type, true);
            }
            if (head === 'body') {
                let at: unknown = req.body;
                for (const seg of rest) at = isObj(at) ? at[seg] : undefined;
                return wire.fromWire(at, type);
            }
            return undefined;
        }
        if (src === null || typeof src !== 'object') return wire.fromWire(src, type);
        if (Array.isArray(src)) return src.map(x => sourceOf(x, type.kind === 'collection' && type.element ? type.element : type, req, s, rng));
        if ('const' in src && Object.keys(src).length === 1) return wire.fromWire(src.const, type);
        if ('first' in src && Object.keys(src).length === 1 && Array.isArray(src.first)) {
            for (const x of src.first as TwinSource[]) {
                const value = sourceOf(x, type, req, s, rng);
                if (value !== undefined && value !== null) return value;
            }
            return undefined;
        }
        // composed member by member: a value type's members, each from its own source
        const fields = type.kind === 'value' ? (index.values.get(type.name)?.fields ?? []) : [];
        const out: Obj = {};
        for (const [k, v] of Object.entries(src as Record<string, TwinSource>)) {
            const f = fields.find(x => x.name === k);
            const value = sourceOf(v, f ? index.typeOf(f.type) : { kind: 'unknown', name: 'unknown', raw: 'unknown' }, req, s, rng);
            if (value !== undefined) out[k] = value;
        }
        return out;
    };
    /** A source as the request gave it, before any reading into the model: what a filter compares with. */
    const rawSource = (src: TwinSource | undefined, req: RequestParts, s: TwinState): unknown => sourceOf(src, { kind: 'unknown', name: 'unknown', raw: 'unknown' }, req, s, () => new Anchor('0').stream('raw'));

    /** The arguments of a command: each field from the source the binding states, else under its own name. */
    const argumentsOf = (binding: TwinCommandBinding, cmd: ConstructModel, operation: ApiOperation, req: RequestParts, s: TwinState): Obj => {
        const number = (s.generation.log?.length ?? 0) + 1;
        const anchor = new Anchor(String(s.generation.recipe?.seed ?? '0'));
        const out: Obj = {};
        const stated = binding.arguments ?? {};
        const names = new Set<string>([...(cmd.fields ?? []).map(f => f.name), ...(cmd.identity ? [cmd.identity.name] : []), ...Object.keys(stated)]);
        for (const name of names) {
            const field = (cmd.fields ?? []).find(f => f.name === name);
            const type = field ? index.typeOf(field.type) : cmd.identity?.name === name ? index.typeOf(cmd.identity.type) : ({ kind: 'unknown', name: 'unknown', raw: 'unknown' } as TypeInfo);
            const rng = () => anchor.stream('twin', number, name);
            let value: unknown;
            if (name in stated) value = sourceOf(stated[name], type, req, s, rng);
            else {
                if (operation.parameters.some(p => p.in === 'path' && p.name === name)) value = sourceOf(`path.${name}`, type, req, s, rng);
                if (value === undefined && isObj(req.body) && name in req.body) value = sourceOf(`body.${name}`, type, req, s, rng);
                if (value === undefined && operation.parameters.some(p => p.in === 'query' && p.name === name)) value = sourceOf(`query.${name}`, type, req, s, rng);
                // the command's own identity, when the request names none, is minted: a correlation id the caller need not give
                if (value === undefined && cmd.identity?.name === name) value = mint(type, rng());
            }
            if (value !== undefined) out[name] = value;
        }
        return out;
    };

    // -----------------------------------------------------------------------------------------------------------------
    // Views
    // -----------------------------------------------------------------------------------------------------------------

    const same = (a: unknown, b: unknown): boolean => (Array.isArray(a) ? a.some(x => same(x, b)) : a !== null && a !== undefined && String(a) === String(b));
    const compare = (a: unknown, b: unknown): number => {
        if (a === b) return 0;
        if (a === null || a === undefined) return 1;
        if (b === null || b === undefined) return -1;
        if (typeof a === 'number' && typeof b === 'number') return a - b;
        const [x, y] = [String(a), String(b)];
        return x < y ? -1 : x > y ? 1 : 0;
    };

    const notFound = (entity: string, id: unknown): TwinError => {
        const r = refusal(undefined, { kind: 'not-found', reason: `No ${entity} with identity ${idText(id)}` }, entity);
        return new TwinError(r.status, r.code, r.message);
    };

    /** The one instance a `read` view names in a request, as the generation holds it. */
    const instanceRead = (v: Extract<TwinView, { read: string }>, g: Generation, req: RequestParts, s: TwinState): Obj | undefined => {
        const id = wire.identity(v.read, rawSource(v.id, req, s));
        return id === undefined || id === null ? undefined : reader(g).get({ $ref: v.read, id });
    };

    /** What a view reads on a generation: the wire body. `step` is the step a command just appended. */
    const view = (v: TwinView, g: Generation, req: RequestParts, s: TwinState, step?: GenerationStep): unknown => {
        const r = reader(g);
        const lookup = (ref: { $ref: string; id: unknown; $context?: string }) => dress(r.get(ref));
        if ('read' in v) {
            const ind = instanceRead(v, g, req, s);
            if (!ind) throw notFound(v.read, wire.identity(v.read, rawSource(v.id, req, s)));
            return wire.represent(dress(ind), v.as, lookup);
        }
        if ('list' in v) {
            const [entity, slot] = v.list.split('.');
            let items: Obj[];
            let element = entity;
            if (slot !== undefined) {
                const id = wire.identity(entity, rawSource(v.id, req, s));
                const owner = id === undefined || id === null ? undefined : r.get({ $ref: entity, id });
                if (!owner) throw notFound(entity, id);
                const held = owner[slot];
                items = (Array.isArray(held) ? held : []).map(x => (isObj(x) && '$ref' in x ? r.get(x as never) : x)).filter((x): x is Obj => isObj(x) && '$entity' in x);
                const t = wire.slotType(wire.entity(entity), slot);
                element = t.kind === 'collection' && t.element ? t.element.name : t.name;
            } else items = r.all(entity);
            const order = v.orderBy === undefined ? [] : Array.isArray(v.orderBy) ? v.orderBy : [v.orderBy];
            // sorted before it is filtered (the sort is stable: the order is the same), so that the sort is kept
            const kept = slot === undefined ? r.sorted.get(v) : undefined;
            if (kept) items = kept;
            else if (order.length) {
                const keys = new Map<Obj, unknown[]>();
                for (const ind of items) keys.set(ind, order.map(o => {
                    const at = wire.readPath(ind, entityType(element), o.replace(/^-/, ''), lookup);
                    return wire.toWire(at.value, at.type, lookup);
                }));
                items = [...items].sort((a, b) => {
                    for (let i = 0; i < order.length; i++) {
                        const c = compare(keys.get(a)![i], keys.get(b)![i]);
                        if (c) return order[i].startsWith('-') ? -c : c;
                    }
                    return 0;
                });
                if (slot === undefined) r.sorted.set(v, items);
            }
            for (const [path, src] of Object.entries(v.where ?? {})) {
                const want = rawSource(src, req, s);
                if (want === undefined || want === null || want === '') continue;
                items = items.filter(ind => {
                    const at = wire.readPath(ind, entityType(element), path, lookup);
                    return same(wire.toWire(at.value, at.type, lookup), want);
                });
            }
            const offset = Number(rawSource(v.offset, req, s) ?? 0);
            const limit = rawSource(v.limit, req, s);
            if (offset > 0) items = items.slice(offset);
            if (limit !== undefined && limit !== null && Number.isFinite(Number(limit))) items = items.slice(0, Math.max(0, Number(limit)));
            return items.map(ind => wire.represent(dress(ind), v.as, lookup));
        }
        if ('created' in v) {
            const ref = (step?.created ?? []).find(c => c.$ref === v.created);
            const ind = ref ? r.get(ref) : undefined;
            return ind ? wire.represent(dress(ind), v.as, lookup) : null;
        }
        const args: Obj = {};
        for (const [k, src] of Object.entries(v.evaluate ? (v.arguments ?? {}) : {})) args[k] = rawSource(src, req, s);
        const out = evaluate(index, g, { operation: v.evaluate, arguments: args }, { ...env, clock: s.clock });
        if (out.error) throw new TwinError(501, out.error.code, out.error.message);
        return wire.toWire(out.value, { kind: 'unknown', name: 'unknown', raw: 'unknown' }, lookup);
    };

    // -----------------------------------------------------------------------------------------------------------------
    // Refusals
    // -----------------------------------------------------------------------------------------------------------------

    const errors = document.errors ?? {};
    const codeIn = errors.code ? new RegExp(errors.code) : undefined;
    const statuses = (errors.statuses ?? []).map(x => ({ re: new RegExp(x.code), status: x.status }));
    const DEFAULT_CODE: Record<string, string> = { 'not-found': '{ENTITY}_NOT_FOUND', precondition: '{RULE}', 'transition-precondition': '{RULE}', invariant: '{RULE}' };

    const refusal = (binding: TwinCommandBinding | undefined, rej: NonNullable<GenerationStep['rejection']>, about?: string): { status: number; code: string; message: string; kind: string } => {
        const kind = rej.kind ?? 'precondition';
        const rule = rej.precondition ?? rej.invariant;
        const stated: TwinRefusal = { ...(rule ? (errors.refusals?.[rule] ?? {}) : {}), ...(binding?.refusals?.[kind] ?? {}), ...(rule ? (binding?.refusals?.[rule] ?? {}) : {}) };
        const reason = rej.reason ?? kind;
        const hit = codeIn?.exec(reason);
        const entity = /^No ([A-Za-z_]\w*)/.exec(reason)?.[1] ?? about ?? '';
        const fill = (t: string) => t.replace(/\{ENTITY\}/g, upperSnake(entity)).replace(/\{RULE\}/g, upperSnake(rule ?? kind));
        // the code a binding states for this refusal, else the one the reason carries, else the kind's
        const code = stated.code ?? hit?.[1] ?? fill(errors.kinds?.[kind]?.code ?? DEFAULT_CODE[kind] ?? upperSnake(kind));
        const message = stated.message ?? (hit ? (reason.slice(0, hit.index) + reason.slice(hit.index + hit[0].length)).trim() : reason);
        const status = stated.status ?? statuses.find(x => x.re.test(code))?.status ?? errors.kinds?.[kind]?.status ?? DEFAULT_STATUS[kind] ?? 409;
        return { status, code, message, kind };
    };

    const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
        new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json; charset=utf-8' }), ...headers } });
    const fillBody = (template: unknown, values: Record<string, string | number>): unknown => {
        if (typeof template === 'string') {
            const whole = /^\{(\w+)\}$/.exec(template);
            if (whole && whole[1] in values) return values[whole[1]];
            return template.replace(/\{(\w+)\}/g, (m, k) => (k in values ? String(values[k]) : m));
        }
        if (Array.isArray(template)) return template.map(x => fillBody(x, values));
        if (isObj(template)) return Object.fromEntries(Object.entries(template).map(([k, v]) => [k, fillBody(v, values)]));
        return template;
    };
    const refused = (status: number, code: string, message: string, kind = 'twin', headers: Record<string, string> = {}): Response =>
        json(status, fillBody(errors.body ?? DEFAULT_ERROR_BODY, { code, message, kind, status }), headers);
    /** A success: nothing under 204; else the body, under the envelope when the document states one (`null` when there is none). */
    const success = (status: number, body: unknown, headers: Record<string, string> = {}): Response => {
        if (status === 204) return json(204, undefined, headers);
        if (document.envelope) return json(status, { [document.envelope]: body ?? null }, headers);
        return json(status, body, headers);
    };

    // -----------------------------------------------------------------------------------------------------------------
    // Commands
    // -----------------------------------------------------------------------------------------------------------------

    const apply = async (s: Committed, name: string, args: Obj, opts: { operation?: string; at?: string } = {}): Promise<CommandResult> => {
        const invocation = { command: name, arguments: args, ...(opts.operation ? { operation: opts.operation } : {}), ...(opts.at ? { at: opts.at } : {}) };
        // a stub a prompt answers suspends the step until the host's model has written (M16, R11.5); without a model, the default stub answers
        const r = stubModel ? await applyCommandInferring(index, s.generation, invocation, envAt(opts.at ?? s.clock), stubModel) : applyCommand(index, s.generation, invocation, envAt(opts.at ?? s.clock));
        if (r.error) return { accepted: false, error: r.error };
        s.generation = r.generation;
        const step = r.generation.log!.at(-1)!;
        return { step, accepted: step.outcome === 'accepted' };
    };

    const answerCommand = async (s: Committed, binding: TwinCommandBinding, operation: ApiOperation, req: RequestParts): Promise<Response> => {
        const cmd = index.commands.get(binding.command);
        if (!cmd || !handlersOf(index, binding.command).length) return refused(501, 'NOT_BOUND', `${operation.id} is bound to ${binding.command}, a command the model does not handle`);
        const result = await apply(s, binding.command, argumentsOf(binding, cmd, operation, req, s), binding.operation ? { operation: binding.operation } : {});
        if (result.error || !result.step) return refused(501, result.error?.code ?? 'NOT_BOUND', result.error?.message ?? `${binding.command} did not run`);
        const step = result.step;
        const headers: Record<string, string> = { 'x-twin-step': String(step.step) };
        let status = binding.status ?? successStatus(operation);
        if (!result.accepted) {
            const rej = step.rejection ?? {};
            // a refusal the application answers as nothing to do: one of the rules that failed is stated with a success
            const quiet = [rej.precondition, ...(rej.also ?? []).map(a => a.precondition)].map(n => (n ? (binding.refusals?.[n] ?? errors.refusals?.[n]) : undefined)).find(x => x?.status !== undefined && x.status < 300);
            const r = refusal(binding, rej, step.about?.$ref);
            if (!quiet && r.status >= 300) return refused(r.status, r.code, r.message, r.kind, headers);
            status = quiet?.status ?? r.status;
        }
        if (binding.returns === null || status === 204) return success(status, undefined, headers);
        let body: unknown;
        try {
            if (binding.returns) body = view(binding.returns, s.generation, req, s, step);
            else {
                const about = step.about ?? step.created?.[0];
                const r = reader(s.generation);
                const ind = about ? r.get(about) : undefined;
                body = ind ? wire.represent(ind, undefined, ref => r.get(ref)) : undefined;
            }
        } catch (e) {
            if (e instanceof TwinError) return refused(e.status, e.code, e.message, 'not-found', headers);
            throw e;
        }
        if (binding.location && result.accepted) headers.location = base + binding.location.replace(/\{([\w.]+)\}/g, (_, k: string) => encodeURIComponent(String((k.startsWith('path.') ? req.path[k.slice(5)] : isObj(body) ? body[k] : undefined) ?? '')));
        return success(status, body, headers);
    };

    // -----------------------------------------------------------------------------------------------------------------
    // Requests
    // -----------------------------------------------------------------------------------------------------------------

    const bodyOf = async (request: Request): Promise<unknown> => {
        if (request.method === 'GET' || request.method === 'HEAD') return undefined;
        const text = await request.text();
        if (!text.trim()) return undefined;
        try {
            return JSON.parse(text);
        } catch (e) {
            const r = refusal(undefined, { kind: 'malformed', reason: `The body is not JSON: ${(e as Error).message}` });
            throw new TwinError(r.status, r.code, r.message);
        }
    };

    const controlRoute = async (name: string, request: Request, path: string, url: URL): Promise<Response> => {
        const method = request.method.toUpperCase();
        if (path === '/clock' && method === 'GET') return json(200, { clock: (await open(name)).clock });
        if (path === '/clock' && method === 'POST') {
            const body = await bodyOf(request);
            if (!isObj(body) || (typeof body.to !== 'string' && typeof body.by !== 'string')) return refused(400, 'MALFORMED', 'POST clock takes { "to": instant } or { "by": duration }');
            try {
                return json(200, await handle(name).advance({ ...(typeof body.to === 'string' ? { to: body.to } : {}), ...(typeof body.by === 'string' ? { by: body.by } : {}) }));
            } catch (e) {
                return refused(400, 'MALFORMED', (e as Error).message);
            }
        }
        if (path === '/reset' && method === 'POST') {
            await handle(name).reset();
            return json(204, undefined);
        }
        if (path === '/snapshot' && method === 'GET') return json(200, (await open(name)).generation);
        if (path === '/log' && method === 'GET') {
            const log = (await open(name)).generation.log ?? [];
            const tail = Number(url.searchParams.get('tail') ?? 20);
            return json(200, { steps: log.length, tail: log.slice(-Math.max(0, Number.isFinite(tail) ? tail : 20)) });
        }
        if (path === '/due' && method === 'GET') {
            const s = await open(name);
            return json(200, dueNow(index, s.generation, { ...env, clock: s.clock }));
        }
        return refused(404, 'ROUTE_NOT_FOUND', `${method} ${control}${path} is not a control route: clock, reset, snapshot, log, due`);
    };

    const fetchIn = async (fallback: string | undefined, input: Request | string | URL, init?: RequestInit): Promise<Response> => {
        const request = input instanceof Request && !init ? input : new Request(typeof input === 'string' && input.startsWith('/') ? `http://twin${input}` : input, init);
        const url = new URL(request.url);
        const name = request.headers.get(header) ?? fallback ?? '';
        try {
            const pathname = url.pathname.replace(/\/+$/, '') || '/';
            if (control !== undefined && (pathname === control || pathname.startsWith(`${control}/`))) return await controlRoute(name, request, pathname.slice(control.length) || '/', url);
            if (base && pathname !== base && !pathname.startsWith(`${base}/`)) return refused(404, 'ROUTE_NOT_FOUND', `${url.pathname} is not under ${base}`);
            const route = matchRoute(api.operations, request.method, pathname.slice(base.length) || '/');
            if (!route) return refused(404, 'ROUTE_NOT_FOUND', `${request.method} ${url.pathname} is no operation of the description`);
            if ('allowed' in route) return refused(405, 'METHOD_NOT_ALLOWED', `${url.pathname} answers ${route.allowed.join(', ')}`, 'twin', { allow: route.allowed.join(', ') });
            const { operation, params } = route;
            const binding = document.operations[operation.id];
            if (!binding || isUnbound(binding)) return refused(501, 'NOT_BOUND', `${operation.id} is bound to nothing${binding ? `: ${binding.unbound}` : ''}`);
            const req: RequestParts = { path: params, query: url.searchParams, headers: request.headers, body: await bodyOf(request) };
            if (isCommandBinding(binding)) {
                return await write(name, async s => {
                    await catchUp(s);
                    return answerCommand(s, binding, operation, req);
                });
            }
            if (options.clock === 'wall') await write(name, catchUp);
            const s = await open(name);
            // the texts a language model writes for this instance, asked the first time it is read (M16)
            if (inferring?.policy === 'live' && 'read' in binding) await fill(instanceRead(binding, s.generation, req, s));
            return success(successStatus(operation), view(binding, s.generation, req, s));
        } catch (e) {
            if (e instanceof TwinError) return refused(e.status, e.code, e.message, 'not-found');
            return refused(500, 'TWIN_ERROR', e instanceof Error ? e.message : String(e));
        }
    };

    // -----------------------------------------------------------------------------------------------------------------
    // Sessions
    // -----------------------------------------------------------------------------------------------------------------

    const handle = (name: string): TwinSession => ({
        name,
        command: (command, args = {}, opts = {}) =>
            write(name, async s => {
                await catchUp(s);
                return apply(s, command, args, opts);
            }),
        read: async ref => {
            const ind = reader((await open(name)).generation).get(ref);
            await fill(ind);
            return dress(ind) ?? null;
        },
        list: async entity => reader((await open(name)).generation).all(entity).map(i => dress(i)),
        advance: opts =>
            write(name, async s => {
                const until = opts.to ?? (opts.by !== undefined ? new Date(Date.parse(s.clock) + parseDuration(opts.by)).toISOString().replace(/\.000Z$/, 'Z') : undefined);
                if (until === undefined || Number.isNaN(Date.parse(until))) throw new Error('advance takes `to`, an instant, or `by`, a duration');
                if (Date.parse(until) < Date.parse(s.clock)) throw new Error(`the clock is at ${s.clock}: it does not move back to ${until}`);
                const steps = await advanceTo(s, until);
                return { steps, clock: s.clock };
            }),
        fork: async to => {
            const from = await open(name);
            await from.tail;
            const c: Committed = { generation: from.generation, clock: from.clock, tail: Promise.resolve() };
            sessions.set(to, c);
            if (options.store) await options.store.save(to, { generation: c.generation, clock: c.clock });
            return handle(to);
        },
        snapshot: async () => {
            const s = await open(name);
            await s.tail;
            return s.generation;
        },
        clock: async () => (await open(name)).clock,
        reset: async () => {
            const s = sessions.get(name);
            if (s) await (await s).tail;
            sessions.delete(name);
            if (options.store?.drop) await options.store.drop(name);
            else if (options.store) await options.store.save(name, seed());
        },
        fetch: (input, init) => fetchIn(name, input, init),
    });

    return { ...handle(''), fetch: (input, init) => fetchIn(undefined, input, init), session: handle, api, document, inferences: () => ({ lock, asked: told.asked, calls: told.calls }) };
}

/** A reference to an instance, from an entity's name and its identity as the generation holds it. */
export const refTo = (entity: string, id: unknown, context?: string): GenerationRef => ({ $ref: entity, id: id as never, ...(context !== undefined ? { $context: context } : {}) });

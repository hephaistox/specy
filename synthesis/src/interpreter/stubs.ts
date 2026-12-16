/**
 * Written stubs (docs/OPERATION_SEMANTICS.md §11): code an agent or a person wrote for what the model does not express,
 * one file per stub in `<model>.stubs/`, listed in the generation's `stubs` with its file, digest and author.
 *
 * The interpreter stays pure: a step calls a `StubHost`, which the caller provides. `nodeStubHost` is the one for
 * Node (the CLI, the tests, the conformance suite): it reads the files next to the generation, strips their types
 * (erasable TypeScript, R11.2) and runs each call in a fresh `vm` context that holds the ECMAScript globals only,
 * with `Date` and `Math.random` taken away and the stub time budget as its timeout (R11.5). Arguments, the
 * context's data and what the state view answers cross into the context as JSON, so that no object of the host's
 * realm is reachable from the stub. A browser host (a Web Worker built from the source, R11.5) is the app's.
 */
import type { Generation } from '../emit/generation.js';
import type { DomainIndex } from '../domain/index.js';
import type { ConstructModel } from '../domain/model.js';
import { commandOf } from './model.js';
import { standsForStub, undeclaredFunctions } from './report.js';
import { stripTypes } from './strip.js';
import { inferenceKey } from '../infer/lock.js';
import { placeholdersOf, renderPrompt } from '../infer/prompt.js';

export interface StubCallContext {
    now: string;
    today: string;
    step: number;
    /** The step's command; null for a projection stub, which a refresh calls (R11.1). */
    command: { name: string; arguments: Record<string, unknown> } | null;
    /** A random source for this call: a number in [0, 1), an integer in a range, a uuid. */
    random: { number(): number; int(lo: number, hi: number): number; uuid(): string };
    /** The state at the point of the call, read-only (R11.3); `deref` reads what a reference names. */
    state: { get(entity: string, id: unknown): unknown; all(entity: string): unknown[] };
}

/**
 * The marker of a host's suspend signal (the browser's: a stub runs in a Web Worker, which answers later). A host may
 * throw it, or any value of its own, from `call` or from a `ctx` request: no `catch` on the interpreter's path
 * catches a throw it does not own, so it leaves the action untouched, and the host runs the action again once it
 * has the answer. Only `Rejection` and `Unreadable` are the interpreter's own.
 */
export class StubSuspend extends Error {
    constructor(readonly detail?: unknown) {
        super('a stub host suspended the call');
    }
}

/**
 * The stub files a host gives (the browser's, or a caller without a folder), as written stubs: each listed with
 * the operation and author the generation's `stubs` gives its file, else named by its file and authored by its
 * first line (R11.9).
 */
export function givenStubs(g: Pick<Generation, 'stubs'> | undefined, sources: readonly StubSource[]): WrittenStub[] {
    const listed = new Map(((g?.stubs ?? []) as { operation: string; file?: string | null; author?: string }[]).filter(s => s.file).map(s => [s.file!, s]));
    return sources.map(x => {
        const l = listed.get(x.file);
        const base = stubStem(x.file.split('/').pop()!);
        const digest = x.sha256 !== undefined ? { sha256: x.sha256 } : {};
        return l ? { operation: l.operation, file: x.file, author: x.author ?? l.author ?? 'agent', source: x.source, listed: true, ...digest } : { operation: base, file: x.file, author: x.author ?? (isPromptFile(x.file) ? 'inferred' : authorOf(x.source)), source: x.source, listed: x.listed ?? false, ...digest };
    });
}

const PROMPT = '.prompt.md';
/** A stub a prompt answers (R11.1, R11.9): `<Owner>.<operation>.prompt.md`. */
export const isPromptFile = (file: string): boolean => file.endsWith(PROMPT);
/** The stub name a file stands for: its name without `.ts` or `.prompt.md`. */
const stubStem = (name: string): string => (isPromptFile(name) ? name.slice(0, -PROMPT.length) : name.replace(/\.ts$/, ''));

/**
 * What a prompt may answer for an operation that returns `returns` (R11.1): a text; one value of an enum; a value
 * of one member that is one of those, written under that member; or, for an operation that returns nothing, the
 * text of what the service said, which the call records and no rule reads.
 */
export function promptAnswer(index: DomainIndex, returns: string | undefined): { shape: 'nothing' | 'text' | 'enum'; values?: string[]; member?: string } | { reason: string } {
    if (returns === undefined || returns === 'void') return { shape: 'nothing' };
    const of = (type: string | undefined): { shape: 'text' | 'enum'; values?: string[] } | undefined => {
        const t = index.typeOf(type);
        if (t.kind === 'primitive' && ['string', 'text'].includes(t.name)) return { shape: 'text' };
        if (t.kind === 'enum') return { shape: 'enum', values: ((index.enums.get(t.name)?.values ?? []) as unknown[]).map(m => (m && typeof m === 'object' ? String((m as { name?: string }).name) : String(m))) };
        return undefined;
    };
    const direct = of(returns);
    if (direct) return direct;
    const t = index.typeOf(returns);
    const fields = t.kind === 'value' ? (index.values.get(t.name)?.fields ?? []) : [];
    const inner = fields.length === 1 ? of(fields[0].type) : undefined;
    if (inner) return { ...inner, member: fields[0].name };
    return { reason: `its operation returns ${returns}: a prompt answers a text, an enum, or a value of one member that is one of those` };
}

/** What a prompt stub asks of a language model for one call: an `InferenceRequest`, as a host's `Inferrer` takes it. */
export interface PromptRequest {
    key: string;
    /** The stub's name: the operation the prompt answers. */
    field: string;
    prompt: string;
    values: Record<string, unknown>;
    bounds: { pattern?: string };
    attempt: 1 | 2;
    /** An enum's values, when the answer is one of them. */
    oneOf?: string[];
    stub: { operation: string; step: number; arguments: Record<string, unknown> };
}

/**
 * A host whose prompt stubs are answered by the texts `answers` holds, keyed as `PromptRequest.key` (R11.5). A call
 * it holds no text for suspends (`StubSuspend`, its detail the request): the caller asks the model, records the
 * answer and runs the action again. A text recorded as null is a model that answered nothing usable, twice.
 */
export function promptHost(inner: StubHost | undefined, prompts: readonly WrittenStub[], answers: { get(key: string): { text: string | null; refused?: string } | undefined }, shapeOf: (operation: string) => { values?: string[] } | undefined): StubHost {
    const byName = new Map(prompts.map(p => [p.operation, p]));
    return {
        has: name => byName.has(name) || !!inner?.has(name),
        inferred: name => byName.has(name),
        ...(inner?.written ? { written: inner.written } : {}),
        call(name, args, ctx) {
            const p = byName.get(name);
            if (!p) return inner!.call(name, args, ctx);
            const given = (Array.isArray(args) ? Object.fromEntries(args.map((a, i) => [String(i), a])) : args) as Record<string, unknown>;
            const template = p.source.trim();
            const values: Record<string, unknown> = {};
            for (const path of placeholdersOf(template)) values[path] = path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), given);
            const oneOf = shapeOf(name)?.values;
            const key = inferenceKey('', name, template, { arguments: given, step: ctx.step });
            const held = answers.get(key);
            if (!held) {
                const request: PromptRequest = { key, field: name, prompt: renderPrompt(template, values), values, bounds: oneOf ? { pattern: oneOf.map(v => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') } : {}, attempt: 1, ...(oneOf ? { oneOf } : {}), stub: { operation: name, step: ctx.step, arguments: given } };
                throw new StubSuspend(request);
            }
            if (held.text === null) return { ok: false, kind: 'stub-error', reason: `the model that answers ${name} wrote nothing that stands (${held.refused ?? 'no text'})` };
            return { ok: true, value: held.text };
        },
    };
}

/** The request of a suspended prompt stub, when a suspension is one. */
export function promptRequestOf(e: unknown): PromptRequest | undefined {
    const d = e instanceof StubSuspend ? (e.detail as Partial<PromptRequest> | undefined) : undefined;
    return d && typeof d === 'object' && typeof d.key === 'string' && typeof d.prompt === 'string' && !!d.stub ? (d as PromptRequest) : undefined;
}

/** A stub file a host gives: its path as the generation lists it, its source, and what the host knows of it. */
export interface StubSource {
    file: string;
    source: string;
    author?: string;
    listed?: boolean;
    sha256?: string;
}

/**
 * A host's stubs as the model uses them (R11.9): `has` answers only for a stub name a file of the host stands for
 * and the model takes, so that a file reported OPS-W15 never acts, whoever runs it.
 */
export function sortedHost(host: StubHost, used: readonly WrittenStub[]): StubHost {
    const names = new Set(used.map(w => w.operation));
    return { has: name => names.has(name) && host.has(name), call: (name, args, ctx) => host.call(name, args, ctx), written: used };
}

/** The four kinds of stub (R11.1). */
export type StubKind = 'service' | 'function' | 'operation' | 'projection';

export type StubOutcome =
    | { ok: true; value: unknown }
    | { ok: false; kind: 'service-failure'; reason: string; errorEvent?: string }
    | { ok: false; kind: 'stub-error'; reason: string };

export interface StubHost {
    /** The written stub for an operation or call, by its stub name (R11.9: `Checks.vet`, `weight`, `Order.PlaceOrder`, `Product.projection`). */
    has(operation: string): boolean;
    /** The stub files the host runs, when it does not give them as `env.stubSources`: what the generation lists (R11.7). */
    written?: readonly WrittenStub[];
    /** A function stub receives its arguments in order; the others, an object (R11.1). */
    call(operation: string, args: Record<string, unknown> | unknown[], ctx: StubCallContext): StubOutcome;
    /** True for a stub a prompt answers (an inferred stub, R11.1): `call` then gives the text a language model wrote. */
    inferred?(operation: string): boolean;
}

export interface WrittenStub {
    /** Its stub name: the file's name without `.ts`, as R11.9 spells it. */
    operation: string;
    file: string;
    author: string;
    source: string;
    /** What it stands for, once the model has read its name. */
    kind?: StubKind;
    /** The generation's `stubs` lists it (else it was found in the model's folder). */
    listed?: boolean;
    /** Its digest, when the host computes it (a browser has no `node:crypto`). */
    sha256?: string;
}

/** A stub file that is not used (OPS-W15), and why. */
export interface UnusedStubFile {
    file: string;
    reason: string;
}

/** The stem of a generation's model: its file's name without its extensions, else its id (R11.9). */
export function modelStem(g: Pick<Generation, 'model'> | undefined): string | undefined {
    const m = g?.model as { file?: string; id?: string } | undefined;
    const raw = m?.file ?? m?.id;
    if (!raw) return undefined;
    return String(raw).split('/').pop()!.replace(/\.(json|ya?ml)$/, '').replace(/\.domain$/, '');
}

/**
 * What a stub name stands for in a model (R11.9): a service operation without a body (`Owner.operation`), a function
 * the model calls and does not declare (`function`), the effects of an operation of an entity (`Owner.Command`, or
 * `Owner.operation` for an internal one), the copy of a projection (`Entity.projection`); a context in front when two
 * contexts declare the name. The canonical name, or why the name stands for nothing a stub can take.
 */
export function stubTarget(index: DomainIndex, stem: string): { kind: StubKind; name: string } | { reason: string } {
    const t = stubTargetTyped(index, stem);
    return 'reason' in t ? t : { kind: t.kind, name: t.name };
}

/** The same, with the return type a service operation declares: what says whether a prompt may answer it (R11.1). */
export function stubTargetTyped(index: DomainIndex, stem: string): { kind: StubKind; name: string; returns?: string } | { reason: string } {
    const nothing = { reason: 'it names nothing the model declares' };
    let parts = stem.split('.');
    let context: string | undefined;
    if (parts.length > 1 && index.classesOfContext.has(parts[0]) && !index.inContext(undefined, parts[0])) [context, parts] = [parts[0], parts.slice(1)];
    if (parts.length === 1) return undeclaredFunctions(index).has(parts[0]) ? { kind: 'function', name: parts[0] } : nothing;
    if (parts.length !== 2) return nothing;
    const [ownerName, member] = parts;
    const owner = context !== undefined ? index.inContext(context, ownerName) : index.inContext(undefined, ownerName) ?? index.declared.find(d => d.construct.name === ownerName)?.construct;
    if (!owner) return nothing;
    const declaredBy = index.declared.filter(d => d.construct.name === ownerName).length;
    if (declaredBy > 1 && context === undefined) return { reason: `it names ${ownerName}, which ${declaredBy} contexts declare: its name begins with the context meant` };
    const name = `${declaredBy > 1 ? `${index.contextOf(owner) ?? context}.` : ''}${ownerName}.${member}`;
    if (owner.kind === 'read-only-entity' && member === 'projection') {
        return (owner as { syncedVia?: string }).syncedVia === 'asynchronous-projection' ? { kind: 'projection', name } : { reason: `it stands for the copy of ${ownerName}, which is read from its source and holds no copy (R8.5)` };
    }
    const op = (owner.operations ?? []).find(o => o.name === member) ?? (owner.operations ?? []).find(o => commandOf(o) === member);
    if (!op) return nothing;
    if (['entity', 'aggregate', 'read-only-entity'].includes(String(owner.kind))) {
        // an operation on a command is named by its command, an internal one by its name
        const command = commandOf(op);
        if (command ? command !== member : op.name !== member) return nothing;
        return { kind: 'operation', name };
    }
    if (standsForStub(owner, op)) return { kind: 'service', name, returns: (op as { returns?: string }).returns };
    return { reason: `it stands for ${ownerName}.${op.name}, which needs no stub${owner.kind === 'repository' ? ': the repository derives it (R3.9)' : ': it has a body'}` };
}

/** A stub name for what a model declares, with its context in front when two contexts declare the owner (R11.9). */
export function stubName(index: DomainIndex, owner: ConstructModel, member: string): string {
    const twice = index.declared.filter(d => d.construct.name === owner.name).length > 1;
    const context = twice ? index.contextOf(owner) : undefined;
    return `${context !== undefined ? `${context}.` : ''}${owner.name}.${member}`;
}

/**
 * The written stubs a model uses and the files it does not (R11.9): each read by what its name stands for; a file of
 * the folder for an operation `stubs` already lists with another file, or that names nothing a stub can take, is
 * not used and is reported (OPS-W15).
 */
export function sortStubs(index: DomainIndex, written: readonly WrittenStub[]): { used: WrittenStub[]; unused: UnusedStubFile[] } {
    const used: WrittenStub[] = [];
    const unused: UnusedStubFile[] = [];
    for (const w of [...written].sort((a, b) => Number(!!b.listed) - Number(!!a.listed))) {
        const t = stubTargetTyped(index, w.operation);
        if ('reason' in t) {
            unused.push({ file: w.file, reason: t.reason });
            continue;
        }
        // a prompt answers a service operation, with a text (R11.1)
        if (isPromptFile(w.file)) {
            const answer = t.kind === 'service' ? promptAnswer(index, t.returns) : { reason: `it stands for ${t.name}, which is not a service operation: a prompt answers a call, it writes no effect` };
            if ('reason' in answer) {
                unused.push({ file: w.file, reason: answer.reason });
                continue;
            }
        }
        const other = used.find(u => u.operation === t.name);
        if (other) {
            unused.push({ file: w.file, reason: other.listed ? `\`stubs\` lists another file for ${t.name}, ${other.file}` : `${other.file} stands for ${t.name} too` });
            continue;
        }
        used.push({ ...w, operation: t.name, kind: t.kind });
    }
    return { used, unused };
}

type Builtin = (name: string) => unknown;
const builtin: Builtin | undefined = (globalThis as { process?: { getBuiltinModule?: Builtin } }).process?.getBuiltinModule;

/**
 * The stub files of a generation, as written: those `stubs` lists with a file, read from the folder of the
 * generation, then every file of `<model>.stubs/` in that folder (R11.9), `<model>` the stem of the generation's
 * model, else of `options.model`; with neither, of every `*.stubs/` folder there. A file of the folder `stubs` does
 * not list is a person's (`human`): nobody vouches that an agent wrote it. `sortStubs` says which the model uses.
 */
export function writtenStubs(g: Pick<Generation, 'stubs' | 'model'> | undefined, dir: string | undefined, options: { model?: string; modelDir?: string; stubsDir?: string; missing?: { operation: string; file: string }[] } = {}): WrittenStub[] {
    if (!dir || !builtin) return [];
    const fs = builtin('node:fs') as typeof import('node:fs');
    const path = builtin('node:path') as typeof import('node:path');
    const out: WrittenStub[] = [];
    for (const s of ((g?.stubs ?? []) as { operation: string; file?: string | null; author?: string }[])) {
        if (!s.file || s.author === 'default') continue;
        const f = path.resolve(dir, s.file);
        if (fs.existsSync(f)) out.push({ operation: s.operation, file: s.file, author: s.author ?? 'agent', source: fs.readFileSync(f, 'utf8'), listed: true });
        else options.missing?.push({ operation: s.operation, file: s.file });
    }
    const stem = modelStem(g) ?? options.model;
    // the model's folder of stubs: in the folder named for it, else next to the generation, else next to the model
    let folders: string[] = [];
    try {
        const holders = options.stubsDir ? [options.stubsDir] : [dir, options.modelDir].filter((d): d is string => !!d);
        if (!stem) folders = holders.flatMap(h => fs.readdirSync(h).filter(e => e.endsWith('.stubs')).map(e => path.join(h, e))).slice(0, 1);
        else folders = holders.map(d => path.join(d, `${stem}.stubs`)).filter(d => fs.existsSync(d)).slice(0, 1);
    } catch {
        folders = [];
    }
    const listedFiles = new Set(out.map(s => path.resolve(dir, s.file)));
    for (const folder of folders) {
        for (const name of fs.readdirSync(folder).sort()) {
            if (!(name.endsWith('.ts') && !name.endsWith('.d.ts')) && !isPromptFile(name)) continue;
            const file = path.join(folder, name);
            if (listedFiles.has(path.resolve(file))) continue;
            const source = fs.readFileSync(file, 'utf8');
            // a file is named relative to the generation's folder, as `stubs` lists it (R11.7); a prompt's author is the model that answers it
            out.push({ operation: stubStem(name), file: path.relative(dir, file).split(path.sep).join('/'), author: isPromptFile(name) ? 'inferred' : authorOf(source), source, listed: false });
        }
    }
    return out;
}

/**
 * Who wrote an unlisted stub file, by its first line (R11.9): `// written by an agent (…)`, as the skill writes it,
 * is an agent's; any other first line, a person's.
 */
export function authorOf(source: string): 'agent' | 'human' {
    const first = source.replace(/^\uFEFF/, '').split('\n', 1)[0];
    return /^\s*\/\/\s*written by an agent\b/i.test(first) ? 'agent' : 'human';
}

/** The SHA-256 of a stub's source, when the host can compute it. */
export function stubDigest(source: string): string | undefined {
    if (!builtin) return undefined;
    const crypto = builtin('node:crypto') as typeof import('node:crypto');
    return crypto.createHash('sha256').update(source).digest('hex');
}


const PRELUDE = `'use strict';
var __exports = {};
var __run = (function (host) {
    const fail = what => { throw { __contract: what }; };
    Object.defineProperty(globalThis, 'Date', { get() { fail('it reads Date: time comes from ctx.now and ctx.today only'); }, configurable: false });
    Math.random = function () { fail('it calls Math.random: randomness comes from ctx.random only'); };
    const freeze = o => { if (o && typeof o === 'object') { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
    const ask = (name, args) => { const r = JSON.parse(host(name, JSON.stringify(args))); return r.value; };
    return function (argsJson, dataJson) {
        const args = freeze(JSON.parse(argsJson));
        const data = JSON.parse(dataJson);
        const ctx = Object.freeze({
            now: data.now, today: data.today, step: data.step, command: freeze(data.command),
            random: Object.freeze({ next: () => ask('number', []), number: () => ask('number', []), int: (lo, hi) => ask('int', [lo, hi]), uuid: () => ask('uuid', []), pick: list => list[ask('int', [0, list.length - 1])] }),
            state: Object.freeze({
                get: (entity, id) => freeze(ask('get', [entity, id])),
                all: entity => freeze(ask('all', [entity])),
                deref: ref => (ref && typeof ref === 'object' ? freeze(ask('get', [ref.$ref, ref.id])) : null),
            }),
            fail: (reason, errorEvent) => { throw { __fail: true, reason: String(reason), errorEvent: errorEvent === undefined ? undefined : String(errorEvent) }; },
        });
        if (typeof __exports.default !== 'function') throw { __contract: 'it exports no default function' };
        const r = __exports.default(args, ctx);
        if (r && typeof r.then === 'function') throw { __contract: 'it returns a promise: a stub is synchronous' };
        return JSON.stringify({ value: r === undefined ? null : r, void: r === undefined });
    };
})(globalThis.__host);
delete globalThis.__host;
`;

/** The stub host for Node: each call in a fresh context, confined, within the time budget (R11.5). */
export function nodeStubHost(stubs: readonly WrittenStub[], options: { timeBudgetMs?: number } = {}): StubHost | undefined {
    if (!builtin || !stubs.length) return undefined;
    const vm = builtin('node:vm') as typeof import('node:vm');
    const byOperation = new Map(stubs.map(s => [s.operation, s]));
    const compiled = new Map<string, string | Error>();
    const code = (s: WrittenStub): string | Error => {
        let hit = compiled.get(s.operation);
        if (hit !== undefined) return hit;
        try {
            const js = stripTypes(s.source);
            if (/^\s*import\s/m.test(js)) throw new Error('it imports something other than types');
            const body = js.replace(/^\s*export\s+default\s+/m, '__exports.default = ');
            if (/^\s*export\s/m.test(body)) throw new Error('it exports something other than its default function');
            hit = body;
        } catch (e) {
            hit = e instanceof Error ? e : new Error(String(e));
        }
        compiled.set(s.operation, hit);
        return hit;
    };
    const timeout = options.timeBudgetMs ?? 100;
    return {
        has: operation => byOperation.has(operation),
        call(operation, args, ctx) {
            const s = byOperation.get(operation)!;
            const body = code(s);
            if (body instanceof Error) return { ok: false, kind: 'stub-error', reason: `the stub of ${operation} cannot run: ${body.message}` };
            const host = (name: string, json: string): string => {
                try {
                    const a = JSON.parse(json) as unknown[];
                    let value: unknown;
                    if (name === 'number') value = ctx.random.number();
                    else if (name === 'int') value = ctx.random.int(Number(a[0]), Number(a[1]));
                    else if (name === 'uuid') value = ctx.random.uuid();
                    else if (name === 'get') value = ctx.state.get(String(a[0]), a[1]) ?? null;
                    else if (name === 'all') value = ctx.state.all(String(a[0]));
                    return JSON.stringify({ value: value === undefined ? null : value });
                } catch {
                    return JSON.stringify({ value: null });
                }
            };
            const context = vm.createContext({ __host: host });
            try {
                vm.runInContext(PRELUDE, context, { timeout });
                vm.runInContext(body, context, { timeout, filename: s.file });
                context.__args = JSON.stringify(args);
                context.__data = JSON.stringify({ now: ctx.now, today: ctx.today, step: ctx.step, command: ctx.command });
                const out = JSON.parse(vm.runInContext('__run(__args, __data)', context, { timeout }) as string) as { value: unknown; void: boolean };
                return { ok: true, value: out.void ? undefined : out.value };
            } catch (e) {
                const x = e as { __fail?: boolean; reason?: string; errorEvent?: string; __contract?: string; code?: string; message?: string };
                if (x && typeof x === 'object' && x.__fail) return { ok: false, kind: 'service-failure', reason: String(x.reason), ...(x.errorEvent ? { errorEvent: String(x.errorEvent) } : {}) };
                if (x && typeof x === 'object' && x.__contract) return { ok: false, kind: 'stub-error', reason: `the stub of ${operation} breaks its contract: ${String(x.__contract)}` };
                if (x && typeof x === 'object' && x.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return { ok: false, kind: 'stub-error', reason: `the stub of ${operation} took longer than ${timeout}ms` };
                return { ok: false, kind: 'stub-error', reason: `the stub of ${operation} failed: ${String(x?.message ?? x)}` };
            }
        },
    };
}

/**
 * The interpreter (docs/OPERATION_SEMANTICS.md 1.0): a generation in, a generation out, with the steps a command, the
 * agenda or the clock appends to its log. Pure and browser-safe: the pane calls it from a card (phase 7), `synthesis
 * run` from the command line. Every function takes the model in its parsed form and the generation, and returns
 * the generation extended, never changing the one it was given.
 */
import { DomainIndex } from '../domain/index.js';
import type { DomainModel } from '../domain/model.js';
import type { Generation, GenerationRef } from '../emit/generation.js';
import { applyOne, stubStateView, type Invocation, type Recorded } from './step.js';
import { agreementOffers, rejectionOffers, type AgreementOffer, type PreconditionOffer } from './offers.js';
import { evaluateChecks as evaluateChecksNow } from '../rules/checks.js';
import { givenStubs, isPromptFile, nodeStubHost, promptAnswer, promptHost, promptRequestOf, sortedHost, sortStubs, stubDigest, stubName, stubTarget, stubTargetTyped, writtenStubs, type PromptRequest, type StubHost, type StubSource, type WrittenStub } from './stubs.js';
import { askInferences, boundBroken, type Inferrer } from '../infer/enrich.js';
import { InferenceLock } from '../infer/lock.js';
import { durationText as durationTextMs } from './agenda.js';

/**
 * The language changes of docs/OPERATION_SEMANTICS.md Appendix A this build reads (the suite switches its cases by them),
 * from parser 2.1.0's nodes: D3 a precondition's `raising` (the error event of a refusal, and no other), D4 a
 * reaction's `arguments`, D10 a read-only entity's `sourceEntity`, `sourceMap` and `refresh`, D14 a transition's
 * `emits`, D24 a decimal's `scale(n)`.
 */
export const BUILT_CHANGES: string[] = ['D3', 'D4', 'D10', 'D14', 'D24'];

export interface RunEnv {
    /** The run's clock: the instant a command invoked now runs at (R1.5). */
    clock?: string;
    /** The folder of the generation, where stub files are read: those `stubs` lists, and `<model>.stubs/` (R11.9). */
    dir?: string;
    /** The stem of the model's file, which names its stubs folder, when the generation names no model file or id. */
    stem?: string;
    /** The model's folder, where `<model>.stubs/` is read when the generation's folder holds none (R11.9). */
    modelDir?: string;
    /**
     * The folder that holds `<model>.stubs/`, when it is neither the generation's nor the model's (`run --stubs DIR`).
     * Paths stay relative to `dir`, the generation's folder, as the generation lists them (R11.7).
     */
    stubsDir?: string;
    /** What the step numbered `n` draws, taken from a record (a re-execution draws nothing, R12.9). */
    recorded?: (n: number) => Recorded | undefined;
    /**
     * A host that runs the written stubs, in place of the one that reads them from `dir` and runs them in Node (the
     * browser's, which runs each in a Web Worker): it answers `call` by R11.9's stub names, and may suspend a call
     * by throwing (see `StubSuspend`).
     */
    stubs?: StubHost;
    /**
     * The stub files, given instead of read from `dir` (the browser's: the files of `<model>.stubs/` and those the
     * generation lists), each `{ file, source }` and what the host knows of it (`author`, `listed`, `sha256`): sorted
     * by what they stand for, listed in the generation's `stubs` when they act, reported OPS-W15 when unused. With
     * `stubs`, the host runs them; without, the interpreter's own host does, in Node.
     */
    stubSources?: StubSource[];
    built?: string[];
    /**
     * The texts a language model wrote for the stubs a prompt answers (`<Owner>.<operation>.prompt.md`, R11.1), by
     * the key of each call: with it, a prompt stub acts, and a call it holds no text for suspends (`StubSuspend`);
     * `applyCommandInferring` and `runUntilInferring` give it and ask the host's model. Without it, a prompt stub
     * does not act, and the default stub answers (R11.6): a run is whole without a model.
     */
    answers?: { get(key: string): { text: string | null; refused?: string } | undefined };
}

export interface Result {
    generation: Generation;
    /** For a refused command: the operations that could make each failing precondition hold (R2.15). */
    offers?: PreconditionOffer[];
    /** A refusal of the action itself, before any step: no handler (OPS-N01), several (OPS-N02). */
    error?: { code: string; message: string };
    clock?: string;
}

const indexes = new WeakMap<object, DomainIndex>();
function indexOf(model: DomainModel | DomainIndex): DomainIndex {
    if (model instanceof DomainIndex) return model;
    let hit = indexes.get(model);
    if (!hit) indexes.set(model, (hit = new DomainIndex(model)));
    return hit;
}

/**
 * The generation with a step appended, and every stub that acted listed (R11.7): one entry per version, a default
 * one by the operation it stands for (at most once), a written one with its file, digest and author (each digest
 * once). Each call a written stub answered names its version by `stubSha256`.
 */
function appended(g: Generation, r: { step?: GenerationStep; individuals?: Generation['individuals']; stubs?: string[]; written?: string[] }, written: readonly WrittenStub[] = []): Generation {
    if (!r.step) return g;
    const listed = new Set(((g.stubs ?? []) as { operation?: string; sha256?: string | null; author?: string }[]).map(x => `${x.operation}\u0000${x.author === 'default' ? '' : (x.sha256 ?? '')}`));
    const added: Record<string, unknown>[] = [];
    const digests = new Map<string, string>();
    for (const operation of r.written ?? []) {
        const w = written.find(x => x.operation === operation);
        if (!w) continue;
        const sha256 = w.sha256 ?? stubDigest(w.source);
        if (sha256) digests.set(operation, sha256);
        const key = `${operation}\u0000${sha256 ?? ''}`;
        if (listed.has(key)) continue;
        added.push({ operation, file: w.file, ...(sha256 ? { sha256 } : {}), author: w.author });
        listed.add(key);
    }
    for (const operation of r.stubs ?? []) {
        const key = `${operation}\u0000`;
        if (listed.has(key)) continue;
        added.push({ operation, author: 'default' });
        listed.add(key);
    }
    // the version that answered each call, when a written one did
    const step = digests.size && r.step.calls?.some(c => c.stub && digests.has(c.stub)) ? { ...r.step, calls: r.step.calls!.map(c => (c.stub && digests.has(c.stub) && (c as { stubSha256?: string }).stubSha256 === undefined ? { ...c, stubSha256: digests.get(c.stub)! } : c)) } : r.step;
    const next: Generation = { ...g, individuals: r.individuals ?? g.individuals, log: [...(g.log ?? []), step] };
    if (added.length) next.stubs = [...(g.stubs ?? []), ...added] as Generation['stubs'];
    return next;
}

/** The stubs a prompt answered, as a generation lists them (author `inferred`, R11.7): each `operation\u0000sha256`. */
function inferredStubs(g: Generation): ReadonlySet<string> {
    return new Set(((g.stubs ?? []) as { operation?: string; author?: string; sha256?: string | null }[]).filter(x => x.author === 'inferred' && x.operation).map(x => `${x.operation}\u0000${x.sha256 ?? ''}`));
}

/** The operations whose default stub a generation lists (R11.7). */
function defaultStubs(g: Generation): ReadonlySet<string> {
    return new Set(((g.stubs ?? []) as { operation?: string; author?: string }[]).filter(x => x.author === 'default' && x.operation).map(x => x.operation!));
}

/** The written stubs of a generation the model uses, from the folder it is read in, and the host that runs them (§11, R11.9). */
function stubsOf(g: Generation, env: RunEnv, index?: DomainIndex): { host?: StubHost; written: WrittenStub[] } {
    // read once per run: a run executes many items with the same environment and the same listed files
    const budget = durationTextMs(((g as { run?: { options?: { stubTimeBudget?: string } } }).run?.options?.stubTimeBudget));
    const key = JSON.stringify([((g.stubs ?? []) as { operation?: string; file?: string }[]).map(s => [s.operation, s.file]), (g.model as { file?: string; id?: string } | undefined)?.file ?? g.model?.id, budget, !!index, !!env.answers]);
    const hit = stubsRead.get(env);
    if (hit?.key === key && hit.index === index) return hit.value;
    const all = env.stubSources ? givenStubs(g, env.stubSources) : env.stubs ? [...(env.stubs.written ?? [])] : writtenStubs(g, env.dir, { model: env.stem, modelDir: env.modelDir, stubsDir: env.stubsDir });
    const used = index ? sortStubs(index, all).used : all;
    // a prompt is no code: it acts where the run has a model's answers, and is no file of this run otherwise
    const prompts = used.filter(w => isPromptFile(w.file));
    const code = used.filter(w => !isPromptFile(w.file));
    const written = env.answers ? used : code;
    // a host's stubs act by the names the model takes; a host that gives no files answers as it says
    const inner = env.stubs ? (all.length ? sortedHost(env.stubs, code) : env.stubs) : nodeStubHost(code, budget !== undefined ? { timeBudgetMs: budget } : {});
    const shapeOf = (operation: string) => {
        const target = index ? stubTargetTyped(index, operation) : undefined;
        const answer = index && target && !('reason' in target) ? promptAnswer(index, target.returns) : undefined;
        return answer && !('reason' in answer) ? answer : undefined;
    };
    const host = env.answers && prompts.length ? promptHost(inner, prompts, env.answers, shapeOf) : inner;
    const value = { host, written };
    stubsRead.set(env, { key, index, value });
    return value;
}
const stubsRead = new WeakMap<RunEnv, { key: string; index?: DomainIndex; value: { host?: StubHost; written: WrittenStub[] } }>();

/**
 * The individuals of a generation with the state of each machine that has no state field (R1.4) in its slot
 * `$state.<Machine>`, from the last transition the log records for the instance up to a step (R9.2), when the
 * generation does not hold the slot (a generator writes the state of such a machine in its log only).
 */
/** The machines of each class that keep their state in the log (no state field), found once for each class. */
const logStateMachines = new WeakMap<DomainIndex, { any: boolean; of: Map<ConstructModel, NonNullable<ConstructModel['stateMachines']>> }>();
function stateMachinesInLog(index: DomainIndex) {
    let hit = logStateMachines.get(index);
    if (!hit) {
        const of = new Map<ConstructModel, NonNullable<ConstructModel['stateMachines']>>();
        for (const d of index.declared) {
            const sms = (d.construct.stateMachines ?? []).filter(sm => !index.stateBinding(d.construct, sm));
            if (sms.length) of.set(d.construct, sms);
        }
        logStateMachines.set(index, (hit = { any: of.size > 0, of }));
    }
    return hit;
}

/**
 * The states the whole log leaves, by instance and machine, carried on over the steps a run appends to a log read
 * before (a few kept: a history made exact reads the run's log and the plan's in turn).
 */
const lastLogStates = new WeakMap<DomainIndex, { length: number; last: GenerationStep | undefined; states: Map<string, string> }[]>();
function logStatesOf(index: DomainIndex, log: readonly GenerationStep[]): Map<string, string> {
    let kept = lastLogStates.get(index);
    if (!kept) lastLogStates.set(index, (kept = []));
    const prev = kept.find(p => p.length > 0 && p.length <= log.length && log[p.length - 1] === p.last);
    if (prev) {
        for (let i = prev.length; i < log.length; i++) loggedStates(log[i], prev.states);
        prev.length = log.length;
        prev.last = log.at(-1);
        return prev.states;
    }
    const states = new Map<string, string>();
    for (const s of log) loggedStates(s, states);
    kept.unshift({ length: log.length, last: log.at(-1), states });
    if (kept.length > 3) kept.pop();
    return states;
}

export function withLoggedStates(index: DomainIndex, individuals: readonly NonNullable<Generation['individuals']>[number][], log: readonly GenerationStep[], upTo = Infinity, known?: Map<string, string>): NonNullable<Generation['individuals']> {
    // only the classes with a machine that has no state field keep their state in the log
    const machines = stateMachinesInLog(index);
    if (!machines.any) return individuals as NonNullable<Generation['individuals']>;
    let last = known;
    if (!last && upTo >= log.length) last = logStatesOf(index, log);
    if (!last) {
        last = new Map<string, string>();
        for (const s of log) if (s.step <= upTo) loggedStates(s, last);
    }
    if (!last.size) return individuals as NonNullable<Generation['individuals']>;
    const states = last;
    const visit = (ind: Record<string, unknown>): Record<string, unknown> => {
        const c = index.inContext(ind.$context as string | undefined, String(ind.$entity));
        let out = ind;
        for (const sm of (c && machines.of.get(c)) ?? []) {
            const slot = `$state.${sm.name}`;
            // an identity typed by a value is keyed by its text, as everywhere (`String` of it names every instance alike)
            const to = states.get(`${String(ind.$entity)}\u0000${idText(ind.$id)}\u0000${sm.name}`);
            if (to === undefined || out[slot] !== undefined) continue;
            out = { ...out, [slot]: to };
        }
        // what it owns: only an aggregate holds child entities
        if (!c?.entities?.length) return out;
        for (const [k, v] of Object.entries(out)) {
            if (k.startsWith('$') || !Array.isArray(v) || !v.some(x => x && typeof x === 'object' && '$entity' in (x as object))) continue;
            const items = v.map(x => (x && typeof x === 'object' && '$entity' in (x as object) ? visit(x as Record<string, unknown>) : x));
            if (items.some((x, i) => x !== v[i])) out = { ...out, [k]: items };
        }
        return out;
    };
    return individuals.map(i => visit(i as Record<string, unknown>)) as NonNullable<Generation['individuals']>;
}

/** The states a step's transitions leave, by instance and machine (the last one a log records, R9.2). */
/**
 * Where a logged step's transition does not start where the log's step before it on the same instance and machine
 * left it (a deposit logged after the publication it allows): what a replay that rebuilds each step's state from the
 * log's own `from`s would not see. Undefined when every transition follows on.
 */
function chainBreak(s: GenerationStep, last: Map<string, string>): string | undefined {
    if (s.outcome === 'rejected' || s.probe) return undefined;
    for (const t of s.transitions ?? (s.transition ? [s.transition] : [])) {
        const about = ((t as { about?: GenerationRef }).about ?? s.about) as GenerationRef | undefined;
        if (!about) continue;
        const was = last.get(`${about.$ref}\u0000${idText(about.id)}\u0000${t.machine}`);
        if (was !== undefined && was !== t.from) return `the log says ${t.machine}: ${t.from} → ${t.to} on ${about.$ref} ${idText(about.id)}, but its step before left it in ${was}`;
    }
    return undefined;
}

function loggedStates(s: GenerationStep, last: Map<string, string>): void {
    if (s.outcome === 'rejected') return;
    for (const t of s.transitions ?? (s.transition ? [s.transition] : [])) {
        const about = ((t as { about?: GenerationRef }).about ?? s.about) as GenerationRef | undefined;
        if (about) last.set(`${about.$ref}\u0000${idText(about.id)}\u0000${t.machine}`, t.to);
    }
}

/** The clock of a generation: the reader's, else its last step's instant, else its recipe's as-of (R1.5). */
export function clockOf(g: Generation, env: RunEnv = {}): string {
    return env.clock ?? g.log?.at(-1)?.at ?? g.recipe?.asOf ?? g.createdAt;
}

/** One command, invoked by the reader at the run's clock (R2.1, R7.6): the step it appends, accepted or rejected. */
export function applyCommand(model: DomainModel | DomainIndex, generation: Generation, invocation: { command: string; arguments?: Record<string, unknown>; operation?: string; from?: GenerationRef; at?: string }, env: RunEnv = {}): Result {
    const index = indexOf(model);
    const at = invocation.at ?? clockOf(generation, env);
    const number = (generation.log?.length ?? 0) + 1;
    const inv: Invocation = { command: invocation.command, arguments: invocation.arguments, operation: invocation.operation, from: invocation.from, at };
    const stubs = stubsOf(generation, env, index);
    const recorded = env.recorded?.(number);
    const r = applyOne(withLoggedStates(index, generation.individuals ?? [], generation.log ?? []), inv, { index, number, seed: String(generation.recipe?.seed ?? '0'), log: generation.log ?? [], stubs: stubs.host, ...(recorded ? { recorded } : {}) });
    if (r.error || !r.step) return { generation, error: r.error, clock: at };
    const offers = r.step.outcome === 'rejected' ? rejectionOffers(index, r.step, r.bindings) : [];
    // a command the reader invoked (Who added a step)
    r.step.origin = 'invocation';
    return { generation: appended(generation, r, stubs.written), clock: at, ...(offers.length ? { offers } : {}) };
}

/** What the reader may invoke to restore the agreements that do not hold now (R9.3). */
export function offers(model: DomainModel | DomainIndex, generation: Generation, env: RunEnv = {}): AgreementOffer[] {
    const index = indexOf(model);
    const { checks } = evaluateChecksNow(generation, index, { now: clockOf(generation, env) });
    // each instance a failing agreement check is about: one action per instance (R2.19)
    const broken = new Map<string, GenerationRef[]>();
    for (const c of checks) {
        if (c.source?.kind !== 'agreement' || c.holds !== false) continue;
        const name = String(c.source?.name);
        const list = broken.get(name) ?? [];
        if (!list.some(r => r.$ref === c.about.$ref && idText(r.id) === idText(c.about.id))) list.push(c.about);
        broken.set(name, list);
    }
    return agreementOffers(index, broken);
}

// ---------------------------------------------------------------------------------------------------------------------
// The agenda and the clock (R1.6, R6.8, R7.6)
// ---------------------------------------------------------------------------------------------------------------------

import { aboutOf, agendaAt, agendaEntries, agendaOf, guard, leftUndoneAt, partsAt, projections, refreshChanges, runOptions, sourceOf, type AgendaItem } from './agenda.js';
import { occurrences, parseCron } from '../engine/cron.js';
import type { ConstructModel } from '../domain/model.js';
import { fieldsOf, designates } from './model.js';
import { BaseSweep, State, type Ind, idText } from './state.js';
import { Anchor } from '../rng/anchor.js';
import type { GenerationStep } from '../emit/generation.js';
export { evaluateChecks } from '../rules/checks.js';

export type { AgendaItem };

/**
 * What is due, in execution order, with what the suite reads of each item. With `cursor`, as of that step: the agenda
 * of the generation forked there, item for item. The log is swept once per generation and kept with it, so asking at
 * every step of a timeline costs one sweep.
 */
export function agenda(model: DomainModel | DomainIndex, generation: Generation, env: RunEnv & { cursor?: number } = {}): AgendaItem[] {
    const index = indexOf(model);
    const k = cursorOf(generation, env);
    return k === undefined ? agendaOf(index, generation, clockOf(generation, env)) : agendaAt(index, generation, k, clockAt(generation, k, env));
}

/** A cursor inside the log, else undefined (its end). */
function cursorOf(generation: Generation, env: { cursor?: number }): number | undefined {
    const n = generation.log?.length ?? 0;
    return env.cursor !== undefined && env.cursor < n ? Math.max(0, Math.floor(env.cursor)) : undefined;
}

/** The clock of a generation forked at k (R1.5): the reader's, else step k's instant. */
function clockAt(generation: Generation, k: number, env: RunEnv): string {
    if (env.clock) return env.clock;
    return k > 0 ? generation.log![k - 1].at : generation.recipe?.asOf ?? generation.createdAt;
}

/**
 * The items the generator left undone (R1.6, §14 D26): armed by a step its recipe produced, due at or before the
 * recipe's as-of, so not due for a reader. Listed apart, each with the warning that announces it (SYN-W011 for a
 * reaction the generator does not carry out); a reader may run one by choice (`runLeftUndone`). As of `cursor`.
 */
export function leftUndone(model: DomainModel | DomainIndex, generation: Generation, env: RunEnv & { cursor?: number } = {}): (AgendaItem & { warning?: string })[] {
    const index = indexOf(model);
    const n = generation.log?.length ?? 0;
    const k = cursorOf(generation, env) ?? n;
    return leftUndoneAt(index, generation, k, k < n ? clockAt(generation, k, env) : clockOf(generation, env));
}

/** Run one item the generator left undone, by the reader's choice, at the current clock (R7.6): a step `origin: agenda`, caused by the step that armed it. */
export function runLeftUndone(model: DomainModel | DomainIndex, generation: Generation, choice: { item: AgendaItem }, env: RunEnv = {}): RunResult {
    const index = indexOf(model);
    const clock = clockOf(generation, env);
    const { warning: _w, ...item } = choice.item as AgendaItem & { warning?: string };
    return { generation: execute(index, generation, item as AgendaItem, env, Date.parse(item.due) > Date.parse(clock) ? item.due : clock), clock };
}

/**
 * What is due now, as a run's controls show it: how many items are due at the clock (at or before it), the first of
 * them (`limit`, 3 by default), the next one due after it, and how many the generator left undone (R1.6). As of `cursor` when given. It reads the same kept
 * sweep as `agenda`, so it costs nothing more once the generation was swept.
 */
export function dueNow(model: DomainModel | DomainIndex, generation: Generation, env: RunEnv & { cursor?: number; limit?: number } = {}): { clock: string; count: number; first: AgendaItem[]; next?: AgendaItem; leftUndone: number } {
    const index = indexOf(model);
    const n = generation.log?.length ?? 0;
    const k = cursorOf(generation, env);
    const clock = k === undefined ? clockOf(generation, env) : clockAt(generation, k, env);
    // what is due, and how many items the generator left undone, which the reader may run by choice (R1.6)
    const { due: items, undone: left } = partsAt(index, generation, k ?? n, clock);
    const now = Date.parse(clock);
    let count = 0;
    while (count < items.length && Date.parse(items[count].due) <= now) count++;
    const undone = left.length;
    return { clock, count, first: items.slice(0, Math.min(count, env.limit ?? 3)), ...(count < items.length ? { next: items[count] } : {}), leftUndone: undone };
}

export interface RunResult extends Result {
    /** Run messages (OPS-R01 step budget, OPS-R02 causal depth, OPS-R03 no horizon). */
    messages?: { code: string; message: string }[];
}

/** The cause chain's length of a step (R6.9). */
function depthOf(g: Generation, step: number): number {
    let d = 0;
    let cur = g.log?.[step - 1];
    while (cur?.causedBy) {
        d++;
        cur = g.log?.[cur.causedBy.step - 1];
    }
    return d;
}

/** An event step's payload (R6.2, R7.5): the about instance's identity, the event's instant, the about's slots. */
function eventPayload(index: DomainIndex, te: ConstructModel | undefined, about: Record<string, unknown> | undefined, at: string, given: Record<string, unknown> = {}): Record<string, unknown> {
    const payload: Record<string, unknown> = {};
    const c = about ? index.inContext(about.$context as string | undefined, String(about.$entity)) ?? index.rowSource(String(about.$entity)) : undefined;
    for (const f of fieldsOf(te)) {
        if (f.name in given) payload[f.name] = given[f.name];
        else if (about && c && (designates(index, f, c) || f.name === c.identity?.name)) payload[f.name] = about.$id;
        else if (f.type === 'datetime') payload[f.name] = at;
        else if (about && f.name in about) payload[f.name] = about[f.name];
        else payload[f.name] = null;
    }
    return payload;
}

const refOfInd = (ind: Record<string, unknown>): GenerationRef => ({ $ref: String(ind.$entity), id: ind.$id, ...(ind.$context !== undefined ? { $context: ind.$context as string } : {}) }) as GenerationRef;

/** The declaration of an event in a context, else its only one. */
function declarationOf(index: DomainIndex, event: string, context: string | undefined, kinds?: string[]): { construct: ConstructModel; context?: string } | undefined {
    const decls = index.declared.filter(d => d.construct.name === event && (kinds ? kinds.includes(String(d.construct.kind)) : ['event', 'error-event', 'external-event', 'temporal-event'].includes(String(d.construct.kind))));
    return decls.find(d => d.context === context) ?? decls[0];
}

/**
 * Execute one agenda item at `at`: its due instant, or the run's clock when it is overdue (an item a generator's log
 * left pending, a fork's past). A step is never stamped before the log's last one: the clock moves forward only.
 */
function execute(index: DomainIndex, g: Generation, item: AgendaItem, env: RunEnv = {}, at: string = item.due): Generation {
    const number = (g.log?.length ?? 0) + 1;
    const seed = String(g.recipe?.seed ?? '0');
    if (item.kind === 'command') {
        const stubs = stubsOf(g, env, index);
        const recorded = env.recorded?.(number);
        // a reaction's command identity the model filled: the record's (R12.9)
        const idf = index.commands.get(item.command!)?.identity?.name;
        const kept = idf ? recorded?.step?.command?.arguments?.[idf] : undefined;
        const args = kept !== undefined && kept !== null ? { ...(item.arguments ?? {}), [idf!]: kept } : item.arguments;
        const r = applyOne(withLoggedStates(index, g.individuals ?? [], g.log ?? []), { command: item.command!, arguments: args, at, causedBy: item.causedBy }, { index, number, seed, log: g.log ?? [], stubs: stubs.host, ...(recorded ? { recorded } : {}) });
        if (r.step) r.step.origin = 'agenda';
        return appended(g, r, stubs.written);
    }
    if (item.kind === 'deadline' || item.kind === 'tick') {
        const decl = declarationOf(index, item.event!, item.context, ['temporal-event']);
        const te = decl?.construct;
        const view = index.view(decl?.context);
        const state = new State(view, g.individuals ?? [], decl?.context);
        const aboutName = (te as { about?: string } | undefined)?.about;
        // a deadline is about its instance; a tick of an event about E, each instance of E in creation order (R7.4)
        const targets = item.about ? [state.get(item.about)].filter(Boolean) : aboutName ? state.all(aboutName) : [undefined];
        let next = g;
        let n = number;
        for (const about of targets as (Record<string, unknown> | undefined)[]) {
            const rng = new Anchor(seed).stream('step', n);
            const ev = { id: env.recorded?.(n)?.step?.events?.[0]?.id ?? rng.uuid(), name: item.event!, payload: eventPayload(view, te, about, at) };
            const g0 = te?.guard;
            if (g0 !== undefined && guard(view, new State(view, next.individuals ?? [], decl?.context), g0, ev, about as never, new Date(at)) !== true) continue;
            const step: GenerationStep = { step: n, at, kind: 'event', ...(about ? { about: refOfInd(about) } : {}), events: [ev], ...(item.causedBy ? { causedBy: item.causedBy } : {}), origin: 'agenda' };
            next = { ...next, log: [...(next.log ?? []), step] };
            n++;
        }
        return next;
    }
    if (item.kind === 'delivery' || item.kind === 'injection') {
        const decl = declarationOf(index, item.event!, item.context, ['external-event']);
        const view = index.view(decl?.context);
        const state = new State(view, g.individuals ?? [], decl?.context);
        const rng = new Anchor(seed).stream('step', number);
        const ev = { id: env.recorded?.(number)?.step?.events?.[0]?.id ?? rng.uuid(), name: item.event!, payload: { ...(item.payload ?? {}) } };
        const about = item.about ? state.get(item.about) : aboutOf(view, state, ev, undefined, decl?.construct);
        if (about && decl) ev.payload = eventPayload(view, decl.construct, about, at, ev.payload);
        // a delivery is an item a run executed; an injection, the reader's event, now or when its time came
        const step: GenerationStep = { step: number, at, kind: 'event', ...(about ? { about: refOfInd(about) } : {}), events: [ev], ...(item.causedBy ? { causedBy: item.causedBy } : {}), origin: item.kind === 'injection' ? 'injection' : 'agenda' };
        let next: Generation = { ...g, log: [...(g.log ?? []), step] };
        if (item.kind === 'injection') {
            // an injection that came due is a step and is no longer listed (R8.3)
            const run = { ...((g as { run?: Record<string, unknown> }).run ?? {}) };
            const list = [...((run.injections as Record<string, unknown>[]) ?? [])];
            const k = list.findIndex(x => x.event === item.event && x.at === item.due);
            if (k >= 0) list.splice(k, 1);
            if (list.length) run.injections = list;
            else delete run.injections;
            next = { ...next, run } as Generation;
        }
        return next;
    }
    if (item.kind === 'refresh') {
        // a written projection stub makes each copy (R11.1), called once per source instance, each call recorded
        const ro = index.inContext(item.projection!.context, item.projection!.entity);
        const stubs = stubsOf(g, env, index);
        const name = ro ? stubName(index, ro, 'projection') : undefined;
        const calls: { target: string; arguments: unknown; result?: unknown; stub: string }[] = [];
        const view = new State(index.view(item.projection!.context), g.individuals ?? [], item.projection!.context);
        const project = name && stubs.host?.has(name)
            ? (source: Record<string, unknown>) => {
                  const rng = new Anchor(seed).stream('stub', number, calls.length);
                  const ref = { $ref: String(source.$entity), id: source.$id };
                  const out = stubs.host!.call(name, structuredClone(source), {
                      now: at,
                      today: at.slice(0, 10),
                      step: number,
                      command: null,
                      random: { number: () => rng.uniform(), int: (lo, hi) => rng.int(lo, hi), uuid: () => rng.uuid() },
                      state: stubStateView(index, view),
                  });
                  if (!out.ok) {
                      calls.push({ target: name, arguments: ref, stub: name });
                      return { failed: { kind: out.kind, reason: out.reason } };
                  }
                  const v = out.value;
                  const fields = new Set((ro!.fields ?? []).map(f => f.name));
                  const wrong = v === null || v === undefined ? undefined : typeof v !== 'object' || Array.isArray(v) ? `${JSON.stringify(v)}, not the slots of ${ro!.name} or null` : Object.keys(v).find(k => !fields.has(k)) !== undefined ? `a slot ${Object.keys(v).find(k => !fields.has(k))}, not a field of ${ro!.name}` : undefined;
                  if (wrong) {
                      calls.push({ target: name, arguments: ref, stub: name });
                      return { failed: { kind: 'stub-error' as const, reason: `the stub of ${name} returns ${wrong}` } };
                  }
                  calls.push({ target: name, arguments: ref, result: v ?? null, stub: name });
                  return { value: v ?? null };
              }
            : undefined;
        const r = refreshChanges(index, g.individuals ?? [], item.projection!, project);
        const projectionOf = { entity: item.projection!.entity, ...(item.projection!.context !== undefined ? { context: item.projection!.context } : {}), ...(r.by ? { by: r.by } : {}), ...(r.source ? { source: r.source } : {}) };
        if (r.failed) {
            // a projection stub that fails or breaks its contract rejects the refresh as a whole (R11.4, R11.5)
            const step = { step: number, at, kind: 'refresh', projection: projectionOf, outcome: 'rejected', rejection: { kind: r.failed.kind, reason: r.failed.reason }, calls, events: [], ...(item.causedBy ? { causedBy: item.causedBy } : {}), origin: 'agenda' } as unknown as GenerationStep;
            return appended(g, { step, individuals: g.individuals, written: [name!] }, stubs.written);
        }
        if (!r.changed && !calls.length) return g;
        const changes = r.state.changes();
        const step: GenerationStep = {
            step: number,
            at,
            kind: 'refresh',
            projection: projectionOf,
            ...(r.created.length ? { created: r.created } : {}),
            ...(r.removed.length ? { removed: r.removed } : {}),
            changes: changes.filter(c => !r.created.some(x => x.$ref === (c.target as GenerationRef).$ref && idText(x.id) === String((c.target as GenerationRef).id))),
            events: [],
            ...(calls.length ? { calls } : {}),
            ...(item.causedBy ? { causedBy: item.causedBy } : {}),
            origin: 'agenda',
        } as GenerationStep;
        return appended(g, { step, individuals: r.state.individuals(), written: calls.length ? [name!] : [] }, stubs.written);
    }
    return g;
}

/**
 * Run the agenda's items in order up to `until`. `idle` carries over the calls of one history (runHistory) the items
 * that ran and appended nothing (a reaction's command no operation handles): the log keeps no trace of them, so the
 * agenda lists them again, and running them again would append nothing again.
 */
function runLoop(model: DomainModel | DomainIndex, generation: Generation, env: RunEnv, until: string | undefined, max = Infinity, idle?: Set<string>): RunResult {
    const index = indexOf(model);
    const options = runOptions(generation);
    let g = generation;
    let clock = clockOf(g, env);
    const messages: RunResult['messages'] = [];
    const done = new Set<string>(idle);
    let appended = 0;
    for (let guardLoop = 0; guardLoop < 100_000 && appended < max; guardLoop++) {
        // the first item due by `until` not run yet: the agenda is in order, so the scan stops at it
        const limit = until === undefined ? Infinity : Date.parse(until);
        const item = agendaOf(index, g, clock, until === undefined ? undefined : limit).find(it => Date.parse(it.due) <= limit && !done.has(itemKey(it)));
        if (!item) break;
        if (appended >= options.stepBudget) {
            messages.push({ code: 'OPS-R01', message: `the step budget of ${options.stepBudget} steps is spent` });
            break;
        }
        if (item.causedBy && depthOf(g, item.causedBy.step) + 1 > options.causalDepth) {
            messages.push({ code: 'OPS-R02', message: `the cause chain of the next item would exceed the causal depth of ${options.causalDepth}` });
            break;
        }
        if (Date.parse(item.due) > Date.parse(clock)) clock = item.due;
        const before = g.log?.length ?? 0;
        // an overdue item runs now, at the clock, not at the instant it fell due: the log stays in time order
        g = execute(index, g, item, env, clock);
        appended += (g.log?.length ?? 0) - before;
        done.add(itemKey(item));
        if (idle && (g.log?.length ?? 0) === before) idle.add(itemKey(item));
    }
    if (until && Date.parse(until) > Date.parse(clock)) clock = until;
    return { generation: g, clock, ...(messages.length ? { messages } : {}) };
}

const itemKey = (it: AgendaItem) => `${it.kind}\u0000${it.due}\u0000${it.command ?? it.event ?? ''}\u0000${JSON.stringify(it.causedBy ?? {})}\u0000${JSON.stringify(it.about ?? {})}\u0000${it.seq}`;

/** Execute the first item of the agenda; nothing when it is empty. */
export function next(model: DomainModel | DomainIndex, generation: Generation, _opts: unknown = {}, env: RunEnv = {}): RunResult {
    return runLoop(model, generation, env, undefined, 1);
}

/** Execute the items due at or before the clock, those they add included, until none is left. */
export function runUntilQuiet(model: DomainModel | DomainIndex, generation: Generation, _opts: unknown = {}, env: RunEnv = {}): RunResult {
    return runLoop(model, generation, env, clockOf(generation, env));
}

/** Execute the items due up to an instant, in order, then set the clock to it. */
export function runUntil(model: DomainModel | DomainIndex, generation: Generation, opts: { until: string }, env: RunEnv = {}): RunResult {
    return runLoop(model, generation, env, opts.until);
}

/** Run until the horizon; refused (OPS-R03) when a recurring event is enabled and the run has no horizon. */
export function runUntilNothingDue(model: DomainModel | DomainIndex, generation: Generation, _opts: unknown = {}, env: RunEnv = {}): RunResult {
    const index = indexOf(model);
    const options = runOptions(generation);
    const recurring = [...index.events.values()].some(e => e.kind === 'temporal-event' && ((e as { anchor?: { kind?: string } }).anchor?.kind === 'recurring') && !options.disabledRecurringEvents.has(e.name));
    if (!options.horizon && recurring) return { generation, clock: clockOf(generation, env), error: { code: 'OPS-R03', message: 'a recurring event is enabled and the run has no horizon' } };
    return runLoop(model, generation, env, options.horizon);
}

/** An external event raised now (R8.3), as an event step; one scheduled later waits in `run.injections`. */
export function inject(model: DomainModel | DomainIndex, generation: Generation, opts: { event: string; context?: string; payload?: Record<string, unknown>; at?: string }, env: RunEnv = {}): Result {
    const index = indexOf(model);
    const clock = clockOf(generation, env);
    if (opts.at && Date.parse(opts.at) > Date.parse(clock)) {
        const run = { ...((generation as { run?: Record<string, unknown> }).run ?? {}) };
        run.injections = [...((run.injections as unknown[]) ?? []), { at: opts.at, event: opts.event, ...(opts.context ? { context: opts.context } : {}), ...(opts.payload ? { payload: opts.payload } : {}) }];
        return { generation: { ...generation, run } as Generation, clock };
    }
    return { generation: execute(index, generation, { kind: 'injection', due: clock, seq: 0, event: opts.event, ...(opts.context ? { context: opts.context } : {}), ...(opts.payload ? { payload: opts.payload } : {}) }, env), clock };
}

// ---------------------------------------------------------------------------------------------------------------------
// Evaluating, editing, undoing, forking, replaying (R2.14, §12)
// ---------------------------------------------------------------------------------------------------------------------

import { applyPatch } from '../edits/apply.js';
import { undoStep } from '../edits/undo.js';
import { timeline } from '../edits/timeline.js';
import { compile, Duration, Miss, Unreadable, type StaticType } from '../core/expr.js';
import { parseExpr } from '../domain/expr.js';
import { clausesOf, commandOf, type Clause } from './model.js';
import { pathsOf } from '../domain/expr.js';
import type { Patch } from '../edits/apply.js';

/** A safe operation evaluated from a card (R2.14): its `returns` on the state, with the arguments given; no step. */
export function evaluate(model: DomainModel | DomainIndex, generation: Generation, opts: { operation: string; arguments?: Record<string, unknown> }, env: RunEnv = {}): { value: unknown; error?: { code: string; message: string } } {
    const index = indexOf(model);
    const dot = opts.operation.lastIndexOf('.');
    const owner = index.services.get(opts.operation.slice(0, dot)) ?? index.rowSource(opts.operation.slice(0, dot));
    const op = owner?.operations?.find(o => o.name === opts.operation.slice(dot + 1));
    const ret = op ? clausesOf(op).find(c => c.kind === 'returns') : undefined;
    if (!owner || !op || !ret) return { value: null, error: { code: 'OPS-N03', message: `${opts.operation} returns nothing to evaluate` } };
    const vars = new Map<string, StaticType>();
    const values = new Map<string, unknown>();
    const state = new State(index, generation.individuals ?? []);
    for (const a of ((op as { accepts?: string[] }).accepts ?? [])) {
        const [name, type] = String(a).split(':').map(s => s.trim());
        vars.set(name, staticType(index, type));
        const v = opts.arguments?.[name];
        values.set(name, v && typeof v === 'object' && !Array.isArray(v) && '$ref' in (v as object) ? state.get(v as GenerationRef) ?? v : v);
    }
    try {
        const c = compile(parseExpr(ret.value), { index, vars, ...(index.entities.has(owner.name) ? { self: owner } : {}) });
        const v = plainValue(c.run({ self: undefined, vars: values, now: new Date(clockOf(generation, env)), world: state }));
        // a date as a date
        return { value: c.type.k === 'prim' && c.type.name === 'date' && typeof v === 'string' ? v.slice(0, 10) : v };
    } catch (e) {
        if (e instanceof Unreadable) return { value: null, error: { code: 'OPS-N03', message: e.reason } };
        throw e;
    }
}

function staticType(index: DomainIndex, type: string | undefined): StaticType {
    if (!type) return { k: 'any' };
    const t = index.typeOf(type);
    const of = (x: typeof t): StaticType => {
        switch (x.kind) {
            case 'entity':
                return { k: 'entity', name: x.name };
            case 'value':
                return { k: 'value', name: x.name };
            case 'enum':
                return { k: 'enum', name: x.name };
            case 'collection':
                return { k: 'list', of: x.element ? of(x.element) : { k: 'any' } };
            case 'primitive':
                return { k: 'prim', name: ['int', 'long', 'decimal', 'double', 'float', 'number'].includes(x.name) ? 'number' : x.name === 'date' || x.name === 'datetime' || x.name === 'boolean' || x.name === 'duration' ? (x.name as 'date') : 'string' };
            default:
                return { k: 'any' };
        }
    };
    return of(t);
}

function plainValue(v: unknown): unknown {
    if (v instanceof Miss || v === undefined) return null;
    if (v instanceof Date) return v.toISOString().replace('.000Z', 'Z');
    if (v instanceof Duration) return v.ms;
    if (Array.isArray(v)) return v.map(plainValue);
    if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if ('$entity' in o) return { $ref: o.$entity, id: o.$id };
        return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, plainValue(x)]));
    }
    return v;
}

/** A hand edit (R12.1): a patch, recorded as an edit step at the run's clock. */
export function applyEdit(model: DomainModel | DomainIndex, generation: Generation, patch: Patch & { at?: string }, env: RunEnv = {}): Result {
    // the edit reads its target's class as the target's context sees it (R8.1)
    const index = indexOf(model).view((patch.target as GenerationRef | undefined)?.$context);
    const at = patch.at ?? clockOf(generation, env);
    const r = applyPatch(generation, index, { ...patch, at }, { at });
    if (!r.ok) return { generation, error: { code: 'edit', message: r.reason }, clock: at };
    // an edit step raises no event and takes no transition (R12.2)
    const log = [...(r.generation.log ?? [])];
    const last = log.at(-1);
    if (last && last.kind === 'edit') log[log.length - 1] = { ...last, at, events: [] };
    // the run's options and injections stay with the generation
    const run = (generation as { run?: unknown }).run;
    return { generation: { ...r.generation, ...(run !== undefined ? { run } : {}), log } as Generation, clock: at };
}

/** Undo the last step (R12.6), with its patch for an edit. */
export function undo(model: DomainModel | DomainIndex, generation: Generation, env: RunEnv = {}): Result {
    const index = indexOf(model);
    const log = generation.log ?? [];
    const last = log.at(-1);
    if (!last) return { generation, clock: clockOf(generation, env) };
    const individuals = undoStep(generation.individuals ?? [], last, index);
    const patches = last.kind === 'edit' && last.patch !== undefined ? ((generation.patches ?? []) as unknown[]).filter((_p, i) => i !== last.patch) : generation.patches;
    const next: Generation = { ...generation, individuals, log: log.slice(0, -1), ...(patches ? { patches } : {}) };
    return { generation: next, clock: clockOf(next, env) };
}

/** A fork at a step (R12.4): a new generation holding the state as of the step and the log up to it. */
/**
 * A fork as of step k (R12.4, R12.7): the state then, the log's first k steps. From a step of an inexact log, the
 * slots the fork cannot hold exactly as of k (a later step may have set them without recording it) keep their final
 * value, as decision 17 has it, and are named in `notKnown`, so that a reader shows them as not known then and a
 * check reading one is not decided there. An exact log, or a fork from the last step, names none.
 */
export function fork(model: DomainModel | DomainIndex, generation: Generation, opts: { step: number }, env: RunEnv = {}): Result & { notKnown: { target: GenerationRef; path: string }[] } {
    const index = indexOf(model);
    const k = Math.max(0, Math.min(opts.step, generation.log?.length ?? 0));
    const t = timeline(generation, index);
    const individuals = t.at(k);
    const next: Generation = { ...generation, name: `${generation.name}-fork-${k}`, parent: { name: generation.name, step: k }, individuals, log: (generation.log ?? []).slice(0, k) };
    return { generation: next, clock: k ? next.log![k - 1].at : clockOf({ ...next, log: [] } as Generation, env), notKnown: t.notKnownAt(k) };
}

/**
 * Replay (R12.8): the log's steps applied again, in order, at their instants and with their recorded arguments;
 * each command step must give the outcome, the transitions, the created instances and the changes the log
 * records, else OPS-R04 names the first difference. A probe is passed over; an edit, a refresh and an event step
 * leave the state the log says. A command step without arguments, as a generator writes them, is replayed on its
 * `about` instance (see `Invocation.replay`), and only what the interpreter can compute is compared. A log that is
 * not exact (R12.7) is replayed step by step on the state the log gives before each step, whose state fields and
 * transition-set fields are exact.
 */
export function replay(model: DomainModel | DomainIndex, generation: Generation, env: RunEnv = {}): RunResult {
    const index = indexOf(model);
    const log = generation.log ?? [];
    if (!log.length) return { generation, messages: [] };
    const t = timeline(generation, index);
    const inexact = log.some(s => s.exact === false);
    // what an inexact log holds exactly at every step (R12.7): the state fields, and the slots its steps change
    const exact = new Map<string, Set<string>>();
    if (inexact) {
        const add = (entity: string, field: string) => {
            if (!exact.has(entity)) exact.set(entity, new Set());
            exact.get(entity)!.add(field);
        };
        for (const c of index.entities.values()) for (const sm of c.stateMachines ?? []) {
            const b = index.stateBinding(c, sm);
            if (b) add(c.name, b.field.name);
        }
        for (const s of log) for (const c of s.changes ?? []) add((c.target as GenerationRef).$ref, c.path.split('.')[0]);
        // but a field some operation assigns from its command: a generator logs its final value, not the one assigned
        for (const h of index.declared) {
            for (const op of h.construct.operations ?? []) {
                const command = commandOf(op);
                const heads = new Set(['command', ...(command ? [command.charAt(0).toLowerCase() + command.slice(1)] : []), ...((op as { accepts?: string[] }).accepts ?? []).map(a => String(a).split(':')[0].trim())]);
                const visit = (cs: Clause[]) => {
                    for (const c of cs) {
                        if (c.kind === 'foreach') visit((c.body as Clause[]) ?? []);
                        if (c.kind !== 'creates' && c.kind !== 'sets') continue;
                        for (const a of (c.assignments as { field: string; value: unknown }[]) ?? []) {
                            const statesOf = index.entities.get(String(c.type));
                            const isState = (statesOf?.stateMachines ?? []).some(sm => index.stateBinding(statesOf!, sm)?.field.name === a.field);
                            if (!isState && pathsOf(parseExpr(a.value)).some(p => heads.has(p.split('.')[0]))) exact.get(String(c.type))?.delete(a.field);
                        }
                    }
                };
                visit(clausesOf(op));
            }
        }
    }
    const stubs = stubsOf(generation, env, index);
    const seed = String(generation.recipe?.seed ?? '0');
    let individuals = t.at(0);
    // the log's states, on indexes the replay advances by what each step touched: the one after a step, and for an
    // inexact log the one before it; a state made on a sweep is read before it advances again
    const sweepOf = () => {
        const sweep = new BaseSweep();
        let swept = -1;
        return {
            sweep,
            to(step: number): readonly Ind[] {
                if (swept !== step) {
                    let touched: number[] | undefined;
                    if (swept >= 0 && swept < step) {
                        touched = [];
                        for (let j = swept + 1; j <= step; j++) touched.push(...t.slotsTouched(j));
                    }
                    sweep.advance(t.slotsAt(step), touched);
                    swept = step;
                }
                return sweep.roots();
            },
        };
    };
    const afterSweep = sweepOf();
    const beforeSweep = sweepOf();
    const loggedAfter = (step: number) => (view: DomainIndex, context: string | undefined) => {
        afterSweep.to(step);
        return State.on(view, afterSweep.sweep, context);
    };
    const out: GenerationStep[] = [];
    const messages: { code: string; message: string; step: number }[] = [];
    const states = new Map<string, string>();
    for (const s of log) {
        // every step, with a command or not: its transitions follow on from the log's step before (R12.8)
        const broken = chainBreak(s, states);
        if (broken) messages.push({ code: 'OPS-R04', step: s.step, message: `Replaying step ${s.step} ("${s.operation ?? s.command?.name ?? s.kind}"): ${broken}` });
        if (s.probe || s.kind !== 'command' || !s.command) {
            // the log's state after a step that changes something (a refresh, an edit); an event step alone changes nothing
            const changes = !!(s.changes?.length || s.created?.length || (s as { removed?: unknown[] }).removed?.length || s.transition || s.transitions?.length || s.kind === 'edit');
            if (!inexact && changes) individuals = t.at(s.step);
            out.push(s);
            loggedStates(s, states);
            continue;
        }
        const args = s.command.arguments;
        const bare = !args || !Object.keys(args).length;
        const logged = inexact ? beforeSweep.to(s.step - 1) : individuals;
        const before = withLoggedStates(index, logged, log, s.step - 1, states);
        loggedStates(s, states);
        const transitions = s.transitions ?? (s.transition ? [s.transition] : []);
        const inv: Invocation = { command: s.command.name, arguments: args, operation: s.operation, at: s.at, causedBy: s.causedBy, ...(bare ? { replay: { about: s.about, afterOn: loggedAfter(s.step), transitions, created: s.created ?? [], ...(inexact ? { exact } : {}) } } : {}) };
        // a replay draws nothing: what the step drew is taken from its record (R12.8)
        const r = applyOne(before, inv, { index, number: s.step, seed, log: out, stubs: stubs.host, recorded: { step: s, defaults: defaultStubs(generation), inferred: inferredStubs(generation) }, ...(inexact && before === logged ? { sweep: beforeSweep.sweep } : {}) });
        // a command no operation handles (OPS-N01, which the report names) whose step records nothing is passed over
        const recordsNothing = !(s.changes ?? []).length && !(s.transitions ?? []).length && !s.transition && !(s.created ?? []).length;
        let after: State | undefined;
        const slotAfter = (target: GenerationRef, path: string) => {
            if (!after && r.individuals && bare) after = new State(index, r.individuals);
            const ind = after?.get(target) as Record<string, unknown> | undefined;
            return ind ? path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), ind) : undefined;
        };
        const difference = !r.step ? (r.error?.code === 'OPS-N01' && recordsNothing ? undefined : `a step, the interpreter refuses the command (${r.error?.code}: ${r.error?.message})`) : firstDifference(s, r.step, new Set(r.skipped ?? []), bare, slotAfter);
        if (difference) messages.push({ code: 'OPS-R04', step: s.step, message: `Replaying step ${s.step} ("${s.operation ?? s.command.name}"): ${difference}` });
        if (!inexact) individuals = r.step && r.individuals ? r.individuals : t.at(s.step);
        // a replayed step keeps the origin the log gives it
        out.push(inexact || !r.step ? s : { ...r.step, ...(s.origin ? { origin: s.origin } : {}) });
    }
    // what the agenda says of the log's own steps: event steps at their due instant, ties in R6.8's order (R12.8)
    for (const m of agendaDifferences(index, generation)) messages.push(m);
    messages.sort((a, b) => a.step - b.step);
    return { generation: { ...generation, individuals: inexact ? generation.individuals : individuals, log: out }, messages };
}

/**
 * The replay's checks against the agenda (R12.8): an event step of a temporal event stands where the interpreter has
 * its deadline fall due (calendar offsets included), a tick on its schedule, a delivery at its due instant; and when
 * the log executes, at one instant, items that were pending together, it does so in R6.8's order (due instant, then
 * the order their steps armed them in). Ties alone are checked: a generator's latency spreads reactions over time,
 * and a replay reads the log's instants (§13.3).
 */
function agendaDifferences(index: DomainIndex, g: Generation): { code: string; message: string; step: number }[] {
    const log = g.log ?? [];
    const out: { code: string; message: string; step: number }[] = [];
    if (!log.length) return out;
    const entries = agendaEntries(index, g);
    const byExecutor = new Map<number, (typeof entries)[number][]>();
    for (const e of entries) if (e.executed !== undefined) byExecutor.set(e.executed, [...(byExecutor.get(e.executed) ?? []), e]);
    const at = (step: number) => Date.parse(log[step - 1].at);
    const say = (s: GenerationStep, what: string) => out.push({ code: 'OPS-R04', step: s.step, message: `Replaying step ${s.step} (${s.events?.[0]?.name ?? s.operation ?? s.kind}): ${what}` });
    for (const s of log) {
        if (s.probe || s.kind !== 'event' || s.outcome === 'rejected') continue;
        const name = s.events?.[0]?.name;
        if (!name) continue;
        const te = index.declared.find(d => d.construct.name === name && d.construct.kind === 'temporal-event')?.construct as { anchor?: Record<string, unknown> } | undefined;
        const mine = byExecutor.get(s.step) ?? [];
        if (te) {
            const anchor = te.anchor ?? {};
            if (anchor.kind === 'recurring') {
                const cron = typeof anchor.schedule === 'string' ? parseCron(anchor.schedule) : undefined;
                if (!cron) continue;
                const t = Date.parse(s.at);
                const [hit] = occurrences(cron, new Date(t - 1), new Date(t + 1), 1);
                if (!hit || hit.getTime() !== t) say(s, `the log raises ${name} at ${s.at}, which its schedule "${String(anchor.schedule)}" does not fall on`);
                continue;
            }
            const d = mine.find(e => e.item.kind === 'deadline' && e.item.event === name);
            if (!d) say(s, `the log raises ${name} at ${s.at}, and no deadline of it was armed for that instance then`);
            else if (Date.parse(d.item.due) !== Date.parse(s.at)) say(s, `the log raises ${name} at ${s.at}; armed by step ${d.armed}, it falls due at ${d.item.due}`);
            continue;
        }
        const dl = mine.find(e => e.item.kind === 'delivery' && e.item.event === name);
        if (dl && Date.parse(dl.item.due) !== Date.parse(s.at)) say(s, `the log delivers ${name} at ${s.at}; armed by step ${dl.armed}, it falls due at ${dl.item.due}`);
    }
    // ties: items executed at one instant of the log while both pending
    const label = (it: AgendaItem) => (it.kind === 'command' ? it.command! : `${it.kind} ${it.event ?? it.projection?.entity ?? ''}`.trim());
    const byInstant = new Map<number, (typeof entries)[number][]>();
    for (const e of entries) if (e.executed !== undefined) byInstant.set(at(e.executed), [...(byInstant.get(at(e.executed)) ?? []), e]);
    for (const group of byInstant.values()) {
        if (group.length < 2 || group.length > 400) continue;
        for (const a of group) {
            for (const b of group) {
                if (a === b || a.executed! >= b.executed!) continue;
                // b's step comes after a's: both pending when the first of them ran, b first in R6.8's order
                if (Math.max(a.armed, b.armed) >= a.executed!) continue;
                const first = Date.parse(b.item.due) - Date.parse(a.item.due) || b.item.seq - a.item.seq;
                if (first < 0) say(log[a.executed! - 1], `the log runs ${label(a.item)} (step ${a.executed}) before ${label(b.item)} (step ${b.executed}), both pending and run at ${log[a.executed! - 1].at}: R6.8 puts ${label(b.item)} first`);
            }
        }
    }
    return out;
}

/** Two values the same, an instant in any of its spellings and a number to the sixth decimal. */
function sameValue(a: unknown, b: unknown): boolean {
    if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 5e-7 * Math.max(1, Math.abs(a));
    if (typeof a === 'string' && typeof b === 'string' && a !== b && /^\d{4}-\d\d-\d\dT/.test(a) && /^\d{4}-\d\d-\d\dT/.test(b)) return Date.parse(a) === Date.parse(b);
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
    if (a && b && typeof a === 'object' && typeof b === 'object') {
        const ka = Object.keys(a).filter(k => (a as Record<string, unknown>)[k] !== undefined);
        const kb = Object.keys(b).filter(k => (b as Record<string, unknown>)[k] !== undefined);
        return ka.length === kb.length && ka.every(k => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
    }
    return (a ?? null) === (b ?? null);
}

/** What a replayed step does otherwise than the log says, first: its outcome, its transitions, what it created, its changes. */
function firstDifference(logged: GenerationStep, mine: GenerationStep, skipped: Set<string>, bare: boolean, slotAfter: (target: GenerationRef, path: string) => unknown): string | undefined {
    if (logged.outcome !== mine.outcome) return `the log says ${String(logged.outcome)}, the interpreter gives ${String(mine.outcome)}${mine.rejection ? ` (${mine.rejection.kind}: ${mine.rejection.reason ?? mine.rejection.precondition ?? ''})` : ''}`;
    const transitions = (x: GenerationStep) => (x.transitions ?? (x.transition ? [x.transition] : [])).map(y => `${y.machine}: ${y.from} → ${y.to}`).sort();
    const tl = transitions(logged);
    const tm = transitions(mine);
    if (tl.join('; ') !== tm.join('; ')) return `the log says the transitions ${tl.join('; ') || 'none'}, the interpreter gives ${tm.join('; ') || 'none'}`;
    const key = (r: GenerationRef) => `${r.$ref}:${idText(r.id)}`;
    if (!bare) {
        const cl = (logged.created ?? []).map(key).sort();
        const cm = (mine.created ?? []).map(key).sort();
        if (cl.join() !== cm.join()) return `the log says it creates ${cl.join(', ') || 'nothing'}, the interpreter ${cm.join(', ') || 'nothing'}`;
    }
    const mineChanges = new Map((mine.changes ?? []).map(c => [`${key(c.target as GenerationRef)}.${c.path}`, c]));
    for (const c of logged.changes ?? []) {
        const target = c.target as GenerationRef;
        if (skipped.has(`${target.$ref}.${c.path.split('.')[0]}`)) continue;
        const m = mineChanges.get(`${key(target)}.${c.path}`);
        // a slot the state before already held at that value (an inexact log shows a final value before its step)
        if (!m && sameValue(c.to, slotAfter(target, c.path) ?? null)) continue;
        if (!m) return `the log says ${key(target)}.${c.path} becomes ${JSON.stringify(c.to)}, the interpreter does not change it`;
        if (!sameValue(c.to, m.to)) return `the log says ${key(target)}.${c.path} becomes ${JSON.stringify(c.to)}, the interpreter gives ${JSON.stringify(m.to)}`;
    }
    if (logged.exact) {
        const listed = new Set((logged.changes ?? []).map(c => `${key(c.target as GenerationRef)}.${c.path}`));
        for (const [k, m] of mineChanges) if (!listed.has(k) && !sameValue(m.from ?? null, m.to)) return `the interpreter changes ${k} to ${JSON.stringify(m.to)}, which the log does not`;
    }
    return undefined;
}

/** Check the probes (R2.16): each applied to the state as of it; a probe the model accepts is OPS-R04. */
export function checkProbes(model: DomainModel | DomainIndex, generation: Generation, env: RunEnv = {}): RunResult {
    const index = indexOf(model);
    const log = generation.log ?? [];
    const t = log.length ? timeline(generation, index) : undefined;
    const messages: { code: string; message: string; step: number }[] = [];
    for (const s of log) {
        if (!s.probe || !s.command || !t) continue;
        const r = applyOne(withLoggedStates(index, t.at(s.step - 1), log, s.step - 1), { command: s.command.name, arguments: s.command.arguments, operation: s.operation, at: s.at }, { index, number: s.step, seed: String(generation.recipe?.seed ?? '0'), log: log.slice(0, s.step - 1), stubs: stubsOf(generation, env, index).host });
        if (r.step && r.step.outcome === 'accepted') messages.push({ code: 'OPS-R04', step: s.step, message: `the probe at step ${s.step} is accepted: its precondition does not refuse it` });
    }
    void env;
    return { generation, messages };
}

import { executabilityReport, type ReportEntry } from './report.js';

/** The executability report (§10), from the model alone. */
/**
 * The executability report (§10) with the written stubs in place: those of `env.generation`'s `stubs` and of the
 * model's stubs folder in `env.dir` (R11.9), each file the model does not use an element `stub file ‹path›` (OPS-W15).
 */
export function report(model: DomainModel | DomainIndex, env: RunEnv & { generation?: Generation } = {}): ReportEntry[] {
    const index = indexOf(model);
    const given = env.stubSources ? givenStubs(env.generation, env.stubSources) : env.stubs ? [...(env.stubs.written ?? [])] : writtenStubs(env.generation, env.dir, { model: env.stem, modelDir: env.modelDir, stubsDir: env.stubsDir });
    const { used, unused } = sortStubs(index, given);
    return executabilityReport(index, { written: new Map(used.map(w => [w.operation, w.author] as const)), files: new Map(used.map(w => [w.operation, w.file] as const)), unused });
}
export type { ReportEntry } from './report.js';

/**
 * An instance as a reader sees it (R8.5): a read-only entity synced by synchronous query has no local copy, and
 * reading it reads its source instance in the current state through the slot mapping; any other instance is read
 * as the generation holds it.
 */
export function readView(model: DomainModel | DomainIndex, generation: Generation, ref: GenerationRef, env: RunEnv = {}): Record<string, unknown> | null {
    void env;
    const index = indexOf(model);
    const ro = index.inContext(ref.$context, ref.$ref);
    const individuals = generation.individuals ?? [];
    if (ro?.kind === 'read-only-entity' && (ro as { syncedVia?: string }).syncedVia === 'synchronous-query') {
        const src = sourceOf(index, ro);
        if (!src) return (new State(index.view(ref.$context), individuals, ref.$context).get(ref) as Record<string, unknown> | undefined) ?? null;
        const source = new State(index.view(src.context), individuals, src.context).get({ $ref: src.entity.name, id: ref.id, $context: src.context }) as Record<string, unknown> | undefined;
        if (!source) return null;
        // each slot through the source's field the map names, else the one of the same name (R8.4)
        const view: Record<string, unknown> = { $entity: ro.name, $id: source.$id, ...(ref.$context !== undefined ? { $context: ref.$context } : {}) };
        for (const f of ro.fields ?? []) {
            if (f.name === ro.identity?.name) continue;
            const field = src.fieldOf(f.name);
            view[f.name] = field ? structuredClone(field.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), source) ?? null) : null;
        }
        return view;
    }
    return (new State(index.view(ref.$context), individuals, ref.$context).get(ref) as Record<string, unknown> | undefined) ?? null;
}

import { operationsOn as operationsOnWith } from './operations.js';
/**
 * What a card offers (R2.17): each operation tried on the instance, with the written stubs a run would call
 * (`env.stubs` and `env.stubSources`, or the folder `env.dir` holds).
 */
export function operationsOn(model: DomainModel | DomainIndex, generation: Generation, ref: Parameters<typeof operationsOnWith>[2], env: RunEnv = {}): ReturnType<typeof operationsOnWith> {
    const index = indexOf(model);
    const stubs = stubsOf(generation, env, index);
    return operationsOnWith(index, generation, ref, { ...(env.clock !== undefined ? { clock: env.clock } : {}), ...(env.built ? { built: env.built } : {}), ...(stubs.host ? { host: stubs.host } : {}), written: stubs.written });
}
export { stubTypes } from './stub-types.js';
/** What asks the host's model for the texts of prompt stubs: the `Inferrer` (as `enrich` takes it), its name, and the lock the answers are kept in. */
export interface InferringOptions {
    inferrer: Inferrer;
    model?: string;
    /** Where the answers are kept while the action runs again; a new one when left out. `lock.added` is what was asked. */
    lock?: InferenceLock;
}

/**
 * A synchronous action run with a model behind its prompt stubs (R11.5): the action runs; a prompt stub that has no
 * answer suspends it; the host's model is asked (again once when its text is not one of an enum's values); the action
 * runs again from the same generation with the answer, and so on until it returns. The interpreter stays synchronous
 * and pure: what the model wrote is in the step's `calls`, and a re-execution asks nobody.
 */
export async function inferring<T>(run: (env: RunEnv) => T, env: RunEnv, options: InferringOptions): Promise<T> {
    const lock = options.lock ?? new InferenceLock();
    const withAnswers: RunEnv = env.answers === lock ? env : { ...env, answers: lock };
    for (;;) {
        try {
            return run(withAnswers);
        } catch (e) {
            const request = promptRequestOf(e);
            if (!request || lock.get(request.key)) throw e;
            await askInferences([request], lock, options.inferrer, { model: options.model });
        }
    }
}

/**
 * The same with answers at hand (a recorded model, a test, a conformance case): `answer` gives the text of a request
 * at once. A text that does not stand (empty, or none of an enum's values) is asked again once, `attempt: 2`; then
 * the stub fails the step (`stub-error`).
 */
export function answering<T>(run: (env: RunEnv) => T, env: RunEnv, answer: (request: PromptRequest) => string | null | undefined, lock: InferenceLock = new InferenceLock()): T {
    const withAnswers: RunEnv = env.answers === lock ? env : { ...env, answers: lock };
    for (;;) {
        try {
            return run(withAnswers);
        } catch (e) {
            const request = promptRequestOf(e);
            if (!request || lock.get(request.key)) throw e;
            const entry = { key: request.key, field: request.field, model: 'given', values: request.values };
            const first = answer(request);
            const broken = boundBroken(first, request.bounds);
            if (!broken) {
                lock.add({ ...entry, text: first as string });
                continue;
            }
            const second = answer({ ...request, attempt: 2, refused: broken, ...(typeof first === 'string' ? { previous: first } : {}) } as PromptRequest);
            const again = boundBroken(second, request.bounds);
            lock.add(again ? { ...entry, text: null, refused: again, attempts: 2 } : { ...entry, text: second as string, attempts: 2 });
        }
    }
}

/** `applyCommand`, its prompt stubs answered by the texts `answer` gives. */
export function applyCommandAnswered(model: DomainModel | DomainIndex, generation: Generation, invocation: Parameters<typeof applyCommand>[2], env: RunEnv, answer: (request: PromptRequest) => string | null | undefined): Result {
    const index = indexOf(model);
    return answering(e => applyCommand(index, generation, invocation, e), env, answer);
}

/** `applyCommand`, its prompt stubs answered by the host's model. */
export function applyCommandInferring(model: DomainModel | DomainIndex, generation: Generation, invocation: Parameters<typeof applyCommand>[2], env: RunEnv, options: InferringOptions): Promise<Result> {
    const index = indexOf(model);
    return inferring(e => applyCommand(index, generation, invocation, e), env, options);
}

/** `runUntil`, its prompt stubs answered by the host's model. */
export function runUntilInferring(model: DomainModel | DomainIndex, generation: Generation, opts: { until: string }, env: RunEnv, options: InferringOptions): Promise<RunResult> {
    const index = indexOf(model);
    return inferring(e => runUntil(index, generation, opts, e), env, options);
}

export { isPromptFile, promptAnswer, promptHost, promptRequestOf } from './stubs.js';
export type { PromptRequest };
export { authorOf, givenStubs, sortStubs, stubTarget, StubSuspend, type StubCallContext, type StubHost, type StubKind, type StubOutcome, type StubSource, type WrittenStub } from './stubs.js';
export { stripTypes } from './strip.js';
export type { OperationChoice, OperationField, OperationsOnResult } from './operations.js';
import { tryCommand as tryOn } from './operations.js';

/**
 * Trying a command (R2.18), as a card does before the reader confirms: the step applying it would append, the
 * agenda items its commit would add, its offers when refused; the generation stays as it was, as of the cursor
 * (`env.cursor`) when one is given, with no fork made.
 */
export function tryCommand(model: DomainModel | DomainIndex, generation: Generation, invocation: { command: string; arguments?: Record<string, unknown>; operation?: string; from?: GenerationRef; at?: string }, env: RunEnv & { cursor?: number } = {}) {
    return tryOn(model, generation, invocation, env, (g, inv, e) => applyCommand(model, g, inv, { ...env, ...e }), (g, step) => fork(model, g, { step }).generation);
}

// ---------------------------------------------------------------------------------------------------------------------
// The generator's history, for the suite (docs/OPERATION_SEMANTICS.md A.2, item 6)
// ---------------------------------------------------------------------------------------------------------------------

import { generate as generateDataset } from '../engine/generate.js';
import { parseScenario } from '../scenario/load.js';
import { tablesOf, toGeneration } from '../emit/generation.js';
import type { Dataset } from '../emit/dataset.js';

/**
 * The generator's history of a model under a scenario, as a generation document: the suite generates, then replays
 * the log and checks its probes, so that the generator's agreement with the interpreter is checked by the same cases.
 * The scenario is given in its JSON form (the `.synth` text is the metamodels parser's to read); `seed`, when given,
 * overrides its own. The document is created at its as-of, so the same call gives the same document.
 */
export function generate(model: DomainModel | DomainIndex, input: { scenario: unknown; seed?: number | string }, _env: RunEnv = {}): { generation: Generation } {
    let json = input.scenario;
    if (typeof json === 'string') {
        try {
            json = JSON.parse(json);
        } catch {
            throw new Error('generate takes a scenario in its JSON form (synth-scenario.schema.json), not its .synth text');
        }
    }
    const ds = generateDataset(model, parseScenario(json), input.seed !== undefined ? { seed: input.seed } : {});
    // the history the generator planned, run through the interpreter: the data a system running the model would hold
    // with the written stubs `_env` names, as a run reads them (R11.9)
    return { generation: toGeneration(ds, model, { createdAt: ds.manifest.asOf, scenario: { inline: json as never }, exact: exactOption(model, json, _env) }) };
}

import { deriveArguments, drawnArguments } from './arguments.js';
import { handlersOf } from './model.js';

/** One way a re-execution parts from the log, or from the individuals it should reproduce (R12.8, phase 9). */
export interface Divergence {
    step: number;
    /**
     * Why, as far as the model tells: `refused`, the model refuses what the generator planned (a precondition, a
     * state, an invariant); `creation`, a creation leaves a required slot the model gives no default (OPS-S03);
     * `arguments`, a required command field nothing shows and nothing can draw (a type the model does not
     * declare); `cascade`, an instance an earlier diverging step did not create; `unhandled`, a command no operation
     * handles; `no-command`, a step without a command that changes instances; `drawn`, a slot no operation sets,
     * which the generator drew; `computed`, a slot an operation computes, which the generator drew otherwise;
     * `agenda`, a planned command the agenda already ran (a reaction to a deadline), left out; `other`, anything
     * else: a disagreement on what both compute.
     */
    cause: 'refused' | 'creation' | 'arguments' | 'cascade' | 'unhandled' | 'no-command' | 'drawn' | 'computed' | 'agenda' | 'other';
    /** What differs: the step's outcome, a transition, an instance created, a slot; or a slot of the final individuals. */
    message: string;
    /** For a slot of the final individuals: the instance and the path. */
    target?: GenerationRef;
    path?: string;
}



/** The slots some operation of the model sets, `Entity.field`: assigned by a creation or a change, or a machine's state field. */
function slotsOperationsSet(index: DomainIndex): Set<string> {
    const out = new Set<string>();
    for (const { construct: c } of index.declared) {
        for (const op of c.operations ?? []) {
            const visit = (cs: Clause[]) => {
                for (const x of cs) {
                    if (x.kind === 'foreach') visit((x.body as Clause[]) ?? []);
                    if (x.kind === 'creates' || x.kind === 'sets') for (const a of (x.assignments as { field: string }[]) ?? []) out.add(`${String(x.type)}.${a.field}`);
                }
            };
            visit(clausesOf(op));
        }
        for (const sm of c.stateMachines ?? []) {
            const b = index.stateBinding(c, sm);
            if (b) out.add(`${c.name}.${b.field.name}`);
        }
    }
    return out;
}


/** The slots two sets of individuals hold differently, children included; `$text` and logged machine states left out. */
/** Two slot values alike, a reference's `$context` that one side leaves out apart, and an empty collection as none. */
function sameSlot(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    const none = (x: unknown) => x === null || x === undefined || (Array.isArray(x) && x.length === 0);
    if (none(a) && none(b)) return true;
    if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameSlot(x, b[i]));
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return JSON.stringify(a) === JSON.stringify(b);
    const x = a as Record<string, unknown>;
    const y = b as Record<string, unknown>;
    const keys = new Set([...Object.keys(x), ...Object.keys(y)].filter(k => x[k] !== undefined || y[k] !== undefined));
    for (const k of keys) {
        if (k === '$context' && (x[k] === undefined || y[k] === undefined)) continue;
        if (!sameSlot(x[k] ?? null, y[k] ?? null)) return false;
    }
    return true;
}

function individualDifferences(index: DomainIndex, expected: readonly Record<string, unknown>[], actual: readonly Record<string, unknown>[]): { target: GenerationRef; path: string; message: string }[] {
    // an instance by entity and identity, and by context when two contexts declare the entity
    const key = (i: Record<string, unknown>) => `${index.declared.filter(d => d.construct.name === i.$entity).length > 1 ? String(i.$context ?? '') : ''}\u0000${String(i.$entity)}\u0000${idText(i.$id)}`;
    const flat = (list: readonly Record<string, unknown>[]) => {
        const m = new Map<string, Record<string, unknown>>();
        const visit = (ind: Record<string, unknown>) => {
            m.set(key(ind), ind);
            for (const [k, v] of Object.entries(ind)) {
                if (k.startsWith('$') || !Array.isArray(v)) continue;
                for (const x of v) if (x && typeof x === 'object' && '$entity' in x && '$id' in x) visit(x as Record<string, unknown>);
            }
        };
        for (const i of list) visit(i);
        return m;
    };
    const slots = (ind: Record<string, unknown>) => {
        const o: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(ind)) {
            // members that are not slots: a label, a description, a display text, a logged machine state
            if (k.startsWith('$') && !['$entity', '$id', '$context'].includes(k)) continue;
            // a child collection is compared by its members' identities; the members themselves on their own
            o[k] = Array.isArray(v) && v.some(x => x && typeof x === 'object' && '$entity' in x) ? v.map(x => key(x as Record<string, unknown>)) : v;
        }
        return o;
    };
    const a = flat(expected);
    const b = flat(actual);
    const out: { target: GenerationRef; path: string; message: string }[] = [];
    const refOfInd = (i: Record<string, unknown>): GenerationRef => ({ $ref: String(i.$entity), id: i.$id as string, ...(i.$context !== undefined ? { $context: String(i.$context) } : {}) });
    for (const [k, x] of a) {
        const y = b.get(k);
        if (!y) {
            out.push({ target: refOfInd(x), path: '', message: `${String(x.$entity)} ${idText(x.$id)} is in the generation, not in the re-execution` });
            continue;
        }
        const sx = slots(x);
        const sy = slots(y);
        for (const p of new Set([...Object.keys(sx), ...Object.keys(sy)])) {
            if (sameSlot(sx[p] ?? null, sy[p] ?? null)) continue;
            // a context one side leaves out (a planned instance's, a single context's) says nothing
            if (p === '$context' && (sx[p] === undefined || sy[p] === undefined)) continue;
            out.push({ target: refOfInd(x), path: p, message: `${String(x.$entity)}.${p} of ${idText(x.$id)}: the generation holds ${JSON.stringify(sx[p] ?? null)}, the re-execution ${JSON.stringify(sy[p] ?? null)}` });
        }
    }
    for (const [k, y] of b) if (!a.has(k)) out.push({ target: refOfInd(y), path: '', message: `${String(y.$entity)} ${idText(y.$id)} is in the re-execution, not in the generation` });
    return out;
}


// ---------------------------------------------------------------------------------------------------------------------
// Running a history again (R12.9): the steps no step caused, at their instants, the agenda running in between
// ---------------------------------------------------------------------------------------------------------------------

/** A step a history plans: one no other step caused (R12.9), which the agenda does not make. */
function plannedStep(index: DomainIndex, s: GenerationStep): boolean {
    if (s.probe) return true;
    // a refresh of a projection the interpreter does not run (sourced from a context, its rows a feed's): kept as logged
    if (s.kind === 'refresh') return !projectable(index, (s as { projection?: { entity: string; context?: string } }).projection);
    if (s.causedBy) return false;
    if (s.kind === 'command') return !!s.command;
    if (s.kind === 'edit') return true;
    // an event from outside the model, no step caused: an injection (R8.3), whoever logged it; a temporal one is the agenda's
    if (s.kind === 'event') return s.origin === 'injection' || (s.events ?? []).some(e => !index.declared.some(d => d.construct.name === e.name && d.construct.kind === 'temporal-event'));
    return false;
}

/** Does the agenda refresh this projection itself (R8.4): an asynchronous projection of a source entity? */
function projectable(index: DomainIndex, p: { entity: string; context?: string } | undefined): boolean {
    if (!p) return false;
    return projections(index).some(x => x.entity === p.entity && (p.context === undefined || x.context === p.context));
}

interface HistoryHooks {
    /** A planned command's arguments, read on the state the history reached (a generator's log carries none). */
    argsOf?: (s: GenerationStep, g: Generation) => Record<string, unknown>;
    /** What a planned step draws (its record). */
    recordedFor?: (s: GenerationStep) => Recorded | undefined;
    /** What the agenda's step numbered `n` draws. */
    recordedAt?: (n: number) => Recorded | undefined;
    /**
     * A probe (R2.16): `keep` appends it as recorded, unrun (a re-execution); `apply` runs it, and appends the
     * refusal marked a probe, an accepted one being reported and left out (a generator's history made exact).
     */
    probes?: 'keep' | 'apply';
    /**
     * A planned command the agenda already ran (a generator's history made exact): it is left out, and reported with
     * the agenda's step that ran it. Without it, the refusal is appended (a re-execution).
     */
    ranByAgenda?: (planned: GenerationStep, by: GenerationStep) => void;
    /** The instances of the history replayed as of a step: a refresh the interpreter does not run copies its rows from it. */
    stateAt?: (step: number) => readonly Ind[];
}

/**
 * Run a history again (R12.9): from `initial`, each planned step of `source`'s log in order (a command at its instant
 * with its arguments, an injection, an edit), after running the agenda up to its instant; then the agenda up to the
 * last step's instant. `refused` lists the planned commands the interpreter refuses before any step (no handler).
 */
function runHistory(index: DomainIndex, source: Generation, initial: readonly Ind[], env: RunEnv, hooks: HistoryHooks = {}): { generation: Generation; refused: { step: GenerationStep; error: { code: string; message: string } }[]; applied: Map<GenerationStep, GenerationStep> } {
    const log = source.log ?? [];
    // the run starts where the history does (R1.5): at the recipe's horizon, else at its first step
    const horizonFrom = (source.recipe as { horizon?: { from?: string } } | undefined)?.horizon?.from;
    const start = horizonFrom ? instantText(horizonFrom) : log[0]?.at;
    let g: Generation = { ...source, individuals: [...initial] as Generation['individuals'], log: [], ...(source.recipe && start ? { recipe: { ...source.recipe, asOf: start } } : {}) };
    delete (g as { stubs?: unknown }).stubs;
    if (source.stubs) g.stubs = source.stubs.filter(s => (s as { file?: string | null }).file) as Generation['stubs'];
    const refused: { step: GenerationStep; error: { code: string; message: string } }[] = [];
    const applied = new Map<GenerationStep, GenerationStep>();
    const base: RunEnv = { ...env, ...(hooks.recordedAt ? { recorded: hooks.recordedAt } : {}) };
    const idle = new Set<string>();
    // the agenda's steps a planned command was found to repeat, each once
    const absorbed = new Set<GenerationStep>();
    const sameRef = (a: GenerationRef | undefined, b: GenerationRef | undefined) => !!a && !!b && a.$ref === b.$ref && idText(a.id) === idText(b.id);
    const ranBefore = (g0: Generation, mine: GenerationStep): GenerationStep | undefined => {
        const hit = (g0.log ?? []).find(x => !absorbed.has(x) && x.origin === 'agenda' && x.outcome === 'accepted' && x.operation === mine.operation && sameRef(x.about, mine.about));
        if (hit) absorbed.add(hit);
        return hit;
    };
    let clock = start ?? clockOf(source, env);
    for (const s of log) {
        if (!plannedStep(index, s)) continue;
        g = runLoop(index, g, { ...base, clock }, s.at, Infinity, idle).generation;
        if (Date.parse(s.at) > Date.parse(clock)) clock = s.at;
        const recorded = hooks.recordedFor?.(s);
        const here: RunEnv = { ...base, clock: s.at, ...(recorded ? { recorded: () => recorded } : {}) };
        if (s.probe) {
            if (hooks.probes === 'apply' && s.command) {
                const args = hooks.argsOf ? hooks.argsOf(s, g) : (s.command.arguments ?? {});
                const r = applyCommand(index, g, { command: s.command.name, arguments: args, ...(s.operation ? { operation: s.operation } : {}), at: s.at }, here);
                const mine = r.generation.log?.at(-1);
                if (!r.error && mine && mine.outcome === 'rejected') {
                    g = { ...r.generation, log: [...(r.generation.log ?? []).slice(0, -1), { ...mine, probe: true }] };
                    applied.set(s, mine);
                } else if (mine && !r.error) applied.set(s, mine);
            } else g = { ...g, log: [...(g.log ?? []), { ...s, step: (g.log?.length ?? 0) + 1 }] };
            continue;
        }
        if (s.kind === 'command') {
            const args = hooks.argsOf ? hooks.argsOf(s, g) : (s.command!.arguments ?? {});
            const r = applyCommand(index, g, { command: s.command!.name, arguments: args, ...(s.operation ? { operation: s.operation } : {}), at: s.at }, here);
            if (r.error) refused.push({ step: s, error: r.error });
            else {
                const mine = r.generation.log?.at(-1);
                // a planned command the agenda already ran (a reaction to a deadline that took the same operation on
                // the same instance before it): the history keeps the agenda's step, not a refusal of the plan's
                const by = hooks.ranByAgenda && mine?.outcome === 'rejected' && mine.rejection?.kind === 'not-in-state' ? ranBefore(g, mine) : undefined;
                if (by) hooks.ranByAgenda!(s, by);
                else {
                    g = r.generation;
                    if (mine) applied.set(s, mine);
                }
            }
        } else if (s.kind === 'refresh') {
            // the rows a projection's feed gave at this step, as the history holds them after it: created, changed, removed
            const after = hooks.stateAt ? new InstanceLookup(allIndividuals({ individuals: hooks.stateAt(s.step) as Generation['individuals'] }).map(x => x.individual)) : undefined;
            if (after) {
                const keyRef = (r: { $ref?: string; $entity?: string; id?: unknown; $id?: unknown }) => `${String(r.$ref ?? r.$entity)}\u0000${idText(r.id ?? r.$id)}`;
                const gone = new Set(((s.removed ?? []) as { $ref?: string; $entity?: string; id?: unknown; $id?: unknown }[]).map(keyRef));
                const fresh = new Map<string, NonNullable<Generation['individuals']>[number]>();
                for (const r of [...(s.created ?? []), ...(s.changes ?? []).map(c => c.target as GenerationRef)]) {
                    const ind = after.one(r);
                    if (ind) fresh.set(keyRef(r), structuredClone(ind));
                }
                const kept = (g.individuals ?? []).filter(i => !gone.has(keyRef(i)) && !fresh.has(keyRef(i)));
                g = { ...g, individuals: [...kept, ...fresh.values()] as Generation['individuals'], log: [...(g.log ?? []), { ...s, step: (g.log?.length ?? 0) + 1 }] };
            }
        } else if (s.kind === 'edit') {
            const patch = (source.patches ?? [])[(s as { patch?: number }).patch ?? -1] as Patch | undefined;
            if (patch) g = applyEdit(index, g, { ...patch, at: s.at }, here).generation;
        } else if (s.kind === 'event') {
            for (const e of s.events ?? []) g = inject(index, g, { event: e.name, ...(e.payload ? { payload: e.payload as Record<string, unknown> } : {}) }, here).generation;
        }
    }
    const last = log.at(-1)?.at;
    if (last) g = runLoop(index, g, { ...base, clock }, last, Infinity, idle).generation;
    // the history is the recipe's: its recipe as it was, its steps produced by it, no reader's origin (an external
    // event the recipe raises is the recipe's too, not a reader's injection: GENERATION-METAMODEL.md, rule 14)
    const readers = new Set(['invocation', 'agenda', 'injection']);
    g = { ...g, ...(source.recipe ? { recipe: source.recipe } : {}), log: (g.log ?? []).map(s => (s.origin !== undefined && readers.has(s.origin) ? (({ origin: _o, ...rest }) => rest)(s) : s)) };
    return { generation: g, refused, applied };
}

/** One step's members as R12.9 compares them, in its order. */
const COMPARED = ['kind', 'at', 'operation', 'command', 'outcome', 'rejection', 'transitions', 'created', 'removed', 'changes', 'events', 'calls', 'returned', 'causedBy', 'defects', 'alerts'] as const;

/** A step's member normalized for R12.9's comparison: a rejection by kind and rule, defects and alerts by code. */
function comparedMember(s: GenerationStep, m: (typeof COMPARED)[number], causeEvents: (step: number) => GenerationStep['events']): unknown {
    const x = s as unknown as Record<string, unknown>;
    const ref = (r: unknown) => {
        const o = r as { $ref?: string; id?: unknown } | undefined;
        return o ? `${o.$ref}:${idText(o.id)}` : null;
    };
    switch (m) {
        case 'command':
            return s.command ? { name: s.command.name, arguments: s.command.arguments ?? {} } : null;
        case 'rejection':
            return s.rejection ? { kind: s.rejection.kind, rule: s.rejection.precondition ?? (s.rejection as { invariant?: string }).invariant ?? (s.rejection as { constraint?: string }).constraint ?? null } : null;
        case 'transitions':
            return (s.transitions ?? (s.transition ? [s.transition] : [])).map(t => [t.machine, t.from, t.to, ref((t as { about?: unknown }).about)]);
        case 'created':
            return (s.created ?? []).map(ref);
        case 'removed':
            return ((x.removed as unknown[]) ?? []).map(r => ref({ $ref: (r as { $entity?: string }).$entity ?? (r as { $ref?: string }).$ref, id: (r as { $id?: unknown }).$id ?? (r as { id?: unknown }).id }));
        case 'changes':
            return (s.changes ?? []).map(c => [ref(c.target), c.path, c.from ?? null, c.to ?? null]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
        case 'events':
            return (s.events ?? []).map(e => [e.id ?? null, e.name, e.payload ?? {}]);
        case 'calls':
            return ((x.calls as unknown[]) ?? []).map(c => {
                const o = c as { target: string; arguments?: unknown; result?: unknown; stub?: string };
                return [o.target, o.arguments ?? null, o.result ?? null, o.stub ?? null];
            });
        case 'causedBy': {
            if (!s.causedBy) return null;
            // a cause names its event by identifier or by name: the name it stands for
            const ev = s.causedBy.event;
            const named = ev ? ((causeEvents(s.causedBy.step) ?? []).find(e => e.id === ev || e.name === ev)?.name ?? ev) : null;
            return [s.causedBy.step, named];
        }
        case 'defects':
        case 'alerts':
            return ((x[m] as { code?: string; invariant?: string }[]) ?? []).map(d => d.code ?? d.invariant ?? null);
        default:
            return x[m] ?? null;
    }
}

/**
 * Re-execute an exact log (R12.9): from the instances before step 1, the steps no step caused at their instants
 * with their arguments, the agenda running in between and up to the last step's instant; drawing nothing, every
 * value the log records as drawn taken from it. The result must be the same log and the same individuals: the
 * first difference is OPS-R04, naming the step and the member that differs, or the instance and slot.
 */
export function reexecute(model: DomainModel | DomainIndex, generation: Generation, env: RunEnv = {}): RunResult {
    const index = indexOf(model);
    const log = generation.log ?? [];
    if (!log.length) return { generation, messages: [] };
    const t = timeline(generation, index);
    const defaults = defaultStubs(generation);
    const inferred = inferredStubs(generation);
    const run = runHistory(index, generation, t.at(0), env, { recordedFor: s => ({ step: s, defaults, inferred }), recordedAt: n => (log[n - 1] ? { step: log[n - 1], defaults, inferred } : undefined), probes: 'keep', stateAt: k => t.at(k) });
    const mine = run.generation.log ?? [];
    const messages: RunResult['messages'] = [];
    const eventsOf = (list: readonly GenerationStep[]) => (n: number) => list[n - 1]?.events;
    for (let i = 0; i < Math.max(log.length, mine.length); i++) {
        const a = log[i];
        const b = mine[i];
        if (a?.probe) continue;
        if (!a || !b) {
            messages.push({ code: 'OPS-R04', step: (a ?? b)!.step, member: 'step', recorded: a ?? null, reexecuted: b ?? null, message: a ? `step ${a.step} is not re-executed` : `the re-execution has a step ${b!.step} the log does not` } as never);
            return { generation, messages };
        }
        for (const m of COMPARED) {
            const x = comparedMember(a, m, eventsOf(log));
            const y = comparedMember(b, m, eventsOf(mine));
            if (JSON.stringify(x) !== JSON.stringify(y)) {
                messages.push({ code: 'OPS-R04', step: a.step, member: m, recorded: x, reexecuted: y, message: `step ${a.step}: its ${m} differs: the log ${JSON.stringify(x)}, the re-execution ${JSON.stringify(y)}` } as never);
                return { generation, messages };
            }
        }
    }
    const d = individualDifferences(index, generation.individuals ?? [], run.generation.individuals ?? [])[0];
    if (d) {
        const recorded = (generation.individuals ?? []).length ? d.message : undefined;
        messages.push({ code: 'OPS-R04', instance: `${d.target.$context ? `${d.target.$context}.` : ''}${d.target.$ref}:${idText(d.target.id)}`, slot: d.path, message: recorded } as never);
    }
    // a re-execution checks the generation: it gives it back as it was
    return { generation, messages };
}

import { InstanceLookup } from '../emit/instances.js';
import { allIndividuals, instantText } from '../emit/generation.js';

/**
 * A generator's history made exact (phase 9, decision (a)): the history it planned, run through the interpreter.
 * From the instances before step 1, each step it planned (a command no step caused) at its instant, with its
 * arguments read back from what the step did and drawn where nothing shows them (`deriveArguments`,
 * `drawnArguments`), creating its instances with the identities the generator drew; the agenda in between, which
 * makes the reactions, the deadlines and the refreshes as the model and the run options say. The result is the
 * generation a system running the model would hold: its individuals and its exact log. A slot no operation sets is
 * what its creation gives it (its default; the generator's drawn value for a required one, labelled a default; null
 * for an optional one unless `keep` names it, `Entity.field`); a computed slot is what the model computes.
 * `divergences` says where the interpreter refused what the generator planned, and where the individuals differ
 * from the plan's; `warnings` adds, per entity and slot, each slot no operation sets (SYN-W023).
 */
export function exactHistory(model: DomainModel | DomainIndex, generation: Generation, options: { keep?: ReadonlySet<string> } = {}, env: RunEnv = {}): { generation: Generation; divergences: Divergence[] } {
    const index = indexOf(model);
    const log = generation.log ?? [];
    if (!log.length) return { generation, divergences: [] };
    const t = timeline(generation, index);
    const seed = String(generation.recipe?.seed ?? '0');
    // the generator's values, by instance: what a slot nothing assigns takes, drawn by the generator
    const planned = new InstanceLookup(allIndividuals(generation).map(x => x.individual));
    const slot = (entity: string, id: unknown, field: string): unknown => {
        if (field.startsWith('?')) return options.keep?.has(`${entity}.${field.slice(1)}`) ?? false;
        const ind = planned.one({ $ref: entity, id: id as string });
        return ind ? (ind as Record<string, unknown>)[field] : undefined;
    };
    // the log's state after each step: what a planned step did, to read its arguments from
    const sweep = new BaseSweep();
    let swept = -1;
    const loggedAfter = (step: number): State => {
        let touched: number[] | undefined;
        if (swept >= 0 && swept < step) {
            touched = [];
            for (let j = swept + 1; j <= step; j++) touched.push(...t.slotsTouched(j));
        }
        if (swept !== step) sweep.advance(t.slotsAt(step), touched);
        swept = step;
        return State.on(index, sweep);
    };
    const argsOf = (s: GenerationStep, g: Generation): Record<string, unknown> => {
        if (s.command?.arguments && Object.keys(s.command.arguments).length) return s.command.arguments;
        const handler = handlersOf(index, s.command!.name).find(h => !s.operation || h.op.name === s.operation);
        if (!handler) return {};
        const view = index.view(handler.context);
        const cmd = index.commands.get(s.command!.name);
        const before = new State(view, withLoggedStates(index, g.individuals ?? [], g.log ?? []), handler.context);
        const derived = deriveArguments(view, handler.owner, handler.op, cmd, s, before, loggedAfter(s.step));
        return drawnArguments(view, cmd, handler.op, derived, s.at, new Anchor(seed).stream('arguments', s.step));
    };
    // what a planned step draws: the identities the generator gave what it creates, its events' identifiers, its command's
    const recordedFor = (s: GenerationStep): Recorded => ({ step: { step: s.step, at: s.at, kind: s.kind, ...(s.created ? { created: s.created } : {}), ...(s.events ? { events: s.events } : {}), ...(s.command ? { command: { name: s.command.name, arguments: s.command.id !== undefined ? commandIdentity(index, s.command.name, s.command.id) : {} } } : {}) }, slot });
    const ran: { planned: GenerationStep; by: GenerationStep }[] = [];
    const run = runHistory(index, generation, t.at(0), env, { argsOf, recordedFor, recordedAt: () => ({ slot }), probes: 'apply', ranByAgenda: (planned, by) => ran.push({ planned, by }), stateAt: k => t.at(k) });
    const divergences: Divergence[] = [];
    for (const { planned: p, by } of ran) divergences.push({ step: p.step, cause: 'agenda', message: `"${p.operation ?? p.command?.name}": the agenda already ran it at ${by.at}${by.causedBy ? `, caused by ${(by.causedBy as { event?: string }).event ?? `step ${by.causedBy.step}`}` : ''}; the planned step at ${p.at} is left out` });
    for (const r of run.refused) divergences.push({ step: r.step.step, cause: 'unhandled', message: `the interpreter refuses the command: ${r.error.code} ${r.error.message}` });
    for (const [s, mine] of run.applied) {
        if (s.probe && mine.outcome === 'accepted') {
            divergences.push({ step: s.step, cause: 'other', message: `"${s.operation ?? s.command?.name}": the generator's probe is accepted by the interpreter, and left out` });
            continue;
        }
        if (mine.outcome === s.outcome) continue;
        const rj = mine.rejection;
        const cause: Divergence['cause'] = rj?.kind === 'not-found' || rj?.kind === 'no-target' ? 'cascade' : rj?.kind === 'constraint' && (rj as { constraint?: string }).constraint === 'required' ? 'creation' : rj?.kind === 'malformed' ? 'arguments' : 'refused';
        divergences.push({ step: s.step, cause, message: `"${s.operation ?? s.command?.name}": the generator planned it ${s.outcome}, the interpreter ${mine.outcome}${rj ? ` (${rj.kind}: ${rj.reason ?? rj.precondition ?? ''})` : ''}` });
    }
    // the plan's individuals against the history's: what the model computes, or what no operation sets
    const setByOperations = slotsOperationsSet(index);
    const changed = individualDifferences(index, generation.individuals ?? [], run.generation.individuals ?? []);
    for (const d of changed) {
        const cause: Divergence['cause'] = d.path === '' ? 'cascade' : setByOperations.has(`${d.target.$ref}.${d.path}`) ? 'computed' : 'drawn';
        divergences.push({ step: 0, cause, message: d.message, target: d.target, path: d.path });
    }
    // the slots no operation sets, per entity and slot: a finding for the model's owner
    const warnings = [...(generation.warnings ?? [])];
    for (const w of slotsNoOperationSets(index)) {
        const kept = options.keep?.has(`${w.entity}.${w.field}`);
        warnings.push({ code: 'SYN-W023', severity: 'warning', message: `${w.entity}.${w.field}: no operation sets it, so an instance the history creates holds what its creation gives it${w.optional ? ' (null)' : ' (a drawn default)'}${kept ? '; the scenario names it, and it keeps its drawn value' : ''}.`, declarations: [`${w.entity}.${w.field}`] } as never);
    }
    // a refused step about an instance the history never holds names none: the reason names its identity (rule 2)
    const held = new InstanceLookup(allIndividuals(run.generation).map(x => x.individual));
    const ever = new Set<string>();
    for (const s of run.generation.log ?? []) for (const r of [...(s.created ?? []), ...(((s as { removed?: { $entity: string; $id: unknown }[] }).removed ?? []).map(x => ({ $ref: x.$entity, id: x.$id })))]) ever.add(`${r.$ref}\u0000${idText(r.id)}`);
    const exactLog = (run.generation.log ?? []).map(s => (s.about && !held.one(s.about) && !ever.has(`${s.about.$ref}\u0000${idText(s.about.id)}`) ? (({ about: _a, ...rest }) => rest)(s) as GenerationStep : s));
    return { generation: { ...run.generation, log: exactLog, ...(warnings.length ? { warnings } : {}) } as Generation, divergences };
}

/** A command's identity field set to the generator's command identifier, when the command declares one. */
function commandIdentity(index: DomainIndex, command: string, id: unknown): Record<string, unknown> {
    const idf = index.commands.get(command)?.identity?.name;
    return idf ? { [idf]: id } : {};
}

/** The slots of the entities some operation creates that no operation sets and no default gives: SYN-W023's. */
function slotsNoOperationSets(index: DomainIndex): { entity: string; field: string; optional: boolean }[] {
    const set = slotsOperationsSet(index);
    const created = new Set<string>();
    for (const { construct: c } of index.declared) {
        for (const op of c.operations ?? []) {
            const visit = (cs: Clause[]) => {
                for (const x of cs) {
                    if (x.kind === 'foreach') visit((x.body as Clause[]) ?? []);
                    if (x.kind === 'creates') created.add(String(x.type));
                }
            };
            visit(clausesOf(op));
        }
        for (const sm of c.stateMachines ?? []) if ((sm.transitions ?? []).some(tr => tr.from === '[*]')) created.add(c.name);
    }
    const out: { entity: string; field: string; optional: boolean }[] = [];
    for (const name of [...created].sort()) {
        const c = index.rowSource(name);
        for (const f of c?.fields ?? []) {
            if (f.name === c!.identity?.name || set.has(`${name}.${f.name}`) || index.defaultOf(f) !== undefined) continue;
            if (index.typeOf(f.type).kind === 'collection') continue;
            out.push({ entity: name, field: f.name, optional: !!index.constraintsOf(f).optional });
        }
    }
    return out;
}

/**
 * The slots a scenario names (`Entity.field`, in a distribution, a rule, a pin): drawn as it asks even where no
 * operation sets them, so an exact history keeps them (phase 9, condition 1).
 */
export function scenarioKept(scenario: unknown): Set<string> {
    const out = new Set<string>();
    const visit = (x: unknown) => {
        if (Array.isArray(x)) x.forEach(visit);
        else if (x && typeof x === 'object') {
            for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
                if ((k === 'field' || k === 'path') && typeof v === 'string' && /^[A-Z][\w]*\.[A-Za-z_]\w*$/.test(v)) out.add(v);
                else visit(v);
            }
        }
    };
    visit(scenario);
    return out;
}

/** The emitter's option that makes a generated history exact (`toGeneration(dataset, model, { exact })`), for a scenario. */
export function exactOption(model: DomainModel | DomainIndex, scenario: unknown, env: RunEnv = {}): (doc: Generation) => Generation {
    const keep = scenarioKept(scenario);
    // `env` says where the model's written stubs are (R11.9): the planned history runs with them, as a run does
    return doc => exactHistory(model, doc, { keep }, env).generation;
}

// ---------------------------------------------------------------------------------------------------------------------
// Acceptance tests run by the interpreter (R12.10; ACCEPTANCE-METAMODEL.md)
// ---------------------------------------------------------------------------------------------------------------------

/** One test's result: passed, or the step and the member of its then that differs, with what was expected and what ran. */
export interface AcceptanceResult {
    test: string;
    passed: boolean;
    step?: number;
    member?: string;
    expected?: unknown;
    actual?: unknown;
}

type Json = Record<string, unknown>;

/**
 * Run a document of acceptance tests (`acceptance/1.json`): for each test, from its given (its individuals, its
 * clock, its run options), each step's when (a command, an event, a run to an instant) and, when it says so, what it
 * makes due until nothing is; each call to a stub answered from the given's `answers` by target and arguments, no
 * stub run. Its then is matched closed, every list whole: a placeholder binds a drawn identity where it first
 * appears (`$bind`), reads an instant or a date relative to the step's clock (`$now`, `$today`), or is not asserted
 * (`$any`). The first difference fails the test, naming the step and the member.
 */
export function runAcceptance(model: DomainModel | DomainIndex, document: { tests?: Json[]; model?: Json }, env: RunEnv = {}): { results: AcceptanceResult[] } {
    const index = indexOf(model);
    const results: AcceptanceResult[] = [];
    for (const [i, test] of (document.tests ?? []).entries()) {
        const name = String(test.name ?? `test ${i + 1}`);
        const given = (test.given ?? {}) as Json;
        const at0 = String(given.at ?? clockOf({ log: [] } as unknown as Generation, env));
        let g: Generation = {
            $schema: 'https://specy.ai/schemas/generation/1.json',
            name: 'acceptance',
            kind: 'story',
            synthetic: true,
            createdAt: at0,
            model: { ...((document.model ?? {}) as Json) },
            recipe: { tool: 'acceptance', version: '1', seed: '0', asOf: at0 },
            individuals: structuredClone((given.individuals ?? []) as Generation['individuals']),
            ...(given.run ? { run: structuredClone(given.run) } : {}),
        } as Generation;
        // the stubs answered from the given, by target and arguments; a call it holds no answer for, noted
        const answers = ((given.answers ?? []) as { target: string; arguments?: unknown; result?: unknown }[]).map(a => ({ ...a, key: `${a.target}\u0000${JSON.stringify(a.arguments ?? null)}` }));
        const unanswered: { target: string; arguments: unknown }[] = [];
        // a port's call (a service, a function the model does not declare) is answered; an operation's or a projection's
        // stub only when the given answers it
        const kinds = new Map<string, string | undefined>();
        const kindOf = (name: string) => {
            if (!kinds.has(name)) {
                const t = stubTarget(index, name);
                kinds.set(name, 'kind' in t ? t.kind : undefined);
            }
            return kinds.get(name);
        };
        const host: StubHost = {
            has: name => {
                const k = kindOf(name);
                return k === 'service' || k === 'function' || answers.some(a => a.target === name);
            },
            call: (target, args) => {
                const hit = answers.find(a => a.target === target && sameJson(a.arguments ?? null, args ?? null));
                if (hit) return { ok: true, value: structuredClone(hit.result) };
                // a call the given holds no answer for: one that returns nothing has none to give
                if (returnsSomething(index, target)) unanswered.push({ target, arguments: args });
                return { ok: true, value: undefined };
            },
        };
        const binds = new Map<string, unknown>();
        let clock = at0;
        let failure: AcceptanceResult | undefined;
        for (const st of (test.steps ?? []) as { step?: number; when: Json; then: Json }[]) {
            const when = st.when ?? {};
            const at = typeof when.at === 'string' ? when.at : clock;
            const here: RunEnv = { ...env, clock: at, stubs: host };
            const before = g.log?.length ?? 0;
            if (typeof when.command === 'string') {
                const r = applyCommand(index, g, { command: when.command, arguments: substituted(when.arguments ?? {}, binds) as Record<string, unknown>, ...(typeof when.operation === 'string' ? { operation: when.operation } : {}), ...(when.from ? { from: substituted(when.from, binds) as GenerationRef } : {}), at }, here);
                if (r.error) {
                    failure = { test: name, step: st.step, passed: false, member: 'outcome', expected: st.then?.outcome ?? null, actual: r.error };
                    break;
                }
                g = r.generation;
            } else if (typeof when.event === 'string') {
                g = inject(index, g, { event: when.event, ...(typeof when.context === 'string' ? { context: when.context } : {}), ...(when.payload ? { payload: substituted(when.payload, binds) as Record<string, unknown> } : {}) }, here).generation;
            } else if (typeof when.runUntil === 'string') {
                g = runUntil(index, g, { until: when.runUntil }, here).generation;
            }
            const own = (g.log ?? []).slice(before);
            const mine = typeof when.runUntil === 'string' ? undefined : own[0];
            // what ran because of the step (R12.10): with `runUntilQuiet`, what it made due at its instant (R7.6); for a
            // run to an instant, what the agenda brought due up to it; a refresh passed over. A when that does neither
            // asserts nothing about the agenda.
            let causes: GenerationStep[] | undefined;
            if (typeof when.runUntil === 'string') causes = own;
            else if (when.runUntilQuiet === true) {
                const n = g.log?.length ?? 0;
                g = runUntilQuiet(index, g, {}, here).generation;
                causes = [...own.slice(1), ...(g.log ?? []).slice(n)];
            }
            causes = causes?.filter(c => c.kind !== 'refresh');
            if (unanswered.length) {
                failure = { test: name, step: st.step, passed: false, member: 'answers', expected: null, actual: unanswered };
                break;
            }
            const diff = thenDifference(st.then ?? {}, mine, causes, binds, at);
            if (diff) {
                failure = { test: name, step: st.step, passed: false, ...diff };
                break;
            }
            clock = (g.log ?? []).at(-1)?.at ?? at;
        }
        results.push(failure ?? { test: name, passed: true });
    }
    return { results };
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Does what a stub stands for return a value (a service's operation or a function with a result type)? */
function returnsSomething(index: DomainIndex, name: string): boolean {
    const t = stubTarget(index, name);
    if (!('kind' in t)) return false;
    if (t.kind !== 'service') return true;
    const parts = name.split('.');
    const [owner, member] = parts.slice(-2);
    const c = (parts.length > 2 ? index.inContext(parts[0], owner) : undefined) ?? index.declared.find(d => d.construct.name === owner)?.construct;
    const op = (c?.operations ?? []).find(o => o.name === member) as { returns?: string } | undefined;
    return op?.returns !== undefined && op.returns !== 'void';
}

/** A reader's when with the identities bound before it (`$bind`) put back. */
function substituted(v: unknown, binds: Map<string, unknown>): unknown {
    if (Array.isArray(v)) return v.map(x => substituted(x, binds));
    if (v && typeof v === 'object') {
        const o = v as Json;
        if (Object.keys(o).length === 1 && '$bind' in o) return binds.get(String(o.$bind)) ?? null;
        return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, substituted(x, binds)]));
    }
    return v;
}

/** An offset of a placeholder (`+2d`, `-90min`) in milliseconds. */
function offsetMs(text: string): number | undefined {
    const m = /^([+-])(\d+)(ms|s|min|h|d|w)$/.exec(text);
    if (!m) return undefined;
    return (m[1] === '-' ? -1 : 1) * Number(m[2]) * { ms: 1, s: 1000, min: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[m[3] as 'ms']!;
}

/** Does an actual value read as the expected one, placeholders included (binding a `$bind` it meets first)? */
function matches(expected: unknown, actual: unknown, binds: Map<string, unknown>, clock: string): boolean {
    if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
        const e = expected as Json;
        const keys = Object.keys(e);
        if (keys.length === 1 && keys[0] === '$any') return true;
        if (keys.length === 1 && keys[0] === '$bind') {
            const n = String(e.$bind);
            if (binds.has(n)) return sameJson(binds.get(n), actual);
            binds.set(n, actual);
            return true;
        }
        if (keys.length === 1 && keys[0] === '$now') {
            const off = offsetMs(String(e.$now));
            return off !== undefined && typeof actual === 'string' && Date.parse(actual) === Date.parse(clock) + off;
        }
        if (keys.length === 1 && keys[0] === '$today') {
            const off = offsetMs(String(e.$today));
            return off !== undefined && typeof actual === 'string' && actual === new Date(Date.parse(clock.slice(0, 10)) + off).toISOString().slice(0, 10);
        }
        if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false;
        const a = actual as Json;
        // a reference: its context when both say one
        const own = Object.keys(a).filter(k => !(k === '$context' && !('$context' in e)) && a[k] !== undefined);
        if (own.length !== keys.length) return false;
        return keys.every(k => k in a && matches(e[k], a[k], binds, clock));
    }
    if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length && expected.every((x, i) => matches(x, actual[i], binds, clock));
    if (typeof expected === 'number' && typeof actual === 'number') return Math.abs(expected - actual) < 1e-9;
    return sameJson(expected ?? null, actual ?? null);
}

/** A closed list matched whole, in any order: each expected entry against one actual entry, binding as it goes. */
function listMatches(expected: unknown[], actual: unknown[], binds: Map<string, unknown>, clock: string): boolean {
    if (expected.length !== actual.length) return false;
    const left = [...actual];
    for (const e of expected) {
        const j = left.findIndex(a => {
            const trial = new Map(binds);
            return matches(e, a, trial, clock);
        });
        if (j < 0) return false;
        matches(e, left[j], binds, clock);
        left.splice(j, 1);
    }
    return true;
}

/** A step as a then reads it: each member in the then's shape. */
function thenOf(s: GenerationStep): Json {
    const ref = (r: GenerationRef | undefined) => (r ? { $ref: r.$ref, id: r.id, ...(r.$context !== undefined ? { $context: r.$context } : {}) } : null);
    const x = s as unknown as Json;
    return {
        ...(s.kind === 'command' ? { outcome: s.outcome } : {}),
        ...(s.rejection ? { rejection: s.rejection } : {}),
        transitions: (s.transitions ?? (s.transition ? [s.transition] : [])).map(t => ({ about: ref((t as { about?: GenerationRef }).about ?? s.about), machine: t.machine, from: t.from, to: t.to })),
        created: (s.created ?? []).map(r => ref(r)),
        removed: ((x.removed as Json[] | undefined) ?? []).map(r => ({ $ref: r.$entity ?? r.$ref, id: r.$id ?? r.id })),
        changes: (s.changes ?? []).map(c => ({ target: ref(c.target as GenerationRef), path: c.path, ...('from' in c ? { from: c.from ?? null } : {}), to: c.to ?? null })),
        events: (s.events ?? []).map(e => ({ name: e.name, ...(e.payload ? { payload: e.payload } : {}) })),
        calls: ((x.calls as { target: string; arguments?: unknown }[] | undefined) ?? []).map(c => ({ target: c.target, ...(c.arguments !== undefined ? { arguments: c.arguments } : {}) })),
        ...('returned' in x ? { returned: x.returned } : {}),
        defects: ((x.defects as { code?: string }[] | undefined) ?? []).map(d => d.code),
        alerts: ((x.alerts as { invariant?: string; about?: GenerationRef }[] | undefined) ?? []).map(a => ({ invariant: a.invariant, about: ref(a.about) })),
    };
}

/** The first member of a then the step does not match, with what was expected and what ran; undefined when it matches. */
function thenDifference(then: Json, step: GenerationStep | undefined, causes: GenerationStep[] | undefined, binds: Map<string, unknown>, clock: string): { member: string; expected: unknown; actual: unknown } | undefined {
    const actual = step ? thenOf(step) : {};
    if ('outcome' in then && then.outcome !== actual.outcome) return { member: 'outcome', expected: then.outcome, actual: actual.outcome };
    if (then.rejection !== undefined || actual.rejection !== undefined) {
        const e = (then.rejection ?? null) as Json | null;
        const a = (actual.rejection ?? null) as Json | null;
        // the rule that refused, as the model names it: its kind and what it names; a reason only a precondition's
        const ok = !!e && !!a && Object.keys(e).every(k => (k === 'reason' && a.kind !== 'precondition') || matches(e[k], a[k], binds, clock));
        if (!ok && !(e === null && a === null)) return { member: 'rejection', expected: e, actual: a };
    }
    for (const m of ['transitions', 'created', 'removed', 'changes', 'events', 'calls', 'defects', 'alerts']) {
        const e = (then[m] ?? []) as unknown[];
        const a = (actual[m] ?? []) as unknown[];
        if (!listMatches(e, a, binds, clock)) return { member: m, expected: e, actual: a };
    }
    if ('returned' in then && !matches(then.returned, actual.returned, binds, clock)) return { member: 'returned', expected: then.returned, actual: actual.returned };
    // the steps the agenda ran because of this one, in order, each its when and its then
    if (!causes) return undefined;
    const expectedCauses = (then.causes ?? []) as { when?: Json; then?: Json }[];
    if (expectedCauses.length !== causes.length) return { member: 'causes', expected: expectedCauses.length, actual: causes.map(c => c.command?.name ?? c.events?.[0]?.name ?? c.kind) };
    for (const [k, c] of expectedCauses.entries()) {
        const s = causes[k];
        const w = c.when ?? {};
        if (typeof w.command === 'string' && (s.command?.name !== w.command || (w.arguments && !matches(w.arguments, s.command?.arguments ?? {}, binds, clock)))) return { member: 'causes', expected: c, actual: s };
        if (typeof w.event === 'string' && !(s.events ?? []).some(e => e.name === w.event)) return { member: 'causes', expected: c, actual: s };
        const d = thenDifference(c.then ?? {}, s, undefined, binds, s.at);
        if (d) return { member: `causes.${d.member}`, expected: d.expected, actual: d.actual };
    }
    return undefined;
}

/**
 * A dataset as a system running its model would hold it (the lead's decision of 2026-11-23): its history planned by
 * the generator, run through the interpreter (`exactOption`), and its tables rendered from the generation that run
 * gives (`tablesOf`). The certificate's questions are then checked on what the model computes.
 */
export function exactDataset(domain: DomainModel, scenario: unknown, dataset: Dataset, options: { createdAt?: string } = {}): { dataset: Dataset; generation: Generation } {
    const generation = toGeneration(dataset, domain, { ...(options.createdAt ? { createdAt: options.createdAt } : {}), exact: exactOption(domain, scenario) });
    const tables = tablesOf(dataset, domain, generation);
    // the manifest counts the rows the tables now hold
    const rows = new Map(tables.map(t => [t.name, t.rows.length]));
    const manifest = { ...dataset.manifest, tables: dataset.manifest.tables.map(t => ({ ...t, rows: rows.get(t.name) ?? t.rows })) };
    return { dataset: { ...dataset, tables, manifest }, generation };
}

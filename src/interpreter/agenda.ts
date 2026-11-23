/**
 * The agenda (R1.6, R6.8, §7, §8): what is due to happen, derived from the model, the state before step 1, the run
 * options and the log, never stored, so that a replay and a fork see the same agenda. Each step puts its
 * consequences on it when it commits, in this order: the refreshes of the projections whose source it changed
 * (R8.6), the reactions to its events (R6.5), their deliveries to other contexts (R8.2), the compensations of the
 * invariants it broke (R5.6), the commands its calls issue (R3.11), the deadlines it arms or replaces (R7.2, R7.3).
 * A later step caused by an item consumes it. Ticks of recurring events are armed from the run's start (R7.4);
 * injections wait in `run.injections` (R8.3).
 */
import { compile, Duration, Miss, Unreadable, type StaticType } from '../core/expr.js';
import { parseExpr } from '../domain/expr.js';
import { DomainIndex, lowerFirst } from '../domain/index.js';
import type { ConstructModel } from '../domain/model.js';
import type { Generation, GenerationEvent, GenerationRef, GenerationStep } from '../emit/generation.js';
import { timeline } from '../edits/timeline.js';
import { occurrences, parseCron } from '../engine/cron.js';
import { designates, fieldsOf, handlersOf, reactionsTo, scopeOf } from './model.js';
import { BaseSweep, keyOf, State, type Ind } from './state.js';
import { Anchor } from '../rng/anchor.js';
import { addCalendar } from '../core/expr.js';

type Obj = Record<string, unknown>;

export interface AgendaItem {
    kind: 'command' | 'deadline' | 'tick' | 'delivery' | 'refresh' | 'injection';
    due: string;
    seq: number;
    /** The bounded context the item runs in, when the model has contexts. */
    context?: string;
    command?: string;
    event?: string;
    /** For a refresh: the read-only entity brought up to date. */
    projection?: { entity: string; context?: string };
    arguments?: Obj;
    payload?: Obj;
    about?: GenerationRef;
    causedBy?: { step: number; event?: string };
    /** The step and the name the item came from, to match the step that executes it (step 0: the run's start). */
    origin?: { step: number; eventId?: string; eventName?: string };
}

export interface RunOptions {
    reactionLatencyMs: number;
    deliveryLatencyMs: number;
    horizon?: string;
    stepBudget: number;
    causalDepth: number;
    disabledRecurringEvents: Set<string>;
    refresh: Record<string, { every?: string; lag?: string }>;
}

export function runOptions(g: Generation): RunOptions {
    const o = ((g as { run?: { options?: Obj } }).run?.options ?? {}) as Obj;
    return {
        reactionLatencyMs: durationText(o.reactionLatency) ?? 0,
        deliveryLatencyMs: durationText(o.deliveryLatency) ?? 0,
        horizon: typeof o.horizon === 'string' ? o.horizon : undefined,
        stepBudget: typeof o.stepBudget === 'number' ? o.stepBudget : 1000,
        causalDepth: typeof o.causalDepth === 'number' ? o.causalDepth : 64,
        disabledRecurringEvents: new Set(Array.isArray(o.disabledRecurringEvents) ? (o.disabledRecurringEvents as string[]) : []),
        refresh: (o.refresh && typeof o.refresh === 'object' ? o.refresh : {}) as RunOptions['refresh'],
    };
}

/** `30min`, `2d`, `100ms` (the contract's form) in milliseconds. */
export function durationText(v: unknown): number | undefined {
    if (typeof v !== 'string') return undefined;
    const m = /^(\d+(?:\.\d+)?)(ms|s|min|h|d|w)$/.exec(v);
    if (!m) return undefined;
    const n = Number(m[1]);
    return n * { ms: 1, s: 1000, min: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[m[2] as 'ms']!;
}

export const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');

/** When the run started: the clock before its first step (R1.5). */
export function runStart(g: Generation): string {
    return g.recipe?.asOf ?? g.createdAt;
}

const hasContexts = (index: DomainIndex) => index.declared.some(d => d.context !== undefined);
const EVENT_KINDS = new Set(['event', 'error-event', 'external-event', 'temporal-event']);

/** The declarations of an event by name, with their contexts. */
const declarationsByIndex = new WeakMap<DomainIndex, Map<string, readonly { construct: ConstructModel; context?: string }[]>>();

function eventDeclarations(index: DomainIndex, name: string): readonly { construct: ConstructModel; context?: string }[] {
    let all = declarationsByIndex.get(index);
    if (!all) {
        const found = new Map<string, { construct: ConstructModel; context?: string }[]>();
        for (const d of index.declared) {
            if (!EVENT_KINDS.has(String(d.construct.kind))) continue;
            const list = found.get(d.construct.name) ?? [];
            list.push(d);
            found.set(d.construct.name, list);
        }
        declarationsByIndex.set(index, (all = found));
    }
    return all.get(name) ?? [];
}

/**
 * The bounded context of a step (R8.1): its operation's for a command, its projection's for a refresh, its
 * instance's for an edit; for an event step, the context its event was delivered to, or the one that declares it.
 */
export function stepContext(index: DomainIndex, log: readonly GenerationStep[], s: GenerationStep, memo = new Map<number, string | undefined>()): string | undefined {
    if (!hasContexts(index)) return undefined;
    if (memo.has(s.step)) return memo.get(s.step);
    let out: string | undefined;
    if (s.kind === 'command' && s.command) {
        const hs = handlersOf(index, s.command.name).filter(h => !s.operation || h.op.name === s.operation);
        out = hs[0]?.context;
    } else if (s.kind === 'refresh') {
        const p = (s as { projection?: { entity: string; context?: string } }).projection;
        out = p?.context ?? index.declared.find(d => d.construct.name === p?.entity && d.construct.kind === 'read-only-entity')?.context;
    } else if (s.kind === 'edit') {
        out = (s.changes?.[0]?.target as GenerationRef | undefined)?.$context ?? s.about?.$context;
    } else if (s.kind === 'event' && s.events?.length) {
        const decls = eventDeclarations(index, s.events[0].name);
        const cause = s.causedBy ? log[s.causedBy.step - 1] : undefined;
        const cc = cause && cause.step !== s.step ? stepContext(index, log, cause, memo) : undefined;
        const delivered = cc !== undefined && decls.some(d => d.context === cc && d.construct.kind !== 'external-event') ? decls.find(d => d.construct.kind === 'external-event' && d.context !== cc) : undefined;
        out = delivered?.context ?? decls.find(d => d.construct.kind === 'temporal-event')?.context ?? s.about?.$context ?? (decls.length === 1 ? decls[0].context : (decls.find(d => d.construct.kind === 'external-event') ?? decls[0])?.context);
    }
    memo.set(s.step, out);
    return out;
}

export { sourceOf } from '../domain/sources.js';
import { sourceOf } from '../domain/sources.js';

/** The asynchronous projections: each read-only entity copied from a source entity of a loaded context (R8.4, R8.6). */
export function projections(index: DomainIndex): { entity: string; context?: string; by?: string; source: { entity: string; context?: string }; refresh?: { mode?: string; schedule?: string } }[] {
    const out: ReturnType<typeof projections> = [];
    for (const { construct: ro, context } of index.declared) {
        if (ro.kind !== 'read-only-entity' || (ro as { syncedVia?: string }).syncedVia !== 'asynchronous-projection') continue;
        const src = sourceOf(index, ro);
        if (!src) continue;
        const by = (ro as { projectedBy?: string }).projectedBy;
        const refresh = (ro as { refresh?: { mode?: string; schedule?: string } }).refresh;
        out.push({ entity: ro.name, ...(context !== undefined ? { context } : {}), ...(by ? { by } : {}), source: { entity: src.entity.name, context: src.context }, ...(refresh ? { refresh } : {}) });
    }
    return out;
}

/** When a projection is refreshed: its refresh clause (D10), else the run's policy (R8.6). */
function refreshPolicy(p: ReturnType<typeof projections>[number], options: RunOptions): { every?: string; lag?: string } {
    const run = options.refresh[`${p.context}.${p.entity}`] ?? options.refresh[p.entity] ?? {};
    if (p.refresh?.mode === 'every') return { every: p.refresh.schedule, lag: run.lag };
    if (p.refresh?.mode === 'on-change') return { lag: run.lag };
    return run;
}

/** Does a step create, change or remove an instance of an entity of a context? */
function touches(s: GenerationStep, entity: string, context: string | undefined, sctx: string | undefined): boolean {
    const hit = (r: { $ref?: string; $entity?: string; $context?: string } | undefined) => !!r && (r.$ref ?? r.$entity) === entity && (r.$context ?? sctx) === context;
    return (s.changes ?? []).some(c => hit(c.target as GenerationRef)) || (s.created ?? []).some(r => hit(r)) || (s.removed ?? []).some(r => hit(r as never));
}

/** The command an invariant's `compensation C` names (R5.6). */
export function compensationOf(enforcement: string | undefined): string | undefined {
    return enforcement ? /^compensation\s*\(?\s*([A-Za-z_][\w.]*)/.exec(enforcement)?.[1] : undefined;
}

/** The agenda after the generation's last step, at the run's clock. */
export function agendaOf(index: DomainIndex, g: Generation, clock: string, until?: number): AgendaItem[] {
    return partsAt(index, g, (g.log ?? []).length, clock, until).due;
}

/** An item of the agenda as one sweep of the whole log finds it: the step that armed it, and those that executed or replaced it. */
interface Entry {
    item: AgendaItem;
    armed: number;
    executed?: number;
    replaced?: number;
    /** Its instant, read once. */
    t?: number;
}

const dueOf = (e: Entry) => (e.t ??= Date.parse(e.item.due));

/** What one sweep of a generation's whole log finds, from which the agenda at any of its steps is read (`agendaAt`). */
interface Swept {
    entries: Entry[];
    /** The entries no step executed or replaced yet, in the order they were armed: the agenda after the last step. */
    open: Set<Entry>;
    /** The sequence number after each step (after the starting deadlines at 0): where the items an agenda adds then go on. */
    seqAfter: number[];
    timeline?: ReturnType<typeof timeline>;
    /** The steps with no cause that tick each recurring event, and that refresh each projection on its schedule, in order. */
    ticks: Map<string, number[]>;
    scheduledRefreshes: Map<string, number[]>;
    /** What the sweep was made of: a generation whose log changed since is swept again. */
    length: number;
    last?: GenerationStep;
    /** Carry the sweep on over the steps a later generation appended to this one's log (false: sweep it again). */
    extend?: (g: Generation) => boolean;
    /** The generation the sweep stands at, when it was carried on (its timeline is made again when asked for). */
    of?: Generation;
}

const sweeps = new WeakMap<Generation, Map<DomainIndex, Swept>>();

/** The last sweep made for each model: a run's next generation, whose log it starts, carries it on. */
const lastSweep = new WeakMap<DomainIndex, Swept>();

function sweptOf(index: DomainIndex, g: Generation): Swept {
    const log = g.log ?? [];
    let byIndex = sweeps.get(g);
    if (!byIndex) sweeps.set(g, (byIndex = new Map()));
    const hit = byIndex.get(index);
    if (hit && hit.length === log.length && hit.last === log.at(-1)) return hit;
    // a generation that appends steps to the last one swept, the rest the same: that sweep, carried on
    const prev = lastSweep.get(index);
    if (prev && prev.length > 0 && prev.length < log.length && log[prev.length - 1] === prev.last && prev.extend && sameStart(prev, g) && prev.extend(g)) {
        byIndex.set(index, prev);
        return prev;
    }
    const out = sweepLog(index, g);
    byIndex.set(index, out);
    lastSweep.set(index, out);
    sweptOptions.set(out, startKey(g));
    return out;
}

const startKey = (g: Generation) => JSON.stringify([(g as { run?: unknown }).run ?? null, g.recipe ?? null]);

/** Do two generations share what a sweep reads besides the log: the run's options, the recipe, the individuals' start? */
const sweptOptions = new WeakMap<Swept, string>();
function sameStart(sw: Swept, g: Generation): boolean {
    return sweptOptions.get(sw) === startKey(g);
}

/**
 * One sweep of the whole log: every item a step adds to the agenda (R6.8), with the step that armed it and those
 * that later executed or replaced it. The state after each step is built only for the steps that need it, on one index
 * carried forward (`BaseSweep`), so the sweep costs the log's length and what its steps change.
 */
function sweepLog(index: DomainIndex, g: Generation): Swept {
    const log = g.log ?? [];
    const options = runOptions(g);
    const t = log.length ? timeline(g, index) : undefined;
    const seed = String(g.recipe?.seed ?? '0');
    const entries: Entry[] = [];
    const open = new Set<Entry>();
    const seqAfter: number[] = [];
    let seq = 0;
    const deadlines = new Map<string, Entry>();
    // a deadline armed again, or whose instant was cleared, replaces the one before for the same event and instance
    const clearDeadline = (key: string, step: number) => {
        const prev = deadlines.get(key);
        if (prev && prev.replaced === undefined) {
            prev.replaced = step;
            open.delete(prev);
        }
        deadlines.delete(key);
    };
    const setDeadline = (key: string, item: AgendaItem, step: number) => {
        clearDeadline(key, step);
        const e: Entry = { item, armed: step };
        deadlines.set(key, e);
        entries.push(e);
        open.add(e);
    };
    const memo = new Map<number, string | undefined>();
    const projs = projections(index);
    const contexts = hasContexts(index);
    const ctxOfCommand = (command: string) => handlersOf(index, command)[0]?.context;
    // the temporal events, once: the relative ones by the event that arms them (R7.2), the absolute ones (R7.3)
    const relativeTo = new Map<string, { te: ConstructModel; context?: string; anchor: Obj }[]>();
    const absolutes: { te: ConstructModel; context?: string; anchor: { entity: string; field: string } }[] = [];
    for (const { construct: te, context } of index.declared) {
        if (te.kind !== 'temporal-event') continue;
        const anchor = (te as { anchor?: Obj }).anchor ?? {};
        if (anchor.kind === 'relative' && typeof anchor.reference === 'string') relativeTo.set(anchor.reference, [...(relativeTo.get(anchor.reference) ?? []), { te, context, anchor }]);
        const abs = absoluteAnchor(te);
        if (abs) absolutes.push({ te, context, anchor: abs });
    }

    // absolute deadlines of the instances the run starts from, for the values after the clock (R7.3)
    const initial = t ? t.at(0) : (g.individuals ?? []);
    for (const { construct: te, context } of index.declared) {
        const anchor = absoluteAnchor(te);
        if (!anchor) continue;
        const view = index.view(context);
        const st = new State(view, initial, context);
        for (const ind of st.all(anchor.entity) as Ind[]) {
            const due = instantOf(ind[anchor.field]);
            if (due === undefined || due <= Date.parse(runStart(g))) continue;
            setDeadline(`${te.name}\u0000${keyOf(ind)}`, { kind: 'deadline', due: iso(due), seq: seq++, ...(context !== undefined ? { context } : {}), event: te.name, about: refTo(ind), origin: { step: 0 } }, 0);
        }
    }

    seqAfter[0] = seq;
    const sweep = new BaseSweep();
    // the last step the sweep stands at, and the slots the steps since then wrote: all it has to compare
    let swept = -1;
    function* touchedSince(from: number, to: number): Iterable<number> {
        for (let j = from + 1; j <= to; j++) yield* t!.slotsTouched(j);
    }
    /** One step of the sweep: what it arms, on the state after it (`individualsAfter`, else read on the timeline). */
    const stepOf = (log: readonly GenerationStep[], s: GenerationStep, individualsAfter?: readonly Ind[]) => {
        if (s.probe) {
            seqAfter[s.step] = seq;
            return;
        }
        const arm = (item: AgendaItem) => {
            const e: Entry = { item, armed: s.step };
            entries.push(e);
            open.add(e);
        };
        const ctx = stepContext(index, log, s, memo);
        const view = index.view(ctx);
        // the state after the step, built when the step needs it, on the sweep's index: it costs what the steps since
        // the last one built changed, not the generation's size
        let afterState: State | undefined;
        const after = (): State => {
            if (afterState) return afterState;
            if (individualsAfter || !t) return (afterState = new State(view, individualsAfter ?? g.individuals ?? [], ctx));
            sweep.advance(t.slotsAt(s.step), swept < 0 ? undefined : touchedSince(swept, s.step));
            swept = s.step;
            return (afterState = State.on(view, sweep, ctx));
        };
        const ctxProp = (c: string | undefined) => (contexts && c !== undefined ? { context: c } : {});

        // 1. refreshes of the projections whose source the step changed, on change (R8.6)
        for (const p of projs) {
            const policy = refreshPolicy(p, options);
            if (policy.every) continue;
            if (!touches(s, p.source.entity, p.source.context, ctx)) continue;
            arm({ kind: 'refresh', due: iso(Date.parse(s.at) + (durationText(policy.lag) ?? 0)), seq: seq++, ...ctxProp(p.context), projection: { entity: p.entity, ...(p.context !== undefined ? { context: p.context } : {}) }, causedBy: { step: s.step }, origin: { step: s.step } });
        }

        // 2. the reactions to the step's events, in declaration order (R6.5)
        for (const e of s.events ?? []) {
            for (const r of reactionsTo(view, e.name, ctx)) {
                const about = aboutOf(view, after(), e, s);
                if (r.guard !== undefined && guard(view, after(), r.guard, e, about, new Date(s.at)) !== true) continue;
                const command = String((r as { effects?: unknown }).effects ?? '');
                if (!command) continue;
                const fresh = new Anchor(seed).stream('reaction', s.step, e.id ?? e.name, r.name);
                arm({ kind: 'command', due: iso(Date.parse(s.at) + options.reactionLatencyMs), seq: seq++, ...ctxProp(ctxOfCommand(command) ?? ctx), command, arguments: reactionArguments(view, r, command, e, about, after(), () => fresh.uuid()), causedBy: { step: s.step, event: e.name }, origin: { step: s.step, eventId: e.id, eventName: e.name } });
            }
        }

        // 3. deliveries to the contexts that declare the event as external, from this one (R8.2)
        if (ctx !== undefined) {
            for (const e of s.events ?? []) {
                const own = eventDeclarations(index, e.name).find(d => d.context === ctx);
                if (!own || own.construct.kind === 'external-event') continue;
                for (const d of eventDeclarations(index, e.name)) {
                    if (d.construct.kind !== 'external-event' || d.context === ctx || !fromNames(index, d.construct, ctx)) continue;
                    const payload: Obj = {};
                    for (const f of fieldsOf(d.construct)) payload[f.name] = (e.payload ?? {})[f.name] ?? null;
                    arm({ kind: 'delivery', due: iso(Date.parse(s.at) + options.deliveryLatencyMs), seq: seq++, ...ctxProp(d.context), event: e.name, payload, causedBy: { step: s.step, event: e.name }, origin: { step: s.step, eventId: e.id, eventName: e.name } });
                }
            }
        }

        // 4. compensations: the invariants with `compensation C` the step left broken (R5.6)
        if (s.kind === 'command' && s.outcome === 'accepted') {
            const seen = new Set<string>();
            const affected: Ind[] = [];
            for (const r of [...(s.changes ?? []).map(c => c.target as GenerationRef), ...(s.created ?? [])]) {
                const ind = after().get(r);
                if (!ind || seen.has(keyOf(ind))) continue;
                seen.add(keyOf(ind));
                affected.push(ind);
            }
            for (const ind of affected) {
                const c = view.inContext(ind.$context ?? ctx, ind.$entity) ?? view.rowSource(ind.$entity);
                if (!c) continue;
                for (const { inv } of view.invariantsOf(c)) {
                    const command = compensationOf(inv.enforcement);
                    if (!command) continue;
                    if (holds(view, after(), c, ind, inv.expression, new Date(s.at)) !== false) continue;
                    const fresh = new Anchor(seed).stream('compensation', s.step, inv.name, keyOf(ind));
                    arm({ kind: 'command', due: s.at, seq: seq++, ...ctxProp(ctxOfCommand(command) ?? ctx), command, arguments: commandFor(view, command, ind, () => fresh.uuid()), causedBy: { step: s.step }, origin: { step: s.step } });
                }
            }
        }

        // 5. the commands its calls issue, in call order (R3.11)
        (s.calls ?? []).forEach((c, ci) => {
            const name = c.target.split('.').pop()!;
            if (c.stub || !index.commands.has(name)) return;
            const args = { ...((c.arguments ?? {}) as Obj) };
            // the command's identity, when the call does not give it: a fresh correlation identifier
            const idName = view.commands.get(name)?.identity?.name;
            if (idName && (args[idName] === undefined || args[idName] === null)) args[idName] = new Anchor(seed).stream('call', s.step, ci).uuid();
            const target = ctxOfCommand(name) ?? ctx;
            const due = target !== ctx ? iso(Date.parse(s.at) + options.deliveryLatencyMs) : s.at;
            arm({ kind: 'command', due, seq: seq++, ...ctxProp(target), command: name, arguments: args, causedBy: { step: s.step }, origin: { step: s.step } });
        });

        // 6. deadlines armed or replaced: relative ones by the step's events (R7.2), absolute ones by its changes (R7.3)
        for (const e of s.events ?? []) {
            for (const { te, context, anchor } of relativeTo.get(e.name) ?? []) {
                if (ctx !== undefined && context !== undefined && context !== ctx) continue;
                const about = aboutOf(view, after(), e, s, te);
                const off = parseExpr(anchor.offset);
                let due: number | undefined;
                if (off.k === 'duration') due = addCalendar(Date.parse(s.at), off.amount, off.unit);
                if (due === undefined) continue;
                const key = `${te.name}\u0000${about ? keyOf(about) : ''}`;
                setDeadline(key, { kind: 'deadline', due: iso(due), seq: seq++, ...ctxProp(context), event: te.name, ...(about ? { about: refTo(about) } : {}), causedBy: { step: s.step, event: e.name }, origin: { step: s.step, eventId: e.id, eventName: e.name } }, s.step);
            }
        }
        for (const { te, context, anchor } of s.changes?.length ? absolutes : []) {
            for (const ch of s.changes ?? []) {
                const target = ch.target as GenerationRef;
                if (target.$ref !== anchor.entity || ch.path !== anchor.field || (target.$context ?? ctx) !== context) continue;
                const ind = after().get(target);
                const key = `${te.name}\u0000${keyOf(ind ?? { $entity: target.$ref, $id: target.id, $context: target.$context })}`;
                clearDeadline(key, s.step);
                const due = instantOf(ch.to);
                if (due === undefined) continue;
                setDeadline(key, { kind: 'deadline', due: iso(Math.max(due, Date.parse(s.at))), seq: seq++, ...ctxProp(context), event: te.name, about: ind ? refTo(ind) : target, causedBy: { step: s.step }, origin: { step: s.step } }, s.step);
            }
        }
        seqAfter[s.step] = seq;
    };

    // the step that executed each item, if one did: only a step it caused can have, or one with no cause for an item
    // with none; each step looks at the items armed by its cause, or at those with none, once, in log order
    const ticks = new Map<string, number[]>();
    const scheduledRefreshes = new Map<string, number[]>();
    const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
        const list = m.get(k);
        if (list) list.push(v);
        else m.set(k, [v]);
    };
    const byOrigin = new Map<number, Entry[]>();
    // those with no origin a step has not executed yet, in the order they were filed (a replaced one stays)
    const noOrigin = new Set<Entry>();
    let filed = 0;
    const file = () => {
        for (; filed < entries.length; filed++) {
            const e = entries[filed];
            if ((e.item.origin?.step ?? 0) > 0) push(byOrigin, e.item.origin!.step, e);
            else noOrigin.add(e);
        }
    };
    const mark = (s: GenerationStep) => {
        file();
        if (s.causedBy) {
            for (const e of byOrigin.get(s.causedBy.step) ?? [])
                if (e.executed === undefined && executes(s, e.item)) {
                    e.executed = s.step;
                    open.delete(e);
                }
            return;
        }
        if (s.kind === 'event') for (const e of s.events ?? []) push(ticks, e.name, s.step);
        const projection = (s as { projection?: { entity: string } }).projection;
        if (s.kind === 'refresh' && projection) push(scheduledRefreshes, projection.entity, s.step);
        if (s.kind === 'event' || s.kind === 'refresh')
            for (const e of noOrigin)
                if (executes(s, e.item)) {
                    e.executed = s.step;
                    open.delete(e);
                    noOrigin.delete(e);
                }
    };
    const out: Swept = { entries, open, seqAfter, timeline: t, ticks, scheduledRefreshes, length: 0, last: undefined };
    // every step armed first, then which step executed each item: an item is executed only by a later step
    for (const s of log) stepOf(log, s);
    for (const s of log) mark(s);
    out.length = log.length;
    out.last = log.at(-1);
    /**
     * The sweep carried on over steps appended since (a run's): each swept on the generation's individuals, which
     * is the state after it when every step after it changes nothing; false when that does not hold.
     */
    out.extend = (g2: Generation): boolean => {
        const log2 = g2.log ?? [];
        const added = log2.slice(out.length);
        const changesSomething = (x: GenerationStep) => !!(x.changes?.length || x.created?.length || x.removed?.length || x.transition || x.transitions?.length);
        if (added.slice(0, -1).some((x, i) => added.slice(i + 1).some(changesSomething))) return false;
        for (const x of added) stepOf(log2, x, g2.individuals ?? []);
        for (const x of added) mark(x);
        out.length = log2.length;
        out.last = log2.at(-1);
        out.timeline = undefined;
        out.of = g2;
        return true;
    };
    return out;
}

/**
 * Every item the log's steps armed, with the step that armed it and those that executed or replaced it: what a
 * replay checks a log's event steps and ties against (R12.8). Kept with the generation, as the agenda's sweep.
 */
export function agendaEntries(index: DomainIndex, g: Generation): readonly { item: AgendaItem; armed: number; executed?: number; replaced?: number }[] {
    return sweptOf(index, g).entries;
}

/**
 * The agenda as of step k of a generation (after its first k steps), at the clock: the agenda of the generation
 * forked at k, item for item, read from one sweep of the whole log kept with the generation, so that reading it at
 * every step of a timeline costs the sweep once (R6.8).
 */
export function agendaAt(index: DomainIndex, g: Generation, k: number, clock: string): AgendaItem[] {
    return partsAt(index, g, k, clock).due;
}

/**
 * The items a generator left undone as of step k (R1.6, §14 D26): armed by a step the recipe produced and due at
 * or before the recipe's as-of, so not due for a reader; listed apart, each with the warning that announces it.
 */
export function leftUndoneAt(index: DomainIndex, g: Generation, k: number, clock: string): (AgendaItem & { warning?: string })[] {
    // the warning of an item depends on its kind, command and cause's event only: found once for each
    const found = new Map<string, string | undefined>();
    return partsAt(index, g, k, clock).undone.map(it => {
        const key = `${it.kind}\u0000${it.command ?? ''}\u0000${it.event ?? ''}\u0000${it.causedBy?.event ?? ''}`;
        if (!found.has(key)) found.set(key, warningFor(index, g, it));
        const warning = found.get(key);
        return warning ? { ...it, warning } : it;
    });
}

/** A step the recipe produced: its origin left out or `recipe`, an edit aside (GENERATION-METAMODEL.md, Who added a step). */
const byRecipe = (s: GenerationStep | undefined) => !!s && s.kind !== 'edit' && (s.origin === undefined || s.origin === 'recipe');

/** The recipe's as-of as of step k: `recipe.asOf`, else the instant of the recipe's last step up to k. */
function recipeAsOf(g: Generation, k: number): number | undefined {
    if (g.recipe?.asOf) return Date.parse(g.recipe.asOf);
    const log = g.log ?? [];
    for (let j = Math.min(k, log.length) - 1; j >= 0; j--) if (byRecipe(log[j])) return Date.parse(log[j].at);
    return undefined;
}

/** The warning of the generation that announces an item it left undone: one naming its reaction, or its event. */
function warningFor(index: DomainIndex, g: Generation, it: AgendaItem): string | undefined {
    const names: string[] = [];
    if (it.kind === 'command' && it.causedBy?.event) {
        for (const r of reactionsTo(index, it.causedBy.event)) if ((r as { effects?: unknown }).effects === it.command) names.push(r.name);
    }
    if (it.event) names.push(it.event);
    if (it.command) names.push(it.command);
    const warnings = ((g as { warnings?: { code: string; message?: string; declarations?: string[] }[] }).warnings ?? []);
    const hit = warnings.find(w => (w.declarations ?? []).some(d => names.includes(d))) ?? warnings.find(w => names.some(n => (w.message ?? '').includes(n)));
    return hit?.code;
}

/** The agenda as of step k split in two: what is due (R6.8), and what the generator left undone (R1.6), unwarned. */
export function partsAt(index: DomainIndex, g: Generation, k: number, clock: string, until?: number): { due: AgendaItem[]; undone: AgendaItem[] } {
    const log = g.log ?? [];
    const sw = sweptOf(index, g);
    const options = runOptions(g);
    const projs = projections(index);
    const contexts = hasContexts(index);
    // what a step up to k armed and no step up to k executed or replaced
    // after the last step, those still open; at an earlier step, those armed by then and not yet executed or replaced
    // (a run asking for what is due by an instant: only those; the items it adds itself are all made, in their order)
    // a deadline that came due before the clock and left no step was suppressed by its guard (R7.5): left out here,
    // before any copy, as `applies` would
    const now = Date.parse(clock);
    const by = (e: Entry) => (until === undefined || dueOf(e) <= until) && !(e.item.kind === 'deadline' && dueOf(e) < now);
    const lastAt = log.length ? Date.parse(log[log.length - 1].at) : -Infinity;
    const atEnd = k >= log.length && sw.length === log.length && now >= lastAt;
    if (atEnd) {
        // a deadline due before the last step that left no step is suppressed at any clock from then on: no longer open
        for (const e of sw.open) if (e.item.kind === 'deadline' && dueOf(e) < lastAt) sw.open.delete(e);
    }
    const live = atEnd ? [...sw.open].filter(by) : sw.entries.filter(e => e.armed <= k && !(e.executed !== undefined && e.executed <= k) && !(e.replaced !== undefined && e.replaced <= k) && by(e));
    // what the recipe's steps armed and due by its as-of the generator left undone, by its own account (R1.6, D26)
    const asOf = recipeAsOf(g, k);
    const undoneEntries = new Set(asOf === undefined ? [] : live.filter(e => e.armed >= 1 && byRecipe(log[e.armed - 1]) && dueOf(e) <= asOf));
    const pending = live.filter(e => !undoneEntries.has(e)).map(e => ({ ...e.item }));
    let seq = sw.seqAfter[Math.min(k, sw.seqAfter.length - 1)] ?? 0;
    let currentAt: readonly Ind[] | undefined;
    // the state as of k: the generation's own after its last step; before it, its timeline's (made again for a carried-on sweep)
    const current = () => (currentAt ??= k >= log.length ? g.individuals ?? [] : (sw.timeline && !sw.of ? sw.timeline : timeline(g, index)).at(k));
    // whether a refresh would change anything, once per projection: it reads the instances as of k only
    const changes = new Map<string, boolean>();
    const wouldChange = (p: { entity: string; context?: string }) => {
        const key = `${p.context ?? ''}\u0000${p.entity}`;
        let hit = changes.get(key);
        if (hit === undefined) changes.set(key, (hit = refreshChanges(index, current(), p).changed));
        return hit;
    };
    // the last of a list of steps at or before k
    const lastUpTo = (steps: number[] | undefined): GenerationStep | undefined => {
        if (!steps?.length) return undefined;
        // after the last step, the list's last; else the last at or before k, found by halving (the list is in order)
        if (steps[steps.length - 1] <= k) return log[steps[steps.length - 1] - 1];
        let lo = 0;
        let hi = steps.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (steps[mid] <= k) lo = mid + 1;
            else hi = mid;
        }
        return lo === 0 ? undefined : log[steps[lo - 1] - 1];
    };
    const applies = (it: AgendaItem) => {
        if (it.kind === 'deadline') return Date.parse(it.due) >= now;
        // a refresh that would change nothing is not appended, and is no longer due (R8.6)
        if (it.kind === 'refresh') return wouldChange(it.projection!);
        return true;
    };
    const kept = pending.filter(applies);
    const undone = [...undoneEntries].map(e => ({ ...e.item })).filter(applies);
    // by instant, then by the order they were added; each instant read once, not at every comparison
    const order = (items: AgendaItem[]) =>
        items
            .map(it => ({ it, t: Date.parse(it.due) }))
            .sort((a, b) => a.t - b.t || a.it.seq - b.it.seq)
            .map(x => x.it);
    // the injections scheduled (R8.3)
    for (const inj of ((g as { run?: { injections?: Obj[] } }).run?.injections ?? []) as Obj[]) {
        const event = String(inj.event);
        const context = (inj.context as string | undefined) ?? eventDeclarations(index, event).find(d => d.construct.kind === 'external-event')?.context;
        kept.push({ kind: 'injection', due: String(inj.at), seq: seq++, ...(contexts && context !== undefined ? { context } : {}), event, ...(inj.payload ? { payload: inj.payload as Obj } : {}), ...(inj.about ? { about: inj.about as GenerationRef } : {}) });
    }
    // scheduled refreshes (`every "…"`): the first occurrence after the last such refresh, else after the run's start
    for (const p of projs) {
        const policy = refreshPolicy(p, options);
        if (!policy.every) continue;
        const cron = cronOf(policy.every);
        if (!cron) continue;
        const last = lastUpTo(sw.scheduledRefreshes.get(p.entity));
        // a tick that came before the clock and would change nothing left no step: the next one after the clock
        let from = Date.parse(last?.at ?? runStart(g));
        if (from < now && !wouldChange(p)) from = now;
        const until = options.horizon ? Date.parse(options.horizon) : from + 366 * 86_400_000;
        const next = nextOccurrence(policy.every, cron, from, until);
        if (next) kept.push({ kind: 'refresh', due: iso(next.getTime() + (durationText(policy.lag) ?? 0)), seq: seq++, ...(contexts && p.context !== undefined ? { context: p.context } : {}), projection: { entity: p.entity, ...(p.context !== undefined ? { context: p.context } : {}) } });
    }
    // ticks of recurring events: the first occurrence after the last tick of the event, else after the run's start
    for (const { construct: te, context } of index.declared) {
        if (te.kind !== 'temporal-event') continue;
        const anchor = (te as { anchor?: Obj }).anchor ?? {};
        if (anchor.kind !== 'recurring' || typeof anchor.schedule !== 'string' || options.disabledRecurringEvents.has(te.name)) continue;
        const cron = cronOf(anchor.schedule);
        if (!cron) continue;
        const last = lastUpTo(sw.ticks.get(te.name));
        const from = Date.parse(last?.at ?? runStart(g));
        const until = options.horizon ? Date.parse(options.horizon) : from + 366 * 86_400_000;
        const next = nextOccurrence(anchor.schedule, cron, from, until);
        if (next) kept.push({ kind: 'tick', due: iso(next.getTime()), seq: seq++, ...(contexts && context !== undefined ? { context } : {}), event: te.name });
    }
    return { due: order(kept), undone: order(undone) };
}

/** A schedule parsed once. */
const crons = new Map<string, ReturnType<typeof parseCron>>();
function cronOf(schedule: string): ReturnType<typeof parseCron> {
    if (!crons.has(schedule)) crons.set(schedule, parseCron(schedule));
    return crons.get(schedule);
}

/** The first occurrence of a schedule after an instant and up to another, found once for each (the agenda reads it at every step). */
const nexts = new Map<string, Date | undefined>();
function nextOccurrence(schedule: string, cron: NonNullable<ReturnType<typeof parseCron>>, from: number, until: number): Date | undefined {
    const key = `${schedule}\u0000${from}\u0000${until}`;
    if (!nexts.has(key)) {
        if (nexts.size > 50_000) nexts.clear();
        nexts.set(key, occurrences(cron, new Date(from + 1), new Date(until), 1)[0]);
    }
    return nexts.get(key);
}

const refTo = (ind: Ind): GenerationRef => ({ $ref: ind.$entity, id: ind.$id, ...(ind.$context !== undefined ? { $context: ind.$context } : {}) }) as GenerationRef;

/** `instant E.f` (R7.3): the entity and the field, else undefined. */
function absoluteAnchor(te: ConstructModel): { entity: string; field: string } | undefined {
    if (te.kind !== 'temporal-event') return undefined;
    const anchor = (te as { anchor?: Obj }).anchor ?? {};
    if (anchor.kind !== 'absolute' || typeof anchor.instant !== 'string') return undefined;
    const [entity, ...rest] = anchor.instant.split('.');
    return rest.length ? { entity, field: rest.join('.') } : undefined;
}

/** An instant or a date as milliseconds, a date at midnight UTC (R7.3); null or anything else: undefined. */
function instantOf(v: unknown): number | undefined {
    if (typeof v !== 'string') return undefined;
    const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : v);
    return Number.isNaN(ms) ? undefined : ms;
}

/** Does an external event's `from` name a context, or a module of it (R8.2)? */
function fromNames(index: DomainIndex, ev: ConstructModel, context: string): boolean {
    const from = String((ev as { from?: string; source?: string }).from ?? (ev as { source?: string }).source ?? '');
    return from === context || index.declared.some(d => d.module === from && d.context === context);
}

/** An invariant's value on an instance: true, false, or undefined when not held or unreadable. */
function holds(index: DomainIndex, state: State, c: ConstructModel, ind: Ind, expression: unknown, now: Date): unknown {
    try {
        const compiled = compile(parseExpr(expression), { index, self: c });
        const v = compiled.run({ self: ind, vars: new Map(), now, world: state });
        return v instanceof Miss ? undefined : v;
    } catch (err) {
        if (err instanceof Unreadable) return undefined;
        throw err;
    }
}

/** A compensation's command arguments, filled as a reaction's with the instance standing for the about one (R5.6, R6.6). */
function commandFor(index: DomainIndex, command: string, ind: Ind, fresh: () => string): Obj {
    const cmd = index.commands.get(command);
    const c = index.inContext(ind.$context, ind.$entity) ?? index.rowSource(ind.$entity);
    const out: Obj = {};
    for (const f of fieldsOf(cmd)) {
        if (c && designates(index, f, c, scopeOf(index, cmd))) out[f.name] = ind.$id;
        else if (f.name === cmd?.identity?.name && !index.entities.has(designated(index, f) ?? '')) out[f.name] = fresh();
        else if (f.name in ind) out[f.name] = ind[f.name];
    }
    return out;
}

/**
 * What a refresh of a projection would do on the current state (R8.6): copy the mapped slots of each source
 * instance, create the copy of a source instance that has none, remove the copy of one that is gone.
 */
/**
 * A refresh of an asynchronous projection (R8.6): each source instance copied through the slot mapping, a copy whose
 * source is gone removed. With `project`, a written projection stub makes each copy instead (R11.1): it receives the
 * source instance and returns the copy's slots, or null for "not projected"; the first that fails stops the refresh.
 */
export function refreshChanges(index: DomainIndex, individuals: readonly Ind[], projection: { entity: string; context?: string }, project?: (source: Ind) => { value: unknown } | { failed: { kind: 'service-failure' | 'stub-error'; reason: string } }): { changed: boolean; state: State; created: GenerationRef[]; removed: Ind[]; source?: { entity: string; context?: string }; by?: string; failed?: { kind: 'service-failure' | 'stub-error'; reason: string } } {
    const p = projections(index).find(x => x.entity === projection.entity && (projection.context === undefined || x.context === projection.context));
    const view = index.view(p?.context);
    const state = new State(view, individuals, p?.context);
    if (!p) return { changed: false, state, created: [], removed: [] };
    const ro = index.constructsOf(p.context ?? '')?.get(p.entity) ?? index.inContext(p.context, p.entity)!;
    const src = sourceOf(index, ro)!;
    const sources = new State(index.view(p.source.context), individuals, p.source.context).all(p.source.entity) as Ind[];
    // each slot of the copy and the source field it copies (the map's, else the same name, R8.4)
    const mapped = (ro.fields ?? []).filter(f => f.name !== ro.identity?.name).map(f => ({ slot: f.name, field: src.fieldOf(f.name) })).filter((m): m is { slot: string; field: string } => m.field !== undefined);
    const valueOf = (source: Ind, field: string) => structuredClone(field.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), source) ?? null);
    const copies = (state.all(p.entity) as Ind[]).filter(i => (i.$context ?? p.context) === p.context);
    const ids = new Set(sources.map(i => String(i.$id)));
    for (const source of sources) {
        let copy = copies.find(i => String(i.$id) === String(source.$id));
        if (project) {
            const r = project(source);
            if ('failed' in r) return { changed: false, state: new State(view, individuals, p.context), created: [], removed: [], source: p.source, ...(p.by ? { by: p.by } : {}), failed: r.failed };
            if (r.value === null || r.value === undefined) {
                // not projected: no copy of this source
                ids.delete(String(source.$id));
                continue;
            }
            const slots = r.value as Record<string, unknown>;
            if (!copy) copy = state.create(p.entity, source.$id, undefined, p.context);
            for (const f of ro.fields ?? []) {
                if (f.name === ro.identity?.name) continue;
                const v = f.name in slots ? structuredClone(slots[f.name] ?? null) : (copy[f.name] ?? null);
                if (JSON.stringify(copy[f.name] ?? null) !== JSON.stringify(v) || !(f.name in copy)) state.write(copy, f.name, v);
            }
            continue;
        }
        if (!copy) {
            copy = state.create(p.entity, source.$id, undefined, p.context);
            for (const f of ro.fields ?? []) {
                if (f.name === ro.identity?.name) continue;
                const m = mapped.find(x => x.slot === f.name);
                state.write(copy, f.name, m ? valueOf(source, m.field) : null);
            }
            continue;
        }
        for (const m of mapped) {
            const v = valueOf(source, m.field);
            if (JSON.stringify(copy[m.slot] ?? null) !== JSON.stringify(v)) state.write(copy, m.slot, v);
        }
    }
    for (const copy of copies) if (!ids.has(String(copy.$id))) state.remove(copy);
    const changed = state.changes().length > 0 || state.created.length > 0 || state.removed.length > 0;
    return { changed, state, created: state.created, removed: state.removed, source: p.source, ...(p.by ? { by: p.by } : {}) };
}

/** Does a step execute an item: caused by the item's origin, of its command, event or projection? */
function executes(s: GenerationStep, it: AgendaItem): boolean {
    if (it.origin?.step === 0) {
        // a deadline armed from the instances the run started from: its event step, with no cause, about the instance
        return it.kind === 'deadline' && s.kind === 'event' && !s.causedBy && (s.events ?? []).some(e => e.name === it.event) && !!s.about && String(s.about.id) === String(it.about?.id);
    }
    if (it.kind === 'refresh' && !it.origin) return s.kind === 'refresh' && !s.causedBy && s.at === it.due && (s as { projection?: { entity: string } }).projection?.entity === it.projection?.entity;
    if (!it.origin || !s.causedBy || s.causedBy.step !== it.origin.step) return false;
    if (it.origin.eventId && s.causedBy.event && s.causedBy.event !== it.origin.eventId && s.causedBy.event !== it.origin.eventName) return false;
    if (it.kind === 'command') return s.kind === 'command' && s.command?.name === it.command;
    if (it.kind === 'deadline' || it.kind === 'delivery') return s.kind === 'event' && (s.events ?? []).some(e => e.name === it.event);
    if (it.kind === 'refresh') return s.kind === 'refresh' && (s as { projection?: { entity: string } }).projection?.entity === it.projection?.entity;
    return false;
}

/** The instance an event is about (R6.3): the step's, when the types agree, else the one a payload field designates. */
export function aboutOf(index: DomainIndex, state: State, e: GenerationEvent, s?: GenerationStep, declared?: ConstructModel): Ind | undefined {
    const ev = declared ?? index.events.get(e.name);
    const about = (ev as { about?: string } | undefined)?.about;
    if (!about) return undefined;
    if (s?.about && s.about.$ref === about) {
        const hit = state.get(s.about);
        if (hit) return hit;
    }
    const c = index.rowSource(about);
    if (!c) return undefined;
    for (const f of fieldsOf(ev)) {
        if (!designates(index, f, c) && f.name !== c.identity?.name) continue;
        const v = (e.payload ?? {})[f.name];
        if (v === undefined || v === null) continue;
        const hit = state.get({ $ref: about, id: v });
        if (hit) return hit;
    }
    return undefined;
}

/**
 * A guard on the state and the event (R6.5): `event.f` and a bare field of the event read the payload, then the
 * about entity's name or a bare field of it the about instance, then another entity's name the instance a payload
 * field designates. True fires; false, unknown or not held does not.
 */
const compiledGuards = new WeakMap<DomainIndex, Map<string, ReturnType<typeof compile>>>();

export function guard(index: DomainIndex, state: State, expr: unknown, e: GenerationEvent, about: Ind | undefined, now: Date, expectEnum?: string): unknown {
    const ev = index.events.get(e.name);
    const payload = (e.payload ?? {}) as Obj;
    const vars = new Map<string, StaticType>();
    const values = new Map<string, unknown>();
    const record: StaticType = { k: 'record', name: e.name };
    vars.set('event', record);
    values.set('event', payload);
    vars.set(lowerFirst(e.name), record);
    values.set(lowerFirst(e.name), payload);
    for (const f of fieldsOf(ev)) {
        if (!(f.name in payload)) continue;
        vars.set(f.name, staticOfType(index, f.type));
        values.set(f.name, payload[f.name]);
    }
    for (const c of index.entities.values()) {
        if (about && c.name === about.$entity) continue;
        const f = fieldsOf(ev).find(x => designates(index, x, c));
        if (!f || payload[f.name] === undefined) continue;
        vars.set(c.name, { k: 'entity', name: c.name });
        values.set(c.name, state.get({ $ref: c.name, id: payload[f.name] }) ?? null);
    }
    const self = about ? index.rowSource(about.$entity) : undefined;
    try {
        // compiled once for each guard, event, class and set of names it can read (a tick tries it on every instance)
        const key = JSON.stringify([expr, e.name, about?.$entity ?? null, expectEnum ?? null, [...vars.keys()]]);
        let byIndex = compiledGuards.get(index);
        if (!byIndex) compiledGuards.set(index, (byIndex = new Map()));
        let compiled = byIndex.get(key);
        if (!compiled) byIndex.set(key, (compiled = compile(parseExpr(expr), { index, self, vars, ...(expectEnum ? { expectEnum } : {}) })));
        return compiled.run({ self: about, vars: values, now, world: state });
    } catch (err) {
        if (err instanceof Unreadable) return undefined;
        throw err;
    }
}

function staticOfType(index: DomainIndex, type: string | undefined): StaticType {
    if (!type) return { k: 'any' };
    const t = index.typeOf(type);
    switch (t.kind) {
        case 'entity':
            return { k: 'entity', name: t.name };
        case 'value':
            return { k: 'value', name: t.name };
        case 'enum':
            return { k: 'enum', name: t.name };
        case 'collection':
            return { k: 'list', of: { k: 'any' } };
        case 'primitive':
            return { k: 'prim', name: ['int', 'long', 'decimal', 'double', 'float', 'number'].includes(t.name) ? 'number' : t.name === 'date' || t.name === 'datetime' || t.name === 'boolean' ? (t.name as 'date') : 'string' };
        default:
            return { k: 'any' };
    }
}

/**
 * A reaction's command arguments (R6.6): a field the reaction maps takes its expression; every other one, the
 * event's payload field of its name, else the identity of the about instance when it designates its entity, else
 * a fresh correlation identifier for the command's identity, else the about instance's slot of its name.
 */
export function reactionArguments(index: DomainIndex, r: ConstructModel, command: string, e: GenerationEvent, about: Ind | undefined, state: State, fresh: () => string): Obj {
    const cmd = index.commands.get(command);
    const payload = (e.payload ?? {}) as Obj;
    const out: Obj = {};
    const mapped = ((r as { arguments?: { field: string; value: unknown }[] }).arguments ?? []) as { field: string; value: unknown }[];
    for (const m of mapped) {
        // a bare enum member mapped to a field of that enum reads as one (R3.1 item 8)
        const ft = cmd?.fields?.find(f => f.name === m.field);
        const t = ft ? index.typeOf(ft.type) : undefined;
        const v = guard(index, state, m.value, e, about, new Date(), t?.kind === 'enum' ? t.name : undefined);
        out[m.field] = v instanceof Miss ? null : v instanceof Duration ? v.ms : v;
    }
    const aboutClass = about ? index.rowSource(about.$entity) : undefined;
    for (const f of fieldsOf(cmd)) {
        if (f.name in out) continue;
        if (f.name in payload && payload[f.name] !== null) out[f.name] = payload[f.name];
        else if (about && aboutClass && designates(index, f, aboutClass)) out[f.name] = about.$id;
        else if (f.name === cmd?.identity?.name && !index.entities.has(designated(index, f) ?? '')) out[f.name] = fresh();
        else if (about && f.name in about) out[f.name] = about[f.name];
    }
    return out;
}

/** The entity a field designates (R2.5), if any. */
function designated(index: DomainIndex, f: { name: string; type?: string }): string | undefined {
    return [...index.entities.values()].find(c => designates(index, f, c))?.name;
}

/** An instant plus a duration on the calendar (R3.4): the core's (`addCalendar`, src/core/expr.ts). */
export { addCalendar };

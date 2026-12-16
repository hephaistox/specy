/**
 * Causality, read once at plan time: which events each walked transition
 * emits, which reactions listen to them, and what those reactions force.
 *
 * A reaction is the only way an event causes a command. When a walk emits an
 * event, every reaction listening to it issues its command within the
 * reaction latency, on the row the event reaches (the same row, its per
 * parent, or its per children). When that command drives a transition the row
 * can take from where it stands, the row's walk takes it then; when it drives
 * an operation outside the machine, the command and the events it emits are
 * logged. Commands may also come from users, so a transition a reaction can
 * issue is not forced to have one; but when its trigger is an event no walk
 * emits (an error event, an external event), the walk records that trigger as
 * the transition's cause, and the trigger's other reactions follow from it.
 *
 * Relative temporal events with a fixed offset become deadlines on the row
 * whose transition emitted the reference event: if the row still stands where
 * the reaction's transition applies when the deadline passes, it takes that
 * transition then. Recurring events are logged on their schedule.
 */
import type { ConstructModel, OperationModel } from '../domain/model.js';
import { DomainIndex } from '../domain/index.js';
import { parseExpr, render, type Node } from '../domain/expr.js';
import { durationMs } from './eval.js';
import { isCalendarUnit } from '../core/expr.js';
// the interpreter's one rule of which field names an instance (R2.5): the generator judges designation as it does
import { createsOwner, designates } from '../interpreter/model.js';
import { stepEffect } from './walk.js';
import type { EntityPlan } from './plan.js';
import { classify, type Conjunct } from './conditions.js';

export interface Obligation {
    reaction: string;
    event: string;
    /** The label of the transition the reaction's command drives on the target row. */
    label: string;
    /** States the target can take that transition from. */
    from: Set<string>;
    /** The guard on the target row's walk, when it has one the walk can decide. */
    guard?: Conjunct;
}

export interface Deadline {
    temporal: string;
    /** Labels whose step starts the countdown (they emit the reference event, or set the anchoring field). */
    refLabels: Set<string>;
    offsetSeconds: number;
    /** A calendar offset (months, years, business days): placed on the calendar from the countdown's start (R7.2). */
    calendar?: { amount: number; unit: string };
    /** The temporal event's own guard on the row, when the walk can decide it. */
    guard?: Conjunct;
    obligations: Obligation[];
    /** Reactions to the temporal event that drive operations outside the machine: logged. */
    logged: string[];
}

export interface Behavior {
    entity: string;
    /** Events each label's step emits, in clause order. */
    emits: Map<string, string[]>;
    /** Triggers a label's step records as its cause: events no walk emits, about this entity. */
    causes: Map<string, string[]>;
    /** Reactions to events this entity's steps emit or record, driving its own transitions. */
    self: Map<string, Obligation[]>;
    /** Reactions to events this entity's steps emit or record, driving its per parent's transitions. */
    toParent: Map<string, Obligation[]>;
    /** Reactions to events its per parent's steps emit, driving this entity's transitions. */
    fromParent: Map<string, Obligation[]>;
    deadlines: Deadline[];
}

export interface ReactionInfo {
    reaction: ConstructModel;
    name: string;
    triggers: string[];
    guard?: Node;
    command: string;
    /** The entity or service whose operation handles the command. */
    owner?: string;
    ownerIsEntity: boolean;
    operation?: OperationModel;
    /** The handling operation drives transitions of the owner's machine. */
    drivesTransition: boolean;
}

export interface Causality {
    latencySeconds: number;
    reactions: ReactionInfo[];
    byTrigger: Map<string, ReactionInfo[]>;
    /** Entities and labels that emit each event. */
    emitters: Map<string, { entity: string; label: string; transition: boolean }[]>;
    behaviors: Map<string, Behavior>;
    /** What the walk does not make happen, for warnings. */
    unenforced: { reaction: string; why: string }[];
    temporal: Map<string, ConstructModel>;
}

export const DEFAULT_LATENCY_SECONDS = 60;

function handlerOf(index: DomainIndex, command: string): { owner: ConstructModel; op: OperationModel } | undefined {
    for (const c of [...index.entities.values()]) for (const op of c.operations ?? []) if (op.on === command) return { owner: c, op };
    for (const c of index.servicesWithOperations()) for (const op of c.operations ?? []) if (op.on === command) return { owner: c, op };
    return undefined;
}

export function planCausality(index: DomainIndex, byName: Map<string, EntityPlan>, latencySeconds = DEFAULT_LATENCY_SECONDS): Causality {
    const emitters = new Map<string, { entity: string; label: string; transition: boolean }[]>();
    for (const ep of byName.values()) {
        const labels = new Set((ep.machine?.transitions ?? []).map(t => t.on));
        for (const op of ep.construct.operations ?? []) {
            const label = op.name;
            const transitionLabel = [...labels].find(l => index.operationByLabel(ep.construct, l) === op);
            for (const e of stepEffect(ep.construct, index, transitionLabel ?? label).emits) {
                const list = emitters.get(e.event) ?? [];
                list.push({ entity: ep.name, label: transitionLabel ?? label, transition: transitionLabel !== undefined });
                emitters.set(e.event, list);
            }
        }
    }
    const reactions: ReactionInfo[] = [];
    const byTrigger = new Map<string, ReactionInfo[]>();
    for (const r of index.reactions) {
        const command = String(r.effects ?? '');
        const h = handlerOf(index, command);
        const ownerPlan = h ? byName.get(h.owner.name) : undefined;
        const labels = new Set((ownerPlan?.machine?.transitions ?? []).map(t => t.on));
        const drives = !!h && !!ownerPlan && [...labels].some(l => index.operationByLabel(ownerPlan.construct, l) === h.op);
        const info: ReactionInfo = {
            reaction: r,
            name: r.name,
            triggers: (r.triggeredBy ?? []).map(String),
            guard: r.guard !== undefined ? parseExpr(r.guard) : undefined,
            command,
            owner: h?.owner.name,
            ownerIsEntity: !!h && index.entities.has(h.owner.name),
            operation: h?.op,
            drivesTransition: drives,
        };
        reactions.push(info);
        for (const t of info.triggers) byTrigger.set(t, [...(byTrigger.get(t) ?? []), info]);
    }
    const temporal = new Map<string, ConstructModel>();
    for (const [name, ev] of index.events) if (ev.kind === 'temporal-event') temporal.set(name, ev);

    const unenforced: { reaction: string; why: string }[] = [];
    // a reaction to an event about no instance, whose command must name an instance of an entity: the event cannot
    // give it (neither `about` nor a field that designates the owner, R6.6), so the interpreter refuses the command
    // (no-target, R2.5); the generator does not log it as run
    for (const r of reactions) {
        if (r.drivesTransition || !r.ownerIsEntity || !r.owner || !byName.has(r.owner)) continue;
        const owner = byName.get(r.owner)!.construct;
        // a command that creates its owner names no instance: it needs none (R2.6)
        if (r.operation && createsOwner(r.operation, owner)) continue;
        for (const t of r.triggers) {
            const ev = index.events.get(t);
            if (!ev || typeof (ev as { about?: unknown }).about === 'string') continue;
            if ((ev.fields ?? []).some(f => designates(index, f, owner))) continue;
            unenforced.push({ reaction: r.name, why: `${t} is about no instance and names no ${r.owner}: its ${r.command} would name none, and the interpreter refuses it (no-target)` });
        }
    }
    const behaviors = new Map<string, Behavior>();
    const labelOf = (ep: EntityPlan, op: OperationModel | undefined) => (ep.machine?.transitions ?? []).find(t => index.operationByLabel(ep.construct, t.on) === op)?.on;
    const fromStates = (ep: EntityPlan, label: string) => new Set((ep.machine?.transitions ?? []).filter(t => t.on === label).map(t => t.from));

    const obligation = (r: ReactionInfo, event: string, target: EntityPlan): Obligation | undefined => {
        const label = labelOf(target, r.operation);
        if (!label) return undefined;
        let guard: Conjunct | undefined;
        if (r.guard) {
            guard = classify(r.guard, target, { index, byName });
            if (guard.support !== 'walk') {
                unenforced.push({ reaction: r.name, why: `its guard ${render(r.guard)} reads what the walk cannot decide (${guard.why ?? guard.support}); ${r.command} is not forced on ${target.name}` });
                return undefined;
            }
        }
        return { reaction: r.name, event, label, from: fromStates(target, label), guard };
    };

    for (const ep of byName.values()) {
        if (!ep.machine) continue;
        const b: Behavior = { entity: ep.name, emits: new Map(), causes: new Map(), self: new Map(), toParent: new Map(), fromParent: new Map(), deadlines: [] };
        for (const t of ep.machine.transitions) {
            if (b.emits.has(t.on)) continue;
            b.emits.set(t.on, stepEffect(ep.construct, index, t.on).emits.map(e => e.event));
            // the transition's command, when a reaction issues it: a trigger no walk emits is recorded as its cause
            const op = index.operationByLabel(ep.construct, t.on);
            const causes: string[] = [];
            for (const r of reactions) {
                if (r.owner !== ep.name || r.operation !== op || !op) continue;
                for (const trig of r.triggers) {
                    const ev = index.events.get(trig);
                    if (!ev || ev.kind === 'temporal-event') continue;
                    if ((emitters.get(trig) ?? []).length) continue;
                    if (ev.about && ev.about !== ep.name) continue;
                    if (!causes.includes(trig)) causes.push(trig);
                }
            }
            if (causes.length) b.causes.set(t.on, causes.slice(0, 1));
        }
        behaviors.set(ep.name, b);
    }

    // reactions to what each entity's steps emit or record
    for (const b of behaviors.values()) {
        const ep = byName.get(b.entity)!;
        const emitted = new Set<string>([...b.emits.values()].flat());
        const events = new Set<string>([...emitted, ...[...b.causes.values()].flat()]);
        for (const e of events) {
            for (const r of byTrigger.get(e) ?? []) {
                if (!r.drivesTransition || !r.owner) continue;
                const target = byName.get(r.owner)!;
                if (r.owner === ep.name) {
                    const o = obligation(r, e, target);
                    if (o) b.self.set(e, [...(b.self.get(e) ?? []), o]);
                } else if (ep.per?.parent === r.owner) {
                    const o = obligation(r, e, target);
                    if (o) b.toParent.set(e, [...(b.toParent.get(e) ?? []), o]);
                } else if (target.per?.parent === ep.name) {
                    if (!emitted.has(e)) {
                        unenforced.push({ reaction: r.name, why: `${e} is recorded on ${ep.name} as the cause of its own transition; ${r.command} is not forced on its ${r.owner} rows` });
                        continue;
                    }
                    const o = obligation(r, e, target);
                    const tb = behaviors.get(target.name);
                    if (o && tb) tb.fromParent.set(e, [...(tb.fromParent.get(e) ?? []), o]);
                } else {
                    unenforced.push({ reaction: r.name, why: `${e} comes from ${ep.name}, which is not ${r.owner}'s per parent nor generated per ${r.owner}; ${r.command} is not forced` });
                }
            }
        }
    }

    // reactions that run an operation outside a machine: logged when their target and guard can be resolved
    const KNOWN = new Set(['now', 'today', 'sum', 'count', 'size', 'min', 'max', 'avg', 'abs', 'isEmpty', 'isNotEmpty']);
    const calls = (n: Node): string | undefined => {
        if (n.k === 'call') return KNOWN.has(n.fn.split('.').pop() ?? n.fn) ? n.args.map(calls).find(Boolean) : n.fn;
        if (n.k === 'bin') return calls(n.left) ?? calls(n.right);
        if (n.k === 'not') return calls(n.operand);
        return undefined;
    };
    for (const r of reactions) {
        if (r.drivesTransition) continue;
        const fn = r.guard ? calls(r.guard) : undefined;
        if (fn) {
            unenforced.push({ reaction: r.name, why: `its guard calls ${fn}(), which synthy cannot evaluate; ${r.command} is not logged` });
            continue;
        }
        if (!r.owner || !byName.has(r.owner)) continue; // services: one command per trigger
        const target = byName.get(r.owner)!;
        for (const e of r.triggers) {
            const sources = new Set<string>((emitters.get(e) ?? []).map(x => x.entity));
            for (const b of behaviors.values()) if ([...b.causes.values()].some(l => l.includes(e))) sources.add(b.entity);
            const about = index.events.get(e)?.about;
            if (typeof about === 'string' && index.events.get(e)?.kind === 'temporal-event') sources.add(about);
            for (const src of sources) {
                const sp = byName.get(src);
                if (!sp || src === r.owner || sp.per?.parent === r.owner || sp.singleRefs.some(x => x.target === r.owner) || target.per?.parent === src) continue;
                unenforced.push({ reaction: r.name, why: `${e} comes from ${src}, which reaches no ${r.owner} row; ${r.command} is not logged for it` });
            }
        }
    }

    // temporal events: deadlines on the row whose step starts the countdown
    for (const [name, ev] of temporal) {
        const anchor = (ev.anchor ?? {}) as Record<string, unknown>;
        const about = typeof ev.about === 'string' ? ev.about : undefined;
        const listeners = byTrigger.get(name) ?? [];
        if (anchor.kind === 'recurring') {
            for (const r of listeners) if (r.drivesTransition) unenforced.push({ reaction: r.name, why: `${name} recurs on a schedule; the transitions it would drive on every row are not forced` });
            continue;
        }
        const target = about ? byName.get(about) : undefined;
        const b = about ? behaviors.get(about) : undefined;
        if (!about || !target || !b) {
            for (const r of listeners) if (r.drivesTransition) unenforced.push({ reaction: r.name, why: `${name} is not about a generated entity with a machine` });
            continue;
        }
        let refLabels: Set<string> | undefined;
        let offsetSeconds: number | undefined;
        let calendar: { amount: number; unit: string } | undefined;
        let why: string | undefined;
        if (anchor.kind === 'relative') {
            const ref = String(anchor.reference ?? '');
            const off = parseExpr(anchor.offset);
            if (off.k === 'duration') {
                offsetSeconds = Math.round(durationMs(off.amount, off.unit) / 1000);
                // a month, a year, a business day: its length depends on when the countdown starts
                if (isCalendarUnit(off.unit)) calendar = { amount: off.amount, unit: off.unit };
            } else why = `its offset ${render(off)} depends on a field`;
            refLabels = new Set([...b.emits].filter(([, evs]) => evs.includes(ref)).map(([l]) => l));
            if (!refLabels.size && !why) why = `its reference event ${ref} is not emitted by ${about}'s transitions`;
        } else if (anchor.kind === 'absolute') {
            const instant = parseExpr(anchor.instant);
            const field = instant.k === 'path' ? instant.path.split('.').filter((s, i) => !(i === 0 && (s === about || s === about[0].toLowerCase() + about.slice(1)))) : [];
            refLabels = new Set((target.machine?.transitions ?? []).filter(t => field.length === 1 && stepEffect(target.construct, index, t.on).assigns.some(a => a.field === field[0] && a.value.k === 'call' && /now$/.test(a.value.fn))).map(t => t.on));
            offsetSeconds = 0;
            if (!refLabels.size) why = `its instant ${render(instant)} is not set by a transition of ${about}`;
        } else {
            why = 'its anchor is not readable';
        }
        let guard: Conjunct | undefined;
        if (ev.guard !== undefined) {
            guard = classify(parseExpr(ev.guard), target, { index, byName });
            if (guard.support !== 'walk') why ??= `its guard reads what the walk cannot decide`;
        }
        const obligations: Obligation[] = [];
        const logged: string[] = [];
        for (const r of listeners) {
            // the planner places time by differences of fixed length: a calendar offset's driven transition is not forced
            if (r.drivesTransition && calendar) {
                unenforced.push({ reaction: r.name, why: `${name}'s offset is ${calendar.amount} ${calendar.unit}, whose length depends on the day the countdown starts: the deadline is placed on the calendar, the transition it would drive is not forced` });
                continue;
            }
            if (r.drivesTransition && r.owner === about) {
                const o = obligation(r, name, target);
                if (o) obligations.push(o);
            } else if (r.drivesTransition) {
                unenforced.push({ reaction: r.name, why: `${name} is about ${about} but ${r.command} drives ${r.owner}` });
            } else logged.push(r.name);
        }
        if (why) {
            for (const r of listeners) unenforced.push({ reaction: r.name, why: `${name} is not placed in time: ${why}` });
            continue;
        }
        b.deadlines.push({ temporal: name, refLabels: refLabels!, offsetSeconds: offsetSeconds!, ...(calendar ? { calendar } : {}), guard, obligations, logged });
    }
    return { latencySeconds, reactions, byTrigger, emitters, behaviors, unenforced, temporal };
}

/** True when the entity's walk has anything a reaction or a deadline forces on it. */
export function hasObligations(b: Behavior | undefined): boolean {
    if (!b) return false;
    return [...b.self.values()].some(l => l.length) || [...b.toParent.values()].some(l => l.length) || [...b.fromParent.values()].some(l => l.length) || b.deadlines.some(d => d.obligations.length);
}

/**
 * Joint walks: a row whose transitions read the state of the row it belongs to
 * (a Payment per Order) is walked against that row's history, which is already
 * fixed when the child is generated. A candidate is a path of the child's
 * machine plus an interleaving of its steps among the parent's steps; it is
 * kept when every precondition holds at every step of both rows, then its
 * instants are placed inside the windows the interleaving leaves.
 *
 * Conditions are evaluated on snapshots: a row as it stands at an instant, its
 * state column and the fields its walk has set so far. A row that does not
 * exist yet makes any condition reading it false; a value the generator does
 * not know yet (a field generated after the walk) leaves the condition to
 * whatever enforces it later, so it does not block here.
 */
import type { TransitionModel } from '../domain/model.js';
import { DomainIndex } from '../domain/index.js';
import type { Node } from '../domain/expr.js';
import { getPath, setPath } from './eval.js';
import { applyPath, stepEffect, START } from './walk.js';
import type { EntityPlan } from './plan.js';
import { managedInitialOf, rulesFor, type Conjunct, type EntityRules } from './conditions.js';

export interface Snap {
    exists: boolean;
    row: Record<string, unknown>;
}

export const ABSENT: Snap = { exists: false, row: {} };
/** The row as its creating step sees it: being created, nothing known yet. */
export const CREATING: Snap = { exists: true, row: {} };

export interface Env {
    self: Snap;
    parents?: Map<string, Snap>;
    child?: Snap;
    now?: Date;
    /** SQL CHECK semantics, for invariants: a comparison with a null value is unknown, so it does not break the rule. */
    nullIsUnknown?: boolean;
}

const UNKNOWN = Symbol('unknown');
type V = unknown;

/** Does the conjunct hold? Missing rows make it false; values not known yet make it hold. */
export function holds(c: Conjunct, env: Env): boolean {
    let missing = false;
    const get = (path: string): V => {
        const b = c.bindings.get(path);
        if (!b) return UNKNOWN;
        let snap: Snap | undefined;
        if (b.role === 'self') snap = env.self;
        else if (b.role === 'parent') snap = env.parents?.get(b.entity!);
        else if (b.role === 'child') snap = env.child;
        else if (b.role === 'literal') return b.literal ?? null;
        else return UNKNOWN;
        if (!snap) return UNKNOWN;
        if (!snap.exists) {
            missing = true;
            return null;
        }
        if (b.column === 'children') return UNKNOWN;
        const v = getPath(snap.row, b.segments!);
        return v === undefined ? UNKNOWN : v;
    };
    const v = ev(c.expr, get, env.now, env.nullIsUnknown);
    if (missing) return false;
    return v !== false;
}

function cmpValue(v: V): V {
    return v instanceof Date ? v.getTime() : v;
}

function eq(a: V, b: V): boolean {
    if (a === b) return true;
    if (a === null || b === null || a === undefined || b === undefined) return false;
    if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-9;
    return String(a) === String(b);
}

/** Three-valued evaluation: true, false, or UNKNOWN. */
function ev(n: Node, get: (p: string) => V, now?: Date, nullUnknown = false): V {
    switch (n.k) {
        case 'lit':
            return n.value;
        case 'path':
            return get(n.path);
        case 'isDefined':
        case 'isNotNull': {
            const v = get(n.path);
            return v === UNKNOWN ? UNKNOWN : v !== null && v !== undefined;
        }
        case 'isNotDefined':
        case 'isNull': {
            const v = get(n.path);
            return v === UNKNOWN ? UNKNOWN : v === null || v === undefined;
        }
        case 'in':
        case 'notIn': {
            const v = get(n.path);
            if (v === UNKNOWN) return UNKNOWN;
            const hit = n.values.some(x => eq(x, v));
            return n.k === 'in' ? hit : !hit;
        }
        case 'not': {
            const v = ev(n.operand, get, now, nullUnknown);
            return v === UNKNOWN ? UNKNOWN : typeof v === 'boolean' ? !v : UNKNOWN;
        }
        case 'bin': {
            if (n.op === 'and' || n.op === 'or') {
                const l = ev(n.left, get, now, nullUnknown);
                const r = ev(n.right, get, now, nullUnknown);
                if (n.op === 'and') {
                    if (l === false || r === false) return false;
                    return l === true && r === true ? true : UNKNOWN;
                }
                if (l === true || r === true) return true;
                return l === false && r === false ? false : UNKNOWN;
            }
            // `x = null`, `x != null`: a null test (docs/OPERATION_SEMANTICS.md R3.4, Q18), as the semantic core reads it
            const nullLit = (y: Node) => (y.k === 'lit' && y.value === null) || (y.k === 'path' && y.path === 'null');
            if ((n.op === '=' || n.op === '!=') && (nullLit(n.left) || nullLit(n.right))) {
                const v = ev(nullLit(n.left) ? n.right : n.left, get, now, nullUnknown);
                if (v === UNKNOWN) return UNKNOWN;
                return (v === null || v === undefined) === (n.op === '=');
            }
            const l = cmpValue(ev(n.left, get, now, nullUnknown));
            const r = cmpValue(ev(n.right, get, now, nullUnknown));
            if (l === UNKNOWN || r === UNKNOWN) return UNKNOWN;
            if (nullUnknown && (l === null || l === undefined || r === null || r === undefined)) return UNKNOWN;
            // a number and a text, a boolean and a text, are never equal: unknown (R3.4, Q21)
            const scalarKind = (v: V) => (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean' ? typeof v : undefined);
            if (scalarKind(l) && scalarKind(r) && scalarKind(l) !== scalarKind(r)) return UNKNOWN;
            switch (n.op) {
                case '=':
                    return eq(l, r);
                case '!=':
                    return !eq(l, r);
                case '>':
                case '<':
                case '>=':
                case '<=': {
                    if (l === null || r === null || l === undefined || r === undefined) return false;
                    const a = l as number;
                    const b = r as number;
                    return n.op === '>' ? a > b : n.op === '<' ? a < b : n.op === '>=' ? a >= b : a <= b;
                }
                case '+':
                case '-':
                case '*':
                case '/': {
                    if (typeof l !== 'number' || typeof r !== 'number') return UNKNOWN;
                    return n.op === '+' ? l + r : n.op === '-' ? l - r : n.op === '*' ? l * r : r === 0 ? UNKNOWN : l / r;
                }
            }
            return UNKNOWN;
        }
        case 'call': {
            const fn = n.fn.split('.').pop();
            if (fn === 'now' && n.args.length === 0) return now ?? UNKNOWN;
            if (fn === 'today' && n.args.length === 0) return now ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) : UNKNOWN;
            return UNKNOWN;
        }
        case 'conditional': {
            const c = ev(n.condition, get, now, nullUnknown);
            if (c === true) return ev(n.whenTrue, get, now, nullUnknown);
            if (c === false) return ev(n.whenFalse, get, now, nullUnknown);
            return UNKNOWN;
        }
        case 'if': {
            const c = ev(n.condition, get, now, nullUnknown);
            if (n.body) {
                if (c === false) return true;
                if (c !== true) return UNKNOWN;
                return ev(n.body, get, now, nullUnknown);
            }
            if (c === true && n.whenTrue) return ev(n.whenTrue, get, now, nullUnknown);
            if (c === false && n.whenFalse) return ev(n.whenFalse, get, now, nullUnknown);
            return UNKNOWN;
        }
        default:
            return UNKNOWN;
    }
}

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

const PLACEHOLDER = new Date(0);

/** A row along a path: absent before the first step, then as each step leaves it. Timestamps are placeholders. */
export function pathSnaps(ep: EntityPlan, index: DomainIndex, path: TransitionModel[]): Snap[] {
    const res = applyPath(ep.construct, index, path, path.map(() => PLACEHOLDER));
    const out: Snap[] = [ABSENT];
    // the fields the lifecycle owns hold their declared default until a step sets them
    const row: Record<string, unknown> = Object.fromEntries(managedInitialOf(ep, index));
    res.steps.forEach(s => {
        for (const [f, v] of Object.entries(s.sets)) row[f] = v;
        // assigned from what the walk cannot evaluate: unknown from here on, until a later step sets it
        for (const f of s.opaque ?? []) delete row[f];
        if (ep.stateField) row[ep.stateField] = ep.stateLiteral?.[s.to] ?? s.to;
        out.push({ exists: true, row: { ...row } });
    });
    return out;
}

/**
 * A generated row's history: its snapshots before its first step and after
 * each, built from the finished row with the walk's fields as they stood then.
 */
export function rowSnaps(ep: EntityPlan, row: Record<string, unknown>, steps: { to: string; sets: Record<string, unknown>; opaque?: string[] }[], managed: Set<string>, initial?: ReadonlyMap<string, unknown>): Snap[] {
    const base: Record<string, unknown> = structuredCloneRow(row);
    // before a step sets it, a field the lifecycle owns holds its declared default, else nothing
    for (const f of managed) if (f in base) base[f] = initial?.get(f) ?? null;
    // a field a step assigns from what the walk cannot evaluate: the row's own value when no later step sets it, unknown otherwise
    const lastSet = new Map<string, number>();
    steps.forEach((s, k) => {
        for (const f of Object.keys(s.sets)) lastSet.set(f, k);
        for (const f of s.opaque ?? []) lastSet.set(f, k);
    });
    const out: Snap[] = [ABSENT];
    const cur = base;
    for (const [k, s] of steps.entries()) {
        for (const [f, v] of Object.entries(s.sets)) cur[f] = v;
        for (const f of s.opaque ?? []) cur[f] = lastSet.get(f) === k ? (row[f] ?? null) : null;
        if (ep.stateField) setPath(cur, [ep.stateField], ep.stateLiteral?.[s.to] ?? s.to);
        out.push({ exists: true, row: structuredCloneRow(cur) });
    }
    return out;
}

function structuredCloneRow(row: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) out[k] = v !== null && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v) ? structuredCloneRow(v as Record<string, unknown>) : v;
    return out;
}

export function pathKey(path: readonly { from: string; to: string; on: string }[]): string {
    return path.map(t => `${t.from}>${t.to}@${t.on}`).join('|');
}

// ---------------------------------------------------------------------------
// Interleavings and the structural check
// ---------------------------------------------------------------------------

/** Every nondecreasing assignment of n child steps to positions minPos..J (parent steps before each child step). */
export function interleavings(n: number, J: number, minPos: number, limit = 4096): number[][] | undefined {
    const out: number[][] = [];
    const cur: number[] = [];
    let overflow = false;
    const rec = (k: number, from: number) => {
        if (overflow) return;
        if (k === n) {
            out.push(cur.slice());
            if (out.length > limit) overflow = true;
            return;
        }
        for (let p = from; p <= J; p++) {
            cur.push(p);
            rec(k + 1, p);
            cur.pop();
        }
    };
    rec(0, Math.min(minPos, J));
    return overflow ? undefined : out;
}

export interface PairRules {
    parent: EntityPlan;
    child: EntityPlan;
    /** The child's conditions that read the parent. */
    childRules?: EntityRules;
    /** The parent's conditions that read the child. */
    parentRules?: EntityRules;
}

/** Do the parent's path and the child's path, interleaved as `il`, satisfy every condition between them? */
export function interleavingHolds(pr: PairRules, parentPath: readonly TransitionModel[], parentSnaps: Snap[], childPath: readonly TransitionModel[], childSnaps: Snap[], il: readonly number[]): boolean {
    const P = pr.parent.name;
    const C = pr.child.name;
    for (let k = 1; k <= childPath.length; k++) {
        for (const r of rulesFor(pr.childRules, childPath[k - 1])) {
            for (const c of r.conjuncts) {
                if (c.support !== 'parent' || !c.parents?.includes(P)) continue;
                const env: Env = { self: k === 1 ? CREATING : childSnaps[k - 1], parents: new Map([[P, parentSnaps[il[k - 1]] ?? ABSENT]]) };
                if (!holds(c, env)) return false;
            }
        }
    }
    for (let j = 1; j <= parentPath.length; j++) {
        const rules = rulesFor(pr.parentRules, parentPath[j - 1]);
        if (!rules.length) continue;
        let before = 0;
        while (before < il.length && il[before] < j) before++;
        for (const r of rules) {
            for (const c of r.conjuncts) {
                if (c.support !== 'child' || c.child !== C) continue;
                const env: Env = { self: j === 1 ? CREATING : parentSnaps[j - 1], child: childSnaps[before] };
                if (!holds(c, env)) return false;
            }
        }
    }
    return true;
}

/** Does any step of the parent's path read the child? Then the parent needs at least one. */
export function needsChild(pr: PairRules, parentPath: readonly TransitionModel[]): boolean {
    return parentPath.some(t => rulesFor(pr.parentRules, t).some(r => r.conjuncts.some(c => c.support === 'child' && c.child === pr.child.name)));
}

export { START, stepEffect };

// ---------------------------------------------------------------------------
// Options: a path, its interleaving with the parent, and what reactions force
// ---------------------------------------------------------------------------

import type { Behavior, Obligation } from './causality.js';

/** lo ≤ t_k − a_j ≤ hi: an own step against a parent step (both 1-based). */
export interface StepBound {
    k: number;
    j: number;
    lo: number;
    hi: number;
}

/** lo ≤ t_k − t_i ≤ hi between two own steps. */
export interface OwnDiff {
    i: number;
    k: number;
    lo: number;
    hi: number;
}

export interface Option {
    /** Index into the walk's paths. */
    path: number;
    /** Parent steps before each own step; empty when the row is not walked against a parent. */
    il: number[];
    bounds: StepBound[];
    diffs: OwnDiff[];
    /** lo ≤ t_k − asOf (an effect still in flight at as-of). */
    asOf: { k: number; lo: number }[];
    /** lo ≤ a_j − asOf: a parent step whose effect on this row is still in flight. */
    parentAsOf: { j: number; lo: number }[];
    /** Own steps that record a cause one second before them: they keep that second clear of the parent's steps. */
    causeSteps: number[];
    /** Effects that are still in flight at as-of. */
    inflight: number;
    /** Transitions a reaction issued in response to an event of the walk: the parent's, or this row's at a deadline. */
    attributed: number;
    /** Own steps taken because a deadline passed: k, the temporal event, the step that started the countdown. */
    deadlineSteps: { k: number; temporal: string; ref: number }[];
    final: string;
}

export interface OptionInput {
    latency: number;
    own: { ep: EntityPlan; behavior?: Behavior; path: readonly TransitionModel[]; snaps: Snap[]; index: number; final: string };
    parent?: { pair: PairRules; behavior?: Behavior; path: readonly TransitionModel[]; snaps: Snap[] };
    /** The own path's interleavings with the parent's, already known to satisfy every precondition between them. */
    interleavings: number[][];
}

function guardHolds(o: Obligation, snap: Snap): boolean {
    return !o.guard || holds(o.guard, { self: snap });
}

/**
 * Every way the own path can be walked: per interleaving with the parent, the
 * obligations reactions and deadlines put on both rows, each either met by the
 * next step (a structural fact plus a latency window) or still in flight at
 * as-of. Deadlines branch on how many own steps fall before them.
 */
export function enumerateOptions(input: OptionInput): Option[] {
    const { own, parent, latency } = input;
    const n = own.path.length;
    const ownState = (k: number) => (k === 0 ? START : own.path[k - 1].to);
    const out: Option[] = [];
    for (const il of input.interleavings) {
        const base: Option = { path: own.index, il, bounds: [], diffs: [], asOf: [], parentAsOf: [], causeSteps: [], inflight: 0, attributed: 0, deadlineSteps: [], final: own.final };
        let ok = true;
        // events of own steps: recorded causes just before the step, emitted ones at it
        for (let k = 1; k <= n && ok; k++) {
            const label = own.path[k - 1].on;
            const causes = own.behavior?.causes.get(label) ?? [];
            if (causes.length) base.causeSteps.push(k);
            const occurrences: { event: string; after: number; cause: boolean }[] = [
                ...causes.map(e => ({ event: e, after: k - 1, cause: true })),
                ...(own.behavior?.emits.get(label) ?? []).map(e => ({ event: e, after: k, cause: false })),
            ];
            for (const occ of occurrences) {
                for (const o of own.behavior?.self.get(occ.event) ?? []) {
                    const s = ownState(occ.after);
                    if (!o.from.has(s) || !guardHolds(o, occ.after === 0 ? CREATING : own.snaps[occ.after])) continue;
                    const next = occ.after + 1;
                    if (next > n) {
                        base.asOf.push({ k: occ.after, lo: -latency + 1 });
                        base.inflight++;
                    } else if (own.path[next - 1].on !== o.label) {
                        ok = false;
                    } else if (!occ.cause) {
                        base.diffs.push({ i: occ.after, k: next, lo: 1, hi: latency });
                    }
                    if (!ok) break;
                }
                if (!ok || !parent) continue;
                for (const o of own.behavior?.toParent.get(occ.event) ?? []) {
                    const at = il[k - 1];
                    const pState = at === 0 ? undefined : parent.path[at - 1].to;
                    if (pState === undefined || !o.from.has(pState) || !guardHolds(o, parent.snaps[at])) continue;
                    const j = at + 1;
                    const shift = occ.cause ? 1 : 0;
                    if (j > parent.path.length) {
                        base.asOf.push({ k, lo: -latency + 1 + shift });
                        base.inflight++;
                    } else if (parent.path[j - 1].on !== o.label) {
                        ok = false;
                    } else {
                        base.bounds.push({ k, j, lo: -latency + shift, hi: -1 });
                        base.attributed++;
                    }
                    if (!ok) break;
                }
            }
        }
        // events of the parent's steps reaching this row
        if (ok && parent && own.behavior) {
            for (let j = 1; j <= parent.path.length && ok; j++) {
                const events = parent.behavior?.emits.get(parent.path[j - 1].on) ?? [];
                for (const e of events) {
                    for (const o of own.behavior.fromParent.get(e) ?? []) {
                        let m = 0;
                        while (m < il.length && il[m] < j) m++;
                        if (m === 0) continue;
                        const s = ownState(m);
                        if (!o.from.has(s) || !guardHolds(o, own.snaps[m])) continue;
                        if (m === n) {
                            base.parentAsOf.push({ j, lo: -latency + 1 });
                            base.inflight++;
                        } else if (own.path[m].on !== o.label) {
                            ok = false;
                        } else {
                            base.bounds.push({ k: m + 1, j, lo: 1, hi: latency });
                        }
                        if (!ok) break;
                    }
                    if (!ok) break;
                }
            }
        }
        if (!ok) continue;
        // deadlines: branch on how many own steps fall before each one
        const starts: { d: NonNullable<Behavior['deadlines']>[number]; j: number }[] = [];
        // a calendar offset has no fixed length to bound differences with: it obliges nothing (causality.ts) and is placed after
        for (const d of own.behavior?.deadlines ?? []) if (!d.calendar) for (let j = 1; j <= n; j++) if (d.refLabels.has(own.path[j - 1].on)) starts.push({ d, j });
        const branch = (idx: number, opt: Option) => {
            if (idx === starts.length) {
                out.push(opt);
                return;
            }
            const { d, j } = starts[idx];
            for (let p = j; p <= n; p++) {
                const o2: Option = { ...opt, diffs: [...opt.diffs], asOf: [...opt.asOf], deadlineSteps: [...opt.deadlineSteps] };
                if (p > j) o2.diffs.push({ i: j, k: p, lo: Number.NEGATIVE_INFINITY, hi: d.offsetSeconds - 1 });
                if (p < n) o2.diffs.push({ i: j, k: p + 1, lo: d.offsetSeconds + 1, hi: Number.POSITIVE_INFINITY });
                const fires = !d.guard || holds(d.guard, { self: own.snaps[p] });
                let fine = true;
                if (fires) {
                    for (const o of d.obligations) {
                        if (!o.from.has(ownState(p)) || !guardHolds(o, own.snaps[p])) continue;
                        if (p === n) {
                            o2.asOf.push({ k: j, lo: -d.offsetSeconds - latency + 1 });
                            o2.inflight++;
                        } else if (own.path[p].on !== o.label) {
                            fine = false;
                        } else {
                            o2.diffs.push({ i: j, k: p + 1, lo: d.offsetSeconds + 1, hi: d.offsetSeconds + latency });
                            o2.deadlineSteps.push({ k: p + 1, temporal: d.temporal, ref: j });
                            o2.attributed++;
                        }
                        if (!fine) break;
                    }
                }
                if (fine) branch(idx + 1, o2);
            }
        };
        branch(0, base);
    }
    return out;
}

/**
 * Negative fixtures: for each precondition the generator can read, commands
 * that must be refused. A probe is the precondition's command sent to an
 * existing row at an instant of its history where the row could otherwise take
 * the transition (it stands in one of its source states) but the condition is
 * false: the payment is still pending when the order is confirmed, the order
 * is delivered when its payment is refunded, the background check did not
 * come back clear. Each probe names the reason the domain declares and the
 * error event the command fails with, and the certificate checks that the
 * condition is indeed false at that instant, from the tables alone.
 */
import type { Node } from '../domain/expr.js';
import { lowerFirst } from '../domain/index.js';
import type { Anchor } from '../rng/anchor.js';
import type { Stream } from '../rng/stream.js';
import type { Fact } from './facts.js';
import type { EntityPlan, Plan } from './plan.js';
import type { GenContext } from './values.js';
import type { WalkResult } from './walk.js';
import { managedOf, type Conjunct, type StepRule } from './conditions.js';

import { ABSENT, holds, rowSnaps, type Env, type Snap } from './joint.js';
import { probesHoldingSql, REJECTIONS, stateAtSql } from './condsql.js';
import { quoteIdent as q, quoteLiteral } from '../emit/dataset.js';
import { setPath } from './eval.js';

export interface RowsView {
    plan: EntityPlan;
    rows: Record<string, unknown>[];
    ids: (string | number)[];
    walks: (WalkResult | undefined)[];
    parentIds: (string | number | undefined)[];
    childrenOf: Map<string | number, number[]>;
}

export const REJECTION_COLUMNS = ['id:uuid', 'command:string', 'operation:string', 'about:string', 'about_id:string', 'at:datetime', 'state:string', 'in_source_state:boolean', 'precondition:string', 'condition:string', 'reason:string?', 'error_event:string?', 'payload:json'];

export const DEFAULT_REJECTIONS = 3;

interface Piece {
    lo: number;
    hi: number;
    state: string;
    payload: Record<string, unknown>;
}

/** Instants (ms) at which a row's history changes: its own steps and those of the rows a condition reads. */
function cuts(data: RowsView, i: number): number[] {
    return (data.walks[i]?.steps ?? []).map(s => s.at.getTime());
}

export function rejectionProbes(plan: Plan, ctx: GenContext, store: Map<string, RowsView>, anchor: Anchor, perCondition: number, facts: Fact[]): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    if (perCondition <= 0) return out;
    const asOf = plan.asOf.getTime();
    const sqlCtx = { index: ctx.index, byName: plan.byName };
    const errorEvents = new Map<string, string>();
    for (const [name, ev] of ctx.index.events) if (ev.kind === 'error-event' && typeof ev.causedBy === 'string' && !errorEvents.has(ev.causedBy)) errorEvents.set(ev.causedBy, name);
    const idRng = anchor.stream('rejections');
    let any = false;

    for (const ep of plan.order) {
        if (ep.mode === 'given' || !ep.machine) continue;
        const data = store.get(ep.name);
        const rules = plan.coupling.walks.get(ep.name)?.rules;
        if (!data || !rules || !data.walks.some(Boolean)) continue;
        const managed = managedOf(ep, ctx.index);
        const index = new Map<EntityPlan, Map<string, number>>();
        const positionOf = (other: RowsView, id: unknown) => {
            let m = index.get(other.plan);
            if (!m) {
                m = new Map();
                other.ids.forEach((x, k) => m!.set(String(x), k));
                index.set(other.plan, m);
            }
            return id === null || id === undefined ? undefined : m.get(String(id));
        };
        const snapCache = new Map<RowsView, Map<number, Snap[]>>();
        const snapsOf = (other: RowsView, k: number) => {
            let m = snapCache.get(other);
            if (!m) snapCache.set(other, (m = new Map()));
            let s = m.get(k);
            if (!s) m.set(k, (s = other.walks[k] ? rowSnaps(other.plan, other.rows[k], other.walks[k]!.steps, managedOf(other.plan, ctx.index)) : [{ exists: true, row: other.rows[k] }]));
            return s;
        };
        const snapAt = (other: RowsView, k: number, at: number): Snap => {
            const w = other.walks[k];
            const s = snapsOf(other, k);
            if (!w) return s[0];
            let c = 0;
            while (c < w.steps.length && w.steps[c].at.getTime() < at) c++;
            return s[c];
        };

        rules.rules.forEach(rule => {
            const fromStates = new Set(ep.machine!.transitions.filter(t => t.on === rule.label && (!rule.transition || t === rule.transition)).map(t => t.from).filter(s => s !== '[*]'));
            if (!fromStates.size) return; // a creation command: no row yet to send it to
            rule.conjuncts.forEach((c, ci) => {
                if (c.support === 'reported' || c.support === 'children') return;
                // a condition on the row's own walk that no state of any path breaks has no probe
                if (c.support === 'walk' && !breakableOnWalk(plan, ep, c)) return;
                const rng = anchor.stream('rejections', ep.name, rule.label, rule.name, ci);
                const probes: Record<string, unknown>[] = [];
                const order = rng.shuffle([...data.walks.keys()].filter(i => data.walks[i]));
                let scanned = 0;
                for (const i of order) {
                    if (probes.length >= perCondition || scanned++ >= MAX_SCANNED) break;
                    const piece = findPiece(ep, data, i, rule, c, fromStates, { store, positionOf, snapAt, snapsOf, ctx, asOf, rng, managed });
                    if (piece === null) break; // the condition has no breakable form
                    if (!piece) continue;
                    const at = new Date(1000 * (Math.floor(piece.lo / 1000) + 1 + rng.int(0, Math.max(0, Math.floor(piece.hi / 1000) - Math.floor(piece.lo / 1000) - 2))));
                    probes.push({
                        id: idRng.uuid(),
                        command: rule.command ?? rule.label,
                        operation: rule.label,
                        about: ep.name,
                        about_id: String(data.ids[i]),
                        at,
                        state: piece.state,
                        in_source_state: fromStates.has(piece.state),
                        precondition: rule.name,
                        condition: c.text,
                        reason: rule.reason ?? null,
                        error_event: (rule.command && errorEvents.get(rule.command)) ?? null,
                        payload: piece.payload,
                    });
                }
                if (!probes.length) return;
                any = true;
                out.push(...probes);
                const where = `r."about" = ${quoteLiteral(ep.name)} AND r."operation" = ${quoteLiteral(rule.label)} AND r."precondition" = ${quoteLiteral(rule.name)} AND r."condition" = ${quoteLiteral(c.text)}`;
                facts.push({ kind: 'sql', description: `${probes.length} ${rule.command ?? rule.label} sent to ${ep.name} while ${c.text} is false must be rejected: "${rule.reason ?? rule.name}"`, sql: `SELECT COUNT(*) FROM ${q(REJECTIONS)} r WHERE ${where}`, expected: probes.length, tier: 'hard', source: `precondition ${ep.name}.${rule.name}${rule.reason ? ` rejects "${rule.reason}"` : ''}`, satisfies: rule.satisfies });
                facts.push({ kind: 'sql', description: `${ep.name} "${rule.label}" ${rule.name}: in_source_state says whether the row stood where the operation applies`, sql: `SELECT COUNT(*) FROM ${q(REJECTIONS)} r WHERE ${where} AND r."in_source_state" IS DISTINCT FROM (r."state" IN (${[...fromStates].map(x => quoteLiteral(x)).join(', ')}))`, expected: 0, tier: 'hard', source: `precondition ${ep.name}.${rule.name}`, satisfies: rule.satisfies });
                const sql = probesHoldingSql(rule, c, sqlCtx);
                if (sql) facts.push({ kind: 'sql', description: `${ep.name} "${rule.label}": ${rule.name} is false at every rejected command (${c.text})`, sql, expected: 0, tier: 'hard', source: `precondition ${ep.name}.${rule.name}`, satisfies: rule.satisfies });
            });
        });
    }
    if (any) {
        for (const ep of plan.order) {
            if (!out.some(r => r.about === ep.name)) continue;
            facts.push({ kind: 'sql', description: `every rejected command against ${ep.name} names the state its row stood in then`, sql: `SELECT COUNT(*) FROM ${q(REJECTIONS)} r WHERE r."about" = ${quoteLiteral(ep.name)} AND COALESCE(${stateAtSql(ep.name, 'r."about_id"', 'r."at"')}, '') <> r."state"`, expected: 0, tier: 'hard', source: `walk of ${ep.name}` });
        }
    }
    return out;
}

/** Rows examined per condition before giving up: probes are a sample, not a census. */
const MAX_SCANNED = 2000;

/** Does some state along some walkable path break a condition on the row's own walk? */
function breakableOnWalk(plan: Plan, ep: EntityPlan, c: Conjunct): boolean {
    const spec = plan.coupling.walks.get(ep.name);
    return (spec?.all ?? []).some(p => p.snaps.slice(1).some(snap => !holds(c, { self: snap })));
}

interface Tools {
    store: Map<string, RowsView>;
    positionOf: (other: RowsView, id: unknown) => number | undefined;
    snapAt: (other: RowsView, k: number, at: number) => Snap;
    snapsOf: (other: RowsView, k: number) => Snap[];
    ctx: GenContext;
    asOf: number;
    rng: Stream;
    managed: Set<string>;
}

/**
 * A stretch of row i's history where it stands in a source state of the rule's
 * transition and conjunct c is false (null: the conjunct has no form a probe
 * can break; undefined: not on this row).
 */
function findPiece(ep: EntityPlan, data: RowsView, i: number, rule: StepRule, c: Conjunct, fromStates: Set<string>, t: Tools): Piece | null | undefined {
    const w = data.walks[i]!;
    const own = t.snapsOf(data, i);
    const steps = w.steps;
    // the other rows the conjunct reads, with their history's instants
    const others: { entity: string; view: RowsView; k: number }[] = [];
    const children: { view: RowsView; ks: number[] } | undefined = c.support === 'child' && c.child ? (() => {
        const view = t.store.get(c.child!)!;
        return { view, ks: view.childrenOf.get(data.ids[i]) ?? [] };
    })() : undefined;
    for (const b of c.bindings.values()) {
        if (b.role !== 'parent' || others.some(o => o.entity === b.entity)) continue;
        const view = t.store.get(b.entity!);
        if (!view) return undefined;
        const fk = b.via === 'per' ? data.parentIds[i] : data.rows[i][b.fkColumn!];
        const k = t.positionOf(view, fk);
        if (k === undefined) return undefined;
        others.push({ entity: b.entity!, view, k });
    }
    let payload: Record<string, unknown> = {};
    if (c.support === 'argument') {
        const p = violatingArguments(c, rule, t.ctx, t.rng);
        if (!p) return null;
        payload = p;
    }
    const pieces: Piece[] = [];
    const elsewhere: Piece[] = [];
    // A condition on the row's own state alone restates the machine: false outside the source states,
    // where the machine and the precondition refuse the command alike. Any other condition is probed
    // only where the operation applies, so that only the precondition stops it.
    const stateOnly = c.support === 'walk' && [...c.bindings.values()].every(b => b.role === 'literal' || (b.role === 'self' && b.column === 'state'));
    for (let k = 1; k <= steps.length; k++) {
        const state = steps[k - 1].to;
        const inSource = fromStates.has(state);
        if (!inSource && !stateOnly) continue;
        const into = inSource ? pieces : elsewhere;
        const lo = steps[k - 1].at.getTime();
        const hi = k < steps.length ? steps[k].at.getTime() : t.asOf;
        const marks = new Set<number>([lo, hi]);
        for (const o of others) for (const x of cuts(o.view, o.k)) if (x > lo && x < hi) marks.add(x);
        if (children) for (const ck of children.ks) for (const x of cuts(children.view, ck)) if (x > lo && x < hi) marks.add(x);
        const sorted = [...marks].sort((a, b) => a - b);
        for (let m = 0; m + 1 < sorted.length; m++) {
            const a = sorted[m];
            const b = sorted[m + 1];
            if (b - a < 3000) continue;
            const mid = a + 1000;
            const parents = new Map<string, Snap>(others.map(o => [o.entity, t.snapAt(o.view, o.k, mid)]));
            const self = { exists: true, row: { ...own[k].row } };
            if (c.support === 'argument') {
                // arguments are absent from the snapshot: the probe's payload carries them
                into.push({ lo: a, hi: b, state, payload });
                continue;
            }
            if (children) {
                if (!children.ks.length) continue;
                const broken = children.ks.some(ck => !holds(c, { self, child: t.snapAt(children.view, ck, mid) }));
                if (broken) into.push({ lo: a, hi: b, state, payload });
                continue;
            }
            const env: Env = { self, parents };
            if ([...parents.values()].some(p => p === ABSENT || !p.exists)) continue; // the row it reads must exist for the probe to test the condition
            if (!holds(c, env)) into.push({ lo: a, hi: b, state, payload });
        }
    }
    const found = pieces.length ? pieces : elsewhere;
    if (!found.length) return undefined;
    return t.rng.pick(found);
}

/** Arguments that make the conjunct false: the first atom of a conjunction broken, every atom of a disjunction. */
function violatingArguments(c: Conjunct, rule: StepRule, ctx: GenContext, rng: Stream): Record<string, unknown> | undefined {
    const command = rule.command ? ctx.index.commands.get(rule.command) : undefined;
    const fieldType = (path: string) => (command ? ctx.index.resolve(path.split('.').slice(1).join('.'), command)?.leaf : undefined);
    const payload: Record<string, unknown> = {};
    const set = (path: string, v: unknown) => setPath(payload, path.split('.').slice(1), v);
    const isArg = (n: Node) => n.k === 'path' && c.bindings.get(n.path)?.role === 'argument';
    const other = (v: unknown, path: string): unknown => {
        const t = fieldType(path);
        if (t?.kind === 'enum') {
            const members = ctx.index.enumMembers(t.name).map(m => ctx.index.enumLiteral(t.name, m)).filter(m => m !== String(v));
            return members.length ? rng.pick(members) : undefined;
        }
        if (typeof v === 'boolean') return !v;
        if (typeof v === 'number') return v + 1;
        if (typeof v === 'string') return `${v}-other`;
        return undefined;
    };
    const breakAtom = (n: Node): boolean => {
        if ((n.k === 'isDefined' || n.k === 'isNotNull') && c.bindings.get(n.path)?.role === 'argument') {
            set(n.path, null);
            return true;
        }
        if ((n.k === 'isNotDefined' || n.k === 'isNull') && c.bindings.get(n.path)?.role === 'argument') {
            set(n.path, 'present');
            return true;
        }
        if (n.k === 'path' && isArg(n)) {
            set(n.path, false);
            return true;
        }
        if (n.k !== 'bin' || !['=', '!=', '<', '<=', '>', '>='].includes(n.op)) return false;
        let path: string | undefined;
        let v: unknown;
        let op = n.op;
        if (isArg(n.left) && n.right.k === 'lit') {
            path = (n.left as { path: string }).path;
            v = n.right.value;
        } else if (isArg(n.right) && n.left.k === 'lit') {
            path = (n.right as { path: string }).path;
            v = n.left.value;
            op = ({ '<': '>', '<=': '>=', '>': '<', '>=': '<=' } as Record<string, string>)[op] ?? op;
        }
        if (!path) return false;
        let bad: unknown;
        switch (op) {
            case '=':
                bad = other(v, path);
                break;
            case '!=':
                bad = v;
                break;
            case '>':
                bad = typeof v === 'number' ? v : undefined;
                break;
            case '>=':
                bad = typeof v === 'number' ? v - 1 : undefined;
                break;
            case '<':
                bad = typeof v === 'number' ? v : undefined;
                break;
            case '<=':
                bad = typeof v === 'number' ? v + 1 : undefined;
                break;
        }
        if (bad === undefined) return false;
        set(path, bad);
        return true;
    };
    const go = (n: Node): boolean => {
        if (n.k === 'bin' && n.op === 'and') return go(n.left) || go(n.right);
        if (n.k === 'bin' && n.op === 'or') return go(n.left) && go(n.right);
        return breakAtom(n);
    };
    return go(c.expr) ? payload : undefined;
}

export { lowerFirst };

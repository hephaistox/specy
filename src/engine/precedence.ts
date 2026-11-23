/**
 * A row reached through a plain reference exists before the row that references
 * it: a customer is created before the orders that name it, a product is listed
 * before it is sold. `per` children already follow their parent; this does the
 * same for references between populations.
 *
 * The referencing row picks among the target rows whose start is not later than
 * its own. When none is old enough (an order in the horizon's first hour), a
 * target row is drawn as before and, when its clock is free, moved back to an
 * instant before the referencing row. A clock is free when no outcome places it
 * in a period, no walk starts from it, no row invariant reads it, and it was not
 * supplied by a given. Otherwise the pair is left as drawn, and the plausibility
 * section of the certificate counts it.
 */
import type { DomainIndex } from '../domain/index.js';
import type { Stream } from '../rng/stream.js';
import type { EntityPlan, Plan } from './plan.js';
import { getPath } from './eval.js';
import { zipfCdf, zipfIndex } from '../vocab/index.js';

type Id = string | number;

export interface PrecedenceTarget {
    plan: EntityPlan;
    rows: Record<string, unknown>[];
    ids: Id[];
    startAt: (Date | undefined)[];
    walks: unknown[];
    /** Columns a given supplied, when the rows are given. */
    supplied?: Set<string>;
}

const SECOND = 1000;

export class Precedence {
    private readonly at: number[];
    private readonly position = new Map<Id, number>();
    private readonly pools = new Map<string, number[]>();
    private readonly fromMs: number;
    /** Whether a target row's clock may be moved back. */
    readonly movable: boolean;
    /** Target rows moved back so far. */
    moved = 0;

    constructor(private readonly target: PrecedenceTarget, plan: Plan, private readonly index: DomainIndex) {
        this.at = target.startAt.map(d => (d ? d.getTime() : Number.NEGATIVE_INFINITY));
        target.ids.forEach((id, ti) => this.position.set(id, ti));
        this.fromMs = (target.plan.since ?? plan.horizon.from).getTime();
        this.movable = clockIsFree(target, plan, index);
    }

    /** The start of target row `id` (ms), when it has one. */
    startOf(id: Id): number | undefined {
        const v = this.at[this.position.get(id)!];
        return v === Number.NEGATIVE_INFINITY ? undefined : v;
    }

    /** Whether any target row has a start at all: without one, there is nothing to order. */
    get timed(): boolean {
        return this.at.some(x => x !== Number.NEGATIVE_INFINITY);
    }

    /** True when target row `id` exists at instant `t` (ms). */
    admits(id: Id, t: number | undefined): boolean {
        if (t === undefined) return true;
        return this.at[this.position.get(id)!] <= t;
    }

    /**
     * A target row for a referencing row that starts at `t` (ms), among `candidates`
     * (every row when omitted; `key` names the candidate list so its order by time is
     * computed once). One draw when a candidate is old enough; otherwise one draw for
     * the row, one for its new start.
     */
    choose(t: number | undefined, rng: Stream, candidates?: readonly Id[], key = 'all'): Id {
        const ids = candidates ?? this.target.ids;
        if (t === undefined || !this.timed) return rng.pick(ids);
        const sorted = this.pool(key, ids);
        const p = upperBound(sorted, this.at, t);
        if (p > 0) return this.target.ids[sorted[rng.int(0, p - 1)]];
        const ti = sorted[rng.int(0, sorted.length - 1)];
        if (this.movable) this.moveBack(ti, t, rng);
        return this.target.ids[ti];
    }

    /**
     * A target row that starts no earlier than `t`: for an optional reference whose
     * target points back (Loan.escalation while CollectionEscalation.loanId names the
     * loan), the target is the follow-up, created after the row that holds it. One
     * draw; any row when none is late enough.
     */
    chooseLater(t: number | undefined, rng: Stream, key = 'all'): Id {
        if (t === undefined || !this.timed) return rng.pick(this.target.ids);
        const sorted = this.pool(key, this.target.ids);
        const p = upperBound(sorted, this.at, t - 1);
        if (p < sorted.length) return this.target.ids[sorted[rng.int(p, sorted.length - 1)]];
        return this.target.ids[sorted[rng.int(0, sorted.length - 1)]];
    }

    private popularity?: number[];
    private readonly members = new Map<string, Set<number>>();
    private readonly rankedBy = new Map<string, number[]>();
    private head = 0;
    private draws = 0;

    /** The share of the most popular row that Zipf gives, averaged over the draws: each over the rows that existed then. */
    expectedHead(): number | undefined {
        return this.draws ? this.head / this.draws : undefined;
    }

    /** Start a new average (one per referencing column). */
    resetHead(): void {
        this.head = 0;
        this.draws = 0;
    }

    /**
     * Like `choose`, with some target rows far more popular than others: Zipf over
     * a fixed ranking of the target rows (the best sellers, the regulars). Given
     * rows rank in the file's order, so the first row is the most popular. Other
     * rows with a start rank by age, oldest first, so the most popular rows exist
     * for most of the horizon and the head keeps the share Zipf gives it; ties and
     * rows without a start are ranked at random. Draws by rank until one exists at
     * `t` and is a candidate, then falls back to `choose`.
     */
    chooseZipf(t: number | undefined, rng: Stream, exponent: number, ranking: () => Stream, candidates?: readonly Id[], key = 'all'): Id {
        // a given ranks in the file's order (its first row is the best seller); generated rows by age
        if (!this.popularity) this.popularity = this.target.supplied ? [...this.target.ids.keys()] : ranking().shuffle([...this.target.ids.keys()]).sort((a, b) => this.at[a] - this.at[b]);
        let allowed = this.members.get(key);
        if (candidates && !allowed) {
            allowed = new Set(candidates.map(id => this.position.get(id)!));
            this.members.set(key, allowed);
        }
        // the ranking among the rows a rule allows (a line among the available products): the most popular of them
        // takes Zipf's head, whatever rows the rule leaves out
        let ranked = this.popularity;
        if (allowed) {
            const hit = this.rankedBy.get(key);
            ranked = hit ?? this.popularity.filter(ti => allowed!.has(ti));
            if (!hit) this.rankedBy.set(key, ranked);
        }
        const k = ranked.length;
        if (!k) return this.choose(t, rng, candidates, key);
        // what Zipf gives the most popular row among those that exist at t: the head the data should show
        const existing = t === undefined ? k : allowed ? ranked.filter(ti => this.at[ti] <= t).length : upperBound(this.pool('all', this.target.ids), this.at, t);
        this.head += zipfCdf(Math.max(1, existing), exponent)[0];
        this.draws++;
        for (let attempt = 0; attempt < 32; attempt++) {
            const ti = ranked[zipfIndex(k, exponent, rng.uniform())];
            if (t !== undefined && this.at[ti] > t) continue;
            return this.target.ids[ti];
        }
        return this.choose(t, rng, candidates, key);
    }

    private pool(key: string, ids: readonly Id[]): number[] {
        let sorted = this.pools.get(key);
        if (!sorted) {
            sorted = ids.map(id => this.position.get(id)!).sort((a, b) => this.at[a] - this.at[b] || a - b);
            this.pools.set(key, sorted);
        }
        return sorted;
    }

    /** Move a target row's start, clock and the immutable instants copied from it to a time in [horizon start, t]. */
    private moveBack(ti: number, t: number, rng: Stream): void {
        const lo = Math.min(this.fromMs, t);
        const next = Math.floor((lo + rng.uniform() * (t - lo)) / SECOND) * SECOND;
        const old = this.target.startAt[ti];
        if (!old || next >= old.getTime()) return;
        shiftClock(this.target, ti, next, this.index);
        this.at[ti] = next;
        // keep every candidate list in time order
        for (const sorted of this.pools.values()) {
            const k = sorted.indexOf(ti);
            if (k < 0) continue;
            sorted.splice(k, 1);
            sorted.splice(upperBound(sorted, this.at, next - 1), 0, ti);
        }
        this.moved++;
    }
}

/** Number of entries of `sorted` (indices into `at`) whose time is ≤ t. */
function upperBound(sorted: number[], at: number[], t: number): number {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (at[sorted[mid]] <= t) lo = mid + 1;
        else hi = mid;
    }
    return lo;
}

/**
 * The other way round: when the target a row references cannot be moved back
 * (it walks a lifecycle, or a given dates it), the referencing row's own clock
 * moves forward to after it, when that clock is free. Moving forward keeps every
 * reference the row already made in order.
 */
export class FollowTarget {
    readonly free: boolean;
    moved = 0;

    constructor(private readonly own: PrecedenceTarget, plan: Plan, private readonly index: DomainIndex, private readonly hiMs: number) {
        this.free = clockIsFree(own, plan, index, true);
    }

    /** Move row `i` to an instant in [target start, the end of the horizon] when it starts earlier. */
    after(i: number, targetStart: number | undefined, rng: Stream): void {
        const start = this.own.startAt[i];
        if (!this.free || targetStart === undefined || !start || start.getTime() >= targetStart || targetStart >= this.hiMs) return;
        const next = Math.floor((targetStart + rng.uniform() * (this.hiMs - targetStart)) / SECOND) * SECOND;
        if (next < targetStart) return;
        shiftClock(this.own, i, next, this.index);
        this.moved++;
    }
}

/** Set row `ti`'s start, its clock and the immutable instants copied from it. */
function shiftClock(target: PrecedenceTarget, ti: number, next: number, index: DomainIndex): void {
    const old = target.startAt[ti];
    if (!old) return;
    const row = target.rows[ti];
    const day = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    for (const f of target.plan.construct.fields ?? []) {
        const ty = index.typeOf(f.type);
        if (ty.kind !== 'primitive' || (ty.primitive !== 'date' && ty.primitive !== 'datetime')) continue;
        const isClock = f.name === target.plan.clock;
        if (!isClock && !index.constraintsOf(f).immutable) continue;
        const v = row[f.name];
        if (!(v instanceof Date)) continue;
        if (ty.primitive === 'date') {
            if (isClock || v.getTime() === day(old)) row[f.name] = new Date(day(new Date(next)));
        } else if (isClock || v.getTime() === old.getTime()) {
            row[f.name] = new Date(next);
        }
    }
    target.startAt[ti] = new Date(next);
}

function clockIsFree(target: PrecedenceTarget, plan: Plan, index: DomainIndex, forward = false): boolean {
    const ep = target.plan;
    const clock = ep.clock;
    // moving back is refused to a `per` child (it follows its parent); moving forward keeps it after the parent
    if (!clock || ep.clockSynthetic || (ep.per && !forward) || ep.periods) return false;
    if (target.walks.some(Boolean)) return false;
    if (ep.axes.some(a => a.by === clock || a.by.split('.')[0] === clock)) return false;
    if (target.supplied?.has(clock)) return false;
    const field = index.fieldOf(ep.construct, clock);
    const temporal = field ? index.constraintsOf(field).temporal : undefined;
    if (!forward && (temporal === 'future' || temporal === 'futureOrPresent')) return false;
    const word = new RegExp(`\\b${clock}\\b`);
    if ((plan.invariants.rows.get(ep.name) ?? []).some(inv => word.test(inv.text))) return false;
    // a value nothing derived from the clock: every row's clock holds its start
    return target.rows.every((r, i) => {
        const s = target.startAt[i];
        const v = getPath(r, [clock]);
        return !s || v === undefined || v === null || v instanceof Date;
    });
}

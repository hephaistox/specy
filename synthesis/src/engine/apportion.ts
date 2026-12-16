/**
 * Exact integer apportionment. Everything that must "add up" goes through here,
 * in integer units (cents, rows), so exactness is arithmetic truth rather than
 * floating-point luck.
 */
import type { Stream } from '../rng/stream.js';

export class GenerationInfeasible extends Error {
    constructor(message: string, readonly details: Record<string, unknown> = {}) {
        super(message);
        this.name = 'GenerationInfeasible';
    }
}

/**
 * Hamilton / largest-remainder apportionment: integer counts summing exactly to
 * `total`, proportional to `weights`. Ties break by index, so it is deterministic.
 */
export function largestRemainder(total: number, weights: readonly number[]): number[] {
    const n = weights.length;
    if (n === 0) return [];
    if (!Number.isInteger(total) || total < 0) throw new Error(`largestRemainder: total must be a non-negative integer, got ${total}`);
    const sum = weights.reduce((s, w) => s + Math.max(0, w), 0);
    const w = sum > 0 ? weights.map(x => Math.max(0, x) / sum) : weights.map(() => 1 / n);
    const quotas = w.map(x => x * total);
    const floors = quotas.map(q => Math.floor(q + 1e-9));
    let remainder = total - floors.reduce((s, x) => s + x, 0);
    const order = quotas
        .map((q, i) => ({ i, frac: q - Math.floor(q + 1e-9) }))
        .sort((a, b) => b.frac - a.frac || a.i - b.i);
    for (let k = 0; remainder > 0 && k < order.length; k++, remainder--) floors[order[k].i] += 1;
    // Remainder can only be negative through float drift; take from largest.
    for (let k = order.length - 1; remainder < 0 && k >= 0; k--) {
        if (floors[order[k].i] > 0) {
            floors[order[k].i] -= 1;
            remainder++;
        }
    }
    return floors;
}

/**
 * Split `totalUnits` into `n` non-negative integers that sum to it exactly,
 * shaped like a skewed transaction distribution: Dirichlet(alpha) proportions
 * (Gamma conditioned on its sum, hence independent of the total), scaled, floored,
 * residual handed out by largest remainder.
 */
export function exactSplit(totalUnits: number, n: number, rng: Stream, alpha = 2, shape?: SplitShape): number[] {
    if (n <= 0) return [];
    if (!Number.isInteger(totalUnits)) throw new Error(`exactSplit: totalUnits must be an integer, got ${totalUnits}`);
    if (totalUnits < 0) return exactSplit(-totalUnits, n, rng, alpha, shape).map(x => -x);
    if (totalUnits === 0) return new Array<number>(n).fill(0);
    const props = shape ? shapedProportions(n, rng, shape) : rng.dirichlet(new Array<number>(n).fill(alpha));
    const raw = props.map(p => p * totalUnits);
    const units = raw.map(x => Math.floor(x));
    let remainder = totalUnits - units.reduce((s, x) => s + x, 0);
    const order = raw.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
    for (let k = 0; remainder > 0; k = (k + 1) % n, remainder--) units[order[k].i] += 1;
    return units;
}

/** A distribution hint as the shape of an exact split: only its spread matters, the sum is the outcome's. */
export interface SplitShape {
    shape: 'uniform' | 'lognormal' | 'zipf';
    sigma?: number;
    exponent?: number;
}

/**
 * Proportions summing to 1 whose spread follows a shape: lognormal weights
 * (sigma as given, default 0.5), Zipf weights over a random ranking, or uniform
 * weights (values spread evenly between 0 and twice the mean).
 */
export function shapedProportions(n: number, rng: Stream, s: SplitShape): number[] {
    let w: number[];
    if (s.shape === 'lognormal') w = Array.from({ length: n }, () => Math.exp((s.sigma ?? 0.5) * rng.normal()));
    else if (s.shape === 'zipf') {
        const ranks = rng.shuffle([...Array(n).keys()]);
        w = ranks.map(r => Math.pow(r + 1, -(s.exponent ?? 1)));
    } else w = Array.from({ length: n }, () => rng.uniform());
    const sum = w.reduce((a, x) => a + x, 0);
    return sum > 0 ? w.map(x => x / sum) : w.map(() => 1 / n);
}

/**
 * Move values into [lo, hi] while conserving the sum: clip, then hand the
 * residual to rows that still have headroom. Feasible iff lo·n ≤ Σ ≤ hi·n.
 * When infeasible, returns the clipped values and `feasible: false`; the caller
 * decides, never this function.
 */
export function fitWithinBounds(units: readonly number[], lo?: number, hi?: number): { units: number[]; feasible: boolean } {
    const n = units.length;
    const total = units.reduce((s, x) => s + x, 0);
    const out = units.slice();
    if (n === 0) return { units: out, feasible: true };
    const L = lo ?? Number.NEGATIVE_INFINITY;
    const H = hi ?? Number.POSITIVE_INFINITY;
    if (L > H) return { units: out, feasible: false };
    if (total < L * n || total > H * n) {
        for (let i = 0; i < n; i++) out[i] = Math.min(H, Math.max(L, out[i]));
        return { units: out, feasible: false };
    }
    for (let i = 0; i < n; i++) out[i] = Math.min(H, Math.max(L, out[i]));
    let residual = total - out.reduce((s, x) => s + x, 0);
    let guard = 0;
    while (residual !== 0 && guard++ < 10_000) {
        const up = residual > 0;
        const candidates: number[] = [];
        for (let i = 0; i < n; i++) if (up ? out[i] < H : out[i] > L) candidates.push(i);
        if (candidates.length === 0) break;
        const each = Math.max(1, Math.floor(Math.abs(residual) / candidates.length));
        for (const i of candidates) {
            if (residual === 0) break;
            const room = up ? H - out[i] : out[i] - L;
            const step = Math.min(room, each, Math.abs(residual));
            out[i] += up ? step : -step;
            residual += up ? -step : step;
        }
    }
    return { units: out, feasible: residual === 0 };
}

/**
 * Assign a category to each of `n` rows so that category counts are exact
 * (largest remainder over the declared shares). An optional eligibility
 * predicate restricts which rows a category may take; running out of eligible
 * rows is a hard failure, reported rather than approximated.
 */
export function assignCategories(
    n: number,
    shares: Record<string, number>,
    rng: Stream,
    eligible?: (row: number, category: string) => boolean,
): { assignment: string[]; counts: Record<string, number> } {
    const cats = Object.keys(shares);
    const counts = largestRemainder(n, cats.map(c => shares[c]));
    const target: Record<string, number> = {};
    cats.forEach((c, i) => (target[c] = counts[i]));
    const assignment = new Array<string>(n).fill('');
    const order = rng.shuffle([...Array(n).keys()]);
    if (!eligible) {
        let cursor = 0;
        for (const c of cats) for (let k = 0; k < target[c]; k++) assignment[order[cursor++]] = c;
        return { assignment, counts: target };
    }
    // Most constrained category first: fewest eligible rows, then largest need.
    const ranked = cats
        .map(c => ({ c, elig: order.filter(i => eligible(i, c)).length }))
        .sort((a, b) => a.elig - b.elig || target[b.c] - target[a.c]);
    const taken = new Set<number>();
    for (const { c } of ranked) {
        let need = target[c];
        for (const i of order) {
            if (need === 0) break;
            if (taken.has(i) || !eligible(i, c)) continue;
            assignment[i] = c;
            taken.add(i);
            need--;
        }
        if (need > 0) {
            throw new GenerationInfeasible(`Category "${c}" needs ${target[c]} rows but only ${target[c] - need} are eligible`, { category: c, needed: target[c], eligible: target[c] - need });
        }
    }
    return { assignment, counts: target };
}

/** Round a decimal to integer units at `decimals` places (e.g. cents). */
export function toUnits(value: number, decimals: number): number {
    return Math.round(value * 10 ** decimals);
}

export function fromUnits(units: number, decimals: number): number {
    return units / 10 ** decimals;
}

/**
 * Exact category counts when each row allows only some categories: rows that
 * allow the same set form a group, and a max flow from groups to categories
 * (capacity: the group's size in, the category's count out) decides how many
 * rows of each group take each category. Rows are drawn from a shuffled order
 * within their group. Throws when no assignment meets every count.
 */
export function assignWithin(n: number, shares: Record<string, number>, allowed: readonly (readonly string[])[], rng: Stream): { assignment: string[]; counts: Record<string, number> } {
    const cats = Object.keys(shares);
    const alloc = largestRemainder(n, cats.map(c => shares[c]));
    const counts: Record<string, number> = {};
    cats.forEach((c, i) => (counts[c] = alloc[i]));
    const groups = new Map<string, { cats: number[]; rows: number[] }>();
    for (const i of rng.shuffle([...Array(n).keys()])) {
        const mine = cats.map((c, ci) => (allowed[i].includes(c) ? ci : -1)).filter(ci => ci >= 0);
        const key = mine.join(',');
        let g = groups.get(key);
        if (!g) groups.set(key, (g = { cats: mine, rows: [] }));
        g.rows.push(i);
    }
    const G = [...groups.values()];
    // nodes: 0 source, 1..G groups, G+1..G+C categories, G+C+1 sink
    const C = cats.length;
    const N = G.length + C + 2;
    const sink = N - 1;
    const cap = Array.from({ length: N }, () => new Array<number>(N).fill(0));
    G.forEach((g, gi) => {
        cap[0][1 + gi] = g.rows.length;
        for (const ci of g.cats) cap[1 + gi][1 + G.length + ci] = g.rows.length;
    });
    cats.forEach((_, ci) => (cap[1 + G.length + ci][sink] = counts[cats[ci]]));
    const flow = Array.from({ length: N }, () => new Array<number>(N).fill(0));
    let total = 0;
    for (;;) {
        const prev = new Array<number>(N).fill(-1);
        prev[0] = 0;
        const queue = [0];
        while (queue.length && prev[sink] < 0) {
            const u = queue.shift()!;
            for (let v = 0; v < N; v++) {
                if (prev[v] < 0 && cap[u][v] - flow[u][v] > 0) {
                    prev[v] = u;
                    queue.push(v);
                }
            }
        }
        if (prev[sink] < 0) break;
        let push = Number.POSITIVE_INFINITY;
        for (let v = sink; v !== 0; v = prev[v]) push = Math.min(push, cap[prev[v]][v] - flow[prev[v]][v]);
        for (let v = sink; v !== 0; v = prev[v]) {
            flow[prev[v]][v] += push;
            flow[v][prev[v]] -= push;
        }
        total += push;
    }
    if (total < n) {
        const short = cats.filter((c, ci) => flow[1 + G.length + ci][sink] < counts[c]).map(c => {
            const can = G.filter(g => g.cats.includes(cats.indexOf(c))).reduce((s, g) => s + g.rows.length, 0);
            return `${c} needs ${counts[c]} rows, ${can} can take it`;
        });
        throw new GenerationInfeasible(`No assignment meets the declared counts: ${short.join('; ') || 'some rows allow none of the categories'}.`, { counts, short });
    }
    const assignment = new Array<string>(n).fill('');
    G.forEach((g, gi) => {
        let cursor = 0;
        for (const ci of g.cats) {
            const f = flow[1 + gi][1 + G.length + ci];
            for (let k = 0; k < f; k++) assignment[g.rows[cursor++]] = cats[ci];
        }
    });
    return { assignment, counts };
}

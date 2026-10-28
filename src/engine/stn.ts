/**
 * A simple temporal network over one row's walk: the instants of its steps,
 * in whole seconds, bound by differences `lo ≤ t_j − t_i ≤ hi`. Node 0 is the
 * epoch, so an absolute window is a difference with node 0.
 *
 * Feasibility is the absence of a negative cycle in the distance graph; the
 * all-pairs shortest paths (the minimal network) then give, for each step in
 * turn, the exact interval its instant may take given the instants already
 * chosen. Choosing within that interval never strands a later step, so a walk
 * is placed in one forward pass without backtracking.
 */
import type { Stream } from '../rng/stream.js';

const INF = Number.POSITIVE_INFINITY;

export class Stn {
    /** d[i][j]: the upper bound on t_j − t_i. */
    private readonly d: number[][];
    private closed = false;

    constructor(readonly size: number) {
        this.d = Array.from({ length: size + 1 }, (_, i) => Array.from({ length: size + 1 }, (_, j) => (i === j ? 0 : INF)));
    }

    /** lo ≤ t_j − t_i ≤ hi; node 0 is the epoch, steps are 1..size. */
    between(i: number, j: number, lo: number, hi: number): void {
        if (hi < this.d[i][j]) this.d[i][j] = hi;
        if (-lo < this.d[j][i]) this.d[j][i] = -lo;
        this.closed = false;
    }

    /** lo ≤ t_k ≤ hi in absolute seconds. */
    within(k: number, lo: number, hi: number): void {
        this.between(0, k, lo, hi);
    }

    /** False when the constraints contradict each other. */
    solve(): boolean {
        const n = this.size + 1;
        const d = this.d;
        for (let k = 0; k < n; k++) {
            const dk = d[k];
            for (let i = 0; i < n; i++) {
                const dik = d[i][k];
                if (dik === INF) continue;
                const di = d[i];
                for (let j = 0; j < n; j++) {
                    const v = dik + dk[j];
                    if (v < di[j]) di[j] = v;
                }
            }
        }
        this.closed = true;
        for (let i = 0; i < n; i++) if (d[i][i] < 0) return false;
        return true;
    }

    /**
     * Place every step in order. `pick(k, lo, hi, previous)` chooses t_k within
     * [lo, hi] (both finite after solving with an absolute window on every step).
     */
    place(pick: (k: number, lo: number, hi: number, previous: number) => number): number[] {
        if (!this.closed && !this.solve()) throw new Error('infeasible temporal network');
        const d = this.d;
        const t: number[] = [0];
        for (let k = 1; k <= this.size; k++) {
            let lo = -INF;
            let hi = INF;
            for (let j = 0; j < k; j++) {
                lo = Math.max(lo, t[j] - d[k][j]);
                hi = Math.min(hi, t[j] + d[j][k]);
            }
            const v = Math.round(pick(k, lo, hi, t[k - 1]));
            t.push(Math.min(hi, Math.max(lo, v)));
        }
        return t.slice(1);
    }
}

/**
 * A natural instant in [lo, hi]: the previous step plus an exponential dwell
 * when that lands inside, otherwise an exponential dwell from the earliest
 * allowed instant, truncated to the window: a window narrower than the dwell
 * compresses the wait into it, as the unconstrained walk does near as-of.
 */
export function naturalPick(rng: Stream, meanSeconds: number, lo: number, hi: number, previous: number): number {
    const natural = previous + Math.max(1, Math.round(rng.exponential(Math.max(1, meanSeconds))));
    if (natural >= lo && natural <= hi) return natural;
    const width = hi - lo;
    if (!(width > 0)) return lo;
    // Inverse CDF of the exponential truncated to [0, width].
    const mean = Math.max(1, meanSeconds);
    const u = rng.uniform();
    const x = -mean * Math.log(1 - u * (1 - Math.exp(-width / mean)));
    return lo + Math.min(width, Math.max(0, Math.round(x)));
}

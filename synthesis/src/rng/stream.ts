/**
 * A deterministic random stream (xoshiro128**) with the distributions the
 * engine needs. Every method is a pure function of the stream state, so two
 * streams built from the same 128-bit seed produce byte-identical sequences on
 * every platform.
 */
export class Stream {
    private s0: number;
    private s1: number;
    private s2: number;
    private s3: number;

    constructor(state: [number, number, number, number], warm = true) {
        [this.s0, this.s1, this.s2, this.s3] = state.map(x => x >>> 0) as [number, number, number, number];
        if ((this.s0 | this.s1 | this.s2 | this.s3) === 0) this.s0 = 0x9e3779b9;
        // Warm up: decorrelate from the hash structure (a fork's state is already four outputs of a warm stream).
        if (warm) for (let i = 0; i < 8; i++) this.next();
    }

    /** Next uint32. */
    next(): number {
        const result = Math.imul(rotl(Math.imul(this.s1, 5), 7), 9) >>> 0;
        const t = (this.s1 << 9) >>> 0;
        this.s2 ^= this.s0;
        this.s3 ^= this.s1;
        this.s1 ^= this.s2;
        this.s0 ^= this.s3;
        this.s2 ^= t;
        this.s3 = rotl(this.s3, 11);
        return result;
    }

    /** Uniform in [0, 1) with 53 bits of entropy. */
    uniform(): number {
        const hi = this.next() >>> 5; // 27 bits
        const lo = this.next() >>> 6; // 26 bits
        return (hi * 67108864 + lo) / 9007199254740992;
    }

    /** Uniform integer in [lo, hi] inclusive. */
    int(lo: number, hi: number): number {
        if (hi < lo) [lo, hi] = [hi, lo];
        const span = hi - lo + 1;
        return lo + Math.floor(this.uniform() * span);
    }

    boolean(p = 0.5): boolean {
        return this.uniform() < p;
    }

    pick<T>(items: readonly T[]): T {
        if (items.length === 0) throw new Error('pick from empty list');
        return items[Math.floor(this.uniform() * items.length)];
    }

    /** Fisher–Yates on a copy. */
    shuffle<T>(items: readonly T[]): T[] {
        const a = items.slice();
        for (let i = a.length - 1; i > 0; i--) {
            const j = Math.floor(this.uniform() * (i + 1));
            [a[i], a[j]] = [a[j], a[i]];
        }
        return a;
    }

    /** Standard normal via Box–Muller. */
    normal(mean = 0, sd = 1): number {
        let u = 0;
        while (u === 0) u = this.uniform();
        const v = this.uniform();
        return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    }

    lognormal(mu: number, sigma: number): number {
        return Math.exp(this.normal(mu, sigma));
    }

    exponential(mean: number): number {
        let u = 0;
        while (u === 0) u = this.uniform();
        return -Math.log(u) * mean;
    }

    /** Gamma(shape, scale) by Marsaglia–Tsang, with the boost for shape < 1. */
    gamma(shape: number, scale = 1): number {
        if (shape <= 0) throw new Error(`gamma shape must be > 0, got ${shape}`);
        if (shape < 1) {
            const u = this.uniform();
            return this.gamma(shape + 1, scale) * Math.pow(u, 1 / shape);
        }
        const d = shape - 1 / 3;
        const c = 1 / Math.sqrt(9 * d);
        for (;;) {
            let x: number;
            let v: number;
            do {
                x = this.normal();
                v = 1 + c * x;
            } while (v <= 0);
            v = v * v * v;
            const u = this.uniform();
            if (u < 1 - 0.0331 * x * x * x * x) return d * v * scale;
            if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v * scale;
        }
    }

    /** Dirichlet(alphas): proportions summing to 1. Gamma conditioned on its sum. */
    dirichlet(alphas: readonly number[]): number[] {
        const g = alphas.map(a => this.gamma(a));
        const sum = g.reduce((s, x) => s + x, 0);
        if (sum === 0) return alphas.map(() => 1 / alphas.length);
        return g.map(x => x / sum);
    }

    /**
     * An independent stream seeded from four words of this one. The parent always
     * advances by exactly four words, however much the child is used: a value that
     * needs a variable number of draws (a word list, a pack's shapes) forks, so the
     * values drawn after it from the parent do not depend on it.
     */
    fork(): Stream {
        return new Stream([this.next(), this.next(), this.next(), this.next()], false);
    }

    /** RFC 4122 v4-shaped UUID string. */
    uuid(): string {
        const a = this.next();
        const b = (this.next() & 0xffff0fff) | 0x00004000; // version 4
        const c = (this.next() & 0x3fffffff) | 0x80000000; // variant 10
        const d = this.next();
        const s = hex8(a) + hex8(b) + hex8(c) + hex8(d);
        return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
    }
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

/** Eight lowercase hex digits of a 32-bit word, same text as `(n >>> 0).toString(16).padStart(8, '0')`. */
function hex8(n: number): string {
    return HEX[(n >>> 24) & 0xff] + HEX[(n >>> 16) & 0xff] + HEX[(n >>> 8) & 0xff] + HEX[n & 0xff];
}

function rotl(x: number, k: number): number {
    return ((x << k) | (x >>> (32 - k))) >>> 0;
}

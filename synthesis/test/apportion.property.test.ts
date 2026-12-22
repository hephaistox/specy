/**
 * Property tests for the apportionment core: everything that must "add up" in
 * a dataset goes through these four functions, so their invariants hold for
 * arbitrary inputs, not only the ones the examples happen to use.
 */
import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { Anchor } from '../src/rng/anchor.js';
import { assignCategories, exactSplit, fitWithinBounds, largestRemainder, GenerationInfeasible } from '../src/engine/apportion.js';

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const stream = (seed: number) => new Anchor(`prop-${seed}`).stream('s');

describe('apportionment properties', () => {
    it('largestRemainder: sums exactly, never negative, within one unit of each quota, deterministic', async () => {
        await fc.assert(
            fc.property(fc.nat(1_000_000), fc.array(fc.double({ min: 0, max: 1e6, noNaN: true }), { minLength: 1, maxLength: 40 }), (total, weights) => {
                const out = largestRemainder(total, weights);
                expect(out.length).toBe(weights.length);
                expect(sum(out)).toBe(total);
                const W = sum(weights);
                out.forEach((c, i) => {
                    expect(c).toBeGreaterThanOrEqual(0);
                    const quota = W > 0 ? (weights[i] / W) * total : total / weights.length;
                    expect(Math.abs(c - quota)).toBeLessThan(1 + 1e-6);
                });
                expect(largestRemainder(total, weights)).toEqual(out);
            }),
            { numRuns: 500 },
        );
    });

    it('exactSplit: n parts summing exactly to the total, same sign as the total, deterministic per seed', async () => {
        await fc.assert(
            fc.property(fc.integer({ min: -1_000_000, max: 1_000_000 }), fc.integer({ min: 1, max: 60 }), fc.nat(1000), fc.double({ min: 0.5, max: 20, noNaN: true }), (total, n, seed, alpha) => {
                const out = exactSplit(total, n, stream(seed), alpha);
                expect(out.length).toBe(n);
                expect(sum(out)).toBe(total);
                for (const x of out) expect(total >= 0 ? x >= 0 : x <= 0).toBe(true);
                expect(exactSplit(total, n, stream(seed), alpha)).toEqual(out);
            }),
            { numRuns: 500 },
        );
    });

    it('fitWithinBounds: keeps every value in [lo, hi] and conserves the sum exactly when lo·n ≤ Σ ≤ hi·n', async () => {
        await fc.assert(
            fc.property(fc.array(fc.integer({ min: -1000, max: 1000 }), { minLength: 1, maxLength: 50 }), fc.integer({ min: -1500, max: 1500 }), fc.nat(3000), (units, lo, width) => {
                const hi = lo + width;
                const total = sum(units);
                const { units: out, feasible } = fitWithinBounds(units, lo, hi);
                const possible = total >= lo * units.length && total <= hi * units.length;
                expect(feasible).toBe(possible);
                expect(out.length).toBe(units.length);
                for (const x of out) {
                    expect(x).toBeGreaterThanOrEqual(lo);
                    expect(x).toBeLessThanOrEqual(hi);
                }
                if (possible) expect(sum(out)).toBe(total);
            }),
            { numRuns: 500 },
        );
    });

    it('assignCategories: exact count per category, every row assigned, deterministic', async () => {
        await fc.assert(
            fc.property(fc.nat(500), fc.array(fc.double({ min: 0.01, max: 10, noNaN: true }), { minLength: 1, maxLength: 8 }), fc.nat(1000), (n, weights, seed) => {
                const shares = Object.fromEntries(weights.map((w, i) => [`c${i}`, w]));
                const { assignment, counts } = assignCategories(n, shares, stream(seed));
                expect(assignment.length).toBe(n);
                expect(sum(Object.values(counts))).toBe(n);
                const observed: Record<string, number> = {};
                for (const c of assignment) observed[c] = (observed[c] ?? 0) + 1;
                for (const [c, k] of Object.entries(counts)) expect(observed[c] ?? 0).toBe(k);
                expect(assignCategories(n, shares, stream(seed)).assignment).toEqual(assignment);
            }),
            { numRuns: 300 },
        );
    });

    it('assignCategories with eligibility: every row honours the predicate, or the refusal is explicit and justified', async () => {
        await fc.assert(
            fc.property(fc.integer({ min: 1, max: 300 }), fc.double({ min: 0.05, max: 0.95, noNaN: true }), fc.double({ min: 0, max: 1, noNaN: true }), fc.nat(1000), (n, shareA, eligibleFraction, seed) => {
                const shares = { a: shareA, b: 1 - shareA };
                const cutoff = Math.floor(eligibleFraction * n);
                const eligible = (row: number, cat: string) => cat !== 'a' || row < cutoff;
                try {
                    const { assignment, counts } = assignCategories(n, shares, stream(seed), eligible);
                    assignment.forEach((c, i) => expect(eligible(i, c)).toBe(true));
                    expect(sum(Object.values(counts))).toBe(n);
                } catch (e) {
                    expect(e).toBeInstanceOf(GenerationInfeasible);
                    // refused only because category a needs more rows than are eligible
                    expect(largestRemainder(n, [shareA, 1 - shareA])[0]).toBeGreaterThan(cutoff);
                }
            }),
            { numRuns: 300 },
        );
    });
});

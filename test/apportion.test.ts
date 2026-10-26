import { describe, it, expect } from 'vitest';
import { Anchor } from '../src/rng/anchor.js';
import { assignCategories, exactSplit, fitWithinBounds, largestRemainder, GenerationInfeasible } from '../src/engine/apportion.js';

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe('largestRemainder', () => {
    it('sums exactly and tracks proportions within one unit', () => {
        const rng = new Anchor('lr').stream('w');
        for (let t = 0; t < 200; t++) {
            const n = rng.int(1, 9);
            const total = rng.int(0, 5000);
            const w = Array.from({ length: n }, () => rng.uniform());
            const c = largestRemainder(total, w);
            expect(sum(c)).toBe(total);
            const W = sum(w);
            c.forEach((ci, i) => expect(Math.abs(ci - (w[i] / W) * total)).toBeLessThan(1 + 1e-9));
        }
    });
    it('handles all-zero weights', () => {
        expect(sum(largestRemainder(10, [0, 0, 0]))).toBe(10);
    });
});

describe('exactSplit', () => {
    it('always sums to the total, in integer units', () => {
        const rng = new Anchor('es').stream('s');
        for (let t = 0; t < 300; t++) {
            const n = rng.int(1, 40);
            const T = rng.int(0, 1_000_000);
            const parts = exactSplit(T, n, rng, 2);
            expect(parts.length).toBe(n);
            expect(sum(parts)).toBe(T);
            parts.forEach(p => expect(Number.isInteger(p) && p >= 0).toBe(true));
        }
    });
    it('handles edge cases', () => {
        const rng = new Anchor('e').stream('s');
        expect(exactSplit(0, 5, rng)).toEqual([0, 0, 0, 0, 0]);
        expect(exactSplit(7, 0, rng)).toEqual([]);
        expect(sum(exactSplit(3, 10, rng))).toBe(3);
        expect(sum(exactSplit(-500, 4, rng))).toBe(-500);
    });
});

describe('fitWithinBounds', () => {
    it('conserves the sum and respects bounds when feasible', () => {
        const rng = new Anchor('fb').stream('s');
        for (let t = 0; t < 200; t++) {
            const n = rng.int(1, 30);
            const lo = rng.int(0, 50);
            const hi = lo + rng.int(1, 500);
            const T = rng.int(lo * n, hi * n);
            const raw = exactSplit(T, n, rng, 1);
            const { units, feasible } = fitWithinBounds(raw, lo, hi);
            expect(feasible).toBe(true);
            expect(sum(units)).toBe(T);
            units.forEach(u => {
                expect(u).toBeGreaterThanOrEqual(lo);
                expect(u).toBeLessThanOrEqual(hi);
            });
        }
    });
    it('flags infeasibility instead of bending the sum', () => {
        expect(fitWithinBounds([1, 1, 1], 5, 10).feasible).toBe(false);
        expect(fitWithinBounds([100, 100], 0, 10).feasible).toBe(false);
    });
});

describe('assignCategories', () => {
    it('makes category counts exact', () => {
        const rng = new Anchor('ac').stream('s');
        const { assignment, counts } = assignCategories(1000, { a: 0.6, b: 0.3, c: 0.1 }, rng);
        expect(counts).toEqual({ a: 600, b: 300, c: 100 });
        const tally: Record<string, number> = {};
        for (const x of assignment) tally[x] = (tally[x] ?? 0) + 1;
        expect(tally).toEqual(counts);
    });
    it('honours eligibility and refuses when it cannot', () => {
        const rng = new Anchor('ac2').stream('s');
        const { assignment } = assignCategories(100, { big: 0.2, small: 0.8 }, rng, (row, cat) => cat !== 'big' || row >= 50);
        assignment.forEach((c, i) => {
            if (c === 'big') expect(i).toBeGreaterThanOrEqual(50);
        });
        expect(() => assignCategories(100, { big: 0.9, small: 0.1 }, rng, (row, cat) => cat !== 'big' || row >= 50)).toThrow(GenerationInfeasible);
    });
});

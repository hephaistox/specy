import { describe, it, expect } from 'vitest';
import { Anchor } from '../src/rng/anchor.js';
import { hash128 } from '../src/rng/hash.js';

describe('anchored rng', () => {
    it('is deterministic for the same seed and labels', () => {
        const a = new Anchor(42).stream('Order', 'field', 'amount');
        const b = new Anchor(42).stream('Order', 'field', 'amount');
        const xs = Array.from({ length: 20 }, () => a.uniform());
        const ys = Array.from({ length: 20 }, () => b.uniform());
        expect(xs).toEqual(ys);
    });

    it('differs across labels and seeds', () => {
        const a = new Anchor(42).stream('Order', 'field', 'amount').uniform();
        const b = new Anchor(42).stream('Order', 'field', 'qty').uniform();
        const c = new Anchor(43).stream('Order', 'field', 'amount').uniform();
        expect(a).not.toBe(b);
        expect(a).not.toBe(c);
    });

    it('hashes are stable and spread', () => {
        expect(hash128('a')).toEqual(hash128('a'));
        expect(hash128('a')).not.toEqual(hash128('b'));
    });

    it('produces well-formed uuids and bounded ints', () => {
        const s = new Anchor('x').stream('ids');
        for (let i = 0; i < 100; i++) {
            expect(s.uuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
            const v = s.int(3, 7);
            expect(v).toBeGreaterThanOrEqual(3);
            expect(v).toBeLessThanOrEqual(7);
        }
    });

    it('dirichlet sums to one and gamma is positive', () => {
        const s = new Anchor('d').stream('dir');
        for (let i = 0; i < 50; i++) {
            const p = s.dirichlet([2, 2, 2, 0.5]);
            expect(Math.abs(p.reduce((a, b) => a + b, 0) - 1)).toBeLessThan(1e-9);
            expect(s.gamma(0.7)).toBeGreaterThan(0);
        }
    });

    it('shuffle is a permutation', () => {
        const s = new Anchor('p').stream('sh');
        const xs = [...Array(50).keys()];
        const ys = s.shuffle(xs);
        expect([...ys].sort((a, b) => a - b)).toEqual(xs);
        expect(ys).not.toEqual(xs);
    });
});

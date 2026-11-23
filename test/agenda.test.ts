/**
 * The agenda (R6.8) read where a timeline stands: at a cursor it is the agenda of the generation forked there, item
 * for item; what is due now is its due prefix; its cost follows the log's size; and a run that executes what a
 * generator left overdue appends its steps at the clock, never before the log's last step.
 */
import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { exampleRuns } from '../src/node/digests.js';
import { generate } from '../src/engine/generate.js';
import { toGeneration, type Generation } from '../src/emit/generation.js';
import { agenda, dueNow, fork, leftUndone, runLeftUndone, runUntilQuiet } from '../src/interpreter/index.js';
import type { DomainModel } from '../src/domain/model.js';

const root = resolve(import.meta.dirname, '..');
const starter = (name: string): { d: DomainModel; g: Generation } => {
    const run = exampleRuns(root).find(r => r.name === `starter:${name}`)!;
    const d = run.domain();
    return { d, g: toGeneration(generate(d, run.scenario(d)), d, { createdAt: '2026-01-01T00:00:00Z' }) };
};

describe('the agenda where a timeline stands', () => {
    const { d, g } = starter('orders');
    const n = g.log!.length;

    it('is, at a cursor, the agenda of the generation forked there, item for item, and so is what the generator left undone', () => {
        let seen = 0;
        for (const k of [1, 2, 50, 100, 101, 250, 400, n - 1, n]) {
            const forked = fork(d, g, { step: k }).generation;
            expect(agenda(d, g, { cursor: k }), `step ${k}`).toEqual(agenda(d, forked));
            const undone = leftUndone(d, g, { cursor: k });
            expect(undone, `step ${k}`).toEqual(leftUndone(d, forked));
            seen += undone.length;
        }
        expect(seen).toBeGreaterThan(0);
    });

    it("leaves out what the recipe's steps armed and the generator did not carry out (R1.6, D26)", () => {
        // the orders' payment failures whose cancellations the generator did not log: not due, listed apart
        const undone = leftUndone(d, g);
        expect(undone.length).toBeGreaterThan(0);
        expect(undone.every(it => Date.parse(it.due) <= Date.parse(g.recipe!.asOf!))).toBe(true);
        expect(agenda(d, g).filter(it => undone.some(u => u.seq === it.seq))).toEqual([]);
        expect(dueNow(d, g).leftUndone).toBe(undone.length);
    });

    it('says what is due now: how many, the first of them, the next one after', () => {
        for (const k of [100, 300, n]) {
            const items = agenda(d, g, { cursor: k });
            const due = dueNow(d, g, { cursor: k, limit: 2 });
            const now = Date.parse(due.clock);
            expect(due.clock).toBe(g.log![k - 1].at);
            expect(due.count).toBe(items.filter(it => Date.parse(it.due) <= now).length);
            expect(due.first).toEqual(items.slice(0, Math.min(2, due.count)));
            expect(due.next).toEqual(items[due.count]);
        }
    });

    it('appends what a run executes in time order: an item left undone runs at the clock, not when it fell due', () => {
        const last = g.log!.at(-1)!.at;
        const [item] = leftUndone(d, g);
        expect(Date.parse(item.due)).toBeLessThan(Date.parse(last));
        const one = runLeftUndone(d, g, { item }).generation.log!;
        expect(one.length).toBe(n + 1);
        expect(one[n]).toMatchObject({ at: last, origin: 'agenda', causedBy: { step: item.causedBy!.step } });
        // and it is no longer left undone, nor due
        expect(leftUndone(d, { ...g, log: one }).some(it => it.seq === item.seq && it.causedBy?.step === item.causedBy?.step && it.command === item.command)).toBe(false);
        const all = runUntilQuiet(d, { ...g, log: one }).generation.log!;
        for (let i = 1; i < all.length; i++) expect(Date.parse(all[i].at), `step ${all[i].step}`).toBeGreaterThanOrEqual(Date.parse(all[i - 1].at));
    });
});

describe("the agenda's cost", () => {
    it("follows the log's size: twice the steps take about twice the time, not four times", () => {
        // a run compared with itself, medians of seven (a shared machine's load moves both alike)
        const { d, g } = starter('url-shortener');
        const n = g.log!.length;
        const time = (k: number) => {
            const f = fork(d, g, { step: k }).generation;
            const t = performance.now();
            agenda(d, f);
            return performance.now() - t;
        };
        const median = (k: number) => {
            time(k);
            const xs = Array.from({ length: 7 }, () => time(k)).sort((a, b) => a - b);
            return xs[3];
        };
        const half = median(Math.floor(n / 2));
        const whole = median(n);
        // linear gives about 2; the per-step rebuild it replaces grew with the log times the individuals, about 4 here
        expect(whole / half).toBeLessThan(3);
    }, 120_000);
});

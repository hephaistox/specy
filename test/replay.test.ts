/**
 * The generator's logs replayed through the interpreter (docs/OPERATION_SEMANTICS.md R12.8, the model-to-instances plan phase
 * 6): for every example, the log synthy writes is replayed step by step; each command step must give the outcome,
 * the transitions and the slots the interpreter computes that the log records. A generator writes its steps
 * without arguments and inexact (R12.7): a step is replayed on its `about` instance, and only the rules over the
 * slots the log holds exactly are decided.
 *
 * What still differs is listed below, by example and operation, with why: each is a disagreement between the model
 * and what the generator does with it, not between the generator and the interpreter on what both compute.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { exampleRuns } from '../src/node/digests.js';
import { generate } from '../src/engine/generate.js';
import { toGeneration } from '../src/emit/generation.js';
import { checkProbes, fork, leftUndone, replay } from '../src/interpreter/index.js';
import { starterScenario } from '../src/scenario/starter.js';
import type { DomainModel } from '../src/domain/model.js';

const root = resolve(import.meta.dirname, '..');

/** The differences each example is known to have, by operation, and why. */
const KNOWN: Record<string, Record<string, string>> = {
    'starter:all-constructs': {
        // the model refuses its own creation; the generator does not check a state invariant on what a walk sets
        'Place the order': '"Place the order" takes [*] → draft and sets placedAt, which the invariant noPlacedAt of draft forbids',
    },
    'starter:url-shortener': {
        // R2.5: the interpreter refuses a command that designates no instance; the generator logs it accepted
        're-scan url': 'a reaction to PeriodicRescanDue, about nothing, issues RescanUrl, which designates no SafetyScan',
    },
};

describe("the generator's logs, replayed by the interpreter", () => {
    for (const run of exampleRuns(root)) {
        it(`${run.name}: every command step comes out as the log says`, () => {
            const d = run.domain();
            const g = toGeneration(generate(d, run.scenario(d)), d, { createdAt: '2026-01-01T00:00:00Z' });
            const r = replay(d, g);
            const known = KNOWN[run.name] ?? {};
            const unexpected = (r.messages ?? []).filter(m => {
                const step = g.log?.[(m as { step?: number }).step! - 1];
                return !(step?.operation && step.operation in known);
            });
            expect(unexpected.slice(0, 5).map(m => m.message)).toEqual([]);
            // the orders example replays exactly: the plan's phase 6 criterion
            if (run.name.startsWith('orders:') || run.name === 'starter:orders') expect(r.messages ?? []).toEqual([]);
            // every probe the generator writes is one the interpreter refuses too (R2.16; a precondition over the X a
            // `resolves` binds reads the latest X, D7, and a probe breaks that one)
            expect((checkProbes(d, g).messages ?? []).map(m => m.message)).toEqual([]);
        }, 600_000);
    }
});

describe('steps due at one instant, in the order of the agenda (R6.8)', () => {
    it("orders a step's reactions as their declarations, as the interpreter does", () => {
        // business-loan declares ScreenParties after NotifyApplicationStatusChange, but their reactions the other way round
        const d = JSON.parse(readFileSync(resolve(root, 'test/fixtures/domains/business-loan.domain.json'), 'utf8')) as DomainModel;
        const s = starterScenario(d, { until: new Date(Date.UTC(2025, 6, 1)) });
        s.options = { ...(s.options ?? {}), reactionLatency: '1s' };
        const g = toGeneration(generate(d, s), d, { createdAt: '2026-01-01T00:00:00Z' });
        const groups = new Map<string, string[]>();
        for (const st of g.log ?? []) if (st.causedBy && st.command) groups.set(`${st.at}|${st.causedBy.step}`, [...(groups.get(`${st.at}|${st.causedBy.step}`) ?? []), st.command.name]);
        const ties = [...groups.values()].filter(x => x.includes('ScreenParties') && x.includes('NotifyApplicationStatusChange'));
        expect(ties.length).toBeGreaterThan(0);
        for (const t of ties) expect(t.indexOf('ScreenParties')).toBeLessThan(t.indexOf('NotifyApplicationStatusChange'));
        // the interpreter's agenda, forked at the first of those causes, lists them in that order (left undone there: the
        // recipe's own steps armed them, R1.6)
        const first = (g.log ?? []).find(st => st.command?.name === 'ScreenParties' && st.causedBy)!;
        const cause = first.causedBy!.step;
        const listed = leftUndone(d, fork(d, g, { step: cause }).generation).filter(it => it.causedBy?.step === cause && it.command).map(it => it.command);
        expect(listed.slice(0, 2)).toEqual(['ScreenParties', 'NotifyApplicationStatusChange']);
        expect((replay(d, g).messages ?? []).map(m => m.message)).toEqual([]);
    }, 120_000);
});

describe("a log whose steps do not follow on", () => {
    it('is said where a transition does not start where the step before on the instance left it', () => {
        const run = exampleRuns(root).find(r => r.name === 'starter:orders')!;
        const d = run.domain();
        const g = toGeneration(generate(d, run.scenario(d)), d, { createdAt: '2026-01-01T00:00:00Z' });
        expect((replay(d, g).messages ?? []).map(m => m.message)).toEqual([]);
        // an order's confirmation logged before its placement: each step's own `from` holds, the sequence does not
        const log = g.log!;
        const placed = log.findIndex(s => s.operation === 'Place a new order' && log.some(t => t.operation === 'Confirm an order after payment' && t.about?.id === s.about?.id));
        const confirmed = log.findIndex(s => s.operation === 'Confirm an order after payment' && s.about?.id === log[placed].about?.id);
        const swapped = { ...g, log: log.map((s, i) => (i === placed ? { ...log[confirmed], step: s.step } : i === confirmed ? { ...log[placed], step: s.step } : s)) };
        const said = (replay(d, swapped).messages ?? []).map(m => m.message);
        expect(said.some(m => /OrderLifecycle: draft → confirmed on Order .*, but its step before left it in/.test(m) || /OrderLifecycle: \[\*\] → draft on Order .*, but its step before left it in confirmed/.test(m))).toBe(true);
    }, 120_000);
});

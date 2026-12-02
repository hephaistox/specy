/**
 * Every example's history, run through the interpreter and run again (the model-to-instances plan, phase 9,
 * docs/OPERATION_SEMANTICS.md R12.9). The generator plans a history; the generation holds what the interpreter gives
 * when it runs it (`exactHistory`): an exact log, every command with its arguments, and the instances a system
 * running the model would hold. Re-executing that log then reproduces it, step for step and slot for slot.
 *
 * Where the interpreter refuses what the generator planned, each divergence carries its cause as far as the model
 * tells: an unexplained one (`other`) that is not listed below fails the test, and so does a listed one that no
 * longer occurs.
 */
import { describe, it, expect } from 'vitest';
import { resolve } from 'node:path';
import { exampleRuns } from '../src/node/digests.js';
import { generate } from '../src/engine/generate.js';
import { toGeneration } from '../src/emit/generation.js';
import { exactHistory, reexecute, scenarioKept, type Divergence } from '../src/interpreter/index.js';
// metamodels' validator of a generation, bundled by `npm run sync:fixtures`: what `specy instances` checks before it writes
// @ts-expect-error a bundled JavaScript module, untyped
import { validateGeneration } from './fixtures/metamodels/generation-document.js';

const root = resolve(import.meta.dirname, '..');

/** The divergences no cause of the model explains, by example and operation, with why: the generator's to fix. */
const KNOWN: Record<string, Record<string, string>> = {
    'starter:operation-labels': {
        Lend: "the generator probes a loan it plans as lent; in the history the model gives, the book is free and the loan is accepted, so the probe is left out",
    },
};

describe('every example: its history run through the interpreter, then re-executed', () => {
    for (const run of exampleRuns(root)) {
        it(`${run.name}: re-executing the exact history gives it back, and every divergence from the plan has a cause`, () => {
            const d = run.domain();
            const scenario = run.scenario(d);
            let divergences: Divergence[] = [];
            const g = toGeneration(generate(d, scenario), d, {
                createdAt: '2026-01-01T00:00:00Z',
                exact: doc => {
                    const r = exactHistory(d, doc, { keep: scenarioKept(scenario) });
                    divergences = r.divergences;
                    return r.generation;
                },
            });
            // the exact log: no step says it is not, every command step carries its arguments
            expect((g.log ?? []).filter(s => s.exact === false).length).toBe(0);
            expect((g.log ?? []).filter(s => s.kind === 'command' && s.command && !s.command.arguments).map(s => s.step).slice(0, 5)).toEqual([]);
            // the document passes metamodels' validator: its schema and every rule of the document (GEN-*)
            const errors = (validateGeneration(g) as { severity: string; code?: string; message: string }[]).filter(x => x.severity === 'error');
            expect(errors.slice(0, 3).map(x => `${x.code ?? ''} ${x.message}`)).toEqual([]);
            // every stub that acted is one the generation lists (GENERATION-METAMODEL.md, rule 13), a default one too
            const listed = new Set((g.stubs ?? []).map(x => x.operation));
            expect([...new Set((g.log ?? []).flatMap(s => s.calls ?? []).map(c => c.stub).filter((x): x is string => !!x && !listed.has(x)))]).toEqual([]);
            // re-executed, it gives itself back (R12.9)
            expect((reexecute(d, g).messages ?? []).slice(0, 3)).toEqual([]);
            // a context the plan leaves out on an instance or a reference is no divergence
            expect(divergences.filter(x => x.path === '$context' || /"\$context"/.test(x.message)).map(x => x.message).slice(0, 3)).toEqual([]);
            // where the history parts from the plan: a cause the model gives, else listed here
            const known = KNOWN[run.name] ?? {};
            const operationOf = (x: Divergence) => /^"([^"]+)"/.exec(x.message)?.[1] ?? '';
            const unexplained = divergences.filter(x => x.cause === 'other' && !(operationOf(x) in known));
            expect(unexplained.slice(0, 5).map(x => `step ${x.step}: ${x.message}`)).toEqual([]);
            for (const op of Object.keys(known)) expect(divergences.some(x => x.cause === 'other' && operationOf(x) === op), `${run.name}: "${op}" no longer diverges`).toBe(true);
            // the orders example: every planned step runs as planned; what differs is what the generator drew
            if (run.name.startsWith('orders:') || run.name === 'starter:orders') expect(divergences.filter(x => x.cause !== 'drawn' && x.cause !== 'computed').map(x => x.message).slice(0, 5)).toEqual([]);
        }, 300_000);
    }
});

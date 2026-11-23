/**
 * A fork from a step of an inexact log (OPERATION_SEMANTICS.md R12.7): the slots it cannot hold exactly as of that step
 * keep their final value and are named in `notKnown`; handed on to the checks, a rule reading one is not decided.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { evaluateChecks, fork } from '../src/interpreter/index.js';
import type { DomainModel } from '../src/domain/model.js';
import type { Generation } from '../src/emit/generation.js';

const root = resolve(import.meta.dirname, '..');
const suite = JSON.parse(readFileSync(resolve(root, 'test/fixtures/operation-semantics/operation-semantics.conformance.json'), 'utf8')) as {
    models: Record<string, { parsed: DomainModel }>;
    cases: { id: string; given: { add: unknown[]; log: unknown[] } }[];
};

describe('a fork from an inexact step', () => {
    // case 12.08's counters: created with its label logged only, incremented with no change logged, 7 at the end
    const given = suite.cases.find(c => c.id.startsWith('12.08'))!.given;
    const g = { $schema: 'https://specy.ai/schemas/generation/1.json', createdAt: '2026-03-02T09:00:00Z', individuals: given.add, log: given.log } as unknown as Generation;
    const model = () => {
        const d = structuredClone(suite.models.counters.parsed) as DomainModel & { modules: { definitions: { entities: Record<string, unknown>[] } }[] };
        const counter = d.modules[0].definitions.entities.find(e => e.name === 'Counter')!;
        counter.invariants = [{ name: 'small', expression: { left: { path: 'value' }, op: '<', right: { kind: 'number', value: '100' } } }];
        return d as DomainModel;
    };

    it('names the slots it cannot hold then, and the checks given them decide nothing on those', () => {
        const d = model();
        const f = fork(d, g, { step: 1 });
        expect(f.notKnown).toContainEqual({ target: { $ref: 'Counter', id: 1 }, path: 'value' });
        expect(f.notKnown.some(x => x.path === 'label')).toBe(false);
        // the final value stays, as decision 17 has it
        expect((f.generation.individuals![0] as Record<string, unknown>).value).toBe(7);
        const decided = (r: ReturnType<typeof evaluateChecks>) => r.checks.filter(c => /\bsmall$/.test(String(c.source?.name))).map(c => c.holds);
        expect(decided(evaluateChecks(f.generation, d))).toEqual([true]);
        const told = evaluateChecks(f.generation, d, { notKnown: f.notKnown });
        expect(decided(told)).toEqual([]);
        expect(told.unreadable.some(u => u.cause === 'inexact-at-step')).toBe(true);
        // from the last step, or on an exact log, nothing is unknown
        expect(fork(d, g, { step: 2 }).notKnown).toEqual([]);
    });
});

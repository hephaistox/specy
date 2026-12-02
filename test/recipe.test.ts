/**
 * An exact generation stored as its recipe (app-instances-page's blocker of 2026-11-23): the generator's history run
 * through the interpreter lists the default stubs that acted in it, which the seed gives again. It can be stored in
 * recipe form, and produced again from it, the same history and the same instances.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DomainModel } from '../src/domain/model.js';
import { generate } from '../src/engine/generate.js';
import { toGeneration } from '../src/emit/generation.js';
import { parseScenario } from '../src/scenario/load.js';
import { exactOption } from '../src/interpreter/index.js';
import { canProduceAgain, produceAgain, toRecipeForm } from '../src/edits/replay.js';

const root = resolve(import.meta.dirname, '..');
const model = JSON.parse(readFileSync(resolve(root, 'examples/orders/orders.domain.json'), 'utf8')) as DomainModel;
const inline = JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8')) as Record<string, unknown>;

describe('an exact generation in recipe form', () => {
    it('is stored as its recipe, the default stubs it lists notwithstanding, and produced again the same', () => {
        const scenario = parseScenario(inline);
        const g = toGeneration(generate(model, scenario), model, { createdAt: '2026-01-01T00:00:00Z', scenario: { inline }, exact: exactOption(model, scenario) });
        expect((g.stubs ?? []).length).toBeGreaterThan(0);
        expect((g.stubs ?? []).every(s => (s as { author?: string }).author === 'default')).toBe(true);
        expect(canProduceAgain(g)).toBeUndefined();
        const recipe = toRecipeForm(g);
        expect(recipe.ok, recipe.ok ? '' : recipe.reason).toBe(true);
        const again = produceAgain((recipe as { generation: typeof g }).generation, model);
        expect(again.ok, again.ok ? '' : again.reason).toBe(true);
        const back = (again as { generation: typeof g }).generation;
        expect(JSON.stringify(back.log)).toBe(JSON.stringify(g.log));
        expect(JSON.stringify(back.individuals)).toBe(JSON.stringify(g.individuals));
        expect(JSON.stringify(back.stubs)).toBe(JSON.stringify(g.stubs));
    });

    it('still refuses a written stub', () => {
        const scenario = parseScenario(inline);
        const g = toGeneration(generate(model, scenario), model, { createdAt: '2026-01-01T00:00:00Z', scenario: { inline }, exact: exactOption(model, scenario) });
        const written = { ...g, stubs: [...(g.stubs ?? []), { operation: 'NotificationService.notifyCustomer', file: 'orders.stubs/NotificationService.notifyCustomer.ts', sha256: 'a'.repeat(64), author: 'agent' }] } as typeof g;
        expect(canProduceAgain(written)).toMatch(/stubs/);
    });
});

/**
 * A child an operation of its owner creates (the model-to-instances plan, phase 9, the lead's decision of 2026-11-23): the
 * generator draws it as a row of its owner, and the history it plans creates it through that operation, after its
 * owner exists and before what needs it. A fictional fair (test/fixtures/children/fair.domain): a show is opened as a
 * draft, "Define a category" creates each of its categories, and it is published only with one.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DomainModel } from '../src/domain/model.js';
import { generate } from '../src/engine/generate.js';
import { toGeneration } from '../src/emit/generation.js';
import { starterScenario } from '../src/scenario/starter.js';
import { exactOption, reexecute } from '../src/interpreter/index.js';
// @ts-expect-error a bundled JavaScript module, untyped
import { validateGeneration } from './fixtures/metamodels/generation-document.js';

const model = JSON.parse(readFileSync(resolve(import.meta.dirname, 'fixtures/children/fair.domain.json'), 'utf8')) as DomainModel;
const scenario = starterScenario(model, { until: new Date(Date.UTC(2025, 6, 1)) });

describe('a child its owner\'s operation creates', () => {
    it('is created by that operation in the planned history, after its owner is opened and before it is published', () => {
        const g = toGeneration(generate(model, scenario), model, { createdAt: '2026-01-01T00:00:00Z' });
        const shows = (g.individuals ?? []).filter(i => i.$entity === 'Show');
        const categories = shows.flatMap(s => ((s as Record<string, unknown>).categories as { $id: string }[] | undefined) ?? []);
        expect(categories.length).toBeGreaterThan(0);
        const log = g.log ?? [];
        const defines = log.filter(s => s.operation === 'Define a category');
        // one step per category, creating it, about its show
        expect(defines.length).toBe(categories.length);
        expect(new Set(defines.flatMap(s => (s.created ?? []).map(r => String(r.id))))).toEqual(new Set(categories.map(c => String(c.$id))));
        for (const s of defines) {
            const show = shows.find(x => ((x as Record<string, unknown>).categories as { $id: string }[] | undefined)?.some(c => c.$id === s.created?.[0]?.id));
            expect(s.about?.id).toBe(show?.$id);
            const opened = log.find(x => x.operation === 'Open a show' && x.about?.id === show?.$id);
            const published = log.find(x => x.operation === 'Publish a show' && x.about?.id === show?.$id);
            if (opened) expect(s.step > opened.step && s.at >= opened.at).toBe(true);
            if (published) expect(s.step < published.step && s.at <= published.at).toBe(true);
        }
    });

    it('creates a child by the planned step of a transition its owner takes: a poster by the publication, not by a step of its own', () => {
        const g = toGeneration(generate(model, scenario), model, { createdAt: '2026-01-01T00:00:00Z' });
        const log = g.log ?? [];
        const publications = log.filter(s => s.operation === 'Publish a show');
        // as many publications as the generator planned, one per published show, each creating that show's first poster
        expect(publications.length).toBe((g.individuals ?? []).filter(i => i.$entity === 'Show' && (i as Record<string, unknown>).status === 'published').length);
        for (const p of publications) {
            const show = (g.individuals ?? []).find(i => i.$id === p.about?.id) as Record<string, unknown> | undefined;
            const posters = (show?.posters as { $id: string }[] | undefined) ?? [];
            if (posters.length) expect((p.created ?? []).map(r => r.id)).toEqual([posters[0].$id]);
        }
    });

    it('creates the other posters of a published show by a print, which leaves it published, never before its publication', () => {
        const g = toGeneration(generate(model, scenario), model, { createdAt: '2026-01-01T00:00:00Z' });
        const log = g.log ?? [];
        const prints = log.filter(s => s.operation === 'Print a poster');
        expect(prints.length).toBeGreaterThan(0);
        for (const p of prints) {
            expect(p.transition).toEqual({ machine: 'ShowLifecycle', from: 'published', to: 'published' });
            expect((p.created ?? []).map(r => r.$ref)).toEqual(['Poster']);
            const published = log.find(x => x.operation === 'Publish a show' && x.about?.id === p.about?.id);
            expect(published && published.step < p.step, `print ${p.step} before its show's publication`).toBe(true);
        }
        // no step lists a child its operation does not create: an opening creates the show alone
        for (const s of log.filter(x => x.operation === 'Open a show')) expect((s.created ?? []).map(r => r.$ref)).toEqual(['Show']);
    });

    it('makes an exact history in which every show is published as planned, with its categories', () => {
        const planned = toGeneration(generate(model, scenario), model, { createdAt: '2026-01-01T00:00:00Z' });
        const g = toGeneration(generate(model, scenario), model, { createdAt: '2026-01-01T00:00:00Z', exact: exactOption(model, scenario) });
        const count = (x: typeof g, op: string) => (x.log ?? []).filter(s => s.operation === op && s.outcome === 'accepted').length;
        expect(count(g, 'Publish a show')).toBe(count(planned, 'Publish a show'));
        expect((g.log ?? []).filter(s => s.outcome === 'rejected').map(s => `${s.step} ${s.operation}: ${s.rejection?.kind}`).slice(0, 3)).toEqual([]);
        const kids = (x: typeof g) => (x.individuals ?? []).flatMap(s => ((s as Record<string, unknown>).categories as unknown[] | undefined) ?? []).length;
        expect(kids(g)).toBe(kids(planned));
        // a category's date, read back from the plan, is drawn again where it would not be past at its definition
        for (const s of (g.log ?? []).filter(x => x.operation === 'Define a category')) expect(String(s.command?.arguments?.since) < s.at.slice(0, 10), `${s.step} ${String(s.command?.arguments?.since)} at ${s.at}`).toBe(true);
        expect(reexecute(model, g).messages ?? []).toEqual([]);
        const errors = (validateGeneration(g) as { severity: string; code?: string; message: string }[]).filter(x => x.severity === 'error');
        expect(errors.slice(0, 3).map(x => `${x.code ?? ''} ${x.message}`)).toEqual([]);
    });
});

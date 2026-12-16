/**
 * Stubs a prompt answers (ROADMAP M16; docs/OPERATION_SEMANTICS.md R11.1, R11.5, R11.7, R11.9): a service operation
 * without a body answered by a language model, the interpreter staying synchronous. The models are the conformance
 * suite's, in parsed form: orders, whose NotificationService.notifyCustomer returns nothing, and reviewing, whose
 * Reviewer returns an enum, a text, a value of one text and a number. The model is the test's own function.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DomainModel } from '../src/domain/model.js';
import type { Generation } from '../src/emit/generation.js';
import type { InferenceRequest, Inferrer } from '../src/infer/index.js';
import { applyCommand, applyCommandAnswered, applyCommandInferring, reexecute, replay, report, runUntilInferring, StubSuspend, type RunEnv } from '../src/interpreter/index.js';
import { createTwin } from '../src/twin/index.js';

const root = resolve(import.meta.dirname, '..');
const suite = JSON.parse(readFileSync(resolve(root, 'conformance/operation-semantics.conformance.json'), 'utf8')) as { models: Record<string, { parsed: DomainModel }>; fixtures: Record<string, { individuals: unknown[] }>; cases: { id: string; given: { add: unknown[]; fixture: string } }[] };
const CLOCK = '2026-03-02T09:00:00Z';
const world = (model: string, individuals: unknown[]): Generation =>
    ({ $schema: 'https://specy.ai/schemas/generation/1.json', name: 'inferred', kind: 'story', synthetic: true, createdAt: CLOCK, model: { id: model, digest: 'test' }, recipe: { tool: 'test', version: '1', seed: '7', asOf: CLOCK }, individuals: structuredClone(individuals) }) as unknown as Generation;
const counting = (answer: (r: InferenceRequest) => string | null) => {
    const asked: InferenceRequest[] = [];
    const inferrer: Inferrer = requests => (asked.push(...requests), requests.map(answer));
    return { asked, inferrer };
};

describe('a prompt for a service that returns nothing (orders, NotificationService.notifyCustomer)', () => {
    const orders = suite.models.orders.parsed;
    const refund = suite.cases.find(c => c.id.startsWith('11.26'))!;
    const given = () => world('orders', [...suite.fixtures[refund.given.fixture].individuals, ...refund.given.add]);
    const NOTIFY = 'NotificationService.notifyCustomer';
    const file = 'orders.stubs/NotificationService.notifyCustomer.prompt.md';
    const env: RunEnv = { clock: CLOCK, stem: 'orders', stubSources: [{ file, source: 'Write the message sent to customer {customerId}: {message}\n' }] };
    const invocation = { command: 'NotifyPaymentRefund', arguments: { paymentId: '00000000-0000-4000-8000-0000000000b5' } };
    const customer = '00000000-0000-4000-8000-0000000000c1';

    it('is answered by the host\'s model: the call records the text, the generation lists the stub as inferred', async () => {
        const model = counting(() => 'Your refund is on its way.');
        const r = await applyCommandInferring(orders, given(), invocation, env, { inferrer: model.inferrer, model: 'test' });
        expect(model.asked.map(q => [q.field, q.prompt, q.values, q.attempt])).toEqual([[NOTIFY, `Write the message sent to customer ${customer}: Your refund has been processed`, { customerId: customer, message: 'Your refund has been processed' }, 1]]);
        const step = r.generation.log!.at(-1)!;
        expect(step.outcome).toBe('accepted');
        expect(step.calls).toEqual([{ target: NOTIFY, arguments: { customerId: customer, message: 'Your refund has been processed' }, result: 'Your refund is on its way.', stub: NOTIFY, stubSha256: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
        expect(r.generation.stubs).toEqual([{ operation: NOTIFY, file, sha256: (step.calls![0] as { stubSha256: string }).stubSha256, author: 'inferred' }]);
    });

    it('is re-executed and replayed step for step with no inferrer, no prompt and no host', async () => {
        const r = await applyCommandInferring(orders, given(), invocation, env, { inferrer: () => ['Your refund is on its way.'] });
        const bare: RunEnv = { clock: CLOCK };
        const again = reexecute(orders, r.generation, bare);
        expect(again.messages).toEqual([]);
        expect(JSON.stringify(again.generation.log)).toBe(JSON.stringify(r.generation.log));
        expect(JSON.stringify(again.generation.individuals)).toBe(JSON.stringify(r.generation.individuals));
        expect(replay(orders, r.generation, bare).messages).toEqual([]);
        // with the prompt in the folder and a model at hand, the record still answers: nobody is asked
        const model = counting(() => 'another wording');
        const with_ = await runUntilInferring(orders, reexecute(orders, r.generation, env).generation, { until: CLOCK }, env, { inferrer: model.inferrer });
        expect(model.asked).toEqual([]);
        expect(JSON.stringify(with_.generation.log)).toBe(JSON.stringify(r.generation.log));
        // a record someone changed is a divergence like any other
        const edited = structuredClone(r.generation);
        (edited.log![0].calls![0] as { arguments: Record<string, unknown> }).arguments.message = 'Another message';
        expect(reexecute(orders, edited, bare).messages.map(m => m.code)).toContain('OPS-R04');
    });

    it('does not act without a model: the default stub answers, and the prompt is no unused file', () => {
        const r = applyCommand(orders, given(), invocation, env);
        expect(r.generation.log!.at(-1)!.calls).toEqual([{ target: NOTIFY, arguments: { customerId: customer, message: 'Your refund has been processed' }, stub: NOTIFY }]);
        expect(r.generation.stubs).toEqual([{ operation: NOTIFY, author: 'default' }]);
        expect(report(orders, { ...env, generation: given() }).filter(e => e.element.startsWith('stub file'))).toEqual([]);
        // the step the default answered keeps it when a model comes: the next step is the prompt's
        const next = applyCommandAnswered(orders, r.generation, invocation, env, () => 'Hello again');
        expect(next.generation.log!.map(s => (s.calls![0] as { result?: unknown }).result)).toEqual([undefined, 'Hello again']);
        expect((next.generation.stubs as { author: string }[]).map(s => s.author)).toEqual(['default', 'inferred']);
        expect(reexecute(orders, next.generation, { clock: CLOCK }).messages).toEqual([]);
    });

    it('rejects the step when the model writes nothing twice, and lets another host\'s suspension through', async () => {
        const mute = counting(() => '');
        const r = await applyCommandInferring(orders, given(), invocation, env, { inferrer: mute.inferrer });
        expect(mute.asked.map(q => q.attempt)).toEqual([1, 2]);
        const step = r.generation.log!.at(-1)!;
        expect([step.outcome, step.rejection?.kind]).toEqual(['rejected', 'stub-error']);
        expect(step.rejection?.reason).toMatch(/the model that answers NotificationService\.notifyCustomer wrote nothing that stands \(an empty text\)/);
        expect(step.calls).toMatchObject([{ target: NOTIFY, stub: NOTIFY }]);
        expect(step.calls![0]).not.toHaveProperty('result');
        // a page's own host may suspend for its own reasons: that is not a request for a model, and is not swallowed
        const page = { has: () => true, call: () => { throw new StubSuspend('the worker has not answered'); } };
        await expect(applyCommandInferring(orders, given(), invocation, { clock: CLOCK, stubs: page }, { inferrer: () => ['x'] })).rejects.toBeInstanceOf(StubSuspend);
    });
});

describe('what a prompt answers (reviewing)', () => {
    const reviewing = suite.models.reviewing.parsed;
    const D1 = '00000000-0000-4000-8000-0000000000d1';
    const dossier = () => world('reviewing', [{ $entity: 'Dossier', $id: D1, subject: 'Subject A', verdict: null, wording: null, note: null, weight: 0 }]);
    const prompts = (...names: string[]) => names.map(n => ({ file: `reviewing.stubs/Reviewer.${n}.prompt.md`, source: `About {subject}: ${n}?\n` }));
    const env: RunEnv = { clock: CLOCK, stem: 'reviewing', stubSources: prompts('verdict', 'wording', 'note', 'weight') };
    const slots = (g: Generation) => (g.individuals as Record<string, unknown>[])[0];

    it('one value of an enum, asked again once when the text is none of them', async () => {
        const model = counting(q => (q.attempt === 1 ? 'Probably fine.' : 'cleared'));
        const r = await applyCommandInferring(reviewing, dossier(), { command: 'JudgeDossier', arguments: { dossierId: D1 } }, env, { inferrer: model.inferrer });
        expect(model.asked.map(q => [q.attempt, (q as { oneOf?: string[] }).oneOf, q.refused, q.previous])).toEqual([[1, ['cleared', 'flagged'], undefined, undefined], [2, ['cleared', 'flagged'], 'not matching pattern(cleared|flagged)', 'Probably fine.']]);
        expect(slots(r.generation).verdict).toBe('cleared');
        expect(r.generation.log![0].calls).toMatchObject([{ target: 'Reviewer.verdict', result: 'cleared' }]);
        const stubborn = await applyCommandInferring(reviewing, dossier(), { command: 'JudgeDossier', arguments: { dossierId: D1 } }, env, { inferrer: () => ['who knows'] });
        expect(stubborn.generation.log![0]).toMatchObject({ outcome: 'rejected', rejection: { kind: 'stub-error' } });
        expect(slots(stubborn.generation).verdict).toBeNull();
    });

    it('a text, and a value of one text written under its member; several prompts in one step, each asked once', async () => {
        const model = counting(q => `${q.field.split('.')[1]} of ${String(q.values.subject)}`);
        const r = await applyCommandInferring(reviewing, dossier(), { command: 'WordDossier', arguments: { dossierId: D1 } }, env, { inferrer: model.inferrer });
        expect(model.asked.map(q => q.field)).toEqual(['Reviewer.wording', 'Reviewer.note']);
        expect(slots(r.generation)).toMatchObject({ wording: 'wording of Subject A', note: { text: 'note of Subject A' } });
        expect(r.generation.log![0].calls).toMatchObject([{ target: 'Reviewer.wording', result: 'wording of Subject A' }, { target: 'Reviewer.note', result: { text: 'note of Subject A' } }]);
        expect(reexecute(reviewing, r.generation, { clock: CLOCK }).messages).toEqual([]);
    });

    it('nothing else: a prompt for a number is reported and not used', async () => {
        const model = counting(() => '12');
        const r = await applyCommandInferring(reviewing, dossier(), { command: 'WeighDossier', arguments: { dossierId: D1 } }, env, { inferrer: model.inferrer });
        expect(model.asked).toEqual([]);
        expect(r.generation.stubs).toEqual([{ operation: 'Reviewer.weight', author: 'default' }]);
        expect(typeof slots(r.generation).weight).toBe('number');
        const unused = report(reviewing, { ...env, generation: dossier() }).filter(e => e.element.startsWith('stub file'));
        expect(unused.map(e => [e.element, e.codes])).toEqual([['stub file reviewing.stubs/Reviewer.weight.prompt.md', ['OPS-W15']]]);
    });
});

describe('a twin whose service is answered by a prompt', () => {
    const fixture = <T>(f: string) => JSON.parse(readFileSync(resolve(root, 'test/fixtures/roster', f), 'utf8')) as T;
    const roster = fixture<DomainModel>('roster.domain.json');
    // the number of a pass is a Code, a value of one text: a prompt may write it
    const env: RunEnv = { stem: 'roster', stubSources: [{ file: 'roster.stubs/Numbers.next.prompt.md', source: 'A short code for a pass of the course {course.value}.\n' }] };
    const school = (inferences?: Parameters<typeof createTwin>[1]['inferences']) => createTwin(roster, { twin: fixture('roster.twin.json'), openapi: fixture('roster.openapi.json'), world: 'empty', seed: 7, asOf: '2026-12-01T09:00:00Z', env, ...(inferences ? { inferences } : {}) });
    const call = async (twin: ReturnType<typeof school>, method: string, path: string, body?: unknown) => {
        const r = await twin.fetch(`https://school.example${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
        const text = await r.text();
        return { status: r.status, data: text ? (JSON.parse(text) as { data?: unknown }).data : undefined };
    };
    const seated = async (twin: ReturnType<typeof school>) => {
        await call(twin, 'POST', '/api/members', { code: 'ada', mail: 'ada@example.com' });
        await call(twin, 'POST', '/api/courses', { code: 'ddd', title: 'Modelling' });
        await call(twin, 'PUT', '/api/courses/ddd/seats/ada');
    };

    it('asks the model while the request waits, and leaves a generation that re-executes without one', async () => {
        let n = 0;
        const model = counting(() => `pass-${++n}`);
        const twin = school({ policy: 'live', inferrer: model.inferrer });
        await seated(twin);
        const issued = await call(twin, 'POST', '/api/courses/ddd/passes');
        expect(issued.status).toBe(201);
        expect((issued.data as { number: string }[]).map(p => p.number)).toEqual(['pass-1']);
        expect(model.asked.map(q => q.field)).toEqual(['Numbers.next']);
        expect((await call(twin, 'POST', '/api/passes/pass-1/use')).status).toBe(200);
        const left = await twin.snapshot();
        expect((left.stubs as { operation: string; author: string }[]).filter(s => s.operation === 'Numbers.next').map(s => s.author)).toEqual(['inferred']);
        expect(reexecute(roster, left, { stem: 'roster' }).messages).toEqual([]);
    });

    it('answers with the default stub when it has no model', async () => {
        const twin = school();
        await seated(twin);
        expect((await call(twin, 'POST', '/api/courses/ddd/passes')).status).toBeLessThan(500);
        expect(((await twin.snapshot()).stubs as { operation: string; author: string }[]).filter(s => s.operation === 'Numbers.next').map(s => s.author)).toEqual(['default']);
    });
});

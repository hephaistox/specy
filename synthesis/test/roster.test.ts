/**
 * What a model whose identities are value types asks of the interpreter (found on a model of that kind, 2026-12-02):
 * an identity value resolves its instance whatever its type (R2.7), a finder compares values (R3.9), an optional
 * argument left out reads as null (R2.4), a rule calls a stub through its port (R3.9), an instance a service creates
 * enters its machine (R3.5, R4.3), an operation stub takes a child out of its aggregate (§11), and the history a
 * generator plans names every instance by a text its identity's pattern accepts.
 * The model is test/fixtures/roster/roster.domain, parsed into roster.domain.json.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { applyCommand, exactDataset, type RunEnv } from '../src/interpreter/index.js';
import { generate } from '../src/engine/generate.js';
import { starterScenario } from '../src/scenario/starter.js';
import type { DomainModel } from '../src/domain/model.js';
import type { Generation } from '../src/emit/generation.js';

const root = resolve(import.meta.dirname, '..');
const model = JSON.parse(readFileSync(resolve(root, 'test/fixtures/roster/roster.domain.json'), 'utf8')) as DomainModel;
const AGENT = '// written by an agent (specy:domain-stubs)\n';
const dirs: string[] = [];
afterAll(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })));

type Ind = Record<string, unknown> & { $entity: string; $id: unknown };
type Step = { outcome: string; rejection?: { kind: string; precondition?: string; unknown?: boolean }; calls?: { target: string; result?: unknown }[]; removed?: unknown[] };
const code = (value: string) => ({ value });
const mail = (value: string) => ({ value });

/** An empty school, and a folder that holds the model's stubs. */
function school(stubs: Record<string, string> = {}): { g: Generation; env: RunEnv } {
    const dir = mkdtempSync(join(tmpdir(), 'roster-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'roster.stubs'));
    for (const [name, source] of Object.entries(stubs)) writeFileSync(join(dir, 'roster.stubs', name), source);
    const g = {
        $schema: 'https://specy.ai/schemas/generation/1.json',
        name: 'roster',
        kind: 'story',
        synthetic: true,
        createdAt: '2026-03-02T09:00:00Z',
        model: { file: 'roster.domain', digest: 'test' },
        recipe: { tool: 'test', version: '1', seed: '11', asOf: '2026-03-02T09:00:00Z' },
        individuals: [],
    } as unknown as Generation;
    return { g, env: { dir } };
}

/** Apply the commands in order; the generation after them and the step of each. */
function play(start: { g: Generation; env: RunEnv }, commands: [string, Record<string, unknown>][]): { g: Generation; steps: Step[] } {
    let g = start.g;
    const steps: Step[] = [];
    for (const [command, args] of commands) {
        g = applyCommand(model, g, { command, arguments: args }, start.env).generation;
        steps.push((g.log as unknown as Step[])[g.log!.length - 1]);
    }
    return { g, steps };
}
const all = (g: Generation, entity: string) => (g.individuals as unknown as Ind[]).filter(i => i.$entity === entity);
const refusal = (s: Step) => (s.outcome === 'accepted' ? 'accepted' : (s.rejection?.precondition ?? s.rejection?.kind));

describe('an identity typed by a value type', () => {
    it('resolves its instance from the value a command gives (R2.7)', () => {
        const { g, steps } = play(school(), [
            ['OpenCourse', { code: code('ddd'), title: 'Modelling' }],
            ['RenameCourse', { code: code('ddd'), title: 'Modelling, again' }],
            ['RenameCourse', { code: code('nope'), title: 'x' }],
        ]);
        expect(steps.map(refusal)).toEqual(['accepted', 'accepted', 'not-found']);
        expect(all(g, 'Course').map(c => c.title)).toEqual(['Modelling, again']);
    });

    it('is compared by a finder as a value: two different mails are two mails (R3.9)', () => {
        const { g, steps } = play(school(), [
            ['JoinSchool', { code: code('ada'), mail: mail('ada@example.com') }],
            ['JoinSchool', { code: code('bob'), mail: mail('bob@example.com') }],
            ['JoinSchool', { code: code('eve'), mail: mail('ada@example.com') }],
            ['JoinSchool', { code: code('ada'), mail: mail('other@example.com') }],
        ]);
        expect(steps.map(refusal)).toEqual(['accepted', 'accepted', 'mailIsFree', 'codeIsFree']);
        expect(all(g, 'Member')).toHaveLength(2);
    });
});

describe('an optional argument left out', () => {
    it('reads as null: a rule on it is decided, and `?:` falls back (R2.4, R3.4)', () => {
        const { g, steps } = play(school(), [
            ['JoinSchool', { code: code('ada'), mail: mail('ada@example.com') }],
            ['JoinSchool', { code: code('bob'), mail: mail('bob@example.com'), nickname: 'far too long a nickname' }],
            ['OpenCourse', { code: code('ddd'), title: 'Modelling' }],
            ['RenameCourse', { code: code('ddd') }],
        ]);
        expect(steps.map(refusal)).toEqual(['accepted', 'nicknameIsShort', 'accepted', 'accepted']);
        expect(steps[1].rejection?.unknown).toBe(false);
        expect(all(g, 'Member')[0].nickname).toBeNull();
        expect(all(g, 'Course')[0].title).toBe('Modelling');
    });
});

describe('a service that creates one instance a seat', () => {
    const seated: [string, Record<string, unknown>][] = [
        ['JoinSchool', { code: code('ada'), mail: mail('ada@example.com') }],
        ['JoinSchool', { code: code('bob'), mail: mail('bob@example.com') }],
        ['OpenCourse', { code: code('ddd'), title: 'Modelling' }],
        ['TakeSeat', { code: code('ddd'), member: code('ada') }],
        ['TakeSeat', { code: code('ddd'), member: code('bob') }],
        ['IssuePasses', { code: code('ddd') }],
    ];

    // the port's stub: a code no pass has yet
    const next = `${AGENT}// roster.stubs/Numbers.next.ts
// Stands in for Numbers.next(): a code drawn from the step's random source.
const next = (_args: unknown, ctx: { random: { int(min: number, max: number): number } }) => ({ value: 'p-' + ctx.random.int(0, 999999) });
export default next;
`;

    it('names each by what the port returns, a stub answering the call (R3.9)', () => {
        const { g, steps } = play(school({ 'Numbers.next.ts': next }), seated);
        const issue = steps[5];
        expect(refusal(issue)).toBe('accepted');
        const minted = (issue.calls ?? []).filter(c => c.target === 'Numbers.next').map(c => c.result);
        expect(minted).toHaveLength(2);
        expect(all(g, 'Pass').map(p => p.$id)).toEqual(minted);
        expect(new Set(minted.map(m => JSON.stringify(m))).size).toBe(2);
        expect(all(g, 'Pass').map(p => p.member)).toEqual([code('ada'), code('bob')]);
    });

    it('puts each in its machine by the start transition that names the operation (R3.5, R4.3)', () => {
        const start = school({ 'Numbers.next.ts': next });
        const first = play(start, seated);
        const passes = all(first.g, 'Pass');
        expect(passes.map(p => (p.$state as Record<string, string>).PassState)).toEqual(['issued', 'issued']);
        const { g, steps } = play({ g: first.g, env: start.env }, [
            ['UsePass', { number: passes[0].$id }],
            ['UsePass', { number: passes[0].$id }],
        ]);
        expect(steps.map(refusal)).toEqual(['accepted', 'not-in-state']);
        expect(all(g, 'Pass').map(p => (p.$state as Record<string, string>).PassState)).toEqual(['used', 'issued']);
    });
});

describe("an operation stub that returns an aggregate's children", () => {
    const giveBack = `${AGENT}// roster.stubs/Course.GiveSeatBack.ts
// Stands in for the effects of Course's "Give a seat back": the course's seats without the member's.
const giveSeatBack = (input: { command: { member: { value: string } }; target: { $id: unknown; seats?: { $id: { value: string } }[] } | null }) => {
    const course = input.target;
    if (!course) return {};
    return {
        sets: [{ target: { $ref: 'Course', id: course.$id }, slots: { seats: (course.seats ?? []).filter(s => s.$id.value !== input.command.member.value) } }],
        emits: [{ event: 'SeatGivenBack', payload: { code: course.$id } }],
    };
};
export default giveSeatBack;
`;

    it('keeps those and takes the others out, in that aggregate alone (§11)', () => {
        const { g, steps } = play(school({ 'Course.GiveSeatBack.ts': giveBack }), [
            ['JoinSchool', { code: code('ada'), mail: mail('ada@example.com') }],
            ['JoinSchool', { code: code('bob'), mail: mail('bob@example.com') }],
            ['OpenCourse', { code: code('ddd'), title: 'Modelling' }],
            ['OpenCourse', { code: code('tdd'), title: 'Testing' }],
            ['TakeSeat', { code: code('ddd'), member: code('ada') }],
            ['TakeSeat', { code: code('ddd'), member: code('bob') }],
            ['TakeSeat', { code: code('tdd'), member: code('ada') }],
            ['GiveSeatBack', { code: code('ddd'), member: code('ada') }],
            ['GiveSeatBack', { code: code('ddd'), member: code('ada') }],
        ]);
        expect(steps.map(refusal)).toEqual(['accepted', 'accepted', 'accepted', 'accepted', 'accepted', 'accepted', 'accepted', 'accepted', 'seated']);
        const seats = Object.fromEntries(all(g, 'Course').map(c => [(c.$id as { value: string }).value, (c.seats as Ind[]).map(s => (s.$id as { value: string }).value)]));
        expect(seats).toEqual({ ddd: ['bob'], tdd: ['ada'] });
        // the seats kept are still the seats themselves, not references to them
        expect((all(g, 'Course')[0].seats as Ind[])[0].$entity).toBe('Seat');
        expect(steps[7].removed).toHaveLength(1);
    });
});

describe('a history the generator plans for identities typed by a value', () => {
    it('names each instance by a text the pattern accepts, and the commands that create them are accepted (R2.4)', () => {
        const scenario = starterScenario(model, { until: new Date(Date.UTC(2025, 6, 1)) });
        const { generation } = exactDataset(model, scenario, generate(model, scenario), { createdAt: '2026-01-01T00:00:00Z' });
        const steps = generation.log as unknown as (Step & { operation?: string })[];
        const opened = steps.filter(s => s.operation === 'Open a course');
        expect(opened.length).toBeGreaterThan(0);
        expect(opened.map(refusal).filter(r => r !== 'accepted')).toEqual([]);
        const courses = all(generation, 'Course');
        expect(courses.length).toBe(opened.length);
        for (const c of courses) expect((c.$id as { value: string }).value).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
        expect(new Set(courses.map(c => (c.$id as { value: string }).value)).size).toBe(courses.length);
        // no step is refused for the shape of an identity
        expect(steps.filter(s => s.rejection?.kind === 'malformed')).toEqual([]);
    });

    it('reads the text of an identity as the value it stands for, in a field that designates nothing', () => {
        const { g, steps } = play(school(), [['OpenCourse', { code: 'ddd', title: 'Modelling' }]]);
        expect(steps.map(refusal)).toEqual(['accepted']);
        expect(all(g, 'Course')[0].$id).toEqual(code('ddd'));
    });
});

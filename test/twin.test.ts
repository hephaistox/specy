/**
 * The twin (ROADMAP, M14): a model served as its API. The model is test/fixtures/roster/roster.domain, the routes
 * those of roster.openapi.json, bound by roster.twin.json. Every request goes through `fetch`, on the Fetch API's
 * types; nothing listens on a port except where a test says so.
 */
import { describe, it, expect, afterAll } from 'vitest';
import Ajv2020 from 'ajv/dist/2020.js';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DomainIndex } from '../src/domain/index.js';
import type { DomainModel } from '../src/domain/model.js';
import type { InferenceRequest, Inferrer } from '../src/infer/index.js';
import { starterScenario } from '../src/scenario/starter.js';
import type { Generation, GenerationStep } from '../src/emit/generation.js';
import { reexecute, replay, type RunEnv } from '../src/interpreter/index.js';
import { fileStore, loadTwinFiles, serveTwin } from '../src/node/twin.js';
import { bindTwin, checkTwin, createTwin, emptyWorld, matchRoute, parseTwin, readOpenApi, summarizeTwin, TWIN_CODES, TWIN_SCHEMA_ID, TwinFormatError, type Twin, type TwinDocument, type TwinOptions, type TwinSession } from '../src/twin/index.js';

const root = resolve(import.meta.dirname, '..');
const fixtures = resolve(root, 'test/fixtures/roster');
const read = <T>(file: string) => JSON.parse(readFileSync(resolve(fixtures, file), 'utf8')) as T;
const model = read<DomainModel>('roster.domain.json');
const openapi = read<Record<string, unknown>>('roster.openapi.json');
const document = read<TwinDocument>('roster.twin.json');
const dirs: string[] = [];
afterAll(() => dirs.forEach(d => rmSync(d, { recursive: true, force: true })));

const AGENT = '// written by an agent (specy:domain-stubs)\n';
/** The stubs the host gives when it creates the twin: a code for each pass, and a seat taken out of its course. */
const stubSources = [
    {
        file: 'roster.stubs/Numbers.next.ts',
        source: `${AGENT}const next = (_args: unknown, ctx: { random: { int(min: number, max: number): number } }) => ({ value: 'p-' + ctx.random.int(0, 999999) });\nexport default next;\n`,
    },
    {
        file: 'roster.stubs/Course.GiveSeatBack.ts',
        source: `${AGENT}const giveSeatBack = (input: { command: { member: { value: string } }; target: { $id: unknown; seats?: { $id: { value: string } }[] } | null }) => {
    const course = input.target;
    if (!course) return {};
    return {
        sets: [{ target: { $ref: 'Course', id: course.$id }, slots: { seats: (course.seats ?? []).filter(s => s.$id.value !== input.command.member.value) } }],
        emits: [{ event: 'SeatGivenBack', payload: { code: course.$id } }],
    };
};
export default giveSeatBack;
`,
    },
];
const env: RunEnv = { stubSources, stem: 'roster' };
const AS_OF = '2026-12-01T09:00:00Z';
const school = (options: Partial<TwinOptions> = {}): Twin => createTwin(model, { twin: document, openapi, world: 'empty', seed: 7, asOf: AS_OF, env, ...options });

interface Answer {
    status: number;
    /** The whole body, parsed. */
    body: Record<string, unknown> | undefined;
    /** What the envelope holds. */
    data: unknown;
    code: string | undefined;
    message: string | undefined;
    headers: Headers;
}
async function call(twin: Pick<TwinSession, 'fetch'>, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
    const r = await twin.fetch(`https://school.example${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : undefined;
    const error = parsed?.error as { code?: string; message?: string } | undefined;
    return { status: r.status, body: parsed, data: parsed?.data, code: error?.code, message: error?.message, headers: r.headers };
}

/** Two members, a course with both seated: what most cases start from. */
async function seated(twin: Pick<TwinSession, 'fetch'>): Promise<void> {
    await call(twin, 'POST', '/api/members', { code: 'ada', mail: 'ada@example.com', nickname: 'Ada' });
    await call(twin, 'POST', '/api/members', { code: 'bob', mail: 'bob@example.com' });
    await call(twin, 'POST', '/api/courses', { code: 'ddd', title: 'Modelling' });
    await call(twin, 'PUT', '/api/courses/ddd/seats/ada');
    await call(twin, 'PUT', '/api/courses/ddd/seats/bob');
}

describe('a route bound to a command', () => {
    it('applies it and answers with the instance the step is about, under the declared status', async () => {
        const twin = school();
        const joined = await call(twin, 'POST', '/api/members', { code: 'ada', mail: 'ada@example.com', nickname: 'Ada' });
        expect(joined.status).toBe(201);
        // a value of one member is written as that member, and read back as the value
        expect(joined.data).toEqual({ code: 'ada', mail: 'ada@example.com', nickname: 'Ada' });
        expect(joined.headers.get('location')).toBe('/api/members/ada');
        expect(joined.headers.get('x-twin-step')).toBe('1');
        const step = (await twin.snapshot()).log![0];
        expect(step.command?.arguments).toMatchObject({ code: { value: 'ada' }, mail: { value: 'ada@example.com' }, nickname: 'Ada' });
        expect(step.origin).toBe('invocation');
        expect(step.at).toBe(AS_OF);
    });

    it('takes each argument under its own name from the path, the body or the query, and mints the command identity', async () => {
        const twin = school();
        await seated(twin);
        const log = (await twin.snapshot()).log!;
        // TakeSeat: `code` and `member` are path parameters; `id`, the command's own identity, is given by nobody
        const take = log[3].command!.arguments as Record<string, unknown>;
        expect(take.code).toEqual({ value: 'ddd' });
        expect(take.member).toEqual({ value: 'ada' });
        expect(String(take.id)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-/);
        expect(log.every(s => s.outcome === 'accepted')).toBe(true);
    });

    it('writes an instance through its resource: a path through a list, members of each child, the state a machine is in', async () => {
        const twin = school();
        await seated(twin);
        const course = await call(twin, 'GET', '/api/courses/ddd');
        expect(course.data).toEqual({ code: 'ddd', title: 'Modelling', seats: [{ member: 'ada' }, { member: 'bob' }], taken: ['ada', 'bob'] });
        const issued = await call(twin, 'POST', '/api/courses/ddd/passes');
        expect(issued.status).toBe(201);
        // `returns` states a list; PassState has no state field: its state is the log's (R1.4)
        const passes = issued.data as { number: string; course: string; member: string; state: string }[];
        expect(passes.map(p => [p.course, p.member, p.state])).toEqual([['ddd', 'ada', 'issued'], ['ddd', 'bob', 'issued']]);
        expect(passes.every(p => /^p-\d+$/.test(p.number))).toBe(true);
        const used = await call(twin, 'POST', `/api/passes/${passes[0].number}/use`);
        expect(used.data).toMatchObject({ number: passes[0].number, state: 'used' });
    });

    it('answers a status the binding states, and nothing under 204', async () => {
        const twin = school();
        await seated(twin);
        const back = await call(twin, 'DELETE', '/api/courses/ddd/seats/ada');
        expect([back.status, back.body]).toEqual([204, undefined]);
        expect(((await call(twin, 'GET', '/api/courses/ddd')).data as { taken: string[] }).taken).toEqual(['bob']);
    });
});

describe('a refusal', () => {
    it('is the model\'s own: the status of its kind or of its code, the code of its rule, the reason it gives', async () => {
        const twin = school();
        await seated(twin);
        // a precondition: 422 by its kind in this document, 409 when the code matches `statuses`
        const taken = await call(twin, 'POST', '/api/members', { code: 'ada', mail: 'other@example.com' });
        expect([taken.status, taken.code, taken.message]).toEqual([409, 'CODE_IS_FREE', 'The code is taken']);
        // a code the document states for the rule, for every operation
        const long = await call(twin, 'POST', '/api/members', { code: 'cyd', mail: 'cyd@example.com', nickname: 'Cydalise the third' });
        expect([long.status, long.code]).toEqual([422, 'NICKNAME_TOO_LONG']);
        // a code and a status the binding states for a rule of its operation
        const nobody = await call(twin, 'PUT', '/api/courses/ddd/seats/zed');
        expect([nobody.status, nobody.code, nobody.message]).toEqual([404, 'MEMBER_NOT_FOUND', 'No such member']);
        // not-found: the instance `resolves` names
        const nowhere = await call(twin, 'PATCH', '/api/courses/xyz', { title: 'x' });
        expect([nowhere.status, nowhere.code]).toEqual([404, 'COURSE_NOT_FOUND']);
    });

    it('answers 400 for an argument the model does not take: missing, of another type, or breaking its value type', async () => {
        const twin = school();
        const missing = await call(twin, 'POST', '/api/members', { code: 'ada' });
        expect([missing.status, missing.code, missing.message]).toEqual([400, 'MALFORMED', 'JoinSchool.mail is required']);
        const pattern = await call(twin, 'POST', '/api/members', { code: 'Not A Code', mail: 'x@example.com' });
        expect(pattern.status).toBe(400);
        expect(pattern.message).toContain('Code.value breaks pattern');
        const text = await twin.fetch('https://school.example/api/members', { method: 'POST', body: '{ not json' });
        expect(text.status).toBe(400);
        expect(((await text.json()) as { error: { code: string } }).error.code).toBe('MALFORMED');
        // nothing was created, and each refusal is a step of the log
        expect((await call(twin, 'GET', '/api/members')).data).toEqual([]);
        expect((await twin.snapshot()).log!.map(s => s.outcome)).toEqual(['rejected', 'rejected']);
    });

    it('by a state machine carries the code and the status the document gives its kind', async () => {
        const twin = school();
        await seated(twin);
        const [pass] = (await call(twin, 'POST', '/api/courses/ddd/passes')).data as { number: string }[];
        await call(twin, 'POST', `/api/passes/${pass.number}/use`);
        const twice = await call(twin, 'POST', `/api/passes/${pass.number}/use`);
        expect([twice.status, twice.code]).toEqual([409, 'NOT_POSSIBLE_NOW']);
        expect(twice.message).toContain('Use a pass is not possible from used');
    });

    it('stated with a success status answers as an accepted step does: nothing to do', async () => {
        const twin = school();
        await seated(twin);
        // `seated` fails for a member who holds no seat; the binding says 204
        const back = await call(twin, 'DELETE', '/api/courses/ddd/seats/zed');
        expect(back.status).toBe(204);
        expect((await twin.snapshot()).log!.at(-1)!.outcome).toBe('rejected');
    });
});

describe('a route bound to a read or a list', () => {
    it('reads one instance, 404 with the entity\'s code when there is none', async () => {
        const twin = school();
        await seated(twin);
        expect((await call(twin, 'GET', '/api/members/bob')).data).toEqual({ code: 'bob', mail: 'bob@example.com', nickname: null });
        const none = await call(twin, 'GET', '/api/members/zed');
        expect([none.status, none.code, none.message]).toEqual([404, 'MEMBER_NOT_FOUND', 'No Member with identity zed']);
        // a read appends no step
        expect((await twin.snapshot()).log!.length).toBe(5);
    });

    it('lists with the filters the request gives, the order and the limit the binding states', async () => {
        const twin = school();
        await seated(twin);
        await call(twin, 'POST', '/api/members', { code: 'abe', mail: 'abe@example.com' });
        await call(twin, 'POST', '/api/courses', { code: 'tdd', title: 'Testing' });
        const codes = async (path: string) => ((await call(twin, 'GET', path)).data as { code: string }[]).map(m => m.code);
        expect(await codes('/api/members')).toEqual(['abe', 'ada', 'bob']);
        expect(await codes('/api/members?mail=bob@example.com')).toEqual(['bob']);
        expect(await codes('/api/members?mail=nobody@example.com')).toEqual([]);
        expect(await codes('/api/members?limit=2')).toEqual(['abe', 'ada']);
        // `-title`: descending
        expect(await codes('/api/courses')).toEqual(['tdd', 'ddd']);
    });

    it('lists the children an instance holds, and the instances a path parameter filters', async () => {
        const twin = school();
        await seated(twin);
        expect((await call(twin, 'GET', '/api/courses/ddd/seats')).data).toEqual([{ member: 'ada' }, { member: 'bob' }]);
        expect((await call(twin, 'GET', '/api/courses/xyz/seats')).code).toBe('COURSE_NOT_FOUND');
        await call(twin, 'POST', '/api/courses', { code: 'tdd', title: 'Testing' });
        await call(twin, 'PUT', '/api/courses/tdd/seats/ada');
        await call(twin, 'POST', '/api/courses/ddd/passes');
        await call(twin, 'POST', '/api/courses/tdd/passes');
        const of = async (course: string) => ((await call(twin, 'GET', `/api/courses/${course}/passes`)).data as { member: string }[]).map(p => p.member);
        expect(await of('ddd')).toEqual(['ada', 'bob']);
        expect(await of('tdd')).toEqual(['ada']);
    });
});

describe('what the description or the document does not hold', () => {
    it('answers 404 for a path it does not declare, 405 with the methods it does, 501 for a route bound to nothing', async () => {
        const twin = school();
        const elsewhere = await call(twin, 'GET', '/other/members');
        expect([elsewhere.status, elsewhere.code]).toEqual([404, 'ROUTE_NOT_FOUND']);
        expect((await call(twin, 'GET', '/api/nothing')).status).toBe(404);
        const method = await call(twin, 'DELETE', '/api/members/ada');
        expect([method.status, method.headers.get('allow')]).toEqual([405, 'GET']);
        const unbound = await call(twin, 'GET', '/api/health');
        expect([unbound.status, unbound.code]).toEqual([501, 'NOT_BOUND']);
        expect(unbound.message).toBe('health is bound to nothing: not a matter of the model');
        // no control route unless the host opts in
        expect((await call(twin, 'GET', '/_twin/clock')).status).toBe(404);
    });

    it('matches a literal segment before a parameter', () => {
        const api = readOpenApi({ paths: { '/learners/{slug}': { get: { operationId: 'one' } }, '/learners/import': { get: { operationId: 'import' } } } });
        const hit = matchRoute(api.operations, 'GET', '/learners/import');
        expect(hit && 'operation' in hit && hit.operation.id).toBe('import');
        const other = matchRoute(api.operations, 'GET', '/learners/a%20b');
        expect(other && 'operation' in other && [other.operation.id, other.params.slug]).toEqual(['one', 'a b']);
    });
});

describe('sessions', () => {
    it('are forks of the seeded world that do not see each other', async () => {
        const twin = school();
        await call(twin, 'POST', '/api/members', { code: 'ada', mail: 'ada@example.com' }, { 'x-twin-session': 'alice' });
        await call(twin, 'POST', '/api/members', { code: 'bob', mail: 'bob@example.com' }, { 'x-twin-session': 'bob' });
        const seen = async (session?: string) => ((await call(twin, 'GET', '/api/members', undefined, session ? { 'x-twin-session': session } : {})).data as { code: string }[]).map(m => m.code);
        expect(await seen('alice')).toEqual(['ada']);
        expect(await seen('bob')).toEqual(['bob']);
        expect(await seen()).toEqual([]);
        // the same code is free in each
        expect((await call(twin, 'POST', '/api/members', { code: 'ada', mail: 'ada@example.com' }, { 'x-twin-session': 'bob' })).status).toBe(201);
    });

    it('fork from one another, reset to the seeded world, and are named by the header the host chooses', async () => {
        const twin = school({ sessionHeader: 'X-Tenant' });
        const alice = twin.session('alice');
        await seated(alice);
        const copy = await alice.fork('copy');
        await call(copy, 'POST', '/api/members', { code: 'cyd', mail: 'cyd@example.com' });
        expect((await alice.list('Member')).length).toBe(2);
        expect((await copy.list('Member')).length).toBe(3);
        expect(((await call(twin, 'GET', '/api/members', undefined, { 'x-tenant': 'copy' })).data as unknown[]).length).toBe(3);
        await copy.reset();
        expect((await copy.list('Member')).length).toBe(0);
    });

    it('start from a world the host gives: a generation, or the starter scenario', async () => {
        const first = school();
        await seated(first);
        const given = createTwin(model, { twin: document, openapi, generation: await first.snapshot(), env });
        expect(((await call(given, 'GET', '/api/members')).data as unknown[]).length).toBe(2);
        // no world named: the starter scenario's, generated once, the same for the same seed
        const starter = createTwin(model, { twin: document, openapi, seed: 3, asOf: AS_OF, env });
        const members = (await call(starter, 'GET', '/api/members')).data as { code: string }[];
        expect(members.length).toBeGreaterThan(0);
        expect(members.every(m => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(m.code))).toBe(true);
        const again = createTwin(model, { twin: document, openapi, seed: 3, asOf: AS_OF, env });
        expect(JSON.stringify(await again.snapshot())).toBe(JSON.stringify(await starter.snapshot()));
    });
});

describe('the same seed and the same requests', () => {
    const story = async (twin: Twin) => {
        await seated(twin);
        const [pass] = (await call(twin, 'POST', '/api/courses/ddd/passes')).data as { number: string }[];
        await call(twin, 'POST', `/api/passes/${pass.number}/use`);
        await call(twin, 'POST', '/api/members', { code: 'ada', mail: 'again@example.com' });
        await call(twin, 'DELETE', '/api/courses/ddd/seats/bob');
        return twin.snapshot();
    };

    it('give the same generation byte for byte; another seed mints other identities', async () => {
        const a = await story(school());
        const b = await story(school());
        expect(JSON.stringify(b)).toBe(JSON.stringify(a));
        const c = await story(school({ seed: 8 }));
        expect(JSON.stringify(c)).not.toBe(JSON.stringify(a));
        expect(c.log!.map(s => s.outcome)).toEqual(a.log!.map(s => s.outcome));
    });

    it('leave a log that replay and reexecute give back', async () => {
        const g = await story(school());
        const codes = (r: { messages?: { code: string; message?: string }[] }) => (r.messages ?? []).filter(m => m.code === 'OPS-R04').map(m => m.message);
        expect(codes(replay(model, g, env))).toEqual([]);
        // identities typed by a value: each instance is named by its identity's text in the states the timeline keeps
        expect(codes(reexecute(model, g, env))).toEqual([]);
    });
});

describe('the clock', () => {
    it('is manual by default: it moves when told, through the control routes the host opts into', async () => {
        const twin = school({ control: '/_twin' });
        await call(twin, 'POST', '/api/members', { code: 'ada', mail: 'ada@example.com' });
        expect((await call(twin, 'GET', '/_twin/clock')).body).toEqual({ clock: AS_OF });
        const moved = await call(twin, 'POST', '/_twin/clock', { by: 'P1DT2H' });
        expect(moved.body).toEqual({ clock: '2026-12-02T11:00:00Z', steps: 0 });
        await call(twin, 'POST', '/api/members', { code: 'bob', mail: 'bob@example.com' });
        expect((await twin.snapshot()).log!.map(s => s.at)).toEqual([AS_OF, '2026-12-02T11:00:00Z']);
        expect((await call(twin, 'POST', '/_twin/clock', { to: AS_OF })).status).toBe(400);
        expect((await call(twin, 'POST', '/_twin/clock', {})).status).toBe(400);
    });

    it('control routes give the snapshot, the tail of the log, what is due, and reset', async () => {
        const twin = school({ control: '/_twin' });
        await seated(twin);
        const snapshot = (await call(twin, 'GET', '/_twin/snapshot')).body as unknown as Generation;
        expect(snapshot.log!.length).toBe(5);
        const log = (await call(twin, 'GET', '/_twin/log?tail=2')).body as { steps: number; tail: GenerationStep[] };
        expect([log.steps, log.tail.map(s => s.step)]).toEqual([5, [4, 5]]);
        expect((await call(twin, 'GET', '/_twin/due')).body).toMatchObject({ clock: AS_OF, count: 0 });
        expect((await call(twin, 'POST', '/_twin/reset')).status).toBe(204);
        expect((await call(twin, 'GET', '/api/members')).data).toEqual([]);
        expect((await call(twin, 'GET', '/_twin/nothing')).status).toBe(404);
    });

    it('follows the host\'s instant when it is `wall`', async () => {
        let now = '2026-12-05T10:00:00Z';
        const twin = school({ clock: 'wall', now: () => now });
        await call(twin, 'POST', '/api/members', { code: 'ada', mail: 'ada@example.com' });
        now = '2026-12-05T10:00:30Z';
        await call(twin, 'POST', '/api/members', { code: 'bob', mail: 'bob@example.com' });
        expect((await twin.snapshot()).log!.map(s => s.at)).toEqual(['2026-12-05T10:00:00Z', '2026-12-05T10:00:30Z']);
        expect(await twin.clock()).toBe('2026-12-05T10:00:30Z');
    });
});

describe('beside fetch', () => {
    it('command, read, list and advance take and give what the generation holds', async () => {
        const twin = school();
        const joined = await twin.command('JoinSchool', { code: { value: 'ada' }, mail: { value: 'ada@example.com' } });
        expect(joined.accepted).toBe(true);
        const refused = await twin.command('JoinSchool', { code: { value: 'ada' }, mail: { value: 'x@example.com' } });
        expect([refused.accepted, refused.step?.rejection?.precondition]).toEqual([false, 'codeIsFree']);
        expect(await twin.read({ $ref: 'Member', id: { value: 'ada' } })).toMatchObject({ $entity: 'Member', mail: { value: 'ada@example.com' } });
        expect(await twin.read({ $ref: 'Member', id: { value: 'zed' } })).toBeNull();
        expect((await twin.list('Member')).length).toBe(1);
        expect(await twin.advance({ to: '2026-12-24T00:00:00Z' })).toEqual({ clock: '2026-12-24T00:00:00Z', steps: 0 });
        await expect(twin.advance({ to: AS_OF })).rejects.toThrow(/does not move back/);
        const unknown = await twin.command('NoSuchCommand');
        expect([unknown.accepted, unknown.error?.code]).toEqual([false, 'OPS-N01']);
    });

    it('an empty world is a generation with nothing in it', () => {
        const g = emptyWorld(model, { seed: 5, asOf: AS_OF });
        expect([g.individuals, g.log, g.recipe.seed, g.createdAt]).toEqual([[], [], '5', AS_OF]);
    });
});

describe('a field a language model writes (M16)', () => {
    /** The roster's starter scenario, with a nickname inferred for each member who has one. */
    const scenario = () => {
        const s = JSON.parse(JSON.stringify(starterScenario(new DomainIndex(model), { seed: 3, until: new Date(AS_OF) }))) as Record<string, unknown>;
        // the fallback is a word list the model's rule accepts (nicknameIsShort), so the exact history holds these members
        const words = [{ field: 'Member.nickname', values: ['Ace', 'Birdie', 'Cosmo', 'Dot', 'Echo', 'Fizz', 'Gus', 'Hex'] }];
        return { ...s, vocabulary: { ...((s.vocabulary as object) ?? {}), words, infers: [{ field: 'Member.nickname', shape: 'row', prompt: 'A nickname for the member whose mail is {mail.value}.' }] } };
    };
    const counting = () => {
        const calls: InferenceRequest[][] = [];
        const inferrer: Inferrer = requests => (calls.push(requests), requests.map(r => `nick of ${r.row}`));
        return { calls, inferrer };
    };
    const seeded = (options: Partial<TwinOptions> = {}): Twin => createTwin(model, { twin: document, openapi, seed: 3, asOf: AS_OF, env, scenario: scenario(), ...options });
    type Member = { code: string; mail: string; nickname?: string | null };

    it('is read when an instance is read: a list asks nothing, each instance read is one call, and the lock is the memo', async () => {
        const ai = counting();
        const twin = seeded({ inferences: { policy: 'live', inferrer: ai.inferrer, model: 'test' } });
        const listed = (await call(twin, 'GET', '/api/members')).data as Member[];
        const named = listed.filter(m => typeof m.nickname === 'string');
        const bare = listed.find(m => m.nickname === null || m.nickname === undefined);
        expect(named.length).toBeGreaterThan(2);
        expect(ai.calls).toEqual([]);
        const first = (await call(twin, 'GET', `/api/members/${named[0].code}`)).data as Member;
        const second = (await call(twin, 'GET', `/api/members/${named[1].code}`)).data as Member;
        expect([first.nickname, second.nickname]).toEqual([`nick of ${named[0].code}`, `nick of ${named[1].code}`]);
        expect(ai.calls.map(c => c.map(r => [r.field, r.row, r.prompt]))).toEqual([named[0], named[1]].map(m => [['Member.nickname', m.code, `A nickname for the member whose mail is ${m.mail}.`]]));
        // read again, listed, read by the library: no call, the text of the lock
        await call(twin, 'GET', `/api/members/${named[0].code}`);
        const again = (await call(twin, 'GET', '/api/members')).data as Member[];
        expect(again.find(m => m.code === named[0].code)?.nickname).toBe(`nick of ${named[0].code}`);
        expect(again.find(m => m.code === named[2].code)?.nickname).toBe(named[2].nickname);
        expect((await twin.read({ $ref: 'Member', id: { value: named[1].code } }))?.nickname).toBe(`nick of ${named[1].code}`);
        expect(ai.calls.length).toBe(2);
        // a member without a nickname has none: the deterministic pass decided, and nobody is asked
        if (bare) expect(((await call(twin, 'GET', `/api/members/${bare.code}`)).data as Member).nickname ?? null).toBeNull();
        expect(ai.calls.length).toBe(2);
        expect(twin.inferences()).toMatchObject({ asked: 2, calls: 2 });
        expect(twin.inferences().lock.entries().map(e => [e.field, e.row, e.text])).toEqual([named[0], named[1]].map(m => ['Member.nickname', m.code, `nick of ${m.code}`]));
        // a read appends no step and changes no slot
        expect(JSON.stringify(await twin.snapshot())).toBe(JSON.stringify(await seeded().snapshot()));
    });

    it('is answered from the lock with no inferrer (pinned), and by the fallback without one (off)', async () => {
        const ai = counting();
        const live = seeded({ inferences: { policy: 'live', inferrer: ai.inferrer, model: 'test' } });
        const listed = ((await call(live, 'GET', '/api/members')).data as Member[]).filter(m => typeof m.nickname === 'string');
        const told = (await call(live, 'GET', `/api/members/${listed[0].code}`)).data;
        const left = await live.snapshot();
        const lock = live.inferences().lock.print();
        const store = { load: () => ({ generation: left, clock: AS_OF }), save: () => undefined };
        const pinned = seeded({ store, inferences: { policy: 'pinned', lock, model: 'test' } });
        expect((await call(pinned, 'GET', `/api/members/${listed[0].code}`)).data).toEqual(told);
        expect((await call(pinned, 'GET', `/api/members/${listed[1].code}`)).data).toEqual(listed[1]);
        expect(pinned.inferences()).toMatchObject({ asked: 0, calls: 0 });
        // another model's texts are another lock's; off answers as a twin without inferences does
        expect((await call(seeded({ inferences: { policy: 'pinned', lock, model: 'another' } }), 'GET', `/api/members/${listed[0].code}`)).data).toEqual(listed[0]);
        expect((await call(seeded({ inferences: { policy: 'off', lock } }), 'GET', `/api/members/${listed[0].code}`)).data).toEqual(listed[0]);
        expect(() => seeded({ inferences: { policy: 'live' } })).toThrow(/asks a model: give `inferences.inferrer`/);
    });

    it('leaves a slot a step wrote as the step wrote it, and holds a text to the bounds of its field', async () => {
        const ai = counting();
        const first = seeded();
        const listed = ((await call(first, 'GET', '/api/members')).data as Member[]).filter(m => typeof m.nickname === 'string');
        // the same world, where one nickname is no longer the one the scenario drew
        const changed = JSON.parse(JSON.stringify(await first.snapshot())) as Generation;
        const walk = (o: unknown): void => {
            if (Array.isArray(o)) o.forEach(walk);
            else if (o && typeof o === 'object') {
                const x = o as Record<string, unknown>;
                if (x.$entity === 'Member' && (x.$id as { value?: string })?.value === listed[0].code) x.nickname = 'renamed';
                Object.values(x).forEach(walk);
            }
        };
        walk(changed.individuals);
        const twin = seeded({ store: { load: () => ({ generation: changed, clock: AS_OF }), save: () => undefined }, inferences: { policy: 'live', inferrer: ai.inferrer } });
        expect(((await call(twin, 'GET', `/api/members/${listed[0].code}`)).data as Member).nickname).toBe('renamed');
        expect(ai.calls).toEqual([]);
        // a model that answers nothing twice: the fallback stands, the lock says so, and nobody is asked a third time
        const mute: InferenceRequest[][] = [];
        const silent = seeded({ inferences: { policy: 'live', inferrer: requests => (mute.push(requests), requests.map(() => '')) } });
        expect((await call(silent, 'GET', `/api/members/${listed[1].code}`)).data).toEqual(listed[1]);
        expect(mute.map(c => c.map(r => r.attempt))).toEqual([[1], [2]]);
        await call(silent, 'GET', `/api/members/${listed[1].code}`);
        expect(mute.length).toBe(2);
        expect(silent.inferences().lock.entries()[0]).toMatchObject({ text: null, attempts: 2, refused: 'an empty text' });
    });
});

describe('checkTwin', () => {
    const codes = (twin: unknown, api: unknown = openapi) => checkTwin(model, api, twin).map(f => f.code);
    const edited = (edit: (d: TwinDocument & { operations: Record<string, Record<string, unknown>> }) => void): TwinDocument => {
        const d = JSON.parse(JSON.stringify(document)) as TwinDocument & { operations: Record<string, Record<string, unknown>> };
        edit(d);
        return d;
    };

    it('passes the fixture, every route bound or listed', () => {
        expect(checkTwin(model, openapi, document)).toEqual([]);
        expect(summarizeTwin(openapi, document)).toEqual({ operations: 14, commands: 7, reads: 2, lists: 4, evaluations: 0, unbound: 1, missing: 0 });
    });

    it('says what does not have the shape of a twin document (TWIN-E000)', () => {
        expect(codes({})).toEqual(['TWIN-E000']);
        expect(codes({ operations: { x: { command: 'A', read: 'B' } } })).toEqual(['TWIN-E000']);
        expect(() => parseTwin({ operations: { x: {} } })).toThrow(TwinFormatError);
    });

    it('names a route that is neither bound nor listed (TWIN-E001), and a binding of no route (TWIN-E002)', () => {
        const f = checkTwin(model, openapi, edited(d => {
            delete d.operations.health;
            d.operations.no_such_operation = { unbound: 'x' };
        }));
        expect(f.map(x => [x.code, x.operation])).toEqual([['TWIN-E002', 'no_such_operation'], ['TWIN-E001', 'health']]);
    });

    it('names a command the model does not handle (TWIN-E003)', () => {
        expect(codes(edited(d => (d.operations.use_pass.command = 'UsePas')))).toEqual(['TWIN-E003']);
        expect(codes(edited(d => (d.operations.use_pass.operation = 'Burn a pass')))).toEqual(['TWIN-E003']);
    });

    it('names a required argument nothing gives (TWIN-E004), and a source the route does not give (TWIN-E005)', () => {
        // the route has no `number`: nothing of the request has the name of UsePass.number
        const moved = JSON.parse(JSON.stringify(openapi).replace(/passes\/\{number\}\/use/, 'passes/{pass}/use').replace('"name":"number"', '"name":"pass"')) as unknown;
        const f = checkTwin(model, moved, document);
        expect(f.map(x => [x.code, x.at])).toEqual([['TWIN-E004', 'operations.use_pass.arguments.number']]);
        expect(checkTwin(model, moved, edited(d => (d.operations.use_pass.arguments = { number: 'path.pass' })))).toEqual([]);
        expect(codes(edited(d => (d.operations.use_pass.arguments = { number: 'path.nope' })))).toEqual(['TWIN-E005']);
        expect(codes(edited(d => (d.operations.use_pass.arguments = { number: 'the-number' })))).toEqual(['TWIN-E005']);
        expect(codes(edited(d => (d.operations.list_members.where = { mail: 'query.email' })))).toEqual(['TWIN-E005']);
    });

    it('names what the model does not declare: an entity, a slot along a path, a resource (TWIN-E006)', () => {
        expect(codes(edited(d => (d.operations.get_member.read = 'Membre')))).toEqual(['TWIN-E006']);
        expect(codes(edited(d => (d.operations.list_seats.list = 'Course.chairs')))).toEqual(['TWIN-E006']);
        expect(codes(edited(d => (d.operations.list_members.where = { email: 'query.mail' })))).toEqual(['TWIN-E006']);
        expect(codes(edited(d => (d.operations.list_members.orderBy = 'name')))).toEqual(['TWIN-E006']);
        expect(codes(edited(d => (d.operations.get_course.as = 'Syllabus')))).toEqual(['TWIN-E006']);
        expect(codes(edited(d => (d.resources!.Course.members.title = 'heading')))).toEqual(['TWIN-E006']);
        expect(codes(edited(d => (d.resources!.Pass.members.state = '$state.NoSuchMachine')))).toEqual(['TWIN-E006']);
        expect(codes(edited(d => (d.resources!.Course.members.seats = { from: 'seats', members: { who: 'person' } })))).toEqual(['TWIN-E006']);
        expect(codes(edited(d => (d.errors!.kinds!['not-there'] = { status: 404 })))).toEqual(['TWIN-E006']);
    });

    it('reads a response schema: a required member not written (TWIN-E007), a kind (TWIN-E008) and enum values (TWIN-E009) that disagree', () => {
        const typed = JSON.parse(JSON.stringify(openapi)) as { paths: Record<string, Record<string, { responses: Record<string, { content: Record<string, { schema: unknown }> }>; requestBody: { content: Record<string, { schema: { properties: Record<string, unknown> } }> } }>> };
        const course = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', required: ['data'], properties: { data: { type: 'object', properties, required } } });
        typed.paths['/courses/{code}'].get.responses['200'].content['application/json'].schema = course({ code: { type: 'string' }, title: { type: 'string' }, teacher: { type: 'string' } }, ['code', 'teacher']);
        expect(checkTwin(model, typed, document).map(f => [f.code, f.operation])).toEqual([['TWIN-E007', 'get_course']]);
        typed.paths['/courses/{code}'].get.responses['200'].content['application/json'].schema = course({ code: { type: 'integer' }, taken: { type: 'string' } }, ['code']);
        expect(checkTwin(model, typed, document).map(f => f.code)).toEqual(['TWIN-E008', 'TWIN-E008']);
        // a list answered where the description says an object
        typed.paths['/courses/{code}'].get.responses['200'].content['application/json'].schema = course({}, []);
        typed.paths['/courses'].get.responses['200'].content['application/json'].schema = course({}, []);
        expect(checkTwin(model, typed, document).map(f => [f.code, f.operation])).toEqual([['TWIN-E008', 'list_courses']]);
        // the body of a request is read against the command's fields
        typed.paths['/courses'].get.responses['200'].content['application/json'].schema = { $ref: '#/components/schemas/Envelope' };
        typed.paths['/members'].post.requestBody.content['application/json'].schema.properties.nickname = { type: 'integer' };
        expect(checkTwin(model, typed, document).map(f => [f.code, f.operation])).toEqual([['TWIN-E008', 'join_school']]);
    });

    it('warns of an argument the command lacks (TWIN-W001), a member of the body nothing reads (TWIN-W002), a status not declared (TWIN-W003)', () => {
        expect(codes(edited(d => (d.operations.use_pass.arguments = { colour: { const: 'red' } })))).toEqual(['TWIN-W001']);
        const more = JSON.parse(JSON.stringify(openapi).replace('"nickname":{"type":"string"}', '"nickname":{"type":"string"},"shoeSize":{"type":"integer"}')) as unknown;
        expect(JSON.stringify(more)).toContain('shoeSize');
        expect(checkTwin(model, more, document).map(f => f.code)).toEqual(['TWIN-W002']);
        expect(codes(edited(d => (d.operations.use_pass.status = 202)))).toEqual(['TWIN-W003']);
        expect(codes(edited(d => (d.operations.use_pass.refusals = { 'not-in-state': { status: 423 } })))).toEqual(['TWIN-W003']);
    });

    it('compares the values an enum is written with to those a schema lists (TWIN-E009)', () => {
        const colours: DomainModel = JSON.parse(JSON.stringify(model));
        const rosters = JSON.stringify(colours).includes('"Mail"');
        expect(rosters).toBe(true);
        // an enum added to the model, read by the nickname's place in the body
        const text = JSON.stringify(colours).replace(/\{"name":"nickname","type":"string"/g, '{"name":"nickname","type":"Shade"');
        const withEnum = JSON.parse(text) as DomainModel;
        const where = (function find(o: unknown): Record<string, unknown[]> | undefined {
            if (!o || typeof o !== 'object') return undefined;
            const r = o as Record<string, unknown>;
            if (Array.isArray(r.values) && Array.isArray(r.entities)) return r as Record<string, unknown[]>;
            for (const v of Object.values(r)) {
                const hit = find(v);
                if (hit) return hit;
            }
            return undefined;
        })(withEnum);
        expect(where).toBeDefined();
        const enums = (where!.enums ??= []) as unknown[];
        enums.push({ kind: 'enum', name: 'Shade', values: [{ name: 'light', value: 'LIGHT' }, { name: 'dark', value: 'DARK' }] });
        const listed = JSON.parse(JSON.stringify(openapi).replace('"nickname":{"type":"string"}', '"nickname":{"type":"string","enum":["LIGHT","GREY"]}')) as unknown;
        const f = checkTwin(withEnum, listed, document).filter(x => x.code === 'TWIN-E009');
        expect(f.length).toBe(1);
        expect(f[0].message).toContain('the description lists GREY');
        expect(f[0].message).toContain('Shade declares DARK');
    });

    it('explains every code it raises', () => {
        expect(TWIN_CODES.map(c => c.code)).toEqual(['TWIN-E000', 'TWIN-E001', 'TWIN-E002', 'TWIN-E003', 'TWIN-E004', 'TWIN-E005', 'TWIN-E006', 'TWIN-E007', 'TWIN-E008', 'TWIN-E009', 'TWIN-W001', 'TWIN-W002', 'TWIN-W003']);
        expect(TWIN_CODES.every(c => c.title && c.means && c.remedy)).toBe(true);
    });
});

describe('the schema of the twin document (schema/twin.schema.json)', () => {
    const validate = new Ajv2020({ allErrors: true, strict: true, strictRequired: false }).compile(JSON.parse(readFileSync(resolve(root, 'schema/twin.schema.json'), 'utf8')));

    it('accepts the documents parseTwin accepts: the fixture, and what bindTwin writes', () => {
        expect([validate(document), validate.errors]).toEqual([true, null]);
        expect(validate(bindTwin(model, openapi, { openapi: 'roster.openapi.json', model: 'roster.domain' }))).toBe(true);
        expect(document.$schema).toBe(TWIN_SCHEMA_ID);
    });

    it('refuses what parseTwin refuses', () => {
        const broken: unknown[] = [{}, { operations: { x: {} } }, { operations: { x: { command: 'A', read: 'B' } } }, { operations: { x: { command: 'A', returns: { nothing: 1 } } } }, { operations: {}, resources: { R: {} } }, { operations: {}, envelope: 3 }];
        for (const doc of broken) {
            expect(() => parseTwin(doc)).toThrow(TwinFormatError);
            expect(validate(doc)).toBe(false);
        }
    });
});

describe('bindTwin', () => {
    it('writes a first document from the names: a command by its name or its label, an entity by the path', () => {
        const bound = bindTwin(model, openapi, { openapi: 'roster.openapi.json', model: 'roster.domain' });
        expect(bound.envelope).toBe('data');
        expect(bound.operations).toMatchObject({
            join_school: { command: 'JoinSchool' },
            open_course: { command: 'OpenCourse' },
            rename_course: { command: 'RenameCourse' },
            take_seat: { command: 'TakeSeat' },
            give_seat_back: { command: 'GiveSeatBack' },
            use_pass: { command: 'UsePass' },
            get_member: { read: 'Member', id: 'path.code' },
            get_course: { read: 'Course', id: 'path.code' },
            list_members: { list: 'Member', where: { mail: 'query.mail' } },
            list_courses: { list: 'Course' },
            list_seats: { list: 'Course.seats', id: 'path.code' },
        });
        // "Issue the passes of a course" is the label of the handler of IssuePasses
        expect(bound.operations.issue_passes).toEqual({ command: 'IssuePasses' });
        // what the names do not settle is listed, with what was looked for
        expect(bound.operations.health).toHaveProperty('unbound');
        expect(bound.operations.list_course_passes).toHaveProperty('unbound');
        // the document it writes is one checkTwin reads: nothing missing, nothing wrong
        expect(checkTwin(model, openapi, bound).filter(f => f.severity === 'error')).toEqual([]);
        // and one a twin serves
        expect(() => createTwin(model, { twin: bound, openapi, world: 'empty' })).not.toThrow();
    });
});

describe('on Node', () => {
    it('serves the twin on a port, and keeps its sessions in a folder', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'twin-'));
        dirs.push(dir);
        const served = await serveTwin(school({ store: fileStore(dir), control: '/_twin' }), { port: 0 });
        try {
            const base = `http://127.0.0.1:${served.port}`;
            const post = (path: string, body: unknown, headers: Record<string, string> = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
            const joined = await post('/api/members', { code: 'ada', mail: 'ada@example.com' }, { 'x-twin-session': 'alice' });
            expect([joined.status, joined.headers.get('location')]).toEqual([201, '/api/members/ada']);
            expect(await joined.json()).toEqual({ data: { code: 'ada', mail: 'ada@example.com', nickname: null } });
            const taken = await post('/api/members', { code: 'ada', mail: 'x@example.com' }, { 'x-twin-session': 'alice' });
            expect([taken.status, ((await taken.json()) as { error: { code: string } }).error.code]).toEqual([409, 'CODE_IS_FREE']);
            expect(await (await fetch(`${base}/api/members`)).json()).toEqual({ data: [] });
        } finally {
            await served.close();
        }
        // another twin on the same folder finds the session as it was left
        expect(existsSync(join(dir, 'alice.twin.json'))).toBe(true);
        const later = school({ store: fileStore(dir) });
        expect((await later.session('alice').list('Member')).length).toBe(1);
        expect((await later.session('alice').snapshot()).log!.length).toBe(2);
        await later.session('alice').reset();
        expect(existsSync(join(dir, 'alice.twin.json'))).toBe(false);
    });

    it('reads a twin document with the description it names', () => {
        const files = loadTwinFiles(resolve(fixtures, 'roster.twin.json'));
        expect(files.openapiFile).toBe(resolve(fixtures, 'roster.openapi.json'));
        expect(files.modelFile).toBe(resolve(fixtures, 'roster.domain'));
        expect(Object.keys(files.document.operations).length).toBe(14);
    });

    const cli = resolve(root, 'dist/cli.js');
    const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

    it('`synthesis twin check` reads a document against the model and the description; exit 1 on an error', () => {
        const ok = run('twin', 'check', resolve(fixtures, 'roster.twin.json'), resolve(fixtures, 'roster.domain.json'), '--json');
        expect(ok.status).toBe(0);
        expect(JSON.parse(ok.stdout)).toMatchObject({ command: 'twin check', ok: true, findings: [], summary: { operations: 14, commands: 7 } });
        const dir = mkdtempSync(join(tmpdir(), 'twin-'));
        dirs.push(dir);
        const broken = join(dir, 'broken.twin.json');
        writeFileSync(broken, JSON.stringify({ ...document, openapi: resolve(fixtures, 'roster.openapi.json'), operations: { ...document.operations, use_pass: { command: 'Nope' } } }));
        const bad = run('twin', 'check', broken, resolve(fixtures, 'roster.domain.json'));
        expect(bad.status).toBe(1);
        expect(bad.stderr).toContain('[error] TWIN-E003 operations.use_pass.command: Nope is no command of the model');
    });

    it('`synthesis twin bind` writes a first document, with what is left to complete', () => {
        const dir = mkdtempSync(join(tmpdir(), 'twin-'));
        dirs.push(dir);
        const out = join(dir, 'bound.twin.json');
        const r = run('twin', 'bind', resolve(fixtures, 'roster.openapi.json'), resolve(fixtures, 'roster.domain.json'), '--out', out);
        expect(r.status).toBe(0);
        expect(r.stderr).toContain('twin bind: 14 operations, 7 commands, 2 reads, 3 lists, 2 left unbound; 0 to complete');
        const bound = JSON.parse(readFileSync(out, 'utf8')) as TwinDocument;
        expect(bound.$schema).toBe('https://specy.ai/schemas/twin/1.json');
        expect(bound.operations.join_school).toEqual({ command: 'JoinSchool' });
    });
});

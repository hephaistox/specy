/**
 * The arguments an exact history gives a planned command (the model-to-instances plan, phase 9, `deriveArguments`): a field
 * is read back from what the step did, and only from a slot that holds what the field takes. A fictional gym
 * (test/fixtures/arguments/gym.domain): registering carries the rule set asked for (`rules : RuleSet`, a value),
 * and the registration owns the rules applied to it under the same name (`rules : AppliedRule 0..N`).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DomainModel } from '../src/domain/model.js';
import type { Generation } from '../src/emit/generation.js';
import { exactHistory, reexecute } from '../src/interpreter/index.js';
import { timeline } from '../src/edits/timeline.js';

const model = JSON.parse(readFileSync(resolve(import.meta.dirname, 'fixtures/arguments/gym.domain.json'), 'utf8')) as DomainModel;
const REG = '00000000-0000-4000-8000-0000000000e1';

const planned = (log: unknown[]) =>
    ({
        $schema: 'https://specy.ai/schemas/generation/1.json',
        name: 'gym',
        kind: 'story',
        synthetic: true,
        createdAt: '2026-03-02T09:00:00Z',
        model: {},
        recipe: { tool: 'synthesis', version: '0', seed: '1', asOf: '2026-03-02T09:00:00Z' },
        individuals: [
            {
                $entity: 'Registration',
                $id: REG,
                registrationId: REG,
                memberName: 'Member A',
                status: 'open',
                renewedOn: null,
                rules: [{ $entity: 'AppliedRule', $id: '00000000-0000-4000-8000-0000000000f1', id: '00000000-0000-4000-8000-0000000000f1', level: 2 }],
            },
        ],
        log,
    }) as unknown as Generation;

const registered = {
    step: 1,
    at: '2026-03-02T09:00:00Z',
    kind: 'command',
    outcome: 'accepted',
    about: { $ref: 'Registration', id: REG },
    operation: 'Register a member',
    command: { name: 'Register' },
    transition: { machine: 'RegistrationLifecycle', from: '[*]', to: 'open' },
    created: [{ $ref: 'Registration', id: REG }],
    changes: [],
    events: [{ name: 'Registered', payload: { registrationId: REG } }],
    exact: false,
};

describe('a drawn command field', () => {
    it('fits the constraints of the slot the operation assigns it to: a date for a slot that must be past is past', () => {
        // the renewal as a generator plans it: what it set unknown, so its date is drawn
        const renewed = { step: 2, at: '2026-03-03T09:00:00Z', kind: 'command', outcome: 'accepted', about: { $ref: 'Registration', id: REG }, operation: 'Renew a registration', command: { name: 'Renew' }, changes: [], exact: false };
        const { generation: g } = exactHistory(model, planned([registered, renewed]));
        const step = g.log?.find(s => s.operation === 'Renew a registration');
        expect(step?.outcome, JSON.stringify(step?.rejection)).toBe('accepted');
        const on = String(step?.command?.arguments?.on);
        expect(on < '2026-03-03', on).toBe(true);
        expect(reexecute(model, g).messages ?? []).toEqual([]);
    });
});

describe('a planned command the agenda already ran', () => {
    it('is left out, the deadline\'s reaction kept: the history lapses the registration once', () => {
        // the generator plans the lapse a day after the deadline the model's reaction answers
        const lapse = { step: 2, at: '2026-03-05T09:00:00Z', kind: 'command', outcome: 'accepted', about: { $ref: 'Registration', id: REG }, operation: 'Lapse a registration', command: { name: 'Lapse' }, transition: { machine: 'RegistrationLifecycle', from: 'open', to: 'lapsed' }, changes: [], exact: false };
        const g0 = planned([registered, lapse]);
        (g0.individuals![0] as Record<string, unknown>).status = 'lapsed';
        const { generation: g, divergences } = exactHistory(model, g0);
        const lapses = (g.log ?? []).filter(s => s.operation === 'Lapse a registration');
        expect(lapses.map(s => `${s.at} ${s.outcome}`)).toEqual(['2026-03-04T09:00:00Z accepted']);
        expect(lapses[0].causedBy).toBeDefined();
        expect(divergences.filter(d => d.cause === 'agenda').map(d => d.step)).toEqual([2]);
        expect(divergences.filter(d => d.cause === 'refused')).toEqual([]);
        expect(reexecute(model, g).messages ?? []).toEqual([]);
    });
});

describe('a later inexact step that logs its transition', () => {
    it('leaves the state field known before it: the transition says its value before (R12.7)', () => {
        const lapse = { step: 2, at: '2026-03-05T09:00:00Z', kind: 'command', outcome: 'accepted', about: { $ref: 'Registration', id: REG }, operation: 'Lapse a registration', command: { name: 'Lapse' }, transition: { machine: 'RegistrationLifecycle', from: 'open', to: 'lapsed' }, changes: [{ target: { $ref: 'Registration', id: REG }, path: 'status', to: 'lapsed' }], exact: false };
        const g0 = planned([{ ...registered, exact: true }, lapse]);
        (g0.individuals![0] as Record<string, unknown>).status = 'lapsed';
        const marks = timeline(g0, model).inexactAt(1);
        expect(Object.values(marks).flat()).not.toContain('status');
    });
});

describe('a step the generator\'s values help refuse', () => {
    it('is decided again without them, as its re-execution decides it: the seat takes its creation\'s default', () => {
        const LOCKER = '00000000-0000-4000-8000-0000000000a9';
        // a locker whose seat the generator drew outside what the invariant allows; the step that assigns it sets its holder only
        const g0 = planned([{ step: 1, at: '2026-03-02T09:00:00Z', kind: 'command', outcome: 'accepted', about: { $ref: 'Locker', id: LOCKER }, operation: 'Assign a locker', command: { name: 'AssignLocker' }, transition: { machine: 'LockerLifecycle', from: '[*]', to: 'assigned' }, created: [{ $ref: 'Locker', id: LOCKER }], changes: [], exact: false }]);
        g0.individuals = [{ $entity: 'Locker', $id: LOCKER, id: LOCKER, holder: 'Member A', seat: 42, status: 'assigned' } as never];
        const { generation: g } = exactHistory(model, g0);
        // with the drawn seat the invariant refuses the step, and a refused step keeps no value: the log could not say
        // why. Without it, the seat is the creation's default and the step runs; its identity is still the plan's
        const step = g.log?.[0];
        expect(step?.outcome).toBe('accepted');
        expect(step?.about?.id).toBe(LOCKER);
        expect(step?.changes?.find(c => c.path === 'seat')).toMatchObject({ to: 0, by: 'default' });
        expect(reexecute(model, g).messages ?? []).toEqual([]);
    });
});

describe('a command field and a slot of one name', () => {
    it('is not read back from a slot of another kind: the field is drawn as its type says, and the step runs', () => {
        // the history as a generator plans it: the registration created by step 1, its rules applied, no arguments
        const planned = {
            $schema: 'https://specy.ai/schemas/generation/1.json',
            name: 'gym',
            kind: 'story',
            synthetic: true,
            createdAt: '2026-03-02T09:00:00Z',
            model: {},
            recipe: { tool: 'synthesis', version: '0', seed: '1', asOf: '2026-03-02T09:00:00Z' },
            individuals: [
                {
                    $entity: 'Registration',
                    $id: REG,
                    registrationId: REG,
                    memberName: 'Member A',
                    status: 'open',
                    rules: [{ $entity: 'AppliedRule', $id: '00000000-0000-4000-8000-0000000000f1', id: '00000000-0000-4000-8000-0000000000f1', level: 2 }],
                },
            ],
            log: [
                {
                    step: 1,
                    at: '2026-03-02T09:00:00Z',
                    kind: 'command',
                    outcome: 'accepted',
                    about: { $ref: 'Registration', id: REG },
                    operation: 'Register a member',
                    command: { name: 'Register' },
                    transition: { machine: 'RegistrationLifecycle', from: '[*]', to: 'open' },
                    created: [{ $ref: 'Registration', id: REG }],
                    changes: [],
                    events: [{ name: 'Registered', payload: { registrationId: REG } }],
                    exact: false,
                },
            ],
        } as unknown as Generation;
        const { generation: g, divergences } = exactHistory(model, planned);
        const step = g.log?.[0];
        expect(step?.outcome, JSON.stringify(step?.rejection)).toBe('accepted');
        const rules = step?.command?.arguments?.rules as Record<string, unknown> | undefined;
        // a RuleSet: one level within its bounds, not the registration's applied rules
        expect(Array.isArray(rules)).toBe(false);
        expect(Object.keys(rules ?? {})).toEqual(['level']);
        expect(rules?.level).toBeGreaterThanOrEqual(1);
        expect(rules?.level).toBeLessThanOrEqual(5);
        expect(step?.command?.arguments?.memberName).toBe('Member A');
        expect(divergences.filter(d => d.cause === 'arguments' || d.cause === 'refused')).toEqual([]);
        expect(reexecute(model, g).messages ?? []).toEqual([]);
    });
});

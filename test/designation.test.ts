/**
 * Which instance a command field names (R2.5, R2.17): a field designates an entity of the command's own context, and
 * an identity typed by a value of one member is one identity with its compact text (GENERATION-METAMODEL.md,
 * Individual), whether the card fills the value or the reader types the text.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { applyCommand, operationsOn } from '../src/interpreter/index.js';
import type { DomainModel } from '../src/domain/model.js';
import type { Generation } from '../src/emit/generation.js';

const root = resolve(import.meta.dirname, '..');
const suite = JSON.parse(readFileSync(resolve(root, 'conformance/operation-semantics.conformance.json'), 'utf8')) as { models: Record<string, { parsed: unknown }> };
const AT = '2026-02-01T10:00:00Z';
const doc = (individuals: unknown[]): Generation => ({ $schema: 'https://specy.ai/schemas/generation/1.json', createdAt: AT, individuals, log: [] }) as unknown as Generation;
type Defs = { entities: Record<string, unknown>[]; commands: Record<string, unknown>[]; values?: Record<string, unknown>[] };

describe('an identity typed by a value of one member', () => {
    // the suite's cover model, its Holder identified by a number: a value of one member, written `H-1` as compact text
    const model = () => {
        const d = structuredClone(suite.models.cover.parsed) as DomainModel & { modules: { definitions: Defs }[] };
        const defs = d.modules[0].definitions;
        defs.values = [{ kind: 'value', name: 'HolderNumber', fields: [{ name: 'code', type: 'string' }] }];
        const holder = defs.entities.find(e => e.name === 'Holder')!;
        holder.identity = { name: 'number', type: 'HolderNumber' };
        (holder.operations as unknown[]).push({ name: 'Rename a holder', on: 'RenameHolder', trigger: { command: 'RenameHolder' }, safety: 'unsafe', detail: [{ kind: 'sets', type: 'Holder', assignments: [{ field: 'name', value: { path: 'renameHolder.name' } }] }] });
        defs.commands.push({ kind: 'command', name: 'RenameHolder', identity: { name: 'commandId', type: 'uuid' }, fields: [{ name: 'number', type: 'HolderNumber' }, { name: 'name', type: 'string' }] });
        return d as DomainModel;
    };
    const g = doc([{ $entity: 'Holder', $id: 'H-1', name: 'Holder One', notified: false }]);

    it('is filled by the card as the value, and the try is accepted', () => {
        const rename = operationsOn(model(), g, { $ref: 'Holder', id: 'H-1' }).operations.find(o => o.operation === 'Rename a holder')!;
        expect(rename.fields.find(f => f.name === 'number')?.filled).toEqual({ by: 'card', value: { code: 'H-1' } });
        expect(rename.arguments).toEqual({ number: { code: 'H-1' } });
        // what remains is the reader's: the new name, not given yet
        expect(rename.outcome).toBe('accepted');
    });

    it('names its instance as the value and as its compact text', () => {
        for (const number of [{ code: 'H-1' }, 'H-1']) {
            const r = applyCommand(model(), g, { command: 'RenameHolder', operation: 'Rename a holder', arguments: { number, name: 'Holder Uno' }, at: AT });
            const step = r.generation.log!.at(-1)!;
            expect(step.outcome, JSON.stringify(number)).toBe('accepted');
            expect(step.changes?.map(c => [c.path, c.to])).toEqual([['name', 'Holder Uno']]);
        }
        // invoked from the card with the value: the same instance, not another
        const fromCard = applyCommand(model(), g, { command: 'RenameHolder', operation: 'Rename a holder', from: { $ref: 'Holder', id: 'H-1' }, arguments: { number: { code: 'H-1' }, name: 'Holder Uno' }, at: AT });
        expect(fromCard.generation.log!.at(-1)!.outcome).toBe('accepted');
        // a number no holder has is not found, by its text
        const none = applyCommand(model(), g, { command: 'RenameHolder', operation: 'Rename a holder', arguments: { number: { code: 'H-9' }, name: 'x' }, at: AT });
        expect(none.generation.log!.at(-1)!.rejection).toMatchObject({ kind: 'not-found', reason: 'No Holder with identity H-9' });
    });
});

describe("a field designates an entity of its command's own context", () => {
    // `title : string` is the identity of a registered source in another context: it names no source in the venues'
    const model = {
        $schema: 'https://specy.ai/schemas/domain-model/1.json',
        organizations: [
            {
                name: 'Network',
                contexts: [
                    { name: 'Registry', modules: [{ name: 'Sources', definitions: { entities: [{ kind: 'entity', name: 'Source', identity: { name: 'title', type: 'string' }, fields: [{ name: 'url', type: 'string' }] }] } }] },
                    {
                        name: 'Venues',
                        modules: [
                            {
                                name: 'Venues',
                                definitions: {
                                    entities: [
                                        {
                                            kind: 'entity',
                                            name: 'Venue',
                                            identity: { name: 'id', type: 'uuid' },
                                            fields: [{ name: 'title', type: 'string' }],
                                            operations: [{ name: 'Register a venue', on: 'RegisterVenue', trigger: { command: 'RegisterVenue' }, safety: 'unsafe', detail: [{ kind: 'creates', type: 'Venue', assignments: [{ field: 'title', value: { path: 'registerVenue.title' } }] }] }],
                                        },
                                    ],
                                    commands: [{ kind: 'command', name: 'RegisterVenue', identity: { name: 'commandId', type: 'uuid' }, fields: [{ name: 'title', type: 'string' }] }],
                                },
                            },
                        ],
                    },
                ],
            },
        ],
    } as unknown as DomainModel;

    it('lists the field as the reader\'s to give, naming no entity of another context', () => {
        const g = doc([{ $entity: 'Source', $id: 'feed', $context: 'Registry', url: 'https://example.org/feed' }]);
        const register = operationsOn(model, g, { $ref: 'Venue', $context: 'Venues' }).operations.find(o => o.operation === 'Register a venue')!;
        const title = register.fields.find(f => f.name === 'title')!;
        expect(title.designates).toBeUndefined();
        expect(title.filled).toBeUndefined();
        expect(title.required).toBe(true);
    });
});

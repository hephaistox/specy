/**
 * The executability report reads each operation in its own bounded context (R8.1): a name two contexts declare is,
 * in an operation, the one its own context declares; and such an operation is named with its context (§10.1).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { report } from '../src/interpreter/index.js';
import type { DomainModel } from '../src/domain/model.js';

const root = resolve(import.meta.dirname, '..');

describe('the report, in a model where two contexts declare one name', () => {
    it("reads an operation's owner and the names it uses in the operation's own context", () => {
        // Signage's Board has the identity path, Inventory's an id: "Refresh" reads Signage's
        const model = JSON.parse(readFileSync(resolve(root, 'test/fixtures/report/boards.domain.json'), 'utf8')) as DomainModel;
        // named with its context, since two contexts declare Board (§10.1)
        const r = report(model);
        expect(r.find(x => x.element === 'Signage.Board."Refresh"')).toMatchObject({ class: 'executable', codes: [] });
        expect(r.some(x => x.element === 'Board."Refresh"')).toBe(false);
    });
});

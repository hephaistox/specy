/**
 * `<model>.stub-types.ts` (docs/OPERATION_SEMANTICS.md §11, R11.2): generated from the model, it type-checks as it is, a stub
 * written against it type-checks, and one that misuses it does not; every example's types type-check too.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { stubTypes } from '../src/interpreter/index.js';
import type { DomainModel } from '../src/domain/model.js';

const root = resolve(import.meta.dirname, '..');
const tsc = resolve(root, 'node_modules/.bin/tsc');
/** tsc --noEmit --strict on files of a folder, from that folder (so no project's tsconfig is read): its output, empty when clean. */
const typecheck = (dir: string, files: string[]) => {
    const r = spawnSync(tsc, ['--noEmit', '--strict', '--target', 'es2022', '--module', 'nodenext', '--moduleResolution', 'nodenext', '--allowImportingTsExtensions', '--skipLibCheck', ...files], { cwd: dir, encoding: 'utf8' });
    return `${r.stdout}${r.stderr}`.trim();
};

// the worked example of R11.8: a written stub of NotificationService.notifyCustomer
const notifyCustomer = `import type { NotificationService_notifyCustomer } from '../orders.stub-types.ts';

const notifyCustomer: NotificationService_notifyCustomer = (args, ctx) => {
    const customer = ctx.state.get('Customer', args.customerId);
    if (customer === null || customer.status === 'closed') {
        ctx.fail('The customer cannot be reached');
    }
};
export default notifyCustomer;
`;

describe('the stub types of a model', () => {
    const orders = JSON.parse(readFileSync(resolve(root, 'examples/orders/orders.domain.json'), 'utf8')) as DomainModel;

    it('type-check on the orders example, with a stub written against them, and refuse one that misuses them', () => {
        const dir = mkdtempSync(join(tmpdir(), 'stub-types-'));
        try {
            const text = stubTypes(orders, { modelFile: 'orders.domain' });
            expect(text.split('\n')[0]).toBe('// orders.stub-types.ts — generated from orders.domain; do not edit.');
            // the file lands in users' projects: it names no private document, nor its rules
            expect(text).not.toMatch(/OPERATION_SEMANTICS|\bR\d+\.\d+\b|§/);
            expect(text.split('\n')[1]).toBe('// The types a stub of this model is written against; the specy:domain-stubs skill says how to write one.');
            // R11.8's types, as the worked example names them
            for (const t of ["export type CustomerStatus = \"active\" | \"suspended\" | \"closed\";", 'export interface Money {', 'export interface Payment {', 'export interface Entities {', 'export interface StubContext {', 'export type NotificationService_notifyCustomer = (args: NotificationService_notifyCustomer_Args, ctx: StubContext) => void;', 'export type Payment_ProcessPayment = (input: Payment_ProcessPayment_Input, ctx: StubContext) => Payment_ProcessPayment_Effects;']) expect(text).toContain(t);
            writeFileSync(join(dir, 'orders.stub-types.ts'), text);
            mkdirSync(join(dir, 'orders.stubs'));
            writeFileSync(join(dir, 'orders.stubs', 'NotificationService.notifyCustomer.ts'), notifyCustomer);
            expect(typecheck(dir, ['orders.stub-types.ts', 'orders.stubs/NotificationService.notifyCustomer.ts'])).toBe('');
            // a status the model does not have, and a value returned from a void operation: refused
            writeFileSync(join(dir, 'orders.stubs', 'NotificationService.notifyCustomer.ts'), notifyCustomer.replace("'closed'", "'gone'").replace("ctx.fail('The customer cannot be reached');", "ctx.fail('The customer cannot be reached');\n    }\n    if (customer) {\n        return customer.email.address;"));
            const errors = typecheck(dir, ['orders.stubs/NotificationService.notifyCustomer.ts']);
            expect(errors).toMatch(/'"gone"'/);
            expect(errors).toMatch(/address/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }, 120_000);

    it("type-check for every example's model", () => {
        const dir = mkdtempSync(join(tmpdir(), 'stub-types-'));
        try {
            const files: string[] = [];
            for (const f of readdirSync(resolve(root, 'test/fixtures/domains')).filter(x => x.endsWith('.domain.json'))) {
                const name = `${f.replace('.domain.json', '')}.stub-types.ts`;
                writeFileSync(join(dir, name), stubTypes(JSON.parse(readFileSync(resolve(root, 'test/fixtures/domains', f), 'utf8')) as DomainModel, { modelFile: f.replace('.json', '') }));
                files.push(name);
            }
            expect(files.length).toBeGreaterThan(10);
            expect(typecheck(dir, files)).toBe('');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }, 180_000);
});

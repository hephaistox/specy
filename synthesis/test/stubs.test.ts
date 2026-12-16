/**
 * The four kinds of stub (docs/OPERATION_SEMANTICS.md §11), read from `<model>.stubs/` (R11.9): each written against the
 * model's generated types, which type-check it, then run without a compiler, its types stripped. A service stub
 * answers a call, a function stub a function the model does not declare, an operation stub stands in for the effect
 * clauses, a projection stub makes each copy of a refresh. What a stub may not return is a stub-error; a file that
 * stands for nothing is reported (OPS-W15); the generation lists every stub that acted, with its file, digest and
 * author; the same seed gives the same log.
 */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { applyCommand, operationsOn, report, runUntilQuiet, stripTypes, stubTarget, stubTypes, StubSuspend, type RunEnv, type StubHost, type StubOutcome } from '../src/interpreter/index.js';
import { nodeStubHost } from '../src/interpreter/stubs.js';
import { DomainIndex } from '../src/domain/index.js';
import type { Generation } from '../src/emit/generation.js';
import type { DomainModel } from '../src/domain/model.js';

const root = resolve(import.meta.dirname, '..');
const model = JSON.parse(readFileSync(resolve(root, 'test/fixtures/stubs/depot.domain.json'), 'utf8')) as DomainModel;
const ITEM = '00000000-0000-4000-8000-0000000000a1';
const AGENT = '// written by an agent (specy:domain-stubs)\n';

/** A generation of one item in Stock, and a folder that holds the model's stubs. */
function setup(stubs: Record<string, string>): { g: Generation; env: RunEnv; dir: string } {
    const dir = mkdtempSync(join(tmpdir(), 'stubs-'));
    mkdirSync(join(dir, 'depot.stubs'));
    for (const [name, source] of Object.entries(stubs)) writeFileSync(join(dir, 'depot.stubs', name), source);
    const g = {
        $schema: 'https://specy.ai/schemas/generation/1.json',
        name: 'depot',
        kind: 'story',
        synthetic: true,
        createdAt: '2026-03-02T09:00:00Z',
        model: { file: 'depot.domain', digest: 'test' },
        recipe: { tool: 'test', version: '1', seed: '11', asOf: '2026-03-02T09:00:00Z' },
        individuals: [{ $entity: 'Item', $context: 'Stock', $id: ITEM, title: 'Crate of pears', weight: 0, label: null, status: 'open' }],
    } as unknown as Generation;
    return { g, env: { dir }, dir };
}

const tsc = resolve(root, 'node_modules/.bin/tsc');
/** The stubs type-check against the generated `depot.stub-types.ts` (R11.2). */
function typecheck(dir: string, files: string[]): string {
    writeFileSync(join(dir, 'depot.stub-types.ts'), stubTypes(model, { modelFile: 'depot.domain' }));
    const r = spawnSync(tsc, ['--noEmit', '--strict', '--target', 'es2022', '--module', 'nodenext', '--moduleResolution', 'nodenext', '--allowImportingTsExtensions', '--skipLibCheck', 'depot.stub-types.ts', ...files.map(f => `depot.stubs/${f}`)], { cwd: dir, encoding: 'utf8' });
    return `${r.stdout}${r.stderr}`.trim();
}

const weight = `${AGENT}import type { Function_weight } from '../depot.stub-types.ts';

const weight: Function_weight = ([title], ctx) => String(title).length + ctx.random.int(0, 0);
export default weight;
`;
const label = `import type { Item_LabelItem } from '../depot.stub-types.ts';

// a person's stub: the label in capitals, and the event its operation declares
const label: Item_LabelItem = ({ command, target }) => ({
    sets: target ? [{ target: { $ref: 'Item', id: target.$id }, slots: { label: command.label.toUpperCase() } }] : [],
    emits: [{ event: 'ItemLabelled', payload: {} }],
});
export default label;
`;
const ready = `${AGENT}import type { Scale_ready } from '../depot.stub-types.ts';

const ready: Scale_ready = (args, ctx) => {
    const items = ctx.state.all('Item');
    if (!items.length) ctx.fail('The scale sees nothing');
    return args.title.startsWith('Crate');
};
export default ready;
`;
const listing = `${AGENT}import type { Listing_projection } from '../depot.stub-types.ts';

// not projected while it weighs nothing; the heading says its weight
const listing: Listing_projection = source => (source.weight > 0 ? { heading: \`\${source.title} (\${source.weight} kg)\`, weight: source.weight } : null);
export default listing;
`;

describe('stub names (R11.9)', () => {
    const index = new DomainIndex(model);
    it('read what each file stands for, and say why a file stands for nothing', () => {
        expect(stubTarget(index, 'Scale.ready')).toEqual({ kind: 'service', name: 'Scale.ready' });
        expect(stubTarget(index, 'weight')).toEqual({ kind: 'function', name: 'weight' });
        expect(stubTarget(index, 'Item.LabelItem')).toEqual({ kind: 'operation', name: 'Item.LabelItem' });
        expect(stubTarget(index, 'Listing.projection')).toEqual({ kind: 'projection', name: 'Listing.projection' });
        // a context in front of a name only one context declares is read, and dropped
        expect(stubTarget(index, 'Stock.Item.LabelItem')).toEqual({ kind: 'operation', name: 'Item.LabelItem' });
        expect(stubTarget(index, 'Scale.weigh')).toEqual({ reason: 'it names nothing the model declares' });
        expect(stubTarget(index, 'height')).toEqual({ reason: 'it names nothing the model declares' });
        expect(stubTarget(index, 'Item."Label an item"')).toHaveProperty('reason');
    });
});

describe('the four kinds of stub', () => {
    it('type-check against the generated types, and the report sees them in place', () => {
        const { dir, g } = setup({ 'weight.ts': weight, 'Item.LabelItem.ts': label, 'Scale.ready.ts': ready, 'Listing.projection.ts': listing, 'Scale.weigh.ts': 'export default () => 1;\n' });
        try {
            expect(typecheck(dir, ['weight.ts', 'Item.LabelItem.ts', 'Scale.ready.ts', 'Listing.projection.ts'])).toBe('');
            const without = report(model);
            expect(without.find(e => e.element === 'Item."Weigh an item"')).toMatchObject({ class: 'not executable', codes: ['OPS-N04'], missing: [{ code: 'OPS-N04', what: 'the result type of weight(), when its use does not tell, and the rule' }] });
            const r = report(model, { dir, generation: g });
            expect(r.find(e => e.element === 'Item."Weigh an item"')).toMatchObject({ class: 'with a stub', codes: ['OPS-N04', 'OPS-S05'] });
            expect(r.find(e => e.element === 'Item."Label an item"')).toMatchObject({ class: 'with a stub', codes: ['OPS-S05'] });
            expect(r.find(e => e.element === 'Item."Check an item"')?.codes).toEqual(['OPS-S01', 'OPS-S05', 'OPS-W01']);
            expect(r.find(e => e.element === 'stub file depot.stubs/Scale.weigh.ts')).toMatchObject({ codes: ['OPS-W15'], messages: [{ message: 'stub file depot.stubs/Scale.weigh.ts is not used: it names nothing the model declares' }] });
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    }, 120_000);

    it('run: a function stub computes a slot, an operation stub returns the effects, a service stub decides, each listed with its author', () => {
        const { dir, g, env } = setup({ 'weight.ts': weight, 'Item.LabelItem.ts': label, 'Scale.ready.ts': ready });
        try {
            let x = applyCommand(model, g, { command: 'WeighItem', arguments: { itemId: ITEM } }, env).generation;
            let s = x.log!.at(-1)!;
            expect(s).toMatchObject({ outcome: 'accepted', changes: [{ path: 'weight', from: 0, to: 14 }], calls: [{ target: 'weight', arguments: ['Crate of pears'], result: 14, stub: 'weight' }] });
            x = applyCommand(model, x, { command: 'LabelItem', arguments: { itemId: ITEM, label: 'fragile' } }, env).generation;
            s = x.log!.at(-1)!;
            expect(s).toMatchObject({ outcome: 'accepted', changes: [{ path: 'label', from: null, to: 'FRAGILE' }], calls: [{ target: 'Item.LabelItem', arguments: { itemId: ITEM, label: 'fragile' }, stub: 'Item.LabelItem' }] });
            expect(s.events?.map(e => [e.name, e.payload])).toEqual([['ItemLabelled', { itemId: ITEM }]]);
            x = applyCommand(model, x, { command: 'CheckItem', arguments: { itemId: ITEM } }, env).generation;
            expect(x.log!.at(-1)).toMatchObject({ outcome: 'accepted', calls: [{ target: 'Scale.ready', arguments: { title: 'Crate of pears' }, result: true, stub: 'Scale.ready' }] });
            const digest = (f: string) => createHash('sha256').update(readFileSync(join(dir, f))).digest('hex');
            expect(x.stubs).toEqual([
                { operation: 'weight', file: 'depot.stubs/weight.ts', sha256: digest('depot.stubs/weight.ts'), author: 'agent' },
                { operation: 'Item.LabelItem', file: 'depot.stubs/Item.LabelItem.ts', sha256: digest('depot.stubs/Item.LabelItem.ts'), author: 'human' },
                { operation: 'Scale.ready', file: 'depot.stubs/Scale.ready.ts', sha256: digest('depot.stubs/Scale.ready.ts'), author: 'agent' },
            ]);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('run: a projection stub makes each copy of a refresh, and leaves out what it does not project', () => {
        const { dir, g, env } = setup({ 'weight.ts': weight, 'Listing.projection.ts': listing });
        try {
            // weighing changes the source: the projection's refresh is due, and the stub makes the copy
            let x = applyCommand(model, g, { command: 'WeighItem', arguments: { itemId: ITEM } }, env).generation;
            x = runUntilQuiet(model, x, {}, env).generation;
            const refresh = x.log!.find(s => s.kind === 'refresh')!;
            expect(refresh).toMatchObject({ projection: { entity: 'Listing', context: 'Shop' }, created: [{ $ref: 'Listing', id: ITEM }], calls: [{ target: 'Listing.projection', arguments: { $ref: 'Item', id: ITEM }, result: { heading: 'Crate of pears (14 kg)', weight: 14 }, stub: 'Listing.projection' }] });
            expect(x.individuals!.find(i => i.$entity === 'Listing')).toMatchObject({ $id: ITEM, heading: 'Crate of pears (14 kg)', weight: 14 });
            expect((x.stubs as { operation: string }[]).map(s => s.operation)).toEqual(['weight', 'Listing.projection']);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('refuse, as a stub-error, what a stub may not return or cannot run', () => {
        const cases: [string, string, string, RegExp][] = [
            ['Item.LabelItem.ts', "export default () => ({ emits: [{ event: 'ItemWeighed', payload: {} }] });\n", 'LabelItem', /^the stub of Item\.LabelItem returns the event "ItemWeighed", not an event its operation declares \(ItemLabelled\)$/],
            ['Item.LabelItem.ts', `export default ({ target }) => ({ sets: [{ target: { $ref: 'Item', id: target.$id }, slots: { colour: 'red' } }] });\n`, 'LabelItem', /returns a slot colour, not a field or a reference of Item$/],
            ['Item.LabelItem.ts', `export default ({ target }) => ({ sets: [{ target: { $ref: 'Item', id: target.$id }, slots: { weight: 'heavy' } }] });\n`, 'LabelItem', /returns Item\.weight = "heavy", not a int: "heavy" is not an integer$/],
            // not erasable: an enum needs a compiler (R11.2)
            ['weight.ts', 'enum Unit { Kg }\nexport default () => Unit.Kg;\n', 'WeighItem', /^the stub of weight cannot run: /],
            ['weight.ts', 'export default () => Date.now();\n', 'WeighItem', /^the stub of weight breaks its contract: it reads Date/],
        ];
        for (const [file, source, command, reason] of cases) {
            const { dir, g, env } = setup({ [file]: source });
            try {
                const x = applyCommand(model, g, { command, arguments: { itemId: ITEM, label: 'fragile' } }, env).generation;
                const s = x.log!.at(-1)!;
                expect(s.outcome, file).toBe('rejected');
                expect(s.rejection?.kind, file).toBe('stub-error');
                expect(s.rejection?.reason, file).toMatch(reason);
                expect(x.individuals, file).toEqual(g.individuals);
            } finally {
                rmSync(dir, { recursive: true, force: true });
            }
        }
    });

    it('give the same log for the same seed, twice', () => {
        const draw = `${AGENT}import type { Function_weight } from '../depot.stub-types.ts';\n\nconst weight: Function_weight = (_args, ctx) => ctx.random.int(1, 1000);\nexport default weight;\n`;
        const { dir, g, env } = setup({ 'weight.ts': draw, 'Listing.projection.ts': listing });
        try {
            const once = () => runUntilQuiet(model, applyCommand(model, g, { command: 'WeighItem', arguments: { itemId: ITEM } }, env).generation, {}, { ...env }).generation;
            const a = once();
            const b = once();
            expect(JSON.stringify(a.log)).toBe(JSON.stringify(b.log));
            expect(a.stubs).toEqual(b.stubs);
            const w = a.log![0].calls![0].result as number;
            expect(w).toBeGreaterThanOrEqual(1);
            // another seed draws another weight
            const c = applyCommand(model, { ...g, recipe: { ...g.recipe!, seed: '12' } }, { command: 'WeighItem', arguments: { itemId: ITEM } }, env).generation;
            expect(c.log![0].calls![0].result).not.toBe(w);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('run with a host that suspends a call and answers it on the next run, as the page does, and give the Node host\'s log', () => {
        const draw = `${AGENT}import type { Function_weight } from '../depot.stub-types.ts';\n\nconst weight: Function_weight = (_args, ctx) => ctx.random.int(1, 1000) + ctx.state.all('Item').length;\nexport default weight;\n`;
        const sources = { 'weight.ts': draw, 'Listing.projection.ts': listing, 'Item.LabelItem.ts': label, 'Scale.ready.ts': ready };
        const { dir, g, env } = setup(sources);
        try {
            const act = (x: Generation, e: RunEnv) => {
                let y = applyCommand(model, x, { command: 'WeighItem', arguments: { itemId: ITEM } }, e).generation;
                y = applyCommand(model, y, { command: 'LabelItem', arguments: { itemId: ITEM, label: 'fragile' } }, e).generation;
                y = applyCommand(model, y, { command: 'CheckItem', arguments: { itemId: ITEM } }, e).generation;
                return runUntilQuiet(model, y, {}, e).generation;
            };
            const byNode = act(g, env);
            // the page's host: the first time a call comes, it suspends (a throw of its own); it answers on the next run
            const node = nodeStubHost(Object.entries(sources).map(([f, source]) => ({ operation: f.replace(/\.ts$/, ''), file: `depot.stubs/${f}`, author: 'agent', source })))!;
            const answered = new Map<string, StubOutcome>();
            const thrown: unknown[] = [];
            let suspends = 0;
            const host: StubHost = {
                has: name => node.has(name),
                call(name, args, ctx) {
                    const key = `${ctx.step}:${name}:${JSON.stringify(args)}`;
                    const hit = answered.get(key);
                    // the page replays what the stub asked for against the real context of the call (stub-runner.js,
                    // `answer`), so the step notes what the stub read (R12.10) on the run that completes, as here
                    if (hit) {
                        expect(node.call(name, args, ctx)).toEqual(hit);
                        return hit;
                    }
                    answered.set(key, node.call(name, args, ctx));
                    // half the suspends are the bundle's marker, half a value of the host's own
                    const signal = suspends++ % 2 ? new StubSuspend(key) : { __stubSuspend: key };
                    thrown.push(signal);
                    throw signal;
                },
            };
            const given: RunEnv = { stubs: host, stubSources: Object.entries(sources).map(([f, source]) => ({ file: `depot.stubs/${f}`, source, sha256: createHash('sha256').update(source).digest('hex') })) };
            let x: Generation | undefined;
            for (let rounds = 0; !x; rounds++) {
                expect(rounds).toBeLessThan(20);
                try {
                    x = act(g, given);
                } catch (e) {
                    // the very throw the host made leaves the action: no catch on the way took it
                    expect(e).toBe(thrown.at(-1));
                }
            }
            expect(suspends).toBe(byNode.log!.flatMap(s => s.calls ?? []).filter(c => c.stub).length);
            expect(JSON.stringify(x.log)).toBe(JSON.stringify(byNode.log));
            expect(x.individuals).toEqual(byNode.individuals);
            // the generation lists the host's stubs as the Node host's: file, digest, author by the first line
            expect(x.stubs).toEqual(byNode.stubs);
            // a card's menu tries with the same host: the suspend leaves operationsOn too, and once answered the menu says what a run would
            const before = suspends;
            let menu: ReturnType<typeof operationsOn> | undefined;
            for (let rounds = 0; !menu; rounds++) {
                expect(rounds).toBeLessThan(5);
                try {
                    menu = operationsOn(model, g, { $ref: 'Item', id: ITEM, $context: 'Stock' }, given);
                } catch (e) {
                    expect(e).toBe(thrown.at(-1));
                }
            }
            expect(suspends).toBeGreaterThan(before);
            expect(menu.operations.find(o => o.operation === 'Check an item')).toMatchObject({ outcome: 'accepted' });
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('the stripper both hosts use', () => {
    it('removes types, type imports and type exports, and refuses what a compiler would turn into code', () => {
        expect(stripTypes("import type { A } from '../x.ts';\nconst f: A = (n: number) => (n as number)! + 1;\nexport type B = A;\nexport default f;\n").replace(/\s+/g, ' ').trim()).toBe('const f = (n) => (n ) + 1; export default f;');
        const refused: [string, string][] = [
            ['enum Unit { Kg }\nexport default () => Unit.Kg;\n', 'it uses an enum, which is not erasable TypeScript'],
            ['namespace N { export const x = 1; }\nexport default () => N.x;\n', 'it uses a namespace that holds code, which is not erasable TypeScript'],
            ['class C { constructor(private x: number) {} }\nexport default () => new C(1);\n', 'it uses a parameter property, which is not erasable TypeScript'],
            ['function d(t: unknown) { return t; }\n@d class C {}\nexport default () => 1;\n', 'it uses a decorator, which is not erasable TypeScript'],
            ["import fs = require('fs');\nexport default () => 1;\n", 'it uses an import alias (import … = …), which is not erasable TypeScript'],
            ['export = 1;\n', 'it uses export =, which is not erasable TypeScript'],
        ];
        for (const [source, reason] of refused) expect(() => stripTypes(source), source).toThrow(reason);
        expect(() => stripTypes('export default () => {;\n')).toThrow(/^it does not parse: /);
        // types only: kept erasable
        for (const ok of ['declare enum U { K }\nexport default 1;\n', 'namespace T { export type X = number; }\nexport default (x: T.X) => x;\n', 'class C { x: number; constructor(x: number) { this.x = x; } }\nexport default 1;\n']) expect(() => stripTypes(ok), ok).not.toThrow();
    });
});

const cli = resolve(root, 'dist/cli.js');
const runCli = (...args: string[]) => {
    const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
    return { code: r.status, out: r.stdout, err: r.stderr };
};

describe('the CLI reads the stubs folder as the API does', () => {
    const domain = resolve(root, 'test/fixtures/stubs/depot.domain.json');
    it('report: --stubs names the folder that holds depot.stubs/, or depot.stubs/ itself, and says when it finds neither', () => {
        const { dir } = setup({ 'weight.ts': weight });
        try {
            for (const flag of [dir, join(dir, 'depot.stubs')]) {
                const r = runCli('report', domain, '--stubs', flag, '--json');
                expect(r.code, r.err).toBe(0);
                const e = (JSON.parse(r.out).elements as { element: string; class: string; codes: string[] }[]).find(x => x.element === 'Item."Weigh an item"');
                expect(e, flag).toMatchObject({ class: 'with a stub', codes: ['OPS-N04', 'OPS-S05'] });
                expect(r.err).not.toMatch(/no depot\.stubs/);
            }
            const r = runCli('report', domain, '--stubs', root, '--json');
            expect(r.code).toBe(0);
            expect(r.err).toContain(`synthesis: no depot.stubs/ in ${root}; every service is answered by its default`);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('run: the stubs beside the generation, or in the folder --stubs names, answer its calls and are listed', () => {
        const { dir, g } = setup({ 'weight.ts': weight });
        const elsewhere = mkdtempSync(join(tmpdir(), 'stubs-gen-'));
        try {
            const cases: [string, string[]][] = [
                [join(dir, 'g.json'), []],
                [join(elsewhere, 'g.json'), ['--stubs', dir]],
                [join(elsewhere, 'g.json'), ['--stubs', join(dir, 'depot.stubs')]],
            ];
            const weigh = JSON.stringify({ command: 'WeighItem', arguments: { itemId: ITEM } });
            for (const [file, flags] of cases) {
                writeFileSync(file, JSON.stringify(g));
                // the output beside the generation it was run on: the listed paths are relative to that folder (R11.7)
                const out = join(dirname(file), 'out.json');
                const r = runCli('run', domain, file, '--out', out, '--command', weigh, ...flags);
                expect(r.code, r.err).toBe(0);
                const x = JSON.parse(readFileSync(out, 'utf8')) as Generation;
                expect(x.log!.at(-1), flags.join(' ')).toMatchObject({ outcome: 'accepted', calls: [{ target: 'weight', result: 14, stub: 'weight' }] });
                const listed = relative(dirname(file), join(dir, 'depot.stubs', 'weight.ts')).split(sep).join('/');
                expect(x.stubs, flags.join(' ')).toEqual([{ operation: 'weight', file: listed, sha256: createHash('sha256').update(weight).digest('hex'), author: 'agent' }]);
                // the next run, without --stubs, finds the listed file from the generation's folder
                const again = runCli('run', domain, out, '--out', out, '--command', weigh);
                expect(again.code, again.err).toBe(0);
                expect(again.err, flags.join(' ')).not.toMatch(/not in/);
                const y = JSON.parse(readFileSync(out, 'utf8')) as Generation;
                // the call names the written version that answered by its digest (R11.7)
                expect(y.log!.at(-1)!.calls, flags.join(' ')).toEqual([{ target: 'weight', arguments: ['Crate of pears'], result: 14, stub: 'weight', stubSha256: createHash('sha256').update(weight).digest('hex') }]);
                expect(y.stubs).toEqual(x.stubs);
            }
            // a listed file that is gone is said, not silently replaced
            const lost = { ...g, stubs: [{ operation: 'weight', file: 'depot.stubs/weight.ts', sha256: 'x', author: 'agent' }] } as Generation;
            writeFileSync(join(elsewhere, 'lost.json'), JSON.stringify(lost));
            const gone = runCli('run', domain, join(elsewhere, 'lost.json'), '--out', join(elsewhere, 'lost-out.json'), '--command', weigh);
            expect(gone.err).toContain(`synthesis: the generation lists depot.stubs/weight.ts for weight, which is not in ${elsewhere}; the default stub answers weight`);
            writeFileSync(join(elsewhere, 'g.json'), JSON.stringify(g));
            const r = runCli('run', domain, join(elsewhere, 'g.json'), '--out', join(elsewhere, 'out.json'), '--command', JSON.stringify({ command: 'WeighItem', arguments: { itemId: ITEM } }), '--stubs', elsewhere);
            expect(r.err).toContain(`synthesis: no depot.stubs/ in ${elsewhere}; every service is answered by its default`);
        } finally {
            rmSync(dir, { recursive: true, force: true });
            rmSync(elsewhere, { recursive: true, force: true });
        }
    });
});

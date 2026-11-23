/**
 * The timeline (src/edits/timeline.ts): the generation as of any step, and what each step did.
 *
 * 1. For every example's starter generation, the state at step k is the same reached by stepping back from the
 *    end, by stepping forward from 0 and by a direct jump, for every k (a dense sample on the long logs), and the
 *    same as `undoStep` repeated from the end (the primitive, on the smaller ones).
 * 2. The state at the last step is the document's individuals; undoing every step leaves only what no step created.
 * 3. An edited generation (its patches as edit steps) steps the same way; before the edits, the generation as made.
 * 4. Exactness: the slots a later inexact step may have set without recording them show their final value.
 * 5. Checks and same values at a step; what a step did.
 * 6. Fast enough to scrub on the largest example.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { generate } from '../src/engine/generate.js';
import { parseScenario } from '../src/scenario/load.js';
import { starterScenario } from '../src/scenario/starter.js';
import { allIndividuals, toGeneration, type Generation, type GenerationIndividual, type GenerationRef } from '../src/emit/generation.js';
import { applyPatch, keyOf, locateAll, type Patch } from '../src/edits/apply.js';
import { undoStep } from '../src/edits/undo.js';
import { timeline, describeStep } from '../src/edits/timeline.js';
import type { DomainModel } from '../src/domain/model.js';
import { ordersDomain } from './helpers.js';

const root = resolve(import.meta.dirname, '..');
const CREATED = '2026-11-10T09:00:00Z';
type Ind = GenerationIndividual;
const fixture = (name: string) => JSON.parse(readFileSync(resolve(root, `test/fixtures/domains/${name}.domain.json`), 'utf8')) as DomainModel;
const starter = (d: DomainModel) => toGeneration(generate(d, starterScenario(d, { until: new Date(Date.UTC(2026, 0, 1)) })), d, { createdAt: CREATED });
const teachingJson = () => JSON.parse(readFileSync(resolve(root, 'examples/orders/teaching.synth.json'), 'utf8'));
const canon = (list: Ind[]) => JSON.stringify([...list].sort((a, b) => keyOf(a).localeCompare(keyOf(b))));
const ref = (i: Ind): GenerationRef => ({ $ref: i.$entity, id: i.$id, ...(i.$context !== undefined ? { $context: i.$context } : {}) });

/** The steps to compare: every one on a short log, a dense sample (and both ends) on a long one. */
function sampleOf(n: number, max = 400): number[] {
    if (n <= max) return Array.from({ length: n + 1 }, (_, k) => k);
    const out = new Set<number>([0, 1, n - 1, n]);
    for (let i = 0; i < max; i++) out.add(Math.round((i * n) / max));
    return [...out].sort((a, b) => a - b);
}

const examples = (): [string, DomainModel, Generation][] => {
    const out: [string, DomainModel, Generation][] = [];
    for (const f of readdirSync(resolve(root, 'test/fixtures/domains')).filter(x => x.endsWith('.domain.json')).sort()) {
        const name = f.replace(/\.domain\.json$/, '');
        const d = fixture(name);
        const g = starter(d);
        if (g.log?.length) out.push([name, d, g]);
    }
    const od = ordersDomain();
    out.push(['teaching', od, toGeneration(generate(od, parseScenario(teachingJson())), od, { createdAt: CREATED, scenario: { inline: teachingJson() } })]);
    return out;
};

describe('the state as of a step does not depend on how the reader got there', () => {
    for (const [name, d, g] of examples()) {
        it(name, () => {
            const n = g.log!.length;
            const ks = sampleOf(n);
            // three timelines, three ways: back from the end one step at a time, forward from 0, jumps in a scrambled order
            const back = timeline(g, d);
            const byBack = new Map<number, string>();
            for (let k = n; k >= 0; k--) {
                const s = back.at(k);
                if (ks.includes(k)) byBack.set(k, JSON.stringify(s));
            }
            const forward = timeline(g, d);
            for (let k = 0; k <= n; k++) {
                const s = forward.at(k);
                if (ks.includes(k)) expect(JSON.stringify(s), `${name} forward to ${k}`).toBe(byBack.get(k));
            }
            const jump = timeline(g, d, { every: 7 });
            const order = [...ks].sort((a, b) => ((a * 7919) % 101) - ((b * 7919) % 101));
            for (const k of order) expect(JSON.stringify(jump.at(k)), `${name} jump to ${k}`).toBe(byBack.get(k));
            // the last step is the document; at 0, nothing a step created exists yet
            expect(back.at(n)).toEqual(g.individuals);
            const created = new Set(g.log!.flatMap(s => s.created ?? []).map(r => keyOf(r)));
            const atZero = locateAll(back.at(0)).map(l => keyOf(l.ind));
            expect(atZero.filter(k => created.has(k))).toEqual([]);
            const everExisted = new Set([...locateAll(g.individuals!).map(l => keyOf(l.ind)), ...g.log!.flatMap(s => s.removed ?? []).flatMap(r => locateAll([r]).map(l => keyOf(l.ind)))]);
            expect(atZero.every(k => everExisted.has(k))).toBe(true);
            expect(locateAll(g.individuals!).filter(l => !created.has(keyOf(l.ind)) && !l.trail.length).length).toBe(back.at(0).length);
        });
    }

    it('is undoStep repeated from the end, at every step (the primitive, on the smaller examples)', () => {
        for (const [name, d, g] of examples().filter(([, , x]) => x.individuals!.length <= 500 && x.log!.length <= 700)) {
            const t = timeline(g, d);
            let state = g.individuals!;
            for (let k = g.log!.length; k >= 0; k--) {
                expect(canon(t.at(k)), `${name} at ${k}`).toBe(canon(state));
                if (k > 0) state = undoStep(state, g.log![k - 1], d);
            }
        }
    });
});

describe('an edited generation steps the same way', () => {
    const d = ordersDomain();
    const base = toGeneration(generate(d, parseScenario(teachingJson())), d, { createdAt: CREATED, scenario: { inline: teachingJson() } });
    const of = (g: Generation, e: string) => g.individuals!.filter(i => i.$entity === e);
    const AT = '2026-11-10T10:00:00Z';
    let g = base;
    const patches: Patch[] = [
        { op: 'set', target: ref(of(g, 'Product')[0]), path: 'name', value: 'Lamp' },
        // a line is a child entity of its order (orders after M3): removed as a target of its own
        { op: 'remove', target: ref((of(g, 'Order')[0].lines as GenerationIndividual[])[0]) },
        { op: 'add', target: { $ref: 'Customer', id: '00000000-0000-4000-8000-000000000001' }, value: { $entity: 'Customer', $id: '00000000-0000-4000-8000-000000000001', name: 'Nadia', email: { value: 'nadia@example.org' }, status: 'active', createdAt: '2025-06-02T00:00:00Z' } },
        { op: 'remove', target: ref(of(g, 'Product')[2]) },
        { op: 'relink', target: ref(of(g, 'Order')[1]), path: 'customer', value: ref(of(g, 'Customer')[0]) },
    ];
    for (const p of patches) {
        const r = applyPatch(g, d, { ...p, at: AT });
        if (!r.ok) throw new Error(r.reason);
        g = r.generation;
    }

    it('three ways to every step; before the edits, the generation as it was made; at the end, the edited one', () => {
        const n = g.log!.length;
        const m = base.log!.length;
        expect(n).toBe(m + patches.length);
        const back = timeline(g, d);
        const seen = new Map<number, string>();
        for (let k = n; k >= 0; k--) seen.set(k, JSON.stringify(back.at(k)));
        const fwd = timeline(g, d);
        for (let k = 0; k <= n; k++) expect(JSON.stringify(fwd.at(k)), `forward ${k}`).toBe(seen.get(k));
        const jump = timeline(g, d, { every: 3 });
        for (const k of [n, 0, m, Math.floor(m / 2), n - 1, m + 2, 1]) expect(JSON.stringify(jump.at(k)), `jump ${k}`).toBe(seen.get(k));
        expect(back.at(n)).toEqual(g.individuals);
        // the deleted product exists again before its edit step; the added customer does not
        expect(canon(back.at(m))).toBe(canon(base.individuals!));
        // and every edit step undone gives what undoStep gives
        let state = g.individuals!;
        for (let k = n; k >= m; k--) {
            expect(canon(back.at(k))).toBe(canon(state));
            if (k > m) state = undoStep(state, g.log![k - 1], d);
        }
    });

    it('says which instances do not exist yet at a step, and which no longer do', () => {
        const t = timeline(g, d);
        const n = g.log!.length;
        const m = base.log!.length;
        const created = new Set(g.log!.flatMap(x => x.created ?? []).map(r => `${r.$ref}:${String(r.id)}`));
        expect(t.absentAt(0).notYet.sort()).toEqual([...created].sort());
        expect(t.absentAt(0).gone).toEqual([]);
        // at the end the product the edit deleted is gone, the customer it added exists
        const removedProduct = `Product:${String(of(base, 'Product')[2].$id)}`;
        expect(t.absentAt(n)).toEqual({ notYet: [], gone: [removedProduct] });
        expect(t.absentAt(m + 2).notYet).toContain('Customer:00000000-0000-4000-8000-000000000001');
        expect(t.absentAt(m + 3).notYet).not.toContain('Customer:00000000-0000-4000-8000-000000000001');
        // the generation at k as one document: the whole log, the cursor at k, the state and the checks of k
        const at = t.generationAt(m);
        expect(at.log).toBe(g.log);
        expect(at.view).toEqual({ cursor: m });
        expect(at.individuals).toEqual(t.at(m));
        expect(at.checks).toEqual(t.checksAt(m).checks);
        expect(t.generationAt(n).checks).toEqual(g.checks);
    });

    it('describes an edit step with the patch it applied, and its changes with before and after', () => {
        const t = timeline(g, d);
        const last = t.describe(g.log!.length);
        expect(last).toMatchObject({ kind: 'edit', exact: true, patch: { op: 'relink', path: 'customer' }, about: ref(of(g, 'Order')[1]) });
        expect(last.changes).toEqual([expect.objectContaining({ path: 'customer', recorded: true, after: ref(of(g, 'Customer')[0]) })]);
        const removal = t.describe(base.log!.length + 4);
        expect(removal.removed.map(r => r.key)).toEqual([`Product:${String(of(base, 'Product')[2].$id)}`]);
        const added = t.describe(base.log!.length + 3);
        expect(added.created).toEqual([{ ref: { $ref: 'Customer', id: '00000000-0000-4000-8000-000000000001' }, key: 'Customer:00000000-0000-4000-8000-000000000001' }]);
    });
});

describe('exactness, checks, same values and what a step did', () => {
    const d = ordersDomain();
    const g = toGeneration(generate(d, parseScenario(teachingJson())), d, { createdAt: CREATED, scenario: { inline: teachingJson() } });
    const t = timeline(g, d);
    const n = g.log!.length;

    it('on generated data, the slots a later inexact step sets without recording them show their final value, and the pane can say so', () => {
        // as written, every orders operation sets what synthy knows (now(), literals): everything is exact
        for (const i of g.individuals!) for (const k of [0, Math.floor(n / 2)]) expect(t.asAtEnd(k, ref(i))).toEqual([]);
        // a model whose "Ship a confirmed order" sets shippedAt from its command, a log that does not record it
        const opaque = ordersDomain();
        const order = ([...((opaque.modules![0].definitions!.entities ?? []) as unknown[]), ...((opaque.modules![0].definitions!.aggregates ?? []) as unknown[])] as { name: string; operations?: { name: string; detail?: { kind?: string; assignments?: { field: string; value: unknown }[] }[] }[] }[]).find(e => e.name === 'Order')!;
        const ship = order.operations!.find(o => o.name === 'Ship a confirmed order')!;
        for (const x of ship.detail ?? []) if (x.kind === 'sets') for (const a of x.assignments ?? []) if (a.field === 'shippedAt') a.value = { path: 'command.shippedAt' };
        const log = g.log!.map(s => (s.operation === 'Ship a confirmed order' ? { ...s, changes: (s.changes ?? []).filter(c => c.path !== 'shippedAt') } : s));
        const g2 = { ...g, log };
        const t2 = timeline(g2, opaque);
        const shipStep = log.find(s => s.operation === 'Ship a confirmed order')!;
        expect(t2.asAtEnd(shipStep.step - 1, shipStep.about!)).toEqual(['shippedAt']);
        expect(t2.asAtEnd(shipStep.step, shipStep.about!)).toEqual([]);
        // every instance at once, by key; and the step itself says what it may have set unrecorded
        const key = `Order:${String(shipStep.about!.id)}`;
        expect(t2.inexactAt(shipStep.step - 1)[key]).toEqual(['shippedAt']);
        expect(t2.inexactAt(shipStep.step)[key]).toBeUndefined();
        expect(t2.describe(shipStep.step).unrecorded).toEqual([{ key, slots: ['shippedAt'] }]);
        expect(t2.describe(shipStep.step).touched).toContain(key);
        // the state field is exact all the same: the transition puts it back
        const before = t2.at(shipStep.step - 1).find(i => i.$id === shipStep.about!.id)!;
        expect(before.status).toBe(shipStep.transition!.from);
        expect(describeStep(g2, opaque, shipStep.step).exact).toBe(false);
    });

    it('a rule that reads a slot an operation sets from its command is not decided before that step, and decided from it', () => {
        // the case a large private story met, on the orders: "Ship a confirmed order" sets shippedAt from its command, the log does not
        // record it; a rule of the order reads shippedAt. Before the step, the order shows the final shippedAt, a
        // value it did not have then: the slot is not held, so the rule is not decided (never judged on the final value)
        const opaque = ordersDomain();
        const order = ([...((opaque.modules![0].definitions!.entities ?? []) as unknown[]), ...((opaque.modules![0].definitions!.aggregates ?? []) as unknown[])] as { name: string; invariants?: unknown[]; operations?: { name: string; detail?: { kind?: string; assignments?: { field: string; value: unknown }[] }[] }[] }[]).find(e => e.name === 'Order')!;
        const ship = order.operations!.find(o => o.name === 'Ship a confirmed order')!;
        for (const x of ship.detail ?? []) if (x.kind === 'sets') for (const a of x.assignments ?? []) if (a.field === 'shippedAt') a.value = { path: 'command.shippedAt' };
        order.invariants = [...(order.invariants ?? []), { name: 'shippedAfterCreation', description: 'An order ships after it is created', expression: { left: { path: 'shippedAt' }, op: '>=', right: { path: 'createdAt' } }, enforcement: 'rejection' }];
        const log = g.log!.map(s => (s.operation === 'Ship a confirmed order' ? { ...s, changes: (s.changes ?? []).filter(c => c.path !== 'shippedAt') } : s));
        const g2: Generation = { ...g, log };
        const t2 = timeline(g2, opaque);
        const shipStep = log.find(s => s.operation === 'Ship a confirmed order')!;
        const about = [shipStep.about!];
        const name = 'Order.shippedAfterCreation';
        const rule = (k: number) => {
            const r = t2.checksAt(k, { about });
            return { check: r.checks.find(c => c.source?.name === name), undecided: r.unreadable.find(u => u.source.name === name) };
        };
        const before = rule(shipStep.step - 1);
        expect(before.check).toBeUndefined();
        expect(before.undecided?.reason).toBe('at this step, the shippedAt of some Order shows its final value, not the one it had then');
        // a program reads why: not decided at this step, the slot and the instance
        expect(before.undecided).toMatchObject({ cause: 'inexact-at-step', slot: 'shippedAt', instances: 1, about: [expect.objectContaining({ $ref: 'Order', id: shipStep.about!.id })] });
        const from = rule(shipStep.step);
        expect(from.check).toMatchObject({ holds: true });
        expect(from.undecided).toBeUndefined();
        // the same in the document a converter draws at that step
        const drawn = (k: number) => (t2.generationAt(k).checks ?? []).some(c => keyOf(c.about) === keyOf(shipStep.about!) && c.source?.name === name);
        expect(drawn(shipStep.step - 1)).toBe(false);
        expect(drawn(shipStep.step)).toBe(true);
        // the fixture the pane checks the same case on: the model, and a generation whose log omits the command's value
        const fixture = (f: string) => JSON.parse(readFileSync(resolve(root, `test/fixtures/inexact/${f}`), 'utf8'));
        const fg = fixture('orders-ship.generation.json') as Generation;
        const fd = fixture('orders-ship.domain.json') as DomainModel;
        const ft = timeline(fg, fd);
        const fship = fg.log!.find(s => s.operation === 'Ship a confirmed order')!;
        expect(fship.changes!.some(c => c.path === 'shippedAt')).toBe(false);
        expect(ft.checksAt(fship.step - 1, { about: [fship.about!] }).unreadable.find(u => u.source.name === name)).toMatchObject({ cause: 'inexact-at-step', slot: 'shippedAt' });
        expect(ft.checksAt(fship.step, { about: [fship.about!] }).checks.find(c => c.source?.name === name)).toMatchObject({ holds: true });
        // and the state the pane shows keeps the final value, marked as such: only the rules leave it unheld
        expect(t2.at(shipStep.step - 1).find(i => i.$id === shipStep.about!.id)!.shippedAt).toBeDefined();
    });

    it("checks at a step are the model's rules on that state, at the step's instant; the document's own only at the last step", () => {
        g.checks!.push({ about: ref(g.individuals![0]), label: 'an author note', holds: true, source: { kind: 'note', name: 'author' } });
        const t3 = timeline(g, d);
        const atEnd = t3.checksAt(n);
        expect(atEnd.final).toBe(true);
        expect(atEnd.checks).toBe(g.checks);
        const mid = Math.floor(n / 2);
        const there = t3.checksAt(mid);
        expect(there.final).toBe(false);
        expect(there.checks.some(c => c.source?.kind === 'note')).toBe(false);
        // only about instances that exist then
        // (the instances of their own, nested ones included: a line is a child entity of its order)
        const existing = new Set(allIndividuals({ individuals: t3.at(mid) }).map(x => keyOf(x.individual)));
        expect(there.checks.every(c => existing.has(keyOf(c.about)))).toBe(true);
        // `now` is the step's instant: an order's estimated delivery is judged against it
        expect(t3.instantOf(mid)).toBe(g.log![mid - 1].at);
        const subject = t3.at(mid).find(i => i.$entity === 'Order') ?? t3.at(mid)[0];
        const one = t3.checksAt(mid, { about: [ref(subject)] });
        // about the instance and what it owns (an order's `every line` rule is written about each line)
        const own = new Set(allIndividuals({ individuals: [subject] }).map(x => keyOf(x.individual)));
        expect(one.checks.length).toBeGreaterThan(0);
        expect(one.checks.every(c => own.has(keyOf(c.about)))).toBe(true);
        g.checks!.pop();
    });

    it('same values hold at a step only between instances that exist then, with values that are the same then', () => {
        expect(t.sameValuesAt(n)).toEqual(g.sameValues);
        const payments = g.individuals!.filter(i => i.$entity === 'Payment');
        const firstPayment = Math.min(...g.log!.filter(s => (s.created ?? []).some(r => r.$ref === 'Payment')).map(s => s.step));
        expect(t.sameValuesAt(firstPayment - 1).some(sv => sv.from.$ref === 'Payment')).toBe(false);
        expect(t.sameValuesAt(n).filter(sv => sv.from.$ref === 'Payment')).toHaveLength(payments.length);
    });

    it('describes a step: its instance, operation, command, transition, changes before and after, what it created, its events and cause', () => {
        const created = g.log!.find(s => (s.created ?? []).length && s.transition)!;
        const dsc = t.describe(created.step);
        expect(dsc).toMatchObject({ step: created.step, at: created.at, kind: 'command', operation: created.operation, outcome: 'accepted', transition: created.transition, exact: false });
        expect(dsc.created.map(c => c.ref)).toEqual(created.created);
        expect(dsc.aboutKey).toBe(`${created.about!.$ref}:${String(created.about!.id)}`);
        const changing = g.log!.find(s => s.transition && s.transition.from !== '[*]' && (s.changes ?? []).length)!;
        const c = t.describe(changing.step);
        for (const ch of c.changes) {
            // before: the value in the state at k − 1
            const prev = t.at(changing.step - 1).find(i => keyOf(i) === keyOf(ch.target))!;
            expect(ch.before).toEqual(prev[ch.path] ?? null);
            expect(ch.after).toEqual(changing.changes!.find(x => x.path === ch.path)!.to);
        }
        // a step caused by another: the earlier step and its event; and the other way round
        const caused = g.log!.find(s => s.causedBy);
        if (caused) {
            const x = t.describe(caused.step);
            expect(x.causedBy).toMatchObject({ step: caused.causedBy!.step, ...(caused.causedBy!.event ? { event: caused.causedBy!.event } : {}) });
            const cause = g.log![caused.causedBy!.step - 1];
            if (cause.about) expect(x.causedBy!.aboutKey).toBe(`${cause.about.$ref}:${String(cause.about.id)}`);
            expect(t.describe(caused.causedBy!.step).causes).toContain(caused.step);
        }
        expect(() => t.describe(0)).toThrow(/no step 0/);
        expect(() => t.at(n + 1)).toThrow(/cursor runs from 0/);
    });

    it('describes a refused command: the precondition, its condition, the state, the reason', () => {
        const [, rd, rg] = examples().find(([name]) => name === 'ride-management')!;
        const refused = rg.log!.find(s => s.outcome === 'rejected')!;
        const x = timeline(rg, rd).describe(refused.step);
        expect(x.outcome).toBe('rejected');
        expect(x.rejection).toEqual(refused.rejection);
        expect(x.rejection!.precondition ?? x.rejection!.reason).toBeTruthy();
        expect(x.changes).toEqual([]);
    });
});

describe('fast enough to scrub', () => {
    it('on the largest example: a jump, a step back, a step forward each in a few milliseconds', () => {
        const d = fixture('url-shortener');
        const g = starter(d);
        const t = timeline(g, d);
        const n = g.log!.length;
        let t0 = performance.now();
        t.at(0);
        const sweep = performance.now() - t0;
        expect(sweep).toBeLessThan(2000);
        t0 = performance.now();
        for (let i = 0; i < 50; i++) t.at(Math.floor((i * 7919) % (n + 1)));
        const jump = (performance.now() - t0) / 50;
        t0 = performance.now();
        for (let k = n; k > n - 200; k--) t.at(k);
        const back = (performance.now() - t0) / 200;
        t0 = performance.now();
        for (let k = 0; k < 200; k++) t.at(k);
        const fwd = (performance.now() - t0) / 200;
        expect(jump).toBeLessThan(20);
        expect(back).toBeLessThan(5);
        expect(fwd).toBeLessThan(20);
    });
});

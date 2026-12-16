/**
 * A plausible new individual of a class, for an editor's "add an instance" (GENERATION-METAMODEL.md, Patch,
 * add), so that the card it makes does not open full of ✗:
 *
 *   proposeIndividual(generation, domain, 'Customer', { seed }) → { ok, individual, patch } | { ok: false, reason }
 *
 * - a fresh identity of the identity's type (the next integer for an integer; drawn, and drawn again while
 *   taken, otherwise);
 * - its required slots drawn as synthy's generators draw them: the kinds and patterns of text fields, bounds,
 *   declared defaults, value types with their invariants, the scenario's word lists and rules when the
 *   generation's recipe carries its scenario;
 * - the initial state of its machine on the state field;
 * - its optional slots null, its lists and owned collections empty (an owned collection of values the model
 *   requires gets the elements its minimum asks for);
 * - no reference invented beyond those the model requires: a required one names an instance the generation
 *   holds, of a class it accepts, drawn; when there is none it stays null.
 *
 * `patch` is the `add` that brings it: of its own, or, for a child entity, into its owner's collection (`owner`).
 * Pure and browser-safe; the same seed gives the same individual.
 */
import { idText } from '../emit/instances.js';
import { DomainIndex, lowerFirst, parseCardinality, type FieldConstraints } from '../domain/index.js';
import { asEquality, parseExpr } from '../domain/expr.js';
import { getPath, setPath } from '../engine/eval.js';
import type { RollupPlan } from '../engine/plan.js';
import type { DomainModel, FieldModel } from '../domain/model.js';
import type { Generation, GenerationIndividual, GenerationRef } from '../emit/generation.js';
import { instantText } from '../emit/generation.js';
import { check } from '../check/index.js';
import { genField, genValue, applyValueInvariants, type FieldSite, type GenContext } from '../engine/values.js';
import { Anchor } from '../rng/anchor.js';
import { parseScenario } from '../scenario/load.js';
import { starterScenario } from '../scenario/starter.js';
import { Vocabulary } from '../vocab/index.js';
import { applyPatch, clockOf, findAll, keyOf, locateAll, resolverOf, type Patch } from './apply.js';
import { evaluateChecks } from '../rules/checks.js';
import { acceptsOf, describeSlots, ownedCollectionName, type SlotDescription } from './slots.js';

type Ind = GenerationIndividual;
type Obj = Record<string, unknown>;

export interface ProposeOptions {
    /** The draws' seed. Default: the class and the number of its individuals, so the next proposal differs. */
    seed?: string | number;
    /** For a child entity: the instance whose collection it goes into. */
    owner?: GenerationRef;
    /** The bounded context of the new individual, when two contexts declare the class. */
    context?: string;
    at?: string;
    by?: string;
}

export type ProposeResult = { ok: true; individual: Ind; patch: Patch } | { ok: false; reason: string };

const isPlain = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** What a proposal draws with: the recipe's scenario planned (its word lists, rules, kinds, rollups), else the model's starter. */
interface Drawing {
    ctx: Omit<GenContext, 'asOf'>;
    rollups: Map<string, RollupPlan[]>;
}
const drawings = new WeakMap<DomainIndex, Map<string, Drawing | null>>();

function drawingFor(index: DomainIndex, generation: Generation): Drawing | undefined {
    let byRecipe = drawings.get(index);
    if (!byRecipe) drawings.set(index, (byRecipe = new Map()));
    const inline = generation.recipe?.scenario?.inline;
    const key = inline ? JSON.stringify(inline) : '';
    if (!byRecipe.has(key)) {
        let made: Drawing | null = null;
        try {
            const scenario = inline ? parseScenario(inline) : starterScenario(index);
            const plan = check(index, scenario).plan;
            if (plan) {
                made = {
                    ctx: { index, horizon: plan.horizon, nullRate: 0, decimals: plan.decimals, vocabulary: plan.vocabulary ?? Vocabulary.resolve(), words: plan.words, hints: plan.hints, rules: plan.rules, grammars: plan.grammars, typed: plan.typed },
                    rollups: new Map(plan.order.map(ep => [ep.name, ep.rollupsAsParent])),
                };
            }
        } catch {
            made = null;
        }
        byRecipe.set(key, made);
    }
    return byRecipe.get(key) ?? undefined;
}

/**
 * A plausible new individual of `cls` and the `add` that brings it (see the module comment). A draw that breaks a
 * rule of the model (an order whose lines add up beyond its cap) is drawn again, up to twelve times, and the draw
 * that breaks the fewest is kept. An agreement is not counted: it needs other instances the add does not bring.
 */
export function proposeIndividual(generation: Generation, domain: DomainModel | DomainIndex, cls: string, options: ProposeOptions = {}): ProposeResult {
    const index = domain instanceof DomainIndex ? domain : new DomainIndex(domain);
    const seed = options.seed ?? `${cls}:${locateAll(generation.individuals ?? []).filter(l => l.ind.$entity === cls && (l.ind.$context ?? '') === (options.context ?? '')).length + 1}`;
    let best: { result: ProposeResult & { ok: true }; broken: number } | undefined;
    for (let k = 0; k < 12; k++) {
        const r = draw(generation, index, cls, { ...options, seed: k ? `${String(seed)}#${k}` : seed });
        if (!r.ok) return r;
        const applied = applyPatch(generation, index, r.patch, { at: clockOf(generation), evaluate: false });
        if (!applied.ok) return { ok: false, reason: `the individual proposed does not fit: ${applied.reason}` };
        const ref: GenerationRef = { $ref: cls, id: r.individual.$id, ...(r.individual.$context !== undefined ? { $context: r.individual.$context } : {}) };
        // an agreement needs other instances (a payment for the new order): no draw of this one makes it hold
        const broken = evaluateChecks(applied.generation, index, { about: [ref] }).checks.filter(c => !c.holds && c.source?.kind !== 'agreement').length;
        if (!best || broken < best.broken) best = { result: r, broken };
        if (!broken) break;
    }
    return best!.result;
}

/** One draw. `nested`: a child drawn inside a new owner (no owner to look up; `offset` keeps sibling integer identities apart). */
function draw(generation: Generation, index: DomainIndex, cls: string, options: ProposeOptions, nested?: { offset: number; depth: number }): ProposeResult {
    const c = index.rowSource(cls);
    if (!c || c.kind === 'value') return { ok: false, reason: `the model declares no entity ${cls}` };
    const individuals = generation.individuals ?? [];
    const located = locateAll(individuals);

    // where it goes: its own, or the collection of its owner
    const ownerClass = [...index.entities.values()].find(o => (o.entities ?? []).includes(cls));
    let owner: { ref: GenerationRef; slot: string } | undefined;
    if (ownerClass && !nested) {
        if (!options.owner) return { ok: false, reason: `${cls} is a child entity of ${ownerClass.name}: give the owner it goes into` };
        const found = findAll(located, options.owner);
        if (found.length !== 1) return { ok: false, reason: `${options.owner.$ref}:${idText(options.owner.id)} is ${found.length ? 'ambiguous: give its $context' : 'not among the individuals'}` };
        const o = found[0].ind;
        // the collection that holds the class in this owner: the owner's name for it, else the model's or a generator's
        const slot = describeSlots(index, o.$entity, o as Obj).find(d => d.owned?.of === 'entity' && d.owned.holds === cls)?.name ?? ownedCollectionName(index, index.rowSource(o.$entity)!, cls);
        owner = { ref: { $ref: o.$entity, id: o.$id, ...(o.$context !== undefined ? { $context: o.$context } : {}) }, slot };
    }

    const now = new Date(clockOf(generation));
    const drawing = drawingFor(index, generation);
    const base = drawing?.ctx;
    const horizon = generation.recipe?.horizon ? { from: new Date(generation.recipe.horizon.from), to: new Date(generation.recipe.horizon.to) } : { from: new Date(now.getTime() - 365 * 86_400_000), to: now };
    const ctx: GenContext = base ? { ...base, asOf: now } : { index, horizon, asOf: now, nullRate: 0, decimals: 2, vocabulary: Vocabulary.resolve() };
    const sameClass = located.filter(l => l.ind.$entity === cls && (l.ind.$context ?? '') === (options.context ?? ''));
    const anchor = new Anchor(options.seed ?? `${cls}:${sameClass.length + 1}`);
    const rng = anchor.stream('propose', cls);
    const row: Obj = {};
    let persona: ReturnType<Vocabulary['persona']> | undefined;
    const site: FieldSite = { entity: cls, prefix: [], persona: () => (persona ??= (ctx.vocabulary ?? Vocabulary.resolve()).persona(anchor.stream('persona'))), defaults: true, row: () => row };

    // a fresh identity
    const taken = new Set(sameClass.map(l => idText(l.ind.$id)));
    let id: string | number | undefined;
    if (c.identity) {
        const t = index.typeOf(c.identity.type);
        if (t.kind === 'primitive' && (t.primitive === 'int' || t.primitive === 'long')) id = Math.max(0, ...sameClass.map(l => Number(l.ind.$id)).filter(Number.isFinite)) + 1 + (nested?.offset ?? 0);
        else {
            const field = { name: c.identity.name, type: c.identity.type, constraints: ['required'] } as FieldModel;
            for (let k = 0; k < 20 && id === undefined; k++) {
                const v = genField(field, c, rng, ctx, site);
                const text = isPlain(v) ? Object.values(v).map(x => (x instanceof Date ? instantText(x) : String(x))).join(' ') : v instanceof Date ? instantText(v) : v === null || v === undefined ? undefined : String(v);
                if (text !== undefined && text !== '' && !taken.has(text)) id = text;
            }
        }
    }
    if (id === undefined) {
        let n = sameClass.length + 1;
        while (taken.has(`${cls}-${n}`)) n++;
        id = `${cls}-${n}`;
    }

    // its slots
    const slots = new Map(describeSlots(index, cls).map(d => [d.name, d]));
    const pinned: Obj = {};
    for (const f of c.fields ?? []) {
        if (f.name === c.identity?.name) continue;
        const d = slots.get(f.name);
        if (!d) continue;
        const k: FieldConstraints = index.constraintsOf(f);
        const optional = !!k.optional && !k.required;
        if (d.kind === 'reference') {
            row[f.name] = pick(d, optional ? 0 : 1);
            pinned[f.name] = true;
            continue;
        }
        if (d.kind === 'owned' || d.kind === 'list') {
            row[f.name] = d.kind === 'owned' && d.owned!.min > 0 ? Array.from({ length: d.owned!.min }, (_, k) => element(d, k)) : [];
            continue;
        }
        if (optional && k.default === undefined) {
            row[f.name] = null;
            continue;
        }
        const v = genField(f, c, rng, ctx, site);
        row[f.name] = v === undefined ? null : v;
    }
    for (const r of c.references ?? []) {
        const d = slots.get(r.name);
        if (!d) continue;
        const card = parseCardinality(r.cardinality);
        if (d.kind === 'reference') row[r.name] = pick(d, card.min);
        else if (d.kind === 'owned') row[r.name] = card.min > 0 ? Array.from({ length: card.min }, (_, k) => element(d, k)) : [];
        else if (d.kind === 'value') row[r.name] = card.min > 0 ? genValue(index.values.get(r.target)!, rng, ctx, {}, { ...site, prefix: [r.name] }) : null;
        pinned[r.name] = true;
    }
    // the collections of child entities no slot names: empty, under the name a generator gives them
    for (const d of slots.values()) if (d.kind === 'owned' && d.owned!.of === 'entity' && !(d.name in row)) row[d.name] = [];
    // the initial state of its machine
    for (const sm of c.stateMachines ?? []) {
        const b = index.stateBinding(c, sm);
        const start = (sm.transitions ?? []).find(t => t.from === '[*]')?.to;
        if (b && start) {
            row[b.field.name] = b.literalOf[start] ?? start;
            pinned[b.field.name] = true;
        }
    }
    // its own equalities and bounds (a value type's are made by genValue)
    applyValueInvariants(c, row, ctx, pinned);
    // the scenario's rollups over its owned elements (an order's total, the sum of its lines' totals)
    for (const ru of drawing?.rollups.get(cls) ?? []) {
        const d = [...slots.values()].find(x => x.kind === 'owned' && x.owned!.holds === ru.child);
        const list = d ? row[d.name] : undefined;
        if (!Array.isArray(list)) continue;
        const sum = list.reduce((t: number, x) => t + Number(getPath(x as Obj, ru.childPath) ?? 0), 0);
        setPath(row, ru.parentPath, Number(sum.toFixed(ctx.decimals)));
    }
    // an equality through a reference it holds (a payment's amount, its order's total): the value the instance named holds
    const resolve = resolverOf(located);
    for (const { inv } of index.invariantsOf(c)) {
        const eq = asEquality(parseExpr(inv.expression));
        if (!eq || eq.rhs.k !== 'path') continue;
        const binders = new Set([cls, lowerFirst(cls), ...(inv.params ?? []).filter(p => p.split(':')[1]?.trim() === cls).map(p => p.split(':')[0].trim())]);
        const strip = (path: string) => {
            const segs = path.split('.');
            return binders.has(segs[0]) && segs.length > 1 ? segs.slice(1) : segs;
        };
        const lhs = strip(eq.lhs);
        const rhs = strip(eq.rhs.path);
        const via = slots.get(rhs[0]);
        if (pinned[lhs[0]] && lhs[0] !== rhs[0]) continue;
        if (!via || via.kind !== 'reference' || via.reference!.several || rhs.length < 2 || !slots.has(lhs[0])) continue;
        const r = row[rhs[0]] as GenerationRef | null;
        const k = r ? resolve(r) : undefined;
        const target = k ? located.find(l => keyOf(l.ind) === k)?.ind : undefined;
        const v = target ? getPath(target as Obj, rhs.slice(1)) : undefined;
        if (v !== undefined && v !== null) setPath(row, lhs, JSON.parse(JSON.stringify(v)));
    }

    const individual: Ind = { $entity: cls, $id: id, ...(options.context !== undefined ? { $context: options.context } : {}) };
    for (const [name, d] of slots) if (!d.identity && !name.startsWith('$') && name in row) individual[name] = spell(d, row[name]);
    const extras = { ...(options.at ? { at: options.at } : {}), ...(options.by ? { by: options.by } : {}) };
    const patch: Patch = owner
        ? { op: 'add', target: owner.ref, path: owner.slot, value: individual, ...extras }
        : { op: 'add', target: { $ref: cls, id, ...(options.context !== undefined ? { $context: options.context } : {}) }, value: individual, ...extras };
    return { ok: true, individual, patch };

    /** A reference the model requires: instances the generation holds, of a class it accepts, drawn; none otherwise. */
    function pick(d: SlotDescription, min: number): unknown {
        const several = d.reference!.several;
        if (min <= 0) return several ? [] : null;
        const accepts = new Set(d.reference!.accepts.length ? d.reference!.accepts : acceptsOf(index, d.type).accepts);
        const pool = located.filter(l => accepts.has(l.ind.$entity) && !l.trail.length).map(l => l.ind);
        if (!pool.length) return several ? [] : null;
        const refOf = (i: Ind): GenerationRef => ({ $ref: i.$entity, id: i.$id, ...(i.$context !== undefined ? { $context: i.$context } : {}) });
        if (!several) return refOf(pool[rng.int(0, pool.length - 1)]);
        const chosen = new Map<string, Ind>();
        while (chosen.size < Math.min(min, pool.length)) {
            const i = pool[rng.int(0, pool.length - 1)];
            chosen.set(keyOf(i), i);
        }
        return [...chosen.values()].map(refOf);
    }

    /** One element of an owned collection the model requires: a value drawn with its invariants, or a child individual drawn as this one is. */
    function element(d: SlotDescription, k: number): unknown {
        if (d.owned!.of === 'entity') {
            if ((nested?.depth ?? 0) >= 3) return undefined;
            const child = draw(generation, index, d.owned!.holds, { seed: `${String(options.seed)}/${d.name}/${k}`, ...(options.context !== undefined ? { context: options.context } : {}) }, { offset: k, depth: (nested?.depth ?? 0) + 1 });
            return child.ok ? child.individual : undefined;
        }
        const vt = index.values.get(d.owned!.holds);
        return vt ? genValue(vt, rng, ctx, {}, { ...site, prefix: [d.name] }) : {};
    }
}

/** A drawn value in the spelling of an individual: dates and instants as text, decimals with six at most, values by member. */
function spell(d: SlotDescription, v: unknown): unknown {
    const listy = d.kind === 'list' || d.kind === 'owned' || (d.kind === 'reference' && d.reference!.several);
    if (v === null || v === undefined) return listy ? [] : null;
    if (v instanceof Date) return d.kind === 'date' ? v.toISOString().slice(0, 10) : instantText(v);
    switch (d.kind) {
        case 'integer':
            return typeof v === 'number' ? Math.trunc(v) : v;
        case 'decimal':
            return typeof v === 'number' ? Number(v.toFixed(6)) : v;
        case 'text':
            return typeof v === 'string' ? v : String(v);
        case 'value': {
            if (!isPlain(v)) return v;
            const out: Obj = {};
            for (const m of d.members ?? []) out[m.name] = spell(m, v[m.name]);
            return out;
        }
        case 'owned':
            return Array.isArray(v) ? v.filter(x => x !== undefined).map(x => (d.owned!.element ? spell(d.owned!.element, x) : x)) : [];
        case 'list':
            return Array.isArray(v) ? v.map(x => spell(d.list!.element, x)) : [];
        default:
            return v;
    }
}


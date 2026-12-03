/**
 * Inferred fields, planned (ROADMAP, M15): each `vocabulary.infers` entry resolved against the model and the plan,
 * and refused where it would let a language model decide a fact. An inferred field is a leaf: a text field of the
 * entity itself, neither its identity nor unique, that no rule reads. A rule may ask whether it is defined (the
 * deterministic pass decides that), never what it says.
 */
import { placeholdersOf, renderPrompt } from './prompt.js';
import type { Conflicts } from '../check/conflicts.js';
import { DomainIndex, type FieldConstraints } from '../domain/index.js';
import type { ConstructModel } from '../domain/model.js';
import type { EntityPlan } from '../engine/plan.js';
import type { Infer, Scenario } from '../scenario/model.js';

/** A value a prompt carries: where the row finds it. */
export interface InferSource {
    /** The placeholder as the prompt writes it. */
    path: string;
    /** The entity whose table stores the value: the row's own, its `per` parent's, or the one a reference reaches. */
    entity: string;
    table: string;
    column: string;
    /** The column of the row that names the other row, when the value is not the row's own. */
    through?: string;
    /** The given file that supplies the column, when one does: its values leave the machine with the prompt. */
    given?: string;
}

export interface InferPlan {
    field: string;
    entity: string;
    table: string;
    column: string;
    prompt: string;
    shape: 'pool' | 'row';
    /** pool: the texts written for each combination of values. */
    count: number;
    /** row: the most texts asked for. */
    limit?: number;
    sources: InferSource[];
    /** What a text must hold to stand in the field. */
    bounds: { minLength?: number; maxLength?: number; pattern?: string };
    optional: boolean;
    /** The declaration, as a conflict quotes it. */
    declaration: string;
}

export const DEFAULT_POOL = 5;
export { placeholdersOf, renderPrompt };

const declarationOf = (x: Infer): string => `vocabulary: ${x.field} infer ${JSON.stringify(x.prompt.length > 60 ? `${x.prompt.slice(0, 57)}…` : x.prompt)}${x.shape === 'row' ? ' per row' : ''}`;

/**
 * What reads a field of an entity, in the model: every rule whose expression names it, a test of whether it is
 * defined left aside. An expression of the entity's own (its invariants, its operations, its machines) names the
 * field alone or after the entity's name; any other names it after the entity's name, a variable of that name, or a
 * reference to the entity. An assignment's target is a write, not a read; a command's field of the same name is the
 * command's.
 */
export function readersOf(index: DomainIndex, entity: ConstructModel, field: string): string[] {
    const names = new Set([entity.name, entity.name.charAt(0).toLowerCase() + entity.name.slice(1), 'self', 'this']);
    // every reference of the model that reaches the entity: `order.notes` in a rule of a line
    for (const c of index.entities.values()) for (const r of c.references ?? []) if (r.target === entity.name) names.add(r.name);
    const readers: string[] = [];
    const TESTS = new Set(['isDefined', 'isNotDefined', 'isNull', 'isNotNull']);
    const reads = (path: string, own: boolean): boolean => {
        const segs = path.split('.');
        if (segs[0] === 'command' || segs[0] === 'event') return false;
        if (own && segs[0] === field) return true;
        for (let i = 1; i < segs.length; i++) if (segs[i] === field && names.has(segs[i - 1])) return true;
        return false;
    };
    const walk = (node: unknown, own: boolean, where: string): void => {
        if (Array.isArray(node)) {
            for (const x of node) walk(x, own, where);
            return;
        }
        if (!node || typeof node !== 'object') return;
        const o = node as Record<string, unknown>;
        if (typeof o.kind === 'string' && TESTS.has(o.kind)) return;
        if (typeof o.path === 'string' && reads(o.path, own) && !readers.includes(where)) readers.push(where);
        for (const [k, v] of Object.entries(o)) {
            // names, not expressions: a field's declaration, an assignment's target, a text for a reader
            if (k === 'fields' || k === 'identity' || k === 'references' || k === 'field' || k === 'description' || k === 'reason' || k === 'name' || k === 'satisfies' || k === 'metadata') continue;
            walk(v, own, where);
        }
    };
    const visit = (c: ConstructModel): void => {
        const own = c === entity;
        const label = (what: string) => (own ? what : `${c.name}: ${what}`);
        for (const inv of c.invariants ?? []) walk(inv.expression, own, label(`invariant ${inv.name}`));
        for (const op of c.operations ?? []) {
            for (const clause of (op as { detail?: Record<string, unknown>[] }).detail ?? []) {
                const kind = String(clause.kind ?? 'clause');
                const named = typeof clause.name === 'string' ? ` ${clause.name}` : '';
                walk(clause, own, label(`operation "${op.name}", ${kind}${named}`));
            }
        }
        for (const sm of c.stateMachines ?? []) {
            for (const st of sm.states ?? []) for (const inv of st.invariants ?? []) walk(inv.expression, own, label(`state ${st.name}, invariant ${inv.name}`));
            for (const tr of sm.transitions ?? []) walk(tr.conditions, own, label(`transition ${tr.from} → ${tr.to}`));
        }
        for (const k of ['guard', 'must', 'predicate'] as const) if (c[k] !== undefined) walk(c[k], own, `${c.kind} ${c.name}`);
        // a derived field, a projection, a rollup: whatever else a construct states as an expression
        for (const f of c.fields ?? []) {
            const derived = (f as { derived?: unknown; expression?: unknown }).derived ?? (f as { expression?: unknown }).expression;
            if (derived !== undefined && f.name !== field) walk(derived, own, label(`derived field ${f.name}`));
        }
    };
    const seen = new Set<ConstructModel>();
    for (const group of [index.entities, index.values, index.services, index.commands, index.events] as Map<string, ConstructModel>[]) {
        for (const c of group?.values() ?? []) {
            if (seen.has(c)) continue;
            seen.add(c);
            visit(c);
        }
    }
    for (const c of (index as unknown as { declared?: { construct: ConstructModel }[] }).declared ?? []) {
        if (seen.has(c.construct)) continue;
        seen.add(c.construct);
        visit(c.construct);
    }
    return readers;
}

/** What the scenario itself reads of a field: a condition, a grammar's `by`, a copy, an outcome, a rollup. */
function scenarioReaders(scenario: Scenario, field: string): string[] {
    const out: string[] = [];
    const mentions = (v: unknown): boolean => {
        if (typeof v === 'string') return v === field;
        if (Array.isArray(v)) return v.some(mentions);
        if (v && typeof v === 'object') return Object.entries(v).some(([k, x]) => k !== 'description' && k !== 'prompt' && mentions(x));
        return false;
    };
    for (const d of scenario.distributions ?? []) {
        const dd = d as unknown as { field?: string; when?: unknown; from?: unknown };
        if (dd.field === field) out.push(`distributions: ${field}`);
        else if (mentions(dd.when) || mentions(dd.from)) out.push(`distributions: ${dd.field ?? '?'}`);
    }
    for (const g of scenario.vocabulary?.grammars ?? []) if (g.by === field) out.push(`vocabulary: ${g.field} grammar by ${field}`);
    for (const o of scenario.outcomes ?? []) if (mentions(o)) out.push(`outcomes: ${(o as unknown as { kind?: string }).kind ?? 'an outcome'}`);
    for (const c of scenario.copies ?? []) if (mentions(c)) out.push('copies');
    for (const p of scenario.pins ?? []) if (mentions(p)) out.push(`pins: ${p.key}`);
    return out;
}

/**
 * The inferred fields of a scenario, resolved; each one that cannot be inferred is a conflict (SYN-E030) and is
 * left out. `ownerOf` says which given supplies a column of an entity.
 */
export function planInferences(index: DomainIndex, scenario: Scenario, byName: Map<string, EntityPlan>, conflicts: Conflicts, givenOf: (ep: EntityPlan, column: string) => string | undefined = () => undefined): InferPlan[] {
    const out: InferPlan[] = [];
    const seen = new Set<string>();
    const inferred = new Set((scenario.vocabulary?.infers ?? []).map(x => x.field));
    for (const x of scenario.vocabulary?.infers ?? []) {
        const decl = declarationOf(x);
        const refuse = (message: string, remedy: string, more: string[] = []) => conflicts.error('SYN-E030', message, [decl, ...more], { remedy });
        if (seen.has(x.field)) {
            refuse(`${x.field} is inferred twice.`, 'Keep one prompt for the field.');
            continue;
        }
        seen.add(x.field);
        const [entityName, ...rest] = x.field.split('.');
        const ep = byName.get(entityName);
        if (!ep) {
            refuse(`${x.field}: ${entityName} is not an entity the scenario generates.`, 'Name a text field of a generated entity: Entity.field.');
            continue;
        }
        const r = rest.length === 1 ? index.resolve(x.field) : undefined;
        const f = r?.hops[0]?.field;
        const leaf = r?.leaf;
        if (!r || !f || !r.column || r.viaReference || !(leaf?.kind === 'primitive' && (leaf.primitive === 'string' || leaf.primitive === 'text'))) {
            refuse(`An inferred field is a text field of the entity itself; ${x.field} is ${rest.length > 1 ? (index.resolve(x.field)?.viaReference ? 'reached through a reference' : index.resolve(x.field) ? 'inside a value' : 'not a field of the model') : !r ? 'not a field of the model' : r.viaReference ? 'reached through a reference' : `a ${r.leaf.raw}`}.`, 'A model writes text. Infer a string field the entity declares; numbers, enums, dates and references are drawn by the generator.');
            continue;
        }
        const constraints: FieldConstraints = index.constraintsOf(f);
        if (ep.identity.name === f.name || constraints.unique) {
            refuse(`${x.field} is ${ep.identity.name === f.name ? 'the identity' : 'unique'}: a model may write the same text twice.`, 'Infer a field that names nothing; an identity and a unique field are drawn by the generator.');
            continue;
        }
        const column = givenOf(ep, r.column);
        if (column) {
            conflicts.warning('SYN-W013', `The inference of ${x.field} never applies: ${column} supplies the column.`, [decl, column]);
            continue;
        }
        // nothing reads it: the model's rules, then the scenario's own declarations
        const readers = [...readersOf(index, ep.construct, f.name), ...scenarioReaders(scenario, x.field)];
        if (readers.length) {
            refuse(
                `${x.field} is read by ${readers.slice(0, 3).join('; ')}${readers.length > 3 ? `; and ${readers.length - 3} more` : ''}: what a model writes there would decide a fact.`,
                'Infer a field no rule reads. A rule may ask whether the field is defined, never what it says; a field a rule reads is drawn by the generator, from a word list or a grammar.',
                readers.slice(0, 3),
            );
            continue;
        }
        // the values the prompt carries: of the row, of its per parent, or of the row one declared reference reaches
        const sources: InferSource[] = [];
        let ok = true;
        for (const path of placeholdersOf(x.prompt)) {
            const segs: string[] = path.split('.');
            const fail = (why: string) => {
                ok = false;
                refuse(`The prompt of ${x.field} reads {${path}}, ${why}.`, `A prompt reads a field of the row ({${ep.construct.fields?.find(y => y.name !== f.name)?.name ?? 'field'}}), of its per parent ({${ep.per?.parent ?? 'Parent'}.field}), or of the row one declared reference reaches ({reference.field}).`);
            };
            const own: string[] = segs[0] === ep.name ? segs.slice(1) : segs;
            const parent: EntityPlan | undefined = ep.per && segs[0] === ep.per.parent && segs.length > 1 ? byName.get(ep.per.parent) : undefined;
            const ref: EntityPlan["singleRefs"][number] | undefined = !parent && own.length > 1 ? ep.singleRefs.find(s => (s.reference?.name ?? s.fieldName) === own[0]) : undefined;
            const holder: EntityPlan | undefined = parent ?? (ref ? byName.get(ref.target) : ep);
            const inside: string[] = parent ? segs.slice(1) : ref ? own.slice(1) : own;
            if (!holder) {
                fail(`but ${ref?.target ?? ep.per?.parent} is not generated`);
                continue;
            }
            if (!inside.length) {
                fail('which names no field');
                continue;
            }
            const at = index.resolve([holder.name, ...inside].join('.'));
            if (!at) {
                fail(`which is not a field of ${holder.name}`);
                continue;
            }
            if (at.viaReference || !at.column) {
                fail(holder === ep ? 'which crosses a reference that is not a single declared one, or a collection' : 'which crosses a second reference');
                continue;
            }
            if (holder === ep && inferred.has(`${ep.name}.${inside[0]}`)) {
                fail(inside[0] === f.name ? 'the field itself' : 'another inferred field: a prompt carries what the generator drew, not what a model wrote');
                continue;
            }
            if (holder !== ep && inferred.has(`${holder.name}.${inside[0]}`)) {
                fail('an inferred field of another row');
                continue;
            }
            const through = parent ? ep.per!.fkColumn : ref?.column;
            const given = givenOf(holder, at.column);
            sources.push({ path, entity: holder.name, table: holder.table, column: at.column, ...(through ? { through } : {}), ...(given ? { given } : {}) });
        }
        if (!ok) continue;
        if (x.limit !== undefined && x.shape !== 'row') continue;
        out.push({
            field: x.field,
            entity: ep.name,
            table: ep.table,
            column: r.column,
            prompt: x.prompt,
            shape: x.shape ?? 'pool',
            count: x.shape === 'row' ? 1 : (x.count ?? DEFAULT_POOL),
            ...(x.limit !== undefined ? { limit: x.limit } : {}),
            sources,
            bounds: {
                ...(constraints.minLength !== undefined ? { minLength: constraints.minLength } : {}),
                ...(constraints.maxLength !== undefined ? { maxLength: constraints.maxLength } : {}),
                ...(constraints.pattern !== undefined ? { pattern: constraints.pattern } : {}),
            },
            optional: !!f.optional || !!constraints.optional,
            declaration: decl,
        });
    }
    return out;
}

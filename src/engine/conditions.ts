/**
 * Preconditions on walked transitions, read once at plan time.
 *
 * A precondition is a predicate that must hold when its transition fires: over
 * the row's own state before the step, over the rows it is joined to, and over
 * the command's arguments. Each conjunct is classified by what it reads, which
 * decides how the generator makes it hold:
 *
 *   walk         own state and fields the walk sets: a path that breaks it is never walked
 *   parent       also the per parent's row: the child's steps are placed where the parent's
 *                state allows them
 *   eligibility  a row reached through a plain reference: only rows that satisfy it are
 *                referenced
 *   child        rows generated per this one: every child is placed so that it holds when
 *                the parent's step fires
 *   pin          own fields generated after the walk: rows that walk the transition get
 *                values that satisfy it
 *   children     the number of own children: rows that walk it get enough of them
 *   argument     the command's arguments, which the data does not carry; used for rejections
 *   reported     anything else: listed in a warning, neither enforced nor checked
 */
import type { OperationModel, TransitionModel } from '../domain/model.js';
import { DomainIndex, lowerFirst, parseCardinality } from '../domain/index.js';
import { parseExpr, pathsOf, render, type Node } from '../domain/expr.js';
import { managedFields, START, type Machine } from './walk.js';
import type { EntityPlan, SingleRef } from './plan.js';

export type Role = 'self' | 'parent' | 'child' | 'argument' | 'time' | 'literal' | 'local' | 'unknown' | 'aggregate';
export type ColumnKind = 'state' | 'managed' | 'static' | 'identity' | 'children';

export interface Binding {
    role: Role;
    /** The entity read: the owner for `self`, the joined entity for `parent` / `child`. */
    entity?: string;
    /** Segments on that entity's row (a nested value path for value types). */
    segments?: string[];
    column?: ColumnKind;
    /** For `parent`: through the per foreign key or a plain single reference. */
    via?: 'per' | 'ref';
    /** The owner's column holding the parent's id (`parent`), or the child's column holding the owner's id (`child`). */
    fkColumn?: string;
    ref?: SingleRef;
    literal?: string | number | boolean | null;
    why?: string;
    /** `aggregate`: an aggregate over the rows generated per this one (`sum(lines.debit)`). */
    aggregate?: { fn: string; child: string; segments: string[] };
}

export type Support = 'walk' | 'parent' | 'eligibility' | 'child' | 'pin' | 'children' | 'argument' | 'reported';

export interface Pin {
    segments: string[];
    /** equal: one value; oneOf: any of the values; notOneOf: any member but these; bounds: a numeric range; defined / undefined */
    kind: 'equal' | 'oneOf' | 'notOneOf' | 'bounds' | 'defined' | 'null';
    values?: (string | number | boolean)[];
    min?: number;
    max?: number;
    /** strict bounds: > and < rather than >= and <= */
    minStrict?: boolean;
    maxStrict?: boolean;
}

export interface Conjunct {
    expr: Node;
    text: string;
    bindings: Map<string, Binding>;
    support: Support;
    why?: string;
    pins?: Pin[];
    /** support `children`: a minimum number of children per row walking the transition */
    minChildren?: { entity: string; min: number; implied: boolean };
    /** support `parent` / `eligibility`: the parent entities read */
    parents?: string[];
    /** support `child`: the child entity read */
    child?: string;
    /** support `eligibility`: the reference whose target must satisfy it */
    ref?: SingleRef;
}

export interface StepRule {
    entity: string;
    machine: string;
    /** The transition label the rule applies to. */
    label: string;
    /** Transition-scoped conditions name their one transition; operation-scoped ones apply to every transition of the operation. */
    transition?: TransitionModel;
    operation?: OperationModel;
    command?: string;
    name: string;
    reason?: string;
    scope: 'operation' | 'transition';
    conjuncts: Conjunct[];
    /** Requirement ids of the operation and of the precondition clause. */
    satisfies?: string[];
}

/** Every precondition of an entity's walked transitions. */
export interface EntityRules {
    entity: string;
    rules: StepRule[];
    /** Rules by transition label. */
    byLabel: Map<string, StepRule[]>;
}

export interface RuleContext {
    index: DomainIndex;
    byName: Map<string, EntityPlan>;
}

/** The precondition clauses of an operation and a transition, as `{ name, exprs, reason }`. */
function preconditionClauses(detail: unknown[] | undefined): { name: string; exprs: unknown[]; reason?: string; satisfies?: string[] }[] {
    const out: { name: string; exprs: unknown[]; reason?: string; satisfies?: string[] }[] = [];
    for (const c of (detail ?? []) as Record<string, unknown>[]) {
        if (!c || typeof c !== 'object') continue;
        const isPre = c.kind === 'precondition' || (c.kind === undefined && 'exprs' in c && 'reason' in c);
        if (!isPre) continue;
        out.push({ name: String(c.name ?? 'precondition'), exprs: Array.isArray(c.exprs) ? c.exprs : [], reason: typeof c.reason === 'string' ? c.reason : undefined, satisfies: Array.isArray(c.satisfies) ? (c.satisfies as unknown[]).map(String) : undefined });
    }
    return out;
}

export function entityRules(ep: EntityPlan, ctx: RuleContext): EntityRules | undefined {
    const machine = ep.machine;
    if (!machine) return undefined;
    const rules: StepRule[] = [];
    const seenOps = new Set<string>();
    for (const t of machine.transitions) {
        const op = ctx.index.operationByLabel(ep.construct, t.on);
        if (op && !seenOps.has(op.name)) {
            seenOps.add(op.name);
            for (const pc of preconditionClauses(op.detail)) {
                rules.push(stepRule(ep, machine, t.on, 'operation', pc, ctx, op));
            }
        }
        for (const pc of preconditionClauses(t.conditions)) {
            rules.push({ ...stepRule(ep, machine, t.on, 'transition', pc, ctx, op), transition: t });
        }
    }
    const byLabel = new Map<string, StepRule[]>();
    for (const t of machine.transitions) {
        if (byLabel.has(t.on)) continue;
        const op = ctx.index.operationByLabel(ep.construct, t.on);
        byLabel.set(
            t.on,
            rules.filter(r => (r.scope === 'operation' ? r.operation !== undefined && r.operation === op : false)),
        );
    }
    return { entity: ep.name, rules, byLabel };
}

/** Rules that apply to one transition of the walk: its operation's and its own. */
export function rulesFor(er: EntityRules | undefined, t: TransitionModel): StepRule[] {
    if (!er) return [];
    const own = er.rules.filter(r => r.scope === 'transition' && r.transition === t);
    return [...(er.byLabel.get(t.on) ?? []), ...own];
}

function stepRule(ep: EntityPlan, machine: Machine, label: string, scope: 'operation' | 'transition', pc: { name: string; exprs: unknown[]; reason?: string; satisfies?: string[] }, ctx: RuleContext, op?: OperationModel): StepRule {
    const conjuncts: Conjunct[] = [];
    for (const e of pc.exprs) for (const c of splitAnd(parseExpr(e))) conjuncts.push(classify(c, ep, ctx, op));
    const ids = [...new Set([...(op?.satisfies ?? []), ...(pc.satisfies ?? [])])];
    return { entity: ep.name, machine: machine.name, label, operation: op, command: op?.on, name: pc.name, reason: pc.reason, scope, conjuncts, ...(ids.length ? { satisfies: ids } : {}) };
}

export function splitAnd(n: Node): Node[] {
    if (n.k === 'bin' && n.op === 'and') return [...splitAnd(n.left), ...splitAnd(n.right)];
    return [n];
}

// ---------------------------------------------------------------------------
// Binding a path to what it reads
// ---------------------------------------------------------------------------

interface BindContext extends RuleContext {
    ep: EntityPlan;
    op?: OperationModel;
    locals: Set<string>;
    managed: Set<string>;
}

function enumMemberLiteral(index: DomainIndex, member: string, enumName?: string): string | undefined {
    if (enumName) return index.enumMembers(enumName).includes(member) ? index.enumLiteral(enumName, member) : undefined;
    const literals = new Set<string>();
    for (const [name] of index.enums) if (index.enumMembers(name).includes(member)) literals.add(index.enumLiteral(name, member));
    return literals.size === 1 ? [...literals][0] : undefined;
}

function columnKind(ep: EntityPlan, segments: string[], managed: Set<string>): ColumnKind {
    if (segments.length === 1 && segments[0] === ep.stateField) return 'state';
    if (segments.length === 1 && segments[0] === ep.identity.name) return 'identity';
    if (managed.has(segments[0])) return 'managed';
    return 'static';
}

const managedCache = new WeakMap<EntityPlan, Set<string>>();
export function managedOf(ep: EntityPlan, index: DomainIndex): Set<string> {
    let m = managedCache.get(ep);
    if (!m) managedCache.set(ep, (m = ep.machine ? managedFields(ep.construct, index, ep.machine) : new Set<string>()));
    return m;
}

/** Resolve `rest` on another planned entity's own table (no further reference crossing). */
function bindOn(target: EntityPlan, rest: string[], ctx: RuleContext): { segments: string[]; column: ColumnKind } | { why: string } {
    if (rest.length === 0) return { why: `reads ${target.name} as a whole` };
    if (target.stateSynthetic && rest.length === 1 && rest[0] === target.stateField) return { segments: rest, column: 'state' };
    const r = ctx.index.resolve(rest.join('.'), target.construct);
    if (!r) return { why: `"${target.name}.${rest.join('.')}" does not resolve` };
    if (r.viaReference || !r.column) return { why: `"${target.name}.${rest.join('.')}" goes through a second reference` };
    return { segments: r.segments, column: columnKind(target, r.segments, managedOf(target, ctx.index)) };
}

function parentRelation(ep: EntityPlan, target: string, refName?: string): { via: 'per' | 'ref'; fkColumn: string; ref?: SingleRef } | { why: string } {
    if (ep.per?.parent === target && (!refName || ep.per.backReference?.name === refName || !ep.singleRefs.some(r => (r.reference?.name ?? r.fieldName) === refName && r.column !== ep.per!.fkColumn))) {
        return { via: 'per', fkColumn: ep.per.fkColumn };
    }
    const refs = ep.singleRefs.filter(r => r.target === target && (!refName || (r.reference?.name ?? r.fieldName) === refName));
    if (refs.length === 1) return { via: 'ref', fkColumn: refs[0].column, ref: refs[0] };
    if (refs.length > 1) return { why: `${ep.name} references ${target} through ${refs.length} references; the condition does not say which` };
    return { why: `${ep.name} has no reference to ${target}` };
}

function bindPath(path: string, ctx: BindContext): Binding {
    const { ep, index, byName } = ctx;
    const segs = path.split('.').filter(Boolean);
    if (segs.length === 0) return { role: 'unknown', why: 'empty path' };
    const head = segs[0];
    if (ctx.locals.has(head)) return { role: 'local' };
    if (segs.length === 1 && (head === 'true' || head === 'false')) return { role: 'literal', literal: head === 'true' };
    if (segs.length === 1 && head === 'null') return { role: 'literal', literal: null };

    // own row: `Order.status`, `order.status`, or a bare field of the owner
    let selfRest: string[] | undefined;
    if (head === ep.name || head === lowerFirst(ep.name)) selfRest = segs.slice(1);
    else if (index.fieldOf(ep.construct, head) || index.referenceOf(ep.construct, head) || ep.identity.name === head || (ep.stateSynthetic && head === ep.stateField)) selfRest = segs;

    if (selfRest) {
        if (selfRest.length === 0) return { role: 'unknown', why: `reads ${ep.name} as a whole` };
        if (ep.stateSynthetic && selfRest.length === 1 && selfRest[0] === ep.stateField) return { role: 'self', entity: ep.name, segments: selfRest, column: 'state' };
        const first = selfRest[0];
        const ref = index.referenceOf(ep.construct, first);
        const field = index.fieldOf(ep.construct, first);
        const refTarget = ref?.target ?? (field && index.typeOf(field.type).kind === 'entity' ? index.typeOf(field.type).name : undefined);
        if (refTarget && (!ref || parseCardinality(ref.cardinality).single)) {
            const target = byName.get(refTarget);
            if (!target) return { role: 'unknown', why: `${refTarget} is not generated` };
            const rel = parentRelation(ep, refTarget, first);
            if ('why' in rel) return { role: 'unknown', why: rel.why };
            const on = bindOn(target, selfRest.slice(1), ctx);
            if ('why' in on) return { role: 'unknown', why: on.why };
            return { role: 'parent', entity: refTarget, ...on, ...rel };
        }
        if (ref) {
            // a collection reference: the owner's children
            const child = byName.get(ref.target);
            if (!child || child.per?.parent !== ep.name) return { role: 'unknown', why: `${ref.target} is not generated per ${ep.name}` };
            if (selfRest.length === 1) return { role: 'self', entity: ep.name, segments: [first], column: 'children' };
            return { role: 'unknown', why: `"${path}" reads into the children of ${ep.name}` };
        }
        const r = index.resolve(selfRest.join('.'), ep.construct);
        if (!r) return { role: 'unknown', why: `"${path}" does not resolve on ${ep.name}` };
        if (r.viaReference || !r.column) return { role: 'unknown', why: `"${path}" goes through a collection` };
        return { role: 'self', entity: ep.name, segments: r.segments, column: columnKind(ep, r.segments, ctx.managed) };
    }

    // the command and its arguments
    const command = ctx.op?.on;
    const params = (ctx.op?.accepts ?? []).map(a => String(a).split(':')[0].trim());
    if ((command && (head === lowerFirst(command) || head === command)) || params.includes(head)) return { role: 'argument' };
    if (head === 'event') return { role: 'argument' };

    // an enum member, bare or qualified by its enum
    if (segs.length === 2 && index.enums.has(head) && index.enumMembers(head).includes(segs[1])) {
        return { role: 'literal', literal: index.enumLiteral(head, segs[1]) };
    }
    if (segs.length === 1 && !index.rowSource(head)) {
        const lit = enumMemberLiteral(index, head);
        if (lit !== undefined) return { role: 'literal', literal: lit };
        if ([...index.enums.keys()].some(e => index.enumMembers(e).includes(head))) return { role: 'literal', literal: head };
        return { role: 'unknown', why: `"${head}" is neither a field of ${ep.name} nor an enum member` };
    }

    // another entity, joined to this one
    if (index.rowSource(head)) {
        const target = byName.get(head);
        if (!target) return { role: 'unknown', why: `${head} is not generated` };
        if (head === ep.name) return { role: 'unknown', why: 'self reference' };
        const rel = parentRelation(ep, head);
        if (!('why' in rel)) {
            const on = bindOn(target, segs.slice(1), ctx);
            if ('why' in on) return { role: 'unknown', why: on.why };
            return { role: 'parent', entity: head, ...on, ...rel };
        }
        if (target.per?.parent === ep.name) {
            const on = bindOn(target, segs.slice(1), ctx);
            if ('why' in on) return { role: 'unknown', why: on.why };
            return { role: 'child', entity: head, ...on, fkColumn: target.per.fkColumn };
        }
        if (target.singleRefs.some(r => r.target === ep.name)) return { role: 'unknown', why: `${head} references ${ep.name} but is not generated per ${ep.name}, so which ${head} the condition means is undefined` };
        return { role: 'unknown', why: `${head} is not joined to ${ep.name} by a reference` };
    }
    return { role: 'unknown', why: `"${path}" does not resolve` };
}

/** Enum members compared with an enum-typed path take that enum's literal; qualified members are literals already. */
function literalize(n: Node, bindings: Map<string, Binding>, typeOfPath: (p: string) => string | undefined, index: DomainIndex): Node {
    const lit = (p: string, partner?: string): Node | undefined => {
        const b = bindings.get(p);
        if (!b || b.role !== 'literal') return undefined;
        if (partner && typeof b.literal === 'string' && !p.includes('.')) {
            const enumName = typeOfPath(partner);
            const typed = enumName ? enumMemberLiteral(index, p, enumName) : undefined;
            if (typed !== undefined) return { k: 'lit', value: typed };
        }
        return { k: 'lit', value: b.literal ?? null };
    };
    const go = (x: Node): Node => {
        switch (x.k) {
            case 'path':
                return lit(x.path) ?? x;
            case 'bin': {
                const left = x.left.k === 'path' ? lit(x.left.path, x.right.k === 'path' ? x.right.path : undefined) ?? x.left : go(x.left);
                const right = x.right.k === 'path' ? lit(x.right.path, x.left.k === 'path' ? x.left.path : undefined) ?? x.right : go(x.right);
                return { ...x, left, right };
            }
            case 'in':
            case 'notIn': {
                const enumName = typeOfPath(x.path);
                return { ...x, values: x.values.map(v => (typeof v === 'string' && enumName ? enumMemberLiteral(index, v, enumName) ?? v : v)) };
            }
            case 'not':
                return { ...x, operand: go(x.operand) };
            case 'call':
                return { ...x, args: x.args.map(go) };
            case 'if':
                return { ...x, condition: go(x.condition), body: x.body && go(x.body), whenTrue: x.whenTrue && go(x.whenTrue), whenFalse: x.whenFalse && go(x.whenFalse) };
            case 'conditional':
                return { ...x, condition: go(x.condition), whenTrue: go(x.whenTrue), whenFalse: go(x.whenFalse) };
            case 'every':
                return { ...x, body: go(x.body) };
            case 'exists':
            case 'forall':
                return { ...x, predicate: x.predicate && go(x.predicate) };
            default:
                return x;
        }
    };
    return go(n);
}

function hasTime(n: Node): boolean {
    switch (n.k) {
        case 'call':
            return n.fn === 'now' || n.fn === 'today' || n.fn.endsWith('.now') || n.fn.endsWith('.today') || n.args.some(hasTime);
        case 'bin':
            return hasTime(n.left) || hasTime(n.right);
        case 'not':
            return hasTime(n.operand);
        case 'duration':
            return true;
        case 'if':
            return hasTime(n.condition) || (n.body ? hasTime(n.body) : false);
        default:
            return false;
    }
}

function quantifierLocals(n: Node, out = new Set<string>()): Set<string> {
    switch (n.k) {
        case 'every':
            out.add(n.variable);
            quantifierLocals(n.body, out);
            break;
        case 'exists':
        case 'forall':
            out.add(n.variable);
            if (n.predicate) quantifierLocals(n.predicate, out);
            break;
        case 'bin':
            quantifierLocals(n.left, out);
            quantifierLocals(n.right, out);
            break;
        case 'not':
            quantifierLocals(n.operand, out);
            break;
        case 'if':
            quantifierLocals(n.condition, out);
            if (n.body) quantifierLocals(n.body, out);
            break;
        default:
            break;
    }
    return out;
}

const KNOWN_FUNCTIONS = new Set(['now', 'today', 'sum', 'count', 'size', 'min', 'max', 'avg', 'abs', 'isEmpty', 'isNotEmpty']);

function unknownCall(n: Node): string | undefined {
    switch (n.k) {
        case 'call': {
            const name = n.fn.split('.').pop() ?? n.fn;
            if (!KNOWN_FUNCTIONS.has(name)) return n.fn;
            for (const a of n.args) {
                const u = unknownCall(a);
                if (u) return u;
            }
            return undefined;
        }
        case 'bin':
            return unknownCall(n.left) ?? unknownCall(n.right);
        case 'not':
            return unknownCall(n.operand);
        case 'if':
            return unknownCall(n.condition) ?? (n.body ? unknownCall(n.body) : undefined);
        case 'conditional':
            return unknownCall(n.condition) ?? unknownCall(n.whenTrue) ?? unknownCall(n.whenFalse);
        default:
            return undefined;
    }
}

export function classify(raw: Node, ep: EntityPlan, ctx: RuleContext, op?: OperationModel): Conjunct {
    const bctx: BindContext = { ...ctx, ep, op, locals: quantifierLocals(raw), managed: managedOf(ep, ctx.index) };
    const bindings = new Map<string, Binding>();
    for (const p of pathsOf(raw)) if (!bindings.has(p)) bindings.set(p, bindPath(p, bctx));
    const typeOfPath = (p: string): string | undefined => {
        const b = bindings.get(p);
        if (!b || !b.segments || !b.entity) return undefined;
        const owner = ctx.byName.get(b.entity);
        const r = owner ? ctx.index.resolve(b.segments.join('.'), owner.construct) : undefined;
        if (r?.leaf.kind === 'enum') return r.leaf.name;
        if (owner && b.column === 'state' && owner.stateField) {
            const f = ctx.index.fieldOf(owner.construct, owner.stateField);
            const t = f ? ctx.index.typeOf(f.type) : undefined;
            return t?.kind === 'enum' ? t.name : undefined;
        }
        return undefined;
    };
    const expr = literalize(raw, bindings, typeOfPath, ctx.index);
    const text = render(raw);
    const base = { expr, text, bindings };
    const all = [...bindings.values()];
    const fn = unknownCall(raw);
    if (fn && !all.some(b => b.role === 'argument')) return { ...base, support: 'reported', why: `calls ${fn}(), which synthy cannot evaluate` };
    const unknown = all.find(b => b.role === 'unknown' || b.role === 'local');
    if (all.some(b => b.role === 'local')) return { ...base, support: 'reported', why: 'quantifies over a collection' };
    if (unknown) return { ...base, support: 'reported', why: unknown.why };
    if (all.some(b => b.role === 'argument')) return { ...base, support: 'argument', why: 'reads the command\'s arguments, which the data does not carry' };
    if (hasTime(raw)) return { ...base, support: 'reported', why: 'compares against now() or a duration' };

    const selfStatic = all.filter(b => b.role === 'self' && b.column === 'static');
    const selfChildren = all.filter(b => b.role === 'self' && b.column === 'children');
    const parents = [...new Set(all.filter(b => b.role === 'parent').map(b => b.entity!))];
    const children = [...new Set(all.filter(b => b.role === 'child').map(b => b.entity!))];

    if (children.length > 1) return { ...base, support: 'reported', why: `reads two child entities (${children.join(', ')})` };
    if (children.length === 1) {
        if (all.some(b => b.role === 'child' && b.column === 'static')) {
            const b = all.find(x => x.role === 'child' && x.column === 'static')!;
            return { ...base, support: 'reported', why: `reads ${b.entity}.${b.segments!.join('.')}, which is generated after the walk` };
        }
        if (selfStatic.length || selfChildren.length) return { ...base, support: 'reported', why: `reads ${ep.name}.${(selfStatic[0] ?? selfChildren[0]).segments!.join('.')} together with ${children[0]}` };
        if (parents.length) return { ...base, support: 'reported', why: `reads ${children[0]} together with ${parents.join(', ')}` };
        return { ...base, support: 'child', child: children[0] };
    }
    if (parents.length) {
        if (selfStatic.length || selfChildren.length) return { ...base, support: 'reported', why: `reads ${ep.name}.${(selfStatic[0] ?? selfChildren[0]).segments!.join('.')}, which is generated after the walk, together with ${parents.join(', ')}` };
        const plainRefs = [...new Map(all.filter(b => b.role === 'parent' && b.via === 'ref').map(b => [b.fkColumn!, b.ref!])).values()];
        if (plainRefs.length > 1) return { ...base, support: 'reported', why: `reads ${plainRefs.map(r => r.target).join(' and ')} at once, through two references` };
        if (plainRefs.length === 1) return { ...base, support: 'eligibility', parents, ref: plainRefs[0] };
        return { ...base, support: 'parent', parents };
    }
    if (selfChildren.length) {
        const mc = childrenCount(expr, selfChildren[0], ep, ctx);
        if (mc && !selfStatic.length) return { ...base, support: 'children', minChildren: mc };
        return { ...base, support: 'reported', why: `counts the children of ${ep.name} in a form synthy does not solve` };
    }
    if (selfStatic.length) {
        const pins = pinsOf(expr, bindings);
        if (pins) return { ...base, support: 'pin', pins };
        return { ...base, support: 'reported', why: `reads ${ep.name}.${selfStatic[0].segments!.join('.')}, generated after the walk, in a form synthy does not pin` };
    }
    return { ...base, support: 'walk' };
}

/** `isNotEmpty(lines)`, `count(lines) >= k`: a minimum number of children. */
function childrenCount(n: Node, b: Binding, ep: EntityPlan, ctx: RuleContext): { entity: string; min: number; implied: boolean } | undefined {
    const ref = ctx.index.referenceOf(ep.construct, b.segments![0])!;
    const child = ctx.byName.get(ref.target)!;
    const perMin = child.per?.min ?? 0;
    let min: number | undefined;
    if (n.k === 'call' && (n.fn === 'isNotEmpty' || n.fn.endsWith('.isNotEmpty')) && n.args.length === 1 && n.args[0].k === 'path') min = 1;
    if (n.k === 'bin' && ['>', '>='].includes(n.op) && n.left.k === 'call' && ['count', 'size'].includes(n.left.fn) && n.right.k === 'lit' && typeof n.right.value === 'number') {
        min = n.op === '>' ? Math.floor(n.right.value) + 1 : Math.ceil(n.right.value);
    }
    if (min === undefined) return undefined;
    return { entity: child.name, min, implied: perMin >= min };
}

/** Pins for a conjunction of atoms over own fields: `f = v`, `f in {…}`, `f`, `not f`, `f is defined`, `f > 3`. */
export function pinsOf(n: Node, bindings: Map<string, Binding>): Pin[] | undefined {
    const field = (p: string) => {
        const b = bindings.get(p);
        return b && b.role === 'self' && b.column === 'static' ? b.segments! : undefined;
    };
    const atom = (x: Node): Pin[] | undefined => {
        if (x.k === 'bin' && x.op === 'and') {
            const l = atom(x.left);
            const r = atom(x.right);
            return l && r ? [...l, ...r] : undefined;
        }
        if (x.k === 'path') {
            const s = field(x.path);
            return s ? [{ segments: s, kind: 'equal', values: [true] }] : undefined;
        }
        if (x.k === 'not' && x.operand.k === 'path') {
            const s = field(x.operand.path);
            return s ? [{ segments: s, kind: 'equal', values: [false] }] : undefined;
        }
        if (x.k === 'isDefined' || x.k === 'isNotNull') {
            const s = field(x.path);
            return s ? [{ segments: s, kind: 'defined' }] : undefined;
        }
        if (x.k === 'isNotDefined' || x.k === 'isNull') {
            const s = field(x.path);
            return s ? [{ segments: s, kind: 'null' }] : undefined;
        }
        if (x.k === 'in' || x.k === 'notIn') {
            const s = field(x.path);
            return s ? [{ segments: s, kind: x.k === 'in' ? 'oneOf' : 'notOneOf', values: x.values }] : undefined;
        }
        if (x.k === 'bin') {
            let path: string | undefined;
            let value: string | number | boolean | null | undefined;
            let op = x.op;
            if (x.left.k === 'path' && x.right.k === 'lit') {
                path = x.left.path;
                value = x.right.value;
            } else if (x.right.k === 'path' && x.left.k === 'lit') {
                path = x.right.path;
                value = x.left.value;
                op = ({ '<': '>', '<=': '>=', '>': '<', '>=': '<=' } as Record<string, string>)[op] ?? op;
            }
            const s = path ? field(path) : undefined;
            if (!s || value === undefined) return undefined;
            if (op === '=' && value !== null) return [{ segments: s, kind: 'equal', values: [value] }];
            if (op === '=' && value === null) return [{ segments: s, kind: 'null' }];
            if (op === '!=' && value !== null) return [{ segments: s, kind: 'notOneOf', values: [value] }];
            if (op === '!=' && value === null) return [{ segments: s, kind: 'defined' }];
            if (typeof value === 'number') {
                if (op === '>') return [{ segments: s, kind: 'bounds', min: value, minStrict: true }];
                if (op === '>=') return [{ segments: s, kind: 'bounds', min: value }];
                if (op === '<') return [{ segments: s, kind: 'bounds', max: value, maxStrict: true }];
                if (op === '<=') return [{ segments: s, kind: 'bounds', max: value }];
            }
        }
        return undefined;
    };
    return atom(n);
}

/** True when the conjunct is one the generator makes hold. */
export function isEnforced(c: Conjunct): boolean {
    return c.support !== 'argument' && c.support !== 'reported';
}

export { START };

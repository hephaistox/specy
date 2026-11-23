/**
 * Invariants, read once at plan time: which the generator already derives
 * (bounds, sums, products, equalities), which it repairs row by row, which it
 * enforces on every child, which the certificate only checks, and which it
 * cannot read.
 *
 * A row-level invariant over the row's own fields (`if status = completed {
 * finalFare is defined }`, `daysPastDue <= 90 or status = defaulted`) is
 * repaired after the row's fields are generated: when it is false, the fields
 * it reads that nothing else pinned take values that make it true, its
 * consequence first, its condition otherwise. A state's invariants apply to the
 * rows whose walk ends in that state. `every x in children { body }` is the
 * body on every child, so it is repaired on the child entity and checked on the
 * parent. `exists`, alert-level invariants and those reading other rows are
 * checked, not enforced.
 */
import type { ConstructModel, InvariantModel } from '../domain/model.js';
import { DomainIndex, lowerFirst, parseCardinality } from '../domain/index.js';
import { asBound, asEquality, parseExpr, render, type Node } from '../domain/expr.js';
import type { EntityPlan, SingleRef } from './plan.js';
import { classify, type Binding } from './conditions.js';

export type InvariantKind = 'derived' | 'repair' | 'every' | 'checked' | 'unreadable' | 'reference';

export interface RowInvariant {
    entity: string;
    name: string;
    /** Where it is declared, for the certificate: `invariant Order.x`, `state Ride.completed`, `every line in Order.lines`. */
    source: string;
    enforcement?: string;
    /** Applies to rows whose walk ends in this state. */
    state?: string;
    expr: Node;
    text: string;
    bindings: Map<string, Binding>;
    kind: InvariantKind;
    why?: string;
    /** `every`: the child entity, the reference to it, the body on the child. */
    every?: { child: string; ref: string; variable: string; body: Node };
    /** Requirement ids the invariant declares. */
    satisfies?: string[];
    /** `reference`: the row's single reference whose target the rule reads alone; the generator chooses the target so that it holds. */
    ref?: SingleRef;
}

/** The one single reference of the row through which every non-literal path of the rule reads its target, if any. */
function throughOneReference(ep: EntityPlan, bindings: Map<string, Binding>): SingleRef | undefined {
    const read = [...bindings.values()].filter(b => b.role !== 'literal');
    if (!read.length || !read.every(b => b.role === 'parent' && b.via === 'ref' && b.fkColumn)) return undefined;
    const columns = new Set(read.map(b => b.fkColumn));
    return columns.size === 1 ? ep.singleRefs.find(r => r.column === [...columns][0]) : undefined;
}

export interface AgreementInfo {
    name: string;
    participants: string[];
    expr: Node;
    text: string;
    satisfies?: string[];
}

/** Replace invariant parameter binders (`order: Order`) by the names the row-level classifier reads. */
function rebind(n: Node, params: string[], ep: EntityPlan, index: DomainIndex): Node {
    const map = new Map<string, string>();
    for (const p of params) {
        const [name, type] = p.split(':').map(s => s.trim());
        if (!name || !type) continue;
        if (type === ep.name) map.set(name, ep.name);
        else if (/^(list|set)<.+>$/.test(type)) {
            const ref = index.collectionReferences(ep.construct).find(r => r.name === name || `list<${r.target}>` === type || `set<${r.target}>` === type);
            if (ref && ref.name !== name) map.set(name, ref.name);
        } else {
            const ref = ep.singleRefs.find(r => r.target === type);
            if (ref) map.set(name, `${ep.name}.${ref.reference?.name ?? ref.fieldName}`);
        }
    }
    if (!map.size) return n;
    const head = (path: string) => {
        const s = path.split('.');
        const to = map.get(s[0]);
        return to ? [to, ...s.slice(1)].join('.') : path;
    };
    const go = (x: Node): Node => {
        switch (x.k) {
            case 'path':
                return { k: 'path', path: head(x.path) };
            case 'isDefined':
            case 'isNotDefined':
            case 'isNull':
            case 'isNotNull':
                return { ...x, path: head(x.path) };
            case 'in':
            case 'notIn':
                return { ...x, path: head(x.path) };
            case 'bin':
                return { ...x, left: go(x.left), right: go(x.right) };
            case 'not':
                return { ...x, operand: go(x.operand) };
            case 'call':
                return { ...x, args: x.args.map(go) };
            case 'every':
                return { ...x, collection: head(x.collection), body: go(x.body) };
            case 'exists':
            case 'forall':
                return { ...x, collection: head(x.collection), predicate: x.predicate && go(x.predicate) };
            case 'if':
                return { ...x, condition: go(x.condition), body: x.body && go(x.body), whenTrue: x.whenTrue && go(x.whenTrue), whenFalse: x.whenFalse && go(x.whenFalse) };
            case 'conditional':
                return { ...x, condition: go(x.condition), whenTrue: go(x.whenTrue), whenFalse: go(x.whenFalse) };
            case 'matches':
            case 'contains':
                return { ...x, left: go(x.left) };
            default:
                return x;
        }
    };
    return go(n);
}

/** Replace `v.x` by `x` in a quantifier body: the body as an invariant of the child row. */
function unquantify(n: Node, variable: string): Node {
    const strip = (path: string) => {
        const s = path.split('.');
        return s[0] === variable ? s.slice(1).join('.') : path;
    };
    const go = (x: Node): Node => {
        switch (x.k) {
            case 'path':
                return { k: 'path', path: strip(x.path) };
            case 'isDefined':
            case 'isNotDefined':
            case 'isNull':
            case 'isNotNull':
            case 'in':
            case 'notIn':
                return { ...x, path: strip(x.path) };
            case 'bin':
                return { ...x, left: go(x.left), right: go(x.right) };
            case 'not':
                return { ...x, operand: go(x.operand) };
            case 'call':
                return { ...x, args: x.args.map(go) };
            case 'if':
                return { ...x, condition: go(x.condition), body: x.body && go(x.body) };
            default:
                return x;
        }
    };
    return go(n);
}

const KNOWN_CALLS = new Set(['now', 'today', 'sum', 'count', 'size', 'min', 'max', 'avg', 'abs', 'isEmpty', 'isNotEmpty']);

function callsOk(n: Node): boolean {
    switch (n.k) {
        case 'call':
            return KNOWN_CALLS.has(n.fn.split('.').pop() ?? n.fn) && n.args.every(callsOk);
        case 'bin':
            return callsOk(n.left) && callsOk(n.right);
        case 'not':
            return callsOk(n.operand);
        case 'if':
            return callsOk(n.condition) && (n.body ? callsOk(n.body) : true) && (n.whenTrue ? callsOk(n.whenTrue) : true) && (n.whenFalse ? callsOk(n.whenFalse) : true);
        case 'conditional':
            return callsOk(n.condition) && callsOk(n.whenTrue) && callsOk(n.whenFalse);
        case 'every':
            return callsOk(n.body);
        case 'exists':
        case 'forall':
            return n.predicate ? callsOk(n.predicate) : true;
        case 'matches':
        case 'contains':
            return false;
        default:
            return true;
    }
}

/** Is the predicate made of what a row repair can act on: own fields, literals, the instant, and/or/not/if? */
function repairable(n: Node, bindings: Map<string, Binding>): boolean {
    // own fields can change; a referenced row's fields are read as they stand
    const ownPath = (p: string) => {
        const b = bindings.get(p);
        return !!b && (b.role === 'literal' || b.role === 'parent' || (b.role === 'self' && b.column !== 'children'));
    };
    switch (n.k) {
        case 'lit':
            return true;
        case 'path':
            return ownPath(n.path);
        case 'isDefined':
        case 'isNotDefined':
        case 'isNull':
        case 'isNotNull':
        case 'in':
        case 'notIn':
            return ownPath(n.path);
        case 'not':
            return repairable(n.operand, bindings);
        case 'bin':
            if (['+', '-', '*', '/'].includes(n.op)) return false;
            return repairable(n.left, bindings) && repairable(n.right, bindings);
        case 'call':
            return (n.fn === 'now' || n.fn === 'today') && n.args.length === 0;
        case 'if':
            return !!n.body && repairable(n.condition, bindings) && repairable(n.body, bindings);
        default:
            return false;
    }
}

/** Is the expression a condition (a truth value), not a value? */
function isCondition(x: Node): boolean {
    switch (x.k) {
        case 'isDefined':
        case 'isNotDefined':
        case 'isNull':
        case 'isNotNull':
        case 'in':
        case 'notIn':
        case 'not':
        case 'matches':
        case 'contains':
        case 'every':
        case 'exists':
        case 'forall':
            return true;
        case 'bin':
            return ['=', '!=', '<', '>', '<=', '>=', 'and', 'or'].includes(x.op);
        default:
            return false;
    }
}

/**
 * `(P) = (Q)` between two conditions is an equivalence: `if P { Q } and if Q { P }`, which the repair knows;
 * `(P) != (Q)` is exactly one of them. The core reads both as written (a truth value equal to another).
 */
function equivalences(n: Node): Node {
    if (n.k === 'bin' && (n.op === 'and' || n.op === 'or')) return { ...n, left: equivalences(n.left), right: equivalences(n.right) };
    if (n.k !== 'bin' || (n.op !== '=' && n.op !== '!=') || !isCondition(n.left) || !isCondition(n.right)) return n;
    const not = (x: Node): Node => ({ k: 'not', operand: x });
    return n.op === '='
        ? { k: 'bin', op: 'and', left: { k: 'if', condition: n.left, body: n.right }, right: { k: 'if', condition: n.right, body: n.left } }
        : { k: 'bin', op: 'and', left: { k: 'if', condition: n.left, body: not(n.right) }, right: { k: 'if', condition: not(n.left), body: n.right } };
}

export function planInvariants(index: DomainIndex, byName: Map<string, EntityPlan>): { rows: Map<string, RowInvariant[]>; agreements: AgreementInfo[]; unreadableAgreements: { name: string; why: string }[] } {
    const rows = new Map<string, RowInvariant[]>();
    const ctx = { index, byName };
    const add = (inv: RowInvariant) => rows.set(inv.entity, [...(rows.get(inv.entity) ?? []), inv]);

    const read = (ep: EntityPlan, model: InvariantModel, source: string, state?: string, raw?: Node): RowInvariant => {
        const expr0 = equivalences(rebind(raw ?? parseExpr(model.expression), model.params ?? [], ep, index));
        const base = { entity: ep.name, name: model.name, source, enforcement: model.enforcement, state, text: render(raw ?? parseExpr(model.expression)), satisfies: model.satisfies };
        if (expr0.k === 'lit' ? expr0.value === true : expr0.k === 'path' && expr0.path === 'true') return { ...base, expr: expr0, bindings: new Map(), kind: 'derived', why: 'written as true: nothing to enforce' };
        // forms the generator already derives: bounds, sums over children, products, equalities
        if (!state && (asBound(expr0) || isBoundConjunction(expr0))) return { ...base, expr: expr0, bindings: new Map(), kind: 'derived', why: 'bounds' };
        const eq = asEquality(expr0);
        // an equality whose left side lies on another row (`product.available = true`) derives nothing on this one
        const lhs = eq ? eq.lhs.split('.') : [];
        const onAnotherRow = eq ? !!index.resolve((lhs[0] === ep.name || lhs[0] === lowerFirst(ep.name) ? lhs.slice(1) : lhs).join('.'), ep.construct)?.viaReference : false;
        if (!state && eq && !onAnotherRow) return { ...base, expr: expr0, bindings: new Map(), kind: 'derived', why: 'equality' };
        if (expr0.k === 'call' && (expr0.fn === 'isNotEmpty' || expr0.fn === 'isEmpty') && expr0.args.length === 1 && expr0.args[0].k === 'path') {
            const ref = index.referenceOf(ep.construct, expr0.args[0].path.split('.').pop()!);
            if (ref && !parseCardinality(ref.cardinality).single && expr0.fn === 'isNotEmpty' && (byName.get(ref.target)?.per?.min ?? 0) >= 1) return { ...base, expr: expr0, bindings: new Map(), kind: 'derived', why: 'cardinality' };
        }
        if (!callsOk(expr0)) return { ...base, expr: expr0, bindings: new Map(), kind: 'unreadable', why: 'calls a function synthy cannot evaluate, or matches text' };
        if (expr0.k === 'every') {
            const ref = index.referenceOf(ep.construct, expr0.collection.split('.').pop()!);
            const child = ref ? byName.get(ref.target) : undefined;
            if (!ref || !child || child.per?.parent !== ep.name) return { ...base, expr: expr0, bindings: new Map(), kind: 'unreadable', why: `${expr0.collection} is not a collection of rows generated per ${ep.name}` };
            const body = unquantify(expr0.body, expr0.variable);
            const c = classify(body, child, ctx);
            // a body that reads the child's target through one of its references (`line.product.available`) is
            // enforced by the choice of that target (kind `reference` on the child)
            const bad = [...c.bindings.values()].find(b => b.role !== 'self' && b.role !== 'literal') && !throughOneReference(child, c.bindings) ? [...c.bindings.values()].find(b => b.role !== 'self' && b.role !== 'literal') : undefined;
            if (bad) return { ...base, expr: expr0, bindings: c.bindings, kind: 'unreadable', why: bad.why ?? `its body reads more than the ${child.name} row` };
            if (model.enforcement === 'alert') return { ...base, expr: expr0, bindings: c.bindings, kind: 'checked', why: 'alert: checked, the data may break it by design', every: { child: child.name, ref: ref.name, variable: expr0.variable, body: c.expr } };
            return { ...base, expr: expr0, bindings: c.bindings, kind: 'every', every: { child: child.name, ref: ref.name, variable: expr0.variable, body: c.expr } };
        }
        if (expr0.k === 'exists' || expr0.k === 'forall') {
            const ref = index.referenceOf(ep.construct, expr0.collection.split('.').pop()!);
            const child = ref ? byName.get(ref.target) : undefined;
            if (!ref || !child || child.per?.parent !== ep.name || !expr0.predicate) return { ...base, expr: expr0, bindings: new Map(), kind: 'unreadable', why: `${expr0.collection} is not a collection of rows generated per ${ep.name}` };
            const c = classify(unquantify(expr0.predicate, expr0.variable), child, ctx);
            if ([...c.bindings.values()].some(b => b.role !== 'self' && b.role !== 'literal')) return { ...base, expr: expr0, bindings: c.bindings, kind: 'unreadable', why: `its predicate reads more than the ${child.name} row` };
            return { ...base, expr: expr0, bindings: c.bindings, kind: 'checked', why: `${expr0.k}: checked on the data, not enforced`, every: { child: child.name, ref: ref.name, variable: expr0.variable, body: c.expr } };
        }
        const { node: plain, aggregates } = childAggregates(expr0, ep, index, byName);
        const c = classify(plain, ep, ctx);
        for (const [key, agg] of aggregates) c.bindings.set(key, { role: 'aggregate', aggregate: agg });
        const unknown = [...c.bindings.values()].find(b => b.role === 'unknown' || b.role === 'local' || b.role === 'argument');
        if (unknown) return { ...base, expr: c.expr, bindings: c.bindings, kind: 'unreadable', why: unknown.why ?? 'reads what synthy cannot resolve' };
        const crossRow = [...c.bindings.values()].some(b => b.role === 'child' || b.role === 'aggregate' || (b.role === 'self' && b.column === 'children'));
        if (model.enforcement === 'alert') return { ...base, expr: c.expr, bindings: c.bindings, kind: 'checked', why: 'alert: checked, the data may break it by design' };
        if (crossRow) return { ...base, expr: c.expr, bindings: c.bindings, kind: 'checked', why: 'reads the rows generated per this one: checked, not enforced' };
        // what the row's target alone must satisfy: the target is chosen among those that do
        const through = throughOneReference(ep, c.bindings);
        if (through) return { ...base, expr: c.expr, bindings: c.bindings, kind: 'reference', ref: through, why: `${through.reference?.name ?? through.fieldName} is chosen among the ${through.target} rows that satisfy it` };
        if (!repairable(c.expr, c.bindings)) return { ...base, expr: c.expr, bindings: c.bindings, kind: 'checked', why: 'a form a row repair does not solve: checked, not enforced' };
        return { ...base, expr: c.expr, bindings: c.bindings, kind: 'repair' };
    };

    for (const ep of byName.values()) {
        for (const { inv, scope } of index.invariantsOf(ep.construct)) {
            const ri = read(ep, inv, scope ? `invariant ${inv.name} on ${ep.name}.${scope}` : `invariant ${ep.name}.${inv.name}`, scope);
            add(ri);
            if (ri.kind === 'every') {
                const child = byName.get(ri.every!.child)!;
                add({
                    ...read(child, { name: inv.name, expression: {}, enforcement: inv.enforcement, satisfies: inv.satisfies }, `every ${ri.every!.variable} in ${ep.name}.${ri.every!.ref}: ${ri.text}`, undefined, ri.every!.body),
                    name: `${inv.name} (per ${ri.every!.variable} of ${ep.name})`,
                });
            }
        }
        for (const sm of ep.machine ? [ep.machineModel ?? ep.construct.stateMachines?.[0]] : []) {
            for (const st of sm?.states ?? []) for (const inv of st.invariants ?? []) add(read(ep, inv, `state ${ep.name}.${st.name}: ${inv.name}`, st.name));
        }
    }

    // agreements: predicates across participants, checked on the data
    const agreements: AgreementInfo[] = [];
    const unreadableAgreements: { name: string; why: string }[] = [];
    const all: ConstructModel[] = [];
    const visit = (groups?: Record<string, ConstructModel[]>) => {
        for (const list of Object.values(groups ?? {})) for (const c of list ?? []) if (c?.kind === 'agreement') all.push(c);
    };
    const m = index.model;
    visit(m.definitions);
    for (const mod of m.modules ?? []) visit(mod.definitions);
    for (const c of m.contexts ?? []) {
        visit(c.definitions);
        for (const mod of c.modules ?? []) visit(mod.definitions);
    }
    for (const o of m.organizations ?? []) for (const c of o.contexts ?? []) {
        visit(c.definitions);
        for (const mod of c.modules ?? []) visit(mod.definitions);
    }
    for (const a of all) {
        const expr = parseExpr(a.predicate);
        const participants = (a.participants ?? []).map(String);
        const missing = participants.filter(p => !byName.has(p));
        if (missing.length) {
            unreadableAgreements.push({ name: a.name, why: `${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} not generated` });
            continue;
        }
        agreements.push({ name: a.name, participants, expr, text: render(expr), satisfies: a.satisfies });
    }
    return { rows, agreements, unreadableAgreements };
}

/** `sum(lines.debit)` and the like: aggregates over the rows generated per this one, replaced by placeholder paths. */
function childAggregates(n: Node, ep: EntityPlan, index: DomainIndex, byName: Map<string, EntityPlan>): { node: Node; aggregates: Map<string, { fn: string; child: string; segments: string[] }> } {
    const aggregates = new Map<string, { fn: string; child: string; segments: string[] }>();
    const go = (x: Node): Node => {
        switch (x.k) {
            case 'call': {
                const fn = x.fn.split('.').pop() ?? x.fn;
                if (['sum', 'count', 'size', 'min', 'max', 'avg'].includes(fn) && x.args.length === 1 && x.args[0].k === 'path') {
                    const segs = x.args[0].path.split('.');
                    const rest = segs[0] === ep.name || segs[0] === lowerFirst(ep.name) ? segs.slice(1) : segs;
                    const ref = index.referenceOf(ep.construct, rest[0]);
                    const child = ref ? byName.get(ref.target) : undefined;
                    if (ref && child && child.per?.parent === ep.name && rest.length > 1 && index.resolve(rest.slice(1).join('.'), child.construct)) {
                        const key = `__aggregate${aggregates.size}`;
                        aggregates.set(key, { fn, child: child.name, segments: rest.slice(1) });
                        return { k: 'path', path: key };
                    }
                }
                return { ...x, args: x.args.map(go) };
            }
            case 'bin':
                return { ...x, left: go(x.left), right: go(x.right) };
            case 'not':
                return { ...x, operand: go(x.operand) };
            case 'if':
                return { ...x, condition: go(x.condition), body: x.body && go(x.body) };
            default:
                return x;
        }
    };
    return { node: go(n), aggregates };
}

function isBoundConjunction(n: Node): boolean {
    if (n.k === 'bin' && n.op === 'and') return isBoundConjunction(n.left) && isBoundConjunction(n.right);
    return !!asBound(n);
}

export { lowerFirst };

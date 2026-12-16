/**
 * Expression AST over the clean JSON.
 *
 * The parser's cleaner keeps a `kind` discriminator on nodes whose shape is
 * otherwise ambiguous (isDefined / isNotDefined / in / notIn / every / if / ...).
 * Output without it (specy-domain < 1.1.0) is refused by `check` (SYN-E021); the
 * kind-less fallbacks below degrade an ambiguous form honestly to `path`
 * (truthiness) rather than guess, should such a node still slip through.
 *
 * Parsed nodes are immutable and cached per source object: the generator
 * re-reads the same clause for every row of every walk.
 */
import type { Expr } from './model.js';

export type Node =
    | { k: 'path'; path: string }
    | { k: 'lit'; value: string | number | boolean | null }
    | { k: 'bin'; op: string; left: Node; right: Node }
    | { k: 'not'; operand: Node }
    | { k: 'call'; fn: string; args: Node[] }
    /** A named argument of a call (`Money(amount = …)`, `PrepareShipment(orderId = Order.id)`): parser 2.0.0 marks it. */
    | { k: 'named'; name: string; value: Node }
    | { k: 'isDefined' | 'isNotDefined' | 'isNull' | 'isNotNull'; path: string }
    | { k: 'in' | 'notIn'; path: string; values: (string | number | boolean)[] }
    | { k: 'every'; variable: string; collection: string; body: Node }
    | { k: 'exists' | 'forall'; variable: string; collection: string; predicate?: Node }
    | { k: 'if'; condition: Node; body?: Node; whenTrue?: Node; whenFalse?: Node }
    | { k: 'conditional'; condition: Node; whenTrue: Node; whenFalse: Node }
    | { k: 'matches'; left: Node; pattern: string }
    | { k: 'contains'; left: Node; target: string }
    | { k: 'duration'; amount: number; unit: string }
    | { k: 'unknown'; raw: unknown };

const NUMERIC = /^-?\d+(\.\d+)?$/;

export function coerceLiteral(v: unknown): string | number | boolean | null {
    if (v === null || v === undefined) return null;
    if (typeof v === 'number' || typeof v === 'boolean') return v;
    const s = String(v);
    if (s === 'true') return true;
    if (s === 'false') return false;
    if (s === 'null') return null;
    if (NUMERIC.test(s)) return Number(s);
    return s;
}

function pathString(p: unknown): string {
    if (typeof p === 'string') return p;
    if (p && typeof p === 'object' && 'path' in p) return pathString((p as { path: unknown }).path);
    return '';
}

/** A member of an `in { … }` set as the parser writes it: a bare name (an enum value) comes as `{ path }`, a
 *  literal as `{ kind, value }` or `{ value }`, an old parser's member as the plain text. */
function setMember(v: unknown): string | number | boolean {
    if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if ('path' in o) return pathString(o);
        if ('value' in o) {
            if (o.kind === 'string') return String(o.value ?? '');
            if (o.kind === 'number') return typeof o.value === 'number' ? o.value : Number(o.value);
            if (o.kind === 'boolean') return o.value === true || o.value === 'true';
            return coerceLiteral(o.value) as string | number | boolean;
        }
    }
    return coerceLiteral(v) as string | number | boolean;
}

function listOf(v: unknown): unknown[] {
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if (Array.isArray(o.args)) return o.args;
        if (Array.isArray(o.values)) return o.values;
    }
    return [];
}

const objectCache = new WeakMap<object, Node>();
const stringCache = new Map<string, Node>();

export function parseExpr(e: Expr | unknown): Node {
    if (typeof e === 'string') {
        let n = stringCache.get(e);
        if (!n) stringCache.set(e, (n = { k: 'path', path: e }));
        return n;
    }
    if (e !== null && typeof e === 'object') {
        const hit = objectCache.get(e);
        if (hit) return hit;
        const n = parseExprUncached(e);
        objectCache.set(e, n);
        return n;
    }
    return parseExprUncached(e);
}

function parseExprUncached(e: Expr | unknown): Node {
    if (e === null || e === undefined) return { k: 'unknown', raw: e };
    if (typeof e === 'string') return { k: 'path', path: e };
    if (typeof e === 'number' || typeof e === 'boolean') return { k: 'lit', value: e };
    if (typeof e !== 'object') return { k: 'unknown', raw: e };
    const o = e as Record<string, unknown>;
    const kind = typeof o.kind === 'string' ? o.kind : undefined;

    switch (kind) {
        case 'isDefined':
        case 'isNotDefined':
        case 'isNull':
        case 'isNotNull':
            return { k: kind, path: pathString(o.path) };
        case 'in':
        case 'notIn':
            return { k: kind, path: pathString(o.path), values: listOf(o.values).map(setMember) };
        case 'every':
            return { k: 'every', variable: String(o.variable ?? ''), collection: pathString(o.collection), body: parseExpr(o.body) };
        case 'exists':
        case 'forall':
            return {
                k: kind,
                variable: String(o.variable ?? ''),
                collection: pathString(o.collection),
                predicate: o.predicate !== undefined ? parseExpr(o.predicate) : undefined,
            };
        case 'if':
            return {
                k: 'if',
                condition: parseExpr(o.condition),
                body: o.body !== undefined ? parseExpr(o.body) : undefined,
                whenTrue: o.whenTrue !== undefined ? parseExpr(o.whenTrue) : undefined,
                whenFalse: o.whenFalse !== undefined ? parseExpr(o.whenFalse) : undefined,
            };
        case 'conditional':
            return { k: 'conditional', condition: parseExpr(o.condition), whenTrue: parseExpr(o.whenTrue), whenFalse: parseExpr(o.whenFalse) };
        case 'matches':
            return { k: 'matches', left: parseExpr(o.left), pattern: String((o.pattern as Record<string, unknown> | undefined)?.value ?? o.pattern ?? '') };
        case 'contains': {
            const contains: Node = { k: 'contains', left: parseExpr(o.left), target: pathString(o.target) };
            return o.negated === true ? { k: 'not', operand: contains } : contains;
        }
        // literals as specy-domain 1.7.0 tags them; untagged `{ value }` is read below
        case 'number':
            return { k: 'lit', value: typeof o.value === 'number' ? o.value : Number(o.value) };
        case 'string':
            return { k: 'lit', value: String(o.value ?? '') };
        case 'boolean':
            return { k: 'lit', value: o.value === true || o.value === 'true' };
        case 'null':
            return { k: 'lit', value: null };
        case 'duration':
            return { k: 'duration', amount: Number(o.amount), unit: String(o.unit) };
        case 'call':
            return { k: 'call', fn: pathString(o.path), args: listOf(o.args).map(parseExpr) };
        case 'named':
            return { k: 'named', name: String(o.name ?? ''), value: parseExpr(o.value) };
        case 'not':
            return { k: 'not', operand: parseExpr(o.operand) };
        case 'paren':
            return parseExpr(o.expr);
        default:
            break;
    }

    // Untagged nodes: unambiguous from their own properties (or legacy output).
    if ('left' in o && 'op' in o && 'right' in o) {
        return { k: 'bin', op: String(o.op), left: parseExpr(o.left), right: parseExpr(o.right) };
    }
    if (o.op === 'not' && 'operand' in o) return { k: 'not', operand: parseExpr(o.operand) };
    if ('path' in o && ('args' in o || (o.path !== null && typeof o.path === 'object'))) {
        return { k: 'call', fn: pathString(o.path), args: listOf(o.args).map(parseExpr) };
    }
    if ('variable' in o && 'collection' in o && 'body' in o) {
        return { k: 'every', variable: String(o.variable), collection: pathString(o.collection), body: parseExpr(o.body) };
    }
    if ('condition' in o && ('body' in o || 'whenTrue' in o)) {
        if ('whenFalse' in o && !('body' in o)) {
            return { k: 'conditional', condition: parseExpr(o.condition), whenTrue: parseExpr(o.whenTrue), whenFalse: parseExpr(o.whenFalse) };
        }
        return {
            k: 'if',
            condition: parseExpr(o.condition),
            body: o.body !== undefined ? parseExpr(o.body) : undefined,
            whenTrue: o.whenTrue !== undefined ? parseExpr(o.whenTrue) : undefined,
            whenFalse: o.whenFalse !== undefined ? parseExpr(o.whenFalse) : undefined,
        };
    }
    if ('left' in o && 'pattern' in o) {
        return { k: 'matches', left: parseExpr(o.left), pattern: String((o.pattern as Record<string, unknown>)?.value ?? o.pattern) };
    }
    if ('left' in o && 'target' in o) return { k: 'contains', left: parseExpr(o.left), target: pathString(o.target) };
    if ('amount' in o && 'unit' in o) return { k: 'duration', amount: Number(o.amount), unit: String(o.unit) };
    if ('expr' in o) return parseExpr(o.expr);
    if ('value' in o && Object.keys(o).length === 1) return { k: 'lit', value: coerceLiteral(o.value) };
    if ('path' in o && typeof o.path === 'string') return { k: 'path', path: o.path };
    return { k: 'unknown', raw: e };
}

/** `lhs = rhs` with a dot-path on the left: the shape a generator can derive. */
export function asEquality(n: Node): { lhs: string; rhs: Node } | undefined {
    if (n.k !== 'bin' || n.op !== '=') return undefined;
    if (n.left.k === 'path') return { lhs: n.left.path, rhs: n.right };
    if (n.right.k === 'path') return { lhs: n.right.path, rhs: n.left };
    return undefined;
}

export type Cmp = '>' | '>=' | '<' | '<=' | '=' | '!=';

/** `path cmp literal` (either side) normalised to path-on-left. */
export function asBound(n: Node): { path: string; op: Cmp; value: number } | undefined {
    if (n.k !== 'bin') return undefined;
    const ops: Record<string, Cmp> = { '>': '>', '>=': '>=', '<': '<', '<=': '<=', '=': '=', '!=': '!=' };
    const op = ops[n.op];
    if (!op) return undefined;
    if (n.left.k === 'path' && n.right.k === 'lit' && typeof n.right.value === 'number') {
        return { path: n.left.path, op, value: n.right.value };
    }
    if (n.right.k === 'path' && n.left.k === 'lit' && typeof n.left.value === 'number') {
        const flip: Record<Cmp, Cmp> = { '>': '<', '>=': '<=', '<': '>', '<=': '>=', '=': '=', '!=': '!=' };
        return { path: n.right.path, op: flip[op], value: n.left.value };
    }
    return undefined;
}

/** Every dot-path mentioned in the expression (binder variables included). */
export function pathsOf(n: Node, out: string[] = []): string[] {
    switch (n.k) {
        case 'path':
        case 'isDefined':
        case 'isNotDefined':
        case 'isNull':
        case 'isNotNull':
        case 'in':
        case 'notIn':
            out.push(n.path);
            break;
        case 'bin':
            pathsOf(n.left, out);
            pathsOf(n.right, out);
            break;
        case 'not':
            pathsOf(n.operand, out);
            break;
        case 'call':
            n.args.forEach(a => pathsOf(a, out));
            break;
        case 'named':
            pathsOf(n.value, out);
            break;
        case 'every':
            out.push(n.collection);
            pathsOf(n.body, out);
            break;
        case 'exists':
        case 'forall':
            out.push(n.collection);
            if (n.predicate) pathsOf(n.predicate, out);
            break;
        case 'if':
            pathsOf(n.condition, out);
            if (n.body) pathsOf(n.body, out);
            if (n.whenTrue) pathsOf(n.whenTrue, out);
            if (n.whenFalse) pathsOf(n.whenFalse, out);
            break;
        case 'conditional':
            pathsOf(n.condition, out);
            pathsOf(n.whenTrue, out);
            pathsOf(n.whenFalse, out);
            break;
        case 'matches':
            pathsOf(n.left, out);
            break;
        case 'contains':
            pathsOf(n.left, out);
            out.push(n.target);
            break;
        default:
            break;
    }
    return out;
}

/** Human-readable rendering, used in conflict messages and certificates. */
export function render(n: Node): string {
    switch (n.k) {
        case 'path':
            return n.path;
        case 'lit':
            return typeof n.value === 'string' ? JSON.stringify(n.value) : String(n.value);
        case 'bin':
            return `${render(n.left)} ${n.op} ${render(n.right)}`;
        case 'not':
            return `not ${render(n.operand)}`;
        case 'call':
            return `${n.fn}(${n.args.map(render).join(', ')})`;
        case 'isDefined':
            return `${n.path} is defined`;
        case 'isNotDefined':
            return `${n.path} is not defined`;
        case 'isNull':
            return `${n.path} is null`;
        case 'isNotNull':
            return `${n.path} is not null`;
        case 'in':
            return `${n.path} in {${n.values.join(', ')}}`;
        case 'notIn':
            return `${n.path} not in {${n.values.join(', ')}}`;
        case 'every':
            return `every ${n.variable} in ${n.collection} { ${render(n.body)} }`;
        case 'exists':
        case 'forall':
            return `${n.k} ${n.variable} in ${n.collection}${n.predicate ? ` where ${render(n.predicate)}` : ''}`;
        case 'if':
            return n.body ? `if ${render(n.condition)} { ${render(n.body)} }` : `if ${render(n.condition)} then ${n.whenTrue ? render(n.whenTrue) : '?'} else ${n.whenFalse ? render(n.whenFalse) : '?'}`;
        case 'conditional':
            return `${render(n.condition)} ? ${render(n.whenTrue)} : ${render(n.whenFalse)}`;
        case 'matches':
            return `${render(n.left)} matches ${JSON.stringify(n.pattern)}`;
        case 'contains':
            return `${render(n.left)} contains ${n.target}`;
        case 'duration':
            return `${n.amount} ${n.unit}`;
        case 'named':
            return `${n.name} = ${render(n.value)}`;
        case 'unknown':
            return '<unsupported expression>';
    }
}

/**
 * Evaluate a domain expression against a row. Used to apply invariants that
 * can be checked but not inverted, to resolve event payloads, and to decide
 * eligibility for conditional invariants during category assignment.
 *
 * Returns `undefined` for anything it cannot evaluate, never a guess.
 */
import type { Node } from '../domain/expr.js';
import { lowerFirst } from '../domain/index.js';

export interface Scope {
    get(path: string): unknown;
    /** A nested scope that binds `variable` to `value` (quantifiers). */
    bind(variable: string, value: unknown): Scope;
}

export interface RowScopeOptions {
    entity: string;
    /** Rows reachable through single references, keyed by reference name. */
    parents?: Record<string, Record<string, unknown> | undefined>;
    /** Rows reachable through collection references, keyed by reference name. */
    children?: Record<string, Record<string, unknown>[]>;
    /** Extra named roots, e.g. invariant params `order: Order` bound to the row itself. */
    roots?: Record<string, unknown>;
}

export function getPath(obj: unknown, segments: readonly string[]): unknown {
    let cur: unknown = obj;
    for (const s of segments) {
        if (cur === null || cur === undefined) return undefined;
        if (Array.isArray(cur)) {
            cur = cur.map(item => getPath(item, [s]));
            continue;
        }
        if (typeof cur !== 'object') return undefined;
        cur = (cur as Record<string, unknown>)[s];
    }
    return cur;
}

export function setPath(obj: Record<string, unknown>, segments: readonly string[], value: unknown): void {
    let cur = obj;
    for (let i = 0; i < segments.length - 1; i++) {
        const s = segments[i];
        const next = cur[s];
        if (next === null || next === undefined || typeof next !== 'object') {
            cur[s] = {};
        }
        cur = cur[s] as Record<string, unknown>;
    }
    cur[segments[segments.length - 1]] = value;
}

export function rowScope(row: Record<string, unknown>, opts: RowScopeOptions, bindings: Record<string, unknown> = {}): Scope {
    const self = {
        get(path: string): unknown {
            const segs = path.split('.').filter(Boolean);
            if (segs.length === 0) return undefined;
            const head = segs[0];
            if (head in bindings) return getPath(bindings[head], segs.slice(1));
            if (opts.roots && head in opts.roots) return getPath(opts.roots[head], segs.slice(1));
            if (head === opts.entity || head === lowerFirst(opts.entity)) return getPath(row, segs.slice(1));
            if (opts.parents && head in opts.parents) return getPath(opts.parents[head], segs.slice(1));
            if (opts.children && head in opts.children) return getPath(opts.children[head], segs.slice(1));
            return getPath(row, segs);
        },
        bind(variable: string, value: unknown): Scope {
            return rowScope(row, opts, { ...bindings, [variable]: value });
        },
    };
    return self;
}

const NUM_OPS = new Set(['+', '-', '*', '/']);
const CMP_OPS = new Set(['=', '!=', '>', '<', '>=', '<=']);

function toComparable(v: unknown): unknown {
    if (v instanceof Date) return v.getTime();
    return v;
}

function isNumberLike(v: unknown): v is number {
    return typeof v === 'number' && Number.isFinite(v);
}

export function evaluate(node: Node, scope: Scope, now: Date): unknown {
    switch (node.k) {
        case 'lit':
            return node.value;
        case 'path': {
            const v = scope.get(node.path);
            // A bare single-segment path that resolves to nothing is an enum member
            // used as a literal (`status = active`).
            if (v === undefined && !node.path.includes('.')) return node.path;
            return v;
        }
        case 'isDefined':
        case 'isNotNull': {
            const v = scope.get(node.path);
            return v !== undefined && v !== null;
        }
        case 'isNotDefined':
        case 'isNull': {
            const v = scope.get(node.path);
            return v === undefined || v === null;
        }
        case 'in':
        case 'notIn': {
            const v = scope.get(node.path);
            const hit = node.values.some(x => x === v || String(x) === String(v));
            return node.k === 'in' ? hit : !hit;
        }
        case 'not': {
            const v = evaluate(node.operand, scope, now);
            return typeof v === 'boolean' ? !v : undefined;
        }
        case 'bin': {
            if (node.op === 'and' || node.op === 'or') {
                const l = evaluate(node.left, scope, now);
                const r = evaluate(node.right, scope, now);
                if (typeof l !== 'boolean' || typeof r !== 'boolean') return undefined;
                return node.op === 'and' ? l && r : l || r;
            }
            if (node.op === '?:') {
                const l = evaluate(node.left, scope, now);
                return l === null || l === undefined ? evaluate(node.right, scope, now) : l;
            }
            const l = toComparable(evaluate(node.left, scope, now));
            const r = toComparable(evaluate(node.right, scope, now));
            if (NUM_OPS.has(node.op)) {
                if (!isNumberLike(l) || !isNumberLike(r)) return undefined;
                switch (node.op) {
                    case '+':
                        return l + r;
                    case '-':
                        return l - r;
                    case '*':
                        return l * r;
                    case '/':
                        return r === 0 ? undefined : l / r;
                }
            }
            if (CMP_OPS.has(node.op)) {
                if (l === undefined || r === undefined) return undefined;
                switch (node.op) {
                    case '=':
                        return looseEquals(l, r);
                    case '!=':
                        return !looseEquals(l, r);
                    case '>':
                        return (l as number) > (r as number);
                    case '<':
                        return (l as number) < (r as number);
                    case '>=':
                        return (l as number) >= (r as number);
                    case '<=':
                        return (l as number) <= (r as number);
                }
            }
            return undefined;
        }
        case 'call':
            return evaluateCall(node.fn, node.args, scope, now);
        case 'every': {
            const coll = scope.get(node.collection);
            if (!Array.isArray(coll)) return undefined;
            for (const item of coll) {
                const v = evaluate(node.body, scope.bind(node.variable, item), now);
                if (v !== true) return v === false ? false : undefined;
            }
            return true;
        }
        case 'exists':
        case 'forall': {
            const coll = scope.get(node.collection);
            if (!Array.isArray(coll)) return undefined;
            if (!node.predicate) return node.k === 'exists' ? coll.length > 0 : true;
            let sawUnknown = false;
            for (const item of coll) {
                const v = evaluate(node.predicate, scope.bind(node.variable, item), now);
                if (v === undefined) sawUnknown = true;
                if (node.k === 'exists' && v === true) return true;
                if (node.k === 'forall' && v === false) return false;
            }
            if (sawUnknown) return undefined;
            return node.k === 'forall';
        }
        case 'if': {
            const c = evaluate(node.condition, scope, now);
            if (node.body) {
                // Implication: if A { B } ≡ not A or B.
                if (c === false) return true;
                if (c !== true) return undefined;
                return evaluate(node.body, scope, now);
            }
            if (c === true && node.whenTrue) return evaluate(node.whenTrue, scope, now);
            if (c === false && node.whenFalse) return evaluate(node.whenFalse, scope, now);
            return undefined;
        }
        case 'conditional': {
            const c = evaluate(node.condition, scope, now);
            if (c === true) return evaluate(node.whenTrue, scope, now);
            if (c === false) return evaluate(node.whenFalse, scope, now);
            return undefined;
        }
        case 'matches': {
            const l = evaluate(node.left, scope, now);
            if (typeof l !== 'string') return undefined;
            try {
                return new RegExp(node.pattern).test(l);
            } catch {
                return undefined;
            }
        }
        case 'contains': {
            const l = evaluate(node.left, scope, now);
            const t = scope.get(node.target);
            if (Array.isArray(l)) return l.some(x => looseEquals(x, t));
            if (typeof l === 'string' && typeof t === 'string') return l.includes(t);
            return undefined;
        }
        case 'duration':
            return durationMs(node.amount, node.unit);
        case 'unknown':
            return undefined;
    }
}

function looseEquals(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a === null || a === undefined || b === null || b === undefined) return false;
    if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-9;
    return String(a) === String(b);
}

function evaluateCall(fn: string, args: Node[], scope: Scope, now: Date): unknown {
    const name = fn.split('.').pop() ?? fn;
    const argv = args.map(a => evaluate(a, scope, now));
    const nums = (v: unknown): number[] | undefined => {
        if (!Array.isArray(v)) return undefined;
        const flat = v.flat(Infinity).filter(x => x !== null && x !== undefined);
        return flat.every(isNumberLike) ? (flat as number[]) : undefined;
    };
    switch (name) {
        case 'now':
            return now;
        case 'today':
            return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
        case 'sum': {
            const xs = nums(argv[0]);
            return xs ? xs.reduce((s, x) => s + x, 0) : undefined;
        }
        case 'count':
            // a collection counts its items; one value counts 0 or 1
            return Array.isArray(argv[0]) ? argv[0].length : argv[0] === null || argv[0] === undefined ? 0 : 1;
        case 'size':
            return Array.isArray(argv[0]) ? argv[0].length : typeof argv[0] === 'string' ? argv[0].length : undefined;
        case 'min': {
            const xs = nums(argv[0]);
            return xs && xs.length > 0 ? Math.min(...xs) : undefined;
        }
        case 'max': {
            const xs = nums(argv[0]);
            return xs && xs.length > 0 ? Math.max(...xs) : undefined;
        }
        case 'avg': {
            const xs = nums(argv[0]);
            return xs && xs.length > 0 ? xs.reduce((s, x) => s + x, 0) / xs.length : undefined;
        }
        case 'abs':
            return isNumberLike(argv[0]) ? Math.abs(argv[0]) : undefined;
        case 'isEmpty':
            return Array.isArray(argv[0]) ? argv[0].length === 0 : argv[0] === null || argv[0] === undefined;
        case 'isNotEmpty':
            return Array.isArray(argv[0]) ? argv[0].length > 0 : argv[0] !== null && argv[0] !== undefined;
        default:
            return undefined;
    }
}

export function durationMs(amount: number, unit: string): number {
    switch (unit) {
        case 'ms':
            return amount;
        case 's':
        case 'seconds':
            return amount * 1000;
        case 'min':
        case 'minutes':
            return amount * 60_000;
        case 'h':
        case 'hours':
            return amount * 3_600_000;
        case 'd':
        case 'days':
        case 'businessDay':
        case 'businessDays':
            return amount * 86_400_000;
        case 'w':
        case 'weeks':
            return amount * 7 * 86_400_000;
        case 'months':
            return amount * 30 * 86_400_000;
        case 'y':
        case 'years':
            return amount * 365 * 86_400_000;
        default:
            return amount;
    }
}

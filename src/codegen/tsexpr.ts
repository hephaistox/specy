/**
 * A domain expression as a TypeScript expression over one individual `o`.
 * Comparisons follow the certificate's SQL CHECK reading: a comparison with a
 * null does not break the rule. The helpers (`nn`, `cmp`, `arith`, `sum`,
 * `agg`) live in the emitted kinds.ts runtime.
 */
import { render, type Node } from '../domain/expr.js';

export interface TsContext {
    /** The variable holding the individual. */
    self: string;
    /** The element's own field names: a bare name that is not one is an enum member. */
    own: Set<string>;
    /** The identifier holding as-of (`now()`, `today()`). */
    asOf: string;
    /** The prefix of the runtime helpers (`k.` when kinds.ts is imported as a namespace). */
    rt: string;
}

export class TsUnsupported extends Error {}

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** `.name` or `["name"]`. */
export const prop = (name: string): string => (IDENT.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`);

/** `o.a?.b?.c`: the first hop is never null, the rest may be. */
export function access(root: string, segs: readonly string[]): string {
    return segs.map((s, i) => (i === 0 ? prop(s) : `?${prop(s)}`)).reduce((acc, s) => acc + s, root);
}

const DURATION_MS: Record<string, number> = { ms: 1, s: 1000, sec: 1000, second: 1000, seconds: 1000, m: 60_000, min: 60_000, minute: 60_000, minutes: 60_000, h: 3_600_000, hour: 3_600_000, hours: 3_600_000, d: 86_400_000, day: 86_400_000, days: 86_400_000, w: 604_800_000, week: 604_800_000, weeks: 604_800_000 };

export function renderTs(node: Node, ctx: TsContext, bound: Set<string> = new Set()): string {
    const go = (n: Node): string => renderTs(n, ctx, bound);
    switch (node.k) {
        case 'path': {
            const segs = node.path.split('.');
            if (bound.has(segs[0])) return segs.length === 1 ? segs[0] : access(segs[0], segs.slice(1)).replace(prop(segs[1]), `?${prop(segs[1])}`);
            if (ctx.own.has(segs[0])) return access(ctx.self, segs);
            if (segs.length === 1) {
                if (node.path === 'true' || node.path === 'false') return node.path;
                if (node.path === 'null') return 'null';
                // a bare name that is not a field: an enum member
                return JSON.stringify(node.path);
            }
            throw new TsUnsupported(`reads ${node.path}`);
        }
        case 'lit':
            return node.value === null ? 'null' : JSON.stringify(node.value);
        case 'bin': {
            const op = node.op.toLowerCase();
            if (op === 'and' || op === '&&') return `(${go(node.left)} && ${go(node.right)})`;
            if (op === 'or' || op === '||') return `(${go(node.left)} || ${go(node.right)})`;
            if (['=', '==', '!=', '<>', '<', '<=', '>', '>='].includes(op)) return `${ctx.rt}cmp(${JSON.stringify(op === '==' ? '=' : op)}, ${go(node.left)}, ${go(node.right)})`;
            if (['+', '-', '*', '/', '%'].includes(op)) return `${ctx.rt}arith(${JSON.stringify(op)}, ${go(node.left)}, ${go(node.right)})`;
            throw new TsUnsupported(`uses the operator ${node.op}`);
        }
        case 'not':
            return `!(${go(node.operand)})`;
        case 'call': {
            const fn = node.fn;
            const arg = node.args[0];
            if (fn === 'now' || fn === 'today') return ctx.asOf;
            if (['sum', 'min', 'max', 'avg'].includes(fn)) {
                if (!arg || arg.k !== 'path') throw new TsUnsupported(`aggregates over ${arg ? render(arg) : 'nothing'}`);
                const [coll, ...member] = arg.path.split('.');
                const items = `(${access(ctx.self, [coll])} ?? []).map((x: any) => ${access('x', member)})`;
                return fn === 'sum' ? `${ctx.rt}sum(${items})` : `${ctx.rt}agg(${JSON.stringify(fn)}, ${items})`;
            }
            if (['count', 'size', 'isEmpty', 'isNotEmpty'].includes(fn)) {
                if (!arg || arg.k !== 'path') throw new TsUnsupported(`counts ${arg ? render(arg) : 'nothing'}`);
                const len = `(${access(ctx.self, arg.path.split('.'))} ?? []).length`;
                return fn === 'isEmpty' ? `(${len} === 0)` : fn === 'isNotEmpty' ? `(${len} > 0)` : len;
            }
            if (fn === 'length') return `${ctx.rt}len(${go(arg)})`;
            if (['abs', 'round', 'floor', 'ceil'].includes(fn)) return `(${ctx.rt}nn(${go(arg)}) ? Math.${fn}(Number(${go(arg)})) : null)`;
            throw new TsUnsupported(`calls ${fn}()`);
        }
        case 'isDefined':
        case 'isNotNull':
            return `${ctx.rt}nn(${pathTs(node.path, ctx, bound)})`;
        case 'isNotDefined':
        case 'isNull':
            return `!${ctx.rt}nn(${pathTs(node.path, ctx, bound)})`;
        case 'in':
        case 'notIn': {
            const p = pathTs(node.path, ctx, bound);
            const test = `${JSON.stringify(node.values)}.map(String).includes(String(${p}))`;
            return node.k === 'in' ? `(!${ctx.rt}nn(${p}) || ${test})` : `(!${ctx.rt}nn(${p}) || !${test})`;
        }
        case 'every':
        case 'forall':
        case 'exists': {
            const inner = new Set([...bound, node.variable]);
            const items = `(${access(ctx.self, node.collection.split('.'))} ?? [])`;
            const body = node.k === 'every' ? node.body : node.predicate;
            const pred = body ? renderTs(body, ctx, inner) : 'true';
            return node.k === 'exists' ? `${items}.some((${node.variable}: any) => ${pred})` : `${items}.every((${node.variable}: any) => ${pred})`;
        }
        case 'if': {
            const c = go(node.condition);
            if (node.body) return `(!(${c}) || (${go(node.body)}))`;
            return `((${c}) ? (${node.whenTrue ? go(node.whenTrue) : 'true'}) : (${node.whenFalse ? go(node.whenFalse) : 'true'}))`;
        }
        case 'conditional':
            return `((${go(node.condition)}) ? (${go(node.whenTrue)}) : (${go(node.whenFalse)}))`;
        case 'matches':
            return `(!${ctx.rt}nn(${go(node.left)}) || new RegExp(${JSON.stringify(node.pattern)}).test(String(${go(node.left)})))`;
        case 'contains':
            return `(!${ctx.rt}nn(${go(node.left)}) || String(${go(node.left)}).includes(${JSON.stringify(node.target)}))`;
        case 'duration': {
            const unit = DURATION_MS[node.unit.toLowerCase()];
            if (!unit) throw new TsUnsupported(`uses the duration unit ${node.unit}`);
            return String(node.amount * unit);
        }
        case 'named':
            throw new TsUnsupported(`passes the named argument ${node.name}`);
        case 'unknown':
            throw new TsUnsupported('is not readable');
    }
}

function pathTs(path: string, ctx: TsContext, bound: Set<string>): string {
    return renderTs({ k: 'path', path }, ctx, bound);
}

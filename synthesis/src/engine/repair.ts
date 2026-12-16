/**
 * Values a rule requires of a row, and repairs that give them.
 *
 * A pin is what one atom of a condition asks of one field (`= v`, `in {…}`, a
 * bound, defined or null); `pinValue` draws a value that satisfies it within the
 * field's own constraints. `repairRow` makes a row-level invariant true on a
 * generated row by changing only fields nothing else pinned: a conjunction
 * repairs each part, a disjunction the first part it can, an implication its
 * consequence first and its condition otherwise.
 */
import type { Node } from '../domain/expr.js';
import type { Stream } from '../rng/stream.js';
import { GenerationInfeasible } from './apportion.js';
import { getPath, setPath } from './eval.js';
import { genField, type GenContext } from './values.js';
import type { EntityPlan } from './plan.js';
import { pinsOf, type Binding, type Pin } from './conditions.js';
import { holds } from './joint.js';
import type { RowInvariant } from './invariants.js';

/** A value for a field a walked precondition reads: the one it requires, or one it allows. */
export function pinValue(ep: EntityPlan, pin: Pin, rng: Stream, ctx: GenContext, already: unknown): unknown {
    const r = ctx.index.resolve(pin.segments.join('.'), ep.construct);
    const leaf = r?.hops[r.hops.length - 1];
    const field = leaf?.field;
    const t = r?.leaf;
    const members: (string | boolean)[] | undefined = t?.kind === 'enum' ? ctx.index.enumMembers(t.name).map(m => ctx.index.enumLiteral(t.name, m)) : t?.kind === 'primitive' && t.primitive === 'boolean' ? [true, false] : undefined;
    const fits = (v: unknown) => satisfiesPin(pin, v);
    if (already !== undefined && fits(already)) return already;
    switch (pin.kind) {
        case 'equal':
            return pin.values![0];
        case 'oneOf':
            return rng.pick(pin.values!);
        case 'notOneOf': {
            const others = (members ?? []).filter(m => !pin.values!.some(v => String(v) === String(m)));
            if (!others.length) throw new GenerationInfeasible(`${ep.name}.${pin.segments.join('.')}: a walked precondition excludes every value.`, { pin });
            return rng.pick(others);
        }
        case 'null':
            return null;
        case 'defined': {
            if (!field || !r) throw new GenerationInfeasible(`${ep.name}.${pin.segments.join('.')} cannot be generated.`, {});
            const owner = leaf!.owner;
            const v = genField({ ...field, optional: false, constraints: (field.constraints ?? []).filter(c => c.trim() !== 'optional') }, owner, rng, ctx);
            return v ?? (members ? rng.pick(members) : 'value');
        }
        case 'bounds': {
            const c = field ? ctx.index.constraintsOf(field) : { raw: [] as string[] };
            const integer = t?.kind === 'primitive' && (t.primitive === 'int' || t.primitive === 'long');
            const step = integer ? 1 : 10 ** -ctx.decimals;
            let lo = Math.max(c.min ?? Number.NEGATIVE_INFINITY, pin.min !== undefined ? pin.min + (pin.minStrict ? step : 0) : Number.NEGATIVE_INFINITY);
            let hi = Math.min(c.max ?? Number.POSITIVE_INFINITY, pin.max !== undefined ? pin.max - (pin.maxStrict ? step : 0) : Number.POSITIVE_INFINITY);
            if (!Number.isFinite(lo)) lo = Number.isFinite(hi) ? hi - 100 : 0;
            if (!Number.isFinite(hi)) hi = lo + (integer ? 100 : 1000);
            if (lo > hi) throw new GenerationInfeasible(`${ep.name}.${pin.segments.join('.')}: a walked precondition needs a value in [${pin.min ?? '-∞'}, ${pin.max ?? '∞'}] the field's own bounds exclude.`, { pin });
            if (integer) return rng.int(Math.ceil(lo), Math.floor(hi));
            const f = 10 ** ctx.decimals;
            return Math.min(hi, Math.max(lo, Math.round((lo + (hi - lo) * rng.uniform()) * f) / f));
        }
    }
}

export function satisfiesPin(pin: Pin, v: unknown): boolean {
    switch (pin.kind) {
        case 'equal':
            return String(v) === String(pin.values![0]);
        case 'oneOf':
            return pin.values!.some(x => String(x) === String(v));
        case 'notOneOf':
            return v !== null && v !== undefined && !pin.values!.some(x => String(x) === String(v));
        case 'null':
            return v === null;
        case 'defined':
            return v !== null && v !== undefined;
        case 'bounds':
            return typeof v === 'number' && (pin.min === undefined || (pin.minStrict ? v > pin.min : v >= pin.min)) && (pin.max === undefined || (pin.maxStrict ? v < pin.max : v <= pin.max));
    }
}

type Row = Record<string, unknown>;

function clone(row: Row): Row {
    const out: Row = {};
    for (const [k, v] of Object.entries(row)) out[k] = v !== null && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v) ? clone(v as Row) : v;
    return out;
}

const FLIP: Record<string, string> = { '<': '>', '<=': '>=', '>': '<', '>=': '<=', '=': '=', '!=': '!=' };
const NEGATE: Record<string, string> = { '<': '>=', '<=': '>', '>': '<=', '>=': '<', '=': '!=', '!=': '=' };

/** not n, pushed down to atoms. */
function negate(n: Node): Node {
    switch (n.k) {
        case 'not':
            return n.operand;
        case 'bin':
            if (n.op === 'and') return { k: 'bin', op: 'or', left: negate(n.left), right: negate(n.right) };
            if (n.op === 'or') return { k: 'bin', op: 'and', left: negate(n.left), right: negate(n.right) };
            if (NEGATE[n.op]) return { ...n, op: NEGATE[n.op] };
            return { k: 'not', operand: n };
        case 'isDefined':
            return { k: 'isNotDefined', path: n.path };
        case 'isNotNull':
            return { k: 'isNull', path: n.path };
        case 'isNotDefined':
            return { k: 'isDefined', path: n.path };
        case 'isNull':
            return { k: 'isNotNull', path: n.path };
        case 'in':
            return { ...n, k: 'notIn' };
        case 'notIn':
            return { ...n, k: 'in' };
        case 'if':
            return n.body ? { k: 'bin', op: 'and', left: n.condition, right: negate(n.body) } : { k: 'not', operand: n };
        default:
            return { k: 'not', operand: n };
    }
}

export interface RepairContext {
    ep: EntityPlan;
    ctx: GenContext;
    rng: Stream;
    /** Fields (top-level names) the repair may change. */
    free: (field: string) => boolean;
    /** The rows the invariant reads through references, as they stand. */
    parents?: Map<string, Row | undefined>;
}

function snapsOf(parents: Map<string, Row | undefined> | undefined) {
    return new Map([...(parents ?? new Map<string, Row | undefined>())].map(([k, v]) => [k, v ? { exists: true, row: v } : { exists: false, row: {} }]));
}

/** Does the invariant hold on the row as it stands (a comparison with null does not break it)? */
export function invariantHolds(inv: RowInvariant, row: Row, ctx: GenContext, parents?: Map<string, Row | undefined>): boolean {
    return holds({ expr: inv.expr, bindings: inv.bindings, text: '', support: 'walk' }, { self: { exists: true, row }, parents: snapsOf(parents), now: ctx.asOf, nullIsUnknown: true });
}

/** Make the invariant true on the row; false when no field it may change can. */
export function repairRow(inv: RowInvariant, row: Row, rc: RepairContext): boolean {
    const parents = snapsOf(rc.parents);
    const test = (n: Node, r: Row) => holds({ expr: n, bindings: inv.bindings, text: '', support: 'walk' }, { self: { exists: true, row: r }, parents, now: rc.ctx.asOf, nullIsUnknown: true });
    const segmentsOf = (p: string): string[] | undefined => {
        const b: Binding | undefined = inv.bindings.get(p);
        return b && b.role === 'self' && b.column !== 'children' ? b.segments : undefined;
    };
    const writable = (p: string) => {
        const s = segmentsOf(p);
        const b = inv.bindings.get(p);
        return s && b?.column === 'static' && rc.free(s[0]) ? s : undefined;
    };
    const isNow = (n: Node) => n.k === 'call' && (n.fn === 'now' || n.fn === 'today') && n.args.length === 0;

    // a required field is never emptied to make a rule hold: the repair takes another way, or none
    const required = (segments: string[]) => {
        const f = rc.ctx.index.resolve(segments.join('.'), rc.ep.construct)?.hops[0]?.field;
        return !!f && !rc.ctx.index.constraintsOf(f).optional;
    };
    const atom = (n: Node, r: Row): boolean => {
        const pins = pinsOf(n, inv.bindings, true);
        if (pins && pins.every(p => rc.free(p.segments[0])) && !pins.some(p => p.kind === 'null' && required(p.segments))) {
            for (const p of pins) setPath(r, p.segments, pinValue(rc.ep, p, rc.rng, rc.ctx, getPath(r, p.segments)));
            return test(n, r);
        }
        if (n.k === 'bin' && FLIP[n.op]) {
            const pairs: [Node, Node, string][] = [[n.left, n.right, n.op], [n.right, n.left, FLIP[n.op]]];
            for (const [mine, theirs, op] of pairs) {
                if (mine.k !== 'path') continue;
                const seg = writable(mine.path);
                if (!seg) continue;
                const field = rc.ctx.index.resolve(seg.join('.'), rc.ep.construct);
                const prim = field?.leaf.kind === 'primitive' ? field.leaf.primitive : undefined;
                let ref: unknown;
                if (isNow(theirs)) ref = theirs.k === 'call' && theirs.fn === 'today' ? new Date(Date.UTC(rc.ctx.asOf.getUTCFullYear(), rc.ctx.asOf.getUTCMonth(), rc.ctx.asOf.getUTCDate())) : rc.ctx.asOf;
                else if (theirs.k === 'lit') ref = theirs.value;
                else if (theirs.k === 'path') {
                    const os = segmentsOf(theirs.path);
                    const b = inv.bindings.get(theirs.path);
                    ref = b?.role === 'literal' ? b.literal : os ? getPath(r, os) : undefined;
                }
                if (ref === undefined || ref === null) continue;
                let v: unknown;
                if (ref instanceof Date) {
                    const day = 86_400_000;
                    const span = (1 + rc.rng.int(0, 89)) * day;
                    const t = ref.getTime();
                    v = op === '>' || op === '>=' ? new Date(t + span) : op === '<' || op === '<=' ? new Date(t - span) : op === '=' ? new Date(t) : new Date(t + span);
                    if (prim === 'date') v = new Date(Date.UTC((v as Date).getUTCFullYear(), (v as Date).getUTCMonth(), (v as Date).getUTCDate()));
                    else v = new Date(Math.floor((v as Date).getTime() / 1000) * 1000);
                } else if (typeof ref === 'number') {
                    const step = prim === 'int' || prim === 'long' ? 1 : 10 ** -rc.ctx.decimals;
                    v = op === '>' ? ref + step : op === '<' ? ref - step : op === '!=' ? ref + step : ref;
                } else if (op === '=') v = ref;
                else continue;
                setPath(r, seg, v);
                if (test(n, r)) return true;
            }
        }
        return false;
    };

    const fix = (n: Node, r: Row): boolean => {
        if (test(n, r)) return true;
        if (n.k === 'bin' && n.op === 'and') return fix(n.left, r) && fix(n.right, r) && test(n, r);
        if (n.k === 'bin' && n.op === 'or') {
            for (const part of [n.left, n.right]) {
                const trial = clone(r);
                if (fix(part, trial) && test(n, trial)) {
                    Object.assign(r, trial);
                    return true;
                }
            }
            return false;
        }
        if (n.k === 'if' && n.body) {
            for (const part of [n.body, negate(n.condition)]) {
                const trial = clone(r);
                if (fix(part, trial) && test(n, trial)) {
                    Object.assign(r, trial);
                    return true;
                }
            }
            return false;
        }
        if (n.k === 'not') return fix(negate(n.operand), r);
        return atom(n, r);
    };
    return fix(inv.expr, row);
}

export { GenerationInfeasible };

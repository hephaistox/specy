/**
 * The model's expressions evaluated on the individuals of a generation (no dataset).
 *
 * A rule is compiled once against the model (`compile`): every path is resolved
 * statically, from the instance the rule is about, its parameters, the variables of
 * its quantifiers, or (agreements) its participants, to a field, a value member, a
 * reference, an enum member or a literal (a quoted text, a number; a bare name is never a
 * text). What names nothing the model declares, a function synthy does not know, or a
 * comparison between a list and a single value makes the rule unreadable (`Unreadable`), for every instance alike. The compiled
 * closure then reads one instance: references `{ $ref, id }` are followed to the
 * individuals of the generation, owned parts are read where they are nested.
 *
 * Semantics: `docs/OPERATION_SEMANTICS.md` (draft 1) §3 and §5. Three truth values
 * (`true`, `false`, `undefined` for unknown); a comparison with null is unknown;
 * `and`, `or`, `not`, `if` follow three-valued logic; numbers are equal within
 * half a millionth, as they are written (GENERATION-METAMODEL.md, Check: six decimals at most, so
 * 43 / 15 written 2.866667 still equals 43 / 15); a date compares with an instant as midnight UTC; a measure (a value type
 * with exactly one numeric member, `Money`) takes part in arithmetic, comparison and
 * aggregates on that member when its other members agree, and is unknown otherwise.
 * A value the generation does not hold (a slot it leaves out, an instance beyond it)
 * is `Miss`: it propagates unless the other operand decides (`false and Miss` is
 * false), and a rule that evaluates to `Miss` is not decided for that instance.
 */
import type { Node } from '../domain/expr.js';
import { DomainIndex, lowerFirst, NUMERIC_PRIMITIVES, parseCardinality, type TypeInfo } from '../domain/index.js';
import type { ConstructModel } from '../domain/model.js';
import { childNamedBy, ownedCollectionName } from '../edits/slots.js';

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** A value the generation does not hold, and why. */
/** Why a rule is not decided on an instance, in a form a program reads (the sentence is for people). */
export type MissCause = 'not-held' | 'partial' | 'beyond' | 'unreadable-rule' | 'command-value';

export interface MissInfo {
    cause: MissCause;
    /** The slot the document does not hold, as the rule reads it. */
    slot?: string;
    /** The instance that does not hold it, or that the reference names. */
    holder?: { $ref: string; id: unknown; $context?: string };
}

export class Miss {
    /** `count`: the size of a collection the generation holds only part of (`$count`): what `count()` and `size()` read. */
    constructor(
        readonly reason: string,
        readonly count?: number,
        readonly info: MissInfo = { cause: 'not-held' },
    ) {}
}

const holderOf = (rec: Record<string, unknown>): MissInfo['holder'] =>
    typeof rec.$entity === 'string' ? { $ref: rec.$entity, id: rec.$id, ...(typeof rec.$context === 'string' ? { $context: rec.$context } : {}) } : undefined;

/** A duration: exact milliseconds, plus calendar months and business days where the model says so. */
export class Duration {
    constructor(
        readonly ms: number,
        readonly months = 0,
        readonly businessDays = 0,
    ) {}
}

/** A rule that cannot be read: the same for every instance. */
export class Unreadable extends Error {
    constructor(readonly reason: string) {
        super(reason);
        this.name = 'Unreadable';
    }
}

export type Value = unknown;
export type Individualish = Record<string, unknown>;

/** What the compiled rules read: the individuals of the generation, by key and by entity. */
export interface World {
    /** The individual a reference names, or undefined when the generation does not hold it. */
    resolve(ref: { $ref: string; id: unknown; $context?: string }): Individualish | undefined;
    /** Every individual of an entity (agreements' participants). */
    all(entity: string): Individualish[];
    /** The state an individual stands in, in its class's first machine: its state field, else the generation's log. */
    stateOf(ind: Individualish): string | undefined;
}

export interface Env {
    self: unknown;
    vars: Map<string, unknown>;
    now: Date;
    world: World;
}

// ---------------------------------------------------------------------------
// Static types
// ---------------------------------------------------------------------------

export type StaticType =
    | { k: 'entity'; name: string }
    | { k: 'value'; name: string }
    /** A command or an event: its fields, read on its payload. */
    | { k: 'record'; name: string }
    | { k: 'enum'; name: string }
    | { k: 'prim'; name: 'number' | 'string' | 'boolean' | 'date' | 'datetime' | 'duration' | 'other' }
    | { k: 'list'; of: StaticType }
    | { k: 'undeclared'; name: string }
    | { k: 'any' };

const ANY: StaticType = { k: 'any' };
const BOOL: StaticType = { k: 'prim', name: 'boolean' };
const NUM: StaticType = { k: 'prim', name: 'number' };

function primOf(name: string): StaticType {
    switch (name) {
        case 'int':
        case 'long':
        case 'decimal':
        case 'double':
        case 'float':
        case 'number':
            return NUM;
        case 'string':
        case 'text':
        case 'uuid':
            return { k: 'prim', name: 'string' };
        case 'boolean':
            return BOOL;
        case 'date':
            return { k: 'prim', name: 'date' };
        case 'datetime':
            return { k: 'prim', name: 'datetime' };
        case 'duration':
            return { k: 'prim', name: 'duration' };
        default:
            return { k: 'prim', name: 'other' };
    }
}

export function staticOf(t: TypeInfo): StaticType {
    switch (t.kind) {
        case 'primitive':
            return primOf(t.name);
        case 'enum':
            return { k: 'enum', name: t.name };
        case 'value':
            return { k: 'value', name: t.name };
        case 'entity':
            return { k: 'entity', name: t.name };
        case 'collection':
            return { k: 'list', of: t.element ? staticOf(t.element) : ANY };
        case 'map':
            return { k: 'prim', name: 'other' };
        default:
            return { k: 'undeclared', name: t.name };
    }
}

const isList = (t: StaticType) => t.k === 'list';
const elementOf = (t: StaticType): StaticType => (t.k === 'list' ? t.of : t);

/** The numeric member of a measure (a value type with exactly one numeric member), if `name` is one. */
export function measureMember(index: DomainIndex, name: string): string | undefined {
    const v = index.values.get(name);
    if (!v) return undefined;
    const numeric = (v.fields ?? []).filter(f => {
        const t = index.typeOf(f.type);
        return t.kind === 'primitive' && NUMERIC_PRIMITIVES.has(t.name);
    });
    return numeric.length === 1 ? numeric[0].name : undefined;
}

// ---------------------------------------------------------------------------
// Compilation
// ---------------------------------------------------------------------------

export interface CompileContext {
    index: DomainIndex;
    /**
     * The enum the expression's value goes to (an assignment to a field of that enum): a bare member of it is read as
     * one, as on the other side of a comparison with such a field (R3.1, item 8).
     */
    expectEnum?: string;
    /** The instance's class: an entity, an aggregate, a read-only entity or a value type; absent for an agreement. */
    self?: ConstructModel;
    /** Invariant parameters bound by R5.3: name → path from the instance (empty for the instance itself). */
    aliases?: Map<string, string[]>;
    /** Agreements: the names that stand for all instances of a participant (`ShortLinks`, `AllLinkAnalytics`, `Order`). */
    participants?: Map<string, string>;
    /** Quantifier variables in scope, innermost last. */
    vars?: Map<string, StaticType>;
    /**
     * Read a one-segment path that no name could be spelled as (a space, a character a name cannot hold) as a text
     * (R1.2). Only for a model parsed before 2.0.0, whose parsed form writes a quoted text like a path; parser 2.0.0
     * marks texts (`{ kind: "string" }`), and a one-segment path is then always a name. Default: from the model's
     * `parser.version`.
     */
    textsByShape?: boolean;
    /**
     * A call the core does not know, resolved by its host: the interpreter runs a service's operation inline (R3.9)
     * and a repository's finder. `arg` compiles an argument in the caller's scope. Undefined: not a call the host
     * reads either, and the expression is unreadable.
     */
    resolveCall?: (fn: string, args: Node[], arg: (n: Node) => { type: StaticType; run: (env: Env) => Value }) => { type: StaticType; run: (env: Env) => Value } | undefined;
}

/** Does the model's parsed form write quoted texts as paths (a parser before 2.0.0, or one that does not say)? */
export function readsTextsByShape(index: DomainIndex): boolean {
    const v = (index.model as { parser?: { version?: string } }).parser?.version;
    const major = v ? Number.parseInt(v, 10) : Number.NaN;
    return !(major >= 2);
}

export interface Compiled {
    run: (env: Env) => Value;
    type: StaticType;
    /** The paths read, as written, for a reader's detail. */
    paths: string[];
    /** The one-segment paths read as texts by their shape (R1.2, until the parsed form marks texts: OPS-W12). */
    texts: string[];
}

const BUILTINS = new Set(['now', 'today', 'sum', 'count', 'size', 'min', 'max', 'avg', 'abs', 'isEmpty', 'isNotEmpty', 'append']);

/** Compile a rule's expression; throws `Unreadable` with the reason when it cannot be read. */
export function compile(n: Node, ctx: CompileContext): Compiled {
    const paths: string[] = [];
    const texts: string[] = [];
    const c = new Compiler(ctx, paths, texts);
    const r = c.expr(n, ctx.expectEnum);
    return { run: r.run, type: r.type, paths, texts };
}

/**
 * A rule of a class compiled with its parameters bound as R5.3 says (`order: Order` is the instance, `p: Payment`
 * the one single reference to a Payment, `lines: list<OrderLine>` its one collection of them).
 */
export function compileRule(n: Node, index: DomainIndex, c: ConstructModel, params: readonly string[] = [], vars?: Map<string, StaticType>): Compiled {
    const aliases = new Map<string, string[]>();
    for (const p of params) {
        const [name, type] = p.split(':').map(x => x.trim());
        if (!name || !type) throw new Unreadable(`the parameter "${p}" has no type`);
        if (type === c.name) aliases.set(name, []);
        else if (/^(list|set)<.+>$/.test(type)) {
            const target = type.slice(type.indexOf('<') + 1, -1).trim();
            const refs = index.collectionReferences(c).filter(r => r.name === name || r.target === target);
            const fields = (c.fields ?? []).filter(f => f.name === name);
            if (refs.length === 1) aliases.set(name, [refs[0].name]);
            else if (fields.length === 1) aliases.set(name, [fields[0].name]);
            else throw new Unreadable(`the parameter ${name}: ${type} names no single collection of ${c.name}`);
        } else {
            const refs = [...(c.references ?? []).filter(r => parseCardinality(r.cardinality).single && r.target === type).map(r => r.name), ...(c.fields ?? []).filter(f => f.type === type).map(f => f.name)];
            if (refs.length === 1) aliases.set(name, [refs[0]]);
            else throw new Unreadable(refs.length ? `the parameter ${name}: ${type} is reached through ${refs.length} references` : `the parameter ${name}: ${type} binds to nothing ${c.name} holds`);
        }
    }
    return compile(n, { index, self: c, aliases, vars });
}

/**
 * Until the parsed form marks texts (docs/OPERATION_SEMANTICS.md, Appendix A.2), a quoted text is written like a path:
 * one is a text only when no name could be spelled so (R1.2): it holds a space or a character a name cannot hold,
 * or does not start with a letter.
 */
export function isTextByShape(raw: string): boolean {
    return !/^[A-Za-z_$][A-Za-z0-9_]*(\??\.[A-Za-z_$][A-Za-z0-9_]*)*$/.test(raw);
}

type Part = { run: (env: Env) => Value; type: StaticType; enumHint?: string };

class Compiler {
    private readonly vars: Map<string, StaticType>;

    constructor(
        private readonly ctx: CompileContext,
        private readonly paths: string[],
        private readonly texts: string[] = [],
    ) {
        this.vars = new Map(ctx.vars ?? []);
    }

    private get index() {
        return this.ctx.index;
    }

    expr(n: Node, hintEnum?: string): Part {
        switch (n.k) {
            case 'lit': {
                const v = n.value;
                return { run: () => v, type: typeof v === 'number' ? NUM : typeof v === 'boolean' ? BOOL : ANY };
            }
            case 'path':
                return this.path(n.path, hintEnum);
            case 'isDefined':
            case 'isNotDefined':
            case 'isNull':
            case 'isNotNull': {
                const p = this.path(n.path);
                const defined = n.k === 'isDefined' || n.k === 'isNotNull';
                return {
                    type: BOOL,
                    run: env => {
                        const v = p.run(env);
                        if (v instanceof Miss) return v;
                        const has = v !== null && v !== undefined;
                        return defined ? has : !has;
                    },
                };
            }
            case 'in':
            case 'notIn': {
                const p = this.path(n.path);
                if (isList(p.type)) throw new Unreadable(`"${n.path}" is a list; "in" needs a single value`);
                const values = n.values.map(v => this.literalFor(v, p));
                const neg = n.k === 'notIn';
                return {
                    type: BOOL,
                    run: env => {
                        const v = p.run(env);
                        if (v instanceof Miss) return v;
                        if (v === null || v === undefined) return undefined;
                        const hit = values.some(x => equals(v, x, this.index, p.type));
                        return neg ? !hit : hit;
                    },
                };
            }
            case 'not': {
                const o = this.expr(n.operand);
                return { type: BOOL, run: env => not3(o.run(env)) };
            }
            case 'bin':
                return this.bin(n);
            case 'call':
                return this.call(n.fn, n.args);
            case 'every':
            case 'exists':
            case 'forall':
                return this.quantifier(n);
            case 'if': {
                const cond = this.expr(n.condition);
                if (n.body) {
                    const body = this.expr(n.body);
                    // if A { B } is not A or B
                    return { type: BOOL, run: env => or3(not3(cond.run(env)), body.run(env)) };
                }
                const t = n.whenTrue ? this.expr(n.whenTrue) : undefined;
                const f = n.whenFalse ? this.expr(n.whenFalse) : undefined;
                return { type: t?.type ?? f?.type ?? ANY, run: env => choose(cond.run(env), t, f, env) };
            }
            case 'conditional': {
                const cond = this.expr(n.condition);
                const t = this.expr(n.whenTrue);
                const f = this.expr(n.whenFalse);
                return { type: t.type, run: env => choose(cond.run(env), t, f, env) };
            }
            case 'matches': {
                const l = this.expr(n.left);
                let re: RegExp;
                try {
                    re = new RegExp(n.pattern);
                } catch {
                    throw new Unreadable(`the pattern ${JSON.stringify(n.pattern)} is not a regular expression synthy reads`);
                }
                return {
                    type: BOOL,
                    run: env => {
                        const v = l.run(env);
                        if (v instanceof Miss) return v;
                        if (v === null || v === undefined) return undefined;
                        return typeof v === 'string' ? re.test(v) : undefined;
                    },
                };
            }
            case 'contains': {
                const l = this.expr(n.left);
                const t = this.path(n.target);
                return {
                    type: BOOL,
                    run: env => {
                        const a = l.run(env);
                        const b = t.run(env);
                        if (a instanceof Miss) return a;
                        if (b instanceof Miss) return b;
                        if (a === null || a === undefined || b === null || b === undefined) return undefined;
                        if (Array.isArray(a)) return a.some(x => equals(x, b, this.index, elementOf(l.type)) === true);
                        if (typeof a === 'string' && typeof b === 'string') return a.includes(b);
                        return undefined;
                    },
                };
            }
            case 'duration': {
                const d = durationOf(n.amount, n.unit);
                if (!d) throw new Unreadable(`the duration unit "${n.unit}" is not one synthy reads`);
                return { type: { k: 'prim', name: 'duration' }, run: () => d };
            }
            case 'named':
                throw new Unreadable(`the named argument ${n.name} is read only as an argument of a call`);
            case 'unknown':
                throw new Unreadable('an expression form synthy does not read');
        }
    }

    /** A literal of an `in` list, read as the operand's type reads it (an enum member as its stored literal). */
    private literalFor(v: string | number | boolean, p: Part): unknown {
        if (p.type.k === 'enum' && typeof v === 'string') {
            const members = this.index.enumMembers(p.type.name);
            const name = v.includes('.') ? v.split('.').pop()! : v;
            if (members.includes(name)) return this.index.enumLiteral(p.type.name, name);
        }
        return v;
    }

    private bin(n: Extract<Node, { k: 'bin' }>): Part {
        if (n.op === 'and' || n.op === 'or') {
            const l = this.expr(n.left);
            const r = this.expr(n.right);
            return { type: BOOL, run: env => (n.op === 'and' ? and3(l.run(env), r.run(env)) : or3(l.run(env), r.run(env))) };
        }
        if (n.op === '?:') {
            const l = this.expr(n.left);
            const r = this.expr(n.right);
            return {
                type: l.type,
                run: env => {
                    const a = l.run(env);
                    if (a instanceof Miss) return a;
                    return a === null || a === undefined ? r.run(env) : a;
                },
            };
        }
        // `x = null`, `x != null`: a null test, the only meaning a modeller can intend (R3.4, Q18), never unknown
        if ((n.op === '=' || n.op === '!=') && (isNullLiteral(n.left) || isNullLiteral(n.right))) {
            const other = this.expr(isNullLiteral(n.left) ? n.right : n.left);
            const isNull = n.op === '=';
            return {
                type: BOOL,
                run: env => {
                    const v = other.run(env);
                    if (v instanceof Miss) return v;
                    return (v === null || v === undefined) === isNull;
                },
            };
        }
        // an enum member written bare on one side reads as the member of the other side's enum
        const l0 = this.expr(n.left);
        const r0 = this.expr(n.right, l0.type.k === 'enum' ? l0.type.name : undefined);
        const l = l0.type.k === 'any' && r0.type.k === 'enum' && n.left.k === 'path' ? this.expr(n.left, r0.type.name) : l0;
        const r = r0;
        if (['+', '-', '*', '/'].includes(n.op)) {
            if (isList(l.type) || isList(r.type)) throw new Unreadable(`arithmetic on a list (${n.op})`);
            const type = arithType(n.op, l.type, r.type);
            return { type, run: env => arith(n.op, l.run(env), r.run(env), l.type, r.type, this.index) };
        }
        if (['=', '!=', '>', '<', '>=', '<='].includes(n.op)) {
            if (isList(l.type) !== isList(r.type) && l.type.k !== 'any' && r.type.k !== 'any') throw new Unreadable('compares a list with a single value');
            const op = n.op;
            // the type that says how to read the pair: a measure on either side (`0 < total`, `total > 0`), else the left's
            const t = l.type.k === 'value' ? l.type : r.type.k === 'value' ? r.type : l.type.k === 'any' ? r.type : l.type;
            return {
                type: BOOL,
                run: env => {
                    const a = l.run(env);
                    const b = r.run(env);
                    if (a instanceof Miss) return a;
                    if (b instanceof Miss) return b;
                    if (op === '=' || op === '!=') {
                        const e = equals(a, b, this.index, t);
                        return e === undefined ? undefined : op === '=' ? e : !e;
                    }
                    const c = compare(a, b, this.index, t);
                    if (c === undefined) return undefined;
                    return op === '>' ? c > 0 : op === '<' ? c < 0 : op === '>=' ? c >= 0 : c <= 0;
                },
            };
        }
        throw new Unreadable(`the operator "${n.op}" is not one synthy reads`);
    }

    private call(fn: string, args: Node[]): Part {
        // `T(m = e, …)` builds a value of the value type T: members not named take their default, else null (R3.4)
        const vt = this.index.values.get(fn);
        if (vt && !BUILTINS.has(fn)) return this.construct(vt, args);
        if (!BUILTINS.has(fn) && this.ctx.resolveCall) {
            const hit = this.ctx.resolveCall(fn, args, n => this.expr(n));
            if (hit) return hit;
        }
        if (!BUILTINS.has(fn)) {
            if (fn.includes('.')) throw new Unreadable(`calls ${fn}, an operation a rule does not run`);
            throw new Unreadable(`calls ${fn}(), a function synthy does not know`);
        }
        const argv = args.map(a => this.expr(a));
        const one = argv[0];
        const index = this.index;
        const list = (v: Value): Value[] | Miss | null => (v instanceof Miss ? v : v === null || v === undefined ? null : Array.isArray(v) ? v : [v]);
        switch (fn) {
            case 'now':
                return { type: { k: 'prim', name: 'datetime' }, run: env => env.now };
            case 'today':
                return { type: { k: 'prim', name: 'date' }, run: env => midnight(env.now) };
            case 'count':
            case 'size':
                if (!one) throw new Unreadable(`${fn}() needs an argument`);
                return {
                    type: NUM,
                    run: env => {
                        const v = one.run(env);
                        if (v instanceof Miss) return v.count ?? v;
                        if (fn === 'size' && typeof v === 'string') return v.length;
                        // count, as the other aggregates and SQL's COUNT, leaves the nulls out; size is the list's length
                        if (Array.isArray(v)) return fn === 'count' ? v.filter(x => x !== null && x !== undefined).length : v.length;
                        return v === null || v === undefined ? 0 : 1;
                    },
                };
            case 'isEmpty':
            case 'isNotEmpty':
                if (!one) throw new Unreadable(`${fn}() needs an argument`);
                return {
                    type: BOOL,
                    run: env => {
                        const v = one.run(env);
                        if (v instanceof Miss) return v.count !== undefined ? (fn === 'isEmpty' ? v.count === 0 : v.count > 0) : v;
                        const empty = v === null || v === undefined || (Array.isArray(v) && v.length === 0) || v === '';
                        return fn === 'isEmpty' ? empty : !empty;
                    },
                };
            case 'abs': {
                if (!one) throw new Unreadable('abs() needs an argument');
                const m = one.type.k === 'value' ? measureMember(index, one.type.name) : undefined;
                if (one.type.k === 'value' && !m) throw new Unreadable(`abs() of ${one.type.name}, a value type that is not a measure`);
                return {
                    type: one.type,
                    run: env => {
                        const v = one.run(env);
                        if (v instanceof Miss || v === null || v === undefined) return v ?? null;
                        if (typeof v === 'number') return Math.abs(v);
                        if (m && typeof v === 'object' && typeof (v as Record<string, unknown>)[m] === 'number') return { ...(v as Record<string, unknown>), [m]: Math.abs((v as Record<string, number>)[m]) };
                        return null;
                    },
                };
            }
            case 'append': {
                const [l, x] = argv;
                if (!l || !x) throw new Unreadable('append() needs a list and an item');
                return {
                    type: l.type,
                    run: env => {
                        const a = l.run(env);
                        const b = x.run(env);
                        if (a instanceof Miss) return a;
                        if (b instanceof Miss) return b;
                        return [...(Array.isArray(a) ? a : a === null || a === undefined ? [] : [a]), b];
                    },
                };
            }
            default: {
                // sum, min, max, avg over a list of numbers or measures; nulls ignored
                if (!one) throw new Unreadable(`${fn}() needs an argument`);
                const el = elementOf(one.type);
                const member = el.k === 'value' ? measureMember(index, el.name) : undefined;
                if (el.k === 'value' && !member) throw new Unreadable(`${fn}() over ${el.name}, a value type that is not a measure (one numeric member)`);
                if (el.k !== 'value' && el.k !== 'any' && !(el.k === 'prim' && (el.name === 'number' || el.name === 'duration'))) throw new Unreadable(`${fn}() over values that are not numbers`);
                return {
                    type: el.k === 'any' ? NUM : el,
                    run: env => {
                        const v = list(one.run(env));
                        if (v instanceof Miss) return v;
                        const items = (v ?? []).filter(x => x !== null && x !== undefined);
                        const miss = items.find(x => x instanceof Miss);
                        if (miss) return miss;
                        return aggregate(fn, items, el, member, index);
                    },
                };
            }
        }
    }

    /**
     * A value built from named arguments: parser 2.0.0 marks them (`{ kind: "named" }`); an earlier form writes
     * `m = e` like a comparison, read as a named argument when `m` is a member of the value type (R1.2).
     */
    private construct(vt: ConstructModel, args: Node[]): Part {
        const members = new Map((vt.fields ?? []).map(f => [f.name, f]));
        const named: { name: string; value: Part }[] = [];
        for (const a of args) {
            const pair = a.k === 'named' ? { name: a.name, value: a.value } : a.k === 'bin' && a.op === '=' && a.left.k === 'path' && members.has(a.left.path) ? { name: a.left.path, value: a.right } : undefined;
            if (!pair) throw new Unreadable(`${vt.name}(…) takes its members by name (${vt.name}(member = value, …))`);
            if (!members.has(pair.name)) throw new Unreadable(`${vt.name} has no member ${pair.name}`);
            named.push({ name: pair.name, value: this.expr(pair.value) });
        }
        const index = this.index;
        return {
            type: { k: 'value', name: vt.name },
            run: env => {
                const out: Record<string, unknown> = {};
                for (const f of vt.fields ?? []) {
                    const n = named.find(x => x.name === f.name);
                    const v = n ? n.value.run(env) : (index.defaultOf(f) ?? null);
                    if (v instanceof Miss) return v;
                    out[f.name] = v;
                }
                return out;
            },
        };
    }

    private quantifier(n: Extract<Node, { k: 'every' | 'exists' | 'forall' }>): Part {
        const coll = this.path(n.collection);
        if (coll.type.k === 'any') throw new Unreadable(`"${n.collection}" names nothing the model declares here (no collection, no participant)`);
        if (!isList(coll.type)) throw new Unreadable(`"${n.collection}" is not a collection`);
        const before = this.vars.get(n.variable);
        this.vars.set(n.variable, elementOf(coll.type));
        const body = n.k === 'every' ? this.expr(n.body) : n.predicate ? this.expr(n.predicate) : undefined;
        if (before) this.vars.set(n.variable, before);
        else this.vars.delete(n.variable);
        const kind = n.k;
        return {
            type: BOOL,
            run: env => {
                const v = coll.run(env);
                if (v instanceof Miss) return v;
                if (v === null || v === undefined) return undefined;
                const items = Array.isArray(v) ? v : [v];
                if (!body) return kind === 'exists' ? items.length > 0 : true;
                let unknown = false;
                let miss: Miss | undefined;
                for (const item of items) {
                    const vars = new Map(env.vars);
                    vars.set(n.variable, item);
                    const r = body.run({ ...env, vars });
                    if (kind === 'exists' && r === true) return true;
                    if (kind !== 'exists' && r === false) return false;
                    if (r instanceof Miss) miss ??= r;
                    else if (r !== true && r !== false) unknown = true;
                }
                // a slot or an element not held decides nothing
                if (miss) return miss;
                // `exists … where` selects as SQL's WHERE does: an element on which the condition is unknown (a null)
                // is not selected, so none selected is false; `every` reads such an element as no counterexample
                if (kind === 'exists') return false;
                if (unknown) return undefined;
                return true;
            },
        };
    }

    // --- paths ----------------------------------------------------------------

    path(raw: string, hintEnum?: string): Part {
        // a quoted text a parsed form before 2.0.0 writes as a path, recognised by its shape (R1.2)
        if ((this.ctx.textsByShape ?? readsTextsByShape(this.index)) && isTextByShape(raw)) {
            this.texts.push(raw);
            return { type: { k: 'prim', name: 'string' }, run: () => raw };
        }
        const segs = raw.split('.').filter(Boolean);
        if (!segs.length) throw new Unreadable('an empty path');
        const head = segs[0];
        const self = this.ctx.self;
        const selfType = (): StaticType => (self!.kind === 'value' ? { k: 'value', name: self!.name } : { k: 'entity', name: self!.name });
        // 1. a quantifier variable
        if (this.vars.has(head)) return this.walk(raw, env => env.vars.get(head), this.vars.get(head)!, segs.slice(1));
        // 2. an invariant parameter (R5.3)
        const alias = this.ctx.aliases?.get(head);
        if (alias && self) return this.walk(raw, env => env.self, selfType(), [...alias, ...segs.slice(1)]);
        // 3. the instance itself, by its class's name
        if (self && (head === self.name || head === lowerFirst(self.name)) && (segs.length > 1 || !this.slotOf(selfType(), head))) return this.walk(raw, env => env.self, selfType(), segs.slice(1));
        // 4. an agreement's participant: every instance of it
        const participant = this.ctx.participants?.get(head);
        if (participant) return this.walk(raw, env => env.world.all(participant), { k: 'list', of: { k: 'entity', name: participant } }, segs.slice(1));
        // 5. a slot of the instance
        if (self && this.slotOf(selfType(), head)) return this.walk(raw, env => env.self, selfType(), segs);
        // 6. an entity the instance references through exactly one single reference
        if (self && this.index.entities.has(head)) {
            const refs = [...(self.references ?? []).filter(r => parseCardinality(r.cardinality).single && r.target === head).map(r => r.name), ...(self.fields ?? []).filter(f => f.type === head).map(f => f.name)];
            if (refs.length === 1) return this.walk(raw, env => env.self, selfType(), [refs[0], ...segs.slice(1)]);
            throw new Unreadable(refs.length ? `"${head}" is reached through ${refs.length} references of ${self.name}` : `"${raw}" names ${head}, which ${self.name} does not reference`);
        }
        // 7. an enum member, qualified or bare
        if (segs.length === 2 && this.index.enums.has(head)) {
            if (!this.index.enumMembers(head).includes(segs[1])) throw new Unreadable(`${segs[1]} is not a member of ${head}`);
            const lit = this.index.enumLiteral(head, segs[1]);
            return { type: { k: 'enum', name: head }, run: () => lit };
        }
        if (segs.length === 1) {
            if (head === 'true' || head === 'false') return { type: BOOL, run: () => head === 'true' };
            if (head === 'null') return { type: ANY, run: () => null };
            if (hintEnum && this.index.enumMembers(hintEnum).includes(head)) {
                const lit = this.index.enumLiteral(hintEnum, head);
                return { type: { k: 'enum', name: hintEnum }, run: () => lit };
            }
            const owners = [...this.index.enums.keys()].filter(e => this.index.enumMembers(e).includes(head));
            if (owners.length === 1) {
                const lit = this.index.enumLiteral(owners[0], head);
                return { type: { k: 'enum', name: owners[0] }, run: () => lit };
            }
            // a bare name that resolves to nothing is never a text (only a quoted text is): the rule names nothing the model declares
            throw new Unreadable(`"${head}" names nothing the model declares here (a bare name is never a text: only a quoted one is)`);
        }
        throw new Unreadable(`"${raw}" names nothing the model declares here`);
    }

    /** Is `name` a state of one of the entity's machines? */
    private isState(entity: string, name: string): boolean {
        const c = this.index.entities.get(entity);
        return (c?.stateMachines ?? []).some(sm => (sm.states ?? []).some(s => s.name === name) || (sm.transitions ?? []).some(t => t.to === name));
    }

    /** The slot `name` of a class: its identity, a field, a reference; of a command or an event, a field. */
    private slotOf(t: StaticType, name: string): { type: StaticType; identity?: boolean; stored?: string } | undefined {
        if (t.k === 'record') {
            const m = this.index.events.get(t.name) ?? this.index.commands.get(t.name);
            if (m?.identity?.name === name) return { type: staticOf(this.index.typeOf(m.identity.type)) };
            const f = (m?.fields ?? []).find(x => x.name === name);
            return f ? { type: staticOf(this.index.typeOf(f.type)) } : undefined;
        }
        if (t.k !== 'entity' && t.k !== 'value') return undefined;
        const c = this.index.rowSource(t.name);
        if (!c) return undefined;
        if (c.identity?.name === name) return { type: staticOf(this.index.typeOf(c.identity.type)), identity: true };
        const f = this.index.fieldOf(c, name);
        if (f) return { type: staticOf(this.index.typeOf(f.type)) };
        const r = this.index.referenceOf(c, name);
        if (r) {
            const target = this.index.rowSource(r.target);
            const one: StaticType = target?.kind === 'value' ? { k: 'value', name: r.target } : { k: 'entity', name: r.target };
            return { type: parseCardinality(r.cardinality).single ? one : { k: 'list', of: one } };
        }
        // a child entity the aggregate lists without a reference: under one of its derived names (derivedCollectionNames,
        // R5.10 item 5), or the name the generation gives it (ownedCollectionName, the one its expressions use), read
        // where the generation holds it
        const child = childNamedBy(this.index, c, name);
        if (child) return { type: { k: 'list', of: { k: 'entity', name: child } }, stored: ownedCollectionName(this.index, c, child) };
        return undefined;
    }

    /** Follow `rest` from a root, statically; the closure reads the instance. */
    private walk(raw: string, root: (env: Env) => Value, rootType: StaticType, rest: string[]): Part {
        this.paths.push(raw);
        let type = rootType;
        const steps: { name: string; identity: boolean; type: StaticType; through: boolean; state?: string; stored?: string }[] = [];
        for (const seg of rest) {
            const el = elementOf(type);
            if (el.k === 'undeclared') throw new Unreadable(`${el.name} is not declared in this model ("${raw}")`);
            if (el.k === 'any') throw new Unreadable(`"${raw}" reads a member of something untyped`);
            if (el.k !== 'entity' && el.k !== 'value' && el.k !== 'record') throw new Unreadable(`"${raw}": ${seg} is not a member of ${el.k === 'enum' ? `a ${el.name} member` : el.k === 'prim' ? `a ${el.name}` : 'a nested list'}`);
            const slot = this.slotOf(el, seg);
            if (!slot && el.k === 'entity' && isList(type) && seg === rest[rest.length - 1] && this.isState(el.name, seg)) {
                // `RideRequest.matched` over every RideRequest: the instances in that state (as synthy's agreements read it)
                steps.push({ name: seg, identity: false, type, through: false, state: seg });
                continue;
            }
            if (!slot) throw new Unreadable(`${el.name} has no ${seg} ("${raw}")`);
            const through = isList(type);
            type = through ? { k: 'list', of: elementOf(slot.type) } : slot.type;
            steps.push({ name: seg, identity: !!slot.identity, type: slot.type, through, ...(slot.stored && slot.stored !== seg ? { stored: slot.stored } : {}) });
        }
        const finalType = type;
        const temporal = finalType.k === 'prim' && (finalType.name === 'date' || finalType.name === 'datetime');
        return {
            type: finalType,
            run: env => {
                // a name alone (a variable, a parameter): its value as given, a reference not followed, a date read as one
                if (!steps.length) {
                    const v = root(env);
                    return temporal && typeof v === 'string' ? toDate(v) : v;
                }
                let cur = derefAll(root(env), rootType, env.world);
                for (const [i, s] of steps.entries()) {
                    if (cur instanceof Miss) return cur;
                    if (cur === null || cur === undefined) return null;
                    if (s.state !== undefined) {
                        const items = cur as Individualish[];
                        const stateless = items.find(x => env.world.stateOf(x) === undefined);
                        if (stateless) return new Miss(`the state of some ${String(stateless.$entity)} is not held`, undefined, { cause: 'not-held', slot: 'state', holder: holderOf(stateless as Record<string, unknown>) });
                        cur = items.filter(x => env.world.stateOf(x) === s.state);
                        continue;
                    }
                    if (s.through) {
                        const out: Value[] = [];
                        for (const item of cur as Value[]) {
                            const v = readSlot(item, s, env.world);
                            if (v instanceof Miss) return v;
                            if (Array.isArray(v)) out.push(...v);
                            else out.push(v);
                        }
                        cur = out;
                    } else cur = readSlot(cur, s, env.world, steps[i + 1]?.identity === true);
                }
                return cur;
            },
            enumHint: finalType.k === 'enum' ? finalType.name : undefined,
        };
    }
}

/** The literal `null`, as the parser writes it (a bare `null`, or a tagged null). */
function isNullLiteral(n: Node): boolean {
    return (n.k === 'lit' && n.value === null) || (n.k === 'path' && n.path === 'null');
}

/** A reference, a list of references, or inline individuals, as individuals; a Miss when one lies beyond the generation. */
function derefAll(v: Value, t: StaticType, world: World): Value {
    if (v === null || v === undefined || v instanceof Miss) return v;
    if (t.k === 'entity') return deref(v, world);
    if (t.k === 'list' && t.of.k === 'entity' && Array.isArray(v)) {
        const out: Value[] = [];
        for (const x of v) {
            const d = deref(x, world);
            if (d instanceof Miss) return d;
            out.push(d);
        }
        return out;
    }
    return v;
}

function deref(v: Value, world: World): Value {
    if (!v || typeof v !== 'object') return v;
    const o = v as Record<string, unknown>;
    if ('$entity' in o) return o;
    if ('$ref' in o) {
        const hit = world.resolve(o as { $ref: string; id: unknown; $context?: string });
        return hit ?? new Miss(`an instance of ${String(o.$ref)} it names lies beyond the generation`, undefined, { cause: 'beyond', holder: { $ref: String(o.$ref), id: o.id, ...(typeof o.$context === 'string' ? { $context: o.$context } : {}) } });
    }
    return v;
}

/**
 * A slot of an instance or a value. A reference whose identity is read next is not followed (`keepRef`): the identity
 * is the reference's, and the instance it names is not read (R12.10).
 */
function readSlot(o: Value, step: { name: string; identity: boolean; type: StaticType; stored?: string }, world: World, keepRef = false): Value {
    if (o === null || o === undefined) return null;
    if (o instanceof Miss) return o;
    if (typeof o !== 'object') return new Miss(`${step.name} is read on a value that is not an instance`, undefined, { cause: 'unreadable-rule', slot: step.name });
    const rec = o as Record<string, unknown>;
    if (step.identity && '$ref' in rec && !('$entity' in rec)) return rec.id as Value;
    // a child collection read under a derived name, held under the one the generation gives it
    const s = step.stored && !(step.name in rec) && step.stored in rec ? { ...step, name: step.stored } : step;
    if (s.identity && '$entity' in rec) return rec.$id;
    if (rec.$partial === true) return new Miss(`an instance of ${String(rec.$entity)} it reads is known only by identity`, undefined, { cause: 'partial', slot: s.name, holder: holderOf(rec) });
    if (!(s.name in rec)) return new Miss(`the generation holds no ${s.name} for some ${'$entity' in rec ? String(rec.$entity) : 'value'}`, undefined, { cause: 'not-held', slot: s.name, holder: holderOf(rec) });
    const v = rec[s.name];
    if (v === null || v === undefined) return null;
    // a collection the generation holds only part of ($count): its size is known, its elements are not all there
    const total = (rec.$count as Record<string, unknown> | undefined)?.[s.name];
    if (Array.isArray(v) && typeof total === 'number' && total > v.length) return new Miss(`the generation holds ${v.length} of the ${total} elements of ${s.name}`, total, { cause: 'not-held', slot: s.name, holder: holderOf(rec) });
    if (s.type.k === 'prim' && (s.type.name === 'date' || s.type.name === 'datetime')) return toDate(v);
    if (s.type.k === 'list' && s.type.of.k === 'prim' && (s.type.of.name === 'date' || s.type.of.name === 'datetime') && Array.isArray(v)) return v.map(toDate);
    if (keepRef && s.type.k === 'entity' && typeof v === 'object' && !Array.isArray(v) && '$ref' in (v as object)) return v as Value;
    return derefAll(v, s.type, world);
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

export function toDate(v: Value): Value {
    if (v instanceof Date) return v;
    if (typeof v === 'string') {
        const text = /^\d{4}-\d\d-\d\d$/.test(v) ? `${v}T00:00:00Z` : /^\d{4}-\d\d-\d\d \d/.test(v) ? `${v.replace(' ', 'T')}Z` : v;
        const d = new Date(text);
        return Number.isNaN(d.getTime()) ? v : d;
    }
    return v;
}

function midnight(d: Date): Date {
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function durationOf(amount: number, unit: string): Duration | undefined {
    const day = 86_400_000;
    switch (unit) {
        case 'ms':
        case 'millis':
        case 'milliseconds':
            return new Duration(amount);
        case 's':
        case 'second':
        case 'seconds':
            return new Duration(amount * 1000);
        case 'min':
        case 'minute':
        case 'minutes':
            return new Duration(amount * 60_000);
        case 'h':
        case 'hour':
        case 'hours':
            return new Duration(amount * 3_600_000);
        case 'd':
        case 'day':
        case 'days':
            return new Duration(amount * day);
        case 'w':
        case 'week':
        case 'weeks':
            return new Duration(amount * 7 * day);
        case 'month':
        case 'months':
            return new Duration(0, amount);
        case 'y':
        case 'year':
        case 'years':
            return new Duration(0, amount * 12);
        case 'businessDay':
        case 'businessDays':
            return new Duration(0, 0, amount);
        default:
            return undefined;
    }
}

/**
 * An instant plus a duration written `amount unit`, on the calendar (R3.4): months and years clamp to the month's
 * end, business days skip Saturdays and Sundays; undefined for a unit that is no duration. The one calendar addition
 * of the interpreter's deadlines and the generator's.
 */
export function addCalendar(at: number, amount: number, unit: string): number | undefined {
    const d = durationOf(amount, unit);
    return d ? addDuration(new Date(at), d, 1).getTime() : undefined;
}

/** Whether a duration's unit is a calendar one (months, years, business days), whose length depends on its start. */
export function isCalendarUnit(unit: string): boolean {
    const d = durationOf(1, unit);
    return !!d && (d.months !== 0 || d.businessDays !== 0);
}

/** Calendar addition: months clamp to the month's end; business days count Monday to Friday. */
function addDuration(d: Date, x: Duration, sign: 1 | -1): Date {
    let t = new Date(d.getTime() + sign * x.ms);
    if (x.months) {
        const y = t.getUTCFullYear();
        const m = t.getUTCMonth() + sign * x.months;
        const target = new Date(Date.UTC(y, m, 1, t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds(), t.getUTCMilliseconds()));
        const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
        target.setUTCDate(Math.min(t.getUTCDate(), last));
        t = target;
    }
    for (let left = x.businessDays; left > 0; ) {
        t = new Date(t.getTime() + sign * 86_400_000);
        const wd = t.getUTCDay();
        if (wd !== 0 && wd !== 6) left--;
    }
    return t;
}

/**
 * Two numbers equal as the document writes them (GENERATION-METAMODEL.md, Check): a decimal has six decimals at
 * most, so two that differ by less than half a millionth are one. The rounding of a written quotient sits on that
 * bound at worst (0.0078125 written 0.007813): the bound itself counts as equal, with room for float noise.
 */
export const DECIMAL_TOLERANCE = 5e-7;
export function near(a: number, b: number): boolean {
    return Math.abs(a - b) <= DECIMAL_TOLERANCE + 1e-12;
}

/** The type `arith` gives the same operands: the two must agree, or a comparison reads a measure as a number. */
function arithType(op: string, a: StaticType, b: StaticType): StaticType {
    const temporal = (t: StaticType) => t.k === 'prim' && (t.name === 'date' || t.name === 'datetime');
    if (temporal(a) && temporal(b) && op === '-') return { k: 'prim', name: 'duration' };
    if (temporal(a)) return a;
    // measure ÷ measure is a plain ratio; measure op number and number op measure are measures (number ÷ measure has no value)
    if (a.k === 'value' && b.k === 'value' && op === '/') return NUM;
    if (a.k === 'value') return a;
    if (b.k === 'value' && op !== '/') return b;
    if (a.k === 'prim' && a.name === 'duration') return a;
    return NUM;
}

/** + - * / on numbers, instants and durations, and measures on their numeric member. */
function arith(op: string, a: Value, b: Value, ta: StaticType, tb: StaticType, index: DomainIndex): Value {
    if (a instanceof Miss) return a;
    if (b instanceof Miss) return b;
    if (a === null || a === undefined || b === null || b === undefined) return null;
    // instants and durations
    if (a instanceof Date && b instanceof Duration && (op === '+' || op === '-')) return addDuration(a, b, op === '+' ? 1 : -1);
    if (a instanceof Date && b instanceof Date && op === '-') return new Duration(a.getTime() - b.getTime());
    if (a instanceof Duration && b instanceof Duration && !a.months && !b.months && !a.businessDays && !b.businessDays && (op === '+' || op === '-')) return new Duration(op === '+' ? a.ms + b.ms : a.ms - b.ms);
    if (a instanceof Duration && typeof b === 'number' && (op === '*' || op === '/')) return op === '*' ? new Duration(a.ms * b, a.months * b, a.businessDays * b) : b === 0 ? null : new Duration(a.ms / b, a.months / b, a.businessDays / b);
    // measures
    const ma = ta.k === 'value' ? measureMember(index, ta.name) : undefined;
    const mb = tb.k === 'value' ? measureMember(index, tb.name) : undefined;
    if (ma || mb) {
        const na = ma ? (a as Record<string, unknown>)[ma] : a;
        const nb = mb ? (b as Record<string, unknown>)[mb] : b;
        if (typeof na !== 'number' || typeof nb !== 'number') return null;
        if (ma && mb && !othersAgree(a as Record<string, unknown>, b as Record<string, unknown>, ma)) return null;
        // measure × number, measure ÷ number, measure ± measure; a number ÷ measure has no meaning here
        if (!ma && op === '/') return null;
        const r = num(op, na, nb);
        if (r === null) return null;
        // measure ÷ measure is a plain ratio
        if (ma && mb && op === '/') return r;
        const base = (ma ? a : b) as Record<string, unknown>;
        return { ...base, [ma ?? mb!]: r };
    }
    if (typeof a === 'number' && typeof b === 'number') return num(op, a, b);
    return null;
}

function num(op: string, a: number, b: number): number | null {
    switch (op) {
        case '+':
            return a + b;
        case '-':
            return a - b;
        case '*':
            return a * b;
        case '/':
            return b === 0 ? null : a / b;
        default:
            return null;
    }
}

function othersAgree(a: Record<string, unknown>, b: Record<string, unknown>, member: string): boolean {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) if (k !== member && !sameValue(a[k], b[k])) return false;
    return true;
}

function sameValue(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a === null || a === undefined || b === null || b === undefined) return false;
    if (typeof a === 'number' && typeof b === 'number') return near(a, b);
    if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
    // an instance, or a reference to it, equals its identity value (`p.order = o.id`)
    const idOf = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? ('$entity' in (x as object) ? (x as Record<string, unknown>).$id : '$ref' in (x as object) ? (x as Record<string, unknown>).id : undefined) : undefined);
    if (typeof a === 'object' && typeof b !== 'object' && idOf(a) !== undefined) return String(idOf(a)) === String(b);
    if (typeof b === 'object' && typeof a !== 'object' && idOf(b) !== undefined) return String(a) === String(idOf(b));
    if (typeof a === 'object' && typeof b === 'object') {
        const ra = a as Record<string, unknown>;
        const rb = b as Record<string, unknown>;
        if ('$entity' in ra || '$ref' in ra || '$entity' in rb || '$ref' in rb) return identityOf(ra) === identityOf(rb);
        const keys = new Set([...Object.keys(ra), ...Object.keys(rb)]);
        for (const k of keys) if (!sameValue(ra[k], rb[k])) return false;
        return true;
    }
    // two scalars of different kinds are not the same value (a number and a text: R3.4, Q21)
    return typeof a === typeof b && a === b;
}

function identityOf(o: Record<string, unknown>): string {
    return '$entity' in o ? `${String(o.$entity)}:${String(o.$id)}` : `${String(o.$ref)}:${String(o.id)}`;
}

/**
 * `=`: structural, numbers as written (within half a millionth), a date with an instant at its midnight, references
 * by identity, an instance or a reference with its identity value (`p.order = o.id`), measures on their numeric
 * member; unknown with a null, and unknown between values of different kinds, a number and a text, a boolean and a
 * text (R3.4, Q21: a type error in the model, never an equality by their written forms).
 */
export function equals(a: Value, b: Value, index: DomainIndex, t: StaticType): boolean | undefined {
    if (a === null || a === undefined || b === null || b === undefined) return undefined;
    const [x, y] = coerceDates(a, b);
    if (t.k === 'value') {
        const m = measureMember(index, t.name);
        if (m && typeof y === 'number' && x && typeof x === 'object') return near(Number((x as Record<string, unknown>)[m]), y);
        if (m && typeof x === 'number' && y && typeof y === 'object') return near(x, Number((y as Record<string, unknown>)[m]));
    }
    const scalar = (v: unknown) => typeof v !== 'object' || v instanceof Date || v instanceof Duration;
    if (scalar(x) && scalar(y)) {
        const kind = (v: unknown) => (v instanceof Date ? 'instant' : v instanceof Duration ? 'duration' : typeof v);
        if (kind(x) !== kind(y)) return undefined;
        if (x instanceof Duration && y instanceof Duration) return x.months || y.months || x.businessDays || y.businessDays ? x.ms === y.ms && x.months === y.months && x.businessDays === y.businessDays : x.ms === y.ms;
        return sameValue(x, y);
    }
    // an instance or a reference against a single value: its identity value; any other object against one is unknown
    if (scalar(x) !== scalar(y)) {
        const o = (scalar(x) ? y : x) as Record<string, unknown>;
        const v = scalar(x) ? x : y;
        const id = '$entity' in o ? o.$id : '$ref' in o ? o.id : undefined;
        if (id === undefined || id === null) return undefined;
        return typeof id === typeof v ? sameValue(id, v) : undefined;
    }
    return sameValue(x, y);
}

/** Order: numbers, instants, durations, texts, measures on their numeric member; unknown otherwise. */
function compare(a: Value, b: Value, index: DomainIndex, t: StaticType): number | undefined {
    if (a === null || a === undefined || b === null || b === undefined) return undefined;
    let [x, y] = coerceDates(a, b);
    if (t.k === 'value') {
        const m = measureMember(index, t.name);
        if (!m) return undefined;
        const xo = x && typeof x === 'object' ? (x as Record<string, unknown>) : undefined;
        const yo = y && typeof y === 'object' ? (y as Record<string, unknown>) : undefined;
        if (xo && yo && !othersAgree(xo, yo, m)) return undefined;
        x = xo ? xo[m] : x;
        y = yo ? yo[m] : y;
    }
    if (x instanceof Date && y instanceof Date) return x.getTime() - y.getTime();
    if (x instanceof Duration && y instanceof Duration) return x.months || y.months || x.businessDays || y.businessDays ? undefined : x.ms - y.ms;
    if (typeof x === 'number' && typeof y === 'number') return near(x, y) ? 0 : x - y;
    if (typeof x === 'string' && typeof y === 'string') return x < y ? -1 : x > y ? 1 : 0;
    return undefined;
}

function coerceDates(a: Value, b: Value): [Value, Value] {
    if (a instanceof Date && typeof b === 'string') return [a, toDate(b)];
    if (b instanceof Date && typeof a === 'string') return [toDate(a), b];
    return [a, b];
}

function aggregate(fn: string, items: Value[], el: StaticType, member: string | undefined, index: DomainIndex): Value {
    if (member) {
        const first = items[0] as Record<string, unknown> | undefined;
        if (!first) {
            if (fn !== 'sum') return null;
            // the sum of no measures: 0, its other members at their default, else null
            const vt = index.values.get((el as { name: string }).name)!;
            const out: Record<string, unknown> = {};
            for (const f of vt.fields ?? []) out[f.name] = f.name === member ? 0 : (index.defaultOf(f) ?? null);
            return out;
        }
        for (const x of items) if (!othersAgree(first, x as Record<string, unknown>, member)) return null;
        const xs = items.map(x => (x as Record<string, unknown>)[member]);
        if (!xs.every(x => typeof x === 'number')) return null;
        const r = numbers(fn, xs as number[]);
        return r === null ? null : { ...first, [member]: r };
    }
    if (el.k === 'prim' && el.name === 'duration') {
        if (!items.every(x => x instanceof Duration && !x.months && !x.businessDays)) return null;
        const r = numbers(fn, (items as Duration[]).map(d => d.ms));
        return r === null ? null : new Duration(r);
    }
    if (!items.every(x => typeof x === 'number')) return null;
    return numbers(fn, items as number[]);
}

function numbers(fn: string, xs: number[]): number | null {
    switch (fn) {
        case 'sum':
            return xs.reduce((s, x) => s + x, 0);
        case 'min':
            return xs.length ? Math.min(...xs) : null;
        case 'max':
            return xs.length ? Math.max(...xs) : null;
        case 'avg':
            return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
        default:
            return null;
    }
}

// ---------------------------------------------------------------------------
// Three-valued logic (Miss: a value the generation does not hold)
// ---------------------------------------------------------------------------

type Truth = boolean | undefined | Miss;

function truth(v: Value): Truth {
    if (v === true || v === false) return v;
    if (v instanceof Miss) return v;
    return undefined;
}

export function and3(a: Value, b: Value): Truth {
    const x = truth(a);
    const y = truth(b);
    if (x === false || y === false) return false;
    if (x instanceof Miss) return x;
    if (y instanceof Miss) return y;
    if (x === undefined || y === undefined) return undefined;
    return true;
}

export function or3(a: Value, b: Value): Truth {
    const x = truth(a);
    const y = truth(b);
    if (x === true || y === true) return true;
    if (x instanceof Miss) return x;
    if (y instanceof Miss) return y;
    if (x === undefined || y === undefined) return undefined;
    return false;
}

export function not3(a: Value): Truth {
    const x = truth(a);
    if (x instanceof Miss) return x;
    return x === undefined ? undefined : !x;
}

function choose(c: Value, t: Part | undefined, f: Part | undefined, env: Env): Value {
    if (c instanceof Miss) return c;
    if (c === true) return t ? t.run(env) : undefined;
    if (c === false) return f ? f.run(env) : undefined;
    return undefined;
}

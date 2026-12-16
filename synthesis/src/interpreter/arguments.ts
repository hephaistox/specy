/**
 * The arguments of a command step a generator logged without them (docs/OPERATION_SEMANTICS.md R12.8, phase 9): read
 * back from what the step did, so that the history can be re-executed, not only read. The generator planned the
 * step's effects (the instance it created, the slots it set, the instance it acted on); each field of the command
 * an operation reads is the value the operation put where it read it:
 *
 * - a field that designates the target, or an instance a reference of the target names: that instance's identity;
 * - the command's own identity, when it designates no entity: the step's `command.id` (R2.20);
 * - a field an assignment reads (`shippingAddress = placeOrder.shippingAddress`): the slot it assigned;
 * - a field a `resolves` reads: the identity of the instance it bound, as an assignment or a reference shows it;
 * - a list a `foreach` creates from: one element per instance it created, each member the slot it assigned.
 *
 * A field nothing shows is left out: a re-execution then says what it lacks. Pure: it reads the states it is
 * given, the one before the step and the log's one after it.
 */
import type { DomainIndex, FieldConstraints } from '../domain/index.js';
import { lowerFirst, parseCardinality } from '../domain/index.js';
import { parseExpr, type Node } from '../domain/expr.js';
import type { ConstructModel, OperationModel } from '../domain/model.js';
import type { GenerationRef, GenerationStep } from '../emit/generation.js';
import { clausesOf, designates, fieldsOf, scopeOf, type Clause } from './model.js';
import type { Ind, State } from './state.js';
import { patternGenerator, RegexUnsupported } from '../kinds/regex.js';

type Obj = Record<string, unknown>;

/** A path an expression is, when it is one: `placeOrder.lines`, `line.productId`. */
function pathOf(value: unknown): string | undefined {
    let n: Node;
    try {
        n = parseExpr(value);
    } catch {
        return undefined;
    }
    return n.k === 'path' ? n.path : undefined;
}

/** A slot's value as a command field of `type` holds it: a reference as its identity when the field is not an entity's. */
function asField(index: DomainIndex, type: string | undefined, v: unknown): unknown {
    if (v && typeof v === 'object' && !Array.isArray(v) && '$ref' in (v as Obj)) {
        const t = type ? index.typeOf(type.replace(/\?$/, '')) : undefined;
        return t?.kind === 'entity' ? v : (v as Obj).id;
    }
    return v === undefined ? undefined : structuredClone(v);
}

export function deriveArguments(index: DomainIndex, owner: ConstructModel, op: OperationModel, cmd: ConstructModel | undefined, s: GenerationStep, before: State, after: State): Obj {
    const out: Obj = {};
    if (!cmd) return out;
    const fields = fieldsOf(cmd);
    const fieldType = new Map(fields.map(f => [f.name, f.type]));
    const scope = scopeOf(index, cmd, op);
    const heads = new Set(['command', lowerFirst(cmd.name)]);
    const about = s.about ? (after.get(s.about) ?? before.get(s.about)) : undefined;
    // the instances the step created, by entity, in the order it records them
    const created = new Map<string, Ind[]>();
    for (const r of (s.created ?? []) as GenerationRef[]) {
        const ind = after.get(r);
        if (!ind) continue;
        if (!created.has(r.$ref)) created.set(r.$ref, []);
        created.get(r.$ref)!.push(ind);
    }
    const taken = new Map<string, number>();
    const nextCreated = (entity: string): Ind | undefined => {
        const k = taken.get(entity) ?? 0;
        taken.set(entity, k + 1);
        return created.get(entity)?.[k];
    };
    // the instance bound to a name: the target, one created, or one an instance already bound references
    const bound = new Map<string, Ind>();
    if (about) bound.set(owner.name, about);
    const reach = (name: string): Ind | undefined => {
        const hit = bound.get(name);
        if (hit) return hit;
        for (const ind of bound.values()) {
            const c = index.rowSource(ind.$entity);
            const refs = (c?.references ?? []).filter(r => r.target === name && parseCardinality(r.cardinality).single);
            if (refs.length !== 1) continue;
            const ref = ind[refs[0].name] as { $ref?: string; id?: unknown } | null | undefined;
            const there = ref ? (after.get({ $ref: name, id: ref.id }) ?? before.get({ $ref: name, id: ref.id })) : undefined;
            if (there) return there;
        }
        return undefined;
    };
    // a slot that holds nothing shows nothing: the field is left to be drawn
    const put = (field: string, v: unknown) => {
        if (v !== undefined && v !== null && !(field in out)) out[field] = v;
    };
    // a field read as `cmd.f` or `cmd.f.g`: the head field and, for a part of a value, the part
    const commandField = (path: string | undefined): { field: string; part: string[] } | undefined => {
        if (!path) return undefined;
        const [head, field, ...part] = path.split('.');
        return heads.has(head) && field && fieldType.has(field) ? { field, part } : undefined;
    };

    // the designating fields and the command's identity
    for (const f of fields) {
        const e = index.declared.map(d => d.construct).find(x => ['entity', 'aggregate', 'read-only-entity'].includes(String(x.kind)) && designates(index, f, x, scope));
        if (e && about && e.name === owner.name) put(f.name, about.$id);
    }

    const walk = (cs: Clause[], element?: { variable: string; list: string; into: Obj[] }) => {
        for (const c of cs) {
            switch (c.kind) {
                case 'resolves': {
                    const x = String(c.type);
                    const from = commandField(pathOf(c.source));
                    const ind = reach(x);
                    if (ind) bound.set(x, ind);
                    if (from && !from.part.length && ind) put(from.field, ind.$id);
                    break;
                }
                case 'creates':
                case 'sets': {
                    const x = String(c.type);
                    const ind = c.kind === 'creates' ? nextCreated(x) : reach(x);
                    if (!ind) break;
                    bound.set(x, ind);
                    // a creation takes its identity from the command's field of that name (R3.5): the instance's own
                    const xc = c.kind === 'creates' ? index.rowSource(x) : undefined;
                    if (xc?.identity && fieldType.has(xc.identity.name)) put(xc.identity.name, ind.$id);
                    const element_: Obj | undefined = element ? {} : undefined;
                    for (const a of (c.assignments as { field: string; value: unknown }[]) ?? []) {
                        const path = pathOf(a.value);
                        const slot = ind[a.field];
                        // an instance bound by name: the field that resolved it is that instance's identity
                        if (path && !path.includes('.') && bound.has(path) === false && slot && typeof slot === 'object' && '$ref' in (slot as Obj)) {
                            const there = after.get(slot as GenerationRef) ?? before.get(slot as GenerationRef);
                            if (there) bound.set(path, there);
                        }
                        const from = commandField(path);
                        if (from && !from.part.length) put(from.field, asField(index, fieldType.get(from.field), slot));
                        // a part of a value the command carries (`amount = cmd.price.amount`): that part of it
                        if (from && from.part.length && slot !== undefined) {
                            const whole = (out[from.field] && typeof out[from.field] === 'object' ? out[from.field] : (out[from.field] = {})) as Obj;
                            let at = whole;
                            for (const p of from.part.slice(0, -1)) at = (at[p] && typeof at[p] === 'object' ? at[p] : (at[p] = {})) as Obj;
                            at[from.part.at(-1)!] = asField(index, undefined, slot);
                        }
                        if (element && element_ && path?.startsWith(`${element.variable}.`)) {
                            const member = path.slice(element.variable.length + 1);
                            if (!member.includes('.')) element_[member] = asField(index, undefined, slot);
                        }
                    }
                    if (element && element_ && Object.keys(element_).length) element.into.push(element_);
                    break;
                }
                case 'emits': {
                    // a field an event's payload takes from the command: the payload the step's event carries
                    const ev = (s.events ?? []).find(e => e.name === String(c.event));
                    for (const a of (c.assignments as { field: string; value: unknown }[]) ?? []) {
                        const from = commandField(pathOf(a.value));
                        const v = ev?.payload?.[a.field];
                        if (from && !from.part.length && v !== undefined && v !== null) put(from.field, structuredClone(v));
                    }
                    break;
                }
                case 'foreach': {
                    const from = commandField(pathOf(c.collection));
                    if (!from || from.part.length) {
                        walk((c.body as Clause[]) ?? []);
                        break;
                    }
                    const into: Obj[] = [];
                    // as many elements as the step created instances in the body, each read from its slots
                    const body = (c.body as Clause[]) ?? [];
                    const made = body.filter(b => b.kind === 'creates').map(b => String(b.type));
                    const rounds = made.length ? Math.max(...made.map(m => (created.get(m)?.length ?? 0) - (taken.get(m) ?? 0))) : 0;
                    for (let i = 0; i < rounds; i++) walk(body, { variable: String(c.variable), list: from.field, into });
                    if (into.length) put(from.field, into);
                    break;
                }
                default:
                    break;
            }
        }
    };
    walk(clausesOf(op));
    // the fields that designate another instance the target references (a payment's order)
    for (const f of fields) {
        if (f.name in out) continue;
        const e = index.declared.map(d => d.construct).find(x => ['entity', 'aggregate', 'read-only-entity'].includes(String(x.kind)) && designates(index, f, x, scope));
        const ind = e ? reach(e.name) : undefined;
        if (ind) put(f.name, ind.$id);
    }
    // an instance created by a start transition alone (R2.6) takes its identity from the command's field of that name
    const own = created.get(owner.name)?.[0];
    if (own && owner.identity && fieldType.has(owner.identity.name)) put(owner.identity.name, own.$id);
    // the command's own identity, when nothing above gave it and it designates no entity: the step's `command.id` (R2.20)
    if (cmd.identity && !(cmd.identity.name in out) && s.command?.id !== undefined) {
        const designatesOne = index.declared.some(d => ['entity', 'aggregate', 'read-only-entity'].includes(String(d.construct.kind)) && designates(index, { name: cmd.identity!.name, type: cmd.identity!.type }, d.construct, scope));
        if (!designatesOne) put(cmd.identity.name, s.command.id);
    }
    // a field nothing reads: the slot of the same name of the instance the step acted on or created (R2.17's suggestion)
    const acted = [...bound.values()];
    for (const f of fields) {
        if (f.name in out) continue;
        const holder = acted.find(i => f.name in i && i[f.name] !== null && i[f.name] !== undefined && sameKind(index, i, f.name, f.type));
        if (holder) put(f.name, asField(index, f.type, holder[f.name]));
    }
    return out;
}

const bare = (t: string | undefined) => String(t ?? '').replace(/\?$/, '').replace(/\s+/g, '');

/**
 * Does an instance's slot hold what a command field of `type` takes, so that the field may be read back from it? A
 * field of the same type, or a reference whose field is its entity or its identity's type. A slot of the same name
 * that holds something else (an owned collection, a value of another type) is not read back: the field is drawn.
 */
function sameKind(index: DomainIndex, ind: Ind, slot: string, type: string | undefined): boolean {
    const c = index.entities.get(ind.$entity) ?? index.declared.find(d => d.construct.name === ind.$entity)?.construct;
    if (!c) return false;
    const want = bare(type);
    const f = fieldsOf(c).find(x => x.name === slot);
    if (f) return bare(f.type) === want;
    const r = (c.references ?? []).find(x => x.name === slot);
    if (!r) return false;
    const listOf = /^list<(.+)>$/.exec(want);
    const one = listOf ? listOf[1] : want;
    const target = index.entities.get(r.target) ?? index.declared.find(d => d.construct.name === r.target)?.construct;
    return one === r.target || (!!target?.identity && one === bare(target.identity.type)) || one === 'uuid';
}

/** A random source for drawn arguments: a step's own (`Anchor(seed).stream('arguments', step)`). */
export interface ArgumentRandom {
    int(lo: number, hi: number): number;
    uuid(): string;
    /** A number in [0, 1): what a text drawn from its pattern needs; a source without it draws a label. */
    uniform?(): number;
}

/**
 * The fields of a command nothing a step did shows, drawn so that the command can run (phase 9): a value of the
 * field's type within its constraints; the literal a precondition compares the field with (`cmd.result = clear`),
 * so that the step the generator planned accepted is accepted; the step's instant for a date or an instant. A
 * field already given, and an optional one, is left as it is.
 */
export function drawnArguments(index: DomainIndex, cmd: ConstructModel | undefined, op: OperationModel, given: Obj, at: string, rng: ArgumentRandom): Obj {
    if (!cmd) return given;
    const out: Obj = { ...given };
    const heads = new Set(['command', lowerFirst(cmd.name)]);
    // the literals the preconditions compare a field with
    const wanted = new Map<string, unknown>();
    const visit = (n: Node) => {
        if (n.k === 'bin') {
            if (n.op === 'and') {
                visit(n.left);
                visit(n.right);
                return;
            }
            if (n.op === '=' || n.op === '==') {
                for (const [a, b] of [[n.left, n.right], [n.right, n.left]] as const) {
                    if (a.k !== 'path') continue;
                    const [head, field, ...rest] = a.path.split('.');
                    if (!heads.has(head) || !field || rest.length) continue;
                    if (b.k === 'lit') wanted.set(field, b.value);
                    else if (b.k === 'path' && !b.path.includes('.')) wanted.set(field, b.path);
                }
            }
        }
    };
    for (const c of clausesOf(op)) {
        if (c.kind !== 'precondition') continue;
        for (const x of (c.exprs as unknown[] | undefined) ?? []) {
            try {
                visit(parseExpr(x));
            } catch {
                // a condition the parser cannot read gives nothing to aim at
            }
        }
    }
    // the constraints of the slots the operation assigns a field to (`creates X { slot = cmd.f }`): a field drawn for
    // a constrained slot fits the slot as well as the field (a certificate's date `past`)
    const assigned = new Map<string, FieldConstraints[]>();
    const assignments = (cs: Clause[]) => {
        for (const c of cs) {
            if (c.kind === 'foreach') assignments((c.body as Clause[]) ?? []);
            if (c.kind !== 'creates' && c.kind !== 'sets') continue;
            const holder = c.type !== undefined ? index.rowSource(String(c.type)) : undefined;
            for (const a of (c.assignments as { field: string; value: unknown }[]) ?? []) {
                const path = pathOf(a.value);
                const [head, field, ...rest] = (path ?? '').split('.');
                if (!heads.has(head) || !field || rest.length) continue;
                const slot = (holder?.fields ?? []).find(f => f.name === a.field);
                if (!slot) continue;
                if (!assigned.has(field)) assigned.set(field, []);
                assigned.get(field)!.push(index.constraintsOf(slot));
            }
        }
    };
    assignments(clausesOf(op));
    const fitting = (own: FieldConstraints, name: string): FieldConstraints => {
        const c: FieldConstraints = { ...own };
        for (const m of assigned.get(name) ?? []) {
            if (m.min !== undefined) c.min = Math.max(c.min ?? -Infinity, m.min);
            if (m.max !== undefined) c.max = Math.min(c.max ?? Infinity, m.max);
            if (m.minLength !== undefined) c.minLength = Math.max(c.minLength ?? 0, m.minLength);
            if (m.maxLength !== undefined) c.maxLength = Math.min(c.maxLength ?? Infinity, m.maxLength);
            if (m.temporal && !c.temporal) c.temporal = m.temporal;
        }
        return c;
    };
    // an instant or a date before the step's for `past`, after it for `future`, the step's own otherwise
    const instant = (temporal: FieldConstraints['temporal']): string => {
        const days = temporal === 'past' ? -rng.int(1, 365) : temporal === 'future' ? rng.int(1, 365) : 0;
        return days ? new Date(Date.parse(at) + days * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z') : at;
    };
    const draw = (type: string | undefined, constraints: Partial<FieldConstraints> | undefined, depth = 0): unknown => {
        if (!type || depth > 4) return null;
        const t = index.typeOf(type.replace(/\?$/, ''));
        switch (t.kind) {
            case 'primitive': {
                const lo = constraints?.min ?? 0;
                const hi = Math.max(lo, constraints?.max ?? lo + 100);
                if (t.name === 'boolean') return rng.int(0, 1) === 1;
                if (['int', 'long', 'integer'].includes(t.name)) return rng.int(Math.ceil(lo), Math.floor(hi));
                if (['decimal', 'double', 'float', 'number'].includes(t.name)) return rng.int(Math.ceil(lo * 100), Math.floor(hi * 100)) / 100;
                if (t.name === 'uuid') return rng.uuid();
                if (t.name === 'date') return instant(constraints?.temporal).slice(0, 10);
                if (t.name === 'datetime') return instant(constraints?.temporal);
                if (t.name === 'time') return '00:00:00';
                if (t.name === 'duration') return 'PT0S';
                // a text whose field states a pattern is drawn from it (`^[0-9A-HJKMNP-TV-Z]{26}$`): a label would be
                // refused as malformed before any rule is read (R2.4)
                if (constraints?.pattern && rng.uniform) {
                    const g = patternGenerator(constraints.pattern);
                    const maxLength = constraints.maxLength !== undefined && Number.isFinite(constraints.maxLength) ? constraints.maxLength : undefined;
                    const s = g instanceof RegexUnsupported ? undefined : g.generate(rng as unknown as Parameters<typeof g.generate>[0], { minLength: constraints.minLength, maxLength });
                    if (s !== undefined) return s;
                }
                const text = `value ${rng.int(1, 9999)}`;
                const long = constraints?.minLength && text.length < constraints.minLength ? text.padEnd(constraints.minLength, 'x') : text;
                return constraints?.maxLength !== undefined && Number.isFinite(constraints.maxLength) ? long.slice(0, Math.max(1, constraints.maxLength)) : long;
            }
            case 'enum': {
                const members = index.enumMembers(t.name);
                return members.length ? index.enumLiteral(t.name, members[rng.int(0, members.length - 1)]) : null;
            }
            case 'value': {
                const vt = index.values.get(t.name);
                const v: Obj = {};
                for (const f of vt?.fields ?? []) {
                    const c = index.constraintsOf(f);
                    if (c.optional) continue;
                    v[f.name] = draw(f.type, c, depth + 1);
                }
                return v;
            }
            case 'collection':
                return [];
            default:
                return null;
        }
    };
    // a value the step showed in part: its other required members drawn
    const complete = (type: string | undefined, v: unknown, depth = 0): unknown => {
        if (!type || depth > 4 || !v || typeof v !== 'object' || Array.isArray(v)) return v;
        const t = index.typeOf(type.replace(/\?$/, ''));
        if (t.kind !== 'value') return v;
        const vt = index.values.get(t.name);
        const o = { ...(v as Obj) };
        for (const m of vt?.fields ?? []) {
            const c = index.constraintsOf(m);
            if (o[m.name] === undefined || o[m.name] === null) {
                if (!c.optional) o[m.name] = draw(m.type, c, depth + 1);
            } else o[m.name] = complete(m.type, o[m.name], depth + 1);
        }
        return o;
    };
    // does a value read back from what the step did break what its field or slot allows at the step's instant (a
    // date the generator drew against its horizon, after a step that must see it past)?
    const breaks = (type: string | undefined, c: FieldConstraints, v: unknown): boolean => {
        if (v === null || v === undefined || !type) return false;
        const t = index.typeOf(type.replace(/\?$/, ''));
        if (t.kind !== 'primitive') return false;
        if ((t.name === 'date' || t.name === 'datetime') && typeof v === 'string' && c.temporal) {
            const x = t.name === 'date' ? v.slice(0, 10) : new Date(v).toISOString();
            const now = t.name === 'date' ? at.slice(0, 10) : new Date(at).toISOString();
            if (c.temporal === 'past') return !(x < now);
            if (c.temporal === 'pastOrPresent') return !(x <= now);
            if (c.temporal === 'future') return !(x > now);
            if (c.temporal === 'futureOrPresent') return !(x >= now);
        }
        if (typeof v === 'number') return (c.min !== undefined && v < c.min) || (c.max !== undefined && v > c.max);
        if (typeof v === 'string') return (c.minLength !== undefined && v.length < c.minLength) || (c.maxLength !== undefined && Number.isFinite(c.maxLength) && v.length > c.maxLength);
        return false;
    };
    for (const f of cmd.fields ?? []) {
        if (f.name in out) {
            const c = fitting(index.constraintsOf(f), f.name);
            out[f.name] = breaks(f.type, c, out[f.name]) ? draw(f.type, c) : complete(f.type, out[f.name]);
            continue;
        }
        if (wanted.has(f.name)) {
            out[f.name] = wanted.get(f.name);
            continue;
        }
        const c = index.constraintsOf(f);
        if (c.optional || f.optional) continue;
        out[f.name] = draw(f.type, fitting(c, f.name));
    }
    return out;
}

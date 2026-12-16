/**
 * How a twin writes the model's values on the wire, and reads them back.
 *
 * The rule without a resource: a value type of one member is written as that member (`slug: "acme"`, not
 * `{ value: "acme" }`); an enum member as the value the model declares for it (`EUR` for `eur = "EUR"`), else its
 * name; a reference as the identity of what it names; a child as an object of its own slots; everything else as the
 * generation holds it. A resource of the twin document replaces the rule for the instances of one entity.
 */
import { DomainIndex, parseCardinality, type TypeInfo } from '../domain/index.js';
import type { ConstructModel } from '../domain/model.js';
import type { TwinDocument, TwinMember, TwinResource } from './document.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const ANY: TypeInfo = { kind: 'unknown', name: 'unknown', raw: 'unknown' };
const INT: TypeInfo = { kind: 'primitive', name: 'int', primitive: 'int', raw: 'int' };

export type Lookup = (ref: { $ref: string; id: unknown; $context?: string }) => Obj | undefined;

/** `PassState` → `PASS_STATE`, `mailIsFree` → `MAIL_IS_FREE`. */
export function upperSnake(name: string): string {
    return name
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/[^A-Za-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .toUpperCase();
}

export class Wire {
    constructor(
        readonly index: DomainIndex,
        readonly twin: Pick<TwinDocument, 'resources' | 'context'>,
    ) {}

    construct(name: string): ConstructModel | undefined {
        return this.index.inContext(this.twin.context, name) ?? this.index.construct(name);
    }

    entity(name: string): ConstructModel | undefined {
        const c = this.construct(name);
        return c && this.index.entities.has(c.name) ? c : undefined;
    }

    /** The resource the instances of an entity are written with: the one named, else the one of the entity's name. */
    resourceOf(entity: string, named?: string): TwinResource | undefined {
        const resources = this.twin.resources ?? {};
        if (named) return resources[named];
        const own = resources[entity];
        return own && (own.of ?? entity) === entity ? own : undefined;
    }

    /** The type of a slot of a construct: a field, the identity, a reference (a collection when it names several). */
    slotType(c: ConstructModel | undefined, slot: string): TypeInfo {
        if (!c) return ANY;
        if (c.identity?.name === slot) return this.index.typeOf(c.identity.type);
        const field = (c.fields ?? []).find(f => f.name === slot);
        if (field) return this.index.typeOf(field.type);
        const ref = (c.references ?? []).find(r => r.name === slot);
        if (ref) {
            const one: TypeInfo = { kind: 'entity', name: ref.target, raw: ref.target };
            return !parseCardinality(ref.cardinality).single ? { kind: 'collection', name: `list<${ref.target}>`, collection: 'list', element: one, raw: `list<${ref.target}>` } : one;
        }
        return ANY;
    }

    /** Whether a construct has the slot: what a path of a resource or a filter may name. */
    hasSlot(c: ConstructModel, slot: string): boolean {
        return c.identity?.name === slot || (c.fields ?? []).some(f => f.name === slot) || (c.references ?? []).some(r => r.name === slot);
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Model to wire
    // -----------------------------------------------------------------------------------------------------------------

    toWire(value: unknown, type: TypeInfo, world: Lookup): unknown {
        if (value === undefined || value === null) return null;
        if (Array.isArray(value)) return value.map(x => this.toWire(x, type.kind === 'collection' && type.element ? type.element : ANY, world));
        if (type.kind === 'collection' && type.element) return this.toWire(value, type.element, world);
        if (isObj(value)) {
            if ('$entity' in value) return this.represent(value, undefined, world);
            if ('$ref' in value) {
                const target = this.entity(String(value.$ref));
                return this.toWire(value.id, target?.identity ? this.index.typeOf(target.identity.type) : ANY, world);
            }
            const c = type.kind === 'value' ? this.index.values.get(type.name) : undefined;
            const fields = c?.fields ?? [];
            if (fields.length === 1 && fields[0].name in value) return this.toWire(value[fields[0].name], this.index.typeOf(fields[0].type), world);
            const out: Obj = {};
            for (const [k, v] of Object.entries(value)) {
                if (k.startsWith('$')) continue;
                const f = fields.find(x => x.name === k);
                out[k] = this.toWire(v, f ? this.index.typeOf(f.type) : ANY, world);
            }
            return out;
        }
        if (type.kind === 'enum' && typeof value === 'string') return this.index.enumDeclaredValue(type.name, value) ?? value;
        return value;
    }

    /** An instance as its resource writes it, else slot by slot as the model declares them. */
    represent(ind: Obj, resource: string | undefined, world: Lookup): unknown {
        const entity = String(ind.$entity);
        const declared = this.resourceOf(entity, resource);
        if (declared) return this.members(ind, { kind: 'entity', name: entity, raw: entity }, declared.members, world);
        const c = this.entity(entity);
        const out: Obj = {};
        if (c?.identity) out[c.identity.name] = this.toWire(ind.$id, this.index.typeOf(c.identity.type), world);
        const declaredSlots = [...(c?.fields ?? []).map(f => f.name), ...(c?.references ?? []).map(r => r.name)];
        for (const slot of [...declaredSlots, ...Object.keys(ind).filter(k => !k.startsWith('$') && !declaredSlots.includes(k))]) {
            if (slot === c?.identity?.name || !(slot in ind)) continue;
            out[slot] = this.toWire(ind[slot], this.slotType(c, slot), world);
        }
        return out;
    }

    private members(value: unknown, type: TypeInfo, members: Record<string, TwinMember>, world: Lookup): unknown {
        if (value === undefined || value === null) return null;
        if (Array.isArray(value)) return value.map(x => this.members(x, type.kind === 'collection' && type.element ? type.element : type, members, world));
        const out: Obj = {};
        for (const [name, m] of Object.entries(members)) out[name] = this.member(value, type, m, world);
        return out;
    }

    private member(value: unknown, type: TypeInfo, m: TwinMember, world: Lookup): unknown {
        if (typeof m === 'string') {
            const at = this.readPath(value, type, m, world);
            return this.toWire(at.value, at.type, world);
        }
        if ('const' in m) return m.const;
        const at = m.from !== undefined ? this.readPath(value, type, m.from, world) : { value, type };
        if (m.members) return this.members(at.value, at.type, m.members, world);
        if (m.as) {
            const each = (x: unknown): unknown => {
                const ind = isObj(x) && '$ref' in x ? world(x as never) : x;
                return isObj(ind) && '$entity' in ind ? this.represent(ind, m.as, world) : null;
            };
            return Array.isArray(at.value) ? at.value.map(each) : each(at.value);
        }
        return this.toWire(at.value, at.type, world);
    }

    /**
     * What a path reads from a value: slot by slot, through a reference to the instance it names, through a list to
     * each of its elements (the result is then a list). `$id` is the identity, `$state` the state field's value or
     * the state the log gives (`$state.<Machine>` when the class has several machines), `$count` how many a list holds.
     */
    readPath(value: unknown, type: TypeInfo, path: string, world: Lookup): { value: unknown; type: TypeInfo } {
        const segs = path.split('.').filter(Boolean);
        const walk = (v: unknown, t: TypeInfo, i: number): { value: unknown; type: TypeInfo } => {
            if (i >= segs.length) return { value: v, type: t };
            // how many a list holds
            if (segs[i] === '$count') return { value: Array.isArray(v) ? v.length : 0, type: INT };
            if (v === undefined || v === null) return { value: null, type: this.typeAlong(t, segs.slice(i)) };
            if (Array.isArray(v)) {
                const element = t.kind === 'collection' && t.element ? t.element : ANY;
                const items = v.map(x => walk(x, element, i));
                const inner = items[0]?.type ?? this.typeAlong(element, segs.slice(i));
                return { value: items.map(x => x.value), type: { kind: 'collection', name: `list<${inner.name}>`, collection: 'list', element: inner, raw: `list<${inner.raw}>` } };
            }
            if (!isObj(v)) return { value: null, type: ANY };
            const seg = segs[i];
            if ('$ref' in v) {
                const target = world(v as never);
                return target ? walk(target, { kind: 'entity', name: String(v.$ref), raw: String(v.$ref) }, i) : { value: null, type: ANY };
            }
            if ('$entity' in v) {
                const c = this.entity(String(v.$entity));
                if (seg === '$id' || seg === c?.identity?.name) return walk(v.$id, c?.identity ? this.index.typeOf(c.identity.type) : ANY, i + 1);
                if (seg === '$state') {
                    const named = segs[i + 1];
                    const machines = c ? this.index.machinesOf(c) : [];
                    const machine = machines.find(m => m.name === named) ?? machines[0];
                    const field = c && machine ? this.index.stateFieldOf(c, machine) : undefined;
                    const logged = isObj(v.$state) ? (v.$state as Obj)[machine?.name ?? ''] : v[`$state.${machine?.name ?? ''}`];
                    const state = field ? v[field.name] : logged;
                    return { value: state ?? null, type: field ? this.index.typeOf(field.type) : ANY };
                }
                return walk(v[seg], this.slotType(c, seg), i + 1);
            }
            const c = t.kind === 'value' ? this.index.values.get(t.name) : undefined;
            return walk(v[seg], this.slotType(c, seg), i + 1);
        };
        return walk(value, type, 0);
    }

    /** The type a path leads to, read on the model alone; `undefined` where a segment names no slot. */
    typeOfPath(type: TypeInfo, path: string): TypeInfo | undefined {
        let t = type;
        let many = false;
        const segs = path.split('.').filter(Boolean);
        for (let i = 0; i < segs.length; i++) {
            const seg = segs[i];
            if (seg === '$count') return t.kind === 'collection' && i === segs.length - 1 ? INT : undefined;
            while (t.kind === 'collection' && t.element) {
                t = t.element;
                many = true;
            }
            const c = t.kind === 'entity' ? this.entity(t.name) : t.kind === 'value' ? this.index.values.get(t.name) : undefined;
            if (!c) return t.kind === 'unknown' || t.kind === 'map' ? ANY : undefined;
            if (seg === '$id' && c.identity) t = this.index.typeOf(c.identity.type);
            else if (seg === '$state' && t.kind === 'entity') {
                const machines = this.index.machinesOf(c);
                if (!machines.length) return undefined;
                if (segs[i + 1] !== undefined && !machines.some(m => m.name === segs[i + 1])) return undefined;
                return { kind: 'primitive', name: 'string', primitive: 'string', raw: 'string' } as TypeInfo;
            } else if (this.hasSlot(c, seg)) t = this.slotType(c, seg);
            else return undefined;
        }
        return many && t.kind !== 'collection' ? { kind: 'collection', name: `list<${t.name}>`, collection: 'list', element: t, raw: `list<${t.raw}>` } : t;
    }

    private typeAlong(type: TypeInfo, segs: string[]): TypeInfo {
        return this.typeOfPath(type, segs.join('.')) ?? ANY;
    }

    // -----------------------------------------------------------------------------------------------------------------
    // Wire to model
    // -----------------------------------------------------------------------------------------------------------------

    /**
     * A value of the wire as the model holds one of a type: a scalar given for a value type of one member becomes
     * that value, a declared enum value its member, and, when `loose` (a path or a query parameter, always a text),
     * a number or a boolean its type asks for. What fits no rule is left as given: the interpreter says what is
     * wrong with it (`malformed`).
     */
    fromWire(json: unknown, type: TypeInfo, loose = false): unknown {
        if (json === undefined || json === null) return json;
        if (type.kind === 'collection' && type.element) {
            if (Array.isArray(json)) return json.map(x => this.fromWire(x, type.element!, loose));
            return loose ? [this.fromWire(json, type.element, loose)] : json;
        }
        if (type.kind === 'enum') {
            if (typeof json !== 'string' && typeof json !== 'number' && typeof json !== 'boolean') return json;
            const members = this.index.enums.get(type.name)?.values ?? [];
            const hit = members.find(m => m.value !== undefined && String(m.value) === String(json)) ?? members.find(m => m.name === json);
            return hit ? hit.name : json;
        }
        if (type.kind === 'value') {
            const fields = this.index.values.get(type.name)?.fields ?? [];
            if (fields.length === 1) {
                const f = fields[0];
                if (isObj(json) && f.name in json) return { ...json, [f.name]: this.fromWire(json[f.name], this.index.typeOf(f.type), loose) };
                return { [f.name]: this.fromWire(json, this.index.typeOf(f.type), loose) };
            }
            if (!isObj(json)) return json;
            const out: Obj = {};
            for (const [k, v] of Object.entries(json)) {
                const f = fields.find(x => x.name === k);
                out[k] = f ? this.fromWire(v, this.index.typeOf(f.type), loose) : v;
            }
            return out;
        }
        if (type.kind === 'entity') {
            if (isObj(json) && '$ref' in json) return json;
            const target = this.entity(type.name);
            return target?.identity ? { $ref: target.name, id: this.fromWire(json, this.index.typeOf(target.identity.type), loose) } : json;
        }
        if (type.kind === 'primitive' && loose && typeof json === 'string') {
            if (['int', 'long', 'decimal', 'double', 'float', 'number'].includes(type.name) && json.trim() !== '' && Number.isFinite(Number(json))) return Number(json);
            if (type.name === 'boolean' && (json === 'true' || json === 'false')) return json === 'true';
        }
        return json;
    }

    /** The identity of an entity as the generation names it, from what a request gives. */
    identity(entity: string, json: unknown, loose = true): unknown {
        const c = this.entity(entity);
        return c?.identity ? this.fromWire(json, this.index.typeOf(c.identity.type), loose) : json;
    }
}

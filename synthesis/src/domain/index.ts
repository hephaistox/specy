/**
 * DomainIndex — a flat, queryable view over a parsed `.domain` model.
 *
 * It answers the questions the checker and the generator keep asking: what
 * constructs exist, what type a field has, which bounds a field carries, how a
 * dot-path such as `Payment.order.totalAmount.amount` resolves, which entities
 * are children of which through collection references, and which field a state
 * machine drives.
 */
import type {
    ConstructModel,
    DomainModel,
    FieldModel,
    IdentityModel,
    InvariantModel,
    ModuleModel,
    OperationModel,
    ReferenceModel,
    StateMachineModel,
} from './model.js';
import { parseExpr, type Node } from './expr.js';

export type Primitive =
    | 'string'
    | 'text'
    | 'int'
    | 'long'
    | 'decimal'
    | 'double'
    | 'float'
    | 'number'
    | 'boolean'
    | 'uuid'
    | 'date'
    | 'datetime'
    | 'time'
    | 'duration';

const PRIMITIVES = new Set<string>([
    'string', 'text', 'int', 'long', 'decimal', 'double', 'float', 'number',
    'boolean', 'uuid', 'date', 'datetime', 'time', 'duration',
]);

export const NUMERIC_PRIMITIVES = new Set<string>(['int', 'long', 'decimal', 'double', 'float', 'number']);
export const INTEGER_PRIMITIVES = new Set<string>(['int', 'long']);
export const TEMPORAL_PRIMITIVES = new Set<string>(['date', 'datetime']);

export interface TypeInfo {
    kind: 'primitive' | 'enum' | 'value' | 'entity' | 'collection' | 'map' | 'unknown';
    name: string;
    primitive?: Primitive;
    element?: TypeInfo;
    collection?: 'list' | 'set';
    raw: string;
}

export interface FieldConstraints {
    required?: boolean;
    optional?: boolean;
    unique?: boolean;
    immutable?: boolean;
    min?: number;
    max?: number;
    minLength?: number;
    maxLength?: number;
    pattern?: string;
    default?: string;
    temporal?: 'past' | 'pastOrPresent' | 'future' | 'futureOrPresent';
    raw: string[];
}

export interface Cardinality {
    min: number;
    max: number; // Number.POSITIVE_INFINITY for N / *
    single: boolean;
    raw: string;
}

export interface Hop {
    name: string;
    type: TypeInfo;
    owner: ConstructModel;
    field?: FieldModel;
    reference?: ReferenceModel;
    identity?: boolean;
}

export interface ResolvedPath {
    root: ConstructModel;
    segments: string[];
    hops: Hop[];
    leaf: TypeInfo;
    /** True when the path crosses a reference to another construct. */
    viaReference: boolean;
    /** Flattened column name on the root's table, when the path stays within it. */
    column?: string;
}

export interface Bound {
    path: string;
    min?: number;
    max?: number;
    /** 'hard' from field constraints or rejection-enforced invariants; 'soft' from alert-enforced ones. */
    strength: 'hard' | 'soft';
    source: string;
}

export function parseCardinality(raw: string | undefined): Cardinality {
    const text = (raw ?? '1..1').trim();
    const m = /^(\d+|N|\*)\.\.(\d+|N|\*)$/i.exec(text);
    if (!m) return { min: 1, max: 1, single: true, raw: text };
    const toNum = (s: string) => (/^\d+$/.test(s) ? Number(s) : Number.POSITIVE_INFINITY);
    const min = toNum(m[1]);
    const max = toNum(m[2]);
    return { min: Number.isFinite(min) ? min : 0, max, single: max === 1, raw: text };
}

export class DomainIndex {
    readonly enums = new Map<string, ConstructModel>();
    readonly values = new Map<string, ConstructModel>();
    readonly entities = new Map<string, ConstructModel>();
    readonly events = new Map<string, ConstructModel>();
    readonly commands = new Map<string, ConstructModel>();
    readonly reactions: ConstructModel[] = [];
    /** Domain, application and infrastructure services and repositories: owners of operations without rows. */
    readonly services = new Map<string, ConstructModel>();
    readonly moduleInvariants: ConstructModel[] = [];
    readonly moduleOf = new Map<string, string>();
    /** The entities, aggregates and read-only entities each bounded context declares, its modules' included. */
    readonly classesOfContext = new Map<string, Set<string>>();
    /**
     * Every construct as declared, with its bounded context: those a same-named construct of another context hides
     * from the maps by name included (the maps keep the last one declared).
     */
    readonly declared: { construct: ConstructModel; context?: string; module: string }[] = [];
    private readonly contexts = new WeakMap<ConstructModel, string>();
    private readonly byContext = new Map<string, Map<string, ConstructModel>>();
    private readonly all = new Map<string, ConstructModel>();
    private readonly typeCache = new Map<string, TypeInfo>();
    private readonly constraintCache = new WeakMap<FieldModel, FieldConstraints>();

    /** Visiting the preferred context again: its constructs win the maps by name; nothing is listed twice. */
    private revisiting = false;
    private readonly views = new Map<string, DomainIndex>();

    /**
     * @param options.prefer a bounded context whose constructs the maps by name hold when another context declares
     * the same name: the model as that context sees it (see `view`).
     */
    constructor(
        readonly model: DomainModel,
        readonly options: { prefer?: string } = {},
    ) {
        const visitModule = (mod: ModuleModel, context?: string) => this.visitGroups(mod.definitions, mod.name, context);
        const contexts = [...(model.organizations ?? []).flatMap(org => org.contexts ?? []), ...(model.contexts ?? [])];
        for (const ctx of contexts) {
            this.visitGroups(ctx.definitions, ctx.name, ctx.name);
            (ctx.modules ?? []).forEach(m => visitModule(m, ctx.name));
        }
        (model.modules ?? []).forEach(m => visitModule(m));
        this.visitGroups(model.definitions, '');
        const preferred = options.prefer !== undefined ? contexts.find(c => c.name === options.prefer) : undefined;
        if (preferred) {
            this.revisiting = true;
            this.visitGroups(preferred.definitions, preferred.name, preferred.name);
            (preferred.modules ?? []).forEach(m => visitModule(m, preferred.name));
            this.revisiting = false;
        }
    }

    /** The model as a bounded context sees it: its own constructs first when another context uses the same name. */
    view(context: string | undefined): DomainIndex {
        if (context === undefined || context === this.options.prefer || !this.byContext.has(context)) return this;
        let hit = this.views.get(context);
        if (!hit) this.views.set(context, (hit = new DomainIndex(this.model, { prefer: context })));
        return hit;
    }

    private visitGroups(groups: Record<string, ConstructModel[]> | undefined, owner: string, context?: string): void {
        if (!groups) return;
        for (const list of Object.values(groups)) {
            for (const c of list) {
                if (!c || typeof c.name !== 'string') continue;
                if (!this.revisiting) this.declared.push({ construct: c, ...(context !== undefined ? { context } : {}), module: owner });
                if (context !== undefined && !this.revisiting) {
                    this.contexts.set(c, context);
                    if (!this.byContext.has(context)) this.byContext.set(context, new Map());
                    this.byContext.get(context)!.set(c.name, c);
                }
                this.all.set(c.name, c);
                this.moduleOf.set(c.name, owner);
                switch (c.kind) {
                    case 'enum':
                        this.enums.set(c.name, c);
                        break;
                    case 'value':
                        this.values.set(c.name, c);
                        break;
                    case 'entity':
                    case 'read-only-entity':
                    case 'aggregate':
                        this.entities.set(c.name, c);
                        if (context !== undefined) {
                            if (!this.classesOfContext.has(context)) this.classesOfContext.set(context, new Set());
                            this.classesOfContext.get(context)!.add(c.name);
                        }
                        break;
                    case 'event':
                    case 'error-event':
                    case 'external-event':
                    case 'temporal-event':
                        this.events.set(c.name, c);
                        break;
                    case 'command':
                        this.commands.set(c.name, c);
                        break;
                    case 'reaction':
                        if (!this.revisiting) this.reactions.push(c);
                        break;
                    case 'invariant':
                        if (!this.revisiting) this.moduleInvariants.push(c);
                        break;
                    case 'domain-service':
                    case 'application-service':
                    case 'infrastructure-service':
                    case 'repository':
                        this.services.set(c.name, c);
                        break;
                    default:
                        break;
                }
            }
        }
    }

    /** The bounded context that declares a construct, when the model has contexts. */
    contextOf(c: ConstructModel): string | undefined {
        return this.contexts.get(c);
    }

    /** A construct by name as a context sees it: its own first, else the one the maps by name hold. */
    inContext(context: string | undefined, name: string): ConstructModel | undefined {
        return (context !== undefined ? this.byContext.get(context)?.get(name) : undefined) ?? this.all.get(name);
    }

    /** The constructs a context declares, by name. */
    constructsOf(context: string): Map<string, ConstructModel> | undefined {
        return this.byContext.get(context);
    }

    servicesWithOperations(): ConstructModel[] {
        return [...this.services.values()].filter(c => (c.operations ?? []).length > 0);
    }

    construct(name: string): ConstructModel | undefined {
        return this.all.get(name);
    }

    /** Entities, aggregates and read-only entities, plus value types that act as row sources. */
    rowSource(name: string): ConstructModel | undefined {
        return this.entities.get(name) ?? this.values.get(name);
    }

    typeOf(raw: string | undefined): TypeInfo {
        const text = (raw ?? 'unknown').trim();
        const hit = this.typeCache.get(text);
        if (hit) return hit;
        const info = this.typeOfUncached(text);
        this.typeCache.set(text, info);
        return info;
    }

    private typeOfUncached(text: string): TypeInfo {
        const coll = /^(list|set)<(.+)>$/.exec(text);
        if (coll) {
            return { kind: 'collection', name: text, collection: coll[1] as 'list' | 'set', element: this.typeOf(coll[2]), raw: text };
        }
        if (/^map<.+>$/.test(text)) return { kind: 'map', name: text, raw: text };
        if (PRIMITIVES.has(text)) return { kind: 'primitive', name: text, primitive: text as Primitive, raw: text };
        if (this.enums.has(text)) return { kind: 'enum', name: text, raw: text };
        if (this.values.has(text)) return { kind: 'value', name: text, raw: text };
        if (this.entities.has(text)) return { kind: 'entity', name: text, raw: text };
        return { kind: 'unknown', name: text, raw: text };
    }

    constraintsOf(field: FieldModel): FieldConstraints {
        const hit = this.constraintCache.get(field);
        if (hit) return hit;
        const out = this.constraintsOfUncached(field);
        this.constraintCache.set(field, out);
        return out;
    }

    private constraintsOfUncached(field: FieldModel): FieldConstraints {
        const out: FieldConstraints = { raw: field.constraints ?? [] };
        if (field.optional) out.optional = true;
        for (const c of field.constraints ?? []) {
            const m = /^([a-zA-Z]+)(?:\((.*)\))?$/.exec(c.trim());
            if (!m) continue;
            const [, kind, arg] = m;
            switch (kind) {
                case 'required':
                    out.required = true;
                    break;
                case 'optional':
                    out.optional = true;
                    break;
                case 'unique':
                    out.unique = true;
                    break;
                case 'immutable':
                    out.immutable = true;
                    break;
                case 'min':
                    out.min = Number(arg);
                    break;
                case 'max':
                    out.max = Number(arg);
                    break;
                case 'range': {
                    const r = /^(-?[\d.]+)\s*(?:\.\.|,)\s*(-?[\d.]+)$/.exec(arg ?? '');
                    if (r) {
                        out.min = Number(r[1]);
                        out.max = Number(r[2]);
                    }
                    break;
                }
                case 'minLength':
                    out.minLength = Number(arg);
                    break;
                case 'maxLength':
                    out.maxLength = Number(arg);
                    break;
                case 'pattern':
                    out.pattern = arg;
                    break;
                case 'default':
                    out.default = arg;
                    break;
                case 'past':
                case 'pastOrPresent':
                case 'future':
                case 'futureOrPresent':
                    out.temporal = kind;
                    break;
                case 'positive':
                    out.min = Math.max(out.min ?? 0, 0);
                    break;
                default:
                    break;
            }
        }
        return out;
    }

    /**
     * A field's declared default as a value of its type, when there is one synthy can read: a boolean, a
     * number, a text, an enum member as its stored literal. Undefined otherwise (no default, a date, a value type).
     */
    defaultOf(field: FieldModel): unknown {
        return this.defaultValue(this.typeOf(field.type), this.constraintsOf(field));
    }

    /** `defaultOf` for a type and constraints already resolved. */
    defaultValue(t: TypeInfo, c: FieldConstraints): unknown {
        if (c.default === undefined) return undefined;
        if (t.kind === 'enum') {
            const m = this.enumMembers(t.name);
            return m.includes(c.default) ? this.enumLiteral(t.name, c.default) : undefined;
        }
        if (t.kind !== 'primitive') return undefined;
        switch (t.primitive) {
            case 'boolean':
                return c.default === 'true' ? true : c.default === 'false' ? false : undefined;
            case 'int':
            case 'long':
            case 'decimal':
            case 'double':
            case 'float':
            case 'number':
                return Number.isFinite(Number(c.default)) ? Number(c.default) : undefined;
            case 'string':
            case 'text':
                return c.default;
            default:
                return undefined;
        }
    }

    enumMembers(name: string): string[] {
        const e = this.enums.get(name);
        return (e?.values ?? []).map(v => v.name);
    }

    /**
     * What an enum member is stored as: its name, as the model's expressions spell it, whatever value the model
     * declares for it (`express`, not the `2` of `express = 2`; GENERATION-METAMODEL.md, Individual). Every table,
     * question, condition and generation reads and writes the member this way. Undefined members are returned
     * as given.
     */
    enumLiteral(_name: string, member: string): string {
        return member;
    }

    /** The value the model declares for an enum member (`2` for `express = 2`), when it declares one. */
    enumDeclaredValue(name: string, member: string): string | number | boolean | undefined {
        return (this.enums.get(name)?.values ?? []).find(x => x.name === member)?.value;
    }

    identityOf(c: ConstructModel): IdentityModel | undefined {
        return c.identity;
    }

    machinesOf(c: ConstructModel): StateMachineModel[] {
        return c.stateMachines ?? [];
    }

    machine(c: ConstructModel, name?: string): StateMachineModel | undefined {
        const ms = this.machinesOf(c);
        if (!name) return ms[0];
        return ms.find(m => m.name === name);
    }

    operationByLabel(c: ConstructModel, label: string): OperationModel | undefined {
        return (c.operations ?? []).find(op => op.name === label || op.on === label);
    }

    fieldOf(c: ConstructModel, name: string): FieldModel | undefined {
        return (c.fields ?? []).find(f => f.name === name);
    }

    referenceOf(c: ConstructModel, name: string): ReferenceModel | undefined {
        return (c.references ?? []).find(r => r.name === name);
    }

    singleReferences(c: ConstructModel): ReferenceModel[] {
        return (c.references ?? []).filter(r => parseCardinality(r.cardinality).single);
    }

    collectionReferences(c: ConstructModel): ReferenceModel[] {
        return (c.references ?? []).filter(r => !parseCardinality(r.cardinality).single);
    }

    /** Constructs that hold a collection reference to `target`: its parents. */
    parentsOf(target: string): { parent: ConstructModel; reference: ReferenceModel }[] {
        const out: { parent: ConstructModel; reference: ReferenceModel }[] = [];
        for (const c of [...this.entities.values(), ...this.values.values()]) {
            for (const r of this.collectionReferences(c)) {
                if (r.target === target) out.push({ parent: c, reference: r });
            }
        }
        return out;
    }

    /**
     * The enum field a state machine drives, with the literal each state is stored
     * as. A state matches a member by name, or by name ignoring case (`Submitted`
     * for a member `submitted`); the literal is the member's declared `= value`
     * or its name. Undefined when no enum field covers every state.
     */
    stateBinding(c: ConstructModel, machine: StateMachineModel): { field: FieldModel; literalOf: Record<string, string> } | undefined {
        const states = (machine.states ?? []).map(s => s.name);
        for (const t of machine.transitions ?? []) for (const s of [t.from, t.to]) if (s !== '[*]' && !states.includes(s)) states.push(s);
        for (const f of c.fields ?? []) {
            const t = this.typeOf(f.type);
            if (t.kind !== 'enum') continue;
            const members = this.enumMembers(t.name);
            const byLower = new Map(members.map(m => [m.toLowerCase(), m]));
            const literalOf: Record<string, string> = {};
            let covered = true;
            for (const s of states) {
                const m = members.includes(s) ? s : byLower.get(s.toLowerCase());
                if (m === undefined) {
                    covered = false;
                    break;
                }
                literalOf[s] = this.enumLiteral(t.name, m);
            }
            if (covered) return { field: f, literalOf };
        }
        return undefined;
    }

    /** The field a state machine drives: see `stateBinding`. */
    stateFieldOf(c: ConstructModel, machine: StateMachineModel): FieldModel | undefined {
        return this.stateBinding(c, machine)?.field;
    }

    /** Own invariants plus module-level ones scoped `on <Entity>` or `on <Entity>.<state>`. */
    invariantsOf(c: ConstructModel): { inv: InvariantModel; scope?: string }[] {
        const out: { inv: InvariantModel; scope?: string }[] = [];
        for (const inv of c.invariants ?? []) out.push({ inv });
        for (const m of this.moduleInvariants) {
            const on = m.on ?? '';
            const [entity, state] = on.split('.');
            if (entity !== c.name) continue;
            // a module invariant is about its own context's class of that name
            const mc = this.contextOf(m);
            const cc = this.contextOf(c);
            if (mc !== undefined && cc !== undefined && mc !== cc) continue;
            out.push({
                inv: { name: m.name, description: m.description, expression: m.must ?? {}, enforcement: m.enforcement, satisfies: m.satisfies },
                scope: state,
            });
        }
        return out;
    }

    /**
     * Resolve a dot-path. Absolute: `Order.totalAmount.amount`. Relative (with
     * `root`): `totalAmount.amount`, `order.totalAmount.amount` (through a
     * reference), or `lines.total.amount` (into a collection).
     */
    resolve(path: string, root?: ConstructModel): ResolvedPath | undefined {
        const segments = path.split('.').filter(Boolean);
        if (segments.length === 0) return undefined;
        let owner: ConstructModel | undefined = root;
        let rest = segments;
        if (!owner) {
            owner = this.rowSource(segments[0]);
            if (!owner) return undefined;
            rest = segments.slice(1);
        } else if (segments[0] === owner.name) {
            rest = segments.slice(1);
        }
        const hops: Hop[] = [];
        let current: ConstructModel = owner;
        let leaf: TypeInfo = { kind: current.kind === 'value' ? 'value' : 'entity', name: current.name, raw: current.name };
        let viaReference = false;
        const columnParts: string[] = [];

        for (let i = 0; i < rest.length; i++) {
            const seg = rest[i];
            const id = current.identity;
            if (id && id.name === seg) {
                const t = this.typeOf(id.type);
                hops.push({ name: seg, type: t, owner: current, identity: true });
                leaf = t;
                columnParts.push(seg);
                continue;
            }
            const field = this.fieldOf(current, seg);
            if (field) {
                const t = this.typeOf(field.type);
                hops.push({ name: seg, type: t, owner: current, field });
                leaf = t;
                columnParts.push(seg);
                if (t.kind === 'value') {
                    current = this.values.get(t.name)!;
                    continue;
                }
                if (t.kind === 'entity') {
                    // A field typed by an entity acts as a reference.
                    current = this.entities.get(t.name)!;
                    viaReference = true;
                    continue;
                }
                if (t.kind === 'collection' && t.element && (t.element.kind === 'value' || t.element.kind === 'entity')) {
                    current = this.rowSource(t.element.name)!;
                    viaReference = true;
                    continue;
                }
                if (i < rest.length - 1) return undefined; // primitive with trailing segments
                continue;
            }
            const ref = this.referenceOf(current, seg);
            if (ref) {
                const target = this.rowSource(ref.target);
                if (!target) return undefined;
                const card = parseCardinality(ref.cardinality);
                const t: TypeInfo = card.single
                    ? { kind: target.kind === 'value' ? 'value' : 'entity', name: target.name, raw: ref.target }
                    : { kind: 'collection', name: `list<${ref.target}>`, collection: 'list', element: { kind: target.kind === 'value' ? 'value' : 'entity', name: target.name, raw: ref.target }, raw: `list<${ref.target}>` };
                hops.push({ name: seg, type: t, owner: current, reference: ref });
                leaf = t;
                viaReference = true;
                current = target;
                continue;
            }
            return undefined;
        }
        return {
            root: owner,
            segments: rest,
            hops,
            leaf,
            viaReference,
            column: viaReference ? undefined : columnParts.length > 0 ? columnParts.join('_') : undefined,
        };
    }

    /**
     * Numeric bounds on a path within `root`, from field constraints and from
     * row-local invariants of the shape `path cmp literal`.
     */
    boundsOf(root: ConstructModel, path: string): Bound[] {
        const out: Bound[] = [];
        const r = this.resolve(path, root);
        if (r && !r.viaReference) {
            const last = r.hops[r.hops.length - 1];
            if (last?.field) {
                const c = this.constraintsOf(last.field);
                if (c.min !== undefined || c.max !== undefined) {
                    out.push({ path, min: c.min, max: c.max, strength: 'hard', source: `${last.owner.name}.${last.field.name} constraints` });
                }
            }
        }
        for (const { inv } of this.invariantsOf(root)) {
            const node = parseExpr(inv.expression);
            const bounds = extractBounds(node, inv.params ?? []);
            for (const b of bounds) {
                if (normalisePath(b.path, root.name) !== path) continue;
                const strength = inv.enforcement === 'alert' ? 'soft' : 'hard';
                if (b.op === '>' || b.op === '>=') out.push({ path, min: b.op === '>' ? b.value + Number.EPSILON : b.value, strength, source: `invariant ${inv.name}` });
                if (b.op === '<' || b.op === '<=') out.push({ path, max: b.op === '<' ? b.value - Number.EPSILON : b.value, strength, source: `invariant ${inv.name}` });
            }
        }
        return out;
    }

    /** Merge bounds into one [min, max] per strength. */
    effectiveBounds(root: ConstructModel, path: string, includeSoft = true): { min?: number; max?: number; sources: string[] } {
        let min: number | undefined;
        let max: number | undefined;
        const sources: string[] = [];
        for (const b of this.boundsOf(root, path)) {
            if (b.strength === 'soft' && !includeSoft) continue;
            if (b.min !== undefined) min = min === undefined ? b.min : Math.max(min, b.min);
            if (b.max !== undefined) max = max === undefined ? b.max : Math.min(max, b.max);
            sources.push(b.source);
        }
        return { min, max, sources };
    }
}

/** Strip a leading binder/root prefix so `order.totalAmount.amount` compares to `totalAmount.amount`. */
export function normalisePath(path: string, rootName: string, binders: string[] = []): string {
    const segs = path.split('.');
    if (segs.length > 1 && (segs[0] === rootName || segs[0] === lowerFirst(rootName) || binders.includes(segs[0]))) {
        return segs.slice(1).join('.');
    }
    return path;
}

export function lowerFirst(s: string): string {
    return s.length > 0 ? s[0].toLowerCase() + s.slice(1) : s;
}

/** Collect `path cmp literal` bounds from an invariant, descending through `and`. */
function extractBounds(node: Node, params: string[]): { path: string; op: string; value: number }[] {
    const binders = params.map(p => p.split(':')[0].trim());
    const out: { path: string; op: string; value: number }[] = [];
    const visit = (n: Node) => {
        if (n.k === 'bin' && n.op === 'and') {
            visit(n.left);
            visit(n.right);
            return;
        }
        if (n.k === 'bin') {
            const lit = n.right.k === 'lit' && typeof n.right.value === 'number' ? n.right.value : undefined;
            if (n.left.k === 'path' && lit !== undefined && ['>', '>=', '<', '<='].includes(n.op)) {
                const p = binders.length > 0 && binders.includes(n.left.path.split('.')[0]) ? n.left.path.split('.').slice(1).join('.') : n.left.path;
                out.push({ path: p, op: n.op, value: lit });
            }
        }
    };
    visit(node);
    return out;
}

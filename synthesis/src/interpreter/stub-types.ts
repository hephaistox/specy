/**
 * `<model>.stub-types.ts`, generated from a model (docs/OPERATION_SEMANTICS.md §11, R11.2, R11.8): the types every stub of
 * the model is written against, which nobody edits. Model types map as R11.2 says; then come the context a stub
 * receives (R11.3) and, per kind (R11.1), the function type of each stub the model may need:
 *
 *   service     `Service_operation`, for an operation of a service without a body (R3.9)
 *   function    `Function_name`, for a call to a function the model does not declare (OPS-N04)
 *   operation   `Owner_Command`, the effect clauses of one operation
 *   projection  `Entity_projection`, the copy of a source instance (R8.6)
 *
 * The file is plain erasable TypeScript: types and interfaces only.
 */
import { DomainIndex } from '../domain/index.js';
import type { ConstructModel, DomainModel, OperationModel } from '../domain/model.js';
import { ownedCollectionName } from '../edits/slots.js';
import { sourceOf } from '../domain/sources.js';
import { clausesOf, commandOf } from './model.js';
import { standsForStub, undeclaredFunctions } from './report.js';

const ENTITY_KINDS = new Set(['entity', 'aggregate', 'read-only-entity']);
/** The names the file's own types take (R11.2, R11.3). */
const RESERVED = new Set(['Uuid', 'Instant', 'LocalDate', 'LocalTime', 'Duration', 'Ref', 'Entities', 'ErrorEventName', 'StateView', 'Random', 'StubContext', 'ProjectionContext']);

/** A TypeScript identifier from a model name (letters, digits and `_`; accented letters are identifiers too). */
const ident = (s: string) => s.replace(/[^\p{L}\p{N}_$]/gu, '_').replace(/^(\p{N})/u, '_$1');

export interface StubTypesOptions {
    /** The model's file, named in the header (`orders.domain`). */
    modelFile?: string;
}

/** The text of `<model>.stub-types.ts` for a model. */
export function stubTypes(model: DomainModel | DomainIndex, options: StubTypesOptions = {}): string {
    const index = model instanceof DomainIndex ? model : new DomainIndex(model);
    const out: string[] = [];
    const line = (s = '') => out.push(s);
    const base = (options.modelFile ?? 'model.domain').replace(/\.[^.]+$/, '').split('/').pop()!;

    // a name declared by several contexts is qualified by its context; one the file's own types take, prefixed
    const counts = new Map<string, number>();
    for (const d of index.declared) counts.set(d.construct.name, (counts.get(d.construct.name) ?? 0) + 1);
    const nameOf = (c: ConstructModel, context = index.contextOf(c)) => {
        const n = ident((counts.get(c.name) ?? 0) > 1 && context ? `${context}_${c.name}` : c.name);
        return RESERVED.has(n) ? `Domain_${n}` : n;
    };
    const byName = (name: string, context?: string): ConstructModel | undefined => index.inContext(context, name) ?? index.inContext(undefined, name);

    /** The TypeScript of a model type, read in a context; an entity as a reference, or as its interface for a parameter or a result. */
    const ts = (raw: string | undefined, context: string | undefined, entityAs: 'ref' | 'interface' = 'ref'): string => {
        const text = (raw ?? 'unknown').trim();
        const opt = /\?$/.test(text);
        const t = index.typeOf(opt ? text.slice(0, -1) : text);
        let s: string;
        switch (t.kind) {
            case 'primitive':
                s = { string: 'string', text: 'string', int: 'number', integer: 'number', long: 'number', decimal: 'number', double: 'number', float: 'number', number: 'number', boolean: 'boolean', uuid: 'Uuid', date: 'LocalDate', datetime: 'Instant', time: 'LocalTime', duration: 'Duration' }[t.name] ?? 'unknown';
                break;
            case 'enum':
            case 'value': {
                const c = byName(t.name, context);
                s = c ? nameOf(c) : ident(t.name);
                break;
            }
            case 'entity': {
                const c = byName(t.name, context);
                s = entityAs === 'interface' && c ? nameOf(c) : `Ref<${JSON.stringify(t.name)}>`;
                break;
            }
            case 'collection':
                s = `readonly ${wrap(ts(t.element?.raw ?? t.element?.name, context, entityAs))}[]`;
                break;
            case 'map': {
                const m = /^map<\s*[^,]+,\s*(.+)>$/.exec(t.name);
                s = `Readonly<Record<string, ${m ? ts(m[1], context, entityAs) : 'unknown'}>>`;
                break;
            }
            default:
                s = 'unknown';
        }
        return opt ? `${s} | null` : s;
    };
    const wrap = (s: string) => (/[|&\s]/.test(s) && !/^readonly /.test(s) ? `(${s})` : s);
    const optional = (constraints: readonly string[] | undefined, flag?: boolean) => !!flag || (constraints ?? []).some(c => String(c).trim() === 'optional');
    const member = (name: string, type: string) => `    readonly ${/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(name) ? name : JSON.stringify(name)}: ${type};`;

    line(`// ${base}.stub-types.ts — generated from ${options.modelFile ?? `${base}.domain`}; do not edit.`);
    line('// The types a stub of this model is written against; the specy:domain-stubs skill says how to write one.');
    line();
    line('export type Uuid = string;');
    line('export type Instant = string; // ISO 8601 with its offset: 2026-03-02T09:00:00Z');
    line('export type LocalDate = string; // 2026-03-02');
    line('export type LocalTime = string; // 09:00:00');
    line('export type Duration = string; // ISO 8601: PT30M');
    line('export type Ref<E extends string> = { readonly $ref: E; readonly id: string; readonly $context?: string };');

    // enums and value types
    const enums = index.declared.filter(d => d.construct.kind === 'enum');
    if (enums.length) line();
    for (const { construct: e } of enums) {
        const members = index.enumMembers(e.name).map(m => JSON.stringify(index.enumLiteral(e.name, m)));
        line(`export type ${nameOf(e)} = ${members.length ? members.join(' | ') : 'never'};`);
    }
    for (const { construct: v, context } of index.declared.filter(d => d.construct.kind === 'value')) {
        line();
        line(`export interface ${nameOf(v)} {`);
        for (const f of v.fields ?? []) out.push(member(f.name, optional(f.constraints, f.optional) ? `${ts(f.type, context)} | null` : ts(f.type, context)));
        line('}');
    }

    // entities: their interface as a parameter or a result, read-only slots
    const entities = index.declared.filter(d => ENTITY_KINDS.has(String(d.construct.kind)));
    for (const { construct: c, context } of entities) {
        line();
        line(`export interface ${nameOf(c)} {`);
        line(`    readonly $entity: ${JSON.stringify(c.name)};`);
        const idType = c.identity ? index.typeOf(c.identity.type) : undefined;
        line(`    readonly $id: ${!idType ? 'string' : idType.kind === 'primitive' && ['int', 'integer', 'long'].includes(idType.name) ? 'number' : idType.kind === 'primitive' && idType.name === 'uuid' ? 'Uuid' : 'string'};`);
        if (context !== undefined && (counts.get(c.name) ?? 0) > 1) line(`    readonly $context: ${JSON.stringify(context)};`);
        for (const f of c.fields ?? []) {
            if (f.name === c.identity?.name) continue;
            out.push(member(f.name, optional(f.constraints, f.optional) ? `${ts(f.type, context)} | null` : ts(f.type, context)));
        }
        for (const r of c.references ?? []) {
            const card = String(r.cardinality ?? '1..1');
            const many = /\.\.(\*|n|N|[2-9]\d*)$/.test(card) || /^\d+\.\.\d{2,}$/.test(card);
            const owned = (c.entities ?? []).includes(r.target);
            const target = byName(r.target, context);
            if (owned && target) out.push(member(r.name, `readonly ${nameOf(target)}[]`));
            else if (many) out.push(member(r.name, `readonly Ref<${JSON.stringify(r.target)}>[]`));
            else out.push(member(r.name, /^0\.\./.test(card) ? `Ref<${JSON.stringify(r.target)}> | null` : `Ref<${JSON.stringify(r.target)}>`));
        }
        // the children an aggregate owns without a reference that names them: under their collection's name
        for (const child of c.entities ?? []) {
            if ((c.references ?? []).some(r => r.target === child)) continue;
            const cc = byName(child, context);
            if (cc) out.push(member(ownedCollectionName(index, c, child), `readonly ${nameOf(cc)}[]`));
        }
        line('}');
    }
    line();
    // every context's entities, one two contexts declare as `Context.Entity` (R11.3)
    line(`export interface Entities {${entities.length ? '' : ' }'}`);
    for (const { construct: c, context } of entities) out.push(`    ${JSON.stringify((counts.get(c.name) ?? 0) > 1 && context ? `${context}.${c.name}` : c.name)}: ${nameOf(c, context)};`);
    if (entities.length) line('}');

    // commands and events: what an operation stub receives and emits
    for (const kind of ['command', 'event', 'error-event', 'external-event', 'temporal-event']) {
        for (const { construct: m, context } of index.declared.filter(d => d.construct.kind === kind)) {
            line();
            line(`export interface ${nameOf(m)} {`);
            if (m.identity) out.push(member(m.identity.name, ts(m.identity.type, context)));
            for (const f of m.fields ?? []) {
                if (f.name === m.identity?.name) continue;
                out.push(member(f.name, optional(f.constraints, f.optional) ? `${ts(f.type, context)} | null` : ts(f.type, context)));
            }
            line('}');
        }
    }
    const errors = index.declared.filter(d => d.construct.kind === 'error-event').map(d => JSON.stringify(d.construct.name));
    line();
    line(`export type ErrorEventName = ${errors.length ? [...new Set(errors)].join(' | ') : 'never'};`);

    // what a stub receives (R11.3)
    line();
    line('export interface StateView {');
    line('    get<E extends keyof Entities>(entity: E, id: string | number): Entities[E] | null;');
    line('    all<E extends keyof Entities>(entity: E): readonly Entities[E][];');
    line('    deref<E extends string>(ref: Ref<E>): (E extends keyof Entities ? Entities[E] : unknown) | null;');
    line('}');
    line('export interface Random {');
    line('    next(): number;');
    line('    int(min: number, max: number): number;');
    line('    uuid(): Uuid;');
    line('    pick<T>(items: readonly T[]): T;');
    line('}');
    line('export interface StubContext {');
    line("    readonly now: Instant; // the step's instant");
    line('    readonly today: LocalDate;');
    line('    readonly step: number; // the step being built');
    line('    readonly command: { readonly name: string; readonly arguments: Readonly<Record<string, unknown>> };');
    line("    readonly random: Random; // seeded by the recipe's seed, the step and the call's rank in the step");
    line('    readonly state: StateView; // read-only: the whole state, every context\'s, at the point of the call');
    line('    fail(reason: string, errorEvent?: ErrorEventName): never;');
    line('}');
    line('/** What a projection stub receives: a refresh runs no command. */');
    line("export type ProjectionContext = Omit<StubContext, 'command'> & { readonly command: null };");

    // services: an operation without a body of an infrastructure service or an SPI interface (R3.9)
    for (const { construct: s, context } of index.declared) {
        for (const op of s.operations ?? []) {
            if (!standsForStub(s, op)) continue;
            const name = `${nameOf(s)}_${ident(op.name)}`;
            const params = ((op as { accepts?: string[] }).accepts ?? []).map(a => String(a).split(':').map(x => x.trim()));
            const returns = (op as { returns?: string }).returns;
            line();
            line(`// a service: ${s.name}.${op.name}`);
            line(`export interface ${name}_Args {${params.length ? '' : ' }'}`);
            for (const [p, t] of params) out.push(member(p, ts(t, context, 'interface')));
            if (params.length) line('}');
            line(`export type ${name} = (args: ${name}_Args, ctx: StubContext) => ${returns && returns !== 'void' ? ts(returns, context, 'interface') : 'void'};`);
        }
    }

    // functions the model calls and does not declare (OPS-N04)
    for (const f of [...undeclaredFunctions(index)].sort()) {
        line();
        line(`// a function the model does not declare: ${f}()`);
        line(`export type Function_${ident(f)} = (args: readonly unknown[], ctx: StubContext) => unknown;`);
    }

    // operations: the effect clauses of one operation, as data
    const opNames = new Set<string>();
    for (const { construct: c, context } of entities) {
        for (const op of c.operations ?? []) {
            // on a command, named by its command; an internal one, by its name (R11.9)
            const command = commandOf(op);
            const cmd = command ? index.inContext(context, command) ?? index.commands.get(command) : undefined;
            if (command && (!cmd || cmd.kind !== 'command')) continue;
            const member = ident(command ?? op.name);
            let name = `${nameOf(c)}_${member}`;
            for (let k = 2; opNames.has(name); k++) name = `${nameOf(c)}_${member}_${k}`;
            opNames.add(name);
            const creates = clausesOf(op).some(x => x.kind === 'creates' && x.type === c.name);
            const bindings = [...new Set(clausesOf(op).filter(x => x.kind === 'resolves').map(x => String(x.type)))];
            // what it may create: what its clauses create, itself, the children it owns
            const entityNamed = (t: string) => (t === c.name ? c : [byName(t, context), ...index.declared.filter(d => d.construct.name === t).map(d => d.construct)].find(x => x && ENTITY_KINDS.has(String(x.kind))));
            const created = [...new Set([...clausesOf(op).filter(x => x.kind === 'creates').map(x => String(x.type)), c.name, ...(c.entities ?? [])])].filter(t => entityNamed(t));
            // what it may raise: its own events and its transitions' (R11.5)
            const transitionEvents = (c.stateMachines ?? []).flatMap(sm => (sm.transitions ?? []).filter(t => t.on === op.name || (command !== undefined && t.on === command)).flatMap(t => ((t as { emits?: { event?: string }[] }).emits ?? []).map(e => String(e.event ?? ''))));
            const events = [...new Set([...emitted(op), ...transitionEvents])].filter(e => byName(e, context));
            const params = ((op as { accepts?: string[] }).accepts ?? []).map(a => String(a).split(':').map(x => x.trim()));
            line();
            line(command ? `// an operation: ${c.name}, ${JSON.stringify(op.name)}, on ${command}` : `// an internal operation: ${c.name}.${op.name}`);
            line(`export interface ${name}_Input {`);
            if (cmd) line(`    readonly command: ${nameOf(cmd)};`);
            else line(`    readonly command: {${params.length ? ` ${params.map(([p, t]) => `readonly ${p}: ${ts(t, context, 'interface')}`).join('; ')} ` : ''}};`);
            line(`    readonly target: ${creates ? 'null' : `${nameOf(c)} | null`};`);
            line(`    readonly bindings: {${bindings.length ? '' : ' };'}`);
            for (const b of bindings) {
                const bc = byName(b, context);
                out.push(`        readonly ${ident(b)}: ${bc && ENTITY_KINDS.has(String(bc.kind)) ? nameOf(bc) : 'unknown'} | null;`);
            }
            if (bindings.length) line('    };');
            line('}');
            line(`export interface ${name}_Effects {`);
            const createdUnion = created.map(t => {
                const tc = entityNamed(t)!;
                return `{ readonly entity: ${JSON.stringify(t)}; readonly slots: Partial<Omit<${nameOf(tc)}, '$entity' | '$id'>> }`;
            });
            line(`    readonly creates?: readonly (${createdUnion.join(' | ')})[];`);
            line('    readonly sets?: readonly { readonly target: Ref<keyof Entities & string>; readonly slots: Readonly<Record<string, unknown>> }[];');
            line(`    readonly emits?: readonly (${events.length ? events.map(e => `{ readonly event: ${JSON.stringify(e)}; readonly payload: Partial<${nameOf(byName(e, context)!)}> }`).join(' | ') : 'never'})[];`);
            line('}');
            line(`export type ${name} = (input: ${name}_Input, ctx: StubContext) => ${name}_Effects;`);
        }
    }

    // projections: the copy of a source instance (R8.6)
    for (const { construct: ro, context } of entities.filter(d => d.construct.kind === 'read-only-entity' && (d.construct as { syncedVia?: string }).syncedVia === 'asynchronous-projection')) {
        const src = sourceOf(index, ro);
        if (!src) continue;
        const source = index.inContext(src.context, src.entity.name);
        line();
        line(`// a projection: ${ro.name}, from ${src.context}.${src.entity.name}`);
        line(`export type ${nameOf(ro, context)}_projection = (source: ${source ? nameOf(source, src.context) : 'unknown'}, ctx: ProjectionContext) => Partial<Omit<${nameOf(ro, context)}, '$entity' | '$id'>> | null;`);
    }
    line();
    return out.join('\n');
}

/** The events an operation emits: its `emits` list and its emit clauses. */
function emitted(op: OperationModel): string[] {
    const out = new Set<string>(((op as { emits?: string[] }).emits ?? []).map(String));
    const visit = (cs: unknown[]) => {
        for (const c of cs as { kind?: string; event?: string; body?: unknown[] }[]) {
            if (c.kind === 'emits' && c.event) out.add(String(c.event));
            if (Array.isArray(c.body)) visit(c.body);
        }
    };
    visit(clausesOf(op));
    return [...out];
}

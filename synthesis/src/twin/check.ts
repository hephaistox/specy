/**
 * `checkTwin(model, openapi, twin)`: what a twin document says, read against the model and the description before
 * any request. Every route is bound or listed as unbound; a command exists and has one handler; each required
 * argument has a source the route gives; every path names slots the model declares; what a response schema requires
 * is written, of the kind the schema says, with the enum values it lists. Each finding has a code of the TWIN family.
 */
import { DomainIndex, type TypeInfo } from '../domain/index.js';
import type { DomainModel } from '../domain/model.js';
import { handlersOf } from '../interpreter/model.js';
import { DEFAULT_STATUS, isCommandBinding, isUnbound, parseTwin, TwinFormatError, type TwinCommandBinding, type TwinDocument, type TwinMember, type TwinSource, type TwinView } from './document.js';
import { readOpenApi, successStatus, type Api, type ApiOperation, type JsonSchema } from './openapi.js';
import { Wire } from './wire.js';

export interface TwinFinding {
    code: string;
    severity: 'error' | 'warning';
    /** The operation of the description the finding is about, by its id. */
    operation?: string;
    /** Where in the twin document (`operations.get_client.id`, `resources.Client.members.slug`). */
    at?: string;
    message: string;
}

export interface TwinCodeInfo {
    code: string;
    severity: 'error' | 'warning';
    title: string;
    means: string;
    remedy: string;
}

export const TWIN_CODES: TwinCodeInfo[] = [
    { code: 'TWIN-E000', severity: 'error', title: 'not a twin document', means: 'The document does not have the shape of a twin document.', remedy: 'Follow schema/twin.schema.json: `operations`, keyed by operationId, each with exactly one of command, read, list, evaluate, unbound.' },
    { code: 'TWIN-E001', severity: 'error', title: 'operation neither bound nor listed', means: 'The description declares an operation the document says nothing of: the twin would answer 501 without a reason.', remedy: 'Bind it to a command, a read, a list or a safe operation, or list it with `unbound` and why.' },
    { code: 'TWIN-E002', severity: 'error', title: 'binding of an operation the description lacks', means: 'The document binds an operationId the description does not declare.', remedy: 'Use the operationId as the description writes it, or `<METHOD> <path>` for an operation without one.' },
    { code: 'TWIN-E003', severity: 'error', title: 'command the model does not handle', means: 'The command is not declared, no operation handles it, or several do and the binding names none.', remedy: 'Name a command an operation is declared `on`; when several handle it, state `operation` with the label of one.' },
    { code: 'TWIN-E004', severity: 'error', title: 'required argument without a source', means: 'A field of the command that is not optional is given by nothing: no source stated, and neither a path parameter, a member of the body nor a query parameter has its name.', remedy: 'State where it comes from under `arguments` (`path.x`, `body.x`, `query.x`, `mint`, `now`, a constant).' },
    { code: 'TWIN-E005', severity: 'error', title: 'source the route does not give', means: 'A source names a path or query parameter the operation does not declare, or is no source at all.', remedy: 'Use `path.<name>`, `query.<name>`, `header.<name>`, `body`, `body.<member>`, `mint`, `now`, `today`, or `{ "const": … }` for a text constant.' },
    { code: 'TWIN-E006', severity: 'error', title: 'name the model does not declare', means: 'An entity, a slot along a path, a resource or a safe operation is not in the model or the document.', remedy: 'Follow the model: Entity, then its fields, references and the members of its value types.' },
    { code: 'TWIN-E007', severity: 'error', title: 'required member of the response not written', means: 'The response schema requires a member the resource does not write.', remedy: 'Add the member to the resource, from the slot that holds it.' },
    { code: 'TWIN-E008', severity: 'error', title: 'kinds disagree', means: 'A value is of one kind in the model and of another in the description (a number where the schema says text, a list where it says an object).', remedy: 'Read another slot, or correct the schema; a value type of one member is written as that member.' },
    { code: 'TWIN-E009', severity: 'error', title: 'enum values disagree', means: 'The schema lists values the model\'s enum does not declare, or the enum declares values the schema does not list.', remedy: 'Declare the wire value on the member (`eur = "EUR"`), or align the lists.' },
    { code: 'TWIN-W001', severity: 'warning', title: 'argument the command does not declare', means: 'The binding states a source for a field the command does not have: the interpreter ignores it.', remedy: 'Remove it, or name the field as the command declares it.' },
    { code: 'TWIN-W002', severity: 'warning', title: 'member of the body nothing reads', means: 'The description\'s request body declares a member no argument is read from: the twin ignores what a caller sends there.', remedy: 'Read it under `arguments`, or leave it: the twin then does not model it.' },
    { code: 'TWIN-W003', severity: 'warning', title: 'status the operation does not declare', means: 'The document answers with a status the description does not list for the operation.', remedy: 'Declare the response in the description, or state another status.' },
];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const ANY: TypeInfo = { kind: 'unknown', name: 'unknown', raw: 'unknown' };

/** The JSON kinds a schema allows (`string`, `integer`, …), or none when it does not say. */
function kindsOf(schema: JsonSchema | undefined): string[] {
    if (!schema) return [];
    const t = schema.type;
    const list = Array.isArray(t) ? t.map(String) : typeof t === 'string' ? [t] : [];
    return list.filter(x => x !== 'null');
}

export function checkTwin(model: DomainModel | DomainIndex, openapi: unknown, twin: unknown): TwinFinding[] {
    const index = model instanceof DomainIndex ? model : new DomainIndex(model);
    const out: TwinFinding[] = [];
    let doc: TwinDocument;
    try {
        doc = parseTwin(twin);
    } catch (e) {
        if (e instanceof TwinFormatError) return e.problems.map(message => ({ code: 'TWIN-E000', severity: 'error' as const, message }));
        throw e;
    }
    const api: Api = readOpenApi(openapi);
    const contexts = [...index.classesOfContext.keys()];
    const context = doc.context ?? (contexts.length === 1 ? contexts[0] : undefined);
    const wire = new Wire(index, { ...doc, context });
    const severityOf = new Map(TWIN_CODES.map(c => [c.code, c.severity]));
    const add = (code: string, message: string, operation?: string, at?: string): void => {
        out.push({ code, severity: severityOf.get(code) ?? 'error', ...(operation ? { operation } : {}), ...(at ? { at } : {}), message });
    };

    /** The JSON kinds a value of a model type is written as. */
    const wireKinds = (t: TypeInfo): string[] => {
        switch (t.kind) {
            case 'primitive':
                if (['int', 'long'].includes(t.name)) return ['integer', 'number'];
                if (['decimal', 'double', 'float', 'number'].includes(t.name)) return ['number'];
                if (t.name === 'boolean') return ['boolean'];
                return ['string'];
            case 'enum': {
                const declared = (index.enums.get(t.name)?.values ?? []).map(v => v.value).filter(v => v !== undefined);
                return declared.length && declared.every(v => typeof v === 'number') ? ['integer', 'number'] : ['string'];
            }
            case 'value': {
                const fields = index.values.get(t.name)?.fields ?? [];
                return fields.length === 1 ? wireKinds(index.typeOf(fields[0].type)) : ['object'];
            }
            case 'entity': {
                const c = wire.entity(t.name);
                return c?.identity ? [...wireKinds(index.typeOf(c.identity.type)), 'object'] : ['object'];
            }
            case 'collection':
                return ['array'];
            case 'map':
                return ['object'];
            default:
                return [];
        }
    };
    const enumOf = (t: TypeInfo): TypeInfo | undefined => {
        if (t.kind === 'enum') return t;
        if (t.kind === 'collection' && t.element) return enumOf(t.element);
        if (t.kind === 'value') {
            const fields = index.values.get(t.name)?.fields ?? [];
            return fields.length === 1 ? enumOf(index.typeOf(fields[0].type)) : undefined;
        }
        return undefined;
    };
    /** A model type against the schema of the place it is written at or read from. */
    const agree = (t: TypeInfo, schema: JsonSchema | undefined, what: string, operation: string, at: string): void => {
        const s = api.resolve(schema);
        if (!s) return;
        const want = kindsOf(s);
        const have = wireKinds(t);
        if (want.length && have.length && !have.some(k => want.includes(k) || (k === 'integer' && want.includes('number')))) add('TWIN-E008', `${what} is ${have[0] === 'array' ? 'a list' : `of kind ${have[0]}`} in the model (${t.raw}) and ${want.join(' or ')} in the description`, operation, at);
        const items = t.kind === 'collection' && want.includes('array') ? api.resolve(s.items as JsonSchema | undefined) : undefined;
        const listed = (Array.isArray(s.enum) ? s.enum : Array.isArray(items?.enum) ? (items!.enum as unknown[]) : undefined)?.filter(v => v !== null).map(String);
        const e = enumOf(t);
        if (listed && e) {
            const declared = (index.enums.get(e.name)?.values ?? []).map(v => String(v.value ?? v.name));
            const missing = listed.filter(v => !declared.includes(v));
            const extra = declared.filter(v => !listed.includes(v));
            if (missing.length || extra.length) add('TWIN-E009', `${what}: ${missing.length ? `the description lists ${missing.join(', ')}, which ${e.name} does not declare` : ''}${missing.length && extra.length ? '; ' : ''}${extra.length ? `${e.name} declares ${extra.join(', ')}, which the description does not list` : ''}`, operation, at);
        }
    };

    // ---- sources --------------------------------------------------------------------------------------------------------
    const SOURCE = /^(path|query|header|body)(\.|$)|^(mint|now|today)$/;
    const bodyAt = (operation: ApiOperation, members: string[]): JsonSchema | undefined => {
        let s = api.resolve(operation.body);
        for (const m of members) s = s && isObj(s.properties) ? api.resolve((s.properties as Obj)[m] as JsonSchema | undefined) : undefined;
        return s;
    };
    /** Checks a source; returns the members of the body it reads at the first level. */
    const checkSource = (src: TwinSource | undefined, type: TypeInfo, operation: ApiOperation, at: string, read: Set<string>): void => {
        if (src === undefined || src === null || typeof src === 'number' || typeof src === 'boolean') return;
        if (typeof src === 'string') {
            if (!SOURCE.test(src)) return add('TWIN-E005', `"${src}" is no source: path.<name>, query.<name>, header.<name>, body, body.<member>, mint, now, today, or { "const": "${src}" } for the text itself`, operation.id, at);
            const [head, ...rest] = src.split('.');
            if (head === 'path' && !operation.parameters.some(p => p.in === 'path' && p.name === rest.join('.'))) add('TWIN-E005', `${operation.method} ${operation.path} has no path parameter ${rest.join('.') || '(unnamed)'}`, operation.id, at);
            if (head === 'query' && !operation.parameters.some(p => p.in === 'query' && p.name === rest.join('.'))) add('TWIN-E005', `${operation.id} declares no query parameter ${rest.join('.') || '(unnamed)'}`, operation.id, at);
            if (head === 'query') agree(type.kind === 'collection' && type.element ? type.element : type, queryKindFree(operation.parameters.find(p => p.in === 'query' && p.name === rest.join('.'))?.schema), `${src}`, operation.id, at);
            if (head === 'body') {
                if (rest.length) read.add(rest[0]);
                else for (const k of Object.keys((api.resolve(operation.body)?.properties as Obj | undefined) ?? {})) read.add(k);
                agree(type, bodyAt(operation, rest), src, operation.id, at);
            }
            return;
        }
        if (Array.isArray(src)) return src.forEach((x, i) => checkSource(x, type.kind === 'collection' && type.element ? type.element : type, operation, `${at}[${i}]`, read));
        if ('const' in src && Object.keys(src).length === 1) return;
        if ('first' in src && Object.keys(src).length === 1 && Array.isArray(src.first)) return (src.first as TwinSource[]).forEach((x, i) => checkSource(x, type, operation, `${at}.first[${i}]`, read));
        const fields = type.kind === 'value' ? (index.values.get(type.name)?.fields ?? []) : [];
        for (const [k, v] of Object.entries(src as Record<string, TwinSource>)) {
            const f = fields.find(x => x.name === k);
            if (type.kind === 'value' && !f) add('TWIN-E006', `${type.name} has no member ${k}`, operation.id, `${at}.${k}`);
            checkSource(v, f ? index.typeOf(f.type) : ANY, operation, `${at}.${k}`, read);
        }
    };
    /** A query parameter is a text on the wire whatever its schema says: only its enum is compared. */
    const queryKindFree = (schema: JsonSchema | undefined): JsonSchema | undefined => (schema ? { ...(Array.isArray(schema.enum) ? { enum: schema.enum } : {}) } : undefined);

    // ---- resources and views ------------------------------------------------------------------------------------------------
    const resourceEntity = (name: string): string => doc.resources?.[name]?.of ?? name;
    const checkMembers = (members: Record<string, TwinMember>, type: TypeInfo, at: string): void => {
        for (const [name, m] of Object.entries(members)) {
            const here = `${at}.${name}`;
            if (typeof m === 'string') {
                if (!wire.typeOfPath(type, m)) add('TWIN-E006', `${type.name} has no ${m}`, undefined, here);
                continue;
            }
            if ('const' in m) continue;
            let t: TypeInfo | undefined = type;
            if (m.from !== undefined) {
                t = wire.typeOfPath(type, m.from);
                if (!t) add('TWIN-E006', `${type.name} has no ${m.from}`, undefined, here);
            }
            if (m.as !== undefined && !doc.resources?.[m.as]) add('TWIN-E006', `no resource is named ${m.as}`, undefined, here);
            if (m.members && t) checkMembers(m.members, t.kind === 'collection' && t.element ? t.element : t, `${here}.members`);
        }
    };
    for (const [name, r] of Object.entries(doc.resources ?? {})) {
        const entity = r.of ?? name;
        if (!wire.entity(entity)) {
            add('TWIN-E006', `${entity} is no entity of the model`, undefined, `resources.${name}`);
            continue;
        }
        checkMembers(r.members, { kind: 'entity', name: entity, raw: entity }, `resources.${name}.members`);
    }

    /** What a member of a resource is written from: its model type, when the path is one. */
    const memberType = (type: TypeInfo, m: TwinMember): TypeInfo | undefined => {
        if (typeof m === 'string') return wire.typeOfPath(type, m);
        if ('const' in m) return undefined;
        const t = m.from !== undefined ? wire.typeOfPath(type, m.from) : type;
        if (!t) return undefined;
        if (m.members || m.as) return t.kind === 'collection' ? t : { kind: 'map', name: 'object', raw: 'object' };
        return t;
    };
    /** The members an entity is written with, and the model type of each (`undefined`: a constant, or not known). */
    const written = (entity: string, as?: string): Map<string, TypeInfo | undefined> | undefined => {
        const c = wire.entity(entity);
        if (!c) return undefined;
        const type: TypeInfo = { kind: 'entity', name: entity, raw: entity };
        const r = wire.resourceOf(entity, as);
        const members = new Map<string, TypeInfo | undefined>();
        if (r) for (const [k, m] of Object.entries(r.members)) members.set(k, memberType(type, m));
        else {
            if (c.identity) members.set(c.identity.name, index.typeOf(c.identity.type));
            for (const f of c.fields ?? []) members.set(f.name, index.typeOf(f.type));
            for (const ref of c.references ?? []) members.set(ref.name, wire.slotType(c, ref.name));
        }
        return members;
    };
    /** The schema of a success body, inside the envelope. */
    const bodySchema = (operation: ApiOperation, status: number): JsonSchema | undefined => {
        const s = api.resolve(operation.responses[String(status)]?.schema);
        if (!s || !doc.envelope) return s;
        return isObj(s.properties) ? api.resolve((s.properties as Obj)[doc.envelope] as JsonSchema | undefined) : undefined;
    };
    const checkBody = (entity: string, as: string | undefined, many: boolean, operation: ApiOperation, status: number, at: string): void => {
        let s = bodySchema(operation, status);
        if (!s) return;
        const kinds = kindsOf(s);
        if (kinds.length && many !== kinds.includes('array') && (many || !kinds.includes('object') || kinds.includes('array'))) {
            add('TWIN-E008', `${operation.id} answers ${many ? 'a list' : 'one instance'} and the description says ${kinds.join(' or ')}`, operation.id, at);
            return;
        }
        if (many) s = api.resolve(s.items as JsonSchema | undefined);
        const members = written(entity, as);
        if (!s || !members) return;
        const props = isObj(s.properties) ? (s.properties as Obj) : {};
        for (const need of Array.isArray(s.required) ? s.required.map(String) : []) if (!members.has(need)) add('TWIN-E007', `the response of ${operation.id} requires ${need}, which ${as ?? entity} does not write`, operation.id, at);
        for (const [name, t] of members) if (t && props[name]) agree(t, props[name] as JsonSchema, `${as ?? entity}.${name}`, operation.id, at);
    };

    const checkView = (v: TwinView, operation: ApiOperation, status: number, at: string, read: Set<string>): void => {
        if ('read' in v) {
            const c = wire.entity(v.read);
            if (!c) return add('TWIN-E006', `${v.read} is no entity of the model`, operation.id, `${at}.read`);
            if (v.as !== undefined && !doc.resources?.[v.as]) add('TWIN-E006', `no resource is named ${v.as}`, operation.id, `${at}.as`);
            if (v.id === undefined) add('TWIN-E004', `${operation.id} reads a ${v.read} and says under \`id\` nothing of which`, operation.id, `${at}.id`);
            checkSource(v.id, c.identity ? index.typeOf(c.identity.type) : ANY, operation, `${at}.id`, read);
            checkBody(v.read, v.as, false, operation, status, at);
            return;
        }
        if ('list' in v) {
            const [entity, slot] = v.list.split('.');
            const c = wire.entity(entity);
            if (!c) return add('TWIN-E006', `${entity} is no entity of the model`, operation.id, `${at}.list`);
            let element = entity;
            if (slot !== undefined) {
                if (!wire.hasSlot(c, slot)) return add('TWIN-E006', `${entity} has no ${slot}`, operation.id, `${at}.list`);
                const t = wire.slotType(c, slot);
                const one = t.kind === 'collection' && t.element ? t.element : t;
                if (t.kind !== 'collection' || one.kind !== 'entity') return add('TWIN-E006', `${entity}.${slot} holds no list of instances`, operation.id, `${at}.list`);
                element = one.name;
                if (v.id === undefined) add('TWIN-E004', `${operation.id} lists ${v.list} and says under \`id\` nothing of which ${entity}`, operation.id, `${at}.id`);
                checkSource(v.id, c.identity ? index.typeOf(c.identity.type) : ANY, operation, `${at}.id`, read);
            }
            const type: TypeInfo = { kind: 'entity', name: element, raw: element };
            for (const [path, src] of Object.entries(v.where ?? {})) {
                const t = wire.typeOfPath(type, path);
                if (!t) add('TWIN-E006', `${element} has no ${path}`, operation.id, `${at}.where.${path}`);
                checkSource(src, t ?? ANY, operation, `${at}.where.${path}`, read);
            }
            for (const o of v.orderBy === undefined ? [] : Array.isArray(v.orderBy) ? v.orderBy : [v.orderBy]) if (!wire.typeOfPath(type, o.replace(/^-/, ''))) add('TWIN-E006', `${element} has no ${o.replace(/^-/, '')}`, operation.id, `${at}.orderBy`);
            checkSource(v.limit, ANY, operation, `${at}.limit`, read);
            checkSource(v.offset, ANY, operation, `${at}.offset`, read);
            if (v.as !== undefined && !doc.resources?.[v.as]) add('TWIN-E006', `no resource is named ${v.as}`, operation.id, `${at}.as`);
            else if (v.as !== undefined && resourceEntity(v.as) !== element) add('TWIN-E006', `${v.as} writes ${resourceEntity(v.as)}, not ${element}`, operation.id, `${at}.as`);
            checkBody(element, v.as, true, operation, status, at);
            return;
        }
        if ('created' in v) {
            if (!wire.entity(v.created)) add('TWIN-E006', `${v.created} is no entity of the model`, operation.id, `${at}.created`);
            else checkBody(v.created, v.as, false, operation, status, at);
            return;
        }
        const dot = v.evaluate.lastIndexOf('.');
        const owner = index.services.get(v.evaluate.slice(0, dot)) ?? index.rowSource(v.evaluate.slice(0, dot));
        if (!owner?.operations?.some(o => o.name === v.evaluate.slice(dot + 1))) add('TWIN-E006', `${v.evaluate} is no operation of the model`, operation.id, `${at}.evaluate`);
        for (const [k, src] of Object.entries(v.arguments ?? {})) checkSource(src, ANY, operation, `${at}.arguments.${k}`, read);
    };

    const checkCommand = (b: TwinCommandBinding, operation: ApiOperation, at: string): void => {
        const cmd = index.commands.get(b.command);
        const handlers = cmd ? handlersOf(index, b.command) : [];
        if (!cmd) return add('TWIN-E003', `${b.command} is no command of the model`, operation.id, `${at}.command`);
        if (!handlers.length) return add('TWIN-E003', `no operation handles ${b.command}`, operation.id, `${at}.command`);
        if (handlers.length > 1 && !b.operation) add('TWIN-E003', `${handlers.length} operations handle ${b.command}: state \`operation\` with one of ${handlers.map(h => `"${h.op.name}"`).join(', ')}`, operation.id, `${at}.operation`);
        if (b.operation && !handlers.some(h => h.op.name === b.operation)) add('TWIN-E003', `"${b.operation}" does not handle ${b.command}`, operation.id, `${at}.operation`);
        const read = new Set<string>();
        const body = api.resolve(operation.body);
        const props = isObj(body?.properties) ? (body!.properties as Obj) : undefined;
        const fields = [...(cmd.fields ?? []).map(f => ({ name: f.name, type: f.type, optional: index.constraintsOf(f).optional === true || f.optional === true }))];
        if (cmd.identity && !fields.some(f => f.name === cmd.identity!.name)) fields.push({ name: cmd.identity.name, type: cmd.identity.type, optional: true });
        for (const name of Object.keys(b.arguments ?? {})) if (!fields.some(f => f.name === name)) add('TWIN-W001', `${b.command} has no field ${name}`, operation.id, `${at}.arguments.${name}`);
        for (const f of fields) {
            const type = index.typeOf(f.type);
            const stated = b.arguments?.[f.name];
            if (stated !== undefined) {
                checkSource(stated, type, operation, `${at}.arguments.${f.name}`, read);
                continue;
            }
            // under its own name: a path parameter, a member of the body, a query parameter
            if (operation.parameters.some(p => p.in === 'path' && p.name === f.name)) continue;
            if (props && f.name in props) {
                read.add(f.name);
                agree(type, props[f.name] as JsonSchema, `body.${f.name}`, operation.id, `${at}.arguments.${f.name}`);
                continue;
            }
            if (!props && body && kindsOf(body).includes('object')) continue;
            if (operation.parameters.some(p => p.in === 'query' && p.name === f.name)) continue;
            if (cmd.identity?.name === f.name) continue;
            if (!f.optional) add('TWIN-E004', `${b.command}.${f.name} is required and ${operation.method} ${operation.path} gives nothing of that name`, operation.id, `${at}.arguments.${f.name}`);
        }
        for (const k of Object.keys(props ?? {})) if (!read.has(k)) add('TWIN-W002', `the body of ${operation.id} declares ${k}, which no argument of ${b.command} reads`, operation.id, `${at}.arguments`);
        const status = b.status ?? successStatus(operation);
        const declared = new Set(Object.keys(operation.responses));
        const undeclared = (s: number | undefined) => s !== undefined && declared.size > 0 && !declared.has(String(s)) && !declared.has('default') && !declared.has(`${String(s)[0]}XX`);
        if (undeclared(b.status)) add('TWIN-W003', `${operation.id} declares no response ${b.status}`, operation.id, `${at}.status`);
        for (const [name, r] of Object.entries(b.refusals ?? {})) if (undeclared(r.status)) add('TWIN-W003', `${operation.id} declares no response ${r.status}`, operation.id, `${at}.refusals.${name}.status`);
        if (b.returns) checkView(b.returns, operation, status, `${at}.returns`, read);
        else if (b.returns === undefined && status !== 204) {
            // the instance the step is about: the handler's owner, when it is an entity
            const owners = [...new Set(handlers.filter(h => !b.operation || h.op.name === b.operation).map(h => h.owner.name))];
            if (owners.length === 1 && wire.entity(owners[0])) checkBody(owners[0], undefined, false, operation, status, at);
        }
    };

    // ---- the operations --------------------------------------------------------------------------------------------------
    const known = new Map(api.operations.map(o => [o.id, o]));
    for (const id of Object.keys(doc.operations)) if (!known.has(id)) add('TWIN-E002', `the description declares no operation ${id}`, id, `operations.${id}`);
    for (const operation of api.operations) {
        const b = doc.operations[operation.id];
        const at = `operations.${operation.id}`;
        if (!b) {
            add('TWIN-E001', `${operation.method} ${operation.path} (${operation.id}) is neither bound nor listed as unbound`, operation.id, at);
            continue;
        }
        if (isUnbound(b)) continue;
        if (isCommandBinding(b)) checkCommand(b, operation, at);
        else checkView(b, operation, successStatus(operation), at, new Set());
    }
    for (const [kind, r] of Object.entries(doc.errors?.kinds ?? {})) if (!(kind in DEFAULT_STATUS) && r) add('TWIN-E006', `${kind} is no kind of rejection: ${Object.keys(DEFAULT_STATUS).join(', ')}`, undefined, `errors.kinds.${kind}`);
    return out;
}

/** What a twin document binds, counted: for the command line and a reader of the report. */
export function summarizeTwin(openapi: unknown, twin: unknown): { operations: number; commands: number; reads: number; lists: number; evaluations: number; unbound: number; missing: number } {
    const api = readOpenApi(openapi);
    const doc = parseTwin(twin);
    const count = { operations: api.operations.length, commands: 0, reads: 0, lists: 0, evaluations: 0, unbound: 0, missing: 0 };
    for (const o of api.operations) {
        const b = doc.operations[o.id];
        if (!b) count.missing++;
        else if (isUnbound(b)) count.unbound++;
        else if (isCommandBinding(b)) count.commands++;
        else if ('read' in b) count.reads++;
        else if ('list' in b) count.lists++;
        else count.evaluations++;
    }
    return count;
}

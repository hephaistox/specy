/**
 * `bindTwin(model, openapi)`: a first twin document, from the names alone. An operation whose id reads as a command
 * (`register_client`, `RegisterClient`, the handler's label "Register a client") is bound to it; a `GET` on a path
 * ending with a parameter reads the entity its id or its path names; a `GET` on a collection lists it, filtered by
 * the query parameters that are slots; a `GET` under an instance lists the slot of that name. What the names do not
 * settle is listed as unbound, with what was looked for: a person, or a skill, completes the document.
 */
import { DomainIndex } from '../domain/index.js';
import type { ConstructModel, DomainModel } from '../domain/model.js';
import { handlersOf } from '../interpreter/model.js';
import { TWIN_SCHEMA_ID, type TwinBinding, type TwinDocument } from './document.js';
import { readOpenApi, type ApiOperation } from './openapi.js';
import { Wire } from './wire.js';

const STOP = new Set(['a', 'an', 'the', 'of', 'to', 'for', 'on', 'in', 's']);

/** The words of a name, lower case: `register_client`, `RegisterClient` and "Register a client" all give register, client. */
export function wordsOf(name: string): string[] {
    return name
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .split(/[^A-Za-z0-9]+/)
        .map(w => w.toLowerCase())
        .filter(w => w && !STOP.has(w));
}

const singular = (w: string): string => (w.endsWith('ies') ? `${w.slice(0, -3)}y` : /(ch|sh|x|z|ss)es$/.test(w) ? w.slice(0, -2) : w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
const key = (words: string[]): string => words.map(singular).join(' ');

export interface BindOptions {
    /** The path of the description, as the document will name it. */
    openapi?: string;
    /** The path of the model, as the document will name it. */
    model?: string;
    context?: string;
}

export function bindTwin(model: DomainModel | DomainIndex, openapi: unknown, options: BindOptions = {}): TwinDocument {
    const index = model instanceof DomainIndex ? model : new DomainIndex(model);
    const api = readOpenApi(openapi);
    const contexts = [...index.classesOfContext.keys()];
    const context = options.context ?? (contexts.length === 1 ? contexts[0] : undefined);
    const wire = new Wire(index, { context });
    const inContext = (c: ConstructModel) => context === undefined || index.contextOf(c) === undefined || index.contextOf(c) === context;

    // the commands, by the words of their name and of each handler's label
    const commands = new Map<string, Set<string>>();
    const say = (words: string[], command: string) => {
        const k = key(words);
        if (!commands.has(k)) commands.set(k, new Set());
        commands.get(k)!.add(command);
    };
    for (const [name, c] of index.commands) {
        if (!inContext(c) || !handlersOf(index, name).length) continue;
        say(wordsOf(name), name);
        for (const h of handlersOf(index, name)) say(wordsOf(h.op.name), name);
    }
    const entities = new Map<string, string>();
    for (const [name, c] of index.entities) if (inContext(c)) entities.set(key(wordsOf(name)), name);

    const VERBS = new Set(['get', 'read', 'fetch', 'find', 'show', 'list', 'search', 'all']);
    const operations: Record<string, TwinBinding> = {};
    const envelopes = new Map<string, number>();
    for (const op of api.operations) {
        for (const [status, r] of Object.entries(op.responses)) {
            const s = Number(status) >= 200 && Number(status) < 300 ? api.resolve(r.schema) : undefined;
            const required = Array.isArray(s?.required) ? s!.required.map(String) : [];
            const props = s?.properties && typeof s.properties === 'object' ? Object.keys(s.properties) : [];
            if (props.length === 1 && required.length === 1) envelopes.set(props[0], (envelopes.get(props[0]) ?? 0) + 1);
        }
        operations[op.id] = bindOne(op);
    }

    function bindOne(op: ApiOperation): TwinBinding {
        const words = wordsOf(op.id.includes(' ') ? op.summary ?? op.id : op.id);
        const last = op.segments.at(-1);
        const literals = op.segments.filter((s): s is string => typeof s === 'string');
        if (op.method !== 'GET' && op.method !== 'HEAD') {
            const hit = commands.get(key(words)) ?? (op.summary ? commands.get(key(wordsOf(op.summary))) : undefined);
            if (hit?.size === 1) return { command: [...hit][0] };
            if (hit && hit.size > 1) return { unbound: `several commands read as "${words.join(' ')}": ${[...hit].join(', ')}` };
            return { unbound: `no command of the model reads as "${words.join(' ')}"` };
        }
        // a read: the entity the id names, else the last collection of the path
        const named = entities.get(key(words.filter(w => !VERBS.has(w))));
        const params = op.segments.filter((s): s is { param: string } => typeof s !== 'string');
        if (last && typeof last !== 'string') {
            const entity = named ?? entities.get(key(wordsOf(literals.at(-1) ?? '')));
            if (entity && params.length === 1) return { read: entity, id: `path.${last.param}` };
            return { unbound: entity ? `${entity} is read under another instance: say which slot holds it` : `no entity of the model reads as "${words.filter(w => !VERBS.has(w)).join(' ')}"` };
        }
        if (params.length === 0) {
            const entity = named ?? entities.get(key(wordsOf(literals.at(-1) ?? '')));
            if (!entity) return { unbound: `no entity of the model reads as "${words.filter(w => !VERBS.has(w)).join(' ')}"` };
            const c = wire.entity(entity)!;
            const where: Record<string, string> = {};
            for (const p of op.parameters) if (p.in === 'query' && wire.hasSlot(c, p.name)) where[p.name] = `query.${p.name}`;
            return { list: entity, ...(Object.keys(where).length ? { where } : {}) };
        }
        // a collection under an instance: the slot of the path's last name, in the entity the path starts with
        const owner = entities.get(key(wordsOf(literals[0] ?? '')));
        const c = owner ? wire.entity(owner) : undefined;
        const want = key(wordsOf(typeof last === 'string' ? last : ''));
        const slot = c ? [...(c.references ?? []).map(r => r.name), ...(c.fields ?? []).map(f => f.name)].find(s => key(wordsOf(s)) === want) : undefined;
        if (owner && slot && params.length === 1) return { list: `${owner}.${slot}`, id: `path.${params[0].param}` };
        return { unbound: owner ? `${owner} has no slot that reads as "${typeof last === 'string' ? last : ''}"` : `no entity of the model reads as "${literals[0] ?? ''}"` };
    }

    const envelope = [...envelopes].sort((a, b) => b[1] - a[1])[0];
    const successes = api.operations.reduce((n, o) => n + Object.keys(o.responses).filter(s => Number(s) >= 200 && Number(s) < 300 && o.responses[s].schema).length, 0);
    return {
        $schema: TWIN_SCHEMA_ID,
        ...(options.openapi ? { openapi: options.openapi } : {}),
        ...(options.model ? { model: options.model } : {}),
        ...(options.context ? { context: options.context } : {}),
        ...(envelope && envelope[1] * 2 > successes ? { envelope: envelope[0] } : {}),
        operations,
    };
}

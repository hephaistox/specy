/**
 * The twin document: what each operation of an OpenAPI description is bound to in a model, how an instance is
 * written on the wire where the model's own shape is not the API's, and how a refusal is answered. JSON or YAML;
 * its schema is schema/twin.schema.json.
 */

export const TWIN_SCHEMA_ID = 'https://specy.ai/schemas/twin/1.json';

/**
 * Where a value comes from in a request. A text names a place: `path.<name>`, `query.<name>`, `header.<name>`,
 * `body` or `body.<member>…`, `mint` (a value of the argument's type drawn from the session's seeded source), `now`
 * (the twin's clock), `today` (its date). Any other JSON scalar is that constant; a text constant is written
 * `{ "const": "…" }`; `{ "first": [a, b] }` is the first of its sources the request gives. Any other object composes
 * a value member by member, a list element by element.
 */
export type TwinSource = string | number | boolean | null | { const: unknown } | { first: TwinSource[] } | TwinSource[] | { [member: string]: TwinSource };

/**
 * A member of a resource: a path from the instance (`slug`, `registrationNumber.kind`, `program.title` through a
 * reference, `trainerAssignments.trainerSlug` through a list), or an object: `from` a path and `as` the resource its
 * instances are written with, or `members` written from what `from` gives (each element of a list), or `const`.
 */
export type TwinMember = string | { from?: string; as?: string; members?: Record<string, TwinMember>; const?: unknown };

export interface TwinResource {
    /** The entity the resource writes; left out, the entity of the resource's own name. */
    of?: string;
    members: Record<string, TwinMember>;
}

/** What a request reads: one instance, a list, what a command created, a safe operation evaluated. */
export type TwinView =
    | { read: string; id: TwinSource; as?: string }
    | {
          /** An entity (every instance of it), or `Entity.slot` with `id`: the children an instance holds there. */
          list: string;
          id?: TwinSource;
          /** Instance paths and what each must equal; a source the request does not give filters nothing. */
          where?: Record<string, TwinSource>;
          /** Instance paths, in order; `-path` descending. Left out: the order the instances were created in. */
          orderBy?: string | string[];
          limit?: TwinSource;
          offset?: TwinSource;
          as?: string;
      }
    | { created: string; as?: string }
    | { evaluate: string; arguments?: Record<string, TwinSource> };

export interface TwinRefusal {
    status?: number;
    code?: string;
    message?: string;
}

export interface TwinCommandBinding {
    command: string;
    /** The handler's label or name, when several operations handle the command. */
    operation?: string;
    /** The arguments the request does not give under their own name (looked up in the path, the body, the query). */
    arguments?: Record<string, TwinSource>;
    /** The status of an accepted step; left out, the first success the description declares. */
    status?: number;
    /** What an accepted step answers with; left out, the instance the step is about. `null`: no body. */
    returns?: TwinView | null;
    /** The `Location` header of an accepted step: a template over the members of the body (`/clients/{id}`) and the path's parameters (`{path.id}`), under the base path. */
    location?: string;
    /**
     * How a refusal of this operation is answered, by the precondition's or the invariant's name, else by the
     * rejection's kind (`not-in-state`, `not-found`). A success status answers as an accepted step does: the
     * application treats that refusal as nothing to do.
     */
    refusals?: Record<string, TwinRefusal>;
}

export interface TwinUnbound {
    /** Why the twin does not answer this operation; it answers 501 and says so. */
    unbound: string;
}

export type TwinBinding = TwinCommandBinding | TwinView | TwinUnbound;

export interface TwinErrors {
    /** The body of a refusal: a JSON template, `{code}`, `{message}`, `{kind}`, `{status}` replaced in its texts. */
    body?: unknown;
    /**
     * A regular expression read on the reason the model gives: its first group is the code, and the message is the
     * reason without what it matched (`\(([A-Z][A-Z0-9_]*)\)\s*$` for a reason ending in `(CLIENT_NOT_FOUND)`).
     */
    code?: string;
    /** For each kind of rejection, the status and the code when the reason carries none (`{ENTITY}`, `{RULE}` replaced). */
    kinds?: Record<string, TwinRefusal>;
    /** A status by the code: the first entry whose regular expression the code matches. */
    statuses?: { code: string; status: number }[];
    /** A refusal by the precondition's or the invariant's name, for every operation. */
    refusals?: Record<string, TwinRefusal>;
}

export interface TwinDocument {
    $schema?: string;
    /** The OpenAPI description, relative to this document (the command line reads it; a library caller gives it). */
    openapi?: string;
    /** The model's file, relative to this document. */
    model?: string;
    /** The bounded context the bindings name their classes in, when the model has several. */
    context?: string;
    /** The path the routes are under; left out, the path of the description's first server. */
    base?: string;
    /** A success body is written under this member (`data`); left out, the body is the resource itself. */
    envelope?: string;
    errors?: TwinErrors;
    resources?: Record<string, TwinResource>;
    /** By `operationId` (else `<METHOD> <path>`). */
    operations: Record<string, TwinBinding>;
}

export const isCommandBinding = (b: TwinBinding | undefined): b is TwinCommandBinding => !!b && typeof (b as TwinCommandBinding).command === 'string';
export const isUnbound = (b: TwinBinding | undefined): b is TwinUnbound => !!b && typeof (b as TwinUnbound).unbound === 'string';
export const isView = (b: unknown): b is TwinView => !!b && typeof b === 'object' && ['read', 'list', 'created', 'evaluate'].some(k => typeof (b as Record<string, unknown>)[k] === 'string');

/** The status a rejection of each kind answers with, when the document says nothing (ROADMAP, M14). */
export const DEFAULT_STATUS: Record<string, number> = {
    'not-found': 404,
    malformed: 400,
    precondition: 409,
    'transition-precondition': 409,
    'not-in-state': 409,
    invariant: 409,
    constraint: 409,
    'no-target': 404,
    'stub-error': 502,
    'service-failure': 502,
};

export const DEFAULT_ERROR_BODY = { error: { code: '{code}', message: '{message}' } };

export class TwinFormatError extends Error {
    constructor(readonly problems: string[]) {
        super(`not a twin document: ${problems.join('; ')}`);
        this.name = 'TwinFormatError';
    }
}

/** A twin document as read from JSON or YAML: its shape checked, nothing against a model or a description yet. */
export function parseTwin(raw: unknown): TwinDocument {
    const problems: string[] = [];
    const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
    if (!isObj(raw)) throw new TwinFormatError(['the document is not an object']);
    if (!isObj(raw.operations)) problems.push('`operations` is missing: an object keyed by operationId');
    for (const key of ['openapi', 'model', 'context', 'base', 'envelope'] as const) if (raw[key] !== undefined && typeof raw[key] !== 'string') problems.push(`\`${key}\` is not a text`);
    for (const [id, b] of Object.entries(isObj(raw.operations) ? raw.operations : {})) {
        if (!isObj(b)) {
            problems.push(`operations.${id} is not an object`);
            continue;
        }
        const kinds = ['command', 'read', 'list', 'evaluate', 'unbound'].filter(k => b[k] !== undefined);
        if (kinds.length !== 1) problems.push(`operations.${id} states ${kinds.length ? kinds.join(' and ') : 'none of command, read, list, evaluate, unbound'}: exactly one is expected`);
        else if (typeof b[kinds[0]] !== 'string') problems.push(`operations.${id}.${kinds[0]} is not a text`);
        if (b.returns !== undefined && b.returns !== null && !isView(b.returns)) problems.push(`operations.${id}.returns is none of read, list, created, evaluate`);
    }
    for (const [name, r] of Object.entries(isObj(raw.resources) ? raw.resources : {})) {
        if (!isObj(r) || !isObj(r.members)) problems.push(`resources.${name} has no \`members\``);
    }
    if (raw.resources !== undefined && !isObj(raw.resources)) problems.push('`resources` is not an object');
    if (raw.errors !== undefined && !isObj(raw.errors)) problems.push('`errors` is not an object');
    for (const key of ['code'] as const) {
        const v = isObj(raw.errors) ? raw.errors[key] : undefined;
        if (v === undefined) continue;
        try {
            new RegExp(String(v));
        } catch (e) {
            problems.push(`errors.${key} is not a regular expression: ${(e as Error).message}`);
        }
    }
    for (const s of (isObj(raw.errors) && Array.isArray(raw.errors.statuses) ? raw.errors.statuses : []) as unknown[]) {
        try {
            new RegExp(String((s as { code?: unknown })?.code));
        } catch (e) {
            problems.push(`errors.statuses: ${(e as Error).message}`);
        }
    }
    if (problems.length) throw new TwinFormatError(problems);
    return raw as unknown as TwinDocument;
}

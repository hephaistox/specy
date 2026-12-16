/**
 * What a twin reads of an OpenAPI 3 description: its operations (method, path template, parameters, request body,
 * declared responses) and the path its server is mounted at. Local references (`#/…`) are followed; a description
 * split over several files is given whole. Nothing here validates the description: a member it does not hold is
 * simply not read.
 */

export type JsonSchema = Record<string, unknown>;

export interface ApiParameter {
    name: string;
    in: 'path' | 'query' | 'header' | 'cookie';
    required: boolean;
    schema?: JsonSchema;
}

export interface ApiOperation {
    /** The `operationId`, else `<METHOD> <path>`. */
    id: string;
    method: string;
    /** The path template as the description writes it (`/sessions/{id}`). */
    path: string;
    segments: (string | { param: string })[];
    parameters: ApiParameter[];
    /** The schema of the JSON request body, when the operation declares one. */
    body?: JsonSchema;
    bodyRequired: boolean;
    /** The declared responses, by status (`200`, `default`): the JSON schema and the header names of each. */
    responses: Record<string, { schema?: JsonSchema; headers: string[] }>;
    summary?: string;
}

export interface Api {
    title?: string;
    /** The path of the first server's URL (`/api/v1`), without a trailing slash; empty when it has none. */
    base: string;
    operations: ApiOperation[];
    /** A schema with its local references followed, one level: the object a `$ref` names. */
    resolve(schema: JsonSchema | undefined): JsonSchema | undefined;
}

const METHODS = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options'];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** The path a server URL mounts the API at: `https://host/api/v1` and `/api/v1/` both give `/api/v1`. */
export function basePathOf(url: string | undefined): string {
    if (!url) return '';
    let path = url;
    const scheme = /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i.exec(url);
    if (scheme) path = url.slice(scheme[0].length);
    path = path.replace(/[?#].*$/, '').replace(/\/+$/, '');
    return path && !path.startsWith('/') ? `/${path}` : path;
}

export function readOpenApi(document: unknown): Api {
    const doc = isObj(document) ? document : {};
    const follow = (v: unknown, depth = 0): unknown => {
        if (!isObj(v) || typeof v.$ref !== 'string' || depth > 16) return v;
        if (!v.$ref.startsWith('#/')) return v;
        let at: unknown = doc;
        for (const seg of v.$ref.slice(2).split('/')) at = isObj(at) ? at[seg.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined;
        return follow(at, depth + 1);
    };
    const jsonSchema = (content: unknown): JsonSchema | undefined => {
        if (!isObj(content)) return undefined;
        const key = Object.keys(content).find(k => /^application\/([a-z0-9.+-]*\+)?json\b/i.test(k));
        const media = key ? content[key] : undefined;
        const schema = isObj(media) ? follow(media.schema) : undefined;
        return isObj(schema) ? schema : undefined;
    };
    const parametersOf = (list: unknown): ApiParameter[] =>
        (Array.isArray(list) ? list : []).map(follow).filter(isObj).map(p => ({
            name: String(p.name),
            in: p.in as ApiParameter['in'],
            required: p.required === true || p.in === 'path',
            ...(isObj(follow(p.schema)) ? { schema: follow(p.schema) as JsonSchema } : {}),
        }));
    const operations: ApiOperation[] = [];
    const paths = isObj(doc.paths) ? doc.paths : {};
    for (const [path, rawItem] of Object.entries(paths)) {
        const item = follow(rawItem);
        if (!isObj(item)) continue;
        const shared = parametersOf(item.parameters);
        for (const method of METHODS) {
            const op = item[method];
            if (!isObj(op)) continue;
            const own = parametersOf(op.parameters);
            const parameters = [...shared.filter(s => !own.some(o => o.name === s.name && o.in === s.in)), ...own];
            const body = follow(op.requestBody);
            const responses: ApiOperation['responses'] = {};
            for (const [status, rawResponse] of Object.entries(isObj(op.responses) ? op.responses : {})) {
                const response = follow(rawResponse);
                if (!isObj(response)) continue;
                const schema = jsonSchema(response.content);
                responses[status] = { ...(schema ? { schema } : {}), headers: Object.keys(isObj(response.headers) ? response.headers : {}) };
            }
            const schema = isObj(body) ? jsonSchema(body.content) : undefined;
            operations.push({
                id: typeof op.operationId === 'string' && op.operationId ? op.operationId : `${method.toUpperCase()} ${path}`,
                method: method.toUpperCase(),
                path,
                segments: path.split('/').filter(Boolean).map(s => (/^\{.+\}$/.test(s) ? { param: s.slice(1, -1) } : s)),
                parameters,
                ...(schema ? { body: schema } : {}),
                bodyRequired: isObj(body) && body.required === true,
                responses,
                ...(typeof op.summary === 'string' ? { summary: op.summary } : {}),
            });
        }
    }
    const servers = Array.isArray(doc.servers) ? doc.servers : [];
    const info = isObj(doc.info) ? doc.info : {};
    return {
        ...(typeof info.title === 'string' ? { title: info.title } : {}),
        base: basePathOf(isObj(servers[0]) ? String(servers[0].url ?? '') : undefined),
        operations,
        resolve: schema => {
            const s = follow(schema);
            return isObj(s) ? s : undefined;
        },
    };
}

export interface RouteMatch {
    operation: ApiOperation;
    params: Record<string, string>;
}

/**
 * The operation a request names: the path under the base, segment by segment, a literal segment before a parameter
 * (`/learners/import` before `/learners/{slug}`). `allowed` lists the methods of a path that exists under another one.
 */
export function matchRoute(operations: readonly ApiOperation[], method: string, path: string): RouteMatch | { allowed: string[] } | undefined {
    const parts = path.split('/').filter(Boolean).map(s => {
        try {
            return decodeURIComponent(s);
        } catch {
            return s;
        }
    });
    let best: (RouteMatch & { literals: number }) | undefined;
    const allowed = new Set<string>();
    for (const operation of operations) {
        if (operation.segments.length !== parts.length) continue;
        const params: Record<string, string> = {};
        let literals = 0;
        let fits = true;
        for (let i = 0; i < parts.length && fits; i++) {
            const seg = operation.segments[i];
            if (typeof seg === 'string') {
                fits = seg === parts[i];
                literals++;
            } else params[seg.param] = parts[i];
        }
        if (!fits) continue;
        allowed.add(operation.method);
        if (operation.method !== method.toUpperCase()) continue;
        if (!best || literals > best.literals) best = { operation, params, literals };
    }
    if (best) return { operation: best.operation, params: best.params };
    return allowed.size ? { allowed: [...allowed].sort() } : undefined;
}

/** The first success status an operation declares (`201` before `200` only when it is the one declared), else 200. */
export function successStatus(operation: ApiOperation): number {
    const declared = Object.keys(operation.responses).map(Number).filter(n => n >= 200 && n < 300).sort((a, b) => a - b);
    return declared[0] ?? 200;
}

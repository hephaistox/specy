/**
 * The twin on Node: its files read (the twin document, the description it names), a store that keeps each session
 * in a folder, and `serveTwin`, which answers `http` requests through `twin.fetch`.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import { readDocument } from '../scenario/format.js';
import { parseTwin, type TwinDocument } from '../twin/document.js';
import type { Twin, TwinState, TwinStore } from '../twin/twin.js';

/** A JSON or YAML file, parsed; `.domain` and `.synth` texts are not read here. */
export function readTwinFile(file: string): unknown {
    return readDocument(readFileSync(file, 'utf8'), { fileName: file, format: /\.ya?ml$/i.test(file) ? 'yaml' : 'json' });
}

export interface TwinFiles {
    document: TwinDocument;
    openapi: unknown;
    /** The files read, absolute: the document's, the description's, and the model's when the document names one. */
    documentFile: string;
    openapiFile: string;
    modelFile?: string;
}

/** A twin document and the description it names (or the one given), each path relative to the document's folder. */
export function loadTwinFiles(documentFile: string, opts: { openapi?: string } = {}): TwinFiles {
    const file = path.resolve(documentFile);
    const document = parseTwin(readTwinFile(file));
    const openapiFile = opts.openapi ? path.resolve(opts.openapi) : document.openapi ? path.resolve(path.dirname(file), document.openapi) : undefined;
    if (!openapiFile) throw new Error(`${documentFile} names no OpenAPI description (\`openapi\`): give it with --openapi`);
    if (!existsSync(openapiFile)) throw new Error(`the OpenAPI description ${openapiFile} does not exist`);
    return { document, openapi: readTwinFile(openapiFile), documentFile: file, openapiFile, ...(document.model ? { modelFile: path.resolve(path.dirname(file), document.model) } : {}) };
}

/** A store that keeps each session in `<dir>/<session>.twin.json`: the generation and the clock, written at each step. */
export function fileStore(dir: string): TwinStore {
    const at = (session: string) => path.join(dir, `${encodeURIComponent(session || 'default')}.twin.json`);
    return {
        load: session => (existsSync(at(session)) ? (JSON.parse(readFileSync(at(session), 'utf8')) as TwinState) : undefined),
        save: (session, state) => {
            mkdirSync(dir, { recursive: true });
            writeFileSync(at(session), JSON.stringify(state));
        },
        drop: session => rmSync(at(session), { force: true }),
    };
}

/** A Node request as a Fetch one, answered by the twin. */
export async function answer(twin: Pick<Twin, 'fetch'>, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const method = req.method ?? 'GET';
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    const response = await twin.fetch(new Request(`http://${req.headers.host ?? 'localhost'}${req.url ?? '/'}`, { method, headers, ...(chunks.length && method !== 'GET' && method !== 'HEAD' ? { body: Buffer.concat(chunks) } : {}) }));
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
}

/** An `http` server that answers with the twin; resolves once it listens (`port: 0` takes a free one). */
export function serveTwin(twin: Pick<Twin, 'fetch'>, opts: { port?: number; host?: string } = {}): Promise<{ server: Server; port: number; close(): Promise<void> }> {
    const server = createServer((req, res) => {
        answer(twin, req, res).catch(e => {
            res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: { code: 'TWIN_ERROR', message: e instanceof Error ? e.message : String(e) } }));
        });
    });
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(opts.port ?? 4010, opts.host ?? '127.0.0.1', () => {
            const address = server.address();
            resolve({ server, port: typeof address === 'object' && address ? address.port : (opts.port ?? 4010), close: () => new Promise<void>(done => server.close(() => done())) });
        });
    });
}

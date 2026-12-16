/**
 * A tiny static file server for the browser tests: a few mounted folders,
 * correct media types (wasm included), no caching, no directory listing.
 */
import { createServer, type Server } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';

const TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.wasm': 'application/wasm',
    '.csv': 'text/csv; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.map': 'application/json',
    '.domain': 'text/plain; charset=utf-8',
    '.arch': 'text/plain; charset=utf-8',
    '.sysreq': 'text/plain; charset=utf-8',
};

export interface Mount {
    /** URL prefix, e.g. '/duckdb' */
    at: string;
    /** Folder on disk */
    dir: string;
}

export interface StaticServer {
    url: string;
    close(): Promise<void>;
}

export type Handler = (url: URL, res: import('node:http').ServerResponse) => boolean;

export function startStatic(mounts: Mount[], extra?: Handler): Promise<StaticServer> {
    const server: Server = createServer((req, res) => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        if (extra && extra(url, res)) return;
        const pathname = decodeURIComponent(url.pathname);
        const mount = mounts.filter(m => pathname === m.at || pathname.startsWith(m.at.endsWith('/') ? m.at : m.at + '/')).sort((a, b) => b.at.length - a.at.length)[0];
        if (!mount) {
            res.writeHead(404).end('not found');
            return;
        }
        const rel = normalize(pathname.slice(mount.at.length)).replace(/^(\.\.[/\\])+/, '');
        const file = join(mount.dir, rel);
        let st;
        try {
            st = statSync(file);
        } catch {
            res.writeHead(404).end('not found: ' + pathname);
            return;
        }
        if (!st.isFile()) {
            res.writeHead(404).end('not a file');
            return;
        }
        res.writeHead(200, {
            'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
            'Content-Length': st.size,
            'Cache-Control': 'no-cache',
        });
        createReadStream(file).pipe(res);
    });
    return new Promise(resolve => {
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            resolve({
                url: `http://127.0.0.1:${port}`,
                close: () => new Promise<void>(done => server.close(() => done())),
            });
        });
    });
}

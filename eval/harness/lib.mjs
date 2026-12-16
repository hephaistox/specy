// Shared helpers of the harness. Plain Node, no dependency.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HOME = process.env.HOME;

/** Where each tool under evaluation is checked out. One place to change after a rename.
 *  The Specy tools are the sibling folders of this one in the specy monorepo; codegraph lives elsewhere. */
export const SPECY = path.resolve(ROOT, '..');
export const TOOLS = {
    codegraph: process.env.CODEGRAPH_HOME ?? path.join(HOME, 'codegraph'),
    metamodels: process.env.SPECY_METAMODELS ?? path.join(SPECY, 'metamodels'),
    skills: process.env.SPECY_SKILLS ?? path.join(SPECY, 'skills'),
    synthesis: process.env.SPECY_SYNTHESIS ?? path.join(SPECY, 'synthesis'),
};

export function sh(cmd, args, opts = {}) {
    return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}

/** Runs a command whose non-zero exit is an answer (codegraph exits 3 on findings), not a failure. */
export function shStatus(cmd, args, opts = {}) {
    try {
        return { status: 0, stdout: sh(cmd, args, opts), stderr: '' };
    } catch (e) {
        if (typeof e.status !== 'number') throw e;
        return { status: e.status, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
    }
}

export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
export function writeJson(file, value) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

export function subjectDir(name) {
    const dir = path.join(ROOT, 'subjects', name);
    if (!existsSync(path.join(dir, 'subject.json'))) throw new Error(`no subject.json for "${name}" in ${dir}`);
    return dir;
}

/** The commit and cleanliness of a checkout: what a scorecard must name to be comparable. */
export function gitState(dir) {
    if (!existsSync(path.join(dir, '.git'))) return { path: dir, sha: null, dirty: null };
    const sha = sh('git', ['-C', dir, 'rev-parse', 'HEAD']).trim();
    const dirty = sh('git', ['-C', dir, 'status', '--porcelain']).trim().length > 0;
    return { path: dir, sha, dirty };
}

/** JSON with comments and trailing commas → value. Enough for a wrangler.jsonc. */
export function parseJsonc(text) {
    let out = '';
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '"') {
            const start = i;
            for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++;
            out += text.slice(start, i + 1);
        } else if (c === '/' && text[i + 1] === '/') {
            while (i < text.length && text[i] !== '\n') i++;
            out += '\n';
        } else if (c === '/' && text[i + 1] === '*') {
            i = text.indexOf('*/', i + 2) + 1;
        } else out += c;
    }
    return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

export function arg(name, fallback) {
    const i = process.argv.indexOf(`--${name}`);
    return i > -1 ? process.argv[i + 1] : fallback;
}

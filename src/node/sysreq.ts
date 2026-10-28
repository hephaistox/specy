/**
 * The requirements a `.sysreq` declares, read just far enough for a
 * traceability map: id, title, EARS pattern, priority, statement. Tolerant by
 * design: specy-skill owns the grammar, and a line this reader does not know
 * is skipped, never an error.
 */
import { readFileSync, existsSync } from 'node:fs';
import type { Requirement } from '../verify/trace.js';

const HEADER = /^\s*(REQ-[A-Z][A-Z0-9-]*-\d{3})\s+"((?:[^"\\]|\\.)*)"\s*(?::\s*([a-z][a-z-]*))?/;
const PRIORITY = /^\s*priority\s+([a-z]+)/;

export function readRequirements(text: string): Requirement[] {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const out: Requirement[] = [];
    let current: Requirement | undefined;
    let statement: string[] | undefined;
    let done = false;
    for (const line of lines) {
        const h = HEADER.exec(line);
        if (h) {
            current = { id: h[1], title: h[2], ...(h[3] ? { pattern: h[3] } : {}) };
            out.push(current);
            statement = undefined;
            done = false;
            continue;
        }
        if (!current) continue;
        const trimmed = line.trim();
        if (statement) {
            statement.push(trimmed);
            if (/(^|[^\\])"$/.test(trimmed)) {
                current.statement = statement.join(' ').replace(/^"|"$/g, '').replace(/\s+/g, ' ').trim();
                statement = undefined;
                done = true;
            }
            continue;
        }
        const p = PRIORITY.exec(line);
        if (p) current.priority = p[1];
        else if (!done && trimmed.startsWith('"')) {
            if (/^".*[^\\]"$/.test(trimmed) && trimmed.length > 1) {
                current.statement = trimmed.slice(1, -1).replace(/\s+/g, ' ').trim();
                done = true;
            } else statement = [trimmed];
        }
    }
    return out;
}

export function readRequirementsFile(file: string): Requirement[] | undefined {
    if (!existsSync(file)) return undefined;
    return readRequirements(readFileSync(file, 'utf8'));
}

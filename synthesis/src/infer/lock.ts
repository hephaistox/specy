/**
 * The lock of a scenario's inferences (`<scenario>.inferences.jsonl`, ROADMAP M15): one line per text a language
 * model wrote, keyed by the digest of the model's name, the field, the prompt and the values it carried. With the
 * lock, a run writes the same bytes and calls no model; a key it lacks takes the field's fallback.
 */
import { sha256 } from '../emit/sha256.js';

export interface LockEntry {
    /** SHA-256 of the model's name, the field, the prompt, the values it carried and, in a pool, the text's number; per row, the row's identity. */
    key: string;
    field: string;
    /** The name the host gave its model. */
    model: string;
    /** The values the prompt carried, by placeholder. */
    values: Record<string, unknown>;
    /** pool: which of the texts written for these values, from 0. */
    variant?: number;
    /** row: the identity of the row the text is for, so that two rows with the same values read differently. */
    row?: string;
    /** What the model wrote; null when it wrote nothing that fits the field, twice: the fallback stands, and nobody is asked again. */
    text: string | null;
    /** Why the text is null: the bound the answers broke. */
    refused?: string;
    /** 2 when the model was asked again, its first answer breaking a bound. */
    attempts?: number;
}

/**
 * The key of one text. A pool's is equal for two rows that carry the same values, whatever else the scenario
 * declares; a row's also carries the row's identity, which an anchored stream drew: adding a column moves neither.
 */
export function inferenceKey(model: string, field: string, prompt: string, values: Record<string, unknown>, variant?: number, row?: string): string {
    return sha256(JSON.stringify([model, field, prompt, Object.keys(values).sort().map(k => [k, values[k] ?? null]), variant ?? null, ...(row !== undefined ? [row] : [])]));
}

export class InferenceLock {
    private readonly byKey = new Map<string, LockEntry>();
    /** The entries added since the lock was read: what a live run appends to the file. */
    readonly added: LockEntry[] = [];

    constructor(entries: readonly LockEntry[] = []) {
        for (const e of entries) this.byKey.set(e.key, e);
    }

    /** A lock read from its text: one JSON object per line; a line that is not one is refused with its number. */
    static parse(text: string | undefined | null): InferenceLock {
        const entries: LockEntry[] = [];
        (text ?? '').split(/\r?\n/).forEach((line, i) => {
            if (!line.trim()) return;
            let e: unknown;
            try {
                e = JSON.parse(line);
            } catch (err) {
                throw new Error(`inferences, line ${i + 1}: not JSON (${(err as Error).message})`);
            }
            const o = e as Partial<LockEntry>;
            if (!o || typeof o !== 'object' || typeof o.key !== 'string' || typeof o.field !== 'string' || !(typeof o.text === 'string' || o.text === null)) throw new Error(`inferences, line ${i + 1}: an object { key, field, model, values, text } is expected`);
            entries.push(o as LockEntry);
        });
        return new InferenceLock(entries);
    }

    get size(): number {
        return this.byKey.size;
    }

    get(key: string): LockEntry | undefined {
        return this.byKey.get(key);
    }

    add(entry: LockEntry): void {
        if (this.byKey.has(entry.key)) return;
        this.byKey.set(entry.key, entry);
        this.added.push(entry);
    }

    entries(): LockEntry[] {
        return [...this.byKey.values()];
    }

    /** The lock as its file holds it: one line per text, in the order they were written. */
    print(): string {
        return printLock(this.entries());
    }

    /** The SHA-256 of the lock's text: the digest a recipe names it by. */
    digest(): string {
        return sha256(this.print());
    }
}

const line = (e: LockEntry): string =>
    JSON.stringify({ key: e.key, field: e.field, model: e.model, values: e.values, ...(e.variant !== undefined ? { variant: e.variant } : {}), ...(e.row !== undefined ? { row: e.row } : {}), text: e.text, ...(e.refused !== undefined ? { refused: e.refused } : {}), ...(e.attempts !== undefined ? { attempts: e.attempts } : {}) });

export function printLock(entries: readonly LockEntry[]): string {
    return entries.map(e => `${line(e)}\n`).join('');
}

/**
 * The placeholders of a prompt: `{path}`, a dotted path of names. A field's prompt reads the row's values (M15); a
 * prompt stub's reads its call's arguments (M16).
 */
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\}/g;

/** The placeholders of a prompt, each once, in the order they are written. */
export function placeholdersOf(prompt: string): string[] {
    const out: string[] = [];
    for (const m of prompt.matchAll(PLACEHOLDER)) if (!out.includes(m[1])) out.push(m[1]);
    return out;
}

/** A prompt with its placeholders replaced by the values given. */
export function renderPrompt(prompt: string, values: Record<string, unknown>): string {
    return prompt.replace(PLACEHOLDER, (_all, path: string) => {
        const v = values[path];
        return v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    });
}

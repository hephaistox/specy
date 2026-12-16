// A tolerant inventory of a `.domain` text: which elements it declares, of which construct,
// where, with which fields, members and states. It reads tokens and braces, not the grammar,
// so a model written for an older grammar (or one a parser rejects) is still counted. It is
// a measuring tool, not a validator: `specy validate` says whether a model is well formed.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const KINDS = ['context', 'module', 'subdomain', 'aggregate', 'entity', 'value', 'enum', 'command', 'query', 'event',
    'machine', 'invariant', 'reaction', 'service', 'agreement', 'interface'];
const KIND_SET = new Set(KINDS);
/** Families: a name found under another construct of the same family is found, with a construct mismatch. */
export const FAMILY = {
    context: 'context', module: 'module', subdomain: 'subdomain',
    aggregate: 'structure', entity: 'structure', value: 'structure', enum: 'enum',
    command: 'message', query: 'message', event: 'event',
    machine: 'machine', invariant: 'invariant', reaction: 'reaction', service: 'service', agreement: 'agreement', interface: 'interface',
};

function tokenize(text) {
    const tokens = [];
    let line = 1;
    for (let i = 0; i < text.length;) {
        const c = text[i];
        if (c === '\n') { line++; i++; continue; }
        if (/\s/.test(c)) { i++; continue; }
        if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
        if (c === '/' && text[i + 1] === '*') { const end = text.indexOf('*/', i + 2); const stop = end < 0 ? text.length : end + 2; line += text.slice(i, stop).split('\n').length - 1; i = stop; continue; }
        if (c === '"') { let j = i + 1; while (j < text.length && text[j] !== '"') { if (text[j] === '\\') j++; j++; } tokens.push({ t: 'str', v: text.slice(i + 1, j), line }); i = j + 1; continue; }
        if (/[A-Za-z_]/.test(c)) { let j = i; while (j < text.length && /[A-Za-z0-9_-]/.test(text[j])) j++; let v = text.slice(i, j); while (v.endsWith('-')) { v = v.slice(0, -1); j--; } tokens.push({ t: 'id', v, line }); i = j; continue; }
        if (text.startsWith('-->', i)) { tokens.push({ t: 'arrow', v: '-->', line }); i += 3; continue; }
        if (text.startsWith('::', i)) { tokens.push({ t: 'p', v: '::', line }); i += 2; continue; }
        tokens.push({ t: 'p', v: c, line }); i++;
    }
    return tokens;
}

/**
 * `// source-name: X` at the end of a declaration line: the name the code gives to what the
 * model had to name otherwise. Comments are not tokens, so the markers are read per line.
 */
function sourceNameMarkers(text) {
    const byLine = new Map();
    text.split('\n').forEach((l, i) => { const m = l.match(/\/\/.*?\bsource-name:\s*`?([A-Za-z_$][\w$-]*)/); if (m) byLine.set(i + 1, m[1]); });
    return byLine;
}

/**
 * Elements of one `.domain` text: { kind, name, context, module, owner, fields[], members[], states[], line },
 * plus sourceName / fieldSource{} / memberSource{} where a `// source-name:` marker says the code's name.
 * `report.unattached` receives the markers that sit on a line declaring nothing.
 */
export function inventory(text, file = '', report = null) {
    const tokens = tokenize(text);
    const markers = sourceNameMarkers(text);
    // A marker names one thing: the first declaration of its line takes it.
    const take = (line) => { const v = markers.get(line); if (v !== undefined) markers.delete(line); return v; };
    const named = (el, tk) => { const s = take(tk.line); if (s) el.sourceName = s; return el; };
    const field = (el, tk) => { el.fields.push(tk.v); const s = take(tk.line); if (s) (el.fieldSource ??= {})[tk.v] = s; };
    const elements = [];
    const stack = []; // open blocks: { el?, block? }
    const enclosing = (kind) => { for (let i = stack.length - 1; i >= 0; i--) if (stack[i].el?.kind === kind) return stack[i].el.name; return null; };
    const owner = () => { for (let i = stack.length - 1; i >= 0; i--) if (stack[i].el && !['context', 'module'].includes(stack[i].el.kind)) return stack[i].el; return null; };
    let pending = null; // an element declared and waiting for its `{`, or closed by the next declaration
    let bracket = 0; // inside `[ … ]` (a `satisfies` list, which may run over several lines)
    for (let i = 0; i < tokens.length; i++) {
        const tk = tokens[i], next = tokens[i + 1], after = tokens[i + 2];
        const top = stack[stack.length - 1];
        if (tk.t === 'p' && tk.v === '[') bracket++; else if (tk.t === 'p' && tk.v === ']') bracket = Math.max(0, bracket - 1);
        else if (tk.t === 'p' && (tk.v === '{' || tk.v === '}')) bracket = 0; // a list holds no block: an unclosed `[` ends here
        if (tk.t === 'id' && KIND_SET.has(tk.v) && next?.t === 'id' && (after?.v === '{' || after?.v === '::' || after?.v === '(' || after?.t === 'id' && tokens[i + 3]?.v === '::')
            && !(top?.block === 'fields') && tokens[i - 1]?.v !== ':' && tokens[i - 1]?.v !== '.') {
            const parent = owner();
            const el = named({ kind: tk.v, name: next.v, readOnly: tokens[i - 1]?.v === 'read-only', context: enclosing('context'), module: enclosing('module'), owner: parent ? `${parent.kind} ${parent.name}` : null, ownerCode: parent ? codeName(parent) : null, fields: [], members: [], states: [], line: tk.line, file }, tk);
            elements.push(el);
            pending = el;
            i++;
            continue;
        }
        // The entries of an `invariants { name :: "…" { … } }` block are invariants too.
        if (top?.block === 'invariants' && tk.t === 'id' && (next?.v === '::' || next?.v === '{') && tokens[i - 1]?.line !== tk.line) {
            const parent = owner();
            const el = named({ kind: 'invariant', name: tk.v, context: enclosing('context'), module: enclosing('module'), owner: parent ? `${parent.kind} ${parent.name}` : null, ownerCode: parent ? codeName(parent) : null, fields: [], members: [], states: [], line: tk.line, file }, tk);
            elements.push(el);
            pending = el;
            continue;
        }
        if (tk.v === '{') {
            const prev = tokens[i - 1];
            if (pending) { stack.push({ el: pending }); pending = null; }
            else stack.push({ block: prev?.t === 'id' ? prev.v : '' });
            continue;
        }
        if (tk.v === '}') { stack.pop(); pending = null; continue; }
        const el = owner();
        if (!el) continue;
        if (top?.block === 'fields' && tk.t === 'id' && next?.v === ':' && tokens[i - 1]?.line !== tk.line) field(el, tk);
        else if (top?.block === 'fields' && tk.t === 'id' && next?.v === ':' && ['{', ','].includes(tokens[i - 1]?.v)) field(el, tk);
        if (tk.t === 'id' && tk.v === 'identity' && next?.t === 'id' && after?.v === ':') field(el, next);
        // `entities { A, B }` (or `[A, B]`) of an aggregate: the entities it holds besides its root.
        if (el.kind === 'aggregate' && top?.el === el && tk.t === 'id' && tk.v === 'entities' && (next?.v === '{' || next?.v === '[')) {
            const close = next.v === '{' ? '}' : ']';
            for (let j = i + 2; j < tokens.length && tokens[j].v !== close; j++) if (tokens[j].t === 'id') (el.children ??= []).push(tokens[j].v);
        }
        // An enum's body may open with `satisfies [REQ-…]`: neither the keyword nor the identifiers are values.
        if (top?.el === el && el.kind === 'enum' && tk.t === 'id' && tokens[i - 1]?.line !== tk.line && !bracket && !(tk.v === 'satisfies' && next?.v === '[')) { el.members.push(tk.v); const s = take(tk.line); if (s) (el.memberSource ??= {})[tk.v] = s; }
        if (tk.t === 'arrow') {
            const machine = [...stack].reverse().find((s) => s.el?.kind === 'machine')?.el ?? el;
            for (const side of [tokens[i - 1], next]) if (side?.t === 'id' && !machine.states.includes(side.v)) machine.states.push(side.v);
        }
    }
    if (report) for (const [line, name] of markers) (report.unattached ??= []).push({ file, line, name });
    return elements;
}

/** Every `.domain` under a path (a file, or a folder read recursively), as one inventory. */
export function inventoryOf(target) {
    const files = [];
    (function collect(p) {
        if (statSync(p).isDirectory()) for (const e of readdirSync(p).sort()) collect(path.join(p, e));
        else if (p.endsWith('.domain')) files.push(p);
    })(target);
    const sourceNames = { unattached: [] };
    return { files, elements: files.flatMap((f) => inventory(readFileSync(f, 'utf8'), path.basename(f), sourceNames)), sourceNames };
}

export const norm = (name) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The names the code gives: the model's own, unless a `// source-name:` marker says otherwise. */
export function codeName(el) { return el.sourceName ?? el.name; }
export const codeFields = (el) => el.fields.map((f) => el.fieldSource?.[f] ?? f);
export const codeMembers = (el) => el.members.map((m) => el.memberSource?.[m] ?? m);

/**
 * The construct an element counts as. Convention (decided 2026-11-16): a root with no child
 * entity is an entity, since an aggregate exists to keep an invariant between entities. A
 * model that writes such a root as an `aggregate` (alone, or listing only itself) says `entity`.
 */
export function effectiveKind(el, conventions = {}) {
    if (el.kind !== 'aggregate' || conventions.childlessAggregateIsEntity === false) return el.kind;
    const children = (el.children ?? []).filter((c) => norm(c) !== norm(el.name));
    return children.length ? 'aggregate' : 'entity';
}

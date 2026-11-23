/**
 * Givens: rows supplied rather than generated — a product catalogue, master
 * data owned by another context, the instances of an `enum X of ValueType`.
 *
 * A given is read against the table the entity would have if synthy generated
 * it: each table column takes its values from the file column the scenario maps
 * to it (`columns { price.amount from "price_eur" }`), or from a file column
 * spelled like its path (`price.amount`) or its name (`price_amount`), or from
 * nested objects in JSON rows. Cells are coerced to the column's type and checked
 * against the model like generated values are: types, bounds, lengths, patterns,
 * enum members, temporal constraints, uniqueness, the row's own invariants. A
 * problem is a conflict (SYN-E023) with the file and row it is on; a file column
 * nothing reads is a warning (SYN-W014).
 *
 * The columns a given does not supply are generated, as for synthy's own rows
 * (give-and-generate): an identity, a clock, a default, a reference. What the
 * given supplies is never changed, and the certificate asks that it was not.
 */
import type { DomainIndex } from '../domain/index.js';
import type { ConstructModel, FieldModel } from '../domain/model.js';
import { parseExpr, pathsOf } from '../domain/expr.js';
import type { Conflicts } from '../check/conflicts.js';
import type { Column } from '../emit/dataset.js';
import { givenOrigin, type Given } from '../scenario/model.js';
import { getPath, setPath } from './eval.js';
import { evaluateIn } from './world.js';
import { columnsFor } from './columns.js';
import type { EntityPlan } from './plan.js';
import type { TypedFields } from './typed.js';
import type { Fact } from './facts.js';
import { quoteIdent as q } from '../emit/dataset.js';

const an = (w: string) => (/^[aeiou]/.test(w) ? 'an' : 'a');

type Row = Record<string, unknown>;

export interface GivenTable {
    /** The rows as the generator holds its own: values nested by domain path, typed. */
    rows: Row[];
    /** Table columns the given supplies, each with the file column it comes from. */
    supplied: Map<string, string>;
    /** The file the rows came from, or `rows` when inline. */
    origin: string;
}

/** The enum of a value type and its instances: each row is one member's value. */
export interface InstanceTable {
    enumName: string;
    valueType: string;
    /** The value type's code field: what names the member. */
    codeField: string;
    /** Member name → its instance. */
    byMember: Map<string, Row>;
    /** Instances in the given's order, each with the member it stands for. */
    rows: { member: string; value: Row }[];
    origin: string;
    given: boolean;
}

const MAX_PROBLEMS = 6;

export function originOf(g: Given): string {
    return g.csv ?? g.json ?? givenOrigin.get(g) ?? 'rows';
}

/** A file column a domain path may be spelled as. */
function spellings(col: Column, ep: EntityPlan): string[] {
    const out = [col.path.join('.'), col.name];
    if (col.role === 'fk') {
        const ref = ep.singleRefs.find(r => r.column === col.name);
        const name = ref?.reference?.name ?? ref?.fieldName;
        if (name) out.push(name, `${name}Id`, `${name}_id`, `${name}.id`);
    }
    return [...new Set(out)];
}

function closest(word: string, candidates: string[]): string | undefined {
    let best: string | undefined;
    let score = Infinity;
    for (const c of candidates) {
        const d = distance(word.toLowerCase(), c.toLowerCase());
        if (d < score) {
            score = d;
            best = c;
        }
    }
    return best !== undefined && score <= Math.max(2, Math.floor(word.length / 3)) ? best : undefined;
}

function distance(a: string, b: string): number {
    const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return dp[a.length][b.length];
}

/** Yes and no as back offices export them, in the languages of the built-in packs. */
const TRUE_WORDS = new Set(['true', '1', 'yes', 'y', 'oui', 'vrai', 'ja', 'wahr', 'sí', 'si', 'verdadero', 'sì', 'vero', 'waar']);
const FALSE_WORDS = new Set(['false', '0', 'no', 'n', 'non', 'faux', 'nein', 'falsch', 'falso', 'nee', 'onwaar']);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

/** A cell as the column's type, or a reason it is not one. */
export function coerceGiven(v: unknown, type: Column['type']): { value: unknown } | { error: string } {
    if (v === null || v === undefined) return { value: null };
    const text = typeof v === 'string' ? v.trim() : undefined;
    if (text === '') return { value: null };
    switch (type) {
        case 'int': {
            const n = typeof v === 'number' ? v : text !== undefined && /^[-+]?\d+$/.test(text) ? Number(text) : NaN;
            return Number.isInteger(n) ? { value: n } : { error: 'is not a whole number' };
        }
        case 'decimal': {
            const n = typeof v === 'number' ? v : text !== undefined && /^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/.test(text) ? Number(text) : NaN;
            if (Number.isFinite(n)) return { value: n };
            return { error: text !== undefined && /^[-+]?\d+,\d+$/.test(text) ? 'is not a number (a decimal comma: write 19.99)' : 'is not a number' };
        }
        case 'boolean': {
            if (typeof v === 'boolean') return { value: v };
            const t = (text ?? String(v)).toLowerCase();
            if (TRUE_WORDS.has(t)) return { value: true };
            if (FALSE_WORDS.has(t)) return { value: false };
            return { error: 'is not true or false' };
        }
        case 'uuid':
            return text !== undefined && UUID.test(text) ? { value: text.toLowerCase() } : { error: 'is not a UUID' };
        case 'date': {
            if (text === undefined || !DATE.test(text)) return { error: 'is not a date (YYYY-MM-DD)' };
            const d = new Date(`${text}T00:00:00Z`);
            return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== text ? { error: 'is not a calendar date' } : { value: d };
        }
        case 'datetime': {
            if (text === undefined || !(DATETIME.test(text) || DATE.test(text))) return { error: 'is not a date-time (YYYY-MM-DDTHH:MM:SS, UTC unless an offset is written)' };
            const iso = DATE.test(text) ? `${text}T00:00:00Z` : /Z|[+-]\d{2}:?\d{2}$/.test(text) ? text.replace(' ', 'T') : `${text.replace(' ', 'T')}Z`;
            const d = new Date(iso);
            return Number.isNaN(d.getTime()) ? { error: 'is not a date-time' } : { value: new Date(Math.floor(d.getTime() / 1000) * 1000) };
        }
        case 'json': {
            if (Array.isArray(v) || (typeof v === 'object' && v !== null)) return { value: v };
            if (text !== undefined && (text.startsWith('[') || text.startsWith('{'))) {
                try {
                    return { value: JSON.parse(text) };
                } catch {
                    return { error: 'is not valid JSON' };
                }
            }
            // a list written as a|b|c
            return { value: (text ?? String(v)).split('|').map(x => x.trim()).filter(Boolean) };
        }
        default:
            return { value: typeof v === 'string' ? v : String(v) };
    }
}

/**
 * Read a given against the entity's table. Sets nothing on `ep`; the caller keeps
 * the result. Returns undefined when the given has problems (reported).
 */
/**
 * How a given is read. `partial`: the rows are pins (SYNTH-METAMODEL.md, Pin): a cell a row does not state is not
 * supplied (it is drawn), and the state need not be given. `rules`: what breaks a rule of the model (a bound, a length,
 * a pattern, a temporal constraint, uniqueness, required, an invariant) is reported there and the value kept, instead
 * of refusing the row; what does not fit the structure (a value of another kind, not a member, not a state) still is.
 */
export interface GivenReading {
    partial?: boolean;
    rules?: (problem: string) => void;
}

export function planGiven(index: DomainIndex, ep: EntityPlan, given: Given, conflicts: Conflicts, asOf: Date, typed?: TypedFields, reading: GivenReading = {}): GivenTable | undefined {
    const origin = originOf(given);
    const decl = `givens: ${ep.name} ${given.csv !== undefined ? `csv "${given.csv}"` : given.json !== undefined ? `json "${given.json}"` : origin === 'rows' ? 'rows [...]' : `(${origin})`}`;
    const problems: string[] = [];
    const problem = (p: string) => void problems.push(p);
    /** A rule broken: refused, or reported and the value kept (true when the cell is refused). */
    const broken = (p: string): boolean => {
        if (reading.rules) {
            reading.rules(p);
            return false;
        }
        problems.push(p);
        return true;
    };
    // a problem of a whole column (a format the file uses throughout) is one conflict, not one per row
    const cellProblems = new Map<string, { at: string[]; first: string; count: number }>();
    const cellProblem = (key: string, at: string, message: string) => {
        const e = cellProblems.get(key);
        if (e) {
            e.count++;
            if (e.at.length < 3) e.at.push(at);
        } else cellProblems.set(key, { at: [at], first: message, count: 1 });
    };
    // what to change for a value that is not of its column's kind, by kind
    const kindRemedies = new Map<string, string>();
    const raw = given.rows;
    if (raw === undefined) {
        conflicts.error('SYN-E023', `The given file "${given.csv ?? given.json}" of ${ep.name} was not read.`, [decl], { remedy: 'The CLI and the MCP server read given files next to the scenario; in the browser, pass the rows themselves.' });
        return undefined;
    }
    if (!Array.isArray(raw) || raw.some(r => !r || typeof r !== 'object' || Array.isArray(r))) {
        conflicts.error('SYN-E023', `The rows given for ${ep.name} must be objects, one per row.`, [decl]);
        return undefined;
    }
    const columns = columnsFor(ep, index).filter(c => c.role !== 'synthetic');
    const headers: string[] = [];
    for (const r of raw) for (const k of Object.keys(r)) if (!headers.includes(k)) headers.push(k);
    const used = new Set<string>();
    const explicit = given.columns ?? {};
    const byPath = new Map(columns.map(c => [c.path.join('.'), c]));
    for (const [p, header] of Object.entries(explicit)) {
        const col = byPath.get(p) ?? columns.find(c => spellings(c, ep).includes(p));
        if (!col) {
            const near = closest(p, [...byPath.keys()]);
            problem(`columns maps "${p}", which is not a column of ${ep.name}${near ? ` (did you mean ${near}?)` : ''}`);
            continue;
        }
        if (!headers.includes(header)) {
            const near = closest(header, headers);
            problem(`columns maps ${p} from "${header}", which ${origin} does not have${near ? ` (did you mean "${near}"?)` : ''}`);
        }
    }

    // where each table column comes from
    const source = new Map<string, { header: string; nested: boolean }>();
    for (const col of columns) {
        const p = col.path.join('.');
        const mapped = explicit[p] ?? Object.entries(explicit).find(([k]) => spellings(col, ep).includes(k))?.[1];
        if (mapped !== undefined) {
            if (headers.includes(mapped)) {
                source.set(col.name, { header: mapped, nested: false });
                used.add(mapped);
            }
            continue;
        }
        const flat = spellings(col, ep).find(s => headers.includes(s) && !Object.values(explicit).includes(s));
        if (flat !== undefined) {
            source.set(col.name, { header: flat, nested: false });
            used.add(flat);
            continue;
        }
        if (col.path.length > 1 && headers.includes(col.path[0]) && raw.some(r => getPath(r, col.path) !== undefined)) {
            source.set(col.name, { header: p, nested: true });
            used.add(col.path[0]);
        }
    }
    for (const h of headers) {
        if (used.has(h) || Object.values(explicit).includes(h)) continue;
        const near = closest(h, [...byPath.keys(), ...columns.map(c => c.name)]);
        conflicts.warning('SYN-W014', `Column "${h}" of ${origin} matches no field of ${ep.name}; it is ignored.`, [decl], {
            remedy: near ? `If it holds ${near}, map it with \`${near} from "${h}"\` in the given's block; otherwise nothing to do: the column is unused.` : `No field of ${ep.name} is spelled like it: nothing to do unless it holds one of its fields under another name (then map it with \`<path> from "${h}"\`). The model would need a field to keep it.`,
        });
    }

    // a machine's state is history: given rows bring it, they are not walked
    if (!reading.partial && ep.machine && ep.stateField && !ep.stateSynthetic && !source.has(ep.stateField)) {
        problem(`${ep.name} has the state machine ${ep.machine.name}; given rows must supply its state column ${ep.stateField}`);
    }

    const rows: Row[] = raw.map(() => ({}));
    const constraintsOf = (col: Column): { field?: FieldModel; c: ReturnType<DomainIndex['constraintsOf']> | undefined; r: ReturnType<DomainIndex['resolve']> } => {
        const r = col.role === 'fk' ? undefined : index.resolve(col.path.join('.'), ep.construct);
        const field = r?.hops[r.hops.length - 1]?.field;
        return { field, c: field ? index.constraintsOf(field) : undefined, r };
    };
    const row1 = (i: number) => (origin.toLowerCase().endsWith('.csv') ? `line ${i + 2}` : `row ${i + 1}`);
    for (const col of columns) {
        const src = source.get(col.name);
        if (!src) continue;
        const { c, r, field } = constraintsOf(col);
        const p = col.path.join('.');
        // a typed column: the file's values must be valid instances of its kind, as generated ones are
        const owner = r?.hops[r.hops.length - 1]?.owner;
        const typing = typed && field && owner && col.type === 'string' ? typed.of(owner.name, field, `${ep.name}.${p}`) : undefined;
        const kind = typing?.kind;
        const enumName = r?.leaf.kind === 'enum' ? r.leaf.name : undefined;
        const members = enumName ? index.enumMembers(enumName) : undefined;
        const literals = enumName ? members!.map(m => index.enumLiteral(enumName, m)) : undefined;
        const states = col.role === 'state' && ep.machine ? [...ep.machine.states.keys()] : undefined;
        const bounds = col.type === 'int' || col.type === 'decimal' ? index.effectiveBounds(ep.construct, p, false) : undefined;
        let re: RegExp | undefined;
        try {
            re = c?.pattern ? new RegExp(c.pattern) : undefined;
        } catch {
            re = undefined;
        }
        const seen = new Map<string, number>();
        const unique = col.role === 'identity' || !!c?.unique;
        raw.forEach((rr, i) => {
            const v = src.nested ? getPath(rr, col.path) : rr[src.header];
            // a pin that does not state a slot leaves it to the generator
            if (reading.partial && v === undefined) return;
            const at = `${row1(i)}: ${p}${src.header !== p ? ` ("${src.header}")` : ''}`;
            const cell = coerceGiven(v, col.type);
            if ('error' in cell) return cellProblem(`${col.name}|${cell.error}`, row1(i), `${at} = ${JSON.stringify(v)} ${cell.error}`);
            let value = cell.value;
            if (value === null) {
                if (col.role === 'identity') problem(`${row1(i)}: the identity ${p} is empty`);
                else if (c?.required) broken(`${at} is required but empty`);
                else if (col.role === 'state') problem(`${at}: the state is empty`);
                else if (!col.nullable && col.role !== 'fk') problem(`${at} is empty, and the field is not optional`);
                setPath(rows[i], col.path, null);
                return;
            }
            if (states) {
                const s = String(value);
                const name = states.find(st => st === s || ep.stateLiteral?.[st] === s);
                if (!name) return problem(`${at} = "${s}" is not a state of ${ep.machine!.name} (${states.join(', ')})`);
                value = ep.stateLiteral?.[name] ?? name;
            } else if (members && literals) {
                // a member by its name, or by the value the model declares for it (a code in a given file): stored by its name
                const s = String(value);
                const declared = members.findIndex(m => index.enumDeclaredValue(enumName!, m) !== undefined && String(index.enumDeclaredValue(enumName!, m)) === s);
                const k = literals.indexOf(s) >= 0 ? literals.indexOf(s) : members.indexOf(s) >= 0 ? members.indexOf(s) : declared;
                if (k < 0) {
                    const near = closest(s, members);
                    return cellProblem(`${col.name}|member|${s}`, row1(i), `${at} = "${s}" is not a member of ${enumName} (${members.join(', ')})${near ? `; did you mean ${near}?` : ''}`);
                }
                value = literals[k];
            }
            if (typeof value === 'number' && bounds) {
                if (bounds.min !== undefined && value < bounds.min && broken(`${at} = ${value} is below ${bounds.min} (${bounds.sources.join('; ')})`)) return;
                if (bounds.max !== undefined && value > bounds.max && broken(`${at} = ${value} is above ${bounds.max} (${bounds.sources.join('; ')})`)) return;
            }
            if (typeof value === 'string' && c) {
                if (c.maxLength !== undefined && value.length > c.maxLength && broken(`${at} is ${value.length} characters long, more than maxLength(${c.maxLength})`)) return;
                if (c.minLength !== undefined && value.length < c.minLength && broken(`${at} is ${value.length} characters long, less than minLength(${c.minLength})`)) return;
                if (re && !re.test(value) && broken(`${at} = "${value}" does not match pattern(${c.pattern})`)) return;
            }
            if (typeof value === 'string' && kind?.problem && !reading.rules) {
                const why = kind.problem(value);
                if (why) {
                    const where = `${owner!.name}.${field!.name}`;
                    kindRemedies.set(kind.name, typing!.by === 'binding'
                        ? `Fix the file at the rows named, or bind the kind that fits the file (\`${where} as <kind>\`, \`as text\` for none).`
                        : `Fix the file at the rows named. If ${where} is not ${an(kind.name)} ${kind.name} although its name says so, write \`${where} as text\` (or another kind) in the vocabulary.`);
                    return cellProblem(`${col.name}|kind`, row1(i), `${at} = "${value}" ${why}; ${p} holds ${an(kind.name)} ${kind.name}${typing!.by === 'binding' ? ' (bound in the vocabulary)' : ` (${owner!.name === ep.name ? 'its name' : `the name ${owner!.name}`} says so)`}`);
                }
            }
            if (value instanceof Date && c?.temporal) {
                const t = value.getTime();
                const now = asOf.getTime();
                const ok = c.temporal === 'past' ? t < now : c.temporal === 'pastOrPresent' ? t <= now : c.temporal === 'future' ? t > now : t >= now;
                if (!ok && broken(`${at} = ${value.toISOString()} is not ${c.temporal} at as-of ${asOf.toISOString()}`)) return;
            }
            if (unique) {
                const key = JSON.stringify(value instanceof Date ? value.toISOString() : value);
                const prev = seen.get(key);
                if (prev !== undefined && (col.role === 'identity' ? (problem(`${at} = ${key} repeats ${row1(prev)}; an identity`), true) : broken(`${at} = ${key} repeats ${row1(prev)}; ${p} is unique`))) return;
                seen.set(key, i);
            }
            setPath(rows[i], col.path, value);
        });
    }

    // the row's own invariants, when they read supplied fields only
    const suppliedTop = new Set(columns.filter(c => source.has(c.name)).map(c => c.path[0]));
    for (const { inv } of index.invariantsOf(ep.construct)) {
        if (inv.enforcement === 'alert') continue;
        let node;
        try {
            node = parseExpr(inv.expression);
        } catch {
            continue;
        }
        const params = (inv.params ?? []).map(x => x.split(':').map(y => y.trim()) as [string, string]);
        const own = (path: string): string | undefined => {
            const s = path.split('.');
            const param = params.find(([name]) => name === s[0]);
            if (param) return param[1] === ep.name && s.length > 1 ? s[1] : undefined;
            if (s.length > 1 && (s[0] === ep.name || s[0] === ep.name[0].toLowerCase() + ep.name.slice(1))) return s[1];
            return s[0];
        };
        const paths = pathsOf(node);
        if (!paths.length || !paths.every(x => {
            const head = own(x);
            return head !== undefined && suppliedTop.has(head);
        })) continue;
        rows.forEach((row, i) => {
            // the semantic core reads the given row (src/engine/world.ts)
            let ok: unknown;
            try {
                ok = evaluateIn(index, node, ep.construct, row, asOf, { params: inv.params ?? [] });
            } catch {
                return;
            }
            if (ok === false) broken(`${row1(i)} breaks the invariant ${ep.name}.${inv.name}`);
        });
    }

    for (const e of cellProblems.values()) {
        problems.push(e.count === 1 ? e.first : `${e.first}, and so do ${e.count - 1} more rows (${e.at.slice(1).join(', ')}${e.count > 3 ? ', …' : ''})`);
    }
    if (problems.length) {
        const remedy = ['Fix the file at the rows named, or map the right file column in the given\'s block (`<path> from "<header>"`). A file you may not change can stay unmapped for that column: synthy then generates it.', ...kindRemedies.values()].join(' ');
        for (const p of problems.slice(0, MAX_PROBLEMS)) conflicts.error('SYN-E023', `Given ${ep.name} (${origin}): ${p}.`, [decl], { remedy });
        if (problems.length > MAX_PROBLEMS) conflicts.error('SYN-E023', `Given ${ep.name} (${origin}): ${problems.length - MAX_PROBLEMS} more problems.`, [decl], { remedy });
        return undefined;
    }
    const supplied = new Map<string, string>();
    for (const [name, s] of source) supplied.set(name, s.header);
    return { rows, supplied, origin };
}

/**
 * The instances of `enum X of ValueType`: given rows matched to members by the
 * value type's code field, or, without a given, one instance per member whose
 * code is the member and whose other fields are generated once.
 */
export function planInstances(index: DomainIndex, enumName: string, given: Given, conflicts: Conflicts, asOf: Date): InstanceTable | undefined {
    const e = index.enums.get(enumName)!;
    const vtName = e.valueType as string;
    const vt = index.values.get(vtName);
    const origin = originOf(given);
    const decl = `givens: ${enumName} (${origin})`;
    if (!vt) {
        conflicts.error('SYN-E023', `${enumName} holds instances of ${vtName}, which is not a value type of the domain.`, [decl]);
        return undefined;
    }
    const codeField = codeFieldOf(index, vt);
    if (!codeField) {
        conflicts.error('SYN-E023', `${vtName} declares no code field, so given instances cannot be matched to the members of ${enumName}.`, [decl, `enum ${enumName} of ${vtName}`], { remedy: `Mark the field that names each value with \`code\`, e.g. \`code : string code\`.` });
        return undefined;
    }
    // read the rows as a table of the value type
    const pseudo = { name: vtName, construct: vt, singleRefs: [], identity: { name: '__instance', type: 'string', synthetic: true }, per: undefined, isValueType: true, stateSynthetic: false, clockSynthetic: false } as unknown as EntityPlan;
    const table = planGiven(index, pseudo, { ...given, columns: given.columns }, conflicts, asOf);
    if (!table) return undefined;
    const members = index.enumMembers(enumName);
    const byMember = new Map<string, Row>();
    const out: { member: string; value: Row }[] = [];
    const problems: string[] = [];
    table.rows.forEach((row, i) => {
        const code = String(row[codeField] ?? '');
        const member = members.find(m => m === code || m.toLowerCase() === code.toLowerCase() || String(index.enumDeclaredValue(enumName, m) ?? '') === code);
        if (!member) problems.push(`row ${i + 1}: ${codeField} = "${code}" names no member of ${enumName} (${members.join(', ')})`);
        else if (byMember.has(member)) problems.push(`row ${i + 1}: a second instance of ${member}`);
        else {
            byMember.set(member, row);
            out.push({ member, value: row });
        }
    });
    for (const p of problems.slice(0, MAX_PROBLEMS)) conflicts.error('SYN-E023', `Given ${enumName} (${origin}): ${p}.`, [decl]);
    if (problems.length) return undefined;
    const missing = members.filter(m => !byMember.has(m));
    if (missing.length) {
        conflicts.warning('SYN-W015', `${enumName} has no given instance for ${missing.join(', ')}; values of ${vtName} are drawn from the ${out.length} given.`, [decl, `enum ${enumName} of ${vtName} { ${members.join(' ')} }`]);
    }
    return { enumName, valueType: vtName, codeField, byMember, rows: out, origin, given: true };
}

export function codeFieldOf(index: DomainIndex, vt: ConstructModel): string | undefined {
    const f = (vt.fields ?? []).find(x => (x.constraints ?? []).some(c => c.trim() === 'code'));
    return f?.name;
}

const CHUNK = 500;
const MAX_LISTED = 10_000;

/** A value as a typed DuckDB literal, the type the table column is loaded with. */
function sqlLiteral(v: unknown, type: Column['type']): string {
    const str = (x: string) => `'${x.replace(/'/g, "''")}'`;
    if (v === null || v === undefined) return `CAST(NULL AS ${type === 'int' ? 'BIGINT' : type === 'decimal' ? 'DOUBLE' : type === 'boolean' ? 'BOOLEAN' : type === 'date' ? 'DATE' : type === 'datetime' ? 'TIMESTAMP' : 'VARCHAR'})`;
    switch (type) {
        case 'int':
            return `CAST(${Number(v)} AS BIGINT)`;
        case 'decimal':
            return `CAST(${str(String(v))} AS DOUBLE)`;
        case 'boolean':
            return v ? 'TRUE' : 'FALSE';
        case 'date':
            return `DATE ${str((v as Date).toISOString().slice(0, 10))}`;
        case 'datetime':
            return `TIMESTAMP ${str((v as Date).toISOString().slice(0, 19).replace('T', ' '))}`;
        default:
            return str(String(v));
    }
}

/**
 * The certificate's answer that given rows flow through unchanged: every supplied
 * column of every row, compared with the table, keyed by the row's identity (the
 * given's, or the one synthy gave it). Up to 10 000 rows the values are listed,
 * 500 rows a question; beyond, each column is fingerprinted (distinct count, sum
 * or total length).
 */
export function givenFacts(ep: EntityPlan, index: DomainIndex, rows: Row[], facts: Fact[]): void {
    if (!ep.supplied?.size) return;
    const columns = columnsFor(ep, index).filter(c => ep.supplied!.has(c.name) && c.type !== 'json' && c.role !== 'identity');
    const id = columnsFor(ep, index).find(c => c.role === 'identity')!;
    const listed = [id, ...columns];
    const source = `givens: ${ep.name} (${ep.givenOrigin}): ${[...ep.supplied.entries()].map(([c, h]) => (c === h ? c : `${c} ← "${h}"`)).join(', ')}`;
    if (rows.length <= MAX_LISTED) {
        for (let start = 0; start < rows.length; start += CHUNK) {
            const chunk = rows.slice(start, start + CHUNK);
            const values = chunk.map(r => `(${listed.map(c => sqlLiteral(getPath(r, c.path), c.type)).join(', ')})`).join(', ');
            const aliases = listed.map((_, k) => `g${k}`);
            const differs = columns.map((c, k) => `t.${q(c.name)} IS DISTINCT FROM g.g${k + 1}`);
            const sql = `SELECT COUNT(*) FROM (VALUES ${values}) AS g(${aliases.join(', ')}) LEFT JOIN ${q(ep.table)} t ON t.${q(id.name)} = g.g0 WHERE t.${q(id.name)} IS NULL${differs.length ? ` OR ${differs.join(' OR ')}` : ''}`;
            const span = rows.length > CHUNK ? ` (rows ${start + 1}-${start + chunk.length})` : '';
            facts.push({ kind: 'sql', description: `${ep.table} holds the given rows unchanged${span}: ${columns.map(c => c.name).join(', ') || id.name}`, sql, expected: 0, tier: 'hard', source });
        }
        return;
    }
    for (const c of columns) {
        const vals = rows.map(r => getPath(r, c.path)).filter(v => v !== null && v !== undefined);
        const distinct = new Set(vals.map(v => (v instanceof Date ? v.toISOString() : String(v)))).size;
        facts.push({ kind: 'sql', description: `${ep.table}.${c.name} has the given's ${distinct} distinct values`, sql: `SELECT COUNT(DISTINCT ${q(c.name)}) FROM ${q(ep.table)}`, expected: distinct, tier: 'hard', source });
        if (c.type === 'int') facts.push({ kind: 'sql', description: `SUM(${ep.table}.${c.name}) is the given's`, sql: `SELECT COALESCE(SUM(${q(c.name)}), 0) FROM ${q(ep.table)}`, expected: vals.reduce((a: number, v) => a + Number(v), 0), tier: 'hard', source });
        else if (c.type === 'string' || c.type === 'uuid') facts.push({ kind: 'sql', description: `${ep.table}.${c.name} has the given's total length`, sql: `SELECT COALESCE(SUM(LENGTH(${q(c.name)})), 0) FROM ${q(ep.table)}`, expected: vals.reduce((a: number, v) => a + [...String(v)].length, 0), tier: 'hard', source });
    }
}

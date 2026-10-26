/**
 * Scalar and value-type generation from a field's type and constraints.
 *
 * Deliberately modest vocabularies: synthy's job is conformance, not realism,
 * and realistic reference data is better supplied as a `given`. The LLM, when
 * one is involved, writes the scenario; it never writes a row.
 */
import type { ConstructModel, FieldModel } from '../domain/model.js';
import { DomainIndex, type FieldConstraints, type TypeInfo } from '../domain/index.js';
import { asEquality, asBound, parseExpr } from '../domain/expr.js';
import type { Stream } from '../rng/stream.js';
import { evaluate, getPath, rowScope, setPath, type Scope } from './eval.js';
import { lowerFirst } from '../domain/index.js';
import type { Node } from '../domain/expr.js';

export interface GenContext {
    index: DomainIndex;
    horizon: { from: Date; to: Date };
    asOf: Date;
    nullRate: number;
    decimals: number;
}

const FIRST = ['Ada', 'Marie', 'Louis', 'Nora', 'Hugo', 'Ines', 'Jules', 'Lea', 'Noah', 'Chloe', 'Samir', 'Yara', 'Tom', 'Elise', 'Rayan', 'Maya', 'Oscar', 'Zoe', 'Idris', 'Alma'];
const LAST = ['Martin', 'Bernard', 'Dubois', 'Moreau', 'Laurent', 'Garcia', 'Roux', 'Fournier', 'Lambert', 'Rousseau', 'Okafor', 'Haddad', 'Nguyen', 'Silva', 'Kowalski', 'Novak', 'Brennan', 'Costa', 'Schmidt', 'Ivanova'];
const CITIES = ['Lyon', 'Nantes', 'Lille', 'Bordeaux', 'Toulouse', 'Rennes', 'Porto', 'Gent', 'Basel', 'Turin', 'Malmo', 'Cork', 'Leeds', 'Graz', 'Utrecht'];
const STREETS = ['rue de la Paix', 'avenue Jean Jaures', 'boulevard Voltaire', 'rue des Lilas', 'place du Marche', 'chemin des Vignes', 'rue Pasteur', 'allee des Tilleuls', 'quai de Seine', 'rue Victor Hugo'];
const COUNTRIES = ['FR', 'BE', 'CH', 'DE', 'ES', 'IT', 'NL', 'PT', 'IE', 'SE', 'AT', 'PL'];
const WORDS = ['alpha', 'brio', 'cobalt', 'delta', 'ember', 'fjord', 'granite', 'harbor', 'indigo', 'juniper', 'kestrel', 'lumen', 'meadow', 'nimbus', 'onyx', 'pollen', 'quartz', 'ripple', 'sable', 'tundra', 'umber', 'velvet', 'willow', 'xenon', 'yarrow', 'zephyr'];
const PRODUCTS = ['Lamp', 'Kettle', 'Backpack', 'Notebook', 'Headphones', 'Blanket', 'Sneakers', 'Mug', 'Jacket', 'Speaker', 'Watch', 'Chair', 'Desk', 'Plant', 'Poster', 'Bottle', 'Scarf', 'Camera', 'Tent', 'Candle'];

function titleCase(s: string): string {
    return s.length ? s[0].toUpperCase() + s.slice(1) : s;
}

function fitLength(s: string, c: FieldConstraints, rng: Stream): string {
    let out = s;
    if (c.maxLength !== undefined && out.length > c.maxLength) out = out.slice(0, c.maxLength);
    if (c.minLength !== undefined && out.length < c.minLength) {
        while (out.length < c.minLength) out += rng.pick(WORDS);
        if (c.maxLength !== undefined && out.length > c.maxLength) out = out.slice(0, c.maxLength);
    }
    return out;
}

function words(rng: Stream, n: number): string {
    const ws: string[] = [];
    for (let i = 0; i < n; i++) ws.push(rng.pick(WORDS));
    return ws.join(' ');
}

export function genString(field: FieldModel, c: FieldConstraints, rng: Stream, owner?: string): string {
    const name = field.name.toLowerCase();
    const ownerName = (owner ?? '').toLowerCase();
    let s: string;
    if (c.default !== undefined) return fitLength(c.default, c, rng);
    if (c.pattern) {
        if (/@/.test(c.pattern)) s = `${rng.pick(FIRST).toLowerCase()}.${rng.pick(LAST).toLowerCase()}${rng.int(1, 999)}@example.com`;
        else if (/\\d|\[0-9\]/.test(c.pattern)) s = String(rng.int(10_000, 99_999));
        else s = words(rng, 1);
    } else if (name === 'email' || name.endsWith('email')) s = `${rng.pick(FIRST).toLowerCase()}.${rng.pick(LAST).toLowerCase()}${rng.int(1, 999)}@example.com`;
    else if (name === 'firstname') s = rng.pick(FIRST);
    else if (name === 'lastname' || name === 'surname') s = rng.pick(LAST);
    else if (name === 'name' || name === 'fullname' || name === 'label' || name === 'title') {
        s = ownerName.includes('product') || ownerName.includes('item') || ownerName.includes('catalog')
            ? `${titleCase(rng.pick(WORDS))} ${rng.pick(PRODUCTS)}`
            : `${rng.pick(FIRST)} ${rng.pick(LAST)}`;
    } else if (name === 'city') s = rng.pick(CITIES);
    else if (name === 'street' || name.includes('address')) s = `${rng.int(1, 180)} ${rng.pick(STREETS)}`;
    else if (name === 'country' || name === 'countrycode') s = rng.pick(COUNTRIES);
    else if (name === 'zipcode' || name === 'postalcode' || name === 'zip') s = String(rng.int(10_000, 99_999));
    else if (name === 'currency') s = 'EUR';
    else if (name === 'phone' || name.includes('phone')) s = `+33 ${rng.int(6, 7)} ${rng.int(10, 99)} ${rng.int(10, 99)} ${rng.int(10, 99)} ${rng.int(10, 99)}`;
    else if (name === 'description' || name === 'comment' || name === 'notes' || name === 'reason') s = titleCase(words(rng, rng.int(4, 9)));
    else if (name === 'url' || name === 'link' || name === 'website') s = `https://example.com/${rng.pick(WORDS)}/${rng.int(1, 9999)}`;
    else if (name === 'sku' || name === 'code' || name === 'reference' || name.endsWith('number') || name.endsWith('code')) s = `${rng.pick(WORDS).slice(0, 3).toUpperCase()}-${rng.int(1000, 99_999)}`;
    else s = words(rng, 2);
    return fitLength(s, c, rng);
}

function roundTo(x: number, decimals: number): number {
    const f = 10 ** decimals;
    return Math.round(x * f) / f;
}

export function genNumber(prim: string, c: FieldConstraints, rng: Stream, ctx: GenContext): number {
    const integer = prim === 'int' || prim === 'long';
    if (c.default !== undefined && Number.isFinite(Number(c.default))) return Number(c.default);
    let lo = c.min ?? 0;
    let hi = c.max ?? (integer ? Math.max(lo + 10, 100) : Math.max(lo + 10, 1000));
    if (hi < lo) [lo, hi] = [hi, lo];
    if (integer) return rng.int(Math.ceil(lo), Math.floor(hi));
    // Mildly skewed toward the low end, like most money-shaped columns.
    const u = Math.pow(rng.uniform(), 1.6);
    return roundTo(lo + (hi - lo) * u, ctx.decimals);
}

export function genTemporal(prim: string, c: FieldConstraints, rng: Stream, ctx: GenContext): Date {
    const DAY = 86_400_000;
    let start = ctx.horizon.from.getTime();
    let end = ctx.horizon.to.getTime();
    const asOf = ctx.asOf.getTime();
    switch (c.temporal) {
        case 'past':
            end = Math.min(end, asOf - 1000);
            break;
        case 'pastOrPresent':
            end = Math.min(end, asOf);
            break;
        case 'future':
            start = Math.max(start, asOf + 1000);
            end = Math.max(end, start + 365 * DAY);
            break;
        case 'futureOrPresent':
            start = Math.max(start, asOf);
            end = Math.max(end, start + 365 * DAY);
            break;
    }
    if (end <= start) end = start + DAY;
    const t = start + rng.uniform() * (end - start);
    const d = new Date(t);
    if (prim === 'date') return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    return new Date(Math.floor(t / 1000) * 1000);
}

/** Enum draw honouring a declared default most of the time. */
export function genEnum(enumName: string, c: FieldConstraints, rng: Stream, ctx: GenContext): string {
    const members = ctx.index.enumMembers(enumName);
    if (members.length === 0) return '';
    if (c.default !== undefined && members.includes(c.default)) {
        return rng.boolean(0.85) ? c.default : rng.pick(members);
    }
    return rng.pick(members);
}

export function genBoolean(c: FieldConstraints, rng: Stream): boolean {
    if (c.default !== undefined) {
        const d = c.default === 'true';
        return rng.boolean(0.85) ? d : !d;
    }
    return rng.boolean(0.5);
}

/**
 * Generate a field value. `owner` is the construct that declares the field
 * (used for vocabulary hints). Collections of scalars become arrays; value types
 * become nested objects; entity-typed fields are left to the reference pass.
 */
export function genField(field: FieldModel, owner: ConstructModel, rng: Stream, ctx: GenContext): unknown {
    const c = ctx.index.constraintsOf(field);
    const t = ctx.index.typeOf(field.type);
    if (c.optional && c.default === undefined && rng.boolean(ctx.nullRate)) return null;
    return genOfType(t, field, owner, c, rng, ctx);
}

function genOfType(t: TypeInfo, field: FieldModel, owner: ConstructModel, c: FieldConstraints, rng: Stream, ctx: GenContext): unknown {
    switch (t.kind) {
        case 'primitive':
            switch (t.primitive) {
                case 'string':
                case 'text':
                    return genString(field, c, rng, owner.name);
                case 'int':
                case 'long':
                case 'decimal':
                case 'double':
                case 'float':
                case 'number':
                    return genNumber(t.primitive, c, rng, ctx);
                case 'boolean':
                    return genBoolean(c, rng);
                case 'uuid':
                    return rng.uuid();
                case 'date':
                case 'datetime':
                    return genTemporal(t.primitive, c, rng, ctx);
                case 'time':
                    return `${String(rng.int(0, 23)).padStart(2, '0')}:${String(rng.int(0, 59)).padStart(2, '0')}:00`;
                case 'duration':
                    return `PT${rng.int(1, 48)}H`;
            }
            return null;
        case 'enum':
            return genEnum(t.name, c, rng, ctx);
        case 'value': {
            const vt = ctx.index.values.get(t.name);
            return vt ? genValue(vt, rng, ctx) : null;
        }
        case 'collection': {
            if (!t.element) return [];
            if (t.element.kind === 'value' || t.element.kind === 'entity') return undefined; // child table, handled by the planner
            const n = rng.int(0, 3);
            const out: unknown[] = [];
            for (let i = 0; i < n; i++) out.push(genOfType(t.element, field, owner, { raw: [] }, rng, ctx));
            return t.collection === 'set' ? [...new Set(out.map(String))] : out;
        }
        case 'entity':
            return undefined; // reference, handled by the reference pass
        case 'map':
            return {};
        default:
            return null;
    }
}

/**
 * Compose a value type: generate its fields, then make its own invariants hold.
 * Equalities with an evaluable right-hand side are derived; bounds are clipped;
 * anything else is checked and regenerated a few times, then left as is.
 */
export function genValue(vt: ConstructModel, rng: Stream, ctx: GenContext, pinned: Record<string, unknown> = {}): Record<string, unknown> {
    for (let attempt = 0; attempt < 6; attempt++) {
        const row: Record<string, unknown> = {};
        for (const f of vt.fields ?? []) {
            if (f.name in pinned) {
                row[f.name] = pinned[f.name];
                continue;
            }
            const v = genField(f, vt, rng, ctx);
            if (v !== undefined) row[f.name] = v;
        }
        if (applyValueInvariants(vt, row, ctx, pinned)) return row;
    }
    const row: Record<string, unknown> = {};
    for (const f of vt.fields ?? []) row[f.name] = f.name in pinned ? pinned[f.name] : genField(f, vt, rng, ctx);
    return row;
}

/**
 * Make a construct's own invariants hold on one row. Equalities with an
 * evaluable right-hand side are derived; `lhs = a * b` with lhs pinned is solved
 * for an integer factor; bounds are clipped; anything else is only evaluated.
 * Paths may be prefixed by the construct name or an invariant parameter bound to
 * it (`order.totalAmount.amount` in `minimumOrderAmount(order: Order)`).
 * Returns true when every evaluable invariant holds afterwards.
 */
export function applyValueInvariants(vt: ConstructModel, row: Record<string, unknown>, ctx: GenContext, pinned: Record<string, unknown> = {}): boolean {
    let ok = true;
    for (const inv of vt.invariants ?? []) {
        const params = (inv.params ?? []).map(p => p.split(':').map(x => x.trim()) as [string, string]);
        const roots: Record<string, unknown> = {};
        for (const [name, type] of params) if (type === vt.name) roots[name] = row;
        const scope = rowScope(row, { entity: vt.name, roots });
        const own = (path: string): string[] | undefined => {
            const s = path.split('.');
            const param = params.find(([name]) => name === s[0]);
            if (param) return param[1] === vt.name && s.length > 1 ? s.slice(1) : undefined;
            if (s.length > 1 && (s[0] === vt.name || s[0] === lowerFirst(vt.name))) return s.slice(1);
            return s;
        };
        const node = parseExpr(inv.expression);
        const eq = asEquality(node);
        if (eq) {
            const lhs = own(eq.lhs);
            if (lhs) {
                if (!(lhs[0] in pinned)) {
                    const v = evaluate(eq.rhs, scope, ctx.asOf);
                    if (v !== undefined) {
                        setPath(row, lhs, typeof v === 'number' ? Number(v.toFixed(ctx.decimals + 2)) : v);
                        continue;
                    }
                } else if (solveProduct(vt, row, lhs, eq.rhs, ctx, scope, own)) {
                    continue;
                }
            }
        }
        const b = asBound(node);
        if (b) {
            const bp = own(b.path);
            if (bp && !(bp[0] in pinned)) {
                const cur = getPath(row, bp);
                if (typeof cur === 'number') {
                    let v = cur;
                    if ((b.op === '>' && !(v > b.value)) || (b.op === '>=' && !(v >= b.value))) v = b.op === '>' ? b.value + 1 : b.value;
                    if ((b.op === '<' && !(v < b.value)) || (b.op === '<=' && !(v <= b.value))) v = b.op === '<' ? b.value - 1 : b.value;
                    if (v !== cur) setPath(row, bp, v);
                    continue;
                }
            }
        }
        const r = evaluate(node, scope, ctx.asOf);
        if (r === false) ok = false;
    }
    return ok;
}

/**
 * `lhs = a * b` with lhs pinned: pick b (an integer field) among divisors of lhs
 * in integer units within b's bounds, then a = lhs / b. Keeps the equality exact
 * in cents. Returns false when the shape does not match.
 */
function solveProduct(vt: ConstructModel, row: Record<string, unknown>, lhs: string[], rhs: Node, ctx: GenContext, scope: Scope, own: (p: string) => string[] | undefined): boolean {
    if (rhs.k !== 'bin' || rhs.op !== '*' || rhs.left.k !== 'path' || rhs.right.k !== 'path') return false;
    const target = getPath(row, lhs);
    if (typeof target !== 'number') return false;
    const units = Math.round(target * 10 ** ctx.decimals);
    const sides = [own(rhs.right.path), own(rhs.left.path)];
    if (!sides[0] || !sides[1]) return false;
    for (let i = 0; i < 2; i++) {
        const factorPath = sides[i]!;
        const otherPath = sides[1 - i]!;
        const field = ctx.index.fieldOf(vt, factorPath[0]);
        if (!field || factorPath.length !== 1) continue;
        const t = ctx.index.typeOf(field.type);
        if (t.kind !== 'primitive' || (t.primitive !== 'int' && t.primitive !== 'long')) continue;
        const c = ctx.index.constraintsOf(field);
        const lo = Math.max(1, Math.ceil(c.min ?? 1));
        const hi = Math.max(lo, Math.min(Math.floor(c.max ?? 6), 6));
        const current = getPath(row, factorPath);
        let q = 1;
        if (units !== 0) {
            const divisors: number[] = [];
            for (let d = lo; d <= hi; d++) if (units % d === 0) divisors.push(d);
            if (divisors.length === 0) divisors.push(1);
            if (typeof current === 'number' && divisors.includes(current)) q = current;
            else {
                const below = divisors.filter(d => typeof current === 'number' && d <= current);
                q = below.length ? below[below.length - 1] : divisors[0];
            }
        } else {
            q = lo;
        }
        setPath(row, factorPath, q);
        setPath(row, otherPath, units / q / 10 ** ctx.decimals);
        void scope;
        return true;
    }
    return false;
}

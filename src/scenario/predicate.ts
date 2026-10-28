/**
 * The predicate of a rate: atoms over one entity's enum and boolean columns,
 * combined with `and`, `or`, `not` and parentheses.
 *
 *   Order.channel = web
 *   Order.express                      a boolean column, true
 *   Order.express = false
 *   Order.channel != web and not (Order.express or Order.gift)
 *
 * `.synth` writes it as an expression, the JSON and YAML documents as a string;
 * the planner reads it here, and the printer writes it back in one spelling.
 */
export type Predicate =
    | { k: 'atom'; path: string; op?: '=' | '!='; value?: string | boolean }
    | { k: 'not'; operand: Predicate }
    | { k: 'and' | 'or'; left: Predicate; right: Predicate };

export class PredicateError extends Error {}

const TOKEN = /\s*(\(|\)|!=|=|[A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*|"[^"]*"|'[^']*')/y;

function tokenize(text: string): string[] {
    const out: string[] = [];
    TOKEN.lastIndex = 0;
    let at = 0;
    while (at < text.length) {
        if (/^\s*$/.test(text.slice(at))) break;
        TOKEN.lastIndex = at;
        const m = TOKEN.exec(text);
        if (!m) throw new PredicateError(`cannot read "${text.slice(at).trim()}"`);
        out.push(m[1]);
        at = TOKEN.lastIndex;
    }
    return out;
}

export function parsePredicate(text: string): Predicate {
    const tokens = tokenize(text);
    let i = 0;
    const peek = () => tokens[i];
    const take = (t?: string) => {
        const v = tokens[i];
        if (t !== undefined && v !== t) throw new PredicateError(`expected "${t}"${v === undefined ? ' at the end' : ` before "${v}"`}`);
        i++;
        return v;
    };
    const or = (): Predicate => {
        let left = and();
        while (peek() === 'or') {
            take();
            left = { k: 'or', left, right: and() };
        }
        return left;
    };
    const and = (): Predicate => {
        let left = not();
        while (peek() === 'and') {
            take();
            left = { k: 'and', left, right: not() };
        }
        return left;
    };
    const not = (): Predicate => {
        if (peek() === 'not') {
            take();
            return { k: 'not', operand: not() };
        }
        return atom();
    };
    const atom = (): Predicate => {
        const t = peek();
        if (t === undefined) throw new PredicateError('a condition is missing');
        if (t === '(') {
            take('(');
            const inner = or();
            take(')');
            return inner;
        }
        if (!/^[A-Za-z_]/.test(t) || ['and', 'or', 'not'].includes(t)) throw new PredicateError(`expected a path before "${t}"`);
        take();
        if (peek() === '=' || peek() === '!=') {
            const op = take() as '=' | '!=';
            const v = take();
            if (v === undefined) throw new PredicateError(`a value is missing after "${op}"`);
            const value = v === 'true' ? true : v === 'false' ? false : v.replace(/^["']|["']$/g, '');
            return { k: 'atom', path: t, op, value };
        }
        return { k: 'atom', path: t };
    };
    const p = or();
    if (i < tokens.length) throw new PredicateError(`unexpected "${tokens[i]}"`);
    return p;
}

/** One spelling: single spaces, parentheses only where `or` sits under `and` or `not`. */
export function renderPredicate(p: Predicate, parent?: 'and' | 'or' | 'not'): string {
    switch (p.k) {
        case 'atom':
            return p.op === undefined ? p.path : `${p.path} ${p.op} ${String(p.value)}`;
        case 'not':
            return `not ${renderPredicate(p.operand, 'not')}`;
        case 'and':
        case 'or': {
            const s = `${renderPredicate(p.left, p.k)} ${p.k} ${renderPredicate(p.right, p.k)}`;
            return parent === 'not' || (parent === 'and' && p.k === 'or') ? `(${s})` : s;
        }
    }
}

/** Every atom, left to right. */
export function atomsOf(p: Predicate, out: Extract<Predicate, { k: 'atom' }>[] = []): Extract<Predicate, { k: 'atom' }>[] {
    if (p.k === 'atom') out.push(p);
    else if (p.k === 'not') atomsOf(p.operand, out);
    else {
        atomsOf(p.left, out);
        atomsOf(p.right, out);
    }
    return out;
}

/** Evaluate with each atom's truth given. */
export function evalPredicate(p: Predicate, atom: (a: Extract<Predicate, { k: 'atom' }>) => boolean): boolean {
    switch (p.k) {
        case 'atom':
            return atom(p);
        case 'not':
            return !evalPredicate(p.operand, atom);
        case 'and':
            return evalPredicate(p.left, atom) && evalPredicate(p.right, atom);
        case 'or':
            return evalPredicate(p.left, atom) || evalPredicate(p.right, atom);
    }
}

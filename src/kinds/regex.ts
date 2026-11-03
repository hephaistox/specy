/**
 * Strings that match a field's `pattern(...)`: a reverse-regex generator.
 *
 * It reads the subset of JavaScript regular expressions that DuckDB's RE2 reads
 * the same way: literals and escapes, classes (`[a-z0-9_]`, `[^@]`), `.`, `\d \w
 * \s` and their negations, quantifiers (`* + ? {n} {n,} {n,m}`, lazy or not),
 * groups (`( )`, `(?: )`, `(?<name> )`), alternation and the anchors `^ $`.
 * Anything else (lookaround, backreferences, `\b`, `\p{…}`, which JavaScript
 * reads as a plain `p` without the `u` flag) is refused with the reason: the
 * planner then warns (SYN-W016), generates the field another way, and the
 * certificate asks no SQL question it could not ask faithfully.
 *
 * Every generated string is checked with the JavaScript RegExp before it is
 * returned, so the generator can only fail, never produce a mismatch.
 */
import type { Stream } from '../rng/stream.js';

type Range = [number, number];

export type RegexNode =
    | { t: 'empty' }
    | { t: 'char'; ch: string }
    /** A class: code-point ranges, or everything outside them. `tiers` draws a negated class or a `.` from readable characters first. */
    | { t: 'set'; ranges: Range[]; negated: boolean; readable?: Range[] }
    | { t: 'seq'; items: RegexNode[] }
    | { t: 'alt'; options: RegexNode[] }
    | { t: 'rep'; node: RegexNode; min: number; max: number }
    | { t: 'anchor'; at: 'start' | 'end' };

export class RegexUnsupported extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'RegexUnsupported';
    }
}

const r = (a: string, b = a): Range => [a.codePointAt(0)!, b.codePointAt(0)!];
const DIGIT: Range[] = [r('0', '9')];
const WORD: Range[] = [r('a', 'z'), r('A', 'Z'), r('0', '9'), r('_')];
const SPACE: Range[] = [r(' '), r('\t'), r('\n'), r('\r'), r('\f'), r('\v')];
/** What a negated class or `.` draws from, the first tier with something left. */
const TIERS: Range[][] = [[r('a', 'z'), r('0', '9')], [r('A', 'Z')], [r('-'), r('.'), r('_'), r(' ')], [r('!', '~')]];

/** The parsed pattern, or why synthy cannot generate from it. */
export function parseRegex(pattern: string): RegexNode {
    try {
        new RegExp(pattern);
    } catch (e) {
        throw new RegexUnsupported(`it is not a regular expression (${(e as Error).message})`);
    }
    const p = new Parser(pattern);
    const node = p.alternation();
    if (p.i < pattern.length) throw new RegexUnsupported(`unexpected "${pattern[p.i]}" at ${p.i}`);
    return node;
}

class Parser {
    i = 0;
    constructor(readonly s: string) {}

    private peek(k = 0): string | undefined {
        return this.s[this.i + k];
    }

    alternation(): RegexNode {
        const options = [this.sequence()];
        while (this.peek() === '|') {
            this.i++;
            options.push(this.sequence());
        }
        return options.length === 1 ? options[0] : { t: 'alt', options };
    }

    private sequence(): RegexNode {
        const items: RegexNode[] = [];
        while (this.i < this.s.length && this.peek() !== '|' && this.peek() !== ')') {
            const atom = this.atom();
            items.push(this.quantified(atom));
        }
        return items.length === 0 ? { t: 'empty' } : items.length === 1 ? items[0] : { t: 'seq', items };
    }

    private quantified(atom: RegexNode): RegexNode {
        let min: number;
        let max: number;
        const c = this.peek();
        if (c === '*') [min, max] = [0, Infinity];
        else if (c === '+') [min, max] = [1, Infinity];
        else if (c === '?') [min, max] = [0, 1];
        else if (c === '{') {
            const m = /^\{(\d+)(?:(,)(\d*))?\}/.exec(this.s.slice(this.i));
            if (!m) return atom; // not a quantifier: the `{` is a literal, read by the next atom
            min = Number(m[1]);
            max = m[2] ? (m[3] ? Number(m[3]) : Infinity) : min;
            this.i += m[0].length - 1;
        } else return atom;
        this.i++;
        if (this.peek() === '?') this.i++; // lazy: matches the same strings
        if (atom.t === 'anchor') throw new RegexUnsupported('a quantified anchor');
        return { t: 'rep', node: atom, min, max };
    }

    private atom(): RegexNode {
        const c = this.s[this.i++];
        switch (c) {
            case '(':
                return this.group();
            case '[':
                return this.cls();
            case '.':
                return { t: 'set', ranges: [r('\n'), r('\r'), r(' '), r(' ')], negated: true };
            case '^':
                return { t: 'anchor', at: 'start' };
            case '$':
                return { t: 'anchor', at: 'end' };
            case '\\':
                return this.escape(false) as RegexNode;
            case '*':
            case '+':
            case '?':
                throw new RegexUnsupported(`nothing to repeat at ${this.i - 1}`);
            default:
                if (c === '{' && /^\d+(,\d*)?\}/.test(this.s.slice(this.i))) throw new RegexUnsupported(`nothing to repeat at ${this.i - 1}`);
                return { t: 'char', ch: c };
        }
    }

    private group(): RegexNode {
        if (this.peek() === '?') {
            const head = this.s.slice(this.i, this.i + 3);
            if (head.startsWith('?:')) this.i += 2;
            else if (/^\?<[A-Za-z_$]/.test(this.s.slice(this.i))) {
                const end = this.s.indexOf('>', this.i);
                this.i = end + 1;
            } else if (head.startsWith('?=') || head.startsWith('?!')) throw new RegexUnsupported('a lookahead');
            else if (head === '?<=' || head === '?<!') throw new RegexUnsupported('a lookbehind');
            else throw new RegexUnsupported(`the group syntax "(${head}"`);
        }
        const inner = this.alternation();
        if (this.s[this.i++] !== ')') throw new RegexUnsupported('an unclosed group');
        return inner;
    }

    /** An escape outside a class (`inClass` false) or inside one: a node, or ranges. */
    private escape(inClass: true): Range[];
    private escape(inClass: false): RegexNode;
    private escape(inClass: boolean): RegexNode | Range[] {
        const c = this.s[this.i++];
        if (c === undefined) throw new RegexUnsupported('a trailing backslash');
        const set = (ranges: Range[], negated: boolean, readable?: Range[]): RegexNode | Range[] => {
            if (inClass) {
                if (negated) throw new RegexUnsupported(`\\${c} inside a class`);
                return ranges;
            }
            return { t: 'set', ranges, negated, ...(readable ? { readable } : {}) };
        };
        const lit = (ch: string): RegexNode | Range[] => (inClass ? [r(ch)] : { t: 'char', ch });
        switch (c) {
            case 'd':
                return set(DIGIT, false);
            case 'D':
                return set(DIGIT, true);
            // \w alone draws lowercase letters and digits: a valid and readable subset
            case 'w':
                return set(WORD, false, [r('a', 'z'), r('0', '9')]);
            case 'W':
                return set(WORD, true);
            case 's':
                return set(SPACE, false, [r(' ')]);
            case 'S':
                return set(SPACE, true);
            case 'n':
                return lit('\n');
            case 't':
                return lit('\t');
            case 'r':
                return lit('\r');
            case 'f':
                return lit('\f');
            case 'v':
                return lit('\v');
            case 'x': {
                const m = /^[0-9a-fA-F]{2}/.exec(this.s.slice(this.i));
                if (!m) throw new RegexUnsupported('a malformed \\x escape');
                this.i += 2;
                return lit(String.fromCharCode(parseInt(m[0], 16)));
            }
            case 'u': {
                const m = /^[0-9a-fA-F]{4}/.exec(this.s.slice(this.i));
                if (!m) throw new RegexUnsupported('a malformed \\u escape');
                this.i += 4;
                return lit(String.fromCharCode(parseInt(m[0], 16)));
            }
            case 'b':
                if (inClass) return lit('\b');
                throw new RegexUnsupported('a word boundary (\\b)');
            case 'B':
                throw new RegexUnsupported('a non-boundary (\\B)');
            case 'p':
            case 'P':
                throw new RegexUnsupported(`\\${c}, which JavaScript without the u flag reads as "${c}" and DuckDB as a Unicode class`);
            case 'k':
                throw new RegexUnsupported('a named backreference');
            case 'c':
                throw new RegexUnsupported('a control escape (\\c)');
            default:
                if (/[1-9]/.test(c)) throw new RegexUnsupported(`a backreference (\\${c})`);
                if (c === '0') throw new RegexUnsupported('an octal or null escape (\\0)');
                // letters and digits escape differently in RE2; punctuation is itself everywhere
                if (/[A-Za-z0-9_]/.test(c)) throw new RegexUnsupported(`the escape \\${c}`);
                return lit(c);
        }
    }

    private cls(): RegexNode {
        let negated = false;
        if (this.peek() === '^') {
            negated = true;
            this.i++;
        }
        const ranges: Range[] = [];
        let first = true;
        for (;;) {
            if (this.i >= this.s.length) throw new RegexUnsupported('an unclosed class');
            const c = this.s[this.i];
            if (c === ']' && !first) {
                this.i++;
                break;
            }
            if (c === ']' && first) throw new RegexUnsupported(negated ? 'the class [^]' : 'the empty class []');
            first = false;
            const lo = this.classAtom();
            if (this.peek() === '-' && this.peek(1) !== ']' && this.peek(1) !== undefined && lo.length === 1 && lo[0][0] === lo[0][1]) {
                this.i++;
                const hi = this.classAtom();
                if (hi.length !== 1 || hi[0][0] !== hi[0][1]) throw new RegexUnsupported('a range ending in a class');
                if (hi[0][0] < lo[0][0]) throw new RegexUnsupported('a range out of order');
                ranges.push([lo[0][0], hi[0][0]]);
            } else ranges.push(...lo);
        }
        return { t: 'set', ranges, negated };
    }

    private classAtom(): Range[] {
        const c = this.s[this.i++];
        if (c === '\\') return this.escape(true);
        if (c === '[' && /^[:.=]/.test(this.peek() ?? '')) throw new RegexUnsupported('a POSIX class, which DuckDB reads and JavaScript does not');
        const cp = c.codePointAt(0)!;
        if (cp > 0xffff) this.i++;
        return [[cp, cp]];
    }
}

/** Shortest and longest match, in code points (Infinity when unbounded). */
export function lengthRange(n: RegexNode): [number, number] {
    switch (n.t) {
        case 'empty':
        case 'anchor':
            return [0, 0];
        case 'char':
        case 'set':
            return [1, 1];
        case 'seq':
            return n.items.map(lengthRange).reduce(([a, b], [c, d]) => [a + c, b + d], [0, 0]);
        case 'alt': {
            const rs = n.options.map(lengthRange);
            return [Math.min(...rs.map(x => x[0])), Math.max(...rs.map(x => x[1]))];
        }
        case 'rep': {
            const [a, b] = lengthRange(n.node);
            return [a * n.min, n.max === Infinity ? (b === 0 ? 0 : Infinity) : b * n.max];
        }
    }
}

/**
 * The literal every match starts with, for a pattern anchored at `^`: `FR` for
 * `^FR\d{2}…`, `+33 ` for `^\+33 \d…`. A kind reads it to choose a country.
 */
export function fixedPrefix(n: RegexNode): string {
    const items = n.t === 'seq' ? n.items : [n];
    if (items[0]?.t !== 'anchor' || items[0].at !== 'start') return '';
    let out = '';
    for (const it of items.slice(1)) {
        if (it.t === 'char') out += it.ch;
        else if (it.t === 'rep' && it.node.t === 'char' && it.min === it.max) out += it.node.ch.repeat(it.min);
        else break;
    }
    return out;
}

function size(ranges: Range[]): number {
    return ranges.reduce((s, [a, b]) => s + (b - a + 1), 0);
}

function nth(ranges: Range[], k: number): string {
    for (const [a, b] of ranges) {
        const span = b - a + 1;
        if (k < span) return String.fromCodePoint(a + k);
        k -= span;
    }
    return String.fromCodePoint(ranges[ranges.length - 1][1]);
}

function minus(base: Range[], out: Range[]): Range[] {
    let cur = base.map(x => [...x] as Range);
    for (const [a, b] of out) {
        const next: Range[] = [];
        for (const [c, d] of cur) {
            if (b < c || a > d) next.push([c, d]);
            else {
                if (c < a) next.push([c, a - 1]);
                if (b < d) next.push([b + 1, d]);
            }
        }
        cur = next;
    }
    return cur;
}

/** What a class draws from: a positive class itself (or its readable subset), a negated one the first tier it leaves something of. */
function drawable(n: Extract<RegexNode, { t: 'set' }>): Range[] {
    if (!n.negated) return n.readable ?? n.ranges;
    for (const tier of TIERS) {
        const left = minus(tier, n.ranges);
        if (size(left) > 0) return left;
    }
    return [];
}

/** Repetitions an unbounded quantifier may add beyond its minimum, per attempt: short first, then shorter or longer. */
const EXTRA_CAPS = [6, 3, 1, 10, 0, 16, 24, 2, 40, 64];

const ranges = new WeakMap<RegexNode, [number, number]>();
const rangeOf = (n: RegexNode): [number, number] => {
    let hit = ranges.get(n);
    if (!hit) ranges.set(n, (hit = lengthRange(n)));
    return hit;
};

/**
 * Append a match of `n` to `out` (one code point per element), aiming for a
 * length in [lo, hi]: a sequence shares its budget among its items, a
 * quantifier repeats as often as the budget allows, an alternation picks an
 * option that fits. The budget is a target; the caller checks the result.
 */
function gen(n: RegexNode, rng: Stream, cap: number, lo: number, hi: number, out: string[]): void {
    switch (n.t) {
        case 'empty':
        case 'anchor':
            return;
        case 'char':
            out.push(n.ch);
            return;
        case 'set': {
            const rs = drawable(n);
            const k = size(rs);
            if (k === 0) throw new RegexUnsupported('a class nothing can match');
            out.push(nth(rs, Math.floor(rng.uniform() * k)));
            return;
        }
        case 'seq': {
            const start = out.length;
            const rs = n.items.map(rangeOf);
            // what the items after each one need at least and can give at most (sums, not differences: Infinity - Infinity is NaN)
            const restMin = new Array<number>(rs.length).fill(0);
            const restMax = new Array<number>(rs.length).fill(0);
            for (let i = rs.length - 2; i >= 0; i--) {
                restMin[i] = restMin[i + 1] + rs[i + 1][0];
                restMax[i] = restMax[i + 1] + rs[i + 1][1];
            }
            n.items.forEach((it, i) => {
                const used = out.length - start;
                gen(it, rng, cap, Math.max(rs[i][0], lo - used - restMax[i]), Math.min(rs[i][1], hi - used - restMin[i]), out);
            });
            return;
        }
        case 'alt': {
            const fits = n.options.filter(o => {
                const [a, b] = rangeOf(o);
                return a <= hi && b >= lo;
            });
            const from = fits.length ? fits : n.options;
            gen(from[Math.floor(rng.uniform() * from.length)], rng, cap, lo, hi, out);
            return;
        }
        case 'rep': {
            const [a, b] = rangeOf(n.node);
            let tMin = n.min;
            let tMax = n.max === Infinity ? n.min + cap : n.max;
            if (b > 0 && Number.isFinite(b) && lo > 0) tMin = Math.max(tMin, Math.min(n.max, Math.ceil(lo / b)));
            if (a > 0 && Number.isFinite(hi)) tMax = Math.min(tMax, Math.floor(hi / a));
            if (tMax < tMin) tMax = tMin;
            const times = tMin + Math.floor(rng.uniform() * (tMax - tMin + 1));
            const start = out.length;
            for (let i = 0; i < times; i++) {
                const left = times - i - 1;
                const used = out.length - start;
                gen(n.node, rng, cap, Math.max(a, lo - used - left * b), Math.min(b, hi - used - left * a), out);
            }
            return;
        }
    }
}

export interface Lengths {
    minLength?: number;
    maxLength?: number;
}


/** A compiled pattern: generates strings the JavaScript RegExp accepts, within the field's lengths. */
export class PatternGenerator {
    readonly node: RegexNode;
    readonly re: RegExp;
    readonly prefix: string;
    readonly lengths: [number, number];

    constructor(readonly pattern: string) {
        this.node = parseRegex(pattern);
        this.re = new RegExp(pattern);
        this.prefix = fixedPrefix(this.node);
        this.lengths = lengthRange(this.node);
    }

    /** A matching string, or undefined when none fits the lengths in a few attempts. */
    generate(rng: Stream, lengths: Lengths = {}): string | undefined {
        for (const cap of EXTRA_CAPS) {
            const out: string[] = [];
            gen(this.node, rng, cap, lengths.minLength ?? 0, lengths.maxLength ?? Infinity, out);
            const s = out.join('');
            const k = out.length;
            if (lengths.minLength !== undefined && k < lengths.minLength) continue;
            if (lengths.maxLength !== undefined && k > lengths.maxLength) continue;
            if (this.re.test(s)) return s;
        }
        return undefined;
    }
}

const compiled = new Map<string, PatternGenerator | RegexUnsupported>();

/** The generator of a pattern, or why there is none (memoised: a domain repeats its patterns). */
export function patternGenerator(pattern: string): PatternGenerator | RegexUnsupported {
    let hit = compiled.get(pattern);
    if (!hit) {
        try {
            hit = new PatternGenerator(pattern);
        } catch (e) {
            if (!(e instanceof RegexUnsupported)) throw e;
            hit = e;
        }
        if (compiled.size > 256) compiled.clear();
        compiled.set(pattern, hit);
    }
    return hit;
}

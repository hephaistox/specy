/**
 * Generative grammars for text fields, in the Tracery style: a symbol expands
 * to one of its rules, a rule is a text in which `#symbol#` names another
 * symbol, and `#symbol.capitalize#` applies a modifier to the expansion. The
 * engine expands a start symbol from the value's own forked stream, so a
 * grammar changes text columns only and the same seed gives the same text.
 *
 * A grammar may name the row's person and place: `#first#`, `#last#`, `#city#`,
 * `#region#`, `#country#`; and the pack's words: `#word#`, `#noun#`, `#line#`,
 * `#company#`; `#number#` is a whole number in 1..999. A grammar's own symbol
 * of the same name wins. A language model may write the grammar once, as data;
 * the engine expands it as many times as there are rows.
 */
import type { Stream } from '../rng/stream.js';
import { pickAt, type Persona } from './index.js';

export const MODIFIERS = ['capitalize', 'capitalizeAll', 'lower', 'upper', 'a', 's'] as const;
export type Modifier = (typeof MODIFIERS)[number];

export const BUILT_IN_SYMBOLS = ['first', 'last', 'city', 'region', 'country', 'word', 'noun', 'line', 'company', 'number'] as const;

export interface CompiledGrammar {
    rules: Map<string, string[]>;
}

/** The deepest nesting of symbols an expansion follows; past it a symbol expands to nothing. */
const MAX_DEPTH = 32;
const REF = /#([A-Za-z_][A-Za-z0-9_-]*)((?:\.[A-Za-z]+)*)#/g;
const ESCAPED = '\u0000';

/** Read a grammar document; the problems say why it is not one. */
export function compileGrammar(rules: unknown): { grammar?: CompiledGrammar; problems: string[] } {
    const problems: string[] = [];
    if (!rules || typeof rules !== 'object' || Array.isArray(rules)) return { problems: ['a grammar is a JSON object: each key a symbol, each value a list of rules (texts)'] };
    const map = new Map<string, string[]>();
    for (const [symbol, list] of Object.entries(rules as Record<string, unknown>)) {
        if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(symbol)) {
            problems.push(`"${symbol}" is not a symbol name (letters, digits, _ and -)`);
            continue;
        }
        const texts = typeof list === 'string' ? [list] : list;
        if (!Array.isArray(texts) || texts.length === 0 || texts.some(t => typeof t !== 'string')) {
            problems.push(`symbol "${symbol}" must hold a non-empty list of texts`);
            continue;
        }
        map.set(symbol, texts as string[]);
    }
    const known = new Set<string>([...map.keys(), ...BUILT_IN_SYMBOLS]);
    for (const [symbol, texts] of map) {
        for (const text of texts) {
            for (const m of text.replace(/\\#/g, ESCAPED).matchAll(REF)) {
                if (!known.has(m[1])) problems.push(`symbol "${symbol}" names "#${m[1]}#", which the grammar does not define (built-ins: ${BUILT_IN_SYMBOLS.join(', ')})`);
                for (const mod of m[2].split('.').filter(Boolean)) if (!(MODIFIERS as readonly string[]).includes(mod)) problems.push(`symbol "${symbol}" applies ".${mod}", which is not a modifier (${MODIFIERS.join(', ')})`);
            }
            if (/(^|[^\\])#[^#]*$/.test(text) && (text.match(/#/g) ?? []).length % 2 === 1) problems.push(`symbol "${symbol}" has an unmatched # in "${text}" (write \\# for a literal #)`);
        }
    }
    return problems.length ? { problems: [...new Set(problems)] } : { grammar: { rules: map }, problems: [] };
}

/** Expand `start` (a symbol of the grammar, or a built-in) with the stream's draws and the row's persona. */
export function expandGrammar(g: CompiledGrammar, start: string, rng: Stream, persona: Persona): string {
    return expand(g, start, rng, persona, 0).replace(new RegExp(ESCAPED, 'g'), '#');
}

function expand(g: CompiledGrammar, symbol: string, rng: Stream, persona: Persona, depth: number): string {
    const options = g.rules.get(symbol);
    if (!options) return builtIn(symbol, rng, persona) ?? `((${symbol}))`;
    if (depth > MAX_DEPTH) return '';
    const text = pickAt(options, rng.uniform()).replace(/\\#/g, ESCAPED);
    return text.replace(REF, (_, sym: string, mods: string) => {
        let out = expand(g, sym, rng, persona, depth + 1);
        for (const mod of mods.split('.').filter(Boolean)) out = modify(out, mod as Modifier);
        return out;
    });
}

function builtIn(symbol: string, rng: Stream, p: Persona): string | undefined {
    switch (symbol) {
        case 'first':
            return p.first;
        case 'last':
            return p.last;
        case 'city':
            return p.place.city;
        case 'region':
            return p.place.region ?? p.place.city;
        case 'country':
            return p.lexicon.country;
        case 'word':
            return pickAt(p.text.words, rng.uniform());
        case 'noun':
            return pickAt(p.text.productNouns, rng.uniform());
        case 'line':
            return pickAt(p.text.productLines, rng.uniform());
        case 'company':
            return pickAt(p.lexicon.companyNames, rng.uniform());
        case 'number':
            return String(1 + Math.floor(rng.uniform() * 999));
        default:
            return undefined;
    }
}

export function modify(s: string, mod: Modifier): string {
    switch (mod) {
        case 'capitalize':
            return s.length ? s[0].toUpperCase() + s.slice(1) : s;
        case 'capitalizeAll':
            return s.replace(/(^|\s)(\S)/g, (_, sp: string, ch: string) => sp + ch.toUpperCase());
        case 'lower':
            return s.toLowerCase();
        case 'upper':
            return s.toUpperCase();
        case 'a':
            return s.length ? `${/^[aeiouAEIOU]/.test(s) ? 'an' : 'a'} ${s}` : s;
        case 's':
            if (!s.length) return s;
            if (/(s|x|z|ch|sh)$/i.test(s)) return `${s}es`;
            if (/[^aeiou]y$/i.test(s)) return `${s.slice(0, -1)}ies`;
            return `${s}s`;
        default:
            return s;
    }
}

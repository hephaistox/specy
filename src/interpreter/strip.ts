/**
 * Erasable TypeScript to JavaScript, the same in every host (docs/OPERATION_SEMANTICS.md R11.2, R11.5): a stub is
 * written in TypeScript whose types can be removed without changing what it does, and runs once they are. The
 * types are removed by sucrase's TypeScript transform, pure JavaScript, so that Node and the browser's Web Worker
 * strip a stub alike (`stripTypes` is exported by the bundle). What a compiler would turn into code rather than
 * remove is refused, with the reason the step's `stub-error` gives: an enum, a namespace that holds code, a
 * parameter property, a decorator, an import alias, `export =`.
 */
import { transform } from 'sucrase';
import { parse, type SucraseToken } from 'sucrase/dist/parser/index.js';
import { TokenType as T } from 'sucrase/dist/parser/tokenizer/types.js';
import { ContextualKeyword as K } from 'sucrase/dist/parser/tokenizer/keywords.js';

const notErasable = (what: string) => new Error(`it uses ${what}, which is not erasable TypeScript`);

/** Why a stub's source is not erasable TypeScript, from its tokens; undefined when it is. */
function nonErasable(tokens: readonly SucraseToken[]): string | undefined {
    const MODIFIERS = new Set([K._public, K._private, K._protected, K._readonly, K._override]);
    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        const prev = tokens[i - 1];
        const next = tokens[i + 1];
        // an enum, `const enum` included; `declare enum` is a type
        if (t.type === T._enum && !t.isType) return 'an enum';
        // a decorator
        if (t.type === T.at && !t.isType) return 'a decorator';
        // `import x = require(…)`, `import x = N.y`
        if (t.type === T._import && next?.type === T.name && tokens[i + 2]?.type === T.eq && next.contextualKeyword !== K._type) return 'an import alias (import … = …)';
        // `export = value`
        if (t.type === T._export && next?.type === T.eq) return 'export =';
        // a namespace or a module that holds code; `declare namespace`, and one of types only, are types
        if (t.type === T.name && (t.contextualKeyword === K._namespace || t.contextualKeyword === K._module) && (next?.type === T.name || next?.type === T.string) && prev?.contextualKeyword !== K._declare && prev?.type !== T.dot) {
            let j = i + 1;
            while (j < tokens.length && tokens[j].type !== T.braceL) j++;
            let depth = 0;
            for (let k = j; k < tokens.length; k++) {
                const x = tokens[k];
                if (x.type === T.braceL) depth++;
                else if (x.type === T.braceR && --depth === 0) break;
                const declared = x.type === T._const || x.type === T._let || x.type === T._var || x.type === T._function || x.type === T._class || x.type === T._enum;
                if (declared && tokens[k - 1]?.contextualKeyword !== K._declare) return 'a namespace that holds code';
            }
        }
        // a parameter property: `constructor(private x: number)`
        if (t.type === T.name && t.contextualKeyword === K._constructor && next?.type === T.parenL) {
            let depth = 0;
            for (let k = i + 1; k < tokens.length; k++) {
                const x = tokens[k];
                if (x.type === T.parenL || x.type === T.bracketL || x.type === T.braceL) depth++;
                else if (x.type === T.parenR || x.type === T.bracketR || x.type === T.braceR) {
                    if (--depth === 0) break;
                }
                const atParameter = depth === 1 && (tokens[k - 1].type === T.parenL || tokens[k - 1].type === T.comma || MODIFIERS.has(tokens[k - 1].contextualKeyword));
                if (atParameter && MODIFIERS.has(x.contextualKeyword) && !x.isType && [T.name, T.braceL, T.bracketL].includes(tokens[k + 1]?.type ?? -1)) return 'a parameter property';
            }
        }
    }
    return undefined;
}

/**
 * The JavaScript of an erasable TypeScript source: its types, type imports and type exports removed, nothing else
 * changed. Throws an Error whose message is the reason it is refused: "it uses an enum, which is not erasable
 * TypeScript", or "it does not parse: …"; a host refuses the stub with "the stub of ‹X› cannot run: ‹message›".
 */
export function stripTypes(source: string): string {
    let tokens: SucraseToken[];
    try {
        tokens = parse(source, false, true, false).tokens;
    } catch (e) {
        throw new Error(`it does not parse: ${e instanceof Error ? e.message : String(e)}`);
    }
    const why = nonErasable(tokens);
    if (why) throw notErasable(why);
    try {
        return transform(source, { transforms: ['typescript'], disableESTransforms: true, keepUnusedImports: true }).code;
    } catch (e) {
        throw new Error(`it does not parse: ${e instanceof Error ? e.message : String(e)}`);
    }
}

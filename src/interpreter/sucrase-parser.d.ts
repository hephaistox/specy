// The parts of sucrase's parser that strip.ts reads (sucrase 3.35.1, pinned): its tokens, to tell erasable
// TypeScript from what a compiler would turn into code. sucrase ships these typings under dist/types only.
declare module 'sucrase/dist/parser/index.js' {
    export interface SucraseToken {
        type: number;
        contextualKeyword: number;
        start: number;
        end: number;
        isType: boolean;
    }
    export function parse(input: string, isJSXEnabled: boolean, isTypeScriptEnabled: boolean, isFlowEnabled: boolean): { tokens: SucraseToken[] };
}
declare module 'sucrase/dist/parser/tokenizer/types.js' {
    export const TokenType: Record<string, number>;
}
declare module 'sucrase/dist/parser/tokenizer/keywords.js' {
    export const ContextualKeyword: Record<string, number>;
}

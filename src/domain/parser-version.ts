/**
 * Synthy reads the JSON that `specy-domain parse` emits and relies on the `kind`
 * discriminators the parser added in 1.1.0. Older output has none: `isDefined`,
 * `in`, `every` or `if` nodes would degrade to truthiness paths and facts would
 * be derived from misread invariants. Such a model is refused up front rather
 * than certified against something the domain never said.
 */
import type { DomainModel } from './model.js';

export const PARSER_NAME = 'specy-domain';
export const MIN_PARSER_VERSION = '1.1.0';

export interface ParserCompatibility {
    ok: boolean;
    /** What the JSON declares, when it declares anything. */
    found?: string;
    message?: string;
    remedy?: string;
}

/** Numeric dotted versions; -1, 0, 1. Pre-release suffixes are ignored. */
export function compareVersions(a: string, b: string): number {
    const parse = (v: string) => v.split('.').map(x => Number.parseInt(x, 10) || 0);
    const pa = parse(a);
    const pb = parse(b);
    for (let i = 0; i < 3; i++) {
        const d = (pa[i] ?? 0) - (pb[i] ?? 0);
        if (d !== 0) return d < 0 ? -1 : 1;
    }
    return 0;
}

export function parserCompatibility(model: DomainModel): ParserCompatibility {
    const p = model.parser;
    const remedy = `Re-parse the .domain with ${PARSER_NAME} ${MIN_PARSER_VERSION} or newer: specy-skill/src/langium/specy-domain → npm run build, then specy-domain parse <file>.`;
    if (!p || typeof p.version !== 'string') {
        return { ok: false, message: `The domain JSON names no parser; synthy needs the output of ${PARSER_NAME} ${MIN_PARSER_VERSION} or newer, which carries the "kind" discriminators the expression reader relies on.`, remedy };
    }
    if (p.name !== PARSER_NAME) {
        return { ok: false, found: `${p.name} ${p.version}`, message: `The domain JSON was written by ${p.name} ${p.version}, not ${PARSER_NAME}.`, remedy };
    }
    if (compareVersions(p.version, MIN_PARSER_VERSION) < 0) {
        return { ok: false, found: p.version, message: `The domain JSON was written by ${PARSER_NAME} ${p.version}; synthy needs ${MIN_PARSER_VERSION} or newer.`, remedy };
    }
    return { ok: true, found: p.version };
}

/**
 * How a published model file is named (proposals/navigator-hosting.md §3.2,
 * §3.16): an organization slug — the unit readers are granted — and a file
 * name with one of the model extensions, a .synth scenario among them. Shared
 * by the handler, the R2 adapter and (as regexes copied verbatim)
 * scripts/publish-models.sh.
 */
export const ORG = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const NAME = /^[A-Za-z0-9._-]+\.(domain|arch|sysreq|synth)$/;

/**
 * A file a .synth scenario reads (word lists, grammars, givens), published beside it with its relative path:
 * one or more folders, then a data file — `trainings.vocab/program-titles.txt`. No segment starts with a dot,
 * so no `..` and nothing hidden. Served by path, never listed (the page fetches what a scenario names).
 */
export const INPUT = /^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)+[A-Za-z0-9_-][A-Za-z0-9._-]*\.(txt|json|csv|ya?ml|jsonl)$/;

/** @returns {"domain" | "arch" | "sysreq" | "synth" | null} */
export const kindOf = name => /** @type {any} */ ((name.match(/\.(domain|arch|sysreq|synth)$/) || [])[1] || null);

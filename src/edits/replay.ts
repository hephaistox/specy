/**
 * Producing a generation again from its recipe and replaying its patches (GENERATION-METAMODEL.md,
 * Provenance and Patch, Replay), and the recipe form a generation is stored in.
 *
 *   produceAgain(generation, domain, { scenario })  → the generation with its individuals, every patch
 *                                                     tried in order: applied, or marked `skipped`
 *   toRecipeForm(generation)                         → the same without individuals, log, checks, same values
 *   canProduceAgain(generation)                      → undefined, or why the recipe cannot give it again
 *
 * The model may be the one the generation was made with or a newer one: a patch that no longer fits the
 * structure is kept, with the reason in `skipped`, and the later ones are tried all the same.
 */
import { DomainIndex } from '../domain/index.js';
import type { DomainModel } from '../domain/model.js';
import { generate } from '../engine/generate.js';
import { GenerationInfeasible } from '../engine/apportion.js';
import { InfeasibleScenario, type Conflict } from '../check/conflicts.js';
import type { Generation } from '../emit/generation.js';
import { toGeneration } from '../emit/generation.js';
import { parseScenario } from '../scenario/load.js';
import type { Scenario } from '../scenario/model.js';
import { applyToIndividuals, finishEdit, order, type Patch } from './apply.js';
import { exactOption } from '../interpreter/index.js';
import { enrichPinned } from '../infer/enrich.js';
import { InferenceLock } from '../infer/lock.js';

export interface ProduceOptions {
    /** The scenario the recipe names: required when it is a file (`recipe.scenario.file`); the inline one otherwise. */
    scenario?: Scenario | Record<string, unknown>;
    /** The produced document's `createdAt`. Default: the stored one. */
    createdAt?: string | Date;
    /** What the caller knows of the model now: its id, its file (relative to the generation file), the SHA-256 of that file. Default: the stored ones. */
    model?: { id?: string; file?: string; sha256?: string };
    /** The checks written before the patches: `facts`, `rules`, or false. Default: those `recipe.options.checks` names, else `facts`. */
    checks?: boolean | 'facts' | 'rules';
    /** Evaluate the checks of what each patch touched again (default true), as `applyPatch` does. */
    evaluate?: boolean;
    /** The lock of the texts a language model wrote (`<scenario>.inferences.jsonl`), or its text: required when the recipe names one. */
    inferences?: InferenceLock | string;
}

export type ProduceResult =
    | { ok: true; generation: Generation; skipped: { patch: number; reason: string }[] }
    /** `conflicts`: what `check` reports when the scenario no longer fits the model; `details`: what the generator says when it finds no rows that fit. */
    | { ok: false; reason: string; conflicts?: Conflict[]; details?: Record<string, unknown> };

/** The checks a recipe's options say it wrote; `facts` when they say nothing. */
function checksOfRecipe(v: unknown): boolean | 'facts' | 'rules' {
    return v === 'none' ? false : v === 'rules' ? 'rules' : 'facts';
}

/** Why the recipe cannot give this generation again, or undefined when it can (Replay). */
export function canProduceAgain(generation: Generation, given: { inferences?: InferenceLock | string | boolean } = {}): string | undefined {
    if (generation.recipe?.tool !== 'specy-synthy') return `its recipe names the tool ${JSON.stringify(generation.recipe?.tool)}, not specy-synthy: synthy cannot run it`;
    // texts a language model wrote (M15) are given again by their lock, never by the recipe alone
    const inferred = inferencesOf(generation);
    if (inferred && (given.inferences === undefined || given.inferences === false)) return `a language model wrote ${inferred.texts} of its texts: the recipe gives them again only with their lock (the scenario's .inferences.jsonl, SHA-256 ${inferred.sha256.slice(0, 12)}…): pass it as \`inferences\``;
    if (generation.parent) return `it is a fork of ${generation.parent.name}: its recipe gives the whole of the parent's log, not the log up to step ${generation.parent.step ?? '?'}`;
    // a default stub answers as the seed draws (R11.6): an exact history's are given again; a written one is not the recipe's
    if ((generation.stubs ?? []).some(s => (s as { author?: string }).author !== 'default')) return 'code stood in for operations in its log (stubs): the recipe does not produce those steps';
    const log = generation.log ?? [];
    // read from the steps' origin (GENERATION-METAMODEL.md, Who added a step): a reader's invocation, run or injection
    const added = log.find(s => s.origin === 'invocation' || s.origin === 'agenda' || s.origin === 'injection');
    if (added) return `step ${added.step} (${added.origin}${added.operation ? ` "${added.operation}"` : ''}) was added by a reader, not by the recipe or the patches: an operation invoked by hand; the generation is extended again by replaying it`;
    // a document written before steps carried their origin: a step after the first edit that is not one
    const firstEdit = log.findIndex(s => s.kind === 'edit');
    const invoked = log.find((s, i) => s.origin === undefined && firstEdit >= 0 && i > firstEdit && s.kind !== 'edit');
    if (invoked) return `step ${invoked.step} (${invoked.kind}${invoked.operation ? ` "${invoked.operation}"` : ''}) is not one the recipe or the patches produce: an operation invoked by hand`;
    return undefined;
}

/** The lock a generation's recipe names, when a language model wrote some of its texts. */
export function inferencesOf(generation: Generation): { sha256: string; model: string; texts: number } | undefined {
    const o = (generation.recipe?.options as { inferences?: { sha256?: unknown; model?: unknown; texts?: unknown } } | undefined)?.inferences;
    return o && typeof o.sha256 === 'string' ? { sha256: o.sha256, model: typeof o.model === 'string' ? o.model : 'model', texts: Number(o.texts ?? 0) } : undefined;
}

/** The generation produced again from its recipe, its patches replayed in order (see the module comment). */
export function produceAgain(generation: Generation, domain: DomainModel | DomainIndex, options: ProduceOptions = {}): ProduceResult {
    const index = domain instanceof DomainIndex ? domain : new DomainIndex(domain);
    const why = canProduceAgain(generation, { inferences: options.inferences });
    if (why) return { ok: false, reason: `the generation cannot be produced again: ${why}` };
    const inferred = inferencesOf(generation);
    const recipe = generation.recipe;
    const raw = options.scenario ?? recipe.scenario?.inline;
    if (!raw) return { ok: false, reason: `its scenario is the file ${recipe.scenario?.file ?? '(unnamed)'}: pass the scenario to produce it again` };
    let scenario: Scenario;
    try {
        scenario = parseScenario(raw);
    } catch (e) {
        return { ok: false, reason: `its scenario cannot be read: ${(e as Error).message}` };
    }
    let base: Generation;
    try {
        let dataset = generate(index, scenario, { seed: recipe.seed });
        if (inferred && options.inferences !== undefined && typeof options.inferences !== 'boolean') {
            const lock = typeof options.inferences === 'string' ? InferenceLock.parse(options.inferences) : options.inferences;
            const pinned = enrichPinned(dataset, lock, { model: inferred.model });
            if (pinned.report.missing) return { ok: false, reason: `the lock given lacks ${pinned.report.missing} of the texts the recipe names (its SHA-256 is ${lock.digest().slice(0, 12)}…, the recipe's ${inferred.sha256.slice(0, 12)}…): their rows would take the fallback` };
            dataset = pinned.dataset;
            // the recipe keeps naming the lock it was made with: a lock that has grown since holds the same texts
            dataset.inferenceLock = inferred;
        }
        base = toGeneration(dataset, index, {
            name: generation.name,
            ...(generation.title !== undefined ? { title: generation.title } : {}),
            ...(generation.description !== undefined ? { description: generation.description } : {}),
            createdAt: options.createdAt ?? generation.createdAt,
            ...(generation.createdBy !== undefined ? { createdBy: generation.createdBy } : {}),
            model: { id: options.model?.id ?? generation.model.id, file: options.model?.file ?? generation.model.file, sha256: options.model?.sha256 ?? generation.model.sha256 },
            scenario: { file: recipe.scenario?.file, sha256: recipe.scenario?.sha256, inline: recipe.scenario?.inline },
            checks: options.checks ?? checksOfRecipe(recipe.options?.checks),
            // a history the interpreter made exact is made exact again (phase 9)
            ...((recipe.options as { history?: string } | undefined)?.history === 'exact' ? { exact: exactOption(index, scenario) } : {}),
        });
    } catch (e) {
        const reason = `the recipe no longer gives instances of this model: ${(e as Error).message.split('\n')[0]}`;
        if (e instanceof InfeasibleScenario) return { ok: false, reason, conflicts: e.conflicts };
        if (e instanceof GenerationInfeasible) return { ok: false, reason, details: e.details };
        return { ok: false, reason };
    }
    // the stored document's own parts: its kind, its view; the patches replayed below
    let cur: Generation = { ...base, kind: generation.kind };
    if (!cur.model.file) delete cur.model.file;
    if (!cur.model.sha256) delete cur.model.sha256;
    const patches: Patch[] = ((generation.patches ?? []) as Patch[]).map(p => {
        const { skipped, ...rest } = p;
        void skipped;
        return { ...rest };
    });
    const skipped: { patch: number; reason: string }[] = [];
    patches.forEach((p, i) => {
        const edit = applyToIndividuals(cur.individuals ?? [], index, p);
        if (!edit.ok) {
            p.skipped = edit.reason;
            skipped.push({ patch: i, reason: edit.reason });
            return;
        }
        cur = finishEdit(cur, index, edit, patches, i, options.evaluate !== false).generation;
    });
    if (patches.length) cur.patches = patches as Generation['patches'];
    if (generation.view) cur.view = generation.view;
    else delete cur.view;
    return { ok: true, generation: order(cur), skipped };
}

/** The recipe form a generation is stored in: no individuals, log, checks or same values; patches and view kept. */
export function toRecipeForm(generation: Generation): { ok: true; generation: Generation } | { ok: false; reason: string } {
    // a recipe that names a lock is stored as any other: the lock is kept beside the scenario
    const why = canProduceAgain(generation, { inferences: true });
    if (why) return { ok: false, reason: `the generation cannot be stored as a recipe: ${why}` };
    const { individuals, log, checks, sameValues, ...rest } = generation;
    void individuals;
    void log;
    void checks;
    void sameValues;
    return { ok: true, generation: order(rest as Generation) };
}


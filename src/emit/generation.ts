/**
 * A dataset written as a generation: the document every Specy tool that deals with
 * instances reads and writes (metamodels `GENERATION-METAMODEL.md`, schema
 * `schema/generation.schema.json`, `https://specy.ai/schemas/generation/1.json`).
 *
 * - `individuals`: every entity row once, its slots under the model's names; value
 *   types nested, references as `{ $ref, id }`, owned collections nested in their
 *   owner (plain objects for value types, individuals for an aggregate's child
 *   entities) and nowhere else.
 * - `log`: one step per command (the transition it took, the events it emitted, the
 *   instance it created, what triggered it), one per rejected command, one per event
 *   no command raised; numbered from 1, never going back in time, causes first.
 *   Commands carry no arguments and the log does not record every field a step set,
 *   so an accepted step is `exact: false` and lists only the changes the model lets
 *   us know: the state field, and the fields a transition sets to `now()`, `today()`
 *   or a literal, as far as they agree with the row's final values.
 * - `checks`: the rollups, products and equalities through a reference the facts
 *   declare, evaluated on each instance; `sameValues` for the equalities that hold.
 *
 * Pure and browser-safe: everything is read from the dataset's columns (`role`,
 * `path`, `target`), its plan summary (`per`) and the model. The same dataset and
 * options give the same document, byte for byte.
 */
import type { ConstructModel, DomainModel, FieldModel, StateMachineModel } from '../domain/model.js';
import { DomainIndex, parseCardinality, type TypeInfo } from '../domain/index.js';
import type { Conflict } from '../check/conflicts.js';
import type { Fact } from '../engine/facts.js';
import { applyPath } from '../engine/walk.js';
import { VERSION } from '../version.js';
import type { Column, ColumnType, Dataset, Table } from './dataset.js';
import { jsonCell } from './json.js';
import { sha256 } from './sha256.js';
import { evaluateChecks, evaluateNextPreconditions, levelOf } from '../rules/checks.js';
import { ownedCollectionName } from '../edits/slots.js';
import { idText, InstanceLookup, sameValue } from './instances.js';

export const GENERATION_SCHEMA_ID = 'https://specy.ai/schemas/generation/1.json';

// ---------------------------------------------------------------------------
// The document
// ---------------------------------------------------------------------------

export interface GenerationRef {
    $ref: string;
    id: string | number;
    $context?: string;
}

export interface GenerationIndividual {
    $entity: string;
    $id: string | number;
    $context?: string;
    $label?: string;
    $partial?: boolean;
    $text?: Record<string, string>;
    [slot: string]: unknown;
}

export interface GenerationChange {
    target: GenerationRef;
    path: string;
    from?: unknown;
    to: unknown;
    /** Who gave a value the model did not compute: `default`, or a stub's operation. */
    by?: string;
}

export interface GenerationEvent {
    id?: string;
    name: string;
    payload?: Record<string, unknown>;
}

export interface GenerationStep {
    step: number;
    at: string;
    kind: 'command' | 'event' | 'refresh' | 'edit';
    outcome?: 'accepted' | 'rejected';
    about?: GenerationRef;
    /** The operation that ran, by its label or name in the model; a step may have one and no command. */
    operation?: string;
    /** The command that triggered it, when the model declares one. */
    command?: { id?: string; name: string; arguments?: Record<string, unknown> };
    transition?: { machine: string; from: string; to: string };
    created?: GenerationRef[];
    /** Instances of their own that no longer exist from this step on, as they were just before it. */
    removed?: GenerationIndividual[];
    changes?: GenerationChange[];
    exact?: boolean;
    events?: GenerationEvent[];
    rejection?: {
        kind?: string;
        precondition?: string;
        condition?: string;
        state?: string;
        /** Kind `not-in-state`: the machine that refused (the first, when several did) and its states the operation leaves from. */
        machine?: string;
        from?: string[];
        reason?: string;
        errorEvent?: string;
        /** The precondition was unknown, not false (R2.8): the bindings unresolved and the paths not held. */
        unknown?: boolean;
        unresolved?: string[];
        /** The paths the precondition read that the document does not hold. */
        notHeld?: string[];
        /** An invariant's name, for kind `invariant`; the field and its constraint, for `malformed` and `constraint`. */
        invariant?: string;
        field?: string;
        constraint?: string;
        /** The other preconditions that failed, in textual order. */
        also?: { precondition: string; condition?: string; reason?: string; unknown?: boolean; unresolved?: string[] }[];
    };
    /** Several transitions (R4.8), each naming its instance when it is not the step's. */
    transitions?: { machine: string; from: string; to: string; about?: GenerationRef }[];
    /** What the model's text says is wrong with what the step did (OPS-D…). */
    defects?: { code: string; message: string }[];
    /** Alert-level invariants the step broke (R5.6). */
    alerts?: { invariant: string; about: GenerationRef; description?: string }[];
    /** What the step read, in the order first read (R12.10): instances, and classes read whole (`{ all: Entity }`). */
    reads?: ({ $ref: string; id: unknown; $context?: string } | { all: string; $context?: string })[];
        /** The stubs and recorded calls the step made, in call order (R11.7). */
    /** A written stub's version that answered a call names it by `stubSha256` (R11.7); left out, the default stub answered. */
    calls?: { target: string; arguments?: unknown; result?: unknown; stub?: string; stubSha256?: string }[];
    /** What the operation returned (R3.13). */
    returned?: unknown;
    /**
     * A refused command a generator made to show that a precondition refuses it: a negative fixture, not history.
     * It has no consequences: no error event, no step caused by it, nothing a replay applies (GENERATION-METAMODEL.md, Probes).
     */
    probe?: true;
    /**
     * What added the step (GENERATION-METAMODEL.md, Who added a step): left out, `recipe`, the generator. A reader's:
     * `invocation` (a command invoked), `agenda` (an item a run executed), `injection` (an external event raised),
     * `edit` (a hand edit; every step of kind `edit`). The recipe's steps come first.
     */
    origin?: 'recipe' | 'invocation' | 'agenda' | 'injection' | 'edit';
    /** A step of kind `refresh`: the read-only entity brought up to date, and the entity it copies. */
    projection?: { entity: string; context?: string; by?: string; source?: { entity: string; context?: string } };
    causedBy?: { step: number; event?: string };
    patch?: number;
    stub?: string;
}

export interface GenerationCheck {
    about: GenerationRef;
    /** The slot or the element of an owned collection the rule is about (`lines[2]`), when not the instance as a whole. */
    path?: string;
    label: string;
    holds: boolean;
    detail?: string;
    source?: { kind: 'invariant' | 'agreement' | 'precondition' | 'derivation' | 'constraint' | 'note'; name?: string };
    /** What the model does when the rule is broken; left out when nothing enforces it (an agreement, a derivation, a note). */
    enforcement?: 'rejection' | 'compensation' | 'alert';
}

export interface GenerationSameValue {
    from: GenerationRef;
    to: GenerationRef;
    pairs: [string, string][];
    label?: string;
}

export interface Generation {
    $schema?: string;
    name: string;
    title?: string;
    description?: string;
    kind: 'dataset' | 'story';
    synthetic: true;
    createdAt: string;
    createdBy?: string;
    model: { id?: string; file?: string; sha256?: string; digest?: string; parser?: { name: string; version: string } };
    recipe: {
        tool: string;
        version: string;
        seed?: string;
        scenario?: { file?: string; sha256?: string; digest?: string; inline?: Record<string, unknown> };
        asOf?: string;
        horizon?: { from: string; to: string };
        /** What else synthy was given that changes what it writes: which checks (`facts`, the writer's; `rules`, `evaluateChecks`; `none`). */
        options?: { checks?: 'facts' | 'rules' | 'none' } & Record<string, unknown>;
    };
    parent?: { name: string; step?: number };
    warnings?: { code?: string; severity?: 'warning' | 'info'; message: string; declarations?: string[] }[];
    individuals?: GenerationIndividual[];
    log?: GenerationStep[];
    checks?: GenerationCheck[];
    sameValues?: GenerationSameValue[];
    patches?: unknown[];
    stubs?: unknown[];
    view?: Record<string, unknown>;
}

/**
 * A view file laid over the view a generation carries (`synthesis generation --view <file.json>`): how the document
 * reads, which a stored generation keeps with it (`view.timeZone`, `view.formats`, the contexts' titles, hidden slots).
 * Member by member, a member the file gives wins (`timeZone`, `formats`, `locale`, `hide`, `explode`, the layouts);
 * `lens` is the file's when it gives one, else the generation's; `contexts` is the file's list in its order, each entry
 * laid over the generation's entry of the same `context` (its `name`, `subtitle`, …), then the generation's contexts
 * the file does not name. Display only: the recipe records nothing of it, since a view is not what reproduces the
 * instances.
 */
export function mergeView(own: Record<string, unknown> | undefined, file: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = { ...(own ?? {}) };
    for (const [k, v] of Object.entries(file)) {
        if (v === undefined) continue;
        if (k === 'contexts' && Array.isArray(v)) {
            const mine = (Array.isArray(own?.contexts) ? own!.contexts : []) as { context: string }[];
            const theirs = v as { context: string }[];
            const byContext = new Map(mine.map(c => [c.context, c]));
            const named = new Set(theirs.map(c => c.context));
            out.contexts = [...theirs.map(c => ({ ...(byContext.get(c.context) ?? {}), ...c })), ...mine.filter(c => !named.has(c.context))];
            continue;
        }
        out[k] = v;
    }
    return out;
}

export interface GenerationOptions {
    /** The name it is stored under (its file stem). Default: the inline scenario's name, else `generation`; made to fit `^[A-Za-z0-9][A-Za-z0-9._-]*$`. */
    name?: string;
    title?: string;
    description?: string;
    /** When the document is written: an ISO 8601 instant or a Date. Default: now. Fix it for byte-identical documents. */
    createdAt?: string | Date;
    /** Default `specy-synthy <version>`. */
    createdBy?: string;
    /** What the caller knows of the model: the id it goes by, its file (relative to the generation file), the SHA-256 of that file. The digest is computed from the model (`modelDigest`). */
    model?: { id?: string; file?: string; sha256?: string };
    /** The scenario the dataset was made from: a file with its SHA-256, or the document itself (`inline`). Its digest is the manifest's. */
    scenario?: { file?: string; sha256?: string; inline?: Record<string, unknown> };
    /** `none` leaves out `individuals`, `log`, `checks` and `sameValues`: the recipe is enough to make them again. Default `all`. */
    individuals?: 'all' | 'none';
    /**
     * The checks written: `facts` (the default, `true`) the rollups, products and equalities through a
     * reference the dataset's facts declare, with `sameValues`; `rules` every rule of the model evaluated on
     * the individuals (`evaluateChecks`: constraints, invariants, agreements, the scenario's rollups when the
     * scenario is inline), with the same `sameValues`; `false` none.
     */
    checks?: boolean | 'facts' | 'rules';
    /**
     * Make the history exact (the model-to-instances plan, phase 9): given the document as the generator planned it, the
     * document its history gives when the interpreter runs it again (`interpreter.exactHistory`), whose individuals
     * and log are written instead; the checks are then evaluated on those individuals.
     */
    exact?: (doc: Generation) => Generation;
}

/** The document `options` describe for `dataset`, made from `domain` (see the module comment). */
export function toGeneration(dataset: Dataset, domain: DomainModel | DomainIndex, options: GenerationOptions = {}): Generation {
    const index = domain instanceof DomainIndex ? domain : new DomainIndex(domain);
    const m = dataset.manifest;
    const inline = options.scenario?.inline;
    const doc: Generation = {
        $schema: GENERATION_SCHEMA_ID,
        name: generationName(options.name ?? (typeof inline?.name === 'string' ? inline.name : undefined) ?? 'generation'),
        ...(options.title !== undefined ? { title: options.title } : {}),
        ...(options.description !== undefined ? { description: options.description } : {}),
        kind: 'dataset',
        synthetic: true,
        createdAt: instantText(options.createdAt ?? new Date()),
        createdBy: options.createdBy ?? `specy-synthy ${VERSION}`,
        model: {
            ...(options.model?.id !== undefined ? { id: options.model.id } : {}),
            ...(options.model?.file !== undefined ? { file: options.model.file } : {}),
            ...(options.model?.sha256 !== undefined ? { sha256: options.model.sha256 } : {}),
            digest: modelDigest(index.model),
            ...(parserOf(index.model) ? { parser: parserOf(index.model) } : {}),
        },
        recipe: {
            tool: m.tool,
            version: m.version,
            seed: m.seed,
            scenario: {
                ...(options.scenario?.file !== undefined ? { file: options.scenario.file } : {}),
                ...(options.scenario?.sha256 !== undefined ? { sha256: options.scenario.sha256 } : {}),
                digest: m.scenarioDigest,
                ...(inline !== undefined ? { inline } : {}),
            },
            asOf: instantText(m.asOf),
            ...(m.horizon ? { horizon: { from: instantText(m.horizon.from), to: instantText(m.horizon.to) } } : {}),
            options: { checks: options.checks === false ? 'none' : options.checks === 'rules' ? 'rules' : 'facts', ...(options.exact ? { history: 'exact' } : {}) },
        },
    };
    const warnings = dataset.warnings.map(warningOf);
    if (warnings.length) doc.warnings = warnings;
    if (options.individuals === 'none') return doc;

    const reader = new GenerationReader(dataset, index);
    doc.individuals = reader.individuals();
    // pins (SYNTH-METAMODEL.md, Pin): their label and description on the individual
    let pinLookup = dataset.pins?.length ? new InstanceLookup(allIndividuals(doc).map(x => x.individual)) : undefined;
    for (const p of dataset.pins ?? []) {
        const ind = pinLookup!.one({ $ref: p.entity, id: p.id });
        if (!ind) continue;
        if (p.label !== undefined) ind.$label = p.label;
        if (p.description !== undefined) ind.$description = p.description;
        // a list of values the pin states, which no table holds: the document holds it as stated
        for (const [k, v] of Object.entries(p.stated ?? {})) if (ind[k] === undefined || v === null) ind[k] = v;
    }
    // a story's view (GENERATION-METAMODEL.md, View): the pins of their own, in the scenario's order, drawn with
    // no hop around them, grouped in the contexts they span, in the order of their first pin
    if (dataset.pins?.length) {
        const top = new Set(doc.individuals);
        const roots: GenerationRef[] = [];
        const contexts: string[] = [];
        const contextOf = new Map<string, string>();
        for (const [ctx, classes] of index.classesOfContext) for (const c of classes) if (!contextOf.has(c)) contextOf.set(c, ctx);
        for (const p of [...dataset.pins].sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER))) {
            if (p.order === undefined) continue;
            const ind = pinLookup!.one({ $ref: p.entity, id: p.id });
            if (!ind || !top.has(ind)) continue;
            roots.push({ $ref: ind.$entity, id: ind.$id, ...(ind.$context !== undefined ? { $context: ind.$context } : {}) });
            const ctx = ind.$context ?? contextOf.get(ind.$entity);
            if (ctx && !contexts.includes(ctx)) contexts.push(ctx);
        }
        if (roots.length) doc.view = { ...(doc.view ?? {}), lens: { roots, depth: 0 }, ...(contexts.length ? { contexts: contexts.map(context => ({ context })) } : {}) };
    }
    const log = reader.log();
    if (log.length) doc.log = log;
    if (options.exact && doc.log?.length) {
        const x = options.exact(doc);
        // what the generator gave an instance besides its slots: its label, its description, its display texts
        const before = new InstanceLookup(allIndividuals(doc).map(i => i.individual));
        for (const { individual: ind } of allIndividuals(x)) {
            const was = before.one({ $ref: ind.$entity, id: ind.$id, ...(ind.$context !== undefined ? { $context: ind.$context } : {}) });
            if (!was) continue;
            const from = was as Record<string, unknown>;
            const to = ind as Record<string, unknown>;
            for (const k of ['$label', '$description', '$text']) if (from[k] !== undefined && to[k] === undefined) to[k] = from[k];
        }
        doc.individuals = x.individuals;
        if (x.log?.length) doc.log = x.log;
        else delete doc.log;
        if (x.warnings?.length) doc.warnings = x.warnings;
        // the stubs that acted in it, a default one too (GENERATION-METAMODEL.md, Stub, rule 13)
        if (x.stubs?.length) doc.stubs = x.stubs;
        else delete doc.stubs;
        reader.exactly(doc.individuals ?? []);
        // the pins and the view's roots: the instances the history holds
        if (pinLookup) pinLookup = new InstanceLookup(allIndividuals(doc).map(i => i.individual));
        const lens = (doc.view as { lens?: { roots?: GenerationRef[] } } | undefined)?.lens;
        if (lens?.roots && pinLookup) lens.roots = lens.roots.filter(r => pinLookup!.one(r));
    }
    // the texts a language model wrote (`enrich`, M15): the creation of each says who gave the slot its value, and
    // the recipe names the lock they were read from, without which it does not give the same texts again
    if (dataset.inferenceLock) (doc.recipe.options as Record<string, unknown>).inferences = dataset.inferenceLock;
    if (dataset.inferredCells?.length && doc.log?.length) {
        const cells = new Map(dataset.inferredCells.map(c => [`${c.entity}\u0000${c.slot}`, c.ids]));
        doc.log = doc.log.map(s => {
            if (!s.changes?.length || !s.created?.length) return s;
            let touched = false;
            const changes = s.changes.map(c => {
                const ids = cells.get(`${c.target.$ref}\u0000${c.path}`);
                if (!ids || !ids.has(idText(c.target.id)) || typeof c.to !== 'string' || !s.created!.some(r => r.$ref === c.target.$ref && idText(r.id) === idText(c.target.id))) return c;
                touched = true;
                return { ...c, by: 'inferred' };
            });
            return touched ? { ...s, changes } : s;
        });
    }
    if (options.checks !== false) {
        const { checks, sameValues } = reader.checks();
        let written = options.checks === 'rules' ? evaluateChecks(doc, index, { now: doc.recipe.asOf }).checks : checks;
        // a story: the model's rules evaluated on its pins and what they own, with their enforcement, so that a rule a
        // pin breaks shows broken by itself; the rest of the dataset as the checks mode says. An invariant or an
        // agreement is written whether it holds or not; a field constraint only when it is broken: a generator's field
        // constraints hold by construction and tell a reader nothing (the lead's adjustment, 2026-11-10)
        const pinned = pinnedInstances(doc, dataset, pinLookup);
        if (pinned.length && options.checks !== 'rules') {
            const keys = new Set(pinned.map(markOf));
            const evaluated = evaluateChecks(doc, index, { now: doc.recipe.asOf, about: pinned }).checks.filter(c => c.source?.kind !== 'constraint' || c.holds === false);
            written = [...written.filter(c => !keys.has(markOf(c.about))), ...evaluated];
        }
        // and what would be refused now: the preconditions of the operations that leave the state each pin stands in,
        // on the state after the last step (a check is never a rule evaluated on an earlier state: the steps a pin took
        // were accepted, which says their preconditions held; the timeline gives those at the step before)
        const pins = (dataset.pins ?? []).map(p => pinLookup!.one({ $ref: p.entity, id: p.id })).filter((x): x is NonNullable<typeof x> => !!x);
        if (pins.length) {
            const about = pins.map(ind => ({ $ref: ind.$entity, id: ind.$id, ...(ind.$context !== undefined ? { $context: ind.$context } : {}) }));
            written.push(...evaluateNextPreconditions(doc, index, { now: doc.recipe.asOf, about }).checks);
        }
        // a pin's notes: the author's statements, which no tool evaluates
        for (const p of dataset.pins ?? []) {
            const ind = pinLookup!.one({ $ref: p.entity, id: p.id });
            if (!ind) continue;
            const about: GenerationRef = { $ref: ind.$entity, id: ind.$id, ...(ind.$context !== undefined ? { $context: ind.$context } : {}) };
            // the author's verdict: it holds unless the note says broken
            for (const n of p.notes) {
                // a note and a rule of the model about the same slot (not its mere presence or type): both kept, and said
                const rules = n.path ? written.filter(c => c.source?.kind !== 'note' && c.path === n.path && markOf(c.about) === markOf(about) && !/ required$| : \S+( \S+)?$| names an instance$/.test(c.source?.name ?? '')) : [];
                if (rules.length) {
                    const said = rules.map(r => `${r.source?.name ?? r.label} (${r.holds ? 'holds' : 'broken'})`).join(', ');
                    (doc.warnings ??= []).push({ code: 'SYN-W020', severity: 'warning', message: `Pin ${p.key}: the note "${n.label}" on ${n.path} and ${rules.length === 1 ? 'the rule' : 'the rules'} ${said} check the same slot of ${ind.$entity}:${String(ind.$id)}: both are kept, the note as the author's verdict, the rule as evaluated.`, declarations: [`pins: ${p.key} note ${n.path}`] });
                }
                written.push({ about, ...(n.path ? { path: n.path } : {}), label: n.label, holds: n.holds ?? true, ...(n.detail ? { detail: n.detail } : {}), source: { kind: 'note', name: p.key } });
            }
            // a value taken from another pin: the same value, held twice
            const byTarget = new Map<string, { to: GenerationRef; label: string; pairs: [string, string][] }>();
            for (const t of p.taken) {
                const other = pinLookup!.one({ $ref: t.entity, id: t.id });
                if (!other) continue;
                const a = readSide(index, ind, t.path);
                const b = readSide(index, other, t.fromPath);
                if (a === undefined || b === undefined || a === null || b === null || !sameValue(a, b)) continue;
                // a taken value's description labels its pair; pairs to one instance under one label are one same value
                const label = t.description ?? `the same as ${t.key}`;
                const k = `${other.$entity}\u0000${String(other.$id)}\u0000${label}`;
                const e = byTarget.get(k) ?? { to: { $ref: other.$entity, id: other.$id, ...(other.$context !== undefined ? { $context: other.$context } : {}) }, label, pairs: [] };
                e.pairs.push([t.path, t.fromPath]);
                byTarget.set(k, e);
            }
            for (const e of byTarget.values()) sameValues.push({ from: about, to: e.to, pairs: e.pairs, label: e.label });
        }
        if (written.length) doc.checks = written;
        if (sameValues.length) doc.sameValues = sameValues;
    }
    return doc;
}

/** An instance's key: `Entity:id`, `Context.Entity:id` when it has a context. */
const markOf = (r: GenerationRef): string => `${r.$context ? `${r.$context}.` : ''}${r.$ref}:${String(r.id)}`;

/** The instances a story is about: its pins, and every instance they own (their parts, pinned or drawn). */
function pinnedInstances(doc: Generation, dataset: Dataset, lookup: InstanceLookup<GenerationIndividual> | undefined): GenerationRef[] {
    if (!dataset.pins?.length || !lookup) return [];
    const out: GenerationRef[] = [];
    const seen = new Set<string>();
    const add = (ind: GenerationIndividual) => {
        const ref: GenerationRef = { $ref: ind.$entity, id: ind.$id, ...(ind.$context !== undefined ? { $context: ind.$context } : {}) };
        const k = markOf(ref);
        if (seen.has(k)) return;
        seen.add(k);
        out.push(ref);
        for (const [slot, v] of Object.entries(ind)) {
            if (slot.startsWith('$') || !Array.isArray(v)) continue;
            for (const x of v) if (x && typeof x === 'object' && typeof (x as GenerationIndividual).$entity === 'string' && '$id' in (x as object)) add(x as GenerationIndividual);
        }
    };
    for (const p of dataset.pins) {
        if (p.order === undefined) continue;
        const ind = lookup.one({ $ref: p.entity, id: p.id });
        if (ind) add(ind);
    }
    void doc;
    return out;
}

/** A name that fits the schema's pattern: other characters become `-`, a leading one is dropped. */
export function generationName(raw: string): string {
    const s = raw.trim().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '');
    return s || 'generation';
}

/** An instant as ISO 8601 in UTC, without milliseconds when they are zero: `2025-06-08T03:12:14Z`. */
export function instantText(v: string | Date | number): string {
    const d = v instanceof Date ? v : typeof v === 'number' ? new Date(v) : new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d(\.\d+)?)?$/.test(v) ? `${v.replace(' ', 'T')}Z` : v);
    if (Number.isNaN(d.getTime())) throw new RangeError(`not an instant: ${String(v)}`);
    return d.toISOString().replace(/\.000Z$/, 'Z');
}

/**
 * The model's digest as every Specy tool computes it (GENERATION-METAMODEL.md, Provenance): the SHA-256,
 * in hexadecimal, of its canonical JSON, the parsed model without its top-level `$schema` and `parser`,
 * the keys of every object sorted, arrays in order, no whitespace. The same for every encoding of a model.
 */
export function modelDigest(model: DomainModel): string {
    const { $schema, parser, ...rest } = model as DomainModel & { $schema?: unknown };
    void $schema;
    void parser;
    return sha256(JSON.stringify(sortKeys(rest)));
}

function sortKeys(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === 'object') {
        const out: Record<string, unknown> = {};
        for (const k of Object.keys(v).sort()) out[k] = sortKeys((v as Record<string, unknown>)[k]);
        return out;
    }
    return v;
}

function parserOf(model: DomainModel): { name: string; version: string } | undefined {
    const p = model.parser;
    return p && typeof p.name === 'string' && typeof p.version === 'string' ? { name: p.name, version: p.version } : undefined;
}

function warningOf(c: Conflict): NonNullable<Generation['warnings']>[number] {
    return {
        ...(c.code ? { code: c.code } : {}),
        ...(c.severity === 'warning' ? { severity: 'warning' as const } : {}),
        message: c.message,
        ...(c.declarations?.length ? { declarations: [...c.declarations] } : {}),
    };
}

// ---------------------------------------------------------------------------
// Reading the dataset
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;

const COMMANDS = 'synthy_commands';
const EVENTS = 'synthy_events';
const TRANSITIONS = 'synthy_transitions';
const REJECTIONS = 'synthy_rejections';
const START = '[*]';

/** A cell as the generation writes it: instants in ISO 8601 with their offset, dates `YYYY-MM-DD`, the rest as the JSON table files have it. */
/** An identity for a log row the generation gives none (a command step without its command's): drawn from what it says. */
function uuidOf(text: string): string {
    const h = sha256(text);
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The rows of a log table, from a generation's steps: its commands, events, transitions and refusals. */
function logRows(table: string, log: readonly GenerationStep[]): Record<string, unknown>[] {
    const at = (s: GenerationStep) => new Date(s.at);
    const commandId = (s: GenerationStep) => String(s.command?.id ?? uuidOf(`command\u0000${s.step}\u0000${s.at}\u0000${s.command?.name ?? s.operation ?? ''}`));
    const causeEvent = (s: GenerationStep): string | null => {
        const c = s.causedBy as { step?: number; event?: string } | undefined;
        if (!c?.step) return null;
        const cause = log[c.step - 1];
        const e = (cause?.events ?? []).find(x => !c.event || x.name === c.event);
        return e?.id !== undefined ? String(e.id) : null;
    };
    const rows: Record<string, unknown>[] = [];
    // the state each instance stands in, from the transitions taken so far: where a refused command found it
    const stateOf = new Map<string, string>();
    for (const s of log) {
        if (s.outcome !== 'rejected') {
            for (const t of s.transitions ?? (s.transition ? [s.transition] : [])) {
                const of = ((t as { about?: GenerationRef }).about ?? s.about) as GenerationRef | undefined;
                if (of) stateOf.set(`${of.$ref}\u0000${String(of.id)}`, t.to);
            }
        }
        // a probe is a refusal only: of the rejections, never of the commands or events
        if (s.probe && table !== REJECTIONS) continue;
        const about = s.about?.$ref ?? null;
        const aboutId = s.about?.id !== undefined ? String(s.about.id) : null;
        if (table === COMMANDS && s.kind === 'command' && s.outcome === 'accepted' && s.command) {
            rows.push({ id: commandId(s), name: s.command.name, about, about_id: aboutId, at: at(s), caused_by: causeEvent(s) });
        }
        if (table === EVENTS) {
            for (const e of s.events ?? []) {
                rows.push({ id: String(e.id ?? uuidOf(`event\u0000${s.step}\u0000${e.name}`)), name: e.name, about, about_id: aboutId, at: at(s), payload: e.payload ?? {}, caused_by: s.kind === 'command' && s.command ? commandId(s) : causeEvent(s) });
            }
        }
        if (table === TRANSITIONS && s.outcome !== 'rejected') {
            for (const t of s.transitions ?? (s.transition ? [s.transition] : [])) {
                const of = ((t as { about?: GenerationRef }).about ?? s.about) as GenerationRef | undefined;
                rows.push({ entity: of?.$ref ?? null, entity_id: of?.id !== undefined ? String(of.id) : null, machine: t.machine, from_state: t.from, to_state: t.to, on_label: s.operation ?? null, at: at(s) });
            }
        }
        if (table === REJECTIONS && s.kind === 'command' && s.outcome === 'rejected' && s.command) {
            const r = (s.rejection ?? {}) as Record<string, unknown>;
            rows.push({
                id: commandId(s),
                command: s.command.name,
                operation: s.operation ?? null,
                about,
                about_id: aboutId,
                at: at(s),
                state: r.state ?? (s.about ? stateOf.get(`${s.about.$ref}\u0000${String(s.about.id)}`) : undefined) ?? null,
                in_source_state: r.kind !== 'not-in-state',
                precondition: r.precondition ?? null,
                condition: r.condition ?? null,
                reason: r.reason ?? null,
                error_event: (r.errorEvent as string | undefined) ?? null,
                payload: s.command.arguments ?? {},
            });
        }
    }
    return rows;
}

/**
 * The tables of a dataset as a generation of it gives them (`GenerationReader.tablesOf`): what a system running the
 * model holds after the generation's history, rendered as the dataset's tables, with the dataset's columns.
 */
export function tablesOf(dataset: Dataset, domain: DomainModel | DomainIndex, generation: Generation): Table[] {
    const index = domain instanceof DomainIndex ? domain : new DomainIndex(domain);
    return new GenerationReader(dataset, index).tablesOf(generation.individuals ?? [], generation.log ?? []);
}

function cell(v: unknown, type: ColumnType): unknown {
    if (v === null || v === undefined) return null;
    if (type === 'datetime') {
        try {
            return instantText(v as string | Date);
        } catch {
            return String(v);
        }
    }
    if (type === 'date') return typeof v === 'string' && /^\d{4}-\d\d-\d\d/.test(v) ? v.slice(0, 10) : jsonCell(v, 'date');
    return jsonCell(v, type);
}

const msOf = (v: unknown): number => (v instanceof Date ? v.getTime() : new Date(/^\d{4}-\d\d-\d\d \d/.test(String(v)) ? `${String(v).replace(' ', 'T')}Z` : String(v)).getTime());

/** Plain code-point order: the same everywhere, whatever the locale. */
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isDataTable = (t: Table): boolean => !!t.entity && !t.name.startsWith('synthy_');

/** A table of the dataset, read against the model. */
interface TableInfo {
    table: Table;
    entity: string;
    construct: ConstructModel;
    idCol?: Column;
    /** Columns by the slot (first path segment) they hold. */
    bySlot: Map<string, Column[]>;
    /** Set when the rows live inside an owner: a value type's collection, or an aggregate's child entity. */
    owner?: { entity: string; fk: Column; values: boolean };
}

/** Where an owned value element sits: its owner, the slot and its place in it (1-based). */
interface ElementPlace {
    owner: GenerationRef;
    slot: string;
    position: number;
}

class GenerationReader {
    private readonly infos = new Map<string, TableInfo>();
    private readonly byEntity = new Map<string, TableInfo>();
    private readonly rowIndexes = new Map<string, Map<string, Map<string, Row[]>>>();
    /** The owned value elements, by their row, for checks that read them. */
    private readonly places = new Map<Row, ElementPlace>();
    /** The contexts declaring each entity name, and the one the index keeps. */
    private readonly contexts = new Map<string, { all: Set<string>; last?: string }>();

    constructor(
        private readonly dataset: Dataset,
        private readonly index: DomainIndex,
    ) {
        this.scanContexts();
        const perOf = new Map(dataset.plan?.entities?.map(e => [e.name, e.per?.parent]) ?? []);
        for (const t of dataset.tables) {
            if (!isDataTable(t)) continue;
            const construct = index.rowSource(t.entity!);
            if (!construct) continue;
            const bySlot = new Map<string, Column[]>();
            for (const c of t.columns) {
                const slot = (c.path.length ? c.path : [c.name])[0];
                const list = bySlot.get(slot);
                if (list) list.push(c);
                else bySlot.set(slot, [c]);
            }
            const info: TableInfo = { table: t, entity: t.entity!, construct, idCol: t.columns.find(c => c.role === 'identity'), bySlot };
            const fks = t.columns.filter(c => c.role === 'fk' && c.target);
            if (construct.kind === 'value') {
                // a value type's rows are elements of their owner's collection: the owner its `per` parent, else the one its key names
                const parent = perOf.get(t.entity!);
                const fk = parent ? fks.find(c => c.target === parent) : t.columns.some(c => c.name === 'position') ? fks[0] : undefined;
                if (fk && index.entities.has(fk.target!)) info.owner = { entity: fk.target!, fk, values: true };
            } else {
                const parent = perOf.get(t.entity!);
                const fk = parent ? fks.find(c => c.target === parent) : undefined;
                if (fk && (index.entities.get(parent!)?.entities ?? []).includes(t.entity!)) info.owner = { entity: parent!, fk, values: false };
            }
            this.infos.set(t.name, info);
            if (!this.byEntity.has(info.entity)) this.byEntity.set(info.entity, info);
        }
    }

    // --- contexts -----------------------------------------------------------

    private scanContexts(): void {
        const model = this.index.model;
        const visit = (groups: Record<string, ConstructModel[]> | undefined, context: string | undefined) => {
            for (const list of Object.values(groups ?? {})) {
                for (const c of list ?? []) {
                    if (!c || typeof c.name !== 'string' || !['entity', 'aggregate', 'read-only-entity'].includes(c.kind)) continue;
                    const hit = this.contexts.get(c.name) ?? { all: new Set<string>() };
                    if (context !== undefined) hit.all.add(context);
                    hit.last = context;
                    this.contexts.set(c.name, hit);
                }
            }
        };
        const contexts = [...(model.organizations ?? []).flatMap(o => o.contexts ?? []), ...(model.contexts ?? [])];
        for (const ctx of contexts) {
            visit(ctx.definitions, ctx.name);
            for (const mod of ctx.modules ?? []) visit(mod.definitions, ctx.name);
        }
        for (const mod of model.modules ?? []) visit(mod.definitions, undefined);
        visit(model.definitions, undefined);
    }

    /** The context to name with an entity: only when two contexts declare that name. */
    private contextOf(entity: string): string | undefined {
        const hit = this.contexts.get(entity);
        return hit && hit.all.size > 1 ? hit.last : undefined;
    }

    // --- lookups ------------------------------------------------------------

    private rowsWhere(info: TableInfo, column: string, value: unknown): Row[] {
        let byColumn = this.rowIndexes.get(info.table.name);
        if (!byColumn) this.rowIndexes.set(info.table.name, (byColumn = new Map()));
        let byValue = byColumn.get(column);
        if (!byValue) {
            byValue = new Map();
            for (const r of info.table.rows) {
                const v = r[column];
                if (v === null || v === undefined) continue;
                const k = String(v);
                const list = byValue.get(k);
                if (list) list.push(r);
                else byValue.set(k, [r]);
            }
            byColumn.set(column, byValue);
        }
        return value === null || value === undefined ? [] : byValue.get(String(value)) ?? [];
    }

    private rowById(info: TableInfo, id: unknown): Row | undefined {
        return info.idCol ? this.rowsWhere(info, info.idCol.name, id)[0] : undefined;
    }

    private idOf(info: TableInfo, row: Row): string | number {
        return info.idCol ? (cell(row[info.idCol.name], info.idCol.type) as string | number) : '';
    }

    /** A reference to an instance of `entity`, its identity typed as its table types it. */
    ref(entity: string, id: unknown, type?: ColumnType): GenerationRef {
        const info = this.byEntity.get(entity);
        const t = type ?? info?.idCol?.type ?? 'string';
        const context = this.contextOf(entity);
        return { $ref: entity, id: cell(id, t) as string | number, ...(context !== undefined ? { $context: context } : {}) };
    }

    private refTo(info: TableInfo, row: Row): GenerationRef {
        return this.ref(info.entity, row[info.idCol?.name ?? ''], info.idCol?.type);
    }

    /** Is there an individual of `entity` (an entity, aggregate or read-only entity with rows here)? */
    private isIndividualEntity(entity: string): boolean {
        const info = this.byEntity.get(entity);
        return !!info && info.construct.kind !== 'value' && this.index.entities.has(entity);
    }

    // --- collections ----------------------------------------------------------

    /** The model's name for a collection of `child` on `owner`: its collection reference, else its collection field. */
    private collectionSlot(owner: ConstructModel, child: string): string | undefined {
        const ref = this.index.collectionReferences(owner).find(r => r.target === child);
        if (ref) return ref.name;
        const field = (owner.fields ?? []).find(f => {
            const t = this.index.typeOf(f.type);
            return t.kind === 'collection' && t.element?.name === child;
        });
        return field?.name;
    }

    private readonly ownedCache = new Map<string, TableInfo[]>();
    private readonly perCache = new Map<string, { info: TableInfo; fk: Column }[]>();

    /** The tables whose rows live inside `entity`'s instances. */
    private ownedBy(entity: string): TableInfo[] {
        let hit = this.ownedCache.get(entity);
        if (!hit) this.ownedCache.set(entity, (hit = [...this.infos.values()].filter(i => i.owner?.entity === entity)));
        return hit;
    }

    /** The entity tables generated `per` `entity` without living inside it: a collection of references. */
    private perChildren(entity: string): { info: TableInfo; fk: Column }[] {
        let hit = this.perCache.get(entity);
        if (hit) return hit;
        hit = [];
        for (const e of this.dataset.plan?.entities ?? []) {
            if (e.per?.parent !== entity) continue;
            const info = this.byEntity.get(e.name);
            if (!info || info.owner || info.construct.kind === 'value') continue;
            const fk = info.table.columns.find(c => c.role === 'fk' && c.target === entity);
            if (fk) hit.push({ info, fk });
        }
        this.perCache.set(entity, hit);
        return hit;
    }

    // --- individuals ----------------------------------------------------------

    private built?: GenerationIndividual[];

    /** Every individual once, nested ones inside their owner; built once (the checks read where value elements were placed). */
    /** The individuals an exact history gives (phase 9): the checks read their slots, not the planned rows'. */
    private exactLookup?: InstanceLookup<GenerationIndividual>;
    exactly(individuals: GenerationIndividual[]): void {
        this.built = individuals;
        this.exactLookup = new InstanceLookup(allIndividuals({ individuals }).map(x => x.individual));
    }

    /** A row's cell as the checks read it: the exact history's slot when there is one (undefined: the instance is gone). */
    private cell(info: TableInfo, row: Row, column: string): unknown {
        if (!this.exactLookup) return row[column];
        const where = this.whereOf(info, row);
        if (!where) return row[column];
        const ind = this.exactLookup.one(where.about);
        if (!ind) return undefined;
        let base: unknown = ind;
        if (where.path) {
            const m = /^(.+)\[(\d+)\]$/.exec(where.path);
            base = m ? (readSlot(ind, m[1]) as unknown[] | undefined)?.[Number(m[2])] : readSlot(ind, where.path);
        }
        const path = this.pathOf(info, column);
        const v = base && typeof base === 'object' ? readSlot(base as Record<string, unknown>, path) : undefined;
        if (v && typeof v === 'object' && '$ref' in (v as Record<string, unknown>)) return (v as { id?: unknown }).id;
        return v !== undefined ? v : this.index.rowSource(info.entity)?.identity?.name === path ? (ind as { $id?: unknown }).$id : row[column];
    }

    individuals(): GenerationIndividual[] {
        if (this.built) return this.built;
        const out: GenerationIndividual[] = [];
        for (const info of this.infos.values()) {
            if (info.owner || !this.isIndividualEntity(info.entity) || this.byEntity.get(info.entity) !== info) continue;
            for (const row of info.table.rows) out.push(this.individual(info, row));
        }
        return (this.built = out);
    }

    private individual(info: TableInfo, row: Row): GenerationIndividual {
        const context = this.contextOf(info.entity);
        const out: GenerationIndividual = { $entity: info.entity, ...(context !== undefined ? { $context: context } : {}), $id: this.idOf(info, row) };
        this.slots(info, row, out);
        return out;
    }

    /** A value type's element: the object of its members, nothing of the table's own keys. */
    private element(info: TableInfo, row: Row): Row {
        const out: Row = {};
        this.slots(info, row, out);
        return out;
    }

    /**
     * The slots of a row in the model's order: fields, references, then owned
     * collections the model names nowhere else. Only what the model declares: the
     * keys synthy adds (a `per` key, `position`, a synthetic state or clock) are not slots.
     */
    private slots(info: TableInfo, row: Row, out: Row): void {
        const c = info.construct;
        const done = new Set<string>();
        const fkFor = (name: string) => info.table.columns.find(col => col.role === 'fk' && col.name === `${name}_id`);
        const collection = (name: string, target: string) => {
            // one table per child type: a second collection of the same type cannot be told apart, and an owned row lives in one place
            if (done.has(target)) return;
            const v = this.collection(info, row, name, target);
            if (v !== undefined) {
                out[name] = v;
                done.add(target);
            }
        };
        for (const f of c.fields ?? []) {
            if (f.name === info.idCol?.name) continue;
            const t = this.index.typeOf(f.type);
            if (t.kind === 'entity') {
                const fk = fkFor(f.name);
                if (fk) out[f.name] = row[fk.name] === null || row[fk.name] === undefined ? null : this.ref(fk.target!, row[fk.name], fk.type);
                continue;
            }
            if (t.kind === 'collection' && t.element && (t.element.kind === 'value' || t.element.kind === 'entity')) {
                collection(f.name, t.element.name);
                continue;
            }
            const cols = info.bySlot.get(f.name)?.filter(col => col.role !== 'fk' && col.role !== 'identity');
            if (!cols?.length) continue;
            out[f.name] = t.kind === 'value' ? this.valueOf(cols, row, f) : cell(row[cols[0].name], cols[0].type);
        }
        for (const r of c.references ?? []) {
            if (parseCardinality(r.cardinality).single) {
                const fk = fkFor(r.name);
                if (fk) out[r.name] = row[fk.name] === null || row[fk.name] === undefined ? null : this.ref(fk.target!, row[fk.name], fk.type);
            } else collection(r.name, r.target);
        }
        // an aggregate's child entities no collection names (`entities { Shipment }`): the name the model's expressions use, else `shipment`
        for (const child of this.ownedBy(info.entity)) {
            if (done.has(child.entity) || !info.idCol) continue;
            const name = this.unnamedCollection(c, child.entity);
            out[name] = this.ownedList(child, info, row, name);
        }
    }

    private readonly linkCache = new Map<string, Map<string, { entity: string; id: unknown; type?: ColumnType }[]> | null>();

    /** The pairs of a link table (`<table>__<reference>`), by owner identity; null when the reference has none. */
    private linksOf(info: TableInfo, name: string): Map<string, { entity: string; id: unknown; type?: ColumnType }[]> | null {
        const key = `${info.table.name}__${name}`;
        if (this.linkCache.has(key)) return this.linkCache.get(key)!;
        const table = this.dataset.tables.find(t => t.name === key && !t.entity);
        let out: Map<string, { entity: string; id: unknown; type?: ColumnType }[]> | null = null;
        if (table) {
            out = new Map();
            const target = table.columns.find(c => c.name === 'target')!;
            const rows = [...table.rows].sort((a, b) => Number(a.position) - Number(b.position));
            for (const r of rows) {
                const k = String(r.owner);
                const list = out.get(k) ?? [];
                list.push({ entity: String(target.target), id: r.target, type: target.type });
                out.set(k, list);
            }
        }
        this.linkCache.set(key, out);
        return out;
    }

    private readonly unnamed = new Map<string, string>();

    /** The name of an owned collection the model declares no reference for (`ownedCollectionName`), once per owner and child. */
    private unnamedCollection(owner: ConstructModel, child: string): string {
        const key = `${owner.name}\u0000${child}`;
        let hit = this.unnamed.get(key);
        if (!hit) this.unnamed.set(key, (hit = ownedCollectionName(this.index, owner, child)));
        return hit;
    }

    /** An owned collection (elements or individuals), or a list of references to the rows generated per this one; undefined when the dataset does not say. */
    private collection(info: TableInfo, row: Row, name: string, target: string): unknown[] | undefined {
        if (!info.idCol) return undefined;
        // a reference to rows generated on their own: its link table, in position order
        const links = this.linksOf(info, name);
        if (links) return (links.get(String(row[info.idCol.name])) ?? []).map(l => this.ref(l.entity, l.id, l.type));
        const owned = this.ownedBy(info.entity).find(o => o.entity === target);
        if (owned) return this.ownedList(owned, info, row, name);
        const per = this.perChildren(info.entity).find(p => p.info.entity === target);
        if (per) return this.rowsWhere(per.info, per.fk.name, row[info.idCol.name]).map(r => this.refTo(per.info, r));
        return undefined;
    }

    /** The rows inside one owner, in `position` order: plain objects for value types (their place kept for the checks), individuals for child entities. */
    private ownedList(child: TableInfo, ownerInfo: TableInfo, ownerRow: Row, slot: string): Row[] {
        let rows = this.rowsWhere(child, child.owner!.fk.name, ownerRow[ownerInfo.idCol!.name]);
        if (child.table.columns.some(c => c.name === 'position')) rows = [...rows].sort((a, b) => Number(a.position) - Number(b.position));
        if (!child.owner!.values) return rows.map(r => this.individual(child, r));
        const owner = this.refTo(ownerInfo, ownerRow);
        return rows.map((r, k) => {
            this.places.set(r, { owner, slot, position: k + 1 });
            return this.element(child, r);
        });
    }

    /** A value type's columns folded back into an object; one whose members are all null is null. */
    /**
     * A value type's columns folded back into an object. A value whose members are all null is
     * null when the field holding it is optional (the value was absent); a required one stays an
     * object of nulls.
     */
    private valueOf(cols: Column[], row: Row, field: FieldModel): unknown {
        const out: Row = {};
        const nested = new Set<object>([out]);
        const isOptional = (f: FieldModel | undefined) => {
            if (!f) return true;
            const c = this.index.constraintsOf(f);
            return !!c.optional && !c.required;
        };
        for (const col of cols) {
            const path = col.path.slice(1);
            if (path.length === 0) return cell(row[col.name], col.type);
            let o = out;
            for (const seg of path.slice(0, -1)) {
                const next = o[seg];
                if (next && typeof next === 'object' && nested.has(next)) o = next as Row;
                else {
                    const fresh: Row = {};
                    nested.add(fresh);
                    o[seg] = fresh;
                    o = fresh;
                }
            }
            o[path[path.length - 1]] = cell(row[col.name], col.type);
        }
        // innermost first: a member value collapses when it is all null and its member field is optional
        // (a value is empty when every member is null or an empty value, whether that member is optional or not:
        // an absent optional signature leaves its required `png` member as empty as the rest)
        const collapse = (o: Row, type: string | undefined): boolean => {
            const vt = type ? this.index.values.get(type) : undefined;
            let empty = true;
            for (const [k, v] of Object.entries(o)) {
                if (!v || typeof v !== 'object' || !nested.has(v)) {
                    if (v !== null) empty = false;
                    continue;
                }
                const member = vt ? this.index.fieldOf(vt, k) : undefined;
                const memberType = member ? this.index.typeOf(member.type) : undefined;
                const inner = collapse(v as Row, memberType?.kind === 'value' ? memberType.name : undefined);
                if (inner && isOptional(member)) o[k] = null;
                if (!inner) empty = false;
            }
            return empty;
        };
        const type = this.index.typeOf(field.type);
        return collapse(out, type.kind === 'value' ? type.name : undefined) && isOptional(field) ? null : out;
    }

    // --- the tables a generation gives -----------------------------------------------

    /**
     * The dataset's tables as a generation's individuals and log give them (the lead's decision of 2026-11-23: there
     * is one dataset, the generation's, and the tables are a rendering of it). Each entity table has a row per
     * instance, its columns read from the slots as `slots` reads them the other way: a value's members, a reference's
     * identity, a child's owner and place. synthy's own columns (a `per` key, a synthetic clock) come from the planned
     * row when the instance was planned. The link tables come from the collections of references, the log's tables
     * from its steps. A table the generation says nothing of is kept as it is.
     */
    tablesOf(individuals: readonly GenerationIndividual[], log: readonly GenerationStep[]): Table[] {
        type Placed = { ind: Row; owner?: Row; position: number };
        const byEntity = new Map<string, Placed[]>();
        const push = (entity: string, p: Placed) => {
            const list = byEntity.get(entity);
            if (list) list.push(p);
            else byEntity.set(entity, [p]);
        };
        const visit = (ind: Row, owner?: Row, position = 0) => {
            push(String(ind.$entity), { ind, owner, position });
            for (const [k, v] of Object.entries(ind)) {
                if (k.startsWith('$') || !Array.isArray(v)) continue;
                v.forEach((x, i) => {
                    if (x && typeof x === 'object' && '$entity' in (x as object)) visit(x as Row, ind, i + 1);
                });
            }
        };
        for (const i of individuals) visit(i as Row);
        const toCell = (v: unknown, type: ColumnType): unknown => {
            if (v === null || v === undefined) return null;
            if (type === 'datetime') return typeof v === 'string' ? new Date(v) : v;
            if (type === 'date') return typeof v === 'string' ? new Date(`${v.slice(0, 10)}T00:00:00Z`) : v;
            if ((type === 'int' || type === 'decimal') && typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
            return v;
        };
        const idOfRef = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v) ? ((v as GenerationRef).id ?? (v as Row).$id ?? null) : (v ?? null));
        // a row of an entity or a value table: the planned one's columns, then the instance's
        const rowOf = (info: TableInfo, ind: Row, owner: Row | undefined, position: number, planned: Row | undefined): Row => {
            const row: Row = planned ? { ...planned } : {};
            for (const c of info.table.columns) {
                if (c.role === 'identity') {
                    row[c.name] = ind.$id ?? ind[c.name] ?? null;
                    continue;
                }
                if (info.owner && c.name === info.owner.fk.name) {
                    row[c.name] = owner ? (owner.$id ?? null) : (row[c.name] ?? null);
                    continue;
                }
                if (info.owner && c.name === 'position') {
                    row[c.name] = position;
                    continue;
                }
                if (c.role === 'fk') {
                    const slot = c.name.replace(/_id$/, '');
                    if (slot in ind) row[c.name] = idOfRef(ind[slot]);
                    else if (!(c.name in row)) row[c.name] = null;
                    continue;
                }
                const path = c.path.length ? c.path : [c.name];
                // the state of a machine with no state field, which the instance holds as `$state` (R1.4)
                if (c.role === 'state' && !(path[0] in ind)) {
                    const machine = this.dataset.plan?.entities?.find(e => e.name === info.entity)?.machine;
                    const states = ind.$state as Record<string, unknown> | undefined;
                    const v = machine ? (states && typeof states === 'object' ? states[machine] : undefined) ?? ind[`$state.${machine}`] : undefined;
                    if (v !== undefined) row[c.name] = v;
                    else if (!(c.name in row)) row[c.name] = null;
                    continue;
                }
                if (c.role === 'synthetic' || !(path[0] in ind)) {
                    if (!(c.name in row)) row[c.name] = null;
                    continue;
                }
                let v: unknown = ind[path[0]];
                for (const seg of path.slice(1)) v = v && typeof v === 'object' && !Array.isArray(v) ? (v as Row)[seg] : null;
                row[c.name] = toCell(v, c.type);
            }
            return row;
        };
        const out: Table[] = [];
        for (const t of this.dataset.tables) {
            if (t.name === COMMANDS || t.name === EVENTS || t.name === TRANSITIONS || t.name === REJECTIONS) {
                out.push({ ...t, rows: logRows(t.name, log) });
                continue;
            }
            const info = this.infos.get(t.name);
            if (!info) {
                // a link table of a collection of references (`<table>__<reference>`): the owner's list, in order
                const [ownerTable, reference] = t.name.split('__');
                const ownerInfo = reference ? this.infos.get(ownerTable) : undefined;
                if (!ownerInfo || !t.columns.some(c => c.name === 'owner') || !t.columns.some(c => c.name === 'target')) {
                    out.push(t);
                    continue;
                }
                const rows: Row[] = [];
                for (const { ind } of byEntity.get(ownerInfo.entity) ?? []) {
                    const list = ind[reference];
                    if (!Array.isArray(list)) continue;
                    list.forEach((r, i) => rows.push({ owner: ind.$id, target: idOfRef(r), ...(t.columns.some(c => c.name === 'position') ? { position: i + 1 } : {}) }));
                }
                out.push({ ...t, rows });
                continue;
            }
            if (info.construct.kind === 'value') {
                // a value type's elements: those of each owner's collection of that type, in order
                if (!info.owner) {
                    out.push(t);
                    continue;
                }
                const ownerConstruct = this.index.rowSource(info.owner.entity);
                const slots = [...(ownerConstruct?.fields ?? []).filter(f => {
                    const ft = this.index.typeOf(f.type);
                    return ft.kind === 'collection' && ft.element?.kind === 'value' && ft.element.name === info.entity;
                }).map(f => f.name)];
                const rows: Row[] = [];
                for (const { ind } of byEntity.get(info.owner.entity) ?? []) {
                    for (const slot of slots) {
                        const list = ind[slot];
                        if (!Array.isArray(list)) continue;
                        list.forEach((el, i) => {
                            if (el && typeof el === 'object') rows.push(rowOf(info, el as Row, ind, i + 1, undefined));
                        });
                    }
                }
                out.push({ ...t, rows });
                continue;
            }
            // an entity's table: the planned rows of the instances the generation holds, in their order, then the others
            const placed = byEntity.get(info.entity) ?? [];
            const planned = new Map<string, Row>();
            if (info.idCol) for (const r of t.rows) planned.set(String(r[info.idCol.name]), r);
            const seen = new Set<string>();
            const rows: Row[] = [];
            const byId = new Map(placed.map(p => [String(p.ind.$id), p]));
            for (const r of t.rows) {
                const k = info.idCol ? String(r[info.idCol.name]) : '';
                const p = byId.get(k);
                if (!p || seen.has(k)) continue;
                seen.add(k);
                rows.push(rowOf(info, p.ind, p.owner, p.position, r));
            }
            for (const p of placed) {
                const k = String(p.ind.$id);
                if (seen.has(k)) continue;
                seen.add(k);
                rows.push(rowOf(info, p.ind, p.owner, p.position, undefined));
            }
            out.push({ ...t, rows });
        }
        return out;
    }

    // --- log --------------------------------------------------------------------

    log(): GenerationStep[] {
        const tableNamed = (n: string) => this.dataset.tables.find(t => t.name === n);
        const commands = tableNamed(COMMANDS)?.rows ?? [];
        const events = tableNamed(EVENTS)?.rows ?? [];
        const transitions = tableNamed(TRANSITIONS)?.rows ?? [];
        const rejections = tableNamed(REJECTIONS)?.rows ?? [];
        const refreshes = this.dataset.refreshes ?? [];
        if (!commands.length && !events.length && !transitions.length && !rejections.length && !refreshes.length) return [];

        interface Draft {
            ms: number;
            rank: number;
            sortAbout: string;
            sortName: string;
            sortId: string;
            cause?: string;
            /** A cause that is not an event of the log: the source step a re-entry copies from. */
            causeDraft?: Draft;
            causeEvent?: string;
            depth?: number;
            number?: number;
            step: Omit<GenerationStep, 'step'>;
        }
        const drafts: Draft[] = [];
        const draftOfEvent = new Map<string, Draft>();
        const eventName = new Map<string, string>();
        const commandIds = new Set(commands.map(c => String(c.id)));

        const aboutOf = (entity: unknown, id: unknown): GenerationRef | undefined =>
            typeof entity === 'string' && id !== null && id !== undefined && this.isIndividualEntity(entity) ? this.ref(entity, id) : undefined;
        const eventOf = (e: Row): GenerationEvent => {
            const payload = e.payload && typeof e.payload === 'object' && !Array.isArray(e.payload) ? (e.payload as Record<string, unknown>) : typeof e.payload === 'string' ? safeObject(e.payload) : undefined;
            return { id: String(e.id), name: String(e.name), ...(payload && Object.keys(payload).length ? { payload } : {}) };
        };
        const key = (entity: unknown, id: unknown, at: unknown) => `${String(entity)}\u0000${String(id)}\u0000${msOf(at)}`;

        // transitions by the row and instant of the command that fired them; an entity with several machines logs
        // one per machine its operation takes part in, all the same step's (R4.8)
        const transitionAt = new Map<string, Row[]>();
        for (const t of transitions) {
            const k = key(t.entity, t.entity_id, t.at);
            const list = transitionAt.get(k);
            if (list) list.push(t);
            else transitionAt.set(k, [t]);
        }
        const linked = new Set<Row>();
        const transitionDraft = new Map<Row, Draft>();
        // the transitions of the other machines taken with `t`, by the same operation at the same instant
        const alongside = (t: Row): Row[] =>
            (transitionAt.get(key(t.entity, t.entity_id, t.at)) ?? []).filter(x => x !== t && !linked.has(x) && x.machine !== t.machine);

        for (const c of commands) {
            const about = aboutOf(c.about, c.about_id);
            const at = c.about_id !== null && c.about_id !== undefined ? transitionAt.get(key(c.about, c.about_id, c.at)) ?? [] : [];
            const construct = at.length ? this.index.entities.get(String(at[0].entity)) : undefined;
            const fired = construct ? at.find(t => !linked.has(t) && this.index.operationByLabel(construct, String(t.on_label))?.on === c.name) : undefined;
            const also = fired ? alongside(fired) : [];
            if (fired) for (const t of [fired, ...also]) linked.add(t);
            const operation = fired ? String(fired.on_label) : this.operationOf(String(c.name), typeof c.about === 'string' ? c.about : undefined);
            const draft: Draft = {
                ms: msOf(c.at),
                rank: 1,
                sortAbout: `${String(c.about ?? '')}\u0000${String(c.about_id ?? '')}`,
                sortName: String(c.name),
                sortId: String(c.id),
                cause: c.caused_by ? String(c.caused_by) : undefined,
                step: {
                    at: instantText(c.at as Date | string),
                    kind: 'command',
                    outcome: 'accepted',
                    ...(about ? { about } : {}),
                    ...(operation ? { operation } : {}),
                    command: { id: String(c.id), name: String(c.name) },
                    ...(fired ? this.transitionOf(fired, about, also) : {}),
                    exact: false,
                },
            };
            if (fired) for (const t of [fired, ...also]) transitionDraft.set(t, draft);
            drafts.push(draft);
        }
        // a transition whose operation declares no command: a step of its own, naming the operation and no command
        for (const t of transitions) {
            if (linked.has(t)) continue;
            const also = alongside(t);
            for (const x of [t, ...also]) linked.add(x);
            const about = aboutOf(t.entity, t.entity_id);
            const draft: Draft = {
                ms: msOf(t.at),
                rank: 1,
                sortAbout: `${String(t.entity)}\u0000${String(t.entity_id)}`,
                sortName: String(t.on_label),
                sortId: '',
                step: { at: instantText(t.at as Date | string), kind: 'command', outcome: 'accepted', ...(about ? { about } : {}), operation: String(t.on_label), ...this.transitionOf(t, about, also), exact: false },
            };
            for (const x of [t, ...also]) transitionDraft.set(x, draft);
            drafts.push(draft);
        }
        // events: inside the step of the command that emitted them, else a step of their own
        const commandDraft = new Map(drafts.filter(d => d.step.command?.id).map(d => [d.step.command!.id!, d]));
        for (const e of events) {
            eventName.set(String(e.id), String(e.name));
            const by = e.caused_by ? String(e.caused_by) : undefined;
            const owner = by && commandIds.has(by) ? commandDraft.get(by) : undefined;
            if (owner) {
                (owner.step.events ??= []).push(eventOf(e));
                draftOfEvent.set(String(e.id), owner);
                continue;
            }
            const about = aboutOf(e.about, e.about_id);
            const draft: Draft = {
                ms: msOf(e.at),
                rank: 0,
                sortAbout: `${String(e.about ?? '')}\u0000${String(e.about_id ?? '')}`,
                sortName: String(e.name),
                sortId: String(e.id),
                cause: by,
                step: { at: instantText(e.at as Date | string), kind: 'event', ...(about ? { about } : {}), events: [eventOf(e)] },
            };
            draftOfEvent.set(String(e.id), draft);
            drafts.push(draft);
        }
        for (const r of rejections) {
            const about = aboutOf(r.about, r.about_id);
            const args = r.payload && typeof r.payload === 'object' && !Array.isArray(r.payload) ? (r.payload as Record<string, unknown>) : typeof r.payload === 'string' ? safeObject(r.payload) : undefined;
            drafts.push({
                ms: msOf(r.at),
                rank: 2,
                sortAbout: `${String(r.about ?? '')}\u0000${String(r.about_id ?? '')}`,
                sortName: String(r.command),
                sortId: String(r.id),
                step: {
                    at: instantText(r.at as Date | string),
                    kind: 'command',
                    outcome: 'rejected',
                    ...(about ? { about } : {}),
                    ...(r.operation ? { operation: String(r.operation) } : {}),
                    command: { id: String(r.id), name: String(r.command), ...(args && Object.keys(args).length ? { arguments: args } : {}) },
                    // a probe raises no error event: the one a real refusal would raise is not named either
                    rejection: {
                        kind: 'precondition',
                        ...(r.precondition ? { precondition: String(r.precondition) } : {}),
                        ...(r.condition ? { condition: String(r.condition) } : {}),
                        ...(r.state ? { state: String(r.state) } : {}),
                        ...(r.reason ? { reason: String(r.reason) } : {}),
                    },
                    probe: true,
                },
            });
        }

        this.changes(transitions, transitionDraft);

        // a projection's runs (SYNTH-METAMODEL.md, Copy): one exact refresh step per run that changed its rows
        const lastRun = new Map<string, Map<string, GenerationIndividual>>();
        for (const run of refreshes) {
            const info = this.byEntity.get(run.projection);
            if (!info) continue;
            const before = lastRun.get(run.projection) ?? new Map<string, GenerationIndividual>();
            const after = new Map<string, GenerationIndividual>();
            for (const row of run.rows) {
                const ind = this.individual(info, row);
                after.set(String(ind.$id), ind);
            }
            lastRun.set(run.projection, after);
            const refOf = (i: GenerationIndividual): GenerationRef => ({ $ref: i.$entity, id: i.$id, ...(i.$context !== undefined ? { $context: i.$context } : {}) });
            const created = [...after.entries()].filter(([k]) => !before.has(k)).map(([, i]) => refOf(i));
            const removed = [...before.entries()].filter(([k]) => !after.has(k)).map(([, i]) => i);
            const changes: GenerationChange[] = [];
            for (const [k, now] of after) {
                const was = before.get(k);
                if (!was) continue;
                for (const slot of new Set([...Object.keys(was), ...Object.keys(now)])) {
                    if (slot.startsWith('$') || JSON.stringify(was[slot] ?? null) === JSON.stringify(now[slot] ?? null)) continue;
                    changes.push({ target: refOf(now), path: slot, ...(slot in was ? { from: was[slot] } : {}), to: now[slot] ?? null });
                }
            }
            if (!created.length && !removed.length && !changes.length) continue;
            const context = this.contextOf(run.projection);
            const sourceContext = this.contextOf(run.source);
            drafts.push({
                ms: run.at.getTime(),
                rank: 3,
                sortAbout: run.projection,
                sortName: 'refresh',
                sortId: '',
                step: {
                    at: instantText(run.at),
                    kind: 'refresh',
                    // no operation of the model ran: the service that projects the entity is the projection's `by`
                    projection: { entity: run.projection, ...(context !== undefined ? { context } : {}), ...(run.operation ? { by: run.operation } : {}), source: { entity: run.source, ...(sourceContext !== undefined ? { context: sourceContext } : {}) } },
                    ...(created.length ? { created } : {}),
                    ...(removed.length ? { removed } : {}),
                    ...(changes.length ? { changes } : {}),
                    exact: true,
                },
            });
        }

        this.childCreations(drafts);

        // order: by instant; at one instant, causes before effects, events before commands before refusals
        // a re-entry is created by its entity's start transition, caused by the source's step that made its `where` hold
        // (SYNTH-METAMODEL.md, Re-entry), with the event that step emitted when it emitted one
        for (const link of this.dataset.copies ?? []) {
            if (!link.instants) continue;
            link.pairs.forEach(([targetId, sourceId], k) => {
                const at = link.instants![k];
                const t = transitionAt.get(key(link.target, targetId, at.copied))?.[0];
                const s = transitionAt.get(key(link.source, sourceId, at.selected))?.[0];
                const created = t ? transitionDraft.get(t) : undefined;
                const by = s ? transitionDraft.get(s) : undefined;
                if (!created || !by || created === by) return;
                created.causeDraft = by;
                created.causeEvent = by.step.events?.[0]?.name;
            });
        }
        const causeOf = (d: Draft): Draft | undefined => {
            const c = d.causeDraft ?? (d.cause ? draftOfEvent.get(d.cause) : undefined);
            return c && c !== d && c.ms <= d.ms ? c : undefined;
        };
        // a row's steps at one instant follow its walk, which the log table holds in order: the one before comes first,
        // as a cause does (a pinned history's deposit before the publication it allows, whatever caused each)
        const prevOnRow = new Map<Draft, Draft>();
        let last: { row: string; ms: number; d: Draft } | undefined;
        for (const t of transitions) {
            const d = transitionDraft.get(t);
            if (!d) continue;
            const row = `${String(t.entity)}\u0000${String(t.entity_id)}`;
            const ms = msOf(t.at);
            if (last && last.row === row && last.ms === ms && last.d !== d && !prevOnRow.has(d)) prevOnRow.set(d, last.d);
            last = { row, ms, d };
        }
        const depth = (d: Draft, seen = new Set<Draft>()): number => {
            if (d.depth !== undefined) return d.depth;
            if (seen.has(d)) return 0;
            seen.add(d);
            const c = causeOf(d);
            const p = prevOnRow.get(d);
            d.depth = Math.max(c ? depth(c, seen) + 1 : 0, p ? depth(p, seen) + 1 : 0);
            return d.depth;
        };
        for (const d of drafts) depth(d);
        // at one instant, as the interpreter's agenda orders what falls due together (docs/OPERATION_SEMANTICS.md R6.8, R7.4):
        // causes before effects, events before commands before refusals; then the events, commands and operations in
        // the model's declaration order; then their instances in creation order (a tick's events about each instance)
        const declared = new Map<string, number>();
        // a reaction's command ranks by the reaction's declaration (R6.8: "reactions in declaration order")
        const reactionOrder = new Map<string, number>();
        this.index.declared.forEach((d, i) => {
            if (!declared.has(d.construct.name)) declared.set(d.construct.name, i);
            for (const op of d.construct.operations ?? []) if (!declared.has(op.name)) declared.set(op.name, i);
            const r = d.construct as { kind?: string; triggeredBy?: unknown; effects?: unknown };
            if (r.kind === 'reaction' && typeof r.effects === 'string') {
                for (const ev of Array.isArray(r.triggeredBy) ? r.triggeredBy : [r.triggeredBy]) {
                    const key = `${String(ev)}\u0000${r.effects}`;
                    if (!reactionOrder.has(key)) reactionOrder.set(key, i);
                }
            }
        });
        const orderOf = new Map<Draft, number>();
        const order = (d: Draft) => {
            let o = orderOf.get(d);
            if (o === undefined) {
                const viaReaction = d.step.command && d.cause ? reactionOrder.get(`${eventName.get(d.cause) ?? ''}\u0000${d.step.command.name}`) : undefined;
                o = viaReaction ?? declared.get(d.sortName) ?? Number.MAX_SAFE_INTEGER;
                orderOf.set(d, o);
            }
            return o;
        };
        const createdAt = new Map<string, number>();
        for (const d of drafts) if (d.sortAbout && !(createdAt.get(d.sortAbout)! <= d.ms)) createdAt.set(d.sortAbout, d.ms);
        const created = (d: Draft) => createdAt.get(d.sortAbout) ?? d.ms;
        drafts.sort((a, b) => a.ms - b.ms || a.depth! - b.depth! || a.rank - b.rank || order(a) - order(b) || cmp(a.sortName, b.sortName) || created(a) - created(b) || cmp(a.sortAbout, b.sortAbout) || cmp(a.sortId, b.sortId));
        // effects of different causes at one instant, depth and rank: in the order their causes armed them (R6.8's
        // sequence numbers), each group placed once its causes are, the order above kept for one cause's effects
        const position = new Map<Draft, number>();
        for (let i = 0; i < drafts.length; ) {
            let j = i + 1;
            while (j < drafts.length && drafts[j].ms === drafts[i].ms && drafts[j].depth === drafts[i].depth && drafts[j].rank === drafts[i].rank) j++;
            if (j - i > 1) {
                const group = drafts.slice(i, j);
                const causeAt = (d: Draft) => {
                    const c = causeOf(d);
                    return c ? position.get(c) ?? -1 : -1;
                };
                // and of one cause, by its events in order (R6.5: "events in order, reactions in declaration order")
                const eventAt = (d: Draft) => {
                    const c = causeOf(d);
                    return c && d.cause ? (c.step.events ?? []).findIndex(e => e.id === d.cause) : -1;
                };
                const ranked = group.map((d, k) => ({ d, k, c: causeAt(d), e: eventAt(d) })).sort((x, y) => x.c - y.c || x.e - y.e || x.k - y.k);
                ranked.forEach((x, k) => (drafts[i + k] = x.d));
            }
            for (let k = i; k < j; k++) position.set(drafts[k], k);
            i = j;
        }
        drafts.forEach((d, i) => (d.number = i + 1));
        return drafts.map(d => {
            const c = causeOf(d);
            const s = d.step;
            // one key order for every step: what, about what, what it did, what caused it
            const step: GenerationStep = { step: d.number!, at: s.at, kind: s.kind };
            if (s.outcome) step.outcome = s.outcome;
            if (s.about) step.about = s.about;
            if (s.projection) step.projection = s.projection;
            if (s.operation) step.operation = s.operation;
            if (s.command) step.command = s.command;
            if (s.transition) step.transition = s.transition;
            if (s.transitions) step.transitions = s.transitions;
            if (s.created) step.created = s.created;
            if (s.removed) step.removed = s.removed;
            if (s.changes) step.changes = s.changes;
            if (s.exact !== undefined) step.exact = s.exact;
            if (s.events) step.events = s.events;
            if (s.rejection) step.rejection = s.rejection;
            if (s.probe) step.probe = true;
            if (c && c.number! < d.number!) {
                const event = d.causeDraft ? d.causeEvent : eventName.get(d.cause!);
                step.causedBy = { step: c.number!, ...(event ? { event } : {}) };
            }
            return step;
        });
    }

    /** The operation a command triggers: the one of the instance's class (or of any class, when unique) that declares it. */
    private operationOf(command: string, about: string | undefined): string | undefined {
        const k = `${command}\u0000${about ?? ''}`;
        if (this.operations.has(k)) return this.operations.get(k);
        const owners = about ? [this.index.construct(about)].filter((c): c is ConstructModel => !!c) : [...this.index.entities.values(), ...this.index.services.values()];
        const ops = owners.flatMap(c => (c.operations ?? []).filter(op => op.on === command));
        const name = ops.length === 1 ? ops[0].name : undefined;
        this.operations.set(k, name);
        return name;
    }

    private readonly operations = new Map<string, string | undefined>();

    /** A step's transition, or its transitions when it took one in several machines (R4.8), in their declaration order. */
    /**
     * The children an operation creates apart from its owner's creation (`"Define a category" on DefineCategory {
     * resolves Show …; creates Category { … } }`): the generator draws them as rows of their owner, and the history
     * creates each through that operation, as the lead decided on 2026-11-23. One step per child, about the instance
     * the operation acts on (the child's owner, or what it references, or the child itself for an operation of its
     * own), after the first step of the instance it goes after (the one it acts on; for an operation of its own, its
     * owner or the first instance it references that a step acts on) and before that instance's next, so that what
     * needs the child finds it; at the horizon's start when there is none.
     */
    private childCreations(drafts: { ms: number; rank: number; sortAbout: string; sortName: string; sortId: string; step: Omit<GenerationStep, 'step'> }[]): void {
        type Op = { name: string; on?: string; detail?: unknown[] };
        // the operation that creates each entity, an owner's creation and an entity's own start transition aside
        const starts = (c: ConstructModel, op: Op) => (c.stateMachines ?? []).some(sm => (sm.transitions ?? []).some(t => (t.from === '[*]' || t.from === '*') && (t.on === op.name || (op.on !== undefined && t.on === op.on))));
        const creator = new Map<string, { owner: ConstructModel; op: Op; transition: boolean }>();
        // every operation that creates each entity, apart from its owner's creation
        const allCreators = new Map<string, { owner: ConstructModel; op: Op }[]>();
        // an operation that takes a transition of its owner's machine: the generator plans its steps already
        const takes = (c: ConstructModel, op: Op) => (c.stateMachines ?? []).some(sm => (sm.transitions ?? []).some(t => t.on === op.name || (op.on !== undefined && t.on === op.on)));
        for (const { construct: c } of this.index.declared) {
            for (const op of (c.operations ?? []) as Op[]) {
                if (!op.on || starts(c, op)) continue;
                const made: string[] = [];
                const walk = (cs: unknown[]) => {
                    for (const x of cs as { kind?: string; type?: string; body?: unknown[] }[]) {
                        if (x.kind === 'creates' && x.type) made.push(x.type);
                        if (x.kind === 'foreach') walk(x.body ?? []);
                    }
                };
                walk(op.detail ?? []);
                for (const x of made) {
                    if (!allCreators.has(x)) allCreators.set(x, []);
                    allCreators.get(x)!.push({ owner: c, op });
                    const e = this.index.entities.get(x);
                    // an entity a start transition of its own creates is planned by its transitions
                    if (!e || creator.has(x) || (e.stateMachines ?? []).some(sm => (sm.transitions ?? []).some(t => t.from === '[*]' || t.from === '*'))) continue;
                    creator.set(x, { owner: c, op, transition: takes(c, op) });
                }
            }
        }
        if (!creator.size) return;
        const refOf = (i: GenerationIndividual): GenerationRef => ({ $ref: i.$entity, id: i.$id, ...(i.$context !== undefined ? { $context: i.$context } : {}) });
        const keyOfRef = (entity: string, id: unknown) => `${entity}\u0000${String(id)}`;
        // each instance's steps, in time: the instant a child's step goes after
        const stepsOf = new Map<string, number[]>();
        for (const d of drafts) {
            const about = d.step.about as GenerationRef | undefined;
            if (!about) continue;
            const k = keyOfRef(about.$ref, about.id);
            if (!stepsOf.has(k)) stepsOf.set(k, []);
            stepsOf.get(k)!.push(d.ms);
        }
        for (const list of stepsOf.values()) list.sort((a, b) => a - b);
        const from = this.dataset.manifest?.horizon?.from;
        const start = from !== undefined ? new Date(from as Date | string).getTime() : undefined;
        // every instance, with its owner when it is a child
        const all: { ind: GenerationIndividual; parent?: GenerationIndividual }[] = [];
        const visit = (ind: GenerationIndividual, parent?: GenerationIndividual) => {
            all.push({ ind, parent });
            for (const [k, v] of Object.entries(ind)) {
                if (k.startsWith('$') || !Array.isArray(v)) continue;
                for (const x of v) if (x && typeof x === 'object' && '$entity' in (x as object)) visit(x as GenerationIndividual, ind);
            }
        };
        for (const ind of this.built ?? []) visit(ind);
        const byKey = new Map(all.map(x => [keyOfRef(x.ind.$entity, x.ind.$id), x.ind]));
        const refersTo = (from_: GenerationIndividual, entity: string): GenerationIndividual | undefined => {
            for (const [k, v] of Object.entries(from_)) {
                if (k.startsWith('$')) continue;
                for (const r of Array.isArray(v) ? v : [v]) {
                    if (!r || typeof r !== 'object' || !('$ref' in (r as object))) continue;
                    const o = r as GenerationRef;
                    if (o.$ref === entity) {
                        const hit = byKey.get(keyOfRef(entity, o.id));
                        if (hit) return hit;
                    }
                }
            }
            return undefined;
        };
        // the children of each instance, in order: those of one owner take its gap one after the other
        const planned: { child: GenerationIndividual; about: GenerationIndividual; anchor?: GenerationIndividual; op: Op }[] = [];
        // the steps the generator planned for an operation that takes a transition, by the instance they are about
        const transitionSteps = new Map<string, typeof drafts>();
        for (const d of drafts) {
            const about = d.step.about as GenerationRef | undefined;
            if (!about || d.step.kind !== 'command' || d.step.outcome !== 'accepted' || !d.step.operation) continue;
            const k = `${keyOfRef(about.$ref, about.id)}\u0000${d.step.operation}`;
            if (!transitionSteps.has(k)) transitionSteps.set(k, []);
            transitionSteps.get(k)!.push(d);
        }
        for (const list of transitionSteps.values()) list.sort((a, b) => a.ms - b.ms);
        const usedSteps = new Map<string, number>();
        const stepsFor = new Map<string, typeof drafts>();
        // the children beyond the steps the generator planned for their transition: a step of their own, only while
        // the owner stands in a state where that operation leaves it where it is (a self-loop), so that the owner's
        // planned walk stays as it is
        const extra: { child: GenerationIndividual; about: GenerationIndividual; op: Op; owner: ConstructModel }[] = [];
        for (const { ind, parent } of all) {
            const c = creator.get(ind.$entity);
            if (!c) continue;
            let about: GenerationIndividual | undefined;
            if (c.owner.name === ind.$entity) about = ind;
            else if (parent && parent.$entity === c.owner.name) about = parent;
            else about = refersTo(ind, c.owner.name) ?? all.find(x => x.ind.$entity === c.owner.name && refersTo(x.ind, ind.$entity) === ind)?.ind;
            if (!about) continue;
            // what it goes after: the instance the operation acts on; for an operation of its own, its owner, else the
            // first instance it references that a step acts on
            let anchor: GenerationIndividual | undefined = about === ind ? parent : about;
            if (!anchor && about === ind) {
                for (const [k, v] of Object.entries(ind)) {
                    if (k.startsWith('$')) continue;
                    const r = (Array.isArray(v) ? v : [v]).find(x => x && typeof x === 'object' && '$ref' in (x as object) && stepsOf.has(keyOfRef((x as GenerationRef).$ref, (x as GenerationRef).id))) as GenerationRef | undefined;
                    if (r) {
                        anchor = byKey.get(keyOfRef(r.$ref, r.id));
                        if (anchor) break;
                    }
                }
            }
            // an operation that takes a transition of the instance it acts on: the child is created by the step the
            // generator planned for it (the k-th child by the k-th step), not by a step of its own
            if (c.transition) {
                // the steps planned for every operation of the owner that takes a transition and creates the child, in time
                const ops = (allCreators.get(ind.$entity) ?? []).filter(a => a.owner === c.owner && takes(a.owner, a.op)).map(a => a.op.name);
                const k = `${keyOfRef(about.$entity, about.$id)}\u0000${ind.$entity}`;
                if (!stepsFor.has(k)) stepsFor.set(k, ops.flatMap(name => transitionSteps.get(`${keyOfRef(about.$entity, about.$id)}\u0000${name}`) ?? []).sort((a, b) => a.ms - b.ms));
                const i = usedSteps.get(k) ?? 0;
                const step = stepsFor.get(k)![i];
                if (step) {
                    usedSteps.set(k, i + 1);
                    step.step.created = [...(step.step.created ?? []), refOf(ind)];
                } else extra.push({ child: ind, about, op: c.op, owner: c.owner });
                continue;
            }
            planned.push({ child: ind, about, anchor, op: c.op });
        }
        if (extra.length) {
            // each owner's states in time: the state it stands in from each of its steps on, per machine
            const walk = new Map<string, { ms: number; machine: string; to: string }[]>();
            for (const d of drafts) {
                const about = d.step.about as GenerationRef | undefined;
                if (!about || d.step.outcome === 'rejected') continue;
                const k = keyOfRef(about.$ref, about.id);
                for (const t of d.step.transitions ?? (d.step.transition ? [d.step.transition] : [])) {
                    if (!walk.has(k)) walk.set(k, []);
                    walk.get(k)!.push({ ms: d.ms, machine: t.machine, to: t.to });
                }
            }
            for (const list of walk.values()) list.sort((a, b) => a.ms - b.ms);
            const placedIn = new Map<string, number>();
            for (const x of extra) {
                const k = keyOfRef(x.about.$entity, x.about.$id);
                // the operations of the owner that create the child and loop on a state of its machine
                const loops = (allCreators.get(x.child.$entity) ?? [])
                    .filter(a => a.owner === x.owner)
                    .flatMap(a => (x.owner.stateMachines ?? []).flatMap(sm => (sm.transitions ?? []).filter(t => (t.on === a.op.name || (a.op.on !== undefined && t.on === a.op.on)) && t.from === t.to).map(t => ({ machine: sm.name, state: t.from, op: a.op }))));
                if (!loops.length) continue;
                const states = walk.get(k) ?? [];
                // the first stretch the owner stands in a state the operation loops on, and the next step after it
                let slot: { from: number; to: number; machine: string; state: string; op: Op } | undefined;
                for (let i = 0; i < states.length && !slot; i++) {
                    const loop = loops.find(l => l.machine === states[i].machine && l.state === states[i].to);
                    if (!loop) continue;
                    const next = states.slice(i + 1).find(s2 => s2.machine === states[i].machine);
                    slot = { from: states[i].ms, to: next ? next.ms : states[i].ms + 86_400_000, machine: loop.machine, state: loop.state, op: loop.op };
                }
                if (!slot) continue;
                const n = (placedIn.get(k) ?? 0) + 1;
                placedIn.set(k, n);
                const gap = Math.max(2, slot.to - slot.from);
                const ms = slot.from + Math.max(1, Math.min(60_000 * n, Math.floor((gap * n) / (extra.length + 2))));
                if (ms >= slot.to) continue;
                drafts.push({
                    ms,
                    rank: 1,
                    sortAbout: `${x.about.$entity}\u0000${String(x.about.$id)}`,
                    sortName: slot.op.on!,
                    sortId: String(x.child.$id),
                    step: {
                        at: instantText(new Date(ms)),
                        kind: 'command',
                        outcome: 'accepted',
                        about: refOf(x.about),
                        operation: slot.op.name,
                        command: { name: slot.op.on! },
                        transition: { machine: slot.machine, from: slot.state, to: slot.state },
                        created: [refOf(x.child)],
                        exact: false,
                    },
                });
            }
        }
        const rank = new Map<string, number>();
        const ofAnchor = new Map<string, number>();
        for (const p of planned) {
            const k = p.anchor ? keyOfRef(p.anchor.$entity, p.anchor.$id) : '';
            ofAnchor.set(k, (ofAnchor.get(k) ?? 0) + 1);
        }
        for (const p of planned) {
            const k = p.anchor ? keyOfRef(p.anchor.$entity, p.anchor.$id) : '';
            const steps = p.anchor ? stepsOf.get(k) ?? [] : [];
            const n = ofAnchor.get(k) ?? 1;
            const i = rank.get(k) ?? 0;
            rank.set(k, i + 1);
            let ms: number | undefined;
            if (steps.length) {
                // after the anchor's first step, within half the time to its next (a minute when it has no next)
                const gap = steps.length > 1 ? Math.max(0, steps[1] - steps[0]) / 2 : 60_000;
                const each = Math.max(1, Math.min(1000, Math.floor(gap / (n + 1))));
                ms = steps[0] + (i + 1) * each;
            } else if (start !== undefined) ms = start + i;
            if (ms === undefined) continue;
            const about = refOf(p.about);
            drafts.push({
                ms,
                rank: 1,
                sortAbout: `${p.about.$entity}\u0000${String(p.about.$id)}`,
                sortName: p.op.on!,
                sortId: String(p.child.$id),
                step: {
                    at: instantText(new Date(ms)),
                    kind: 'command',
                    outcome: 'accepted',
                    about,
                    operation: p.op.name,
                    command: { name: p.op.on! },
                    created: [refOf(p.child)],
                    exact: false,
                },
            });
        }
    }

    private transitionOf(t: Row, about: GenerationRef | undefined, also: Row[] = []): Pick<GenerationStep, 'transition' | 'transitions' | 'created'> {
        const one = (x: Row) => ({ machine: String(x.machine), from: String(x.from_state), to: String(x.to_state) });
        const construct = this.index.entities.get(String(t.entity));
        const rank = (x: Row) => (construct?.stateMachines ?? []).findIndex(sm => sm.name === x.machine);
        const all = [t, ...also].sort((a, b) => rank(a) - rank(b));
        return {
            ...(all.length > 1 ? { transitions: all.map(one) } : { transition: one(t) }),
            ...(t.from_state === START && about ? { created: [about, ...this.createdWith(about, this.createdBy(construct, String(t.on_label)))] } : {}),
        };
    }

    private ownedLookup?: InstanceLookup<GenerationIndividual>;

    /** The entity types an operation of a construct creates, by its label: its `creates` clauses, in a foreach too. */
    private createdBy(construct: ConstructModel | undefined, label: string): Set<string> {
        const out = new Set<string>();
        const op = construct ? (construct.operations ?? []).find(o => o.name === label) : undefined;
        const walk = (cs: unknown[]) => {
            for (const x of cs as { kind?: string; type?: string; body?: unknown[] }[]) {
                if (x.kind === 'creates' && x.type) out.add(x.type);
                if (x.kind === 'foreach') walk(x.body ?? []);
            }
        };
        walk(((op as { detail?: unknown[] } | undefined)?.detail ?? []) as unknown[]);
        return out;
    }


    /**
     * The child entities an instance owns from its creation (`OrderLine` in its `Order`): created by the step that
     * creates their owner, as an interpreter's step lists them; a child that takes a start transition of its own
     * is created by that step instead. With the types its creation's operation creates, only those: a child another
     * operation creates is created by that operation's step (`childCreations`).
     */
    private createdWith(about: GenerationRef, types?: ReadonlySet<string>): GenerationRef[] {
        this.ownedLookup ??= new InstanceLookup(allIndividuals({ individuals: this.individuals() }).map(x => x.individual));
        const owner = this.ownedLookup.one(about);
        const out: GenerationRef[] = [];
        const visit = (ind: GenerationIndividual) => {
            for (const [k, v] of Object.entries(ind)) {
                if (k.startsWith('$') || !Array.isArray(v)) continue;
                for (const x of v) {
                    if (!x || typeof x !== 'object' || !('$entity' in x) || !('$id' in x)) continue;
                    const child = x as GenerationIndividual;
                    const c = this.index.rowSource(child.$entity);
                    if (c && this.index.machine(c)) continue;
                    // a child its owner's creation does not create is not listed by it (another operation creates it, or none)
                    if (types && !types.has(child.$entity)) continue;
                    out.push({ $ref: child.$entity, id: child.$id, ...(child.$context !== undefined ? { $context: child.$context } : {}) });
                    visit(child);
                }
            }
        };
        if (owner) visit(owner);
        return out;
    }

    /**
     * What each walked step set that the model lets us know: the state field (the
     * literal each state is stored as), and the fields its operation sets, replayed as
     * the walk set them (`now()`, `today()`, a literal, arithmetic over what it knew).
     * An assignment synthy cannot evaluate (a command argument) gives the row's own
     * value when no later step sets the field; otherwise its value is unknown, so it
     * is not listed and the next change has no `from`. A field's changes are kept up to
     * the last one that agrees with the row's final value (a later assignment the row
     * does not carry, such as a clock set again, is left out); before its first change
     * a field holds its declared default, else null.
     */
    private changes(transitions: Row[], draftOf: Map<Row, { step: Omit<GenerationStep, 'step'> }>): void {
        const byRow = new Map<string, Row[]>();
        for (const t of transitions) {
            const k = `${String(t.entity)}\u0000${String(t.entity_id)}`;
            const list = byRow.get(k);
            if (list) list.push(t);
            else byRow.set(k, [t]);
        }
        for (const logged of byRow.values()) {
            const entity = String(logged[0].entity);
            const info = this.byEntity.get(entity);
            if (!info || !this.isIndividualEntity(entity)) continue;
            const row = this.rowById(info, logged[0].entity_id);
            if (!row) continue;
            // the walked machine's steps: those the others took with them are the same steps' (R4.8), their state
            // fields given by the replayed walk below
            const walked = this.index.machine(info.construct)?.name;
            const machines = info.construct.stateMachines ?? [];
            const walk = logged.filter(t => machines.length < 2 || t.machine === walked);
            if (!walk.length) continue;
            const steps = [...walk].sort((a, b) => msOf(a.at) - msOf(b.at));
            const target = this.refTo(info, row);
            const pending = new Map<Row, GenerationChange[]>();
            const add = (t: Row, c: GenerationChange) => {
                const list = pending.get(t);
                if (list) list.push(c);
                else pending.set(t, [c]);
            };
            const scalarColumn = (field: string): Column | undefined => {
                const cols = info.bySlot.get(field);
                return cols?.length === 1 && cols[0].path.length <= 1 && cols[0].role !== 'fk' && cols[0].role !== 'identity' ? cols[0] : undefined;
            };
            // the state field, through the machine each step names
            const machine = (this.index.machinesOf(info.construct).find(sm => sm.name === steps[0].machine) ?? undefined) as StateMachineModel | undefined;
            const binding = machine ? this.index.stateBinding(info.construct, machine) : undefined;
            const stateCol = binding ? scalarColumn(binding.field.name) : undefined;
            if (binding && stateCol) {
                const lit = (s: unknown) => (s === START ? null : binding.literalOf[String(s)] ?? String(s));
                const last = steps[steps.length - 1];
                if (cell(row[stateCol.name], stateCol.type) === lit(last.to_state)) {
                    for (const t of steps) add(t, { target, path: binding.field.name, from: lit(t.from_state), to: lit(t.to_state) });
                }
            }
            // the other machines' state fields, from their own transition rows (R4.8); the replayed walk does not give them
            const otherFields = new Set<string>();
            for (const sm of machines.length > 1 ? machines : []) {
                if (sm.name === walked) continue;
                const b = this.index.stateBinding(info.construct, sm);
                if (!b) continue;
                otherFields.add(b.field.name);
                const col = scalarColumn(b.field.name);
                const own = logged.filter(t => t.machine === sm.name).sort((a, b) => msOf(a.at) - msOf(b.at));
                if (!col || !own.length) continue;
                const lit = (x: unknown) => (x === START ? null : b.literalOf[String(x)] ?? String(x));
                if (cell(row[col.name], col.type) !== lit(own[own.length - 1].to_state)) continue;
                for (const t of own) add(t, { target, path: b.field.name, from: lit(t.from_state), to: lit(t.to_state) });
            }
            // the fields the operations set, as the walk set them: the row's own steps replayed, so a value computed
            // along the way (`contractVersion + 1`) is known, and one assigned from what synthy cannot evaluate
            // (`amount = command.amount`) is the row's own value when no later step sets it, unknown otherwise
            const replay = applyPath(info.construct, this.index, steps.map(t => ({ from: String(t.from_state), to: String(t.to_state), on: String(t.on_label) })), steps.map(t => new Date(msOf(t.at))));
            const assigned = new Map<string, { t: Row; to?: unknown; opaque?: true }[]>();
            const push = (field: string, x: { t: Row; to?: unknown; opaque?: true }) => {
                if (field === binding?.field.name || otherFields.has(field) || !this.index.fieldOf(info.construct, field) || !scalarColumn(field)) return;
                const list = assigned.get(field) ?? [];
                list.push(x);
                assigned.set(field, list);
            };
            replay.steps.forEach((s, k) => {
                for (const [field, v] of Object.entries(s.sets)) push(field, { t: steps[k], to: v });
                for (const field of s.opaque ?? []) push(field, { t: steps[k], opaque: true });
            });
            for (const [field, list] of assigned) {
                const col = scalarColumn(field)!;
                const final = cell(row[col.name], col.type);
                // what each assignment gave: a known value, the final value for an opaque last one, else unknown
                const UNKNOWN = Symbol('unknown');
                const values = list.map((x, k) => (x.opaque ? (k === list.length - 1 ? final : UNKNOWN) : cell(x.to, col.type)));
                let lastAgreeing = -1;
                values.forEach((v, k) => {
                    if (v === final) lastAgreeing = k;
                });
                // before its first change the field holds what the row was created with: its declared default, else nothing
                const declared = this.index.defaultOf(this.index.fieldOf(info.construct, field)!);
                let from: unknown = declared === undefined ? null : cell(declared, col.type);
                for (let k = 0; k <= lastAgreeing; k++) {
                    const to = values[k];
                    if (to !== UNKNOWN) add(list[k].t, { target, path: field, ...(from !== UNKNOWN ? { from } : {}), to });
                    from = to;
                }
            }
            // a step of several machines has a transition row in each: their changes are the one step's
            for (const [t, changes] of pending) {
                const d = draftOf.get(t);
                if (d && changes.length) d.step.changes = d.step.changes && t.machine !== walked ? [...d.step.changes, ...changes] : changes;
            }
        }
    }

    // --- checks -----------------------------------------------------------------

    /** The rollups, products and equalities through a reference the facts declare, on each instance; the equalities that hold as same values. */
    checks(): { checks: GenerationCheck[]; sameValues: GenerationSameValue[] } {
        this.individuals(); // places the value elements a check may be about
        const checks: GenerationCheck[] = [];
        const sameValues: GenerationSameValue[] = [];
        for (const f of this.dataset.facts as Fact[]) {
            if (f.kind === 'rollup') {
                const parent = this.infos.get(f.parentTable);
                const child = this.infos.get(f.childTable);
                if (!parent || !child || !this.isIndividualEntity(parent.entity)) continue;
                const slot = this.collectionSlot(parent.construct, child.entity) ?? this.unnamedCollection(parent.construct, child.entity);
                const label = `${this.pathText(parent, f.parentColumn)} = Σ ${slot}.${this.pathText(child, f.childColumn)}`;
                for (const row of parent.table.rows) {
                    if (this.exactLookup && this.cell(parent, row, f.parentId) === undefined) continue;
                    const kids = this.rowsWhere(child, f.fkColumn, row[f.parentId]).map(r => num(this.cell(child, r, f.childColumn))).filter(Number.isFinite);
                    const sum = kids.reduce((a, b) => a + b, 0);
                    const total = num(this.cell(parent, row, f.parentColumn));
                    const terms = kids.slice(0, MAX_SUM_TERMS).map(v => fixed(v, f.decimals)).join(' + ') + (kids.length > MAX_SUM_TERMS ? ` + … (${kids.length} terms)` : '');
                    const source = sourceOf(f.source, `rollup ${parent.entity}.${this.pathOf(parent, f.parentColumn)} from ${child.entity}.${this.pathOf(child, f.childColumn)}`);
                    const enforcement = enforcementOf(this.index, source);
                    checks.push({ about: this.refTo(parent, row), label, holds: near(sum, total, f.decimals), detail: `${fixed(total, f.decimals)} = ${kids.length ? terms : `0 (no ${slot})`}`, source, ...(enforcement ? { enforcement } : {}) });
                }
            } else if (f.kind === 'product_equality') {
                const t = this.infos.get(f.table);
                if (!t) continue;
                const label = `${this.pathText(t, f.column)} = ${this.pathText(t, f.factorA)} × ${this.pathText(t, f.factorB)}`;
                for (const row of t.table.rows) {
                    const where = this.whereOf(t, row);
                    if (!where) continue;
                    if (this.exactLookup && this.cell(t, row, f.column) === undefined) continue;
                    const a = num(this.cell(t, row, f.factorA));
                    const b = num(this.cell(t, row, f.factorB));
                    const v = num(this.cell(t, row, f.column));
                    const source = sourceOf(f.source);
                    const enforcement = enforcementOf(this.index, source);
                    checks.push({ about: where.about, ...(where.path ? { path: where.path } : {}), label, holds: near(a * b, v, f.decimals), detail: `${fixed(v, f.decimals)} = ${fixed(a, f.decimals)} × ${Number.isInteger(b) ? b : fixed(b, f.decimals)}`, source, ...(enforcement ? { enforcement } : {}) });
                }
            } else if (f.kind === 'equality_via_parent') {
                const t = this.infos.get(f.table);
                const parent = this.infos.get(f.parentTable);
                if (!t || !parent || !this.isIndividualEntity(parent.entity)) continue;
                const refName = this.referenceName(t.construct, f.fkColumn, parent.entity);
                const label = `${this.pathText(t, f.column)} = ${refName}.${this.pathText(parent, f.parentColumn)}`;
                for (const row of t.table.rows) {
                    const where = this.whereOf(t, row);
                    const prow = this.rowsWhere(parent, f.parentId, row[f.fkColumn])[0];
                    if (!where || !prow) continue;
                    if (this.exactLookup && (this.cell(t, row, f.column) === undefined || this.cell(parent, prow, f.parentColumn) === undefined)) continue;
                    const v = num(this.cell(t, row, f.column));
                    const pv = num(this.cell(parent, prow, f.parentColumn));
                    const holds = near(v, pv, f.decimals);
                    const source = sourceOf(f.source);
                    const enforcement = enforcementOf(this.index, source);
                    checks.push({ about: where.about, ...(where.path ? { path: where.path } : {}), label, holds, detail: `${fixed(v, f.decimals)} = ${fixed(pv, f.decimals)}`, source, ...(enforcement ? { enforcement } : {}) });
                    // a same value is one the document writes the same on both sides (Same value), not one the facts' rounding accepts
                    if (holds && sameValue(Number(v.toFixed(6)), Number(pv.toFixed(6)))) {
                        const from = where.path ? `${where.path}.${this.pathOf(t, f.column)}` : this.pathOf(t, f.column);
                        sameValues.push({ from: where.about, to: this.refTo(parent, prow), pairs: [[from, this.pathOf(parent, f.parentColumn)]], label: `${where.path ? `${where.path}.` : ''}${this.pathText(t, f.column)} = ${refName}.${this.pathText(parent, f.parentColumn)}` });
                    }
                }
            }
        }
        // copies (SYNTH-METAMODEL.md, Copy): each copied field the copy and its source still hold the same is a same value
        const lookup = new InstanceLookup(allIndividuals({ individuals: this.individuals() }).map(x => x.individual));
        const refOf = (i: GenerationIndividual): GenerationRef => ({ $ref: i.$entity, id: i.$id, ...(i.$context !== undefined ? { $context: i.$context } : {}) });
        for (const link of this.dataset.copies ?? []) {
            const sourceInfo = this.byEntity.get(link.source);
            for (const [copyId, sourceId] of link.pairs) {
                const copy = lookup.one({ $ref: link.target, id: copyId });
                const src = lookup.one({ $ref: link.source, id: sourceId });
                if (!copy || !src) continue;
                // a path through one reference of the source reads the instance it references: one entry per instance
                const byTarget = new Map<string, { to: GenerationIndividual; pairs: [string, string][] }>();
                for (const f of link.fields) {
                    if (f.from === undefined) continue;
                    const segs = f.from.split('.');
                    const via = sourceInfo ? (sourceInfo.construct.references ?? []).find(r => r.name === segs[0] && parseCardinality(r.cardinality).single) ?? (sourceInfo.construct.fields ?? []).find(x => x.name === segs[0] && this.index.typeOf(x.type).kind === 'entity') : undefined;
                    let to: GenerationIndividual | undefined = src;
                    let path = f.from;
                    if (via && segs.length > 1) {
                        const r = src[segs[0]] as GenerationRef | null | undefined;
                        to = r ? lookup.one(r) : undefined;
                        path = segs.slice(1).join('.');
                    }
                    if (!to) continue;
                    const a = readSide(this.index, copy, f.field);
                    const b = readSide(this.index, to, path);
                    if (a === undefined || b === undefined || a === null || b === null || !sameValue(a, b)) continue;
                    const k = `${to.$entity}\u0000${String(to.$id)}`;
                    const e = byTarget.get(k) ?? { to, pairs: [] };
                    e.pairs.push([f.field, path]);
                    byTarget.set(k, e);
                }
                for (const e of byTarget.values()) sameValues.push({ from: refOf(copy), to: refOf(e.to), pairs: e.pairs, label: link.label ?? (link.operation ? `copied by ${link.operation}` : `a copy of ${link.source}`) });
            }
        }
        return { checks, sameValues };
    }

    /** The instance a check is about: the row's own individual, or the owner of a value element with the element's slot path (`lines[2]`). */
    private whereOf(info: TableInfo, row: Row): { about: GenerationRef; path?: string } | undefined {
        if (info.owner?.values) {
            const place = this.places.get(row);
            return place ? { about: place.owner, path: `${place.slot}[${place.position}]` } : undefined;
        }
        return this.isIndividualEntity(info.entity) ? { about: this.refTo(info, row) } : undefined;
    }

    /** The slot path a column holds, dotted (`totalAmount.amount`). */
    private pathOf(info: TableInfo, column: string): string {
        const col = info.table.columns.find(c => c.name === column);
        return (col?.path.length ? col.path : [column]).join('.');
    }

    /** The path as a card shows it: a money value's `amount` reads as the value itself (`totalAmount`). */
    private pathText(info: TableInfo, column: string): string {
        const col = info.table.columns.find(c => c.name === column);
        const path = col?.path.length ? col.path : [column];
        if (path.length >= 2 && path[path.length - 1] === 'amount') {
            let owner: ConstructModel | undefined = info.construct;
            for (const seg of path.slice(0, -1)) {
                const f: FieldModel | undefined = owner ? this.index.fieldOf(owner, seg) : undefined;
                const t: TypeInfo | undefined = f ? this.index.typeOf(f.type) : undefined;
                owner = t?.kind === 'value' ? this.index.values.get(t.name) : undefined;
            }
            const members = (owner?.fields ?? []).map(f => f.name);
            if (members.includes('amount') && members.includes('currency')) return path.slice(0, -1).join('.');
        }
        return path.join('.');
    }

    /** The model's name of the reference a key column holds. */
    private referenceName(c: ConstructModel, fkColumn: string, target: string): string {
        const r = (c.references ?? []).find(x => x.target === target && (fkColumn === `${x.name}_id` || fkColumn === x.name));
        if (r) return r.name;
        const f = (c.fields ?? []).find(x => x.type === target && fkColumn === `${x.name}_id`);
        return f ? f.name : fkColumn.replace(/_id$/, '');
    }
}

const MAX_SUM_TERMS = 6;

const num = (v: unknown): number => (typeof v === 'number' ? v : v === null || v === undefined || v === '' ? Number.NaN : Number(v));
const fixed = (v: number, decimals: number): string => (Number.isFinite(v) ? v.toFixed(decimals) : 'null');

/** Within 1e-6, or equal once rounded to the fact's decimals: the verifier's rule. */
function near(a: number, b: number, decimals: number): boolean {
    return Number.isFinite(a) && Number.isFinite(b) && (Math.abs(a - b) <= 1e-6 || Number(a.toFixed(decimals)) === Number(b.toFixed(decimals)));
}

/** The declaration a fact comes from: an invariant of the model, else the scenario's rollup, a derivation. */
function sourceOf(source: string, stated?: string): GenerationCheck['source'] {
    const inv = /^invariant (.+)$/.exec(source);
    if (inv) return { kind: 'invariant', name: inv[1] };
    const where = source.replace(/ \(rollup\)$/, '');
    return { kind: 'derivation', name: stated ? `scenario ${where}: ${stated}` : `scenario ${where}` };
}

/** The enforcement of the invariant a check comes from (`Order.x`), `rejection` when it declares none; none for a derivation. */
export function enforcementOf(index: DomainIndex, source: GenerationCheck['source']): GenerationCheck['enforcement'] {
    if (source?.kind === 'constraint' || source?.kind === 'precondition') return 'rejection';
    if (source?.kind !== 'invariant' || !source.name) return undefined;
    const [owner, ...rest] = source.name.split('.');
    const name = rest[rest.length - 1];
    const c = index.rowSource(owner);
    const declared = c ? [...index.invariantsOf(c).map(x => x.inv), ...(c.stateMachines ?? []).flatMap(sm => (sm.states ?? []).flatMap(s => s.invariants ?? []))].find(i => i.name === name)?.enforcement : undefined;
    return levelOf(declared);
}


function safeObject(text: string): Record<string, unknown> | undefined {
    try {
        const v = JSON.parse(text);
        return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
    } catch {
        return undefined;
    }
}

// ---------------------------------------------------------------------------
// Reading a generation back: one individual and its history
// ---------------------------------------------------------------------------

/** An individual found in a generation, with the owners it is nested in (outermost first). */
export interface FoundIndividual {
    individual: GenerationIndividual;
    owners: GenerationRef[];
}

/** Every individual of a generation, nested ones included, with the owners they sit in. */
export function allIndividuals(gen: Pick<Generation, 'individuals'>): FoundIndividual[] {
    const out: FoundIndividual[] = [];
    const visit = (ind: GenerationIndividual, owners: GenerationRef[]) => {
        out.push({ individual: ind, owners });
        const here: GenerationRef = { $ref: ind.$entity, id: ind.$id, ...(ind.$context !== undefined ? { $context: ind.$context } : {}) };
        for (const [k, v] of Object.entries(ind)) {
            if (k.startsWith('$') || !Array.isArray(v)) continue;
            for (const x of v) if (isIndividual(x)) visit(x, [...owners, here]);
        }
    };
    for (const ind of gen.individuals ?? []) visit(ind, []);
    return out;
}

/**
 * The individuals of `entity` whose identity is `id`, or starts with it when no
 * identity equals it (a uuid's first characters are enough); `context` narrows
 * them when two contexts declare the name.
 */
export function findIndividuals(gen: Pick<Generation, 'individuals'>, entity: string, id: string, context?: string): FoundIndividual[] {
    const of = allIndividuals(gen).filter(f => f.individual.$entity === entity && (context === undefined || f.individual.$context === undefined || f.individual.$context === context));
    const exact = of.filter(f => String(f.individual.$id) === id);
    return exact.length ? exact : of.filter(f => String(f.individual.$id).startsWith(id));
}

/** The steps of the log that concern one instance: about it, creating it, or changing one of its slots. */
export function historyOf(gen: Pick<Generation, 'log'>, ref: GenerationRef): GenerationStep[] {
    // the same instance: entity and identity equal, $context equal or left out on either side (Individual, $context)
    const same = (r: GenerationRef | undefined) => !!r && r.$ref === ref.$ref && String(r.id) === String(ref.id) && (r.$context === undefined || ref.$context === undefined || r.$context === ref.$context);
    return (gen.log ?? []).filter(s => same(s.about) || (s.created ?? []).some(same) || (s.changes ?? []).some(c => same(c.target)));
}

/** The checks about one instance. */
export function checksOf(gen: Pick<Generation, 'checks'>, ref: GenerationRef): GenerationCheck[] {
    return (gen.checks ?? []).filter(c => c.about.$ref === ref.$ref && String(c.about.id) === String(ref.id) && (c.about.$context === undefined || ref.$context === undefined || c.about.$context === ref.$context));
}

function isIndividual(x: unknown): x is GenerationIndividual {
    return !!x && typeof x === 'object' && '$entity' in (x as object) && '$id' in (x as object);
}

/**
 * A side of a same value (GENERATION-METAMODEL.md, Same value): a slot path, or the identity named by the field the
 * model declares as the identity, its value the `$id` when the individual does not repeat it as a slot.
 */
function readSide(index: DomainIndex, ind: GenerationIndividual, path: string): unknown {
    const v = readSlot(ind, path);
    if (v !== undefined) return v;
    return index.rowSource(ind.$entity)?.identity?.name === path ? ind.$id : undefined;
}

/** The value at a slot path of an individual (dots for members), undefined when it does not hold it. */
function readSlot(ind: Record<string, unknown>, path: string): unknown {
    let cur: unknown = ind;
    for (const s of path.split('.')) {
        if (!cur || typeof cur !== 'object' || Array.isArray(cur) || !(s in (cur as Record<string, unknown>))) return undefined;
        cur = (cur as Record<string, unknown>)[s];
    }
    return cur;
}

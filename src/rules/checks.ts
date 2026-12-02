/**
 * The model's rules evaluated on the individuals of a generation, for the cards of an
 * instance page (decision 4 of the model-to-instances plan: an edit is free, the rules are evaluated
 * again, a broken rule shows ✗). No dataset: references and owned parts are read from
 * the generation itself. Pure and browser-safe (it is in the bundle).
 *
 *   evaluateChecks(generation, domain, { about, now, scenario }) → { checks, unreadable }
 *
 * What is checked, on each instance (or each instance of `about`):
 * - field constraints (`docs/OPERATION_SEMANTICS.md` R5.4): required (the absence of
 *   `optional`), min / max / range, minLength / maxLength, pattern, enum membership,
 *   `unique` among the instances of the generation; on the members of the values the
 *   instance holds and on the elements of its owned value collections too; the
 *   cardinality of its references, and that each reference names an instance (a reference
 *   pointing beyond the generation decides nothing: rule 2 allows it, it is counted in
 *   `unreadable`);
 * - invariants (R5.2, R5.3, R5.5): its entity's, those declared `on` it, those of the
 *   state it is in, those of the value types it holds; `every x in c { … }` is checked
 *   on each element of `c`; an unknown invariant holds; the enforcement is in the detail;
 * - agreements (R9.2), as advisory checks: `every x in Participants { … }` on each
 *   instance of the participant, another predicate on every participant instance;
 * - the scenario's rollups, when the scenario is known (`recipe.scenario.inline`, or
 *   `options.scenario`), source `derivation`.
 *
 * Each check carries `enforcement`: `rejection` for a field constraint, the strategy an
 * invariant declares (`rejection` when it declares none, as synthy treats it); none for an
 * agreement or a derivation.
 *
 * A rule that cannot be read yields no check and one `unreadable` entry with the reason;
 * so does a rule an instance cannot decide (it reads a slot the generation leaves out, an
 * instance beyond the generation), counted by instance. A temporal constraint (`past`,
 * `future`…) is checked against the instant the log says the value was assigned, an edit's included, and not at
 * all when the log does not say (R5.4, D19). Duplicate detection (R5.9) is a failing check about the later of two
 * instances it matches, with no enforcement.
 */
import { parseExpr, pathsOf, render as renderExpr, type Node } from '../domain/expr.js';
import { DomainIndex, lowerFirst, parseCardinality } from '../domain/index.js';
import type { ConstructModel, DomainModel, FieldModel, InvariantModel } from '../domain/model.js';
import type { Generation, GenerationCheck, GenerationRef } from '../emit/generation.js';
import { InstanceLookup } from '../emit/instances.js';
import { compile, compileRule, DECIMAL_TOLERANCE, measureMember, Miss, Unreadable, type Compiled, type Env, type Individualish, type MissInfo, type StaticType, type Value, type World } from './evaluate.js';

export interface EvaluateOptions {
    /** Only these instances: references, or keys `Entity:id` (`Context.Entity:id` when two contexts declare the name). */
    about?: (GenerationRef | string)[];
    /** The instant `now()` and `today()` read. Default: the recipe's `asOf`, else the generation's `createdAt`. */
    now?: string | Date;
    /** The scenario the generation was made from, for its rollups. Default: `recipe.scenario.inline`. */
    scenario?: { outcomes?: unknown[] } | Record<string, unknown>;
    /**
     * The slots whose value is not known in this document (a past step's: `Timeline.inexactAt(k)`), by instance key
     * (`Entity:id`, `Context.Entity:id`): left out of it, a rule that reads one is `inexact-at-step`, not `not-held`.
     * Or a fork's list (`fork(...).notKnown`, `[{ target, path }]`, R12.7), whose slots the fork keeps with their final
     * value: they are left out of the instances read here, so that a rule reading one is not decided.
     */
    notKnown?: Record<string, string[]> | { target: GenerationRef; path: string }[];
}

export type CheckSource = NonNullable<GenerationCheck['source']>;

/**
 * Why a rule yields no check, for a program (the `reason` is for people):
 * - `unreadable-rule`: the rule itself cannot be read (a name the model does not declare, a form synthy does not
 *   read); no instance decides it;
 * - `inexact-at-step`: at this step a slot it reads shows a value it did not have then (`inexactAt`): not decided
 *   at this step, decided where the value is known;
 * - `not-held`: the document does not hold a slot it reads (nor the state, nor all the elements of a collection);
 * - `partial`: it reads an instance the document knows only by identity and label (`$partial`);
 * - `beyond`: it reads an instance a reference names and the document does not hold.
 */
export type UnreadableCause = 'unreadable-rule' | 'inexact-at-step' | 'not-held' | 'partial' | 'beyond' | 'command-value';

/** A rule that yields no check: it cannot be read, or some instances cannot decide it. */
export interface UnreadableRule {
    /** The rule, as written or named. */
    rule: string;
    source: CheckSource;
    /** The class it is about. */
    entity?: string;
    reason: string;
    cause: UnreadableCause;
    /** The slot not held or not known, as the rule reads it, when the cause is one. */
    slot?: string;
    /** How many instances could not decide it (a rule the model lets no instance decide has none). */
    instances?: number;
    /** The instances it is about that could not decide it, in the order of the run. */
    about?: GenerationRef[];
}

export interface EvaluatedChecks {
    checks: GenerationCheck[];
    unreadable: UnreadableRule[];
}

/** `rejection`, `alert`, or `compensation` for `compensation SomeCommand`; an invariant that declares none is rejected, as synthy treats it. */
export function levelOf(declared: string | undefined): 'rejection' | 'compensation' | 'alert' {
    if (declared === 'alert') return 'alert';
    if (declared?.startsWith('compensation')) return 'compensation';
    return 'rejection';
}

/** The model's rules on the individuals of `generation` (see the module comment). */
export function evaluateChecks(generation: Pick<Generation, 'individuals' | 'recipe' | 'createdAt'> & Partial<Pick<Generation, 'log'>>, domain: DomainModel | DomainIndex, options: EvaluateOptions = {}): EvaluatedChecks {
    const { generation: g, options: o } = withNotKnownLeftOut(generation, options);
    return new RuleRun(g, domain instanceof DomainIndex ? domain : new DomainIndex(domain), o).run();
}

/** A fork's list of slots not known (R12.7): as the record by instance key, its slots left out of the instances read. */
function withNotKnownLeftOut<G extends Pick<Generation, 'individuals'>>(generation: G, options: EvaluateOptions): { generation: G; options: EvaluateOptions & { notKnown?: Record<string, string[]> } } {
    const list = options.notKnown;
    if (!Array.isArray(list)) return { generation, options: options as EvaluateOptions & { notKnown?: Record<string, string[]> } };
    const record: Record<string, string[]> = {};
    const mark = (r: GenerationRef) => `${r.$context ? `${r.$context}.` : ''}${r.$ref}:${String(r.id)}`;
    for (const { target, path } of list) (record[mark(target)] ??= []).push(path.split('.')[0]);
    const leaveOut = (ind: Record<string, unknown>): Record<string, unknown> => {
        const slots = record[`${ind.$context ? `${String(ind.$context)}.` : ''}${String(ind.$entity)}:${String(ind.$id)}`] ?? record[`${String(ind.$entity)}:${String(ind.$id)}`];
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(ind)) {
            if (slots?.includes(k)) continue;
            out[k] = Array.isArray(v) ? v.map(x => (x && typeof x === 'object' && '$entity' in (x as object) ? leaveOut(x as Record<string, unknown>) : x)) : v;
        }
        return out;
    };
    const individuals = (generation.individuals ?? []).map(i => leaveOut(i as unknown as Record<string, unknown>)) as unknown as G['individuals'];
    return { generation: { ...generation, individuals }, options: { ...options, notKnown: record } };
}

/**
 * The preconditions of one step an instance took (the operation it ran), each evaluated on `before`, the state just
 * before the step, at the step's instant: a check with the source `precondition` and the enforcement `rejection`. A
 * precondition that reads a value of the command (which no document holds) is not decided (`command-value`). A
 * generation never writes these (its checks are about the state after the last step): the timeline gives them at
 * the step before (`checksAt`).
 */
export function evaluateStepPreconditions(before: Pick<Generation, 'individuals' | 'recipe' | 'createdAt'> & Partial<Pick<Generation, 'log'>>, domain: DomainModel | DomainIndex, step: { about: GenerationRef; operation: string; at: string }, options: Pick<EvaluateOptions, 'notKnown'> = {}): EvaluatedChecks {
    const run = new RuleRun(before, domain instanceof DomainIndex ? domain : new DomainIndex(domain), { ...options, now: step.at });
    return run.stepPreconditions(step.about, step.operation);
}

/**
 * What would be refused now (Check): for each instance of `about`, the operations whose transition leaves the state
 * it stands in, and each of their preconditions evaluated on the generation's state, at `now` (as-of by default):
 * a check of kind `precondition`, enforcement `rejection`, named `<Class>.<operation>.<precondition>`, holding or
 * not. A precondition that reads a value of the command is not decided (`command-value`).
 */
export function evaluateNextPreconditions(generation: Pick<Generation, 'individuals' | 'recipe' | 'createdAt'> & Partial<Pick<Generation, 'log'>>, domain: DomainModel | DomainIndex, options: Pick<EvaluateOptions, 'now' | 'notKnown'> & { about: (GenerationRef | string)[] }): EvaluatedChecks {
    return new RuleRun(generation, domain instanceof DomainIndex ? domain : new DomainIndex(domain), options).nextPreconditions();
}

// ---------------------------------------------------------------------------

type Ind = Individualish & { $entity: string; $id: string | number; $context?: string };

const LABEL = 26;

const keyOf = (entity: string, id: unknown, context?: string) => `${context ?? ''}\u0000${entity}\u0000${String(id)}`;

interface RuleCache {
    compiled?: Compiled;
    unreadable?: string;
}

class RuleRun {
    private readonly checks: GenerationCheck[] = [];
    private readonly unreadable = new Map<string, UnreadableRule>();
    private readonly byKey = new Map<string, Ind>();
    private readonly byEntity = new Map<string, Ind[]>();
    private readonly compiled = new Map<string, RuleCache>();
    private readonly uniques = new Map<string, Map<string, number>>();
    private readonly logState = new Map<string, { machine: string; state: string }>();
    private readonly world: World;
    private readonly now: Date;
    private readonly targets: Ind[];
    /** The model as the instance being checked reads it: its own context's constructs first (R8.1). */
    private index: DomainIndex;
    /** That instance's context: a population, and a reference without one, read its instances first (R8.1). */
    private context?: string;

    constructor(
        private readonly gen: Pick<Generation, 'individuals' | 'recipe' | 'createdAt'> & Partial<Pick<Generation, 'log'>>,
        private readonly base: DomainIndex,
        private readonly options: EvaluateOptions,
    ) {
        this.index = base;
        const visit = (ind: Ind) => {
            this.byKey.set(keyOf(ind.$entity, ind.$id, ind.$context), ind);
            if (ind.$context === undefined) this.byKey.set(keyOf(ind.$entity, ind.$id), ind);
            const list = this.byEntity.get(ind.$entity);
            if (list) list.push(ind);
            else this.byEntity.set(ind.$entity, [ind]);
            for (const [k, v] of Object.entries(ind)) {
                if (k.startsWith('$') || !Array.isArray(v)) continue;
                for (const x of v) if (x && typeof x === 'object' && '$entity' in x && '$id' in x) visit(x as Ind);
            }
        };
        for (const ind of (gen.individuals ?? []) as Ind[]) visit(ind);
        // a reference names an individual when their entity and identity agree and their $context agree or one is left out
        const lookup = new InstanceLookup([...new Set(this.byKey.values())]);
        // the state each instance reached, by the log, for the classes whose state no slot holds
        for (const s of gen.log ?? []) {
            if (!s.transition || !s.about) continue;
            const ind = lookup.one(s.about);
            this.logState.set(ind ? keyOf(ind.$entity, ind.$id, ind.$context) : keyOf(s.about.$ref, s.about.id, s.about.$context), { machine: s.transition.machine, state: s.transition.to });
        }
        this.world = {
            // a reference without a context names the instance of the checked one's context first
            resolve: ref => (ref.$context === undefined && this.context !== undefined ? lookup.one({ ...ref, $context: this.context }) : undefined) ?? lookup.one(ref),
            all: entity => {
                const list = this.byEntity.get(entity) ?? [];
                const ctx = this.context;
                return ctx === undefined ? list : list.filter(i => i.$context === undefined || i.$context === ctx);
            },
            stateOf: x => this.stateOf(x as Ind),
        };
        const now = options.now ?? gen.recipe?.asOf ?? gen.createdAt;
        this.now = now instanceof Date ? now : new Date(now ?? Date.now());
        this.targets = options.about ? this.aboutTargets(options.about) : [...new Set(this.byKey.values())];
    }

    private aboutTargets(about: (GenerationRef | string)[]): Ind[] {
        const out: Ind[] = [];
        const seen = new Set<Ind>();
        for (const a of about) {
            let ind: Ind | undefined;
            if (typeof a === 'string') {
                const colon = a.indexOf(':');
                const head = a.slice(0, colon);
                const id = a.slice(colon + 1);
                const dot = head.lastIndexOf('.');
                ind = this.world.resolve(dot > 0 ? { $ref: head.slice(dot + 1), id, $context: head.slice(0, dot) } : { $ref: head, id }) as Ind | undefined;
            } else ind = this.world.resolve(a) as Ind | undefined;
            if (ind && !seen.has(ind)) {
                seen.add(ind);
                out.push(ind);
            }
        }
        // the order of the full run, so that both give the same checks in the same order
        const order = new Map([...new Set(this.byKey.values())].map((x, i) => [x, i]));
        return out.sort((x, y) => (order.get(x) ?? 0) - (order.get(y) ?? 0));
    }

    run(): EvaluatedChecks {
        const scenario = this.options.scenario ?? this.gen.recipe?.scenario?.inline;
        const rollups = ((scenario as { outcomes?: unknown[] } | undefined)?.outcomes ?? []).filter((o): o is { kind: 'rollup'; total: string; parts: string } => !!o && typeof o === 'object' && (o as { kind?: unknown }).kind === 'rollup');
        const agreements = this.agreements();
        for (const ind of this.targets) {
            const c = this.enter(ind);
            if (!c || c.kind === 'value') continue;
            // an instance known only by identity and label lies beyond what the document describes: no rule is about it
            if ((ind as Record<string, unknown>).$partial === true) continue;
            const about = refOf(ind);
            this.constraints(c, ind, '', about, ind);
            this.duplicates(c, ind, about);
            this.invariants(c, ind, about);
            for (const r of rollups) this.rollup(r, c, ind, about);
            for (const a of agreements) this.agreement(a, ind, about);
        }
        return { checks: this.checks, unreadable: [...this.unreadable.values()] };
    }

    /** The preconditions of an operation an instance ran, on the instance as it stands here. */
    stepPreconditions(about: GenerationRef, operation: string): EvaluatedChecks {
        const ind = this.world.resolve(about) as Ind | undefined;
        const c = ind ? this.enter(ind) : undefined;
        if (ind && c) this.preconditions(ind, c, operation);
        return { checks: this.checks, unreadable: [...this.unreadable.values()] };
    }

    /** The preconditions of the operations that leave the state each target stands in, on the state here. */
    nextPreconditions(): EvaluatedChecks {
        for (const ind of this.targets) {
            const c = this.enter(ind);
            if (!c || c.kind === 'value' || (ind as Record<string, unknown>).$partial === true) continue;
            const operations: string[] = [];
            for (const sm of c.stateMachines ?? []) {
                const now = this.stateIn(c, sm, ind);
                if (now === undefined) continue;
                for (const t of sm.transitions ?? []) if (t.from === now && t.on && !operations.includes(t.on)) operations.push(t.on);
            }
            for (const operation of operations) this.preconditions(ind, c, operation);
        }
        return { checks: this.checks, unreadable: [...this.unreadable.values()] };
    }

    private preconditions(ind: Ind, c: ConstructModel, operation: string): void {
        const op = c.operations?.find(o => o.name === operation);
        if (!op) return;
        const at = refOf(ind);
        for (const d of (op.detail ?? []) as { kind?: string; name?: string; exprs?: unknown[]; reason?: string }[]) {
            const isPre = d.kind === 'precondition' || (d.kind === undefined && Array.isArray(d.exprs) && typeof d.reason === 'string');
            if (!isPre || !d.exprs?.length) continue;
            const name = String(d.name ?? 'precondition');
            const source: CheckSource = { kind: 'precondition', name: `${c.name}.${operation}.${name}` };
            // its conditions, all of them
            const tree = d.exprs.slice(1).reduce((left: unknown, right) => ({ left, op: 'and', right }), d.exprs[0]);
            const node = parseExpr(tree);
            // a value of the command: the document holds no command yet
            const read = pathsOf(node).find(p => p === 'command' || p.startsWith('command.'));
            if (read) {
                this.cannot(name, source, c.name, `it reads ${read}, a value of the command, which the document does not hold`, true, { cause: 'command-value', slot: read }, at);
                continue;
            }
            const rule = this.compiledRule(source.name!, () => compileWith(node, this.index, c, { name, expression: tree } as InvariantModel));
            if (rule.unreadable) {
                this.cannot(name, source, c.name, rule.unreadable, false);
                continue;
            }
            const env = this.env(ind);
            const r = rule.compiled!.run(env);
            if (r instanceof Miss) {
                this.cannot(name, source, c.name, r.reason, true, r.info, at);
                continue;
            }
            this.add({ about: at, label: labelOf(node, name, this.index, c), holds: r !== false, detail: `${operation} · ${detailOf(name, 'rejection', node, r, rule.compiled!, env)}${d.reason && r === false ? ` — ${d.reason}` : ''}`, source, enforcement: 'rejection' });
        }
    }

    // --- recording ------------------------------------------------------------

    /** A check; a field constraint is enforced by rejection (R5.4), an invariant says how itself. */
    private add(check: GenerationCheck): void {
        if (check.source?.kind === 'constraint' && !check.enforcement) check.enforcement = 'rejection';
        this.checks.push(check);
    }

    /**
     * A rule no check comes of. `perInstance`: the instance `about` could not decide it (`info` says why); otherwise
     * the rule itself cannot be read.
     */
    private cannot(rule: string, source: CheckSource, entity: string | undefined, reason: string, perInstance: boolean, info: MissInfo = { cause: perInstance ? 'not-held' : 'unreadable-rule' }, about?: GenerationRef): void {
        let cause: UnreadableCause = info.cause;
        // a slot this document leaves out because its value at this step is not known
        if (cause === 'not-held' && info.slot && info.holder && this.options.notKnown) {
            const h = info.holder;
            const keys = [`${h.$context ? `${h.$context}.` : ''}${h.$ref}:${String(h.id)}`, `${h.$ref}:${String(h.id)}`];
            // a fork's list arrives as the record (`withNotKnownLeftOut`)
            const notKnown = this.options.notKnown as Record<string, string[]>;
            if (keys.some(k => notKnown[k]?.includes(info.slot!.split('.')[0]))) {
                cause = 'inexact-at-step';
                reason = `at this step, the ${info.slot} of some ${h.$ref} shows its final value, not the one it had then`;
            }
        }
        const key = `${this.context ?? ''}\u0000${source.kind}\u0000${source.name ?? ''}\u0000${entity ?? ''}\u0000${cause}\u0000${reason}`;
        const hit = this.unreadable.get(key);
        if (hit) {
            if (perInstance) hit.instances = (hit.instances ?? 0) + 1;
            if (perInstance && about) (hit.about ??= []).push(about);
            return;
        }
        this.unreadable.set(key, { rule, source, ...(entity ? { entity } : {}), reason, cause, ...(info.slot ? { slot: info.slot } : {}), ...(perInstance ? { instances: 1 } : {}), ...(perInstance && about ? { about: [about] } : {}) });
    }

    // --- constraints ------------------------------------------------------------

    /** The constraints of the fields and references of `owner` on `obj` (an individual, a value, an element), at `prefix`. */
    private constraints(owner: ConstructModel, obj: Record<string, unknown>, prefix: string, about: GenerationRef, ind: Ind): void {
        for (const f of owner.fields ?? []) {
            if (f.name === owner.identity?.name) continue;
            this.field(owner, f, obj, prefix, about, ind);
        }
        for (const r of owner.references ?? []) this.reference(owner, r, obj, prefix, about);
    }

    private field(owner: ConstructModel, f: FieldModel, obj: Record<string, unknown>, prefix: string, about: GenerationRef, ind: Ind): void {
        const c = this.index.constraintsOf(f);
        const t = this.index.typeOf(f.type);
        const path = `${prefix}${f.name}`;
        const where = `${owner.name}.${f.name}`;
        const held = f.name in obj;
        const v = obj[f.name];
        const optional = !!c.optional && !c.required;
        const at = { about, path };
        if (!optional) {
            const source: CheckSource = { kind: 'constraint', name: `${where} required` };
            if (!held) this.cannot(`${where} required`, source, ind.$entity, `the generation holds no ${f.name} for some ${ind.$entity}`, true, { cause: 'not-held', slot: `${prefix}${f.name}`, holder: about }, about);
            else this.add({ ...at, label: slotLabel(f.name, 'required'), holds: v !== null && v !== undefined, detail: v === null || v === undefined ? `${path} is null; ${where} is not optional` : `${path} = ${fmt(v)}`, source });
        }
        if (!held || v === null || v === undefined) return;
        if (t.kind === 'entity') return this.exists(f.name, where, v, at);
        if (t.kind === 'enum') {
            const members = this.index.enumMembers(t.name).map(m => this.index.enumLiteral(t.name, m));
            this.add({ ...at, label: slotLabel(f.name, `∈ ${t.name}`), holds: members.includes(String(v)), detail: `${path} = ${fmt(v)}; ${t.name}: ${members.join(', ')}`, source: { kind: 'constraint', name: `${where} : ${t.name}` } });
        }
        if (typeof v === 'number') this.bounds(f, c, path, v, where, at);
        if (typeof v === 'string') {
            if (c.minLength !== undefined || c.maxLength !== undefined) {
                const n = [...v].length;
                const ok = (c.minLength === undefined || n >= c.minLength) && (c.maxLength === undefined || n <= c.maxLength);
                const rule = c.minLength !== undefined && c.maxLength !== undefined ? `${c.minLength}–${c.maxLength} chars` : c.minLength !== undefined ? `≥ ${c.minLength} chars` : `≤ ${c.maxLength} chars`;
                const decl = [c.minLength !== undefined ? `minLength(${c.minLength})` : '', c.maxLength !== undefined ? `maxLength(${c.maxLength})` : ''].filter(Boolean).join(' ');
                this.add({ ...at, label: slotLabel(f.name, rule), holds: ok, detail: `${path} has ${n} characters; ${decl}`, source: { kind: 'constraint', name: `${where} ${decl}` } });
            }
            if (c.pattern !== undefined) {
                let re: RegExp | undefined;
                try {
                    re = new RegExp(c.pattern);
                } catch {
                    this.cannot(`${where} pattern(${c.pattern})`, { kind: 'constraint', name: `${where} pattern` }, ind.$entity, 'the pattern is not a regular expression synthy reads', false);
                }
                if (re) this.add({ ...at, label: slotLabel(f.name, 'pattern'), holds: re.test(v), detail: `${path} = ${fmt(v)}; pattern ${c.pattern}`, source: { kind: 'constraint', name: `${where} pattern(${c.pattern})` } });
            }
        }
        if (c.unique && !prefix) this.unique(owner, f, v, ind, at);
        if (!prefix && v !== null && v !== undefined) this.temporal(owner, f, v, ind, at);
        if (t.kind === 'value' && v && typeof v === 'object' && !Array.isArray(v)) {
            const vt = this.index.values.get(t.name)!;
            this.constraints(vt, v as Record<string, unknown>, `${path}.`, about, ind);
            this.valueInvariants(vt, v as Record<string, unknown>, path, about, ind);
        }
        if (t.kind === 'collection' && t.element?.kind === 'value' && Array.isArray(v)) {
            const vt = this.index.values.get(t.element.name)!;
            v.forEach((el, i) => {
                if (!el || typeof el !== 'object') return;
                this.constraints(vt, el as Record<string, unknown>, `${path}[${i + 1}].`, about, ind);
                this.valueInvariants(vt, el as Record<string, unknown>, `${path}[${i + 1}]`, about, ind);
            });
        }
    }

    private bounds(f: FieldModel, c: ReturnType<DomainIndex['constraintsOf']>, path: string, v: number, where: string, at: { about: GenerationRef; path?: string }): void {
        if (c.min === undefined && c.max === undefined) return;
        const ok = (c.min === undefined || v >= c.min - DECIMAL_TOLERANCE) && (c.max === undefined || v <= c.max + DECIMAL_TOLERANCE);
        const rule = c.min !== undefined && c.max !== undefined ? `in ${num(c.min)}..${num(c.max)}` : c.min !== undefined ? `≥ ${num(c.min)}` : `≤ ${num(c.max!)}`;
        const decl = c.raw.filter(x => /^(min|max|range|positive)\b/.test(x)).join(' ') || [c.min !== undefined ? `min(${c.min})` : '', c.max !== undefined ? `max(${c.max})` : ''].filter(Boolean).join(' ');
        this.add({ ...at, label: slotLabel(f.name, rule), holds: ok, detail: `${path} = ${num(v)}; ${decl}`, source: { kind: 'constraint', name: `${where} ${decl}` } });
    }

    /** `past`, `future`, `pastOrPresent`, `futureOrPresent`: against the instant the log says the value was assigned. */
    private temporal(owner: ConstructModel, f: FieldModel, v: unknown, ind: Ind, at: { about: GenerationRef; path?: string }): void {
        const raw = (f.constraints ?? []).map(x => String(x).trim());
        const kind = (['past', 'future', 'pastOrPresent', 'futureOrPresent'] as const).find(k => raw.includes(k));
        if (!kind || typeof v !== 'string') return;
        const assigned = this.assignedAt(ind, f.name);
        if (!assigned) return;
        const t = this.index.typeOf(f.type);
        const value = Date.parse(t.kind === 'primitive' && t.name === 'date' ? `${v.slice(0, 10)}T00:00:00Z` : v);
        const clock = t.kind === 'primitive' && t.name === 'date' ? Date.parse(`${assigned.slice(0, 10)}T00:00:00Z`) : Date.parse(assigned);
        if (Number.isNaN(value) || Number.isNaN(clock)) return;
        const holds = kind === 'past' ? value < clock : kind === 'future' ? value > clock : kind === 'pastOrPresent' ? value <= clock : value >= clock;
        this.add({ ...at, path: f.name, label: slotLabel(f.name, kind), holds, detail: `${f.name} = ${fmt(v)}, assigned at ${assigned}; ${kind}`, source: { kind: 'constraint', name: `${owner.name}.${f.name} ${kind}` } });
    }

    /** The instant of the last step whose changes set the slot (an edit included), else undefined. */
    private assignedAt(ind: Ind, slot: string): string | undefined {
        const log = this.gen.log ?? [];
        for (let i = log.length - 1; i >= 0; i--) {
            const s = log[i];
            if (s.probe) continue;
            if ((s.changes ?? []).some(c => c.path === slot && c.target.$ref === ind.$entity && String(c.target.id) === String(ind.$id))) return s.at;
        }
        return undefined;
    }

    /** Duplicate detection (R5.9): each instance against those of its entity before it, the two sides read one on each. */
    private duplicates(c: ConstructModel, ind: Ind, about: GenerationRef): void {
        const expr = (c as { duplicateDetection?: unknown }).duplicateDetection;
        if (expr === undefined) return;
        const all = this.byEntity.get(ind.$entity) ?? [];
        const earlier = all.slice(0, all.indexOf(ind));
        if (!earlier.length) return;
        const node = parseExpr(expr);
        const value = (n: Node, a: Ind, b: Ind): unknown => {
            if (n.k === 'bin' && (n.op === 'and' || n.op === 'or')) {
                const l = value(n.left, a, b);
                const r = value(n.right, a, b);
                return n.op === 'and' ? l === true && r === true : l === true || r === true;
            }
            if (n.k === 'bin' && n.op === '=' && n.left.k === 'path' && n.right.k === 'path') {
                const x = a[n.left.path.split('.').pop()!];
                const y = b[n.right.path.split('.').pop()!];
                return x !== null && x !== undefined && JSON.stringify(x) === JSON.stringify(y);
            }
            return false;
        };
        const dup = earlier.find(o => value(node, ind, o) === true);
        if (dup) this.checks.push({ about, label: 'duplicate', holds: false, detail: `matches ${dup.$entity}:${String(dup.$id)}`, source: { kind: 'constraint', name: 'duplicate detection' } });
    }

    private unique(owner: ConstructModel, f: FieldModel, v: unknown, ind: Ind, at: { about: GenerationRef; path?: string }): void {
        const k = `${ind.$context ?? ''}\u0000${owner.name}\u0000${f.name}`;
        let counts = this.uniques.get(k);
        if (!counts) {
            counts = new Map();
            for (const other of this.byEntity.get(owner.name) ?? []) {
                if ((other.$context ?? '') !== (ind.$context ?? '')) continue;
                const x = other[f.name];
                if (x === null || x === undefined) continue;
                const key = canonical(x);
                counts.set(key, (counts.get(key) ?? 0) + 1);
            }
            this.uniques.set(k, counts);
        }
        const n = counts.get(canonical(v)) ?? 1;
        this.add({ ...at, label: slotLabel(f.name, 'unique'), holds: n <= 1, detail: n <= 1 ? `${f.name} = ${fmt(v)}, held by no other ${owner.name}` : `${f.name} = ${fmt(v)}, held by ${n} ${owner.name} instances`, source: { kind: 'constraint', name: `${owner.name}.${f.name} unique` } });
    }

    /**
     * That each reference names an instance the generation holds. A reference pointing beyond the generation is
     * allowed (rule 2) and decides nothing: no check, an `unreadable` entry counted by instance (a full dataset
     * has none).
     */
    private exists(name: string, where: string, v: unknown, at: { about: GenerationRef; path?: string }): void {
        const refs = (Array.isArray(v) ? v : [v]).filter(x => x && typeof x === 'object' && '$ref' in (x as object)) as GenerationRef[];
        if (!refs.length) return;
        const missing = refs.filter(r => !this.world.resolve(r));
        const source: CheckSource = { kind: 'constraint', name: `${where} names an instance` };
        if (missing.length) {
            this.cannot(source.name!, source, at.about.$ref, `${name} points at an instance the generation does not hold (rule 2): not decided`, true, { cause: 'beyond', slot: name, holder: missing[0] }, at.about);
            return;
        }
        this.add({ ...at, label: slotLabel(name, 'exists'), holds: true, detail: refs.length === 1 ? `${refs[0].$ref}:${String(refs[0].id)}` : `${refs.length} references, all in the generation`, source });
    }

    private reference(owner: ConstructModel, r: { name: string; target: string; cardinality?: string }, obj: Record<string, unknown>, prefix: string, about: GenerationRef): void {
        const card = parseCardinality(r.cardinality);
        const path = `${prefix}${r.name}`;
        const at = { about, path };
        const where = `${owner.name}.${r.name} : ${r.target} ${card.raw}`;
        const source: CheckSource = { kind: 'constraint', name: where };
        const held = r.name in obj;
        const v = obj[r.name];
        if (card.single) {
            if (card.min >= 1) {
                if (!held) this.cannot(where, source, owner.name, `the generation holds no ${r.name} for some ${owner.name}`, true, { cause: 'not-held', slot: `${prefix}${r.name}`, holder: about }, about);
                else this.add({ ...at, label: slotLabel(r.name, 'required'), holds: v !== null && v !== undefined, detail: v === null || v === undefined ? `${path} is null; ${card.raw}` : `${path} → ${fmtRef(v)}`, source });
            }
            if (held && v !== null && v !== undefined) {
                if (this.index.values.has(r.target) && typeof v === 'object') {
                    const vt = this.index.values.get(r.target)!;
                    this.constraints(vt, v as Record<string, unknown>, `${path}.`, about, this.ownerOf(about));
                } else this.exists(r.name, where, v, at);
            }
            return;
        }
        const bounded = card.min >= 1 || Number.isFinite(card.max);
        if (!held) {
            if (bounded) this.cannot(where, source, owner.name, `the generation holds no ${r.name} for some ${owner.name}`, true, { cause: 'not-held', slot: `${prefix}${r.name}`, holder: about }, about);
            return;
        }
        const list = Array.isArray(v) ? v : [];
        // a collection the generation holds only part of: its size is $count
        const total = (obj.$count as Record<string, unknown> | undefined)?.[r.name];
        const partial = typeof total === 'number' && total > list.length;
        if (bounded) {
            const n = partial ? (total as number) : list.length;
            const ok = n >= card.min && n <= card.max;
            const rule = Number.isFinite(card.max) && card.min >= 1 ? `${card.min}..${card.max}` : card.min >= 1 ? `≥ ${card.min}` : `≤ ${card.max}`;
            this.add({ ...at, label: slotLabel(r.name, rule), holds: ok, detail: partial ? `${r.name} holds ${n} (${list.length} in the generation); ${card.raw}` : `${r.name} holds ${n}; ${card.raw}`, source });
        }
        if (this.index.values.has(r.target)) {
            const vt = this.index.values.get(r.target)!;
            list.forEach((el, i) => {
                if (!el || typeof el !== 'object') return;
                this.constraints(vt, el as Record<string, unknown>, `${path}[${i + 1}].`, about, this.ownerOf(about));
                this.valueInvariants(vt, el as Record<string, unknown>, `${path}[${i + 1}]`, about, this.ownerOf(about));
            });
        } else this.exists(r.name, where, list.filter(x => x && typeof x === 'object' && '$ref' in (x as object)), at);
    }

    private ownerOf(about: GenerationRef): Ind {
        return this.world.resolve(about) as Ind;
    }

    // --- invariants -------------------------------------------------------------

    /** The invariants of the instance's class, those declared on it, those of the state it is in. */
    private invariants(c: ConstructModel, ind: Ind, about: GenerationRef): void {
        for (const { inv, scope } of this.index.invariantsOf(c)) {
            const owner = scope !== undefined ? `${c.name}.${scope}` : c.name;
            if (scope !== undefined) {
                const inState = this.inState(c, ind, scope);
                if (inState === false) continue;
                if (inState === undefined) {
                    this.cannot(inv.name, { kind: 'invariant', name: `${owner}.${inv.name}` }, c.name, `the state of some ${c.name} is held neither in a slot nor in the log`, true, { cause: 'not-held', slot: 'state', holder: about }, about);
                    continue;
                }
            }
            this.invariant(c, inv, owner, ind, ind, about, undefined);
        }
        for (const sm of c.stateMachines ?? []) {
            for (const st of sm.states ?? []) {
                if (!st.invariants?.length) continue;
                const inState = this.inState(c, ind, st.name);
                if (inState === false) continue;
                for (const inv of st.invariants) {
                    if (inState === undefined) this.cannot(inv.name, { kind: 'invariant', name: `${c.name}.${st.name}.${inv.name}` }, c.name, `the state of some ${c.name} is held neither in a slot nor in the log`, true, { cause: 'not-held', slot: 'state', holder: about }, about);
                    else this.invariant(c, inv, `${c.name}.${st.name}`, ind, ind, about, undefined);
                }
            }
        }
    }

    /** Does the instance stand in `state`? Undefined when neither a slot nor the log says which state it is in. */
    private inState(c: ConstructModel, ind: Ind, state: string): boolean | undefined {
        for (const sm of c.stateMachines ?? []) {
            const names = new Set([...(sm.states ?? []).map(s => s.name), ...(sm.transitions ?? []).flatMap(t => [t.from, t.to])]);
            if (!names.has(state)) continue;
            const now = this.stateIn(c, sm, ind);
            return now === undefined ? undefined : now === state;
        }
        return undefined;
    }

    /** The state of the instance in one machine: its state field (the literal read back as the state's name), else the last transition the log records. */
    private stateIn(c: ConstructModel, sm: NonNullable<ConstructModel['stateMachines']>[number], ind: Ind): string | undefined {
        const b = this.index.stateBinding(c, sm);
        if (b && b.field.name in ind) {
            const v = ind[b.field.name];
            if (v === null || v === undefined) return undefined;
            const hit = Object.entries(b.literalOf).find(([, l]) => l === String(v));
            return hit ? hit[0] : String(v);
        }
        const logged = this.logState.get(keyOf(ind.$entity, ind.$id, ind.$context));
        return logged && logged.machine === sm.name ? logged.state : undefined;
    }

    /**
     * Check an instance in its own context (R8.1, R5.2): the model as that context reads it, its class the one that
     * context declares (a name two contexts declare names two classes); its class.
     */
    private enter(ind: Ind): ConstructModel | undefined {
        this.context = ind.$context;
        this.index = this.base.view(ind.$context);
        return this.classOf(ind);
    }

    private classOf(ind: Ind): ConstructModel | undefined {
        return (ind.$context !== undefined ? this.base.inContext(ind.$context, ind.$entity) : undefined) ?? this.index.rowSource(ind.$entity);
    }

    private stateOf(ind: Ind): string | undefined {
        const c = this.classOf(ind);
        const sm = c?.stateMachines?.[0];
        return c && sm ? this.stateIn(c, sm, ind) : undefined;
    }

    /** The invariants a value type declares, on one value the instance holds at `path`. */
    private valueInvariants(vt: ConstructModel, value: Record<string, unknown>, path: string, about: GenerationRef, ind: Ind): void {
        // a value type's invariants, read in the context that declares it
        this.within(this.base.contextOf(vt) ?? this.context, () => {
            for (const { inv } of this.index.invariantsOf(vt)) this.invariant(vt, inv, vt.name, value, ind, about, path);
        });
    }

    private invariant(c: ConstructModel, inv: InvariantModel, owner: string, self: Record<string, unknown>, ind: Ind, about: GenerationRef, path: string | undefined): void {
        const source: CheckSource = { kind: 'invariant', name: `${owner}.${inv.name}` };
        const node = parseExpr(inv.expression);
        const level = inv.enforcement?.startsWith('compensation') ? inv.enforcement : levelOf(inv.enforcement);
        const enforcement = levelOf(inv.enforcement);
        // `every x in c { body }`: the body on each element
        if (node.k === 'every') {
            // the whole rule first: it says why a collection or a body cannot be read
            const whole = this.compiledRule(source.name!, () => compileWith(node, this.index, c, inv));
            if (whole.unreadable) return this.cannot(inv.name, source, c.name, whole.unreadable, false);
            const coll = this.compiledRule(`${source.name}#coll`, () => compileWith({ k: 'path', path: node.collection }, this.index, c, inv));
            if (coll.unreadable) return this.cannot(inv.name, source, c.name, coll.unreadable, false);
            const elType = coll.compiled!.type.k === 'list' ? coll.compiled!.type.of : coll.compiled!.type;
            const body = this.compiledRule(`${source.name}#body`, () => compileWith(node.body, this.index, c, inv, new Map([[node.variable, elType]])));
            if (body.unreadable) return this.cannot(inv.name, source, c.name, body.unreadable, false);
            const items = coll.compiled!.run(this.env(self));
            if (items instanceof Miss) return this.cannot(inv.name, source, c.name, items.reason, true, items.info, about);
            if (!Array.isArray(items)) return;
            const label = labelOf(node.body, inv.name, this.index, c, node.variable);
            const slot = node.collection.split('.').pop()!;
            items.forEach((item, i) => {
                const r = body.compiled!.run(this.env(self, new Map([[node.variable, item]])));
                if (r instanceof Miss) return this.cannot(inv.name, source, c.name, r.reason, true, r.info, about);
                // the owner's rule, about the owner, narrowed to the element it reads (an owned entity's as a value's)
                const where = { about, path: `${path ? `${path}.` : ''}${slot}[${i + 1}]` };
                this.add({ ...where, label, holds: r !== false, detail: detailOf(inv.name, level, node.body, r, body.compiled!, this.env(self, new Map([[node.variable, item]]))), source, enforcement });
            });
            return;
        }
        const rule = this.compiledRule(source.name!, () => compileWith(node, this.index, c, inv));
        if (rule.unreadable) return this.cannot(inv.name, source, c.name, rule.unreadable, false);
        const env = this.env(self);
        const r = rule.compiled!.run(env);
        if (r instanceof Miss) return this.cannot(inv.name, source, c.name, r.reason, true, r.info, about);
        this.add({ about, ...(path ? { path } : {}), label: labelOf(node, inv.name, this.index, c), holds: r !== false, detail: detailOf(inv.name, level, node, r, rule.compiled!, env), source, enforcement });
    }

    private compiledRule(name: string, make: () => Compiled): RuleCache {
        // a rule compiled in the context it is read in: two contexts' rules of one name are two rules
        const key = `${this.context ?? ''}\u0000${name}`;
        let hit = this.compiled.get(key);
        if (!hit) {
            try {
                hit = { compiled: make() };
            } catch (e) {
                if (!(e instanceof Unreadable)) throw e;
                hit = { unreadable: e.reason };
            }
            this.compiled.set(key, hit);
        }
        return hit;
    }

    private env(self: unknown, vars: Map<string, unknown> = new Map()): Env {
        return { self, vars, now: this.now, world: this.world };
    }

    // --- agreements -------------------------------------------------------------

    private agreementList?: { model: ConstructModel; participants: string[] }[];

    private agreements(): { model: ConstructModel; participants: string[] }[] {
        if (this.agreementList) return this.agreementList;
        const out: { model: ConstructModel; participants: string[] }[] = [];
        const visit = (x: unknown): void => {
            if (Array.isArray(x)) x.forEach(visit);
            else if (x && typeof x === 'object') {
                const c = x as ConstructModel;
                if (c.kind === 'agreement' && typeof c.name === 'string') out.push({ model: c, participants: (c.participants ?? []).map(String) });
                else Object.values(x).forEach(visit);
            }
        };
        visit(this.index.model);
        return (this.agreementList = out);
    }

    private agreement(a: { model: ConstructModel; participants: string[] }, ind: Ind, about: GenerationRef): void {
        if (!a.participants.includes(ind.$entity)) return;
        // an agreement reads its participants in the context it is declared in, whichever instance it is checked on;
        // an instance is one of its participants when its class is the one the participant's name names there (R9.2)
        const declaring = this.base.contextOf(a.model);
        const view = this.base.view(declaring);
        const named = (declaring !== undefined ? this.base.inContext(declaring, ind.$entity) : undefined) ?? view.rowSource(ind.$entity);
        if (named && this.classOf(ind) !== named) return;
        this.within(declaring, () => this.agreementOn(a, ind, about));
    }

    /** Run `f` reading the model and the instances as `context` does (R8.1), then come back to the checked instance's. */
    private within(context: string | undefined, f: () => void): void {
        const [index, ctx] = [this.index, this.context];
        this.index = this.base.view(context);
        this.context = context;
        try {
            f();
        } finally {
            [this.index, this.context] = [index, ctx];
        }
    }

    private agreementOn(a: { model: ConstructModel; participants: string[] }, ind: Ind, about: GenerationRef): void {
        const source: CheckSource = { kind: 'agreement', name: a.model.name };
        // a participant's name stands for all its instances: `ShortLink`, `ShortLinks`, `AllShortLinks`, `shortLinks`
        const names = new Map<string, string>();
        for (const p of a.participants) {
            const plurals = [p, `${p}s`, `${p}es`, ...(p.endsWith('y') ? [`${p.slice(0, -1)}ies`] : [])];
            for (const n of [...plurals, ...plurals.map(x => `All${x}`), ...plurals.map(lowerFirst)]) if (!names.has(n)) names.set(n, p);
        }
        const node = parseExpr(a.model.predicate ?? a.model.expression);
        // every x in Participants { body }: the body on each instance of that participant
        if (node.k === 'every' && names.has(node.collection)) {
            const participant = names.get(node.collection)!;
            const self = this.index.rowSource(participant);
            const body = this.compiledRule(`agreement ${a.model.name}#body`, () => compile(node.body, { index: this.index, participants: names, vars: new Map([[node.variable, { k: 'entity', name: participant }]]) }));
            if (body.unreadable) return this.cannot(a.model.name, source, undefined, body.unreadable, false);
            if (participant !== ind.$entity || !self) return;
            const env = this.env(undefined, new Map([[node.variable, ind]]));
            const r = body.compiled!.run(env);
            if (r instanceof Miss) return this.cannot(a.model.name, source, ind.$entity, r.reason, true, r.info, about);
            this.add({ about, label: short(humanize(a.model.name)), holds: r !== false, detail: `${a.model.name} · advisory agreement, on this ${participant}: ${pretty(node.body, this.index)}${truthNote(r)}`, source });
            return;
        }
        const rule = this.compiledRule(`agreement ${a.model.name}`, () => compile(node, { index: this.index, participants: names }));
        if (rule.unreadable) return this.cannot(a.model.name, source, undefined, rule.unreadable, false);
        let value = this.agreementValues.get(a.model.name);
        if (value === undefined) {
            value = rule.compiled!.run(this.env(undefined));
            this.agreementValues.set(a.model.name, value);
        }
        if (value instanceof Miss) return this.cannot(a.model.name, source, ind.$entity, value.reason, true, value.info, about);
        this.add({ about, label: short(humanize(a.model.name)), holds: value !== false, detail: `${a.model.name} · advisory agreement over ${a.participants.join(', ')}: ${pretty(node, this.index)}${truthNote(value)}`, source });
    }

    private readonly agreementValues = new Map<string, Value>();

    // --- the scenario's rollups -------------------------------------------------

    private rollup(r: { total: string; parts: string }, c: ConstructModel, ind: Ind, about: GenerationRef): void {
        const [parent, ...totalPath] = r.total.split('.');
        const [child, ...partPath] = r.parts.split('.');
        if (parent !== c.name) return;
        const source: CheckSource = { kind: 'derivation', name: `scenario rollup ${r.total} from ${r.parts}` };
        const slot = collectionSlot(this.index, c, child);
        if (!slot) return this.cannot(`rollup ${r.total} from ${r.parts}`, source, c.name, `${c.name} holds no collection of ${child}`, false);
        const node: Node = { k: 'bin', op: '=', left: { k: 'path', path: totalPath.join('.') }, right: { k: 'call', fn: 'sum', args: [{ k: 'path', path: [slot, ...partPath].join('.') }] } };
        const rule = this.compiledRule(source.name!, () => compile(node, { index: this.index, self: c }));
        if (rule.unreadable) return this.cannot(`rollup ${r.total} from ${r.parts}`, source, c.name, rule.unreadable, false);
        const env = this.env(ind);
        const v = rule.compiled!.run(env);
        if (v instanceof Miss) return this.cannot(`rollup ${r.total} from ${r.parts}`, source, c.name, v.reason, true, v.info, about);
        this.add({ about, label: labelOf(node, 'rollup', this.index, c), holds: v !== false, detail: detailOf('scenario rollup', undefined, node, v, rule.compiled!, env), source });
    }
}

// ---------------------------------------------------------------------------
// Compilation of an invariant: its parameters (R5.3)
// ---------------------------------------------------------------------------

function compileWith(node: Node, index: DomainIndex, c: ConstructModel, inv: InvariantModel, vars?: Map<string, StaticType>): Compiled {
    return compileRule(node, index, c, inv.params ?? [], vars);
}

function collectionSlot(index: DomainIndex, owner: ConstructModel, child: string): string | undefined {
    const ref = index.collectionReferences(owner).find(r => r.target === child);
    if (ref) return ref.name;
    const field = (owner.fields ?? []).find(f => {
        const t = index.typeOf(f.type);
        return t.kind === 'collection' && t.element?.name === child;
    });
    return field?.name;
}

// ---------------------------------------------------------------------------
// Labels and details
// ---------------------------------------------------------------------------

function refOf(ind: Ind): GenerationRef {
    return { $ref: ind.$entity, id: ind.$id, ...(ind.$context !== undefined ? { $context: ind.$context } : {}) };
}

/** A label drawn on a card: at most 26 characters, cut at a word with an ellipsis. */
export function short(text: string, max = LABEL): string {
    if ([...text].length <= max) return text;
    const cut = [...text].slice(0, max - 1).join('');
    const sp = cut.lastIndexOf(' ');
    return `${(sp > max / 2 ? cut.slice(0, sp) : cut).trimEnd()}…`;
}

/** `quantity in 1..1000`; when a long slot name does not fit, the rule first: `required: instantPayouts…`. */
function slotLabel(slot: string, rule: string): string {
    const text = `${slot} ${rule}`;
    return [...text].length <= LABEL ? text : short(`${rule}: ${slot}`);
}

/** `lineTotalConsistency` → `line total consistency`. */
function humanize(name: string): string {
    return name
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .replace(/[_-]+/g, ' ')
        .toLowerCase();
}

/** The rule as a card shows it: the expression when it fits, else the rule's name in words. */
function labelOf(node: Node, name: string, index: DomainIndex, c: ConstructModel, variable?: string): string {
    // a quantifier reads as its head alone (`every f in factures`), which says nothing on a card: the rule's name does
    if (quantifies(node)) return short(humanize(name));
    const text = pretty(node, index, c, variable);
    if ([...text].length <= LABEL) return text;
    return short(humanize(name));
}

/** Does the expression hold an `every`, `exists` or `forall` (its reading on a card is then its head only)? */
function quantifies(n: Node): boolean {
    switch (n.k) {
        case 'every':
        case 'exists':
        case 'forall':
            return true;
        case 'bin':
            return quantifies(n.left) || quantifies(n.right);
        case 'not':
            return quantifies(n.operand);
        case 'if':
            return quantifies(n.condition) || (!!n.body && quantifies(n.body)) || (!!n.whenTrue && quantifies(n.whenTrue)) || (!!n.whenFalse && quantifies(n.whenFalse));
        case 'conditional':
            return quantifies(n.condition) || quantifies(n.whenTrue) || quantifies(n.whenFalse);
        default:
            return false;
    }
}

const OPS: Record<string, string> = { '>=': '≥', '<=': '≤', '!=': '≠', '*': '×', '/': '÷', and: 'and', or: 'or' };

/** An expression for a reader: ≥ ≤ ≠ × ÷, Σ for sums, a measure's numeric member left implicit (`total` for `total.amount`). */
export function pretty(n: Node, index: DomainIndex, c?: ConstructModel, variable?: string): string {
    const path = (p: string) => {
        let segs = p.split('.');
        if (variable && segs[0] === variable && segs.length > 1) segs = segs.slice(1);
        if (c && (segs[0] === c.name || segs[0] === lowerFirst(c.name)) && segs.length > 1) segs = segs.slice(1);
        // a measure's member: `totalAmount.amount` reads `totalAmount`
        if (segs.length >= 2 && c) {
            const vt = valueTypeAt(index, c, segs.slice(0, -1));
            if (vt && measureMember(index, vt) === segs[segs.length - 1]) segs = segs.slice(0, -1);
        }
        return segs.join('.');
    };
    const go = (x: Node, top = false): string => {
        switch (x.k) {
            case 'path':
                return path(x.path);
            case 'lit':
                return typeof x.value === 'string' ? `"${x.value}"` : String(x.value);
            case 'bin': {
                const s = `${go(x.left)} ${OPS[x.op] ?? x.op} ${go(x.right)}`;
                return top || !['and', 'or'].includes(x.op) ? s : `(${s})`;
            }
            case 'not':
                return `not ${go(x.operand)}`;
            case 'call':
                return x.fn === 'sum' && x.args.length === 1 ? `Σ ${go(x.args[0])}` : `${x.fn}(${x.args.map(a => go(a)).join(', ')})`;
            case 'isDefined':
            case 'isNotNull':
                return `${path(x.path)} is defined`;
            case 'isNotDefined':
            case 'isNull':
                return `${path(x.path)} is null`;
            case 'in':
                return `${path(x.path)} ∈ {${x.values.join(', ')}}`;
            case 'notIn':
                return `${path(x.path)} ∉ {${x.values.join(', ')}}`;
            case 'every':
                return `every ${x.variable} in ${path(x.collection)}`;
            case 'exists':
                return `some ${x.variable} in ${path(x.collection)}`;
            case 'forall':
                return `all ${x.variable} in ${path(x.collection)}`;
            case 'if':
                return x.body ? `${go(x.condition)} ⇒ ${go(x.body)}` : `if ${go(x.condition)}`;
            case 'conditional':
                return `${go(x.condition)} ? ${go(x.whenTrue)} : ${go(x.whenFalse)}`;
            case 'matches':
                return `${go(x.left)} matches`;
            case 'contains':
                return `${go(x.left)} ∋ ${path(x.target)}`;
            case 'duration':
                return `${x.amount} ${x.unit}`;
            default:
                return '…';
        }
    };
    return go(n, true);
}

function valueTypeAt(index: DomainIndex, c: ConstructModel, segs: string[]): string | undefined {
    let owner: ConstructModel | undefined = c;
    let name: string | undefined;
    for (const s of segs) {
        if (!owner) return undefined;
        const f: FieldModel | undefined = index.fieldOf(owner, s);
        const r = f ? undefined : index.referenceOf(owner, s);
        const t = f ? index.typeOf(f.type) : r ? index.typeOf(r.target) : undefined;
        if (!t) return undefined;
        const el = t.kind === 'collection' ? t.element : t;
        if (!el || (el.kind !== 'value' && el.kind !== 'entity')) return undefined;
        name = el.name;
        owner = index.rowSource(el.name);
    }
    return name && index.values.has(name) ? name : undefined;
}

/** What made the rule hold or not: its name, its enforcement, the expression, the values it read. */
function detailOf(name: string, level: string | undefined, node: Node, r: Value, rule: Compiled, env: Env): string {
    const values: string[] = [];
    const seen = new Set<string>();
    for (const p of rule.paths) {
        if (seen.has(p) || values.length >= 5) continue;
        seen.add(p);
        const v = readFor(p, env);
        if (v !== undefined) values.push(`${p} = ${v}`);
    }
    const head = level ? `${name} · ${level}` : name;
    return `${head}: ${render(node)}${values.length ? `; ${values.join(', ')}` : ''}${truthNote(r)}`;
}

/** The value of one path as the rule read it, for the detail (top-level paths of the instance only). */
function readFor(p: string, env: Env): string | undefined {
    const segs = p.split('.');
    let cur: unknown = env.vars.has(segs[0]) ? env.vars.get(segs[0]) : env.self;
    const rest = env.vars.has(segs[0]) ? segs.slice(1) : segs;
    for (const s of rest) {
        if (cur === null || cur === undefined) return 'null';
        if (Array.isArray(cur)) return `${cur.length} items`;
        if (typeof cur !== 'object') return undefined;
        const o = cur as Record<string, unknown>;
        if (!(s in o)) {
            // the instance by its class's name, or a reference followed: shown as the rule read it
            if (segs[0] === s) continue;
            return undefined;
        }
        cur = o[s];
        if (cur && typeof cur === 'object' && '$ref' in (cur as object)) cur = env.world.resolve(cur as GenerationRef) ?? cur;
    }
    if (Array.isArray(cur)) return cur.length <= 4 ? `[${cur.map(x => fmt(x)).join(', ')}]` : `${cur.length} items`;
    return fmt(cur);
}

function truthNote(r: Value): string {
    return r === true || r === false ? '' : ' — unknown (a value is null), so it holds';
}

function render(n: Node): string {
    return renderExpr(n);
}

/** A value in a detail: a measure as `24.45 EUR`, an instance by its key, a date or instant as written. */
export function fmt(v: unknown): string {
    if (v === null || v === undefined) return 'null';
    if (v instanceof Date) return v.toISOString().replace(/T00:00:00\.000Z$/, '').replace(/\.000Z$/, 'Z');
    if (typeof v === 'number') return num(v);
    if (typeof v === 'string') return JSON.stringify(v);
    if (typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) return v.length <= 4 ? `[${v.map(fmt).join(', ')}]` : `${v.length} items`;
    if (typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if ('$entity' in o) return `${String(o.$entity)}:${short(String(o.$id), 14)}`;
        if ('$ref' in o) return `${String(o.$ref)}:${short(String(o.id), 14)}`;
        const keys = Object.keys(o);
        const amount = keys.find(k => typeof o[k] === 'number');
        if (amount && keys.length === 2) {
            const other = keys.find(k => k !== amount)!;
            return `${num(o[amount] as number)} ${o[other] === null ? '' : String(o[other])}`.trim();
        }
        const s = JSON.stringify(o);
        return s.length > 60 ? `${s.slice(0, 57)}…` : s;
    }
    return String(v);
}

function fmtRef(v: unknown): string {
    return fmt(v);
}

function num(v: number): string {
    return String(Number(v.toFixed(6)));
}

function canonical(v: unknown): string {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
        const o = v as Record<string, unknown>;
        return JSON.stringify(Object.keys(o).sort().map(k => [k, o[k]]));
    }
    return JSON.stringify(v);
}


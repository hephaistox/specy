/**
 * check(domain, scenario): soundness and feasibility, before any row exists.
 *
 * Refuses only on arithmetic impossibility and dangling references, never on
 * "unusual". Everything synthy cannot enforce is reported as a warning so the
 * user knows exactly which declarations the certificate will and will not cover.
 */
import type { DomainModel } from '../domain/model.js';
import { DomainIndex } from '../domain/index.js';
import type { Scenario } from '../scenario/model.js';
import type { PlanSummary } from '../emit/dataset.js';
import { buildPlan, type Plan } from '../engine/plan.js';
import { agreementReadable } from '../engine/invfacts.js';
import { Conflicts, InfeasibleScenario, type Conflict } from './conflicts.js';
import { parserCompatibility } from '../domain/parser-version.js';
import { certainSets, namesOperation, ownTransitions, START } from '../engine/walk.js';
import { evaluateIn } from '../engine/world.js';
import { parseExpr } from '../domain/expr.js';

export interface CheckReport {
    ok: boolean;
    conflicts: Conflict[];
    plan?: Plan;
    summary?: PlanSummary;
    /**
     * The fields a language model writes (M15), before any call is made: how many texts a live run asks for at most,
     * and what each prompt sends, with the given file a value comes from. `off` and `pinned` send nothing.
     */
    inferences?: { field: string; shape: 'pool' | 'row'; texts: string; atMost?: number; sends: { path: string; from: string; given?: string }[] }[];
}

export function check(domain: DomainModel | DomainIndex, scenario: Scenario): CheckReport {
    const index = domain instanceof DomainIndex ? domain : new DomainIndex(domain);
    const conflicts = new Conflicts();
    const compat = parserCompatibility(index.model);
    if (!compat.ok) {
        conflicts.error('SYN-E021', compat.message!, [`domain.parser = ${compat.found ?? 'absent'}`], { remedy: compat.remedy });
        return { ok: false, conflicts: conflicts.items };
    }
    const plan = buildPlan(index, scenario, conflicts);
    if (plan) coverageWarnings(index, plan, conflicts);
    if (plan) walkStateWarnings(index, plan, conflicts);
    if (plan) machinesWarnings(index, plan, conflicts);
    return {
        ok: conflicts.ok,
        conflicts: conflicts.items,
        plan: conflicts.ok ? plan : undefined,
        summary: plan ? summarize(plan, scenario) : undefined,
        ...(plan?.inferences.length ? { inferences: plan.inferences.map(p => inferenceSummary(plan, p)) } : {}),
    };
}

function inferenceSummary(plan: Plan, p: Plan['inferences'][number]): NonNullable<CheckReport['inferences']>[number] {
    const rows = plan.byName.get(p.entity)?.count;
    const sends = p.sources.map(s => ({ path: s.path, from: `${s.entity}.${s.column}`, ...(s.given ? { given: s.given } : {}) }));
    if (p.shape === 'pool') return { field: p.field, shape: p.shape, texts: `${p.count} texts for each combination of the values its prompt carries${p.sources.length ? '' : ` (${p.count} in all)`}`, ...(p.sources.length ? {} : { atMost: p.count }), sends };
    const atMost = p.limit !== undefined ? (rows !== undefined ? Math.min(rows, p.limit) : p.limit) : rows;
    return { field: p.field, shape: p.shape, texts: atMost !== undefined ? `at most ${atMost} texts, one for each row${p.limit !== undefined ? ` (limit ${p.limit})` : ''}` : 'one text for each row', ...(atMost !== undefined ? { atMost } : {}), sends };
}

export function assertFeasible(report: CheckReport): Plan {
    if (!report.ok || !report.plan) throw new InfeasibleScenario(report.conflicts);
    return report.plan;
}

export function summarize(plan: Plan, scenario: Scenario): PlanSummary {
    return {
        order: plan.order.map(e => e.name),
        entities: plan.order.map(e => ({
            name: e.name,
            table: e.table,
            mode: e.mode,
            count: e.count,
            per: e.per ? { parent: e.per.parent, exactly: e.per.exactly, min: e.per.min, max: e.per.max } : undefined,
            clock: e.clock,
            machine: e.machine?.name,
            stateField: e.stateField,
            periods: e.periods ? { by: e.periods.by, period: e.periods.period, counts: e.periods.counts } : undefined,
            dependsOn: e.dependsOn,
        })),
        horizon: { from: plan.horizon.from.toISOString(), to: plan.horizon.to.toISOString() },
        asOf: plan.asOf.toISOString(),
        seed: String(scenario.seed ?? '0'),
    };
}

/**
 * A transition whose operation sets, for certain, what the state it enters forbids by a rejection-level invariant
 * (all-constructs' "Place the order" sets `placedAt` on entering `draft`, whose `noPlacedAt` says it is empty): the
 * model refuses that step (docs/OPERATION_SEMANTICS.md R5.6), and the generator's walk, which takes it, writes rows that
 * break the invariant. Said, so that a generation does not carry it silently (SYN-W021).
 */
function walkStateWarnings(index: DomainIndex, plan: Plan, conflicts: Conflicts): void {
    const at = plan.asOf;
    for (const ep of plan.order) {
        if (!ep.machine) continue;
        const c = ep.construct;
        const sm = (c.stateMachines ?? []).find(m => m.name === ep.machine!.name);
        for (const t of ep.machine.transitions) {
            const sets = certainSets(c, index, t.on, at);
            if (!Object.keys(sets).length) continue;
            const state = (sm?.states ?? []).find(s => s.name === t.to);
            const invariants = [
                ...(state?.invariants ?? []).map(inv => ({ name: inv.name, expression: inv.expression, enforcement: inv.enforcement })),
                ...index.invariantsOf(c).filter(x => x.scope === t.to).map(x => ({ name: x.inv.name, expression: x.inv.expression, enforcement: x.inv.enforcement })),
            ];
            for (const inv of invariants) {
                if (inv.enforcement && inv.enforcement !== 'rejection') continue;
                let v: unknown;
                try {
                    v = evaluateIn(index, parseExpr(inv.expression), c, sets, at);
                } catch {
                    continue;
                }
                if (v !== false) continue;
                const fields = Object.keys(sets).filter(f => JSON.stringify(inv.expression).includes(`"${f}"`) || JSON.stringify(inv.expression).includes(`.${f}"`));
                conflicts.warning('SYN-W021', `${c.name}: "${t.on}" takes ${t.from} → ${t.to} and sets ${fields.join(', ') || Object.keys(sets).join(', ')}, which ${t.to}'s invariant ${inv.name} forbids: the model refuses that step, and the ${c.name} rows the walk takes through it break the invariant.`, [`${c.name}.stateMachines.${ep.machine.name}: ${t.from} --> ${t.to} on "${t.on}"`, `${c.name}.${t.to}.invariants.${inv.name}`], {
                    remedy: `Make the model agree with itself: drop the assignment from "${t.on}" on that transition, or the invariant from ${t.to}.`,
                });
            }
        }
    }
}

/**
 * An entity with several state machines: the walk of the first carries the others along, each step taking its
 * transition in every machine its operation takes part in (docs/OPERATION_SEMANTICS.md R4.8, `threadOthers`), and so does
 * a command a reaction issues (`otherMachinesPass`). An operation that takes part in another machine only, and that
 * no reaction issues, is not walked: the states it alone reaches are never reached. Said (SYN-W022).
 */
function machinesWarnings(index: DomainIndex, plan: Plan, conflicts: Conflicts): void {
    for (const ep of plan.order) {
        const c = ep.construct;
        const machines = index.machinesOf(c);
        if (!ep.machine || machines.length < 2) continue;
        const walked = ep.machine.transitions;
        const issued = new Set(index.reactions.map(r => (r as { effects?: unknown }).effects).filter((e): e is string => typeof e === 'string'));
        // what moves the machine: an operation of the walked machine, or one a reaction issues
        const shared = (label: string) => walked.some(t => namesOperation(c, index, t.on, label)) || issued.has(index.operationByLabel(c, label)?.on ?? '');
        for (const sm of machines) {
            if (sm.name === ep.machine.name) continue;
            // its own operations without a precondition are walked too; those with one are not (the generator cannot check it)
            const walkable = new Set(ownTransitions(c, index, sm, ep.machineModel ?? index.machine(c)));
            const own = [...new Set((sm.transitions ?? []).filter(t => !shared(t.on) && !walkable.has(t)).map(t => t.on))];
            if (!own.length) continue;
            // the states the shared operations reach, from [*] (or the state a creation leaves it in, R4.3)
            const reached = new Set<string>();
            const queue = (sm.transitions ?? []).filter(t => t.from === START && shared(t.on)).map(t => t.to);
            const binding = index.stateBinding(c, sm);
            const initial = binding ? index.defaultOf(binding.field) : undefined;
            for (const s of sm.states ?? []) if ((binding?.literalOf[s.name] ?? s.name) === initial) queue.push(s.name);
            while (queue.length) {
                const s = queue.shift()!;
                if (reached.has(s)) continue;
                reached.add(s);
                for (const t of sm.transitions ?? []) if (t.from === s && (shared(t.on) || walkable.has(t))) queue.push(t.to);
            }
            const unreached = (sm.states ?? []).map(s => s.name).filter(s => !reached.has(s));
            // why each is not walked: it names no operation, or a precondition the walk cannot check
            const why = (label: string) => (index.operationByLabel(c, label) ? 'it has a precondition the walk cannot check' : 'it names no operation');
            conflicts.warning('SYN-W022', `${c.name}.${sm.name} is walked along ${ep.machine.name}, by the operations they share, those reactions issue and its own without a precondition; its own ${own.length > 1 ? 'operations' : 'operation'} ${own.map(o => `"${o}" (${why(o)})`).join(', ')} ${own.length > 1 ? 'are' : 'is'} not walked${unreached.length ? `, so ${unreached.join(', ')} ${unreached.length > 1 ? 'are' : 'is'} never reached` : ''}.`, [`${c.name}.stateMachines.${sm.name}`], {
                remedy: `Run ${own.length > 1 ? 'them' : 'it'} with the interpreter to see ${sm.name} move on its own; the generated history holds the shared steps only.`,
            });
        }
    }
}

/** Which invariants the generator derives, which it only checks, which it cannot read. */
function coverageWarnings(index: DomainIndex, plan: Plan, conflicts: Conflicts): void {
    const unreadable: string[] = [];
    const unreadableDecl: string[] = [];
    const checkedOnly: string[] = [];
    const checkedDecl: string[] = [];
    for (const [entity, list] of plan.invariants.rows) {
        for (const inv of list) {
            if (inv.kind === 'unreadable') {
                unreadable.push(`${entity}.${inv.name} (${inv.why})`);
                unreadableDecl.push(`${entity}.invariants.${inv.name}`);
            } else if (inv.kind === 'checked' && inv.enforcement !== 'alert' && !inv.source.startsWith('every ')) {
                checkedOnly.push(`${entity}.${inv.name} (${inv.why})`);
                checkedDecl.push(`${entity}.invariants.${inv.name}`);
            }
        }
    }
    for (const a of plan.invariants.unreadableAgreements) {
        unreadable.push(`agreement ${a.name} (${a.why})`);
        unreadableDecl.push(`agreement ${a.name}`);
    }
    for (const a of plan.invariants.agreements) {
        if (agreementReadable(a, plan, index)) continue;
        unreadable.push(`agreement ${a.name} (not readable as a query over ${a.participants.join(', ')})`);
        unreadableDecl.push(`agreement ${a.name}`);
    }
    const list = (xs: string[]) => `${xs.slice(0, 6).join('; ')}${xs.length > 6 ? `; … (${xs.length} in all)` : ''}`;
    if (unreadable.length) {
        conflicts.warning('SYN-W001', `Invariants and agreements neither enforced nor checked: ${list(unreadable)}.`, unreadableDecl, {
            remedy: 'Rewrite them over fields and references of the rows they constrain, without functions synthy cannot evaluate.',
        });
    }
    if (checkedOnly.length) {
        conflicts.warning('SYN-W012', `Rejection-level invariants the certificate checks but the generator does not enforce: ${list(checkedOnly)}.`, checkedDecl, {
            remedy: 'Their questions are advisory: the data may break them.',
        });
    }
    for (const ep of plan.order) {
        // Transition preconditions the walk can neither make hold nor the certificate check.
        const reported: string[] = [];
        for (const rule of plan.coupling.rules.get(ep.name)?.rules ?? []) {
            for (const c of rule.conjuncts) if (c.support === 'reported') reported.push(`"${rule.label}" ${rule.name}: ${c.text} — ${c.why}`);
        }
        if (reported.length) {
            conflicts.warning('SYN-W007', `${ep.name}: transition preconditions not enforced: ${reported.slice(0, 6).join('; ')}${reported.length > 6 ? '; …' : ''}.`, [`${ep.name}.operations`], {
                remedy: 'The walk cannot decide these; the data may contradict them and the certificate does not check them.',
            });
        }
    }
    const unforced = plan.coupling.causality.unenforced;
    if (unforced.length) {
        const seen = new Set<string>();
        const items = unforced.filter(u => !seen.has(`${u.reaction}|${u.why}`) && seen.add(`${u.reaction}|${u.why}`));
        conflicts.warning('SYN-W011', `Reactions synthy does not carry out: ${items.slice(0, 6).map(u => `${u.reaction}: ${u.why}`).join('; ')}${items.length > 6 ? `; … (${items.length} in all)` : ''}.`, [...new Set(items.map(u => `reaction ${u.reaction}`))], {
            remedy: 'Generate the rows they reach per the row that triggers them, or give them a guard and an offset the walk can decide.',
        });
    }
}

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

export interface CheckReport {
    ok: boolean;
    conflicts: Conflict[];
    plan?: Plan;
    summary?: PlanSummary;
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
    return {
        ok: conflicts.ok,
        conflicts: conflicts.items,
        plan: conflicts.ok ? plan : undefined,
        summary: plan ? summarize(plan, scenario) : undefined,
    };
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

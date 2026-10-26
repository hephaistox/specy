/**
 * check(domain, scenario): soundness and feasibility, before any row exists.
 *
 * Refuses only on arithmetic impossibility and dangling references, never on
 * "unusual". Everything synthy cannot enforce is reported as a warning so the
 * user knows exactly which declarations the certificate will and will not cover.
 */
import type { DomainModel } from '../domain/model.js';
import { DomainIndex } from '../domain/index.js';
import { parseExpr, pathsOf, type Node } from '../domain/expr.js';
import type { Scenario } from '../scenario/model.js';
import type { PlanSummary } from '../emit/dataset.js';
import { buildPlan, type Plan } from '../engine/plan.js';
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
    for (const ep of plan.order) {
        const unreadable: string[] = [];
        const crossEntity: string[] = [];
        for (const { inv } of index.invariantsOf(ep.construct)) {
            const node = parseExpr(inv.expression);
            if (hasUnknown(node)) {
                unreadable.push(inv.name);
                continue;
            }
            const binders = (inv.params ?? []).map(p => p.split(':')[0].trim());
            const foreign = pathsOf(node).filter(p => {
                const head = p.split('.')[0];
                if (binders.includes(head) || head === ep.name || head === lowerFirstLocal(ep.name)) return false;
                if (index.fieldOf(ep.construct, head) || index.referenceOf(ep.construct, head) || ep.construct.identity?.name === head) return false;
                return index.rowSource(head) !== undefined;
            });
            if (foreign.length) crossEntity.push(`${inv.name} (${foreign.join(', ')})`);
        }
        if (unreadable.length) {
            conflicts.warning('SYN-W001', `${ep.name}: invariants neither enforced nor checked (unsupported expression): ${unreadable.join(', ')}.`, unreadable.map(n => `${ep.name}.invariants.${n}`));
        }
        if (crossEntity.length) {
            conflicts.warning('SYN-W001', `${ep.name}: invariants reaching into other entities are checked when the join is a declared reference, otherwise skipped: ${crossEntity.join('; ')}.`, crossEntity.map(n => `${ep.name}.invariants.${n.split(' ')[0]}`));
        }
        // Transition preconditions that look at other entities are not enforced in this version.
        const foreignPre = new Set<string>();
        for (const op of ep.construct.operations ?? []) {
            for (const clause of op.detail ?? []) {
                if (clause.kind !== 'precondition' && !('exprs' in clause && 'reason' in clause)) continue;
                for (const e of (clause.exprs as unknown[]) ?? []) {
                    for (const p of pathsOf(parseExpr(e))) {
                        const head = p.split('.')[0];
                        if (head !== ep.name && index.rowSource(head)) foreignPre.add(`${op.name}: ${p}`);
                    }
                }
            }
        }
        if (foreignPre.size) {
            conflicts.warning('SYN-W007', `${ep.name}: transition preconditions on other entities are not enforced (walks are independent per entity): ${[...foreignPre].slice(0, 6).join('; ')}${foreignPre.size > 6 ? '; …' : ''}.`, [`${ep.name}.operations`], {
                remedy: 'Declare correlated mixes explicitly for now; cross-entity coupling is on the roadmap.',
            });
        }
    }
}

function hasUnknown(n: Node): boolean {
    switch (n.k) {
        case 'unknown':
            return true;
        case 'bin':
            return hasUnknown(n.left) || hasUnknown(n.right);
        case 'not':
            return hasUnknown(n.operand);
        case 'call':
            return n.args.some(hasUnknown);
        case 'every':
            return hasUnknown(n.body);
        case 'exists':
        case 'forall':
            return n.predicate ? hasUnknown(n.predicate) : false;
        case 'if':
            return hasUnknown(n.condition) || (n.body ? hasUnknown(n.body) : false) || (n.whenTrue ? hasUnknown(n.whenTrue) : false) || (n.whenFalse ? hasUnknown(n.whenFalse) : false);
        case 'conditional':
            return hasUnknown(n.condition) || hasUnknown(n.whenTrue) || hasUnknown(n.whenFalse);
        case 'matches':
        case 'contains':
            return hasUnknown(n.left);
        default:
            return false;
    }
}

function lowerFirstLocal(s: string): string {
    return s.length ? s[0].toLowerCase() + s.slice(1) : s;
}

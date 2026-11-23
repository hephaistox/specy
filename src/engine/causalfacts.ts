/**
 * Questions on the logs' causality: every reaction-issued command follows its
 * trigger within the latency, every emitted event names the command that
 * produced it, every forced transition happened, every deadline fired on time.
 * Written from the reactions and temporal events the domain declares, and
 * answered from `synthy_events`, `synthy_commands` and `synthy_transitions`.
 */
import { quoteIdent as q, quoteLiteral } from '../emit/dataset.js';
import type { Fact } from './facts.js';
import type { Plan, EntityPlan } from './plan.js';
import type { GenContext } from './values.js';
import type { Obligation } from './causality.js';
import { holds } from './joint.js';
import { machineFilter, stateAtSql, TRANSITIONS } from './condsql.js';
import { addCalendar } from '../core/expr.js';

const EVENTS = 'synthy_events';
const COMMANDS = 'synthy_commands';

function ts(d: Date): string {
    return `TIMESTAMP '${d.toISOString().replace('T', ' ').replace('Z', '')}'`;
}

function seconds(n: number): string {
    return `INTERVAL '${n} seconds'`;
}

/**
 * A deadline's instant from the step that starts its countdown, in SQL. A calendar offset is the core's calendar
 * (`addCalendar`): months and years as DuckDB adds an interval of months (clamped to the month's end, as the core
 * does), business days by the weekday the countdown starts on, which alone decides how many days they span.
 */
function deadlineAt(d: { offsetSeconds: number; calendar?: { amount: number; unit: string } }, at: string): string {
    if (!d.calendar) return `${at} + ${seconds(d.offsetSeconds)}`;
    const { amount, unit } = d.calendar;
    if (unit === 'businessDay' || unit === 'businessDays') {
        // 2024-01-01 is a Monday: isodow 1 to 7 from it
        const cases = [1, 2, 3, 4, 5, 6, 7].map(dow => {
            const from = Date.UTC(2024, 0, dow);
            return `WHEN ${dow} THEN INTERVAL '${Math.round((addCalendar(from, amount, unit)! - from) / 1000)} seconds'`;
        });
        return `${at} + CASE isodow(${at}) ${cases.join(' ')} END`;
    }
    const months = /^(y|year|years)$/.test(unit) ? amount * 12 : amount;
    return `${at} + INTERVAL '${months} months'`;
}

/** How a deadline's offset reads in a fact's description. */
function offsetText(d: { offsetSeconds: number; calendar?: { amount: number; unit: string } }): string {
    return d.calendar ? `${d.calendar.amount} ${d.calendar.unit}` : `${d.offsetSeconds}s`;
}

/** The states in which an obligation's guard holds, or undefined when it reads more than the state. */
function guardStates(o: Obligation, ep: EntityPlan): string[] | undefined {
    const states = [...(ep.machine?.states.keys() ?? [])];
    if (!o.guard) return states;
    if ([...o.guard.bindings.values()].some(b => b.role === 'self' && b.column !== 'state')) return undefined;
    return states.filter(s => holds(o.guard!, { self: { exists: true, row: ep.stateField ? { [ep.stateField]: ep.stateLiteral?.[s] ?? s } : {} } }));
}

const inList = (xs: string[]) => xs.map(x => quoteLiteral(x)).join(', ');

export function causalFacts(plan: Plan, ctx: GenContext, facts: Fact[], logged: Map<string, number>): void {
    const causality = plan.coupling.causality;
    const lat = causality.latencySeconds;
    const cutoff = new Date(plan.asOf.getTime() - lat * 1000);
    const idsOf = new Map(causality.reactions.filter(r => r.reaction.satisfies?.length).map(r => [r.name, r.reaction.satisfies!]));
    // nothing walks and nothing reacts: no log to question
    if (!plan.order.some(ep => ep.machine && ep.mode !== 'given') && !causality.temporal.size) return;

    facts.push({
        kind: 'sql',
        description: `every command a reaction issued follows its trigger within ${lat}s`,
        sql: `SELECT COUNT(*) FROM ${q(COMMANDS)} c LEFT JOIN ${q(EVENTS)} e ON e."id" = c."caused_by" WHERE c."caused_by" IS NOT NULL AND (e."id" IS NULL OR NOT (e."at" <= c."at" AND c."at" <= e."at" + ${seconds(lat)}))`,
        expected: 0,
        tier: 'hard',
        source: `reactions: a reaction issues its command in response to an event, within the latency`,
    });
    facts.push({
        kind: 'sql',
        description: 'every caused event names the command that emitted it at the same instant, or the event its deadline counts from',
        sql: `SELECT COUNT(*) FROM ${q(EVENTS)} e WHERE e."caused_by" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${q(COMMANDS)} c WHERE c."id" = e."caused_by" AND c."at" = e."at") AND NOT EXISTS (SELECT 1 FROM ${q(EVENTS)} r WHERE r."id" = e."caused_by" AND r."at" <= e."at")`,
        expected: 0,
        tier: 'hard',
        source: 'events: raised by the operation a command triggered, or by time',
    });

    // transitions a reaction forces: after each trigger, while the target stands where the transition applies
    const forced = (o: Obligation, source: EntityPlan, target: EntityPlan, relation: 'self' | 'parent' | 'child', sourceDesc: string) => {
        const states = guardStates(o, target);
        if (!states) return;
        const from = [...o.from].filter(s => states.includes(s) || s === '[*]').filter(s => relation !== 'child' || s !== '[*]');
        if (!from.length) return;
        let join = '';
        let tid: string;
        if (relation === 'self') tid = 'e."about_id"';
        else if (relation === 'parent') {
            join = ` JOIN ${q(source.table)} a ON CAST(a.${q(source.identity.name)} AS VARCHAR) = e."about_id"`;
            tid = `CAST(a.${q(source.per!.fkColumn)} AS VARCHAR)`;
        } else {
            join = ` JOIN ${q(target.table)} x ON CAST(x.${q(target.per!.fkColumn)} AS VARCHAR) = e."about_id"`;
            tid = `CAST(x.${q(target.identity.name)} AS VARCHAR)`;
        }
        const state = `COALESCE((SELECT arg_max(s."to_state", s."at") FROM ${q(TRANSITIONS)} s WHERE s."entity" = ${quoteLiteral(target.name)}${machineFilter(target, 's')} AND s."entity_id" = ${tid} AND s."at" <= e."at"), '[*]')`;
        facts.push({
            kind: 'sql',
            description: `after ${o.event} (${sourceDesc}), ${target.name} "${o.label}" follows within ${lat}s when it applies (${o.reaction})`,
            sql: `SELECT COUNT(*) FROM ${q(EVENTS)} e${join} WHERE e."name" = ${quoteLiteral(o.event)} AND e."about" = ${quoteLiteral(source.name)} AND e."at" < ${ts(cutoff)} AND ${state} IN (${inList(from)}) AND NOT EXISTS (SELECT 1 FROM ${q(TRANSITIONS)} t WHERE t."entity" = ${quoteLiteral(target.name)} AND t."entity_id" = ${tid} AND t."on_label" = ${quoteLiteral(o.label)} AND t."at" > e."at" AND t."at" <= e."at" + ${seconds(lat)})`,
            expected: 0,
            tier: 'hard',
            source: `reaction ${o.reaction}: ${o.event} → ${o.label}`,
            satisfies: idsOf.get(o.reaction),
        });
    };
    for (const b of causality.behaviors.values()) {
        const ep = plan.byName.get(b.entity)!;
        if (!ep || ep.mode === 'given') continue;
        for (const list of b.self.values()) for (const o of list) forced(o, ep, ep, 'self', `on the same ${ep.name}`);
        const parent = ep.per ? plan.byName.get(ep.per.parent) : undefined;
        if (parent && parent.mode !== 'given') {
            for (const list of b.toParent.values()) for (const o of list) forced(o, ep, parent, 'parent', `on a ${ep.name}, for its ${parent.name}`);
            for (const list of b.fromParent.values()) for (const o of list) forced(o, parent, ep, 'child', `on a ${parent.name}, for each of its ${ep.name}`);
        }
        for (const d of b.deadlines) {
            for (const o of d.obligations) forced(o, ep, ep, 'self', `fired on the same ${ep.name}`);
            const labels = inList([...d.refLabels]);
            facts.push({
                kind: 'sql',
                description: `${d.temporal} fires exactly ${offsetText(d)} after the ${ep.name} step that starts its countdown`,
                sql: `SELECT COUNT(*) FROM ${q(EVENTS)} e WHERE e."name" = ${quoteLiteral(d.temporal)} AND e."about" = ${quoteLiteral(ep.name)} AND NOT EXISTS (SELECT 1 FROM ${q(TRANSITIONS)} s WHERE s."entity" = ${quoteLiteral(ep.name)}${machineFilter(ep, 's')} AND s."entity_id" = e."about_id" AND s."on_label" IN (${labels}) AND ${deadlineAt(d, 's."at"')} = e."at")`,
                expected: 0,
                tier: 'hard',
                source: `temporal event ${d.temporal}`,
                satisfies: causality.temporal.get(d.temporal)?.satisfies,
            });
            const guardStatesOk = d.guard ? guardStates({ reaction: d.temporal, event: d.temporal, label: '', from: new Set(), guard: d.guard }, ep) : [...(ep.machine?.states.keys() ?? [])];
            if (guardStatesOk) {
                const at = `(${deadlineAt(d, 's."at"')})`;
                facts.push({
                    kind: 'sql',
                    description: `${d.temporal} fires whenever its countdown ends before as-of and its guard holds then`,
                    sql: `SELECT COUNT(*) FROM ${q(TRANSITIONS)} s WHERE s."entity" = ${quoteLiteral(ep.name)}${machineFilter(ep, 's')} AND s."on_label" IN (${labels}) AND ${at} < ${ts(plan.asOf)} AND ${stateAtSql(ep, 's."entity_id"', at)} IN (${inList(guardStatesOk)}) AND NOT EXISTS (SELECT 1 FROM ${q(EVENTS)} e WHERE e."name" = ${quoteLiteral(d.temporal)} AND e."about" = ${quoteLiteral(ep.name)} AND e."about_id" = s."entity_id" AND e."at" = ${at})`,
                    expected: 0,
                    tier: 'hard',
                    source: `temporal event ${d.temporal}`,
                    satisfies: causality.temporal.get(d.temporal)?.satisfies,
                });
            }
        }
    }

    // operations outside a machine a reaction runs: every trigger before as-of − latency issued its command
    for (const r of causality.reactions) {
        if (r.drivesTransition || r.guard) continue;
        const sources = new Set<string>();
        let resolvable = true;
        for (const e of r.triggers) {
            const ev = ctx.index.events.get(e);
            for (const em of causality.emitters.get(e) ?? []) if (plan.byName.get(em.entity)?.machine) sources.add(em.entity);
            for (const b of causality.behaviors.values()) if ([...b.causes.values()].some(l => l.includes(e)) || b.deadlines.some(d => d.temporal === e)) sources.add(b.entity);
            if (ev?.kind === 'temporal-event' && (ev.anchor as { kind?: string } | undefined)?.kind === 'recurring') resolvable = false;
        }
        const elsewhere = !r.owner || ctx.index.services.has(r.owner);
        if (!resolvable || (!elsewhere && [...sources].some(s => s !== r.owner))) continue;
        facts.push({
            kind: 'sql',
            description: `every ${r.triggers.join(' or ')} before as-of − ${lat}s issued ${r.command} (${r.name})`,
            sql: `SELECT COUNT(*) FROM ${q(EVENTS)} e WHERE e."name" IN (${inList(r.triggers)}) AND e."at" < ${ts(cutoff)} AND NOT EXISTS (SELECT 1 FROM ${q(COMMANDS)} c WHERE c."caused_by" = e."id" AND c."name" = ${quoteLiteral(r.command)})`,
            expected: 0,
            tier: 'hard',
            source: `reaction ${r.name}`,
            satisfies: r.reaction.satisfies,
        });
        void logged;
    }
}

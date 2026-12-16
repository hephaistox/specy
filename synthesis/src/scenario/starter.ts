/**
 * A feasible first scenario for a domain: one population per entity, children
 * `per` their parent where the model says so, a six-month horizon, a seed.
 * No outcomes: those are the user's claims about the world, not synthy's.
 */
import type { DomainModel } from '../domain/model.js';
import { DomainIndex, parseCardinality } from '../domain/index.js';
import type { Population, Scenario } from './model.js';

export interface StarterOptions {
    /** Rows for an entity nothing else drives. Default 100. */
    count?: number;
    /** Rows for reference data: entities others point at that point at nothing generated. Default 50. */
    referenceCount?: number;
    seed?: string | number;
    /** The month the horizon ends before (exclusive). Defaults to the first day of the current month, UTC. */
    until?: Date;
    months?: number;
}

export function starterScenario(domain: DomainModel | DomainIndex, opts: StarterOptions = {}): Scenario {
    const index = domain instanceof DomainIndex ? domain : new DomainIndex(domain);
    const populations: Population[] = [];
    const covered = new Set<string>();
    const generated = new Set<string>(index.entities.keys());

    // children of a collection reference: per parent, within the declared cardinality
    for (const [name, c] of index.entities) {
        for (const ref of index.collectionReferences(c)) {
            const target = index.rowSource(ref.target);
            if (!target || covered.has(ref.target) || ref.target === name) continue;
            const card = parseCardinality(ref.cardinality);
            const min = Math.max(1, Math.min(card.min, 3));
            const max = Math.max(min, Math.min(Number.isFinite(card.max) ? card.max : 3, 5));
            populations.push({ entity: ref.target, per: name, min, max });
            covered.add(ref.target);
            generated.add(ref.target);
        }
    }
    // companions: X must point at P, and P either points back at X or has a
    // lifecycle of its own (a Payment per Order; not an Order per Customer)
    for (const [name, c] of index.entities) {
        if (covered.has(name)) continue;
        for (const ref of index.singleReferences(c)) {
            const parent = index.entities.get(ref.target);
            if (!parent || ref.target === name) continue;
            const back = index.singleReferences(parent).some(r => r.target === name);
            const parentHasLifecycle = index.machinesOf(parent).length > 0;
            if ((back || parentHasLifecycle) && parseCardinality(ref.cardinality).min >= 1) {
                populations.push({ entity: name, per: ref.target, exactly: 1 });
                covered.add(name);
                break;
            }
        }
    }
    // the rest: counts, smaller for reference data
    for (const [name, c] of index.entities) {
        if (covered.has(name)) continue;
        const pointsAtGenerated = index.singleReferences(c).some(r => generated.has(r.target) && r.target !== name);
        const pointedAt = [...index.entities.values(), ...index.values.values()].some(
            other => other !== c && [...index.singleReferences(other), ...index.collectionReferences(other)].some(r => r.target === name));
        const isReference = c.kind === 'read-only-entity' || (pointedAt && !pointsAtGenerated && !index.machinesOf(c).length);
        populations.push({ entity: name, count: isReference ? opts.referenceCount ?? 50 : opts.count ?? 100 });
        covered.add(name);
    }
    // parents before children, as written in the model order; value types last
    const order = [...index.entities.keys(), ...index.values.keys()];
    populations.sort((a, b) => order.indexOf(a.entity) - order.indexOf(b.entity));

    const until = opts.until ?? new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
    const from = new Date(Date.UTC(until.getUTCFullYear(), until.getUTCMonth() - (opts.months ?? 6), 1));
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    return {
        name: 'starter',
        description: 'Starter scenario: one population per entity. Add outcomes (curve, total, share, mix, rate, rollup) to declare what the data must add up to.',
        seed: opts.seed ?? 42,
        horizon: { from: iso(from), to: iso(until) },
        populations,
        outcomes: [],
    };
}

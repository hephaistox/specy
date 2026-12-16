/**
 * The source of a read-only entity (docs/OPERATION_SEMANTICS.md R8.4; SYNTH-METAMODEL.md, Copy): the entity
 * `sourced-from Context.Entity` names (`sourceEntity`, parser 2.1.0, D10), else the entity of that context with the
 * same name, else the only one whose identity has the same name and type; and the source field of each slot: the
 * map's (`sourceMap`, a dotted field allowed), else the field of the same name. Shared by the interpreter (refreshes,
 * synchronous views, the report) and the generator's copies.
 */
import type { DomainIndex } from './index.js';
import type { ConstructModel } from './model.js';

export interface SourceOf {
    entity: ConstructModel;
    context: string;
    /** Does the model name the source entity (`sourced-from Context.Entity`), rather than leave it to a name match? */
    named: boolean;
    /** The source field a slot copies: the map's, else the field of the same name, else none. */
    fieldOf(slot: string): string | undefined;
    /** Does the model map the slot explicitly (`{ slot = field }`)? */
    mapped(slot: string): boolean;
}

export function sourceOf(index: DomainIndex, ro: ConstructModel): SourceOf | undefined {
    const from = String((ro as { sourcedFrom?: string }).sourcedFrom ?? '');
    const [ctx, written] = from.includes('.') ? [from.slice(0, from.indexOf('.')), from.slice(from.indexOf('.') + 1)] : [from, undefined];
    const named = (ro as { sourceEntity?: string }).sourceEntity ?? written;
    const declared = index.constructsOf(ctx);
    let source = named ? declared?.get(named) : declared?.get(ro.name);
    if (!source && !named && declared && ro.identity) {
        const same = [...declared.values()].filter(c => (c.kind === 'entity' || c.kind === 'aggregate') && c.identity?.name === ro.identity!.name && c.identity?.type === ro.identity!.type);
        if (same.length === 1) source = same[0];
    }
    if (!source || !(source.kind === 'entity' || source.kind === 'aggregate')) return undefined;
    const map = new Map(((ro as { sourceMap?: { slot: string; field: string }[] }).sourceMap ?? []).map(m => [m.slot, m.field]));
    const src = source;
    const theirs = new Set([...(src.fields ?? []).map(f => f.name), ...(src.references ?? []).map(r => r.name)]);
    return {
        entity: src,
        context: ctx,
        named: !!named,
        fieldOf: slot => map.get(slot) ?? (theirs.has(slot) && slot !== src.identity?.name ? slot : undefined),
        mapped: slot => map.has(slot),
    };
}

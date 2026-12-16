/**
 * The table of a row source: one column per scalar leaf (value types flattened
 * as `price_amount`), the foreign keys, and the synthetic columns synthy adds.
 * The generator writes these columns and the planner reads given files against them.
 */
import type { DomainIndex, TypeInfo } from '../domain/index.js';
import type { ConstructModel } from '../domain/model.js';
import type { Column, ColumnType } from '../emit/dataset.js';
import type { EntityPlan } from './plan.js';

export function columnType(t: TypeInfo): ColumnType {
    if (t.kind === 'enum') return 'string';
    if (t.kind === 'collection' || t.kind === 'map') return 'json';
    if (t.kind !== 'primitive') return 'string';
    switch (t.primitive) {
        case 'int':
        case 'long':
            return 'int';
        case 'decimal':
        case 'double':
        case 'float':
        case 'number':
            return 'decimal';
        case 'boolean':
            return 'boolean';
        case 'uuid':
            return 'uuid';
        case 'date':
            return 'date';
        case 'datetime':
            return 'datetime';
        default:
            return 'string';
    }
}

export function columnsFor(ep: EntityPlan, index: DomainIndex): Column[] {
    const cols: Column[] = [];
    const idType = index.typeOf(ep.identity.type);
    cols.push({ name: ep.identity.name, type: columnType(idType), path: [ep.identity.name], nullable: false, role: 'identity' });
    if (ep.per) cols.push({ name: ep.per.fkColumn, type: columnType(index.typeOf(index.rowSource(ep.per.parent)?.identity?.type ?? 'uuid')), path: [ep.per.fkColumn], nullable: false, role: 'fk', target: ep.per.parent });
    if (ep.per && ep.isValueType) cols.push({ name: 'position', type: 'int', path: ['position'], nullable: false, role: 'synthetic' });
    const refFieldNames = new Set(ep.singleRefs.filter(r => r.fieldName).map(r => r.fieldName!));
    // a member of an optional value is empty whenever the value is absent, however the value type declares it
    const addFields = (owner: ConstructModel, prefix: string[], depth: number, inOptional: boolean) => {
        for (const f of owner.fields ?? []) {
            if (prefix.length === 0 && refFieldNames.has(f.name)) continue;
            // a field the model also declares as the identity is the identity's column
            if (prefix.length === 0 && f.name === ep.identity.name) continue;
            const t = index.typeOf(f.type);
            const path = [...prefix, f.name];
            const c = index.constraintsOf(f);
            const optional = !!c.optional && !c.required;
            if (t.kind === 'value' && depth < 4) {
                const vt = index.values.get(t.name);
                if (vt) addFields(vt, path, depth + 1, inOptional || optional);
                continue;
            }
            if (t.kind === 'collection' && t.element && (t.element.kind === 'value' || t.element.kind === 'entity')) continue;
            if (t.kind === 'entity') continue;
            const role: Column['role'] = prefix.length === 0 && f.name === ep.stateField ? 'state' : prefix.length === 0 && f.name === ep.clock ? 'clock' : 'field';
            cols.push({ name: path.join('_'), type: columnType(t), path, nullable: inOptional || optional, role });
        }
    };
    addFields(ep.construct, [], 0, false);
    for (const r of ep.singleRefs) {
        if (ep.per && r.column === ep.per.fkColumn) continue;
        const target = index.rowSource(r.target);
        cols.push({ name: r.column, type: columnType(index.typeOf(target?.identity?.type ?? 'uuid')), path: [r.column], nullable: !r.required, role: 'fk', target: r.target });
    }
    if (ep.stateSynthetic && ep.stateField) cols.push({ name: ep.stateField, type: 'string', path: [ep.stateField], nullable: false, role: 'state' });
    if (ep.clockSynthetic && ep.clock) cols.push({ name: ep.clock, type: 'datetime', path: [ep.clock], nullable: false, role: 'clock' });
    return cols;
}

/** The columns a field's path flattens to: one for a scalar, every member for a value type (`shippingAddress` → `shippingAddress_street`, …). */
export function columnsUnder(ep: EntityPlan, index: DomainIndex, path: readonly string[]): Column[] {
    return columnsFor(ep, index).filter(c => c.path.length >= path.length && path.every((s, i) => c.path[i] === s));
}

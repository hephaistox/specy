import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { DomainModel } from '../src/domain/model.js';
import { parseScenario } from '../src/scenario/load.js';
import type { Scenario } from '../src/scenario/model.js';

export function ordersDomain(): DomainModel {
    return JSON.parse(readFileSync(fileURLToPath(new URL('../examples/orders/orders.domain.json', import.meta.url)), 'utf8')) as DomainModel;
}

export function ordersScenario(): Scenario {
    return parseScenario(JSON.parse(readFileSync(fileURLToPath(new URL('../examples/orders/orders.synth.json', import.meta.url)), 'utf8')));
}

export function clone<T>(x: T): T {
    return JSON.parse(JSON.stringify(x)) as T;
}

export const cents = (x: unknown) => Math.round(Number(x) * 100);

/** A deep copy of a dataset whose instants stay Dates, for tests that break the data on purpose. */
export function cloneDataset<T extends { tables: { rows: Record<string, unknown>[] }[] }>(ds: T): T {
    const copy = clone(ds);
    for (const t of copy.tables) for (const r of t.rows) for (const [k, v] of Object.entries(r)) if (typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(v)) r[k] = new Date(v);
    return copy;
}

/**
 * The orders example before M3 (its lines a collection of values, `OrderLine` a value type): the fixture of the
 * tests that edit an owned collection of values, which the orders example no longer has
 * (test/fixtures/orders-values, frozen from synthesis's own copy before the sync of 2026-11-22).
 */
export function valueLinesDomain(): DomainModel {
    return JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/orders-values/orders.domain.json', import.meta.url)), 'utf8')) as DomainModel;
}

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

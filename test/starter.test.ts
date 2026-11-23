import { describe, it, expect } from 'vitest';
import { starterScenario } from '../src/scenario/starter.js';
import { estimateRows, capsConflict } from '../src/engine/estimate.js';
import { zipStore, crc32 } from '../src/emit/zip.js';
import { datasetFiles, datasetArchive } from '../src/emit/bundle.js';
import { check } from '../src/check/index.js';
import { generate } from '../src/engine/generate.js';
import { ordersDomain, ordersScenario } from "./helpers.js";
const loadOrders = () => ({ domain: ordersDomain(), scenario: ordersScenario() });

describe('starter scenario', () => {
    const { domain } = loadOrders();
    const sc = starterScenario(domain, { until: new Date(Date.UTC(2025, 6, 1)) });

    it('covers every entity once, children per their parent', () => {
        const byEntity = Object.fromEntries(sc.populations.map(p => [p.entity, p]));
        expect(Object.keys(byEntity).sort()).toEqual(['Customer', 'Order', 'OrderLine', 'Payment', 'Product']);
        expect(byEntity.OrderLine).toMatchObject({ per: 'Order', min: 1, max: 3 }); // 1..N capped at 3
        expect(byEntity.Payment).toMatchObject({ per: 'Order', exactly: 1 });
        expect(byEntity.Order).toMatchObject({ count: 100 });
        expect(byEntity.Customer).toMatchObject({ count: 50 }); // reference data: pointed at, no lifecycle
        expect(byEntity.Product).toMatchObject({ count: 50 }); // reference data too: a line points at its product (M3)
        // the model's order: after M3 OrderLine is an entity of the Order aggregate, no longer a value type listed last
        expect(sc.populations.map(p => p.entity)).toEqual(['Customer', 'Product', 'OrderLine', 'Payment', 'Order']);
        expect(sc.horizon).toEqual({ from: '2025-01-01', to: '2025-07-01' });
    });

    it('is feasible as written and generates', () => {
        const report = check(domain, sc);
        expect(report.conflicts.filter(c => c.severity === 'error')).toEqual([]);
        const ds = generate(domain, sc);
        expect(ds.tables.find(t => t.name === 'Payment')?.rows.length).toBe(100);
    });

    it('estimates rows from the plan summary and caps the browser', () => {
        const report = check(domain, sc);
        const est = estimateRows(report.summary!);
        expect(est.byEntity).toMatchObject({ Order: 100, Payment: 100, OrderLine: 300, Customer: 50, Product: 50 });
        expect(est.total).toBe(600);
        expect(capsConflict(report.summary!)).toBeUndefined();
        const big = check(domain, { ...sc, populations: sc.populations.map(p => (p.entity === 'Order' ? { entity: 'Order', count: 20_000 } : p)) });
        const conflict = capsConflict(big.summary!);
        expect(conflict?.code).toBe('SYN-E020');
        expect(conflict?.remedy).toContain('synthesis generate');
    });
});

describe('zip archive', () => {
    it('writes a readable store-only zip with the dataset files', () => {
        expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
        const { domain, scenario } = loadOrders();
        const ds = generate(domain, scenario);
        const files = datasetFiles(ds, { scenario });
        expect(files.map(f => f.path)).toEqual([...ds.tables.map(t => `${t.name}.csv`), 'manifest.json', 'questions.json', 'questions.sql', 'scenario.json', 'verify.py']);
        const bytes = datasetArchive(ds, { scenario });
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        expect(view.getUint32(0, true)).toBe(0x04034b50); // local header
        expect(view.getUint32(bytes.length - 22, true)).toBe(0x06054b50); // end of central directory
        expect(view.getUint16(bytes.length - 22 + 10, true)).toBe(files.length);
        // reproducible: same dataset, same bytes
        expect(Buffer.from(datasetArchive(ds, { scenario })).equals(Buffer.from(bytes))).toBe(true);
        // the first entry is the first table, stored as-is
        const nameLen = view.getUint16(26, true);
        const name = new TextDecoder().decode(bytes.subarray(30, 30 + nameLen));
        expect(name).toBe(files[0].path);
        const size = view.getUint32(18, true);
        expect(new TextDecoder().decode(bytes.subarray(30 + nameLen, 30 + nameLen + size))).toBe(files[0].text);
        // the unzip tool agrees
        const simple = zipStore([{ path: 'a.txt', data: 'hello' }]);
        expect(simple.length).toBe(30 + 5 + 5 + 46 + 5 + 22);
    });
});

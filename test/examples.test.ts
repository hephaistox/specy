/**
 * Every example domain of specy-skill, parsed to JSON by specy-domain and kept
 * under test/fixtures/domains (npm run sync:fixtures), runs the whole loop with
 * its starter scenario: check, generate, certify in DuckDB. Each must pass, and
 * the warnings it raises must be exactly the ones listed here with their reason,
 * so a construct the engine mishandles shows up as a failing test, never as a
 * quiet gap in the certificate.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { starterScenario } from '../src/scenario/starter.js';
import { check } from '../src/check/index.js';
import { formatConflict } from '../src/check/conflicts.js';
import { generate } from '../src/engine/generate.js';
import { certify } from '../src/verify/certificate.js';
import { createNodeEngine } from '../src/verify/duckdb-node.js';
import type { SqlEngine } from '../src/verify/sql-engine.js';
import type { DomainModel } from '../src/domain/model.js';

const dir = resolve(import.meta.dirname, 'fixtures/domains');

/** Warnings each example raises with its starter scenario, and why they are expected. */
const EXAMPLES: Record<string, { warnings: string[]; why: string }> = {
    orders: { warnings: ['SYN-W007'], why: 'transition preconditions on another entity (Payment.status before shipping) are reported, not enforced until M4' },
    'all-constructs': { warnings: ['SYN-W006'], why: 'Order has a Lifecycle machine but no enum field for it: a synthetic _state column carries the final state' },
    'url-shortener': { warnings: ['SYN-W002', 'SYN-W006'], why: 'ConsumerSafetyReport and WorkspaceInvitation have machines but no datetime field (synthetic _at clock); CustomDomain and Workspace have machines but no status enum (synthetic _state)' },
    'business-loan': { warnings: ['SYN-W008'], why: 'Loan.schedule and Loan.escalation (0..1) point at entities whose loanId points back: filled after both tables exist' },
    'retail-media': { warnings: ['SYN-W002', 'SYN-W006'], why: 'Campaign and Invoice machines have neither a datetime field nor a status enum' },
    shared: { warnings: ['SYN-W009'], why: 'the shared kernel declares value types and enums only: nothing to generate' },
    'rider-management': { warnings: [], why: '' },
    'driver-management': { warnings: [], why: '' },
    'ride-management': { warnings: [], why: '' },
    payment: { warnings: [], why: '' },
    'geolocation-routing': { warnings: ['SYN-W002'], why: 'SurgeZone has a machine but no datetime field' },
};

const names = readdirSync(dir).filter(f => f.endsWith('.domain.json')).map(f => f.replace(/\.domain\.json$/, '')).sort();

describe('every specy-skill example domain', () => {
    let engine: SqlEngine;
    beforeAll(async () => {
        engine = await createNodeEngine();
    });
    afterAll(async () => {
        await engine.close();
    });

    it('is listed with its expected warnings', () => {
        expect(names).toEqual(Object.keys(EXAMPLES).sort());
    });

    for (const name of names) {
        it(`${name}: the starter scenario checks, generates and certifies`, async () => {
            const domain = JSON.parse(readFileSync(resolve(dir, `${name}.domain.json`), 'utf8')) as DomainModel;
            const scenario = starterScenario(domain, { until: new Date(Date.UTC(2025, 6, 1)) });
            const report = check(domain, scenario);
            expect(report.conflicts.filter(c => c.severity === 'error').map(formatConflict)).toEqual([]);
            const dataset = generate(domain, scenario);
            const codes = [...new Set(dataset.warnings.map(w => w.code))].sort();
            expect(codes, `warnings of ${name}:\n${dataset.warnings.map(formatConflict).join('\n')}`).toEqual((EXAMPLES[name] ?? { warnings: [] }).warnings);
            for (const t of dataset.tables) if (t.entity) expect(t.rows.length, `${name}.${t.name} rows`).toBeGreaterThan(0);
            const cert = await certify(dataset, engine);
            const failed = cert.hard.filter(r => !r.passed).map(r => `${r.id} ${r.description}: expected ${String(r.expected)} observed ${String(r.observed)} ${r.error ?? ''}\n    ${r.sql}`);
            expect(failed).toEqual([]);
            expect(cert.passed).toBe(true);
            if (scenario.populations.length > 0) expect(cert.summary.hard.total).toBeGreaterThan(0);
        });
    }
});

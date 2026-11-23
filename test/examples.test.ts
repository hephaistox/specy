/**
 * Every example domain of the metamodels repo, parsed to JSON by specy-domain and kept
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
    orders: { warnings: [], why: 'the orders example after M1 to M3: every rule is enforced; productMustBeAvailable (every line in lines { line.product.available = true }) by choosing each line among the available products' },
    'all-constructs': { warnings: ['SYN-W001', 'SYN-W006', 'SYN-W021'], why: 'Order has a Lifecycle machine but no enum field for it: a synthetic _state column carries the final state; the StockMatchesOrders agreement compares a sum to a per-row price without saying which rows: not readable as a query; "Place the order" sets placedAt on entering draft, whose noPlacedAt forbids it (the model refuses its own creation)' },
    'url-shortener': { warnings: ['SYN-W001', 'SYN-W002', 'SYN-W006', 'SYN-W011'], why: 'ConsumerSafetyReport and WorkspaceInvitation have machines but no datetime field (synthetic _at clock); CustomDomain and Workspace have machines but no status enum (synthetic _state); two reactions reach rows the starter does not generate per their trigger; PII rules use `contains`, and agreements quantify over collections that are not generated' },
    'business-loan': { warnings: ['SYN-W001', 'SYN-W008', 'SYN-W011'], why: 'Loan.schedule and Loan.escalation (0..1) point at entities whose loanId points back: filled after both tables exist; Loan events reach Provision and Collateral rows the starter does not generate per Loan; productConfigurationMustBeValid reads a collection of values the tables do not store' },
    'retail-media': { warnings: ['SYN-W002', 'SYN-W006', 'SYN-W012'], why: 'Campaign and Invoice machines have neither a datetime field nor a status enum; JournalEntry.balanced (sum of debits = sum of credits over its lines) is checked, not enforced' },
    shared: { warnings: ['SYN-W009'], why: 'the shared kernel declares value types and enums only: nothing to generate' },
    'rider-management': { warnings: ['SYN-W001', 'SYN-W007'], why: 'Rider "Submit ban appeal" calls banAppealWindowStart(), which synthy cannot evaluate; readyToRideRequiresVerifiedPhoneAndPayment quantifies over a collection of values the tables do not store' },
    'driver-management': { warnings: ['SYN-W011', 'SYN-W012'], why: 'VehicleBecameIneligible reaches no Driver row: Vehicle is not generated per Driver in the starter; singleVehicleSelected counts a scalar: checked, not enforced' },
    'ride-management': { warnings: ['SYN-W007', 'SYN-W011'], why: 'Ride "Cancel due to driver no-show" compares now() with estimatedDriverArrivalTime + 5 min, a field generated after the walk; reactions crossing RideRequest and Ride (not per each other), guards calling gateways, and a deadline offset from a field are reported, not carried out' },
    payment: { warnings: ['SYN-W001', 'SYN-W011'], why: 'Receipt and DriverBalance are not generated per Payment or RefundRequest, so the reactions reaching them are reported, not carried out; refundDoesNotExceedCapture reads refundedAmount.value, which does not resolve on Payment' },
    'geolocation-routing': { warnings: ['SYN-W002'], why: 'SurgeZone has a machine but no datetime field' },
    lending: { warnings: [], why: 'the conformance model of the language of operation semantics (parser 2.1.0): a precondition naming its error event, a mapped reaction, projections that name their source entity and map their slots, refreshed every morning and on change, a transition that emits, a decimal with a scale' },
    bakery: { warnings: [], why: 'the conformance model of the story with pins and copies: its starter generates the projection and the invoices as ordinary rows (copies live in the story, test/bakery.test.ts)' },
    trainings: { warnings: ['SYN-W001', 'SYN-W002', 'SYN-W006', 'SYN-W007', 'SYN-W011'], why: 'Session, ConventionDeFormation, SatisfactionSurvey and EvaluationDesBesoins have machines without a datetime field or a state enum (synthetic _at and _state); Session rules over its cohort and trainer assignments go through collections; preconditions quantify over collections, compare a schedule by a method, or read entities joined by no reference; two reactions reach rows the starter does not generate per their trigger' },
    'operation-labels': { warnings: ['SYN-W002'], why: 'the conformance model of operation labels: Loan has a machine but no datetime field (synthetic _at clock)' },
};

const names = readdirSync(dir).filter(f => f.endsWith('.domain.json')).map(f => f.replace(/\.domain\.json$/, '')).sort();

describe('every metamodels example domain', () => {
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

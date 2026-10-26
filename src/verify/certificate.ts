/**
 * Run every question against an independent SQL engine. Hard questions gate
 * `passed`; advisory ones are reported and never gate. The certificate is a
 * portable artifact: questions.json + the CSVs + any DuckDB re-verify it.
 */
import type { Dataset, Manifest } from '../emit/dataset.js';
import type { Tier } from '../engine/facts.js';
import { questionsFromFacts, type Question } from './questions.js';
import type { SqlEngine } from './sql-engine.js';

export interface QuestionResult extends Question {
    observed: unknown;
    passed: boolean;
    error?: string;
}

export interface Certificate {
    passed: boolean;
    engine: string;
    verifiedAt: string;
    summary: { hard: { total: number; passed: number }; advisory: { total: number; passed: number } };
    hard: QuestionResult[];
    advisory: QuestionResult[];
    manifest: Manifest;
}

export interface CertifyOptions {
    questions?: Question[];
    /** Load tables before asking (default true). Set false when the engine already holds them. */
    load?: boolean;
}

export async function certify(dataset: Dataset, engine: SqlEngine, opts: CertifyOptions = {}): Promise<Certificate> {
    if (opts.load !== false) for (const t of dataset.tables) await engine.loadTable(t);
    const questions = opts.questions ?? questionsFromFacts(dataset.facts);
    const results: QuestionResult[] = [];
    for (const qn of questions) {
        try {
            const observed = await engine.scalar(qn.sql);
            results.push({ ...qn, observed: normalize(observed), passed: same(observed, qn.expected) });
        } catch (e) {
            results.push({ ...qn, observed: undefined, passed: false, error: e instanceof Error ? e.message : String(e) });
        }
    }
    const pick = (tier: Tier) => results.filter(r => r.tier === tier);
    const hard = pick('hard');
    const advisory = pick('advisory');
    return {
        passed: hard.every(r => r.passed),
        engine: engine.name,
        verifiedAt: new Date().toISOString(),
        summary: {
            hard: { total: hard.length, passed: hard.filter(r => r.passed).length },
            advisory: { total: advisory.length, passed: advisory.filter(r => r.passed).length },
        },
        hard,
        advisory,
        manifest: dataset.manifest,
    };
}

function normalize(v: unknown): unknown {
    if (typeof v === 'bigint') return Number(v);
    if (v instanceof Date) return v.toISOString();
    return v;
}

function same(observed: unknown, expected: number | string | boolean): boolean {
    const o = normalize(observed);
    if (typeof expected === 'number') return typeof o === 'number' ? Math.abs(o - expected) < 1e-9 : Number(o) === expected;
    if (typeof expected === 'boolean') return o === expected || String(o) === String(expected);
    return String(o) === expected;
}

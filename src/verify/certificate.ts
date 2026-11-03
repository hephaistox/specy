/**
 * Run every question against an independent SQL engine. Hard questions gate
 * `passed`; advisory ones are reported and never gate. The certificate is a
 * portable artifact: questions.json + the CSVs + any DuckDB re-verify it.
 */
import type { Dataset, Manifest } from '../emit/dataset.js';
import type { Tier } from '../engine/facts.js';
import { allowedDeviation, questionsFromFacts, type Question } from './questions.js';
import type { SqlEngine } from './sql-engine.js';
import { CERTIFICATE_SCHEMA_ID, type FileDigests } from '../emit/formats.js';

export interface QuestionResult extends Question {
    observed: unknown;
    passed: boolean;
    error?: string;
}

export interface Certificate {
    /** The output format (src/emit/formats.ts); absent from certificates written before 0.9. */
    $schema?: string;
    passed: boolean;
    engine: string;
    verifiedAt: string;
    /** SHA-256 of every table file and of questions.json: the bytes these answers hold for. Set when the files are written. */
    files?: FileDigests;
    summary: { hard: { total: number; passed: number }; advisory: { total: number; passed: number }; plausibility: { total: number; passed: number } };
    hard: QuestionResult[];
    advisory: QuestionResult[];
    /** How the data looks against what was expected (a tolerance each); never gating. `passed`: within tolerance. */
    plausibility: QuestionResult[];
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
            results.push({ ...qn, observed: normalize(observed), passed: same(observed, qn.expected, allowedDeviation(qn)) });
        } catch (e) {
            results.push({ ...qn, observed: undefined, passed: false, error: e instanceof Error ? e.message : String(e) });
        }
    }
    const pick = (tier: Tier) => results.filter(r => r.tier === tier);
    const hard = pick('hard');
    const advisory = pick('advisory');
    const plausibility = pick('plausibility');
    return {
        $schema: CERTIFICATE_SCHEMA_ID,
        passed: hard.every(r => r.passed),
        engine: engine.name,
        verifiedAt: new Date().toISOString(),
        summary: {
            hard: { total: hard.length, passed: hard.filter(r => r.passed).length },
            advisory: { total: advisory.length, passed: advisory.filter(r => r.passed).length },
            plausibility: { total: plausibility.length, passed: plausibility.filter(r => r.passed).length },
        },
        hard,
        advisory,
        plausibility,
        manifest: dataset.manifest,
    };
}

/**
 * The certificate as a folder holds it: the digests of the files it was asked
 * of, and the manifest the folder writes (format and inputs included, plan and
 * warnings left to manifest.json). Keys in a fixed order, `$schema` first.
 */
export function certificateDocument(cert: Certificate, files: FileDigests, manifest: Manifest = cert.manifest): Certificate {
    const { plan: _plan, warnings: _warnings, ...m } = manifest as Manifest & { plan?: unknown; warnings?: unknown };
    return {
        $schema: CERTIFICATE_SCHEMA_ID,
        passed: cert.passed,
        engine: cert.engine,
        verifiedAt: cert.verifiedAt,
        files,
        summary: cert.summary,
        hard: cert.hard,
        advisory: cert.advisory,
        plausibility: cert.plausibility,
        manifest: m,
    };
}

function normalize(v: unknown): unknown {
    if (typeof v === 'bigint') return Number(v);
    if (v instanceof Date) return v.toISOString();
    return v;
}

function same(observed: unknown, expected: number | string | boolean, allowed = 1e-9): boolean {
    const o = normalize(observed);
    if (typeof expected === 'number') {
        const x = typeof o === 'number' ? o : o === null || o === undefined ? NaN : Number(o);
        return allowed > 1e-9 ? Math.abs(x - expected) <= allowed : Math.abs(x - expected) < 1e-9 || x === expected;
    }
    if (typeof expected === 'boolean') return o === expected || String(o) === String(expected);
    return String(o) === expected;
}

/**
 * Requirement → fixture → question. Outcomes name requirement ids with
 * `satisfies`, and so do the domain's operations, invariants, reactions and
 * temporal events; the ids travel onto the facts, and from there onto the
 * questions. This map turns them around: for each requirement, the
 * declarations that cite it, the tables that hold its evidence, the questions
 * that check it and what the certificate answered.
 */
import type { Manifest, TableFormat } from '../emit/dataset.js';
import type { Question } from './questions.js';
import type { Certificate } from './certificate.js';

/** A requirement as its source declares it (a `.sysreq`), when one was read. */
export interface Requirement {
    id: string;
    title?: string;
    pattern?: string;
    priority?: string;
    statement?: string;
}

export interface TraceQuestion {
    id: string;
    tier: Question['tier'];
    description: string;
    /** `scenario` when an outcome declared it, `domain` when the model did. */
    via: 'scenario' | 'domain';
    source: string;
    passed?: boolean;
}

export interface TraceFixture {
    table: string;
    /** The file holding the table, relative to the folder the map sits in. */
    file: string;
    rows: number;
}

export type TraceStatus = 'verified' | 'failed' | 'advisory' | 'unverified' | 'uncovered';

export interface TraceEntry {
    id: string;
    title?: string;
    /** False when a requirements source was read and does not declare the id. */
    declared?: boolean;
    status: TraceStatus;
    /** The declarations that cite the id: an outcome, a precondition, an invariant, a reaction… */
    declarations: string[];
    fixtures: TraceFixture[];
    questions: TraceQuestion[];
    /** The scenario itself cites the id: the whole certificate is its evidence. */
    wholeScenario?: boolean;
}

export interface TraceMap {
    tool: 'specy-synthy';
    scenario?: string;
    requirementsSource?: string;
    certified: boolean;
    summary: Record<TraceStatus, number> & { requirements: number; unknown: number };
    requirements: TraceEntry[];
    /** Ids cited by the scenario or the domain that the requirements source does not declare. */
    unknown: string[];
}

export interface TraceOptions {
    certificate?: Certificate;
    /** Requirements the source declares; those no question cites are listed as uncovered. */
    requirements?: Requirement[];
    requirementsSource?: string;
    scenario?: { name?: string; satisfies?: string[] };
    /** File of a table relative to where the map is written (default `<table>.<format>`). */
    fileOf?: (table: string) => string;
}

const FROM_TABLE = /\b(?:FROM|JOIN)\s+"((?:[^"]|"")+)"/gi;

/** Tables a question's SQL reads, in order of first mention. */
export function tablesRead(sql: string, known: Set<string>): string[] {
    const out: string[] = [];
    for (const m of sql.matchAll(FROM_TABLE)) {
        const name = m[1].replace(/""/g, '"');
        if (known.has(name) && !out.includes(name)) out.push(name);
    }
    return out;
}

const viaOf = (q: Question): 'scenario' | 'domain' => (/^(outcomes|populations):/.test(q.source) ? 'scenario' : 'domain');

export function traceability(questions: Question[], manifest: Manifest, opts: TraceOptions = {}): TraceMap {
    const format: TableFormat = manifest.format ?? 'csv';
    const fileOf = opts.fileOf ?? ((t: string) => `${t}.${format}`);
    const known = new Set(manifest.tables.map(t => t.name));
    const rowsOf = new Map(manifest.tables.map(t => [t.name, t.rows]));
    const results = new Map<string, boolean>();
    if (opts.certificate) for (const r of [...opts.certificate.hard, ...opts.certificate.advisory]) results.set(r.id, r.passed);
    const declaredIds = opts.requirements ? new Map(opts.requirements.map(r => [r.id, r])) : undefined;

    const entries = new Map<string, TraceEntry>();
    const entry = (id: string): TraceEntry => {
        let e = entries.get(id);
        if (!e) {
            const req = declaredIds?.get(id);
            e = { id, ...(req?.title ? { title: req.title } : {}), ...(declaredIds ? { declared: declaredIds.has(id) } : {}), status: 'unverified', declarations: [], fixtures: [], questions: [] };
            entries.set(id, e);
        }
        return e;
    };
    for (const q of questions) {
        for (const id of q.satisfies ?? []) {
            const e = entry(id);
            if (!e.declarations.includes(q.source)) e.declarations.push(q.source);
            for (const t of tablesRead(q.sql, known)) if (!e.fixtures.some(f => f.table === t)) e.fixtures.push({ table: t, file: fileOf(t), rows: rowsOf.get(t) ?? 0 });
            e.questions.push({ id: q.id, tier: q.tier, description: q.description, via: viaOf(q), source: q.source, ...(results.has(q.id) ? { passed: results.get(q.id) } : {}) });
        }
    }
    for (const id of opts.scenario?.satisfies ?? []) {
        const e = entry(id);
        e.wholeScenario = true;
        const decl = `scenario ${opts.scenario?.name ?? ''}`.trim();
        if (!e.declarations.includes(decl)) e.declarations.push(decl);
    }
    for (const e of entries.values()) e.status = statusOf(e, opts.certificate);
    for (const r of opts.requirements ?? []) {
        if (!entries.has(r.id)) entries.set(r.id, { id: r.id, ...(r.title ? { title: r.title } : {}), declared: true, status: 'uncovered', declarations: [], fixtures: [], questions: [] });
    }
    const requirements = [...entries.values()].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
    const unknown = declaredIds ? requirements.filter(e => e.declared === false).map(e => e.id) : [];
    const count = (s: TraceStatus) => requirements.filter(e => e.status === s).length;
    return {
        tool: 'specy-synthy',
        ...(opts.scenario?.name ? { scenario: opts.scenario.name } : {}),
        ...(opts.requirementsSource ? { requirementsSource: opts.requirementsSource } : {}),
        certified: !!opts.certificate,
        summary: { requirements: requirements.length, verified: count('verified'), failed: count('failed'), advisory: count('advisory'), unverified: count('unverified'), uncovered: count('uncovered'), unknown: unknown.length },
        requirements,
        unknown,
    };
}

function statusOf(e: TraceEntry, cert: Certificate | undefined): TraceStatus {
    if (!cert) return 'unverified';
    const hard = e.questions.filter(q => q.tier === 'hard');
    if (hard.some(q => q.passed === false)) return 'failed';
    if (hard.length) return 'verified';
    if (e.wholeScenario) return cert.passed ? 'verified' : 'failed';
    return e.questions.length ? 'advisory' : 'uncovered';
}

/** The map as a Markdown table, one row per requirement, then what the source does not declare. */
export function formatTrace(map: TraceMap): string {
    const s = map.summary;
    const lines = [
        `Requirements: ${s.requirements} (${s.verified} verified, ${s.failed} failed, ${s.advisory} advisory only, ${s.unverified} not yet certified, ${s.uncovered} not covered)`,
        '',
        '| Requirement | Status | Questions | Fixtures | Declared by |',
        '|---|---|---|---|---|',
    ];
    const cell = (x: string) => x.replace(/\|/g, '\\|');
    for (const e of map.requirements) {
        const passed = e.questions.filter(q => q.passed).length;
        const qs = e.questions.length ? `${e.questions.map(q => q.id).join(' ')}${map.certified ? ` (${passed}/${e.questions.length} pass)` : ''}` : e.wholeScenario ? 'whole certificate' : '—';
        const fx = e.fixtures.map(f => f.file).join(', ') || '—';
        const decl = e.declarations.join('; ') || '—';
        lines.push(`| ${e.id}${e.title ? ` ${cell(e.title)}` : ''}${e.declared === false ? ' (not in the requirements source)' : ''} | ${e.status} | ${qs} | ${cell(fx)} | ${cell(decl)} |`);
    }
    if (map.unknown.length) lines.push('', `Not declared by ${map.requirementsSource ?? 'the requirements source'}: ${map.unknown.join(', ')}`);
    return lines.join('\n') + '\n';
}

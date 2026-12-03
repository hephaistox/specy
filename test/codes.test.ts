/**
 * The SYN code catalogue (src/check/codes.ts) against what raises the codes:
 * every code the planner or the CLI raises is explained, every explained code
 * is raised somewhere and documented in the metamodel, and every example does
 * what it says: the "wrong" fragment raises its code against the orders model,
 * the "right" one is sound. Fragments go through the .synth parser, so the
 * editor's codes count as well as the planner's.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CODES, codeInfo, explain, formatExplanation } from '../src/check/codes.js';
import { check } from '../src/check/index.js';
import { findSynthParser, InputError, loadInputs } from '../src/node/inputs.js';

const root = resolve(import.meta.dirname, '..');
const metamodel = resolve(root, '../metamodels/src/metamodels/SYNTH-METAMODEL.md');

function sources(dir: string): string[] {
    return readdirSync(dir).flatMap(f => {
        const p = join(dir, f);
        return statSync(p).isDirectory() ? sources(p) : p.endsWith('.ts') ? [p] : [];
    });
}

describe('code catalogue', () => {
    it('explains every code synthy raises, and raises every code it explains', () => {
        const raised = new Set<string>();
        for (const f of sources(resolve(root, 'src'))) {
            if (f.endsWith('codes.ts')) continue;
            for (const m of readFileSync(f, 'utf8').matchAll(/SYN-[EW]\d{3}/g)) raised.add(m[0]);
        }
        expect([...raised].filter(c => !CODES[c]).sort()).toEqual([]);
        expect(Object.keys(CODES).filter(c => !raised.has(c)).sort()).toEqual([]);
    });

    it.skipIf(!existsSync(metamodel))('documents every code in the metamodel', () => {
        const text = readFileSync(metamodel, 'utf8');
        // the codes of the Pin and Copy sections, written by synthy's stream and being put into the metamodel by specy-cli,
        // and the code of an inferred field (M15), which the metamodel has no `infer` for yet: checked as soon as the
        // metamodel names them
        const pending = new Set(['SYN-E027', 'SYN-E028', 'SYN-E029', 'SYN-E030', 'SYN-W018', 'SYN-W019', 'SYN-W020', 'SYN-W021', 'SYN-W022', 'SYN-W023'].filter(c => !text.includes(c)));
        const known = Object.keys(CODES).filter(c => !pending.has(c));
        expect(known.filter(c => !text.includes(c))).toEqual([]);
        const section = text.slice(text.indexOf('## Conflicts'), text.indexOf('## Requirement Traceability'));
        const listed = new Set(section.match(/SYN-[EW]\d{3}/g));
        expect(known.filter(c => !listed.has(c))).toEqual([]);
        // every metamodel section an entry points at exists
        for (const c of Object.values(CODES)) if (!pending.has(c.code)) expect(text, `${c.code} → "${c.section}"`).toMatch(new RegExp(`^#+ ${c.section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
    });

    it('reads codes however they are written', () => {
        expect(codeInfo('E017')?.code).toBe('SYN-E017');
        expect(codeInfo('syn-w7')?.code).toBe('SYN-W007');
        expect(codeInfo('SYN-E999')).toBeUndefined();
        const x = explain({ code: 'SYN-E011', severity: 'error', message: '100 rows each at most 5 cannot reach 600.', declarations: ['outcomes: total Product.rating'], arithmetic: '100 × 5 < 600' })!;
        const text = formatExplanation(x);
        expect(text).toContain('arithmetic: 100 × 5 < 600');
        expect(text).toContain('Raises it:');
    });
});

const POPULATIONS = ['Customer count 50', 'Product count 20', 'Order count 200', 'OrderLine per Order 1..5', 'Payment per Order exactly 1'];
const OUTCOME = /^(curve|total|share|mix|rate|rollup)\b/;
const OPTION = /^(alpha|decimals|null-rate|default-dwell|dwell|reaction-latency|rejections)\b/;

const BLOCK = /^(givens|vocabulary|distributions) \{/;

/**
 * The base orders scenario with a fragment's lines put where they belong; a population line
 * replaces the base's line for that entity. Givens, vocabulary and distributions blocks are
 * copied whole, and an entity the fragment gives has no base population.
 */
function scenarioWith(fragment: string): string {
    const blocks: Record<string, string[]> = {};
    const rest: string[] = [];
    let open: string[] | undefined;
    let depth = 0;
    for (const raw of fragment.split('\n')) {
        const l = raw.trim();
        if (!open && BLOCK.test(l)) {
            open = blocks[l.split(' ')[0]] = [];
            depth = 0;
        }
        if (open) {
            for (const ch of l) depth += ch === '{' ? 1 : ch === '}' ? -1 : 0;
            open.push(l);
            if (depth === 0) open = undefined;
        } else rest.push(l);
    }
    const given = new Set([...(blocks.givens ?? []).join('\n').matchAll(/^(\w+)\s+(csv|json|rows)\b/gm)].map(m => m[1]));
    const lines = rest.filter(Boolean);
    let horizon = 'horizon 2025-01-01 .. 2025-04-01';
    const populations: string[] = [];
    const outcomes: string[] = [];
    const options: string[] = [];
    for (const l of lines) {
        if (l.startsWith('horizon')) horizon = l;
        else if (OUTCOME.test(l)) outcomes.push(l);
        else if (OPTION.test(l)) options.push(l);
        else populations.push(l);
    }
    const overridden = new Set([...populations.map(l => l.split(/\s+/)[0]), ...given]);
    const all = [...POPULATIONS.filter(l => !overridden.has(l.split(/\s+/)[0])), ...populations];
    const block = (name: string) => (blocks[name] ? [blocks[name].map((l, i) => (i === 0 || i === blocks[name].length - 1 ? `    ${l}` : `        ${l}`)).join('\n')] : []);
    return [
        'scenario CodeExample {',
        '    domain-source "orders.domain"',
        '    seed 7',
        `    ${horizon}`,
        `    populations {\n${all.map(l => `        ${l}`).join('\n')}\n    }`,
        ...(outcomes.length ? [`    outcomes {\n${outcomes.map(l => `        ${l}`).join('\n')}\n    }`] : []),
        ...block('givens'),
        ...block('vocabulary'),
        ...block('distributions'),
        ...(options.length ? [`    options {\n${options.map(l => `        ${l}`).join('\n')}\n    }`] : []),
        '}',
        '',
    ].join('\n');
}

describe.skipIf(!findSynthParser())('code examples against the orders model', () => {
    let tmp: string;
    let n = 0;
    beforeAll(() => {
        tmp = mkdtempSync(join(tmpdir(), 'synthy-codes-'));
        copyFileSync(resolve(root, 'examples/orders/orders.domain'), join(tmp, 'orders.domain'));
    });
    afterAll(() => rmSync(tmp, { recursive: true, force: true }));

    /** Codes the fragment raises, from the parser's diagnostics or the planner's conflicts; `sound` when neither has an error. */
    function codesOf(fragment: string): { codes: string[]; sound: boolean; text: string } {
        const file = join(tmp, `example-${++n}.synth`);
        const text = scenarioWith(fragment);
        writeFileSync(file, text);
        try {
            const { domain, scenario } = loadInputs({ scenario: file });
            const report = check(domain, scenario);
            return { codes: report.conflicts.map(c => c.code), sound: report.ok, text };
        } catch (e) {
            if (e instanceof InputError && e.diagnostics) return { codes: e.diagnostics.flatMap(d => (d.code ? [d.code] : [])), sound: false, text };
            throw e;
        }
    }

    const withExamples = Object.values(CODES).filter(c => c.example);
    it('covers most errors', () => expect(withExamples.length).toBeGreaterThanOrEqual(14));

    for (const c of withExamples) {
        it(`${c.code}: the wrong fragment raises it, the right one is sound`, () => {
            const wrong = codesOf(c.example!.wrong);
            expect(wrong.codes, wrong.text).toContain(c.code);
            const right = codesOf(c.example!.right);
            expect(right.codes, right.text).not.toContain(c.code);
            expect(right.sound, `${right.text}\n${right.codes.join(', ')}`).toBe(true);
        });
    }
});

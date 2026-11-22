#!/usr/bin/env node
// Stage 2 score: does `codegraph explain` class each type as the reference model does?
//
//   node harness/score-concepts.mjs <subject> <run-id>
//
// For every aggregate, entity, value, enum, command, query and event of the reference, the
// type of the same name in the code is looked up in the insights store, and the domain
// concept the model gave it is compared with the reference's construct. Two numbers that
// must not be mixed: whether a type of that name exists at all (a fact about the code and
// the reference), and whether its concept agrees (a judgement of the language model).
import path from 'node:path';
import { existsSync } from 'node:fs';
import { ROOT, TOOLS, readJson, writeJson, shStatus, subjectDir } from './lib.mjs';
import { inventoryOf, norm, effectiveKind } from './domain-inventory.mjs';

const [name, runId] = process.argv.slice(2);
if (!name || !runId) throw new Error('usage: score-concepts.mjs <subject> <run-id>');
const dir = subjectDir(name);
const subject = readJson(path.join(dir, 'subject.json'));
const run = path.join(ROOT, 'runs', runId);
const cg = path.join(TOOLS.codegraph, 'bin/codegraph');
const model = path.join(run, '1-codegraph/model.jsonl');

const list = JSON.parse(shStatus(cg, ['insights', model, '--level', 'type', '--limit', '100000', '--json']).stdout);
const isTest = (f) => /\.test\.[cm]?tsx?$/.test(f) || f.startsWith('test/') || f.includes('/__fakes__/') || /\.builder\.[cm]?tsx?$/.test(f);
const rows = list.rows.filter((r) => !isTest(r.file ?? ''));
const byName = new Map();
for (const r of rows) byName.set(norm(r.name), [...(byName.get(norm(r.name)) ?? []), r]);

const EXPECTED = { aggregate: 'aggregate', entity: 'entity', value: 'valueType', enum: 'enum', command: 'command', query: 'query', event: 'event' };
const ledgerFile = path.join(dir, 'adjudication.json');
const conventions = (existsSync(ledgerFile) ? readJson(ledgerFile) : {}).conventions ?? {};
const reference = inventoryOf(path.join(dir, 'reference', subject.referenceModel)).elements.filter((e) => EXPECTED[e.kind])
    .map((e) => ({ ...e, written: e.kind, kind: effectiveKind(e, conventions) }));
const perKind = {}, confusion = {}, disagreements = [], absent = [];
for (const el of reference) {
    const k = (perKind[el.kind] ??= { reference: 0, typeExists: 0, conceptAgrees: 0 });
    k.reference++;
    const candidates = (byName.get(norm(el.name)) ?? []).sort((a, b) => (b.file.startsWith('domain/') - a.file.startsWith('domain/')) || (b.confidence ?? 0) - (a.confidence ?? 0));
    if (!candidates.length) { absent.push(`${el.kind} ${el.name}`); continue; }
    k.typeExists++;
    // A name declared several times (a type and its props): the reference's construct wins when one candidate has it.
    const hit = candidates.find((c) => c.concept === EXPECTED[el.kind]) ?? candidates[0];
    ((confusion[el.kind] ??= {})[hit.concept ?? 'none'] ??= 0);
    confusion[el.kind][hit.concept ?? 'none']++;
    if (hit.concept === EXPECTED[el.kind]) k.conceptAgrees++;
    else disagreements.push({ reference: `${el.kind} ${el.name}`, concept: hit.concept ?? null, confidence: hit.confidence ?? null, file: hit.file });
}
const ratio = (n, d) => (d ? Math.round((n / d) * 1000) / 1000 : null);
for (const k of Object.values(perKind)) { k.existsRate = ratio(k.typeExists, k.reference); k.agreement = ratio(k.conceptAgrees, k.typeExists); }
const total = Object.values(perKind).reduce((t, k) => ({ reference: t.reference + k.reference, typeExists: t.typeExists + k.typeExists, conceptAgrees: t.conceptAgrees + k.conceptAgrees }), { reference: 0, typeExists: 0, conceptAgrees: 0 });

const summary = shStatus(cg, ['insights', model, '--json']);
let store = null; try { store = JSON.parse(summary.stdout); } catch { /* text summary only */ }
const score = {
    stage: '2-concepts', conventions, typesExplained: list.rows.length, typesOutsideTests: rows.length,
    overall: { ...total, existsRate: ratio(total.typeExists, total.reference), agreement: ratio(total.conceptAgrees, total.typeExists) },
    perKind, confusion, disagreements, absent, store,
};
writeJson(path.join(run, '2-concepts/score.json'), score);

const pct = (x) => (x === null ? '  n/a' : `${(x * 100).toFixed(1).padStart(5)}%`);
console.log('| reference construct | elements | a type of that name exists | concept agrees | agreement |');
console.log('|---|---:|---:|---:|---:|');
for (const [kind, k] of Object.entries(perKind)) console.log(`| ${kind} | ${k.reference} | ${k.typeExists} | ${k.conceptAgrees} | ${pct(k.agreement)} |`);
console.log(`| **all** | ${total.reference} | ${total.typeExists} | ${total.conceptAgrees} | ${pct(score.overall.agreement)} |`);
console.log('\nconfusion (reference construct → concept given):', JSON.stringify(confusion));
console.log('\ndisagreements:', disagreements.map((d) => `${d.reference} → ${d.concept} (${d.confidence})`).join(' · '));
console.log('\nno type of that name in the code:', absent.join(' · '));

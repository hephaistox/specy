#!/usr/bin/env node
// Stage 3 score: an extracted domain model against the reference one.
//
//   node harness/score-domain.mjs --reference <file|dir> --extracted <file|dir>
//        [--ledger subjects/<s>/adjudication.json] [--out <dir>]
//
// Per construct family: how much of the reference the extraction found (recall), how much
// of the extraction the reference knows (precision), and for the pairs found, whether the
// construct, the fields, the enum members and the states agree. Names are compared without
// case or separators; the ledger adds the aliases a person confirmed, and the label of
// each gap already judged (a reference that is stale is not a miss of the tool).
//
// The name compared is the code's: where a model had to rename something and kept the code's
// name beside its own (`// source-name: X`), X is what is matched, and the rename is counted
// apart. A rename with no marker stays what it was: a miss and an extra.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { inventoryOf, norm, FAMILY, effectiveKind, codeName, codeFields, codeMembers } from './domain-inventory.mjs';
import { arg, readJson, writeJson, shStatus, TOOLS } from './lib.mjs';

const refPath = arg('reference'), extPath = arg('extracted'), outDir = arg('out'), ledgerPath = arg('ledger');
if (!refPath || !extPath) throw new Error('usage: score-domain.mjs --reference <file|dir> --extracted <file|dir> [--ledger f] [--out dir]');
const ledger = ledgerPath && existsSync(ledgerPath) ? readJson(ledgerPath) : { aliases: {}, gaps: {} };
// The convention corrects the reference, stale on this point; an extraction is judged as written.
const kindOf = (el) => effectiveKind(el, ledger.conventions ?? {});
const alias = Object.fromEntries(Object.entries(ledger.aliases ?? {}).map(([extracted, reference]) => [norm(extracted), norm(reference)]));
// fieldAliases: { <construct>: { <name in the extraction>: <name in the reference> } }, for a field
// the reference names otherwise than the code on every element of a construct.
const fieldAlias = (kind) => { const m = Object.fromEntries(Object.entries(ledger.fieldAliases?.[kind] ?? {}).map(([e, r]) => [norm(e), r])); return (f) => m[norm(f)] ?? f; };

const ref = inventoryOf(refPath), ext = inventoryOf(extPath);
// A machine has no name of its own that two modellers would agree on (Lifecycle, SessionLifecycle):
// it is identified by the element whose states it describes.
const nameOf = (el) => (el.kind === 'machine' && el.owner ? el.ownerCode ?? el.owner.split(' ')[1] : codeName(el));
const key = (el, side) => { const n = norm(nameOf(el)); return `${FAMILY[el.kind]}:${side === 'ext' ? alias[n] ?? n : n}`; };
const index = (inv, side) => { const m = new Map(); for (const el of inv.elements) { const k = key(el, side); m.set(k, [...(m.get(k) ?? []), el]); } return m; };
const R0 = index(ref, 'ref'), E0 = index(ext, 'ext');
// One model may declare a name twice (an aggregate in its context, a read-only entity in another):
// the pair compared is the one of the same construct when there is one.
const R = new Map([...R0].map(([k, els]) => [k, els[0]]));
// The declaration that owns the element is the one judged: a `read-only entity` is another
// context's view of it, and must not hide what the owning context wrote.
const E = new Map([...E0].map(([k, els]) => { const own = els.filter((e) => !e.readOnly); const pool = own.length ? own : els; return [k, pool.find((e) => e.kind === (R.get(k) && kindOf(R.get(k)))) ?? pool[0]]; }));

const setScore = (a, b) => { // a: reference names, b: extracted names
    const A = new Set(a.map(norm)), B = new Set(b.map(norm));
    const both = [...A].filter((x) => B.has(x)).length;
    return { reference: A.size, extracted: B.size, both };
};
const ratio = (n, d) => (d === 0 ? null : Math.round((n / d) * 1000) / 1000);

const families = {};
const gaps = [];
const detail = { fields: { reference: 0, extracted: 0, both: 0 }, members: { reference: 0, extracted: 0, both: 0 }, states: { reference: 0, extracted: 0, both: 0 } };
let constructAgree = 0, constructCompared = 0;
const add = (acc, s) => { acc.reference += s.reference; acc.extracted += s.extracted; acc.both += s.both; };
// Which names differ inside a pair found: what a count alone does not say.
const fieldGaps = [];
const only = (a, b) => { const B = new Set(b.map(norm)); return a.filter((x) => !B.has(norm(x))); };

for (const [k, r] of R) {
    const fam = FAMILY[r.kind];
    const f = (families[fam] ??= { reference: 0, extracted: 0, found: 0 });
    f.reference++;
    const e = E.get(k);
    if (!e) { gaps.push({ side: 'missing', family: fam, kind: r.kind, name: r.name, where: [r.context, r.module].filter(Boolean).join('/'), label: ledger.gaps?.[`missing:${r.kind}:${r.name}`] ?? null }); continue; }
    f.found++;
    if (fam === 'structure' || fam === 'message') { constructCompared++; if (e.kind === kindOf(r)) constructAgree++; else gaps.push({ side: 'construct', family: fam, kind: `${kindOf(r)} → ${e.kind}`, name: r.name, where: [r.context, r.module].filter(Boolean).join('/'), label: ledger.gaps?.[`construct:${r.kind}:${r.name}`] ?? null }); }
    // A field alias never folds two fields of the extraction into one: where the element already
    // has a field of the reference's name, the aliased one stays itself (and stays an extra).
    const toRef = fieldAlias(e.kind), own = new Set(codeFields(e).map(norm));
    const rf = codeFields(r), ef = codeFields(e).map((f) => { const to = toRef(f); return to !== f && own.has(norm(to)) ? f : to; }), rm = codeMembers(r), em = codeMembers(e);
    if (rf.length || ef.length) add(detail.fields, setScore(rf, ef));
    if (rm.length || em.length) add(detail.members, setScore(rm, em));
    if (r.states.length || e.states.length) add(detail.states, setScore(r.states, e.states));
    const gap = { element: `${e.kind} ${e.name}`, fields: { referenceOnly: only(rf, ef), extractedOnly: only(ef, rf) }, members: { referenceOnly: only(rm, em), extractedOnly: only(em, rm) } };
    if (gap.fields.referenceOnly.length || gap.fields.extractedOnly.length || gap.members.referenceOnly.length || gap.members.extractedOnly.length) fieldGaps.push(gap);
}
for (const [k, e] of E) {
    const fam = FAMILY[e.kind];
    const f = (families[fam] ??= { reference: 0, extracted: 0, found: 0 });
    f.extracted++;
    if (!R.has(k)) gaps.push({ side: 'extra', family: fam, kind: e.kind, name: e.name, where: [e.context, e.module].filter(Boolean).join('/'), label: ledger.gaps?.[`extra:${e.kind}:${e.name}`] ?? null });
}
for (const f of Object.values(families)) { f.recall = ratio(f.found, f.reference); f.precision = ratio(f.found, f.extracted); }

// The renames the extraction declared, and whether the code's name it kept is one the reference knows.
const renames = [];
for (const e of ext.elements) {
    const r = R.get(key(e, 'ext'));
    if (e.sourceName) renames.push({ what: e.kind, model: e.name, code: e.sourceName, where: e.file, inReference: Boolean(r) });
    for (const [what, sources, known] of [['field', e.fieldSource, r && codeFields(r)], ['enum member', e.memberSource, r && codeMembers(r)]])
        for (const [model, code] of Object.entries(sources ?? {})) renames.push({ what, model, code, of: `${e.kind} ${e.name}`, where: e.file, inReference: Boolean(known?.some((x) => norm(x) === norm(code))) });
}

const validity = (target, files) => files.map((file) => {
    const r = shStatus(path.join(TOOLS.metamodels, 'specy.sh'), ['validate', file]);
    const text = r.stdout + r.stderr;
    // The diagnostics go to stderr, which a successful call does not return: the summary line
    // (`… OK, 10 warning(s)` / `… 3 error(s)`) is the count that is always there.
    const said = (word) => { const m = text.match(new RegExp(`(\\d+) ${word}\\(s\\)`)); return m ? Number(m[1]) : (text.match(new RegExp(`\\[${word}`, 'g')) ?? []).length; };
    return { file: path.basename(file), errors: said('error'), warnings: said('warning') };
});
const totals = Object.values(families).reduce((t, f) => ({ reference: t.reference + f.reference, extracted: t.extracted + f.extracted, found: t.found + f.found }), { reference: 0, extracted: 0, found: 0 });
const score = {
    stage: '3-domain',
    reference: { path: refPath, files: ref.files.length, elements: ref.elements.length, validity: arg('no-validate') ? null : validity(refPath, ref.files) },
    extracted: { path: extPath, files: ext.files.length, elements: ext.elements.length, validity: arg('no-validate') ? null : validity(extPath, ext.files) },
    overall: { ...totals, recall: ratio(totals.found, totals.reference), precision: ratio(totals.found, totals.extracted) },
    families,
    constructAgreement: { compared: constructCompared, agree: constructAgree, rate: ratio(constructAgree, constructCompared) },
    fields: { ...detail.fields, recall: ratio(detail.fields.both, detail.fields.reference), precision: ratio(detail.fields.both, detail.fields.extracted) },
    enumMembers: { ...detail.members, recall: ratio(detail.members.both, detail.members.reference), precision: ratio(detail.members.both, detail.members.extracted) },
    states: { ...detail.states, recall: ratio(detail.states.both, detail.states.reference), precision: ratio(detail.states.both, detail.states.extracted) },
    gaps: { missing: gaps.filter((g) => g.side === 'missing').length, extra: gaps.filter((g) => g.side === 'extra').length, construct: gaps.filter((g) => g.side === 'construct').length, unlabelled: gaps.filter((g) => !g.label).length },
    aliasesApplied: Object.keys(alias).length,
    fieldAliases: ledger.fieldAliases ?? {},
    conventions: ledger.conventions ?? {},
    renames: { declared: renames.length, inReference: renames.filter((x) => x.inReference).length, unattachedMarkers: ext.sourceNames.unattached.length, list: renames, unattached: ext.sourceNames.unattached },
    pairsWithFieldGaps: fieldGaps.length,
};

const pct = (x) => (x === null ? '  n/a' : `${(x * 100).toFixed(1).padStart(5)}%`);
const lines = [`# Domain model gap: extracted against reference`, '', `reference: ${refPath} (${ref.elements.length} elements)`, `extracted: ${extPath} (${ext.elements.length} elements)`, '',
    '| family | reference | extracted | found | recall | precision |', '|---|---:|---:|---:|---:|---:|',
    ...Object.entries(families).sort().map(([n, f]) => `| ${n} | ${f.reference} | ${f.extracted} | ${f.found} | ${pct(f.recall)} | ${pct(f.precision)} |`),
    `| **all** | ${totals.reference} | ${totals.extracted} | ${totals.found} | ${pct(score.overall.recall)} | ${pct(score.overall.precision)} |`, '',
    `Among the pairs found: construct agrees ${constructAgree}/${constructCompared}; fields recall ${pct(score.fields.recall)} precision ${pct(score.fields.precision)}; enum members recall ${pct(score.enumMembers.recall)}; states recall ${pct(score.states.recall)}.`, '',
    `Names the model changed and kept the code's name beside: ${renames.length} (${score.renames.inReference} are names the reference knows); markers on a line declaring nothing: ${ext.sourceNames.unattached.length}.`, ''];
if (renames.length) lines.push('| renamed | in the model | in the code | of | the reference knows the code\'s name |', '|---|---|---|---|---|', ...renames.map((x) => `| ${x.what} | ${x.model} | ${x.code} | ${x.of ?? ''} | ${x.inReference ? 'yes' : 'no'} |`), '');
for (const [side, title] of [['missing', 'In the reference, not extracted'], ['extra', 'Extracted, not in the reference'], ['construct', 'Found under another construct']]) {
    const g = gaps.filter((x) => x.side === side);
    if (!g.length) continue;
    lines.push(`## ${title} (${g.length})`, '', '| construct | name | where | label |', '|---|---|---|---|', ...g.map((x) => `| ${x.kind} | ${x.name} | ${x.where} | ${x.label ?? ''} |`), '');
}
if (outDir) {
    mkdirSync(outDir, { recursive: true });
    writeJson(path.join(outDir, 'score.json'), score);
    writeJson(path.join(outDir, 'gaps.json'), gaps);
    writeJson(path.join(outDir, 'field-gaps.json'), fieldGaps);
    writeFileSync(path.join(outDir, 'gaps.md'), lines.join('\n'));
}
console.log(lines.slice(0, 24).join('\n'));
console.log(JSON.stringify({ gaps: score.gaps, validity: { reference: score.reference.validity, extracted: score.extracted.validity } }));

#!/usr/bin/env node
// One run, one scorecard: what each stage measured, with what the measure is made of.
//
//   node harness/scorecard.mjs <subject> <run-id>
//
// Reads the stage summaries a run holds and writes runs/<run-id>/scorecard.json and
// scorecard.md. A stage that did not run is absent, never zero.
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, readJson, writeJson, subjectDir } from './lib.mjs';

const [name, runId] = process.argv.slice(2);
if (!name || !runId) throw new Error('usage: scorecard.mjs <subject> <run-id>');
const run = path.join(ROOT, 'runs', runId);
const lock = readJson(path.join(subjectDir(name), 'subject.lock'));
const maybe = (file) => (existsSync(file) ? readJson(file) : null);

const card = {
    subject: name, run: runId, commit: lock.commit, writtenAt: new Date().toISOString(),
    tools: Object.fromEntries(Object.entries(lock.tools).map(([k, v]) => [k, typeof v === 'string' ? v : `${v.sha?.slice(0, 7) ?? '?'}${v.dirty ? '+dirty' : ''}`])),
    stages: {},
};
const s1 = maybe(path.join(run, '1-codegraph/summary.json'));
if (s1) card.stages['1-codegraph'] = { conforms: s1.validate.conforms, moduleCycles: s1.cycles.module.components, typeCycles: s1.cycles.type.components, layering: s1.layering, explainPlan: s1.explainEstimate?.calls ? { calls: s1.explainEstimate.calls, promptTokens: s1.explainEstimate.promptTokens, completionTokens: s1.explainEstimate.completionTokens } : null };

const domainDir = path.join(run, '3-domain');
if (existsSync(domainDir)) {
    card.stages['3-domain'] = {};
    for (const arm of readdirSync(domainDir).sort()) {
        const score = maybe(path.join(domainDir, arm, 'score/score.json'));
        const agent = maybe(path.join(domainDir, arm, 'agent.json'));
        const audit = maybe(path.join(domainDir, arm, 'leak-audit.json'));
        if (!score && !agent) continue;
        card.stages['3-domain'][arm] = {
            valid: audit ? audit.clean : null,
            agent: agent && { model: agent.model, costUsd: agent.costUsd, turns: agent.turns, minutes: Math.round(agent.wallSeconds / 60), exit: agent.exit, skillsSha256: agent.pluginSha256?.slice(0, 12) ?? null },
            renames: score?.renames ? { declared: score.renames.declared, inReference: score.renames.inReference, unattachedMarkers: score.renames.unattachedMarkers } : null,
            overall: score?.overall ?? null, families: score?.families ?? null,
            constructAgreement: score?.constructAgreement?.rate ?? null,
            fields: score && { recall: score.fields.recall, precision: score.fields.precision },
            states: score && { recall: score.states.recall, precision: score.states.precision },
            modelErrors: score?.extracted?.validity?.reduce((n, v) => n + v.errors, 0) ?? null,
            referenceErrors: score?.reference?.validity?.reduce((n, v) => n + v.errors, 0) ?? null,
            gaps: score?.gaps ?? null,
        };
    }
}
writeJson(path.join(run, 'scorecard.json'), card);

const pct = (x) => (x == null ? 'n/a' : `${(x * 100).toFixed(1)}%`);
const md = [`# Scorecard ${runId} — ${name} @ ${lock.commit.slice(0, 7)}`, '', `Tools: ${Object.entries(card.tools).map(([k, v]) => `${k} ${v}`).join(' · ')}`, ''];
if (s1) {
    md.push('## 1. Structure (codegraph, no model call)', '', `Model conforms: ${s1.validate.conforms ? 'yes' : 'no'} · module cycles: ${s1.cycles.module.components} · type cycles: ${s1.cycles.type.components}`, '',
        '| layering rule | dependencies checked | violations |', '|---|---:|---:|', ...s1.layering.map((l) => `| ${l.rule} | ${l.checked} | ${l.violations} |`), '');
}
for (const [arm, a] of Object.entries(card.stages['3-domain'] ?? {})) {
    md.push(`## 3. Domain extraction — ${arm}`, '',
        `Run: ${a.agent ? `${a.agent.model}, ${a.agent.turns} turns, ${a.agent.minutes} min, $${a.agent.costUsd?.toFixed(2)} at list price${a.agent.skillsSha256 ? `, skills ${a.agent.skillsSha256}` : ''}` : 'n/a'} · firewall: ${a.valid === null ? 'not audited' : a.valid ? 'clean' : 'VIOLATED (run does not count)'}`, '');
    if (a.families) md.push('| family | reference | extracted | found | recall | precision |', '|---|---:|---:|---:|---:|---:|',
        ...Object.entries(a.families).sort().map(([f, v]) => `| ${f} | ${v.reference} | ${v.extracted} | ${v.found} | ${pct(v.recall)} | ${pct(v.precision)} |`),
        `| **all** | ${a.overall.reference} | ${a.overall.extracted} | ${a.overall.found} | ${pct(a.overall.recall)} | ${pct(a.overall.precision)} |`, '',
        `Pairs found: construct agreement ${pct(a.constructAgreement)} · fields recall ${pct(a.fields.recall)}, precision ${pct(a.fields.precision)} · states recall ${pct(a.states.recall)}`,
        `Grammar errors: extracted ${a.modelErrors}, reference ${a.referenceErrors} · gaps not yet labelled: ${a.gaps.unlabelled}`,
        ...(a.renames ? [`Names changed with the code's name kept beside: ${a.renames.declared} (${a.renames.inReference} the reference knows) · markers attached to nothing: ${a.renames.unattachedMarkers}`] : []), '');
}
writeFileSync(path.join(run, 'scorecard.md'), md.join('\n'));
console.log(md.join('\n'));

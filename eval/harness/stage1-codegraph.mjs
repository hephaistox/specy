#!/usr/bin/env node
// Stage 1: what codegraph says about the subject's structure, with no model call.
//
//   node harness/stage1-codegraph.mjs <subject> <run-id>
//
// Writes runs/<run-id>/1-codegraph/: the model, the reports, the facts dossier the
// extraction reads, the plan and estimate of `explain`, and summary.json (the scores).
// The layering rules of the subject are a known answer: the reference states them, so
// what codegraph finds against them is either a real violation or a wrong edge.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, TOOLS, shStatus, readJson, writeJson, subjectDir } from './lib.mjs';

const [name, runId] = process.argv.slice(2);
if (!name || !runId) throw new Error('usage: stage1-codegraph.mjs <subject> <run-id>');
const dir = subjectDir(name);
const subject = readJson(path.join(dir, 'subject.json'));
const source = path.join(dir, 'source');
const out = path.join(ROOT, 'runs', runId, '1-codegraph');
mkdirSync(out, { recursive: true });

const bin = (tool) => path.join(TOOLS.codegraph, 'bin', tool);
const model = path.join(out, 'model.jsonl');
const srcRoot = path.join(source, subject.sourceRoots[0]);

function run(label, cmd, args, file) {
    const started = Date.now();
    const r = shStatus(cmd, args);
    if (file) writeFileSync(path.join(out, file), r.stdout + (r.stderr ? `\n--- stderr ---\n${r.stderr}` : ''));
    console.log(`${label}: exit ${r.status} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    return r;
}

const srcArgs = subject.sourceRoots.flatMap((r) => ['--src', path.join(source, r)]);
const extract = run('extract', bin('codegraph-typescript'),
    [...srcArgs, '--tsconfig', path.join(source, 'tsconfig.json'), '--ignore-node-modules', '--no-progress', '--out', model], 'extract.log');
if (!existsSync(model)) throw new Error(`no model written: ${extract.stderr.slice(0, 400)}`);

const validate = run('validate', bin('codegraph'), ['validate', model], 'validate.txt');
const metrics = run('metrics', bin('codegraph-metrics'), [model, '--src', srcRoot], 'metrics.log');
const cyclesModule = run('cycles(module)', bin('codegraph'), ['analyze', model, '--report', 'cycles', '--level', 'module', '--internal-only', '--json'], 'cycles-module.json');
const cyclesType = run('cycles(type)', bin('codegraph'), ['analyze', model, '--report', 'cycles', '--level', 'type', '--internal-only', '--json'], 'cycles-type.json');
run('coupling(module)', bin('codegraph'), ['analyze', model, '--report', 'coupling', '--level', 'module', '--internal-only', '--json'], 'coupling-module.json');
run('deps export', bin('codegraph'), ['export', model, '--format', 'json', '--level', 'module', '--internal-only', '--out', path.join(out, 'deps-module.json')]);
run('vocabulary', bin('codegraph'), ['vocabulary', model, '--internal-only', '--out', path.join(out, 'vocabulary.json'), '--top', '60'], 'vocabulary.txt');
run('domain-facts', bin('codegraph'), ['domain-facts', model, '--internal-only', '--out', path.join(out, 'domain-facts.json')]);
const estimate = run('explain estimate', bin('codegraph'), ['explain', model, '--src', srcRoot, '--estimate', '--json'], 'explain-estimate.json');
run('explain plan', bin('codegraph'), ['explain', model, '--src', srcRoot, '--dry-run'], 'explain-plan.txt');

// ── Layering: every module-level dependency against the subject's stated rules ──────
const deps = readJson(path.join(out, 'deps-module.json'));
const prefix = subject.sourceRoots.length === 1 ? `${subject.sourceRoots[0]}/` : '';
const fileOf = (id) => prefix + decodeURIComponent(id.replace(/^[a-z]+:/, ''));
const isTest = (f) => /\.test\.[cm]?tsx?$/.test(f) || f.includes('/test/') || f.includes('/__fakes__/');
const roots = new Set(subject.layering?.compositionRoots ?? []);
const layering = (subject.layering?.rules ?? []).map((rule) => {
    const violations = [];
    let checked = 0;
    for (const e of deps.edges) {
        if (e.selfLoop) continue;
        const from = fileOf(e.from), to = fileOf(e.to);
        if (!from.startsWith(rule.from) || isTest(from) || roots.has(from)) continue;
        if (!to.startsWith(prefix) || to.includes('*')) continue; // ambient modules (*.email, *?raw)
        checked++;
        const bad = rule.mayImport ? !rule.mayImport.some((p) => to.startsWith(p)) : rule.mustNotImport.some((p) => to.startsWith(p));
        if (bad) violations.push({ from, to, count: e.count, kinds: e.kinds, provenances: e.provenances, toIsTest: isTest(to) });
    }
    return { rule: rule.name, checked, violations };
});
writeJson(path.join(out, 'layering.json'), layering);

const parse = (r) => { try { return JSON.parse(r.stdout); } catch { return null; } };
const cm = parse(cyclesModule), ct = parse(cyclesType);
const summary = {
    stage: '1-codegraph',
    model: { bytes: readJson(path.join(out, 'deps-module.json')).nodes.length && undefined, modules: deps.nodes.length, moduleEdges: deps.edges.length },
    validate: { exit: validate.status, conforms: validate.status === 0 },
    metricsPass: { exit: metrics.status },
    cycles: {
        module: { exit: cyclesModule.status, components: cm?.cycles?.length ?? cm?.components?.length ?? null },
        type: { exit: cyclesType.status, components: ct?.cycles?.length ?? ct?.components?.length ?? null },
    },
    layering: layering.map((l) => ({ rule: l.rule, checked: l.checked, violations: l.violations.length })),
    explainEstimate: parse(estimate) ?? { exit: estimate.status, raw: (estimate.stdout + estimate.stderr).slice(0, 2000) },
};
delete summary.model.bytes;
writeJson(path.join(out, 'summary.json'), summary);
console.log(JSON.stringify(summary, null, 2).slice(0, 3000));

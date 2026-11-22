#!/usr/bin/env node
// After an extraction arm: keep what the agent wrote, and score it against the reference.
//
//   node harness/collect-domain.mjs <subject> <run-id> <arm>
//
// out/    the agent's specy/ folder (models, reports), without the codegraph inputs it was given
// score/  score.json, gaps.json, gaps.md
import { cpSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { ROOT, readJson, shStatus, subjectDir } from './lib.mjs';

const [name, runId, arm] = process.argv.slice(2);
if (!name || !runId || !arm) throw new Error('usage: collect-domain.mjs <subject> <run-id> <arm>');
const dir = subjectDir(name);
const subject = readJson(path.join(dir, 'subject.json'));
const armDir = path.join(ROOT, 'runs', runId, '3-domain', arm);
const produced = path.join(armDir, 'work/specy');
if (!existsSync(produced)) throw new Error(`the agent wrote no specy/ folder in ${armDir}/work`);
const out = path.join(armDir, 'out');
rmSync(out, { recursive: true, force: true });
cpSync(produced, out, { recursive: true, filter: (src) => !src.startsWith(path.join(produced, 'codegraph')) });

const r = shStatus('node', [path.join(ROOT, 'harness/score-domain.mjs'),
    '--reference', path.join(dir, 'reference', subject.referenceModel),
    '--extracted', out,
    '--ledger', path.join(dir, 'adjudication.json'),
    '--out', path.join(armDir, 'score')]);
process.stdout.write(r.stdout + r.stderr);
process.exitCode = r.status;

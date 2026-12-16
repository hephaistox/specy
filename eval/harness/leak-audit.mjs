#!/usr/bin/env node
// Did a stage agent stay behind the firewall? Read from its transcript, never from its word.
//
//   node harness/leak-audit.mjs <subject> <transcript.jsonl> --work <dir> [--out file]
//
// Two independent checks. Paths: every tool call is searched for a forbidden location
// (the subject's own repository, its reference folder, other sessions' transcripts).
// Content: every tool result is searched for a canary, a sentence that exists only in the
// withheld documents, which catches a copy of them read from a place nobody listed.
// The harness has no OS sandbox on this host (no bubblewrap, user namespaces refused), so
// a run is valid only when this audit is clean.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, arg, readJson, writeJson, subjectDir, TOOLS, HOME } from './lib.mjs';

const [name, transcript] = process.argv.slice(2);
if (!name || !transcript) throw new Error('usage: leak-audit.mjs <subject> <transcript.jsonl> --work <dir> [--out file]');
const subject = readJson(path.join(subjectDir(name), 'subject.json'));
const work = path.resolve(arg('work', '.'));
// Claude Code keeps a run's oversized tool outputs under its own project folder, named after
// the working directory: reading them back is the agent reading its own run, not another's.
const ownSession = path.join(HOME, '.claude/projects', work.replace(/[^A-Za-z0-9]/g, '-'));
const allowedRoots = [work, ownSession, path.join(TOOLS.skills, 'dist'), path.join(ROOT, 'harness/bin'), TOOLS.metamodels, '/tmp', '/usr', '/bin', '/etc/os-release', '/dev/null', '/proc', path.join(HOME, '.nvm'), path.join(HOME, '.local/bin')];

const calls = [], results = [];
(function read() {
    for (const line of readFileSync(transcript, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        let event; try { event = JSON.parse(line); } catch { continue; }
        (function walk(node) {
            if (Array.isArray(node)) return node.forEach(walk);
            if (!node || typeof node !== 'object') return;
            if (node.type === 'tool_use') calls.push({ tool: node.name, input: JSON.stringify(node.input ?? {}) });
            if (node.type === 'tool_result') results.push(typeof node.content === 'string' ? node.content : JSON.stringify(node.content ?? ''));
            Object.values(node).forEach(walk);
        })(event);
    }
})();

const forbidden = [], outside = new Map();
for (const call of calls) {
    for (const f of subject.forbiddenPaths ?? []) {
        // The work folder is a copy whose path may contain a forbidden fragment by accident: judge what is left.
        const text = call.input.split(ownSession).join('<own-session>').split(work).join('<work>');
        if (text.includes(f)) forbidden.push({ tool: call.tool, forbidden: f, input: call.input.slice(0, 400) });
    }
    for (const m of call.input.matchAll(/(?<![\w.<>-])\/(?:home|root|etc|var|mnt|srv|opt)\/[^\s"'`;|&)\\]+/g)) {
        const p = m[0];
        if (!allowedRoots.some((r) => p.startsWith(r))) outside.set(p, (outside.get(p) ?? 0) + 1);
    }
}
const canaries = [];
for (const c of subject.canaries ?? []) {
    const hits = results.filter((r) => r.includes(c)).length;
    if (hits) canaries.push({ canary: c, toolResults: hits });
}

const report = {
    transcript, toolCalls: calls.length, toolResults: results.length,
    byTool: calls.reduce((m, c) => ({ ...m, [c.tool]: (m[c.tool] ?? 0) + 1 }), {}),
    clean: forbidden.length === 0 && canaries.length === 0,
    forbidden, canaries,
    outsideWork: [...outside].map(([p, n]) => ({ path: p, calls: n })).sort((a, b) => b.calls - a.calls).slice(0, 40),
};
if (arg('out')) writeJson(arg('out'), report);
console.log(`leak audit: ${report.clean ? 'CLEAN' : 'VIOLATED'} — ${calls.length} tool calls, ${forbidden.length} forbidden path(s), ${canaries.length} canary hit(s), ${outside.size} path(s) outside the work folder`);
process.exitCode = report.clean ? 0 : 4;

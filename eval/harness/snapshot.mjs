#!/usr/bin/env node
// Stage 0: a pinned, defused, answer-key-free copy of a subject.
//
//   node harness/snapshot.mjs <subject>
//
// source/     the tracked files of the pinned commit, read-only. No .git (no history to
//             mine), no untracked file (secrets, backups), no document that restates the
//             domain model, and a Wrangler config that cannot reach a deployed resource.
// reference/  what was withheld: the answer key. Stage agents never see this folder.
// subject.lock  what this snapshot is made of, and the tools it will be measured with.
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { sh, readJson, writeJson, subjectDir, gitState, parseJsonc, TOOLS } from './lib.mjs';

const name = process.argv[2];
if (!name) throw new Error('usage: snapshot.mjs <subject>');
const dir = subjectDir(name);
const subject = readJson(path.join(dir, 'subject.json'));
const source = path.join(dir, 'source');
const reference = path.join(dir, 'reference');

for (const d of [source, reference]) {
    if (existsSync(d)) { execSync(`chmod -R u+w ${JSON.stringify(d)}`); rmSync(d, { recursive: true }); }
    mkdirSync(d, { recursive: true });
}

// git archive reads the object store only: the subject's working tree and index are untouched.
const sha = sh('git', ['-C', subject.repo, 'rev-parse', `${subject.ref}^{commit}`]).trim();
const tree = sh('git', ['-C', subject.repo, 'rev-parse', `${sha}^{tree}`]).trim();
execSync(`git -C ${JSON.stringify(subject.repo)} archive --format=tar ${sha} | tar -x -C ${JSON.stringify(source)}`);

const withheld = [];
for (const rel of subject.withhold) {
    const from = path.join(source, rel);
    if (!existsSync(from)) continue;
    mkdirSync(path.dirname(path.join(reference, rel)), { recursive: true });
    renameSync(from, path.join(reference, rel));
    withheld.push(rel);
}

// Defuse: no environment, no id of a deployed database or namespace, another Worker name.
const defused = [];
const wranglerFile = subject.defuse?.wranglerConfig && path.join(source, subject.defuse.wranglerConfig);
if (wranglerFile && existsSync(wranglerFile)) {
    const config = parseJsonc(readFileSync(wranglerFile, 'utf8'));
    if (config.env) { delete config.env; defused.push('env removed'); }
    for (const db of config.d1_databases ?? []) { db.database_id = '00000000-0000-0000-0000-000000000000'; defused.push(`d1 ${db.binding} id blanked`); }
    for (const kv of config.kv_namespaces ?? []) { kv.id = '00000000000000000000000000000000'; defused.push(`kv ${kv.binding} id blanked`); }
    delete config.routes; delete config.triggers;
    config.name = `${config.name}-eval`;
    writeFileSync(wranglerFile, `// Defused by specy-eval/harness/snapshot.mjs: local bindings only.\n${JSON.stringify(config, null, '\t')}\n`);
}

function walk(d, base = d, out = []) {
    for (const entry of readdirSync(d).sort()) {
        const full = path.join(d, entry);
        if (statSync(full).isDirectory()) walk(full, base, out); else out.push(path.relative(base, full));
    }
    return out;
}
const files = walk(source);
const digest = createHash('sha256');
for (const f of files) digest.update(f).update('\0').update(readFileSync(path.join(source, f)));
execSync(`chmod -R a-w ${JSON.stringify(source)} ${JSON.stringify(reference)}`);

const version = (cmd, args) => { try { return sh(cmd, args).trim().split('\n')[0]; } catch { return null; } };
writeJson(path.join(dir, 'subject.lock'), {
    subject: name,
    repo: subject.repo,
    commit: sha,
    tree,
    snapshotAt: new Date().toISOString(),
    source: { files: files.length, sha256: digest.digest('hex') },
    withheld,
    defused,
    tools: {
        codegraph: { ...gitState(TOOLS.codegraph), version: version(path.join(TOOLS.codegraph, 'bin/codegraph'), ['--version']) },
        metamodels: gitState(TOOLS.metamodels),
        skills: gitState(TOOLS.skills),
        synthesis: { ...gitState(TOOLS.synthesis), cli: path.join(TOOLS.synthesis, 'dist/cli.js'), tablePrefix: 'synthy_' },
        node: process.version,
        claude: version('claude', ['--version']),
    },
});
console.log(`${name}: ${files.length} files at ${sha.slice(0, 7)}; withheld ${withheld.join(', ')}; ${defused.join(', ')}`);

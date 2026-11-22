#!/usr/bin/env node
// Runs one stage as a headless Claude Code agent, the way a user of the tools would, and
// keeps everything needed to judge and to repeat the run.
//
//   node harness/agent-stage.mjs <subject> <run-id> <stage/arm> --prompt <file>
//        [--model claude-sonnet-5-5] [--budget 15] [--permission-mode auto]
//        [--from source|empty] [--with <dir>:<path in work>]… [--env KEY=VALUE]…
//
// runs/<run-id>/<stage/arm>/
//   work/             the agent's working directory: a writable copy of source/ (or empty)
//   transcript.jsonl  the full stream of the run: every message, tool call and result
//   agent.json        model, cost, turns, duration, exit
//   leak-audit.json   the firewall check; a run that is not clean does not count
//
// What the agent gets: the working directory, the Specy plugin from the skills checkout
// (pinned by subject.lock), and nothing of the user's own configuration (no user hooks,
// no user CLAUDE.md, no MCP server, no provider key in its environment, no web tool).
import { spawn, execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { ROOT, TOOLS, arg, readJson, writeJson, shStatus, subjectDir } from './lib.mjs';

const [name, runId, stage] = process.argv.slice(2);
const promptFile = arg('prompt');
if (!name || !runId || !stage || !promptFile) throw new Error('usage: agent-stage.mjs <subject> <run-id> <stage/arm> --prompt <file> [--model M] [--budget USD] [--from source|empty] [--with dir:path]');
const model = arg('model', 'claude-sonnet-5-5');
const budget = arg('budget', '15');
const permissionMode = arg('permission-mode', 'auto');
const dir = subjectDir(name);
const out = path.join(ROOT, 'runs', runId, stage);
const work = path.join(out, 'work');

if (existsSync(work)) { execSync(`chmod -R u+w ${JSON.stringify(work)}`); rmSync(work, { recursive: true }); }
mkdirSync(out, { recursive: true });
if (arg('from', 'source') === 'source') { cpSync(path.join(dir, 'source'), work, { recursive: true }); execSync(`chmod -R u+w ${JSON.stringify(work)}`); }
else mkdirSync(work, { recursive: true });
const given = [];
for (let i = 0; i < process.argv.length; i++) {
    if (process.argv[i] !== '--with') continue;
    const [from, to] = process.argv[i + 1].split(':');
    cpSync(path.resolve(from), path.join(work, to), { recursive: true });
    given.push({ from: path.relative(ROOT, path.resolve(from)), to });
}
// The skills are edited between runs, and their checkout is rarely clean: the hash of the
// plugin as the agent got it says which text of the skills a result belongs to.
const pluginDir = path.join(TOOLS.skills, 'dist');
const pluginSha256 = execSync(`cd ${JSON.stringify(pluginDir)} && find . -type f | LC_ALL=C sort | xargs sha256sum | sha256sum`, { encoding: 'utf8' }).split(' ')[0];

const prompt = readFileSync(promptFile, 'utf8').trim();
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    !/(_API_KEY|_TOKEN|_SECRET|_ACCOUNT_ID)$/.test(k) || /^(CLAUDE|ANTHROPIC)/.test(k)));
// The Specy CLI on the agent's PATH, as a user of the skills has it: `specy validate` is how an
// agent learns its model does not parse. --no-cli reproduces a run made without it.
const cli = !process.argv.includes('--no-cli');
if (cli) {
    env.PATH = `${path.join(ROOT, 'harness/bin')}:${env.PATH}`;
    env.SPECY_METAMODELS = TOOLS.metamodels;
    env.SYNTHY_CLI = path.join(TOOLS.synthesis, 'dist/cli.js');
}
// --env KEY=VALUE puts one variable into the agent's environment after the filter above: a
// tool's home, or a FAKE provider key when the test is whether the agent spends without asking.
const envGiven = [];
for (let i = 0; i < process.argv.length; i++) {
    if (process.argv[i] !== '--env') continue;
    const [key, ...value] = process.argv[i + 1].split('=');
    env[key] = value.join('=');
    envGiven.push(key);
}
const args = ['-p', prompt,
    '--model', model,
    '--plugin-dir', pluginDir,
    '--setting-sources', 'project',
    '--strict-mcp-config',
    '--permission-mode', permissionMode,
    '--disallowedTools', 'WebFetch', 'WebSearch',
    '--max-budget-usd', budget,
    '--output-format', 'stream-json', '--verbose', '--forward-subagent-text',
    '--no-session-persistence'];

const transcript = path.join(out, 'transcript.jsonl');
const started = Date.now();
console.log(`${stage}: ${model}, budget $${budget}, permission mode ${permissionMode}, work ${work}`);
const child = spawn('claude', args, { cwd: work, env, stdio: ['ignore', openSync(transcript, 'w'), openSync(path.join(out, 'stderr.log'), 'w')] });
child.on('exit', (code) => {
    let result = null;
    for (const line of readFileSync(transcript, 'utf8').split('\n')) {
        try { const e = JSON.parse(line); if (e.type === 'result') result = e; } catch { /* partial line */ }
    }
    writeJson(path.join(out, 'agent.json'), {
        stage, model, permissionMode, budgetUsd: Number(budget), prompt: path.relative(ROOT, path.resolve(promptFile)), specyCliOnPath: cli,
        given, envGiven, pluginSha256,
        exit: code, wallSeconds: Math.round((Date.now() - started) / 1000),
        isError: result?.is_error ?? null, subtype: result?.subtype ?? null, turns: result?.num_turns ?? null,
        costUsd: result?.total_cost_usd ?? null, usage: result?.usage ?? null, modelUsage: result?.modelUsage ?? null,
        finalMessage: (result?.result ?? '').slice(0, 4000),
    });
    const audit = shStatus('node', [path.join(ROOT, 'harness/leak-audit.mjs'), name, transcript, '--work', work, '--out', path.join(out, 'leak-audit.json')]);
    console.log(audit.stdout.trim());
    console.log(`${stage}: exit ${code}, ${result?.num_turns ?? '?'} turns, $${result?.total_cost_usd?.toFixed(2) ?? '?'}, ${Math.round((Date.now() - started) / 60000)} min`);
    process.exitCode = code === 0 && audit.status === 0 ? 0 : 1;
});

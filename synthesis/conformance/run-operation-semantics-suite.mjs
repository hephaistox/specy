#!/usr/bin/env node
// Runs operation-semantics.conformance.json against synthesis' interpreter and reports, per case and per section,
// what passes and what fails, with the rules each failing case cites.
//
//   node conformance/run-operation-semantics-suite.mjs                       every case
//   node conformance/run-operation-semantics-suite.mjs --case 2.21 --case 4.  the cases whose id starts so
//   node conformance/run-operation-semantics-suite.mjs --built D3,D4         language changes the interpreter reads
//   node conformance/run-operation-semantics-suite.mjs --json report.json    also write the results as JSON
//   node conformance/run-operation-semantics-suite.mjs --verbose             every mismatch, not the first of a case
//   node conformance/run-operation-semantics-suite.mjs --suite other.json    another copy of the suite (its models' files from this folder)
//
// The interpreter under test is this repository's dist/ (or $SYNTHESIS, or --synthesis <dir>). A model the suite
// gives without its parsed form is parsed by the metamodels repository's parser (../metamodels, or $SPECY_METAMODELS),
// which also gives the acceptance-test exporter. Everything that depends on the shape of synthesis' interpreter API is
// in ADAPTER below; the rest reads only the suite and the generation contract.
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { givenGeneration, SUITE_CLOCK } from './operation-semantics-given.mjs';

// this folder (conformance/) and the repository above it, whose dist/ is the build under test by default
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const argv = process.argv.slice(2);
const opt = name => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
};
const many = name => argv.flatMap((a, i) => (a === name ? [argv[i + 1]] : []));
const synthesisDir = resolve(opt('--synthesis') ?? process.env.SYNTHESIS ?? root);
const metamodels = resolve(process.env.SPECY_METAMODELS ?? join(root, '../metamodels'));
const parserCli = join(metamodels, 'src/langium/specy-domain/out/cli/index.js');
const only = many('--case');
const verbose = argv.includes('--verbose');
const jsonOut = opt('--json');
let built = new Set((opt('--built') ?? '').split(',').filter(Boolean));

const suite = JSON.parse(readFileSync(resolve(opt('--suite') ?? join(here, 'operation-semantics.conformance.json')), 'utf8'));
const work = mkdtempSync(join(tmpdir(), 'opsem-run-'));

// ---------------------------------------------------------------------------
// Models in parsed form
// ---------------------------------------------------------------------------

const parsedModels = new Map();
function parsedModel(name) {
    if (parsedModels.has(name)) return parsedModels.get(name);
    const m = suite.models[name];
    let parsed;
    if (m.parsed) parsed = m.parsed;
    else {
        const file = m.file ? join(here, m.file) : join(work, `${name}.domain`);
        if (!m.file) writeFileSync(file, m.dsl);
        try {
            parsed = JSON.parse(execFileSync('node', [parserCli, 'parse', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }));
        } catch (e) {
            parsed = { error: String(e.stderr ?? e.message).split('\n').slice(0, 3).join(' | ') };
        }
    }
    parsedModels.set(name, parsed);
    return parsed;
}

// ---------------------------------------------------------------------------
// ADAPTER: the part that depends on synthesis' interpreter API
// ---------------------------------------------------------------------------
//
// Each action of the suite calls one function of the API. A function the build does not export makes the action
// unsupported, and the case is reported as such rather than failed. The calls below are written for a
// functional API, generation in, generation out, and are adjusted to what synthesis reports:
//
//   applyCommand(model, generation, { command, arguments, operation?, from?, at? }, env)
//       -> { generation, offers?, error? }         error: a refusal of the action itself, { code }
//   next / runUntilQuiet / runUntil / runUntilNothingDue(model, generation, { until? }, env)
//       -> { generation, messages? }
//   inject(model, generation, { event, context?, payload, at? }, env), applyEdit(model, generation, patch, env)
//   evaluate(model, generation, { operation, arguments }, env) -> { value }
//   agenda(model, generation, env) -> items       evaluateChecks(model, generation, env) -> { checks, undecided }
//   report(model, env) -> elements                 replay / checkProbes(model, generation, env) -> { messages }
//   undo(model, generation, env), fork(model, generation, { step }, env) -> { generation }
//   readView(model, generation, ref, env) -> individual | null         offers(model, generation, env) -> offers
//   acceptanceTests(generation, { model, from?, to?, sequence?, wholeState? }) -> { document?, problems }   (R12.10;
//       metamodels' out/formats/acceptance/export.js)
//   runAcceptance(model, document, env) -> { results: [{ test, step?, passed, member?, expected?, actual? }] }
//
// env carries the clock, the folder of the generation (for stub files) and the built language changes.

class Unsupported extends Error {}
let api = {};
let apiSource = '';
const need = name => {
    if (typeof api[name] !== 'function') throw new Unsupported(name);
    return api[name];
};
const env = ctx => ({ clock: ctx.clock, dir: ctx.dir, built: [...built] });
const takeResult = (ctx, r) => {
    if (r?.generation) {
        ctx.generation = r.generation;
        // the checks are of a state: a new generation makes them stale
        ctx.checks = undefined;
    }
    if (r?.clock) ctx.clock = r.clock;
    for (const m of r?.messages ?? []) ctx.messages.push(m);
    if (r?.error) ctx.error = r.error;
    return r;
};

const ADAPTER = {
    invoke(ctx, a) {
        if (a.at) ADAPTER.runUntil(ctx, a.at);
        const invocation = { command: a.command, arguments: a.arguments ?? {}, operation: a.operation, from: a.from ? keyRef(a.from) : undefined, at: ctx.clock };
        // `answers`: the texts a model wrote for the prompt stubs of this step (R11.1), by stub name: one text for every
        // call, or a list read in the order the stub is asked, an answer asked again included
        const given = a.answers ? Object.fromEntries(Object.entries(a.answers).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v])) : undefined;
        const answer = request => {
            const v = given[request.stub.operation];
            return Array.isArray(v) ? (v.length ? v.shift() : null) : (v ?? null);
        };
        const r = takeResult(ctx, given ? need('applyCommandAnswered')(ctx.model, ctx.generation, invocation, env(ctx), answer) : need('applyCommand')(ctx.model, ctx.generation, invocation, env(ctx)));
        const last = ctx.generation.log?.at(-1);
        if (last && r?.offers) ctx.offers.set(last.step, r.offers);
    },
    next: ctx => takeResult(ctx, need('next')(ctx.model, ctx.generation, {}, env(ctx))),
    runUntilQuiet: ctx => takeResult(ctx, need('runUntilQuiet')(ctx.model, ctx.generation, {}, env(ctx))),
    runUntil(ctx, until) {
        takeResult(ctx, need('runUntil')(ctx.model, ctx.generation, { until }, env(ctx)));
        ctx.clock = until;
    },
    runUntilNothingDue: ctx => takeResult(ctx, need('runUntilNothingDue')(ctx.model, ctx.generation, {}, env(ctx))),
    inject: (ctx, a) => takeResult(ctx, need('inject')(ctx.model, ctx.generation, { event: a.event, context: a.context, payload: a.payload, at: a.at }, env(ctx))),
    edit: (ctx, a) => takeResult(ctx, need('applyEdit')(ctx.model, ctx.generation, { op: a.op, target: keyRef(a.target), path: a.path, value: a.value, at: ctx.clock }, env(ctx))),
    evaluate: (ctx, a) => need('evaluate')(ctx.model, ctx.generation, { operation: a.operation, arguments: a.arguments }, env(ctx)),
    // synthesis' rule evaluator (src/rules/checks.ts): evaluateChecks(generation, domain, { now }) -> { checks, unreadable };
    // a rule some instances cannot decide is an `unreadable` entry with its cause and its count of instances
    checks(ctx) {
        const r = need('evaluateChecks')(ctx.generation, ctx.model, { now: ctx.clock });
        ctx.checks = { checks: r.checks ?? [], undecided: (r.unreadable ?? []).filter(u => u.cause !== 'unreadable-rule').map(u => ({ rule: u.source?.name ?? u.rule, instances: u.instances, cause: u.cause })), unreadable: (r.unreadable ?? []).filter(u => u.cause === 'unreadable-rule') };
    },
    report(ctx) {
        // the generation goes along, for what the report says of its stub files (R11.9)
        ctx.report = need('report')(ctx.model, { ...env(ctx), generation: ctx.generation });
    },
    replay: ctx => takeResult(ctx, need('replay')(ctx.model, ctx.generation, env(ctx))),
    // an exact log run again from the instances before step 1 and compared with what it holds (R12.9)
    reexecute: ctx => takeResult(ctx, need('reexecute')(ctx.model, ctx.generation, env(ctx))),
    checkProbes: ctx => takeResult(ctx, need('checkProbes')(ctx.model, ctx.generation, env(ctx))),
    undo: ctx => takeResult(ctx, need('undo')(ctx.model, ctx.generation, env(ctx))),
    cursor(ctx, step) {
        ctx.cursor = step;
    },
    // what a card or a class lists (R2.17): synthesis' operationsOn(model, generation, ref) -> { operations }, a class
    // being a ref without an identity; each choice is read in the suite's vocabulary (conventions.actions)
    list(ctx, a) {
        const ref = typeof a.on === 'string' ? keyRef(a.on) : { $ref: a.on.entity, ...(a.on.context ? { $context: a.on.context } : {}) };
        const r = need('operationsOn')(ctx.model, ctx.generation, ref, env(ctx));
        return (Array.isArray(r) ? r : r?.operations ?? []).map(o => ({
            ...o,
            command: o.command ?? null,
            missing: (o.fields ?? []).filter(f => f.required && !f.filled).map(f => f.name),
            generated: (o.fields ?? []).filter(f => f.filled?.by === 'generated').map(f => f.name),
            class: o.report?.class ?? o.class ?? (o.outcome === 'not-executable' ? 'not executable' : 'executable'),
            codes: o.report?.codes ?? o.codes ?? [],
        }));
    },
    // a trial (R2.18): what applying would do; the generation must come out as it went in
    try(ctx, a) {
        const before = canon(ctx.generation);
        const r = need('tryCommand')(ctx.model, ctx.generation, { command: a.command, arguments: a.arguments ?? {}, operation: a.operation, from: a.from ? keyRef(a.from) : undefined, at: ctx.clock }, { ...env(ctx), cursor: ctx.cursor });
        if (canon(ctx.generation) !== before || (r?.generation && canon(r.generation) !== before)) throw new Mismatch('try', 'the generation unchanged', 'a changed generation', 'R2.18');
        return r;
    },
    // the generator's history of the model under an inline scenario (§13.3): it becomes the given state, its
    // steps given steps, so that `then.steps` lists only what later actions append
    generate(ctx, a) {
        const r = need('generate')(ctx.model, { scenario: a.scenario, seed: a.seed }, env(ctx));
        takeResult(ctx, r);
        ctx.givenSteps = ctx.generation.log?.length ?? 0;
    },
    // a run's exact steps exported as acceptance tests (R12.10)
    exportTests(ctx, a) {
        if (typeof exporter !== 'function') throw new Unsupported('acceptanceTests');
        const r = exporter(ctx.generation, { model: ctx.model, from: a?.from, to: a?.to, sequence: a?.sequence, wholeState: a?.wholeState });
        ctx.acceptance = r?.document;
        ctx.exportProblems = r?.problems ?? [];
    },
    // acceptance tests run by the interpreter: those exported, or the case's own, wrapped in a document (R12.10)
    runTests(ctx, a) {
        const document = a?.tests ? acceptanceDocument(ctx, a.tests) : ctx.acceptance;
        if (!document) throw new Mismatch('runTests', 'tests to run', undefined, 'nothing exported and none given');
        const r = need('runAcceptance')(ctx.model, document, env(ctx));
        ctx.testResults = r?.results ?? r;
    },
    agenda: ctx => need('agenda')(ctx.model, ctx.generation, env(ctx)),
    // the items a generator left undone (R1.6, D26), listed apart; and one of them run by the reader's choice
    leftUndone: ctx => need('leftUndone')(ctx.model, ctx.generation, env(ctx)),
    runLeftUndone(ctx, a) {
        const item = ADAPTER.leftUndone(ctx)[a.index];
        if (!item) throw new Mismatch(`runLeftUndone[${a.index}]`, 'an item left undone', undefined);
        takeResult(ctx, need('runLeftUndone')(ctx.model, ctx.generation, { item }, env(ctx)));
    },
    // the checks of the state after the actions, every rule evaluated (the suite's conventions, `checks`)
    currentChecks(ctx) {
        if (!ctx.checks) ADAPTER.checks(ctx);
        return ctx.checks;
    },
    readView: (ctx, ref) => need('readView')(ctx.model, ctx.generation, ref, env(ctx)),
    offers: ctx => need('offers')(ctx.model, ctx.generation, env(ctx)),
    fork(ctx) {
        const r = need('fork')(ctx.model, ctx.generation, { step: ctx.cursor }, env(ctx));
        ctx.parent = ctx.generation;
        ctx.generation = r.generation;
        // the slots the fork does not hold exactly as of its step (R12.7)
        ctx.forkNotKnown = r.notKnown;
        ctx.checks = undefined;
        ctx.cursor = undefined;
    },
};

// the exporter of acceptance tests, when synthesis does not give it (R12.10)
let exporter;
async function loadExporter() {
    if (typeof api.acceptanceTests === 'function') return (exporter = api.acceptanceTests);
    for (const name of ['export.js', 'index.js']) {
        const file = join(metamodels, 'src/langium/specy-domain/out/formats/acceptance', name);
        if (!existsSync(file)) continue;
        const mod = await import(pathToFileURL(file).href);
        if (typeof mod.acceptanceTests === 'function') return (exporter = mod.acceptanceTests);
    }
}
const modelDigest = model => createHash('sha256').update(canon(Object.fromEntries(Object.entries(model).filter(([k]) => k !== '$schema' && k !== 'parser')))).digest('hex');
const acceptanceDocument = (ctx, tests) => ({
    $schema: 'https://specy.ai/schemas/acceptance/1.json',
    name: ctx.caseId,
    model: { id: ctx.modelName, digest: modelDigest(ctx.model) },
    source: { generation: ctx.generation.name, from: 1, to: 1 },
    tests,
});

async function loadSynthesis() {
    const candidates = [opt('--api'), join(synthesisDir, 'dist/interpreter/index.js'), join(synthesisDir, 'dist/run/index.js'), join(synthesisDir, 'dist/index.js')].filter(Boolean);
    for (const file of candidates) {
        if (!existsSync(file)) continue;
        const mod = await import(pathToFileURL(file).href);
        const ns = mod.interpreter ?? mod.run ?? mod;
        if (typeof ns.applyCommand === 'function' || file === candidates.at(-1)) {
            api = ns;
            apiSource = file;
            if (!opt('--built') && Array.isArray(ns.BUILT_CHANGES)) built = new Set(ns.BUILT_CHANGES);
            return;
        }
    }
    apiSource = '(no synthesis dist found)';
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

const TOLERANCE = 5e-7;
class Mismatch extends Error {
    constructor(where, expected, actual, note) {
        super(`${where}: expected ${show(expected)}, got ${show(actual)}${note ? ` (${note})` : ''}`);
    }
}
const show = v => (v === undefined ? 'nothing' : JSON.stringify(v)?.slice(0, 240));
const isVar = v => typeof v === 'string' && /^\?[A-Za-z]\w*$/.test(v);
const canon = v => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x));

function parseKey(k) {
    const i = k.lastIndexOf(':');
    const head = k.slice(0, i);
    const idPart = k.slice(i + 1);
    const dot = head.lastIndexOf('.');
    return { context: dot >= 0 ? head.slice(0, dot) : undefined, entity: dot >= 0 ? head.slice(dot + 1) : head, id: idPart };
}
const keyRef = (k, b) => {
    const { context, entity, id } = parseKey(k);
    const v = isVar(id) ? b?.get(id) : /^\d+$/.test(id) ? Number(id) : id;
    return { $ref: entity, id: v, ...(context ? { $context: context } : {}) };
};
const refOf = a => (a && typeof a === 'object' ? { entity: a.$ref ?? a.$entity, id: a.id ?? a.$id, context: a.$context } : undefined);

function bindOrCompare(name, actual, b, where) {
    if (actual === undefined || actual === null) throw new Mismatch(where, name, actual, 'a variable needs a value');
    if (!b.has(name)) b.set(name, actual);
    else if (canon(b.get(name)) !== canon(actual) && String(b.get(name)) !== String(actual)) throw new Mismatch(where, `${name} = ${show(b.get(name))}`, actual);
}

function matchKey(expectedKey, actual, b, where) {
    const e = parseKey(expectedKey);
    const a = refOf(actual);
    if (!a) throw new Mismatch(where, expectedKey, actual);
    if (a.entity !== e.entity) throw new Mismatch(where, expectedKey, actual, 'entity');
    if (e.context && a.context && a.context !== e.context) throw new Mismatch(where, expectedKey, actual, 'context');
    if (isVar(e.id)) bindOrCompare(e.id, a.id, b, where);
    else if (String(a.id) !== e.id) throw new Mismatch(where, expectedKey, actual, 'identity');
}

const isKey = v => typeof v === 'string' && /^[A-Z][\w.]*:\S+$/.test(v);

function matchValue(e, a, b, where, exact = false) {
    if (isVar(e)) return bindOrCompare(e, a, b, where);
    // an instance written as its key (`Payment:?Y`) matches the reference the interpreter gives
    if (isKey(e) && a && typeof a === 'object') return matchKey(e, a, b, where);
    if (e === null) {
        if (a !== null && a !== undefined) throw new Mismatch(where, null, a);
        return;
    }
    if (typeof e === 'number') {
        if (typeof a !== 'number' || (exact ? a !== e : Math.abs(a - e) >= TOLERANCE)) throw new Mismatch(where, e, a);
        return;
    }
    if (typeof e !== 'object') {
        if (a !== e) throw new Mismatch(where, e, a);
        return;
    }
    if (Array.isArray(e)) {
        if (!Array.isArray(a) || a.length !== e.length) throw new Mismatch(where, e, a, 'list');
        e.forEach((x, i) => matchValue(x, a[i], b, `${where}[${i}]`, exact));
        return;
    }
    if (a === null || typeof a !== 'object') throw new Mismatch(where, e, a);
    // an instant or a date relative to the step's clock: offsets compare by their length (R12.10)
    for (const p of ['$now', '$today']) if (p in e) {
        if (!(p in a) || offsetMs(e[p]) !== offsetMs(a[p])) throw new Mismatch(where, e, a, 'offset');
        return;
    }
    if ('$ref' in e) {
        const ar = refOf(a);
        if (!ar || ar.entity !== e.$ref) throw new Mismatch(where, e, a, 'reference');
        matchValue(e.id, ar.id, b, `${where}.id`);
        return;
    }
    for (const [k, v] of Object.entries(e)) matchValue(v, a[k], b, `${where}.${k}`, exact);
}

const UNIT_MS = { ms: 1, s: 1e3, min: 6e4, h: 36e5, d: 864e5, w: 6048e5 };
const offsetMs = o => {
    const m = /^([+-])(\d+)(ms|s|min|h|d|w)$/.exec(String(o));
    return m ? (m[1] === '-' ? -1 : 1) * Number(m[2]) * UNIT_MS[m[3]] : NaN;
};

/** Expected items, each matched by an actual one, in any order; with `exact`, nothing else. */
function matchSet(es, as, b, where, matchOne, exact) {
    const left = [...(as ?? [])];
    for (const [i, e] of es.entries()) {
        const j = left.findIndex(a => tryMatch(() => matchOne(e, a, new Map(b))));
        if (j < 0) throw new Mismatch(`${where}[${i}]`, e, as, 'no element matches');
        matchOne(e, left[j], b);
        left.splice(j, 1);
    }
    if (exact && left.length) throw new Mismatch(where, es, as, `${left.length} more than expected`);
}
function tryMatch(f) {
    try {
        f();
        return true;
    } catch (e) {
        if (e instanceof Mismatch) return false;
        throw e;
    }
}

const transitionsOf = s => s.transitions ?? (s.transition ? [s.transition] : []);
const eventName = (ctx, step, idOrName) => ctx.generation.log?.find(s => s.step === step)?.events?.find(ev => ev.id === idOrName)?.name ?? idOrName;

function matchStep(ctx, es, as, b, where) {
    if (!as) throw new Mismatch(where, es, undefined, 'no such step');
    for (const [k, v] of Object.entries(es)) {
        const w = `${where}.${k}`;
        switch (k) {
            case 'about':
                matchKey(v, as.about, b, w);
                break;
            case 'command':
                matchValue({ name: v.name }, as.command, b, w);
                if (v.arguments) matchValue(v.arguments, as.command?.arguments, b, `${w}.arguments`);
                break;
            case 'causedBy':
                if (as.causedBy?.step !== v.step) throw new Mismatch(w, v, as.causedBy);
                if (v.event && eventName(ctx, v.step, as.causedBy.event) !== v.event) throw new Mismatch(`${w}.event`, v.event, as.causedBy.event);
                break;
            case 'rejection':
                for (const [rk, rv] of Object.entries(v)) {
                    if (rk === 'reasonMentions') for (const word of rv) { if (!String(as.rejection?.reason ?? '').toLowerCase().includes(word.toLowerCase())) throw new Mismatch(`${w}.reason`, `mentions ${word}`, as.rejection?.reason); }
                    // the contract lets a tool qualify the invariant with its class (Order.orderTotalPositive)
                    else if (rk === 'invariant') { if (!sameRuleName(rv, as.rejection?.invariant)) throw new Mismatch(`${w}.invariant`, rv, as.rejection?.invariant); }
                    // a rejection not marked unknown leaves `unknown` out or writes false
                    else if (rk === 'unknown' && rv === false) { if (as.rejection?.unknown === true) throw new Mismatch(`${w}.unknown`, 'not unknown', true); }
                    else matchValue(rv, as.rejection?.[rk], b, `${w}.${rk}`);
                }
                break;
            case 'offers':
                matchValue(v, ctx.offers.get(as.step) ?? (() => { throw new Unsupported('offers of a refusal'); })(), b, w);
                break;
            case 'transitions':
                if (transitionsOf(as).length !== v.length) throw new Mismatch(w, v, transitionsOf(as));
                v.forEach((t, i) => {
                    const at = transitionsOf(as)[i];
                    matchValue({ machine: t.machine, from: t.from, to: t.to }, at, b, `${w}[${i}]`);
                    if (t.about) matchKey(t.about, at.about, b, `${w}[${i}].about`);
                });
                break;
            case 'created':
                if ((as.created ?? []).length !== v.length) throw new Mismatch(w, v, as.created);
                v.forEach((key, i) => matchKey(key, as.created[i], b, `${w}[${i}]`));
                break;
            case 'changes':
                matchSet(v, as.changes, b, w, (ec, ac, bb) => {
                    matchKey(ec.target, ac.target, bb, 'target');
                    if (ac.path !== ec.path) throw new Mismatch('path', ec.path, ac.path);
                    for (const f of ['from', 'to', 'by']) if (f in ec) matchValue(ec[f], ac[f], bb, f);
                }, false);
                break;
            case 'defects':
                matchSet(v, as.defects, b, w, (ed, ad) => { if (ed.code !== ad.code) throw new Mismatch('code', ed.code, ad.code); }, true);
                break;
            case 'alerts':
                matchSet(v, as.alerts, b, w, (ea, aa, bb) => {
                    if (!sameRuleName(ea.invariant, aa.invariant)) throw new Mismatch('invariant', ea.invariant, aa.invariant);
                    if (ea.about) matchKey(ea.about, aa.about, bb, 'about');
                }, true);
                break;
            case 'events':
            case 'calls':
                matchValue(v, as[k] ?? [], b, w);
                break;
            // the read set (R12.10): instances by key and whole classes, as a set, exact
            case 'reads':
                if (!Array.isArray(as.reads)) throw new Mismatch(w, v, as.reads, 'no read set recorded');
                matchSet(v, as.reads, b, w, (er, ar, bb) => (typeof er === 'string' ? matchKey(er, ar, bb, 'reads') : matchValue(er, ar, bb, 'reads')), true);
                break;
            default:
                matchValue(v, as[k], b, w);
        }
    }
}

const sameRuleName = (e, a) => typeof a === 'string' && (a === e || a.endsWith(`.${e}`) || e.endsWith(`.${a}`));
function matchCheck(ec, ac, b) {
    matchKey(ec.about, ac.about, b, 'about');
    if (ec.path !== undefined && ac.path !== ec.path) throw new Mismatch('path', ec.path, ac.path);
    if (ec.source) {
        if (ac.source?.kind !== ec.source.kind) throw new Mismatch('source.kind', ec.source.kind, ac.source?.kind);
        if (ec.source.name && !sameRuleName(ec.source.name, ac.source?.name)) throw new Mismatch('source.name', ec.source.name, ac.source?.name);
    }
    for (const f of ['holds', 'enforcement']) if (f in ec) matchValue(ec[f], ac[f], b, f);
}

function findInstances(individuals, entity, context) {
    const out = [];
    const walk = list => {
        for (const ind of list ?? []) {
            if (ind.$entity === entity && (!context || !ind.$context || ind.$context === context)) out.push(ind);
            for (const v of Object.values(ind)) if (Array.isArray(v) && v.some(x => x && typeof x === 'object' && '$entity' in x)) walk(v);
        }
    };
    walk(individuals);
    return out;
}

function matchState(ctx, items, b, where) {
    items.forEach((it, i) => {
        const w = `${where}[${i}]`;
        if (it.count) {
            const n = findInstances(ctx.generation.individuals, it.count.entity, it.count.context).length;
            if (n !== it.count.is) throw new Mismatch(`${w}.count ${it.count.entity}`, it.count.is, n);
            return;
        }
        const { entity, context, id } = parseKey(it.instance);
        if (it.view) {
            const ind = ADAPTER.readView(ctx, keyRef(it.instance, b));
            matchValue(it.slots, ind, b, `${w} ${it.instance}`, it.exact);
            return;
        }
        let candidates = findInstances(ctx.generation.individuals, entity, context);
        if (isVar(id) && b.has(id)) candidates = candidates.filter(c => String(c.$id) === String(b.get(id)));
        else if (!isVar(id)) candidates = candidates.filter(c => String(c.$id) === id);
        const ok = candidates.find(c => tryMatch(() => matchValue(it.slots, c, new Map(b), 'slots', it.exact)));
        if (!ok) throw new Mismatch(`${w} ${it.instance}`, it.slots, candidates.length === 1 ? candidates[0] : `${candidates.length} candidates`);
        if (isVar(id)) bindOrCompare(id, ok.$id, b, w);
        matchValue(it.slots, ok, b, `${w} ${it.instance}`, it.exact);
    });
}

function matchAgendaItem(e, a, b) {
    for (const [k, v] of Object.entries(e)) {
        if (k === 'about') matchKey(v, a.about, b, 'about');
        else if (k === 'causedBy') {
            if (a.causedBy?.step !== v.step) throw new Mismatch('causedBy', v, a.causedBy);
        } else matchValue(v, a[k], b, k);
    }
}

function matchThen(ctx, t, b, where) {
    const unchecked = [];
    const guard = (part, f) => {
        try {
            f();
        } catch (e) {
            if (e instanceof Unsupported) unchecked.push(`${part} (${e.message})`);
            else throw e;
        }
    };
    if (t.steps) {
        const appended = (ctx.generation.log ?? []).slice(ctx.givenSteps);
        if (appended.length !== t.steps.length) throw new Mismatch(`${where}.steps`, `${t.steps.length} steps`, `${appended.length} steps: ${appended.map(s => `${s.step} ${s.kind} ${s.outcome ?? ''} ${s.command?.name ?? s.events?.[0]?.name ?? ''}`.trim()).join('; ')}`);
        t.steps.forEach((es, i) => guard(`steps[${i}].offers`, () => matchStep(ctx, es, appended.find(s => s.step === es.step), b, `${where}.steps[${i}] (step ${es.step})`)));
    }
    if (t.state) matchState(ctx, t.state, b, `${where}.state`);
    if (t.agenda) guard('agenda', () => {
        const items = ADAPTER.agenda(ctx);
        if (items.length !== t.agenda.length) throw new Mismatch(`${where}.agenda`, t.agenda, items, 'length');
        t.agenda.forEach((e, i) => matchAgendaItem(e, items[i], b));
    });
    if (t.leftUndone) guard('leftUndone', () => {
        const items = ADAPTER.leftUndone(ctx);
        if (items.length !== t.leftUndone.length) throw new Mismatch(`${where}.leftUndone`, t.leftUndone, items, 'length');
        t.leftUndone.forEach((e, i) => matchAgendaItem(e, items[i], b));
    });
    if (t.checks || t.absentChecks || t.undecided || t.notUndecided) guard('checks', () => {
        const r = ADAPTER.currentChecks(ctx);
        if (t.checks) matchSet(t.checks, r.checks, b, `${where}.checks`, matchCheck, false);
        for (const [i, ac] of (t.absentChecks ?? []).entries()) if ((r.checks ?? []).some(x => tryMatch(() => matchCheck(ac, x, new Map(b))))) throw new Mismatch(`${where}.absentChecks[${i}]`, 'no such check', ac);
        if (t.undecided) matchSet(t.undecided, r.undecided, b, `${where}.undecided`, (e, a) => { if (!sameRuleName(e.rule, a.rule) || a.instances !== e.instances) throw new Mismatch('undecided', e, a); }, false);
        for (const rule of t.notUndecided ?? []) {
            const hit = (r.undecided ?? []).find(u => sameRuleName(rule, u.rule));
            if (hit) throw new Mismatch(`${where}.notUndecided`, `${rule} decided`, hit);
        }
    });
    if (t.report || t.absentReport) guard('report', () => {
        const elements = ctx.report ?? (ctx.report = ADAPTER.report?.(ctx) ?? []);
        for (const e of t.report ?? []) {
            if (e.until && built.has(e.until)) continue;
            const a = elements.find(x => x.element === e.element);
            if (!a) throw new Mismatch(`${where}.report ${e.element}`, e, undefined, 'not in the report');
            if (e.class && a.class !== e.class) throw new Mismatch(`${where}.report ${e.element}.class`, e.class, a.class);
            if (canon([...new Set(e.codes)].sort()) !== canon([...new Set(a.codes ?? [])].sort())) throw new Mismatch(`${where}.report ${e.element}.codes`, e.codes, a.codes);
            if (e.missing) {
                const said = (a.missing ?? []).map(m => (typeof m === 'string' ? m : m.code));
                for (const code of e.missing) if (!said.includes(code)) throw new Mismatch(`${where}.report ${e.element}.missing`, e.missing, a.missing);
            }
        }
        for (const element of t.absentReport ?? []) {
            const a = elements.find(x => x.element === element);
            if (a) throw new Mismatch(`${where}.absentReport ${element}`, 'not in the report', a);
        }
        for (const kind of t.reportComplete ?? []) {
            const prefix = kind === 'reactions' ? 'reaction ' : undefined;
            const ofKind = elements.filter(x => (prefix ? x.element.startsWith(prefix) : /^[A-Z]\w*\.("|[a-z])/.test(x.element)));
            const missing = ofKind.filter(x => !(t.report ?? []).some(e => e.element === x.element));
            if (missing.length) throw new Mismatch(`${where}.reportComplete ${kind}`, 'no other element', missing.map(x => x.element));
        }
    });
    if (t.messages) matchSet(t.messages, ctx.messages, b, `${where}.messages`, (e, a) => matchValue(e, a, b, 'message'), true);
    for (const [i, pattern] of (t.logIncludes ?? []).entries()) {
        const log = ctx.generation.log ?? [];
        if (!log.some(s => tryMatch(() => matchStep(ctx, pattern, s, new Map(b), 'logIncludes')))) throw new Mismatch(`${where}.logIncludes[${i}]`, pattern, `${log.length} steps, none matching`);
    }
    for (const [i, o] of (t.logOrder ?? []).entries()) {
        const log = ctx.generation.log ?? [];
        const matches = p => s => tryMatch(() => matchStep(ctx, p, s, new Map(b), 'logOrder'));
        const afters = log.filter(matches(o.after));
        if (!afters.length) throw new Mismatch(`${where}.logOrder[${i}]`, `some step matching ${JSON.stringify(o.after)}`, 'none');
        for (const a of afters) {
            const ok = log.some(s => s.step < a.step && matches(o.before)(s) && (!o.sameCause || canon(s.causedBy) === canon(a.causedBy)) && (!o.sameInstant || s.at === a.at));
            if (!ok) throw new Mismatch(`${where}.logOrder[${i}]`, `a step matching ${JSON.stringify(o.before)} before step ${a.step}`, `none${o.sameCause ? ' with the same cause' : ''}${o.sameInstant ? ' at the same instant' : ''}`);
        }
    }
    for (const group of t.distinct ?? []) {
        const values = group.map(v => (b.has(v) ? canon(b.get(v)) : undefined));
        if (values.includes(undefined)) throw new Mismatch(`${where}.distinct`, group, 'an unbound variable');
        if (new Set(values).size !== values.length) throw new Mismatch(`${where}.distinct`, `${group.join(', ')} all different`, group.map(v => b.get(v)));
    }
    if (t.acceptance === null) {
        if (ctx.acceptance) throw new Mismatch(`${where}.acceptance`, 'no document', `${ctx.acceptance.tests?.length ?? 0} tests`);
    } else if (t.acceptance) matchAcceptance(ctx.acceptance, t.acceptance, b, `${where}.acceptance`);
    if (t.exportProblems) matchSet(t.exportProblems, ctx.exportProblems ?? [], b, `${where}.exportProblems`, (e, a, bb) => matchValue(e, a, bb, 'problem'), false);
    if (t.testResults) {
        const rs = ctx.testResults;
        if (!Array.isArray(rs) || rs.length !== t.testResults.length) throw new Mismatch(`${where}.testResults`, t.testResults, rs, 'one result per test');
        t.testResults.forEach((e, i) => matchValue(e, rs[i], b, `${where}.testResults[${i}]`));
    }
    if ('error' in t) matchValue(t.error, ctx.error, b, `${where}.error`);
    if (t.clock) matchValue(t.clock, ctx.clock, b, `${where}.clock`);
    if (t.stubs) matchSet(t.stubs, ctx.generation.stubs, b, `${where}.stubs`, (e, a) => matchValue(e, a, b, 'stub'), false);
    if (t.offers) guard('offers', () => matchValue(t.offers, ADAPTER.offers(ctx), b, `${where}.offers`));
    if (t.parent) {
        const n = ctx.parent?.log?.length ?? 0;
        if (n !== t.parent.steps) throw new Mismatch(`${where}.parent.steps`, t.parent.steps, n);
    }
    if (t.fork) {
        if (!ctx.parent) throw new Mismatch(`${where}.fork`, t.fork, undefined, 'no fork was made');
        matchValue(t.fork.parent.step, ctx.generation.parent?.step, b, `${where}.fork.parent.step`);
        const log = ctx.generation.log ?? [];
        if (log.length !== t.fork.steps.length) throw new Mismatch(`${where}.fork.steps`, `${t.fork.steps.length} steps`, `${log.length} steps`);
        t.fork.steps.forEach((es, i) => matchStep(ctx, es, log[i], b, `${where}.fork.steps[${i}]`));
        if (t.fork.notKnown) {
            if (!Array.isArray(ctx.forkNotKnown)) throw new Unsupported('fork.notKnown');
            matchNotKnown(t.fork.notKnown, ctx.forkNotKnown, b, `${where}.fork.notKnown`);
        }
    }
    return unchecked;
}

// The slots named as not known (R12.7): `includes` must be among them, `excludes` must not
function matchNotKnown(e, listed, b, where) {
    const has = x => (listed ?? []).some(y => y.path === x.path && tryMatch(() => matchKey(x.target, y.target, new Map(b), 'notKnown')));
    for (const x of e.includes ?? []) if (!has(x)) throw new Mismatch(where, `${x.target} ${x.path} not known`, listed);
    for (const x of e.excludes ?? []) if (has(x)) throw new Mismatch(where, `${x.target} ${x.path} known`, listed);
}

// An exported acceptance document (R12.10). `tests` is exact and in order; a test's `given.instances` lists the
// keys of its individuals, exact, and `given.state` their slots as `then.state` does; `answers` is a subset; each
// step's `when` is checked as written, and its `then` with the lists the format closes matched closed, as sets.
const CLOSED_LISTS = ['transitions', 'created', 'removed', 'changes', 'events', 'calls', 'defects', 'alerts'];
function matchAcceptance(doc, e, b, where) {
    if (!doc || typeof doc !== 'object') throw new Mismatch(where, 'an exported document', doc);
    if (e.stubs) matchSet(e.stubs, doc.stubs ?? [], b, `${where}.stubs`, (x, y, bb) => matchValue(x, y, bb, 'stub'), true);
    if (e.tests) {
        const ts = doc.tests ?? [];
        const said = ts.map(t => (t.steps ?? []).map(st => `${st.step ?? '?'} ${st.when?.command ?? st.when?.event ?? ''}`).join(' + ')).join('; ');
        if (ts.length !== e.tests.length) throw new Mismatch(`${where}.tests`, `${e.tests.length} tests`, `${ts.length} tests: ${said}`);
        e.tests.forEach((et, i) => matchTest(et, ts[i], b, `${where}.tests[${i}]`));
    }
}
function matchTest(et, at, b, where) {
    const given = at?.given ?? {};
    for (const [k, v] of Object.entries(et.given ?? {})) {
        const w = `${where}.given.${k}`;
        if (k === 'instances') matchSet(v, given.individuals ?? [], b, w, (key, ind, bb) => matchKey(key, { $ref: ind.$entity, id: ind.$id, $context: ind.$context }, bb, 'instance'), true);
        else if (k === 'state') matchState({ generation: { individuals: given.individuals ?? [] } }, v, b, w);
        else if (k === 'notKnown' && v && !Array.isArray(v)) matchNotKnown(v, given.notKnown, b, w);
        else if (k === 'answers') matchSet(v, given.answers ?? [], b, w, (x, y, bb) => matchValue(x, y, bb, 'answer'), false);
        else matchValue(v, given[k], b, w);
    }
    if (et.steps) {
        const steps = at?.steps ?? [];
        if (steps.length !== et.steps.length) throw new Mismatch(`${where}.steps`, `${et.steps.length} steps`, `${steps.length} steps`);
        et.steps.forEach((es, i) => matchTestStep(es, steps[i], b, `${where}.steps[${i}]`));
    }
}
function matchTestStep(es, as, b, where) {
    if ('step' in es) matchValue(es.step, as?.step, b, `${where}.step`);
    if (es.when) matchValue(es.when, as?.when, b, `${where}.when`);
    if (es.then) matchTestThen(es.then, as?.then, b, `${where}.then`);
}
function matchTestThen(e, a, b, where) {
    if (!a || typeof a !== 'object') throw new Mismatch(where, e, a);
    for (const [k, v] of Object.entries(e)) {
        const w = `${where}.${k}`;
        if (v === null) {
            // absent; a list left out of a then is empty, so an empty one is absent too
            if (a[k] !== undefined && a[k] !== null && !(Array.isArray(a[k]) && a[k].length === 0)) throw new Mismatch(w, null, a[k]);
        } else if (CLOSED_LISTS.includes(k)) matchSet(v, a[k] ?? [], b, w, (x, y, bb) => matchValue(x, y, bb, k), true);
        else if (k === 'causes') {
            const cs = a.causes ?? [];
            if (cs.length !== v.length) throw new Mismatch(w, `${v.length} steps caused`, cs.map(c => c.when?.command ?? c.when?.event));
            v.forEach((c, i) => matchTestStep(c, cs[i], b, `${w}[${i}]`));
        } else matchValue(v, a[k], b, w);
    }
}

// ---------------------------------------------------------------------------
// Running a case
// ---------------------------------------------------------------------------

const substitute = (v, b, where) => {
    if (isVar(v)) {
        if (!b.has(v)) throw new Error(`${where}: ${v} is used before an expectation binds it`);
        return b.get(v);
    }
    if (Array.isArray(v)) return v.map((x, i) => substitute(x, b, `${where}[${i}]`));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, substitute(x, b, `${where}.${k}`)]));
    if (typeof v === 'string' && /:\?[A-Za-z]\w*$/.test(v)) {
        const name = v.slice(v.lastIndexOf(':') + 1);
        if (!b.has(name)) throw new Error(`${where}: ${name} is used before an expectation binds it`);
        return `${v.slice(0, v.lastIndexOf(':') + 1)}${b.get(name)}`;
    }
    return v;
};

function runOnce(c) {
    const model = parsedModel(c.model);
    if (model.error) throw new Error(`model ${c.model} does not parse: ${model.error}`);
    const generation = givenGeneration(c, suite.fixtures);
    const dir = join(work, generation.name);
    mkdirSync(dir, { recursive: true });
    for (const s of Object.values(c.given?.stubs ?? {})) {
        mkdirSync(dirname(join(dir, s.file)), { recursive: true });
        writeFileSync(join(dir, s.file), s.source);
    }
    // files next to the generation that it does not list, such as a model's stubs folder (R11.9)
    for (const [file, source] of Object.entries(c.given?.files ?? {})) {
        mkdirSync(dirname(join(dir, file)), { recursive: true });
        writeFileSync(join(dir, file), source);
    }
    const ctx = { caseId: c.id, modelName: c.model, acceptance: undefined, testResults: undefined, model, generation, clock: c.given?.clock ?? SUITE_CLOCK, dir, givenSteps: generation.log?.length ?? 0, messages: [], offers: new Map(), cursor: undefined, parent: undefined, error: undefined, checks: undefined, report: undefined };
    const b = new Map();
    const unchecked = [];
    for (const [i, raw] of c.when.entries()) {
        const [kind, args] = Object.entries(raw)[0];
        if (kind === 'expect') {
            unchecked.push(...matchThen(ctx, args, b, `when[${i}].expect`));
            continue;
        }
        // the inline expectations of list and try may bind variables, so they are not substituted
        const { expect: inline, ...rest } = args && typeof args === 'object' && !Array.isArray(args) ? args : { expect: undefined };
        const a = kind === 'list' || kind === 'try' ? { ...substitute(rest, b, `when[${i}].${kind}`), expect: inline } : substitute(args, b, `when[${i}].${kind}`);
        // a trial never forks (R2.18); any other action at a past cursor does (R12.4)
        if (ctx.cursor !== undefined && kind !== 'cursor' && kind !== 'try' && kind !== 'list') ADAPTER.fork(ctx);
        if (kind === 'list') {
            const entries = ADAPTER.list(ctx, a);
            if (!Array.isArray(entries) || entries.length !== a.expect.length) throw new Mismatch(`when[${i}].list ${JSON.stringify(a.on)}`, a.expect.map(x => x.operation), Array.isArray(entries) ? entries.map(x => x.operation) : entries, 'listing');
            a.expect.forEach((e, j) => matchValue(e, entries[j], b, `when[${i}].list[${j}] ${e.operation}`));
        } else if (kind === 'try') {
            const r = ADAPTER.try(ctx, a);
            const t = a.expect ?? {};
            if (t.step) matchStep(ctx, t.step, r?.step, b, `when[${i}].try.step`);
            if (t.agenda) {
                const items = r?.agenda ?? [];
                if (items.length !== t.agenda.length) throw new Mismatch(`when[${i}].try.agenda`, t.agenda, items, 'length');
                t.agenda.forEach((e, j) => matchAgendaItem(e, items[j], b));
            }
            if (t.offers) matchValue(t.offers, r?.offers, b, `when[${i}].try.offers`);
            if ('error' in t) matchValue(t.error, r?.error, b, `when[${i}].try.error`);
        } else if (kind === 'runUntil') ADAPTER.runUntil(ctx, a);
        else if (kind === 'cursor') ADAPTER.cursor(ctx, a);
        else if (kind === 'evaluate') {
            const r = ADAPTER.evaluate(ctx, a);
            matchValue(a.expect.returns, r?.value, b, `when[${i}].evaluate ${a.operation}${JSON.stringify(a.arguments)}`);
        } else if (ADAPTER[kind]) ADAPTER[kind](ctx, a);
        else throw new Error(`unknown action ${kind}`);
    }
    unchecked.push(...matchThen(ctx, c.then ?? {}, b, 'then'));
    return { ctx, unchecked };
}

function runCase(c) {
    const section = c.id.split('.')[0];
    const base = { id: c.id, section, title: c.title, rules: c.rules ?? [], codes: c.codes ?? [] };
    if (c.applies?.after && !built.has(c.applies.after)) return { ...base, result: 'not applicable', why: `holds after ${c.applies.after}` };
    if (c.applies?.until && built.has(c.applies.until)) return { ...base, result: 'not applicable', why: `holds until ${c.applies.until}` };
    try {
        const first = runOnce(c);
        const second = runOnce(c);
        if (canon(first.ctx.generation.log ?? []) !== canon(second.ctx.generation.log ?? [])) return { ...base, result: 'fail', mismatch: 'R1.9: two runs from the same given state appended different logs', rules: [...base.rules, 'R1.9'] };
        return { ...base, result: 'pass', ...(first.unchecked.length ? { unchecked: [...new Set(first.unchecked)] } : {}) };
    } catch (e) {
        if (e instanceof Unsupported) return { ...base, result: 'unsupported', why: `this build has no ${e.message}` };
        if (e instanceof Mismatch) return { ...base, result: 'fail', mismatch: e.message };
        return { ...base, result: 'error', mismatch: String(e?.stack ?? e).split('\n').slice(0, 3).join(' | ') };
    }
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

await loadSynthesis();
await loadExporter();
const selected = suite.cases.filter(c => !only.length || only.some(p => c.id.startsWith(p)));
const results = selected.map(runCase);
rmSync(work, { recursive: true, force: true });

const bySection = {};
for (const r of results) {
    const s = (bySection[r.section] ??= { pass: 0, fail: 0, error: 0, unsupported: 0, 'not applicable': 0 });
    s[r.result] += 1;
}
const exported = Object.keys(api).filter(k => typeof api[k] === 'function' && Object.keys(ADAPTER).concat(['applyCommand', 'applyCommandAnswered', 'applyEdit', 'evaluateChecks', 'readView', 'acceptanceTests', 'runAcceptance']).includes(k));
console.log(`synthesis: ${apiSource}; interpreter functions found: ${exported.join(', ') || 'none'}; built changes: ${[...built].join(', ') || 'none'}${exporter && typeof api.acceptanceTests !== 'function' ? '; acceptance exporter from metamodels' : ''}`);
console.log('section  pass  fail  error  unsupported  n/a');
for (const [s, n] of Object.entries(bySection).sort((a, b) => Number(a[0]) - Number(b[0]))) console.log(`§${s.padEnd(7)} ${String(n.pass).padStart(4)} ${String(n.fail).padStart(5)} ${String(n.error).padStart(6)} ${String(n.unsupported).padStart(12)} ${String(n['not applicable']).padStart(4)}`);
const total = k => results.filter(r => r.result === k).length;
console.log(`all      ${String(total('pass')).padStart(4)} ${String(total('fail')).padStart(5)} ${String(total('error')).padStart(6)} ${String(total('unsupported')).padStart(12)} ${String(total('not applicable')).padStart(4)}   (${results.length} cases)`);
for (const r of results.filter(r => r.result === 'fail' || r.result === 'error')) {
    console.log(`\n${r.result.toUpperCase()} ${r.id}: ${r.title}\n  rules ${r.rules.join(', ') || '—'}${r.codes.length ? `; codes ${r.codes.join(', ')}` : ''}\n  ${r.mismatch}`);
}
if (verbose) for (const r of results.filter(r => r.unchecked || r.result === 'unsupported')) console.log(`\n${r.result} ${r.id}: ${r.why ?? `not checked: ${r.unchecked.join('; ')}`}`);
if (jsonOut) writeFileSync(resolve(jsonOut), `${JSON.stringify({ synthesis: apiSource, built: [...built], bySection, results }, null, 2)}\n`);
process.exit(total('fail') + total('error') > 0 ? 1 : 0);

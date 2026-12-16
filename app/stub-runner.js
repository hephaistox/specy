/* Specy Navigator: the stub runner (OPERATION_SEMANTICS.md §11, R11.5; MODEL_TO_INSTANCES.md phase 8).

   Written stubs are code an agent or a person wrote for what the model does not express, one file per stub in
   `<model stem>.stubs/` next to the model. The page never evaluates them itself: each runs in a fresh Web Worker
   built from a blob, in which, before the stub's code runs, the network (fetch, XMLHttpRequest, WebSocket,
   EventSource), storage (indexedDB, caches), timers, other workers, messaging and importScripts are removed, and
   `Date` and `Math.random` throw the contract error. The clock, the random source and a read-only view of the state
   reach it as data (JSON, frozen); a run past the time budget is terminated, the step refused as `stub-error`.

   synthy's interpreter is synchronous: it calls a `StubHost` (`RunEnv.stubs`) and, inside the call, the stub reads
   `ctx.random` and `ctx.state`. A Worker cannot be called synchronously from the page, so the host suspends and
   resumes: a call it has no outcome for throws a `StubSuspend`, the page runs the stub in a Worker with the answers it
   has (each request the stub makes beyond them ends the run and is recorded), then runs the interpreter's action
   again from the start; replaying the recorded requests against the real `ctx` gives the same answers (a stub
   call's random stream is its own, seeded by the recipe's seed, the step and the call's rank), until the stub
   finishes. Each run is a whole call in a fresh realm: a stub keeps nothing between calls.

   API (global `SpecyStubRunner`):
     stubsOf(files) → Map(operation → { operation, file, source, sha256 })   files: [{ name, path, source, sha256 }]
     host(stubs, { budgetMs, strip }) → { has, call, resolve }   a StubHost for synthy's RunEnv.stubs
     withStubs(host, fn) → Promise of fn's result                fn run again until no stub is left to answer
     StubSuspend                                                  what `call` throws while a stub has not answered
*/
(function (root) {
  "use strict";

  /* The Worker's code: one job per Worker. Everything a stub must not reach is removed before its code runs. */
  const HARNESS = `"use strict";
self.onmessage = function (event) {
  const post = self.postMessage.bind(self);
  const job = event.data;
  const answers = job.answers, requests = job.requests;
  let need = null;
  const scope = self;
  const gone = ["fetch", "XMLHttpRequest", "WebSocket", "WebSocketStream", "EventSource", "importScripts", "indexedDB", "caches",
    "setTimeout", "setInterval", "clearTimeout", "clearInterval", "queueMicrotask", "requestAnimationFrame", "cancelAnimationFrame",
    "Worker", "SharedWorker", "BroadcastChannel", "MessageChannel", "MessagePort", "postMessage", "close", "addEventListener",
    "removeEventListener", "dispatchEvent", "onmessage", "onerror", "navigator", "location", "Notification", "WebTransport",
    "FileReader", "FileReaderSync", "Request", "Response", "Headers", "Blob", "File", "URL", "crypto", "performance",
    "CacheStorage", "IDBFactory", "StorageManager", "reportError", "structuredClone", "atob", "btoa", "WebAssembly", "Atomics",
    "SharedArrayBuffer", "scheduler", "trustedTypes", "origin", "fonts"];
  for (const k of gone) {
    for (let o = scope; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) { try { delete o[k]; } catch (e) { /* not configurable */ } }
    try { if (k in scope) Object.defineProperty(scope, k, { value: undefined, configurable: false, writable: false }); } catch (e) { /* kept: checked below */ }
  }
  const stillThere = ["fetch", "XMLHttpRequest", "WebSocket", "importScripts", "setTimeout", "indexedDB"].filter(k => typeof scope[k] !== "undefined");
  const fail = what => { throw { __contract: what }; };
  Object.defineProperty(scope, "Date", { get() { fail("it reads Date: time comes from ctx.now and ctx.today only"); }, configurable: false });
  Math.random = function () { fail("it calls Math.random: randomness comes from ctx.random only"); };
  const freeze = o => { if (o && typeof o === "object") { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
  const clone = v => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
  let i = 0;
  const ask = (name, a) => {
    if (need) throw { __need: true };
    if (i < answers.length) {
      const q = requests[i];
      if (q.name === name && JSON.stringify(q.a) === JSON.stringify(a)) return clone(answers[i++]);
    }
    need = { at: i, name, a };
    throw { __need: true };
  };
  let outcome;
  try {
    if (stillThere.length) throw { __confine: stillThere.join(", ") };
    const args = freeze(clone(job.args));
    const data = job.data;
    const ctx = Object.freeze({
      now: data.now, today: data.today, step: data.step, command: freeze(clone(data.command)),
      random: Object.freeze({ next: () => ask("number", []), number: () => ask("number", []), int: (lo, hi) => ask("int", [lo, hi]), uuid: () => ask("uuid", []),
        pick: list => list[ask("int", [0, list.length - 1])] }),
      state: Object.freeze({ get: (entity, id) => freeze(ask("get", [entity, id])), all: entity => freeze(ask("all", [entity])),
        deref: ref => (ref && typeof ref === "object" ? freeze(ask("get", [ref.$context ? ref.$context + "." + ref.$ref : ref.$ref, ref.id])) : null) }),
      fail: (reason, errorEvent) => { throw { __fail: true, reason: String(reason), errorEvent: errorEvent === undefined ? undefined : String(errorEvent) }; },
    });
    const exportsOf = {};
    (0, eval)("(function (__exports) {\\n" + job.body + "\\n})")(exportsOf);
    if (typeof exportsOf.default !== "function") throw { __contract: "it exports no default function" };
    const r = exportsOf.default(args, ctx);
    if (r && typeof r.then === "function") throw { __contract: "it returns a promise: a stub is synchronous" };
    outcome = { ok: true, value: r === undefined ? null : JSON.parse(JSON.stringify(r)), void: r === undefined };
  } catch (x) {
    if (x && typeof x === "object" && x.__need) outcome = null;
    else if (x && typeof x === "object" && x.__confine) outcome = { ok: false, kind: "stub-error", reason: "cannot run: this browser keeps " + x.__confine + " reachable" };
    else if (x && typeof x === "object" && x.__fail) outcome = { ok: false, kind: "service-failure", reason: String(x.reason), errorEvent: x.errorEvent };
    else if (x && typeof x === "object" && x.__contract) outcome = { ok: false, kind: "stub-error", contract: String(x.__contract) };
    else if (x instanceof SyntaxError) outcome = { ok: false, kind: "stub-error", cannot: String(x.message) };
    else outcome = { ok: false, kind: "stub-error", failed: String(x && x.message !== undefined ? x.message : x) };
  }
  post(need ? { need } : { outcome });
};
self.postMessage({ ready: true });
`;
  let harnessUrl = null;
  const harness = () => harnessUrl || (harnessUrl = URL.createObjectURL(new Blob([HARNESS], { type: "text/javascript" })));

  class StubSuspend extends Error {
    constructor(detail) { super(`the stub of ${detail.operation} has not answered yet`); this.name = "StubSuspend"; this.detail = detail; this.__stubSuspend = true; }
  }

  /* A stub's source made runnable: types stripped (the host's stripper, when it has one), type imports gone, its
     default export a function of the module; anything else refused, as the Node host does. Text only: nothing runs. */
  function compile(source, strip) {
    let js = String(source);
    /* the stripper refuses what is not erasable (an enum, a namespace…): its words are the reason the stub cannot run */
    if (typeof strip === "function") {
      try {
        const out = strip(js);
        if (typeof out === "string") js = out;
        else if (out && typeof out.code === "string") js = out.code;
        else return { error: String((out && (out.error || out.reason || out.message)) || "its types could not be stripped") };
      } catch (e) { return { error: String(e && e.message !== undefined ? e.message : e) }; }
    }
    js = js.replace(/^\s*import\s+type\s[^;]*;?\s*$/gm, "").replace(/^\s*export\s+type\s[^;]*;?\s*$/gm, "");
    if (/^\s*import\s/m.test(js)) return { error: "it imports something other than types" };
    const body = js.replace(/^\s*export\s+default\s+/m, "__exports.default = ");
    if (/^\s*export\s/m.test(body)) return { error: "it exports something other than its default function" };
    return { body };
  }

  /* One run in a fresh Worker: { outcome } or { need } (a request beyond the answers given); the budget counts from
     the job's posting to its answer, the Worker's own start apart */
  function runOnce(body, file, args, data, requests, answers, budgetMs) {
    return new Promise(resolve => {
      let w;
      try { w = new Worker(harness()); } catch (e) { resolve({ outcome: { ok: false, kind: "stub-error", failed: `no Worker: ${e.message}` } }); return; }
      let timer = setTimeout(() => { w.terminate(); resolve({ outcome: { ok: false, kind: "stub-error", failed: "the stub runner did not start" } }); }, 10000);
      w.onerror = e => { clearTimeout(timer); w.terminate(); resolve({ outcome: { ok: false, kind: "stub-error", failed: String(e.message || "the Worker failed") } }); };
      w.onmessage = e => {
        if (e.data && e.data.ready) {
          clearTimeout(timer);
          timer = setTimeout(() => { w.terminate(); resolve({ outcome: { ok: false, kind: "stub-error", overrun: true } }); }, budgetMs);
          w.postMessage({ body, file, args, data, requests, answers });
          return;
        }
        clearTimeout(timer);
        w.terminate();
        resolve(e.data);
      };
    });
  }

  /* what a request reads, from the real context of the call (synchronous, inside synthy's call) */
  function answer(ctx, q) {
    const a = q.a || [];
    const plain = v => (v === undefined || v === null ? null : JSON.parse(JSON.stringify(v)));
    switch (q.name) {
      case "number": return ctx.random.number();
      case "int": return ctx.random.int(Number(a[0]), Number(a[1]));
      case "uuid": return ctx.random.uuid();
      case "get": return plain(ctx.state.get(String(a[0]), a[1]));
      case "all": return plain(ctx.state.all(String(a[0]))) || [];
      default: return null;
    }
  }

  /* the outcome as synthy's StubHost gives it, with the refusal words of R11.5 */
  function outcomeOf(operation, o, budgetMs) {
    if (o.ok) return { ok: true, value: o.void ? undefined : o.value };
    if (o.kind === "service-failure") return Object.assign({ ok: false, kind: "service-failure", reason: o.reason }, o.errorEvent ? { errorEvent: o.errorEvent } : {});
    if (o.overrun) return { ok: false, kind: "stub-error", reason: `the stub of ${operation} took longer than ${budgetMs}ms` };
    if (o.contract) return { ok: false, kind: "stub-error", reason: `the stub of ${operation} breaks its contract: ${o.contract}` };
    if (o.cannot) return { ok: false, kind: "stub-error", reason: `the stub of ${operation} cannot run: ${o.cannot}` };
    if (o.reason) return { ok: false, kind: "stub-error", reason: `the stub of ${operation} ${o.reason}` };
    return { ok: false, kind: "stub-error", reason: `the stub of ${operation} failed: ${o.failed}` };
  }

  function stubsOf(files) {
    const out = new Map();
    for (const f of files || []) {
      if (!f || typeof f.name !== "string" || !/\.ts$/.test(f.name) || typeof f.source !== "string") continue;
      const operation = f.name.slice(0, -3);
      /* who wrote it (R11.9): as given, else as its first line declares, an agent for the skill's mark, else a person */
      const author = f.author || (/^\s*\/\/\s*written by an agent \(specy:domain-stubs\)/.test(f.source.split("\n")[0] || "") ? "agent" : "human");
      /* two files for one stub (R11.9): the one the generation lists stands for it, the other is reported (OPS-W15) */
      const prev = out.get(operation);
      if (prev && prev.listed && !f.listed) continue;
      out.set(operation, { operation, file: f.path || f.name, source: f.source, sha256: f.sha256 || null, author, listed: !!f.listed });
    }
    return out;
  }

  function host(stubs, options) {
    const o = options || {};
    const budgetMs = Number.isFinite(o.budgetMs) ? o.budgetMs : 100;
    const memo = new Map();
    const compiled = new Map();
    const bodyOf = operation => {
      if (!compiled.has(operation)) compiled.set(operation, compile(stubs.get(operation).source, o.strip));
      return compiled.get(operation);
    };
    const h = {
      budgetMs,
      runs: 0,
      /* the written stubs, as a generation lists them (R11.7): the operation, its file, digest and author */
      written: [...stubs.values()].map(s => Object.assign({ operation: s.operation, file: s.file, author: s.author || "agent", source: s.source }, s.sha256 ? { sha256: s.sha256 } : {})),
      has: operation => stubs.has(operation),
      call(operation, args, ctx) {
        const data = { now: ctx.now, today: ctx.today, step: ctx.step, command: ctx.command };
        const key = `${operation}|${JSON.stringify(args)}|${JSON.stringify(data)}`;
        let m = memo.get(key);
        if (!m) memo.set(key, (m = { requests: [], outcome: null, answeredWith: null }));
        const c = bodyOf(operation);
        if (c.error) return { ok: false, kind: "stub-error", reason: `the stub of ${operation} cannot run: ${c.error}` };
        const answers = m.requests.map(q => answer(ctx, q));
        const aj = JSON.stringify(answers);
        if (m.outcome && m.answeredWith === aj) return m.outcome;
        throw new StubSuspend({ key, operation, args: JSON.parse(JSON.stringify(args === undefined ? null : args)), data: JSON.parse(JSON.stringify(data)), requests: m.requests.slice(), answers });
      },
      /* run the stub a suspended call waits on, once, in a fresh Worker; the call's next try takes it from there */
      async resolve(detail) {
        const m = memo.get(detail.key);
        const s = stubs.get(detail.operation);
        if (!m || !s) return;
        h.runs++;
        const r = await runOnce(bodyOf(detail.operation).body, s.file, detail.args, detail.data, detail.requests, detail.answers, h.budgetMs);
        if (r && r.need) { m.requests = detail.requests.slice(0, r.need.at).concat([{ name: r.need.name, a: r.need.a }]); m.outcome = null; return; }
        m.outcome = outcomeOf(detail.operation, (r && r.outcome) || { ok: false, kind: "stub-error", failed: "no answer" }, h.budgetMs);
        m.answeredWith = JSON.stringify(detail.answers);
      },
    };
    return h;
  }

  /* fn run again until no stub is left to answer (each StubSuspend: one Worker run); at most `limit` runs */
  async function withStubs(h, fn, limit) {
    const max = limit || 500;
    for (let n = 0; ; n++) {
      try { return fn(); }
      catch (e) {
        if (!(e && e.__stubSuspend) || !h || n >= max) throw e;
        await h.resolve(e.detail);
      }
    }
  }

  const api = { stubsOf, host, withStubs, StubSuspend, compile };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.SpecyStubRunner = api;
})(typeof self !== "undefined" ? self : this);

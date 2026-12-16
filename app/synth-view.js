/* Synthetic data tab — synthy in the browser.
   Takes the organization's `.domain` source kept at boot (DOMAIN_TEXT in app.js),
   parses it in the page with the Langium parser bundle (vendor/specy-domain-langium.js:
   the CLI's parser, not the Navigator's lenient one), and drives synthy
   (vendor/synthy.js): a .synth scenario edited here is parsed against the
   model by the same bundle (an unknown field is an error before any row exists)
   and checked by synthy as you type — JSON and YAML scenarios are read too, and
   Import / Download move a scenario in and out in any of the three encodings —
   conflicts come back as compiler errors with the arithmetic and a remedy — then
   Generate produces the tables and Verify asks DuckDB-wasm every question of the
   certificate. Nothing leaves the page; scenarios persist in localStorage per
   organization. The .synth files the server lists beside the organization's
   .domain (SCENARIO_FILES in app.js) are scenarios of the list too: a copy left
   unedited follows its file, and the word lists and grammars a scenario names
   (`words "x.vocab/titles.txt"`) are fetched from api/models and read into it, as
   the CLI does. Generate runs the history the scenario plans through the model
   (exact, the CLI's default) or keeps the rows as drawn (planned); a scenario's
   header may say which (`--history planned`). Under the tables, the Instances card draws a lens on the
   dataset — one or a few root instances with their parts and neighbourhood —
   as a UML object diagram: instances-to-diagram.js (SpecyInstanceDiagrams)
   builds the DiagramFile, the engine (vendor/specy-diagram-engine.js, metamodel
   "domain-instance") draws it read-only in the page.

   Exposed as window.SpecySynth: renderTree(el), renderMain(el), selectOptions(),
   onSelect(value). app.js calls them when state.view === "synth". */
const SpecySynth = (() => {
  const KEY = orgId => `specy-synth:${orgId}`;
  const DEBOUNCE_MS = 250;
  const PREVIEW_ROWS = 50;

  const S = {
    orgId: null,
    name: null,          // current scenario name
    text: "",            // its text: .synth, or the same document as JSON or YAML
    format: "synth",     // what the text is: "synth" | "json" | "yaml" (Synthy.detectFormat)
    history: "exact",    // what Generate gives: "exact" (the planned history run through the model) | "planned" (the rows as drawn)
    domains: {},         // orgId → { model, diagnostics, ok } | { parsing: Promise } | { missing: true }
    scenario: null,      // parsed Scenario when the text is valid
    textError: null,     // string, or [{line, column, message, code}] (.synth diagnostics, SYN-E022 document problems)
    report: null,        // synthesis check report
    caps: null,          // the browser-cap conflict, if any
    dataset: null,
    certificate: null,
    engine: null,        // the DuckDB engine of the session, created at the first Verify
    busy: null,          // "generate" | "verify" | null
    status: "",
    statusBad: false,
    table: null,         // table shown in the preview
    open: new Set(),     // expanded questions
    timer: null,
    instances: {         // the Instances card: the lens on the dataset (renderInstances)
      root: null,        // entity drawn as root; checked against the dataset's roots at render time
      id: null,          // one identity (a string, from a control or a preview row), or null = "first N"
      count: 1,          // N roots side by side when id is null (1..INSTANCE_MAX_COUNT)
      depth: 1,          // reference hops drawn as full cards (1 | 2)
      explodeValues: false, history: true, checks: true,
      handle: null,      // the engine mount (an idempotent shim, also registered in app.js's diagramMounts)
      file: null,        // the DiagramFile drawn
      modelId: null,     // its model id = the engine's storagePrefix
      roots: [], rootsFor: null, rootsError: null,   // SpecyInstanceDiagrams.roots(), once per dataset
      selection: null,   // what the line under the diagram describes (describeNode)
    },
  };

  /* ---- persistence ---- */
  /* { scenarios: name → text, current, files: name → the file's text when last copied, history: name → "exact" | "planned" } */
  const load = orgId => {
    let st;
    try { st = Object.assign({ scenarios: {}, current: null }, JSON.parse(localStorage.getItem(KEY(orgId)) || "null") || {}); }
    catch (e) { st = { scenarios: {}, current: null }; }
    st.files = st.files || {}; st.history = st.history || {};
    return st;
  };
  const save = (orgId, data) => { try { localStorage.setItem(KEY(orgId), JSON.stringify(data)); } catch (e) { /* private mode: lasts the session */ } };
  /* The starter is built as an object; the editor shows it in the language. */
  const starterText = (orgId, model) => Synthy.printScenario(Synthy.starterScenario(model), { domain: orgId + ".domain" });
  const FORMAT_LABEL = { synth: ".synth", json: "JSON", yaml: "YAML" };

  /* ---- the domain, parsed in the page ---- */
  function domainOf(orgId) {
    const d = S.domains[orgId];
    if (d) return d;
    const text = typeof DOMAIN_TEXT !== "undefined" ? DOMAIN_TEXT[orgId] : undefined;
    if (text === undefined) return (S.domains[orgId] = { missing: true });
    if (typeof SpecyDomainLangium === "undefined") return (S.domains[orgId] = { missing: true, reason: "the parser bundle vendor/specy-domain-langium.js is not loaded" });
    const parsing = SpecyDomainLangium.parseDomain(text, orgId + ".domain").then(
      r => { S.domains[orgId] = r; afterDomain(orgId); },
      e => { S.domains[orgId] = { ok: false, diagnostics: [{ severity: "error", line: 0, column: 0, message: String(e && e.message || e) }] }; afterDomain(orgId); });
    return (S.domains[orgId] = { parsing });
  }
  const ready = orgId => { const d = domainOf(orgId); return d && d.model ? d : null; };
  /* the same parse, for the other views (instance-view.js): a promise of { model, diagnostics, ok }
     or { missing, reason }; one parse per organization whoever asks first */
  const parsedDomain = orgId => { const d = domainOf(orgId); return d.parsing ? d.parsing.then(() => S.domains[orgId]) : Promise.resolve(d); };
  function afterDomain(orgId) {
    if (S.orgId !== orgId) return;
    if (!S.name) openScenario(defaultName(orgId));   // parses, checks and refreshes once the text is in
    else parseText().then(() => { runCheck(); refresh(); });
    renderContextSelectIfAny();   // the Scenario dropdown was drawn before the parse named one
  }

  /* ---- scenarios of the organization ---- */
  /* the .synth files the server published for the organization (app.js), each { name, file, org, text } */
  const scenarioFiles = orgId => (typeof SCENARIO_FILES !== "undefined" && SCENARIO_FILES[orgId]) || [];
  const fileScenario = (orgId, name) => scenarioFiles(orgId).find(f => f.name === name) || null;
  /* A published scenario arrives in the list once; its copy follows the file while nobody edits it. The first
     time one arrives it becomes the current scenario: the organization's own before the starter. */
  function syncFiles(orgId) {
    const files = scenarioFiles(orgId);
    if (!files.length) return;
    const st = load(orgId);
    let changed = false, first = null;
    for (const f of files) {
      if (st.scenarios[f.name] === undefined) {
        if (st.files[f.name] === undefined && !first) first = f.name;
        st.scenarios[f.name] = f.text; st.files[f.name] = f.text; changed = true;
      } else if (st.files[f.name] !== undefined && st.scenarios[f.name] === st.files[f.name] && f.text !== st.files[f.name]) {
        st.scenarios[f.name] = f.text; st.files[f.name] = f.text; changed = true;
      }
    }
    if (first) st.current = first;
    if (changed) save(orgId, st);
  }
  /* The history a scenario asks for: the one chosen here, else the one its header's command line gives
     (`// synthesis generate x.synth --history planned`), else exact, the CLI's default. */
  function historyOf(st, name, text) {
    if (st.history[name] === "exact" || st.history[name] === "planned") return st.history[name];
    const m = /^\s*\/\/.*--history\s+(exact|planned)\b/m.exec(text || "");
    return m ? m[1] : "exact";
  }
  function defaultName(orgId) {
    syncFiles(orgId);
    const st = load(orgId);
    if (st.current && st.scenarios[st.current] !== undefined) return st.current;
    const names = Object.keys(st.scenarios);
    return names.length ? names[0] : "starter";
  }
  function openScenario(name) {
    const st = load(S.orgId);
    let text = st.scenarios[name];
    if (text === undefined) {
      const f = fileScenario(S.orgId, name);
      const d = ready(S.orgId);
      text = f ? f.text : d ? starterText(S.orgId, d.model) : "";
      if (f) { st.scenarios[name] = text; st.files[name] = text; }
      else if (d) { st.scenarios[name] = text; }
    }
    st.current = name;
    save(S.orgId, st);
    S.name = name;
    S.text = text;
    S.history = historyOf(st, name, text);
    S.dataset = null; S.certificate = null; S.table = null; S.open.clear(); S.status = "";
    resetInstances();
    parseText().then(() => { runCheck(); refresh(); });
  }
  function storeText() {
    const st = load(S.orgId);
    st.scenarios[S.name] = S.text;
    st.current = S.name;
    save(S.orgId, st);
  }
  function newScenario() {
    const st = load(S.orgId);
    let i = 1, name;
    do { name = `scenario-${i++}`; } while (st.scenarios[name] !== undefined);
    openScenario(name);
  }
  function resetToStarter() {
    const d = ready(S.orgId);
    if (!d) return;
    const f = fileScenario(S.orgId, S.name);
    S.text = f ? f.text : starterText(S.orgId, d.model);
    if (f) { const st = load(S.orgId); st.files[S.name] = f.text; save(S.orgId, st); }
    storeText();
    S.dataset = null; S.certificate = null;
    resetInstances();
    parseText().then(() => { runCheck(); refresh(); });
  }
  function deleteScenario() {
    const st = load(S.orgId);
    delete st.scenarios[S.name];
    delete st.history[S.name];
    st.current = null;
    save(S.orgId, st);
    S.name = null;
    openScenario(defaultName(S.orgId));
  }
  /* the history Generate gives, kept for the scenario */
  function setHistory(value) {
    if (value !== "exact" && value !== "planned") return;
    S.history = value;
    const st = load(S.orgId);
    st.history[S.name] = value;
    save(S.orgId, st);
    renderActions();
  }
  function renameScenario(name) {
    name = (name || "").trim();
    if (!name || name === S.name) return;
    const st = load(S.orgId);
    if (st.scenarios[name] !== undefined) { setStatus(`a scenario named ${name} already exists`, true); return; }
    delete st.scenarios[S.name];
    st.scenarios[name] = S.text;
    if (st.history[S.name]) { st.history[name] = st.history[S.name]; delete st.history[S.name]; }
    st.current = name;
    save(S.orgId, st);
    S.name = name;
  }

  /* ---- check as you type ----
     The text is .synth, parsed in the page against the organization's .domain by the
     Langium bundle: every entity, field, state and member is resolved there, with the
     planner's conflict codes. The same document as JSON or YAML is read by synthy
     (structure here, names and figures by check); Convert to .synth brings back the
     in-editor resolution. Parsing is asynchronous; a parse that finishes after a newer
     edit is dropped. */
  let parseSeq = 0;
  function parseText() {
    const seq = ++parseSeq;
    S.scenario = null; S.textError = null;
    const text = S.text;
    S.format = Synthy.detectFormat(text);
    if (!text.trim()) { S.textError = "empty scenario"; return Promise.resolve(); }
    if (S.format !== "synth") {
      let scenario;
      try { scenario = Synthy.readScenario(text, { format: S.format }); }
      catch (e) { S.textError = documentProblems(e); return Promise.resolve(); }
      return withFiles(scenario, seq);
    }
    const domainText = typeof DOMAIN_TEXT !== "undefined" ? DOMAIN_TEXT[S.orgId] : undefined;
    if (typeof SpecyDomainLangium === "undefined" || typeof SpecyDomainLangium.parseSynth !== "function") {
      S.textError = "the parser bundle vendor/specy-domain-langium.js does not read .synth; rebuild it (npm run build:browser in metamodels/src/langium/specy-domain)";
      return Promise.resolve();
    }
    if (domainText === undefined) { S.textError = "the organization's .domain source is not loaded"; return Promise.resolve(); }
    return SpecyDomainLangium.parseSynth(text, domainText, (S.name || "scenario") + ".synth").then(r => {
      if (seq !== parseSeq) return;
      const errors = r.diagnostics.filter(d => d.severity === "error");
      if (errors.length) { S.textError = errors; return; }
      let scenario;
      try { scenario = Synthy.parseScenario(r.scenario); }
      catch (e) { S.textError = String(e && e.message || e); return; }
      return withFiles(scenario, seq);
    }, e => {
      if (seq !== parseSeq) return;
      S.textError = String(e && e.message || e);
    });
  }
  /* The files a scenario's vocabulary names, read into it as the CLI does (node/inputs.ts resolveVocabulary): a word
     list becomes its values (one per line, # a comment, or a JSON array), a grammar its rules, a pack its document.
     A path is relative to the scenario's file (the folder of the organization's .domain for a scenario of this
     page), fetched from api/models once per page; a missing or malformed file is an error of the scenario. */
  const inputCache = new Map();   // url → Promise<text>
  function fetchInput(url) {
    if (!inputCache.has(url)) {
      const p = fetch(url, NO_CACHE).then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); });
      p.catch(() => inputCache.delete(url));   // a later edit asks again
      inputCache.set(url, p);
    }
    return inputCache.get(url);
  }
  function inputUrl(file) {
    const f = fileScenario(S.orgId, S.name);
    const home = f ? { org: f.org, name: f.file } : (typeof DOMAIN_FILES !== "undefined" && DOMAIN_FILES[S.orgId]) || { org: "local", name: "" };
    const parts = home.name.split("/").slice(0, -1);
    for (const seg of String(file).split("/")) {
      if (seg === "" || seg === ".") continue;
      if (seg === ".." && parts.length) parts.pop();
      else if (seg === "..") throw new Error(`${file}: outside the published files`);
      else parts.push(seg);
    }
    return `${MODELS_API}/${encodeURIComponent(home.org)}/${parts.map(encodeURIComponent).join("/")}`;
  }
  async function resolveVocabulary(scenario) {
    const v = scenario && scenario.vocabulary;
    if (!v) return;
    const read = async (file, what) => {
      try { return await fetchInput(inputUrl(file)); }
      catch (e) { throw new Error(`vocabulary: ${what}: cannot read ${file} (${e.message})`); }
    };
    const json = (text, file, what) => { try { return JSON.parse(text); } catch (e) { throw new Error(`vocabulary: ${what}: ${file} is not JSON (${e.message})`); } };
    if (typeof v.pack === "string") {
      const pack = json(await read(v.pack, "vocabulary pack"), v.pack, "vocabulary pack");
      if (!pack || typeof pack !== "object" || Array.isArray(pack)) throw new Error(`vocabulary: ${v.pack} must hold a JSON object (a vocabulary pack)`);
      v.pack = pack;
    }
    await Promise.all((v.words || []).filter(w => !w.values && w.file !== undefined).map(async w => {
      const what = `word list of ${w.field}`, text = await read(w.file, what);
      if (/\.json$/i.test(w.file)) {
        const list = json(text, w.file, what);
        if (!Array.isArray(list) || list.some(x => typeof x !== "string")) throw new Error(`vocabulary: ${w.file} must hold a JSON array of strings`);
        w.values = list;
      } else w.values = text.split(/\r?\n/).map(l => l.trim()).filter(l => l !== "" && !l.startsWith("#"));
      delete w.file;
    }));
    await Promise.all((v.grammars || []).filter(g => !g.rules && g.file !== undefined).map(async g => {
      const what = `grammar of ${g.field}`, rules = json(await read(g.file, what), g.file, what);
      if (!rules || typeof rules !== "object" || Array.isArray(rules)) throw new Error(`vocabulary: ${g.file} must hold a JSON object: each key a symbol, each value a list of texts`);
      g.rules = rules;
      delete g.file;
    }));
  }
  /* the parsed scenario, its files read in, becomes the page's unless a newer edit was parsed meanwhile */
  function withFiles(scenario, seq) {
    return resolveVocabulary(scenario).then(() => {
      if (seq === parseSeq) S.scenario = scenario;
    }, e => {
      if (seq === parseSeq) S.textError = String(e && e.message || e);
    });
  }
  /* A ScenarioFormatError (SYN-E022) lists its problems; "(line 3, column 5)" becomes the position. */
  function documentProblems(e) {
    if (!e || !Array.isArray(e.problems)) return String(e && e.message || e);
    return e.problems.map(p => {
      const m = /\s*\(line (\d+),? column (\d+)\)/.exec(p);
      return { code: e.code || "SYN-E022", message: m ? p.replace(m[0], "") : p, line: m ? Number(m[1]) : 0, column: m ? Number(m[2]) : 0 };
    });
  }

  /* ---- the three encodings: import, convert, download ---- */
  const scenarioFile = (format) => `${S.name || "scenario"}${Synthy.scenarioExtension(format)}`;
  /* .synth as the user wrote it when the text is .synth (comments and layout kept); otherwise written from the document. */
  function scenarioAs(format) {
    if (format === S.format && format === "synth") return S.text;
    return Synthy.writeScenario(S.scenario, format, { domain: S.orgId + ".domain" });
  }
  function downloadScenario(format) {
    if (!S.scenario) return;
    const type = format === "json" ? "application/json" : format === "yaml" ? "application/yaml" : "text/plain";
    downloadBlob(new Blob([scenarioAs(format)], { type }), scenarioFile(format));
  }
  function convertToSynth() {
    if (!S.scenario || S.format === "synth") return;
    S.text = scenarioAs("synth");
    storeText();
    parseText().then(() => { runCheck(); refresh(); });
  }
  /* A file of any encoding becomes a new scenario; JSON and YAML arrive as .synth, so
     every name is resolved in the editor. A file synthy cannot read arrives as it is,
     with its problems listed. */
  function importFile(file) {
    if (!file) return;
    file.text().then(text => {
      const format = Synthy.detectFormat(text, file.name);
      let converted = text;
      if (format !== "synth") {
        try { converted = Synthy.writeScenario(Synthy.readScenario(text, { format }), "synth", { domain: S.orgId + ".domain" }); }
        catch (e) { converted = text; }
      }
      const st = load(S.orgId);
      const base = file.name.replace(/(\.synth)?\.(synth|json|ya?ml)$/i, "") || "imported";
      let name = base, i = 2;
      while (st.scenarios[name] !== undefined) name = `${base}-${i++}`;
      st.scenarios[name] = converted;
      save(S.orgId, st);
      openScenario(name);
      setStatus(`imported ${file.name}${format !== "synth" && converted !== text ? ` (${FORMAT_LABEL[format]}, converted to .synth)` : ""}`);
      renderContextSelectIfAny();
    }, e => setStatus(`cannot read ${file.name}: ${String(e && e.message || e)}`, true));
  }
  function runCheck() {
    S.report = null; S.caps = null;
    const d = ready(S.orgId);
    if (!d || !S.scenario) return;
    try {
      S.report = Synthy.check(d.model, S.scenario);
      if (S.report.ok && S.report.summary) S.caps = Synthy.capsConflict(S.report.summary) || null;
    } catch (e) {
      S.report = { ok: false, conflicts: [{ code: "SYN-E000", severity: "error", message: String(e && e.message || e), declarations: [] }] };
    }
  }
  function onEdit(text) {
    S.text = text;
    clearTimeout(S.timer);
    S.timer = setTimeout(() => {
      storeText();
      parseText().then(() => {
        runCheck();
        renderCheck();
        renderActions();
        renderScenarioBar();
        renderTreeIfSynth();
        const ed = document.getElementById("synth-editor");
        if (ed) ed.classList.toggle("invalid", !!S.textError);
      });
    }, DEBOUNCE_MS);
  }

  /* ---- generate and verify ---- */
  const canGenerate = () => !S.busy && S.report && S.report.ok && !S.caps;
  /* History exact: the tables a system running the model holds after the planned history, as `synthesis generate`
     writes them by default (--history exact): the drawn dataset run through the interpreter (synthy's exactDataset), in a Web Worker
     that loads this page's synthy, the page usable meanwhile; Cancel terminates it. A bundle without exactDataset: the
     drawn rows. History planned (--history planned): the rows as the scenario draws them, in the page. */
  const EXACT_WORKER = `importScripts(SYNTHY_URL);
self.onmessage = function (e) {
  try {
    var scenario = e.data.scenario;
    var drawn = Synthy.generate(e.data.model, scenario);
    self.postMessage({ drawn: drawn.tables.reduce(function (n, t) { return n + t.rows.length; }, 0) });
    self.postMessage({ dataset: Synthy.interpreter.exactDataset(e.data.model, scenario, drawn).dataset });
  } catch (x) { self.postMessage({ error: String(x && x.message || x) }); }
};`;
  function exactInWorker(model, scenario) {
    const script = document.querySelector('script[src*="vendor/synthy.js"]');
    const url = new URL(script ? script.getAttribute("src") : "vendor/synthy.js", location.href).href;
    return new Promise((resolve, reject) => {
      const w = new Worker(URL.createObjectURL(new Blob([EXACT_WORKER.replace("SYNTHY_URL", JSON.stringify(url))], { type: "text/javascript" })));
      const t0 = performance.now();
      let drawn = null;
      const tick = () => setStatus(`${drawn === null ? "generating" : `running the planned history through the model (${fmt(drawn)} rows drawn)`}… ${Math.round((performance.now() - t0) / 1000)} s`);
      const timer = setInterval(tick, 1000);
      const done = () => { clearInterval(timer); w.terminate(); S.worker = null; S.cancel = null; };
      S.worker = w;
      S.cancel = () => { done(); reject(Object.assign(new Error("cancelled"), { cancelled: true })); };
      w.onmessage = e => {
        if (e.data && typeof e.data.drawn === "number") { drawn = e.data.drawn; tick(); return; }
        done();
        if (e.data && e.data.error) reject(new Error(e.data.error)); else resolve(e.data.dataset);
      };
      w.onerror = e => { done(); reject(new Error(`the generation's Worker failed: ${e.message || "no message"}`)); };
      /* the scenario as parsed, cloned: a round trip through its JSON would change its digest */
      w.postMessage({ model, scenario });
      renderActions();
    });
  }
  function doGenerate() {
    if (!canGenerate()) return;
    const d = ready(S.orgId);
    S.busy = "generate"; S.certificate = null; setStatus("generating…");
    renderActions();
    setTimeout(async () => {
      try {
        const t0 = performance.now();
        const exact = S.history === "exact" && typeof Worker !== "undefined" && Synthy.interpreter && typeof Synthy.interpreter.exactDataset === "function";
        S.dataset = exact ? await exactInWorker(d.model, S.scenario) : Synthy.generate(d.model, S.scenario);
        S.table = S.dataset.tables[0] ? S.dataset.tables[0].name : null;
        const rows = S.dataset.tables.reduce((n, t) => n + t.rows.length, 0);
        setStatus(`${fmt(rows)} rows in ${fmt(S.dataset.tables.length)} tables, ${fmt(S.dataset.facts.length)} facts${exact ? ", the history run through the model" : ", as drawn (history planned)"}, ${Math.round(performance.now() - t0)} ms`);
      } catch (e) {
        S.dataset = null;
        if (e && e.cancelled) setStatus("generation cancelled");
        else setStatus(`generation failed: ${String(e && e.message || e)}`, true);
      }
      resetInstances();   // the lens keeps its root and forgets the instance: identities belong to a dataset
      S.busy = null;
      renderResults();
      renderActions();
    }, 20);
  }
  async function engineOnce() {
    if (S.engine) return S.engine;
    S.engine = await Synthy.createBrowserEngine({
      onProgress: (stage, detail) => setStatus(stage === "loading" ? `loading DuckDB-wasm (${detail}; about 36 MB the first time)…` : stage === "ready" ? `DuckDB ${detail} ready` : "selecting a DuckDB build…"),
    });
    return S.engine;
  }
  async function doVerify() {
    if (S.busy) return;
    if (!S.dataset) { doGenerate(); await new Promise(r => setTimeout(r, 60)); if (!S.dataset) return; }
    S.busy = "verify"; renderActions();
    try {
      const engine = await engineOnce();
      setStatus("asking DuckDB every question of the certificate…");
      const t0 = performance.now();
      S.certificate = await Synthy.certify(S.dataset, engine);
      const c = S.certificate.summary;
      setStatus(`${S.certificate.passed ? "certificate passed" : "certificate FAILED"}: hard ${c.hard.passed}/${c.hard.total}, advisory ${c.advisory.passed}/${c.advisory.total}${c.plausibility && c.plausibility.total ? `, plausibility ${c.plausibility.passed}/${c.plausibility.total}` : ""}, ${Math.round(performance.now() - t0)} ms`, !S.certificate.passed);
    } catch (e) {
      setStatus(`verification failed: ${String(e && e.message || e)}`, true);
    }
    S.busy = null;
    renderCert();
    renderActions();
  }
  function downloadZip() {
    if (!S.dataset) return;
    const bytes = Synthy.datasetArchive(S.dataset, { certificate: S.certificate || undefined, scenario: S.scenario });
    downloadBlob(new Blob([bytes], { type: "application/zip" }), `${S.orgId}-${S.name}-seed${S.dataset.manifest.seed}.zip`);
  }
  function downloadCertificate() {
    if (!S.certificate) return;
    downloadBlob(new Blob([JSON.stringify(S.certificate, null, 2)], { type: "application/json" }), `${S.orgId}-${S.name}-certificate.json`);
  }
  function downloadCsv(name) {
    const t = S.dataset && S.dataset.tables.find(x => x.name === name);
    if (t) downloadBlob(new Blob([Synthy.toCsv(t)], { type: "text/csv" }), `${name}.csv`);
  }
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ---- rendering ---- */
  const fmt = n => Number(n).toLocaleString("en-US");
  function setStatus(text, bad) {
    S.status = text; S.statusBad = !!bad;
    const el = document.getElementById("synth-status");
    if (el) { el.textContent = text; el.classList.toggle("bad", !!bad); }
  }
  function refresh() {
    if (typeof state === "undefined" || state.view !== "synth") return;
    renderTree(document.getElementById("tree"));
    renderMain(document.getElementById("detail"));
  }
  function renderTreeIfSynth() { if (typeof state !== "undefined" && state.view === "synth") renderTree(document.getElementById("tree")); }

  function enter() {
    const o = typeof org === "function" ? org() : null;
    if (!o) return null;
    if (S.orgId !== o.id) {
      S.orgId = o.id; S.name = null; S.text = ""; S.scenario = null; S.report = null; S.caps = null;
      S.dataset = null; S.certificate = null; S.table = null; S.open.clear(); S.status = "";
      resetInstances();
      const d = domainOf(o.id);
      if (d.model) { openScenario(defaultName(o.id)); runCheck(); }
      else if (d.missing) { S.name = defaultName(o.id); S.text = load(o.id).scenarios[S.name] || ""; parseText(); }
    }
    return o;
  }

  function selectOptions() {
    enter();
    const st = S.orgId ? load(S.orgId) : { scenarios: {} };
    const names = Object.keys(st.scenarios);
    if (!names.includes(S.name) && S.name) names.unshift(S.name);
    return names.map(n => `<option value="${esc(n)}"${n === S.name ? " selected" : ""}>${esc(n)}</option>`).join("") +
      `<option value="__new__">+ new scenario</option>`;
  }
  function onSelect(value) {
    enter();
    if (value === "__new__") newScenario();
    else { openScenario(value); runCheck(); }
    refresh();
  }

  function renderTree(treeEl) {
    const o = enter();
    if (!treeEl) return;
    if (!o) { treeEl.innerHTML = ""; return; }
    const st = load(o.id);
    const names = Object.keys(st.scenarios);
    let html = `<ul class="synth-tree"><li><div class="tree-group-label" style="--indent:0">Scenarios</div></li>`;
    for (const n of names) {
      html += `<li><button class="tree-row${n === S.name ? " selected" : ""}" data-synth="open" data-name="${esc(n)}" style="--indent:8px">
        <span class="caret leaf">▶</span><span class="row-name">${esc(n)}</span>${fileScenario(o.id, n) ? `<span class="row-hint" title="Published with the model; an unedited copy follows the file">${esc(fileScenario(o.id, n).file)}</span>` : ""}</button></li>`;
    }
    html += `<li><button class="tree-row add" data-synth="new" style="--indent:8px"><span class="caret leaf">▶</span><span class="row-name">new scenario…</span></button></li>`;
    if (S.report && S.report.summary) {
      const est = Synthy.estimateRows(S.report.summary);
      html += `<li><div class="tree-group-label" style="--indent:0">Plan · ${fmt(est.total)} rows</div></li>`;
      for (const e of S.report.summary.entities) {
        const mode = e.mode === "count" ? `${fmt(e.count)}` : e.mode === "per" ? `per ${e.per.parent} ${e.per.exactly !== undefined ? "×" + e.per.exactly : e.per.min + "..." + e.per.max}` : "given";
        html += `<li><div class="tree-row" style="--indent:8px"><span class="caret leaf"></span><span class="row-name">${esc(e.name)}</span><span class="row-hint">${esc(mode)} → ${fmt(est.byEntity[e.name] || 0)}</span></div></li>`;
      }
    }
    html += `</ul>`;
    treeEl.innerHTML = html;
  }

  function renderMain(target) {
    disposeInstances();   // the diagram's host is about to be replaced
    const o = enter();
    if (!target) return;
    if (!o) { target.innerHTML = `<div class="main-inner"><div class="empty-state">No domain model loaded.</div></div>`; return; }
    const d = domainOf(o.id);
    target.innerHTML = `<div class="main-inner synth-wide">
      <p class="eyebrow">Synthetic data</p>
      <div class="detail-title"><h1>${esc(o.name)}</h1>${typeof Synthy !== "undefined" ? `<span class="chip">synthy ${esc(Synthy.VERSION)}</span>` : ""}</div>
      <p class="detail-lead">Declare what the data must add up to. synthy generates rows that satisfy the domain model and the scenario, then DuckDB verifies every claim and signs a certificate. Everything runs in this page; nothing is sent anywhere.</p>
      ${renderDomainStatus(d)}
      <div class="synth-top">
        <section>
          <div class="card">
            <div class="synth-toolbar">
              <input id="synth-name" class="synth-name" value="${esc(S.name || "")}" title="Scenario name (rename here)" aria-label="Scenario name" />
              <span id="synth-format">${formatChipHtml()}</span>
              <span class="grow"></span>
              <button class="synth-btn quiet" data-synth="import" title="Open a scenario file: .synth, .synth.json or .synth.yaml (JSON and YAML arrive as .synth)">Import…</button>
              <input id="synth-import" type="file" accept=".synth,.json,.yaml,.yml" hidden />
              ${fileScenario(o.id, S.name)
                ? `<button class="synth-btn quiet" data-synth="starter" title="Replace the text with ${esc(fileScenario(o.id, S.name).file)} as the server publishes it">Reset to file</button>`
                : `<button class="synth-btn quiet" data-synth="starter" title="Replace the text with a starter scenario derived from the model">Reset to starter</button>`}
              <button class="synth-btn quiet" data-synth="delete" title="Delete this scenario">Delete</button>
            </div>
            <textarea id="synth-editor" class="synth-editor${S.textError ? " invalid" : ""}" spellcheck="false" aria-label="Scenario (.synth, JSON or YAML)">${esc(S.text)}</textarea>
            <div id="synth-download" class="synth-download">${downloadHtml()}</div>
            <div class="synth-hint">A <code>.synth</code> scenario, checked against the model as you type (JSON and YAML are read too). Populations: <code>Order count 1200</code>, <code>OrderLine per Order 1..5</code>. Outcomes: <code>curve</code>, <code>total</code>, <code>share</code>, <code>mix</code>, <code>rate</code>, <code>rollup</code> on domain dot-paths such as <code>Order.totalAmount.amount</code> or <code>Order.OrderLifecycle</code>, e.g. <code>share Payment.method { creditCard: 60%  paypal: 40% }</code>. Invariants of the model always hold; outcomes bend to them or synthy refuses with the arithmetic.</div>
          </div>
        </section>
        <section id="synth-check"></section>
      </div>
      <div id="synth-actions" class="synth-actions"></div>
      <div id="synth-cert"></div>
      <div id="synth-tables"></div>
      <div id="synth-instances"></div>
    </div>`;
    renderCheck();
    renderActions();
    renderResults();
  }

  function formatChipHtml() {
    if (S.format === "synth") return "";
    return `<span class="chip warn" title="Names and figures are checked by synthy below; convert to .synth to see them resolved in the text">${FORMAT_LABEL[S.format]}</span>` +
      `<button class="synth-btn quiet" data-synth="tosynth"${S.scenario ? "" : " disabled"} title="Rewrite this scenario in the .synth language">Convert to .synth</button>`;
  }
  function downloadHtml() {
    const off = S.scenario ? "" : " disabled";
    return `<span class="synth-download-label">Download scenario</span>` +
      ["synth", "json", "yaml"].map(f => `<button class="synth-btn quiet" data-synth="download" data-format="${f}"${off} title="${esc(scenarioFile(f))}">${FORMAT_LABEL[f]}</button>`).join("");
  }
  function renderScenarioBar() {
    const chip = document.getElementById("synth-format");
    if (chip) chip.innerHTML = formatChipHtml();
    const dl = document.getElementById("synth-download");
    if (dl) dl.innerHTML = downloadHtml();
  }

  function renderDomainStatus(d) {
    if (!d) return "";
    if (d.parsing) return `<div class="synth-domain"><span class="chip">parsing the .domain in the page…</span></div>`;
    if (d.missing) return `<div class="synth-domain"><span class="chip warn">no .domain source for this model</span> ${esc(d.reason || "This organization comes from sample data; synthetic data needs the .domain file the server serves.")}</div>`;
    const errors = (d.diagnostics || []).filter(x => x.severity === "error");
    const warnings = (d.diagnostics || []).filter(x => x.severity === "warning");
    const idx = d.model ? new Synthy.DomainIndex(d.model) : null;
    let html = `<div class="synth-domain">`;
    html += errors.length ? `<span class="chip req">${errors.length} parse error${errors.length > 1 ? "s" : ""}</span>` : `<span class="chip ok">.domain parsed</span>`;
    if (idx) html += `<span>${fmt(idx.entities.size)} entities · ${fmt(idx.values.size)} value types · ${fmt(idx.enums.size)} enums</span>`;
    if (warnings.length) html += `<span class="chip warn">${warnings.length} warning${warnings.length > 1 ? "s" : ""}</span>`;
    html += `</div>`;
    if (errors.length) html += `<ul class="synth-diags">${errors.slice(0, 8).map(x => `<li>${x.line}:${x.column} — ${esc(x.message)}</li>`).join("")}${errors.length > 8 ? `<li>… ${errors.length - 8} more</li>` : ""}</ul>`;
    return html;
  }

  function renderCheck() {
    const el = document.getElementById("synth-check");
    if (!el) return;
    let html = `<div class="card">`;
    if (S.textError) {
      const items = Array.isArray(S.textError)
        ? S.textError.map(d => `<li><div class="msg"><span class="chip req">${esc(d.code || FORMAT_LABEL[S.format])}</span>${d.line ? `<span class="synth-pos">${d.line}:${d.column}</span> ` : ""}${esc(d.message)}</div></li>`).join("")
        : `<li><div class="msg"><span class="chip req">${FORMAT_LABEL[S.format] || ".synth"}</span>${esc(S.textError)}</div></li>`;
      const n = Array.isArray(S.textError) ? S.textError.length : 1;
      html += `<div class="synth-verdict bad">${Array.isArray(S.textError) ? `${n} error${n > 1 ? "s" : ""} in the scenario — the names and figures must resolve in the model first` : "Not a scenario yet"}</div><ul class="synth-conflicts">${items}</ul>`;
    } else if (!S.report) {
      html += `<div class="synth-verdict pending">${ready(S.orgId) ? "Waiting for a scenario…" : "Waiting for the domain model…"}</div>`;
    } else {
      const errors = S.report.conflicts.filter(c => c.severity === "error");
      const warnings = S.report.conflicts.filter(c => c.severity === "warning");
      const all = S.caps ? [S.caps, ...errors] : errors;
      html += all.length
        ? `<div class="synth-verdict bad">${all.length} conflict${all.length > 1 ? "s" : ""} — nothing is generated until the declarations agree</div>`
        : `<div class="synth-verdict ok">Feasible${warnings.length ? ` · ${warnings.length} warning${warnings.length > 1 ? "s" : ""}` : ""}</div>`;
      if (all.length) html += `<ul class="synth-conflicts">${all.map(conflictHtml).join("")}</ul>`;
      if (S.report.summary) html += planHtml(S.report.summary);
      if (warnings.length) html += `<div class="synth-section-head">Warnings</div><ul class="synth-conflicts">${warnings.map(conflictHtml).join("")}</ul>`;
    }
    html += `</div>`;
    el.innerHTML = html;
  }
  function conflictHtml(c) {
    return `<li><div class="msg"><span class="chip ${c.severity === "error" ? "req" : "warn"}">${esc(c.code)}</span><span>${esc(c.message)}</span></div>` +
      (c.declarations || []).map(x => `<div class="decl">${esc(x)}</div>`).join("") +
      (c.arithmetic ? `<div class="arith">${esc(c.arithmetic)}</div>` : "") +
      (c.remedy ? `<div class="remedy">${esc(c.remedy)}</div>` : "") + `</li>`;
  }
  function planHtml(summary) {
    const est = Synthy.estimateRows(summary);
    const rows = summary.entities.map(e => {
      const mode = e.mode === "count" ? `count ${fmt(e.count)}` : e.mode === "per" ? `per ${e.per.parent} ${e.per.exactly !== undefined ? "exactly " + e.per.exactly : e.per.min + "–" + e.per.max}` : "given";
      const periods = e.periods ? `${e.periods.period} by ${e.periods.by}` : "";
      return `<tr><td><b>${esc(e.name)}</b></td><td class="mono">${esc(mode)}</td><td class="num">${fmt(est.byEntity[e.name] || 0)}</td><td class="mono">${esc(e.clock || "—")}</td><td class="mono">${esc(e.machine ? e.machine + (e.stateField ? " → " + e.stateField : "") : "—")}</td><td class="mono">${esc(periods)}</td></tr>`;
    }).join("");
    const day = iso => String(iso || "").slice(0, 10);
    return `<div class="synth-section-head">Plan · ${summary.horizon ? esc(day(summary.horizon.from) + " → " + day(summary.horizon.to)) : "no horizon"} · as of ${esc(day(summary.asOf))} · seed ${esc(summary.seed)}</div>
      <table class="sm-table synth-plan"><thead><tr><th>Entity</th><th>Population</th><th style="text-align:right">Rows ≤</th><th>Clock</th><th>Machine</th><th>Curve periods</th></tr></thead>
      <tbody>${rows}</tbody><tfoot><tr><td colspan="2">Total</td><td class="num">${fmt(est.total)}</td><td colspan="3"></td></tr></tfoot></table>`;
  }

  function renderActions() {
    const el = document.getElementById("synth-actions");
    if (!el) return;
    const d = ready(S.orgId);
    const hist = [["exact", "exact", "The planned history run through the model: the tables a system running it would hold (synthesis generate's default)"],
      ["planned", "planned", "The rows as the scenario draws them (synthesis generate --history planned)"]];
    el.innerHTML =
      `<label class="synth-history" title="${esc(hist.find(h => h[0] === S.history)[2])}">History <select id="synth-history"${S.busy ? " disabled" : ""}>` +
      hist.map(([v, label, tip]) => `<option value="${v}" title="${esc(tip)}"${v === S.history ? " selected" : ""}>${label}</option>`).join("") + `</select></label>` +
      `<button class="synth-btn primary" data-synth="generate"${canGenerate() && d ? "" : " disabled"}>${S.busy === "generate" ? "Generating…" : "Generate"}</button>` +
      (S.worker ? `<button class="synth-btn" data-synth="cancel" title="Stop running the planned history through the model">Cancel</button>` : "") +
      `<button class="synth-btn" data-synth="verify"${!S.busy && S.report && S.report.ok && !S.caps && d ? "" : " disabled"} title="Load the tables in DuckDB-wasm and ask every question of the certificate">${S.busy === "verify" ? "Verifying…" : "Verify with DuckDB"}</button>` +
      `<button class="synth-btn" data-synth="zip"${S.dataset && !S.busy ? "" : " disabled"} title="CSV tables, manifest, questions and certificate — re-verify with: synthesis verify <dir>">Download .zip</button>` +
      `<span id="synth-status" class="synth-status${S.statusBad ? " bad" : ""}">${esc(S.status)}</span>`;
  }

  function renderResults() { renderCert(); renderTables(); renderInstances(); }
  function renderCert() {
    const cert = document.getElementById("synth-cert");
    if (cert) cert.innerHTML = S.certificate ? certificateHtml(S.certificate) : "";
  }
  function renderTables() {
    const tables = document.getElementById("synth-tables");
    if (tables) tables.innerHTML = S.dataset ? tablesHtml(S.dataset) : "";
  }
  function certificateHtml(c) {
    // a plausibility question outside its tolerance is a note, never a failure
    const list = (rows, title, soft) => {
      const sorted = [...rows].sort((a, b) => Number(a.passed) - Number(b.passed));
      return `<div class="synth-section-head">${title} · ${rows.filter(r => r.passed).length}/${rows.length}</div><ul class="synth-questions">` +
        sorted.map(r => `<li><button class="q" data-synth="question" data-id="${esc(r.id)}">` +
          `<span class="mark ${r.passed ? "pass" : soft ? "note" : "fail"}">${r.passed ? "✓" : soft ? "·" : "✗"}</span><span class="qid">${esc(r.id)}</span><span>${esc(r.description)}</span>` +
          `<span class="chip qtier">${esc(r.kind)}</span></button>` +
          (S.open.has(r.id) ? `<pre><b>expected</b> ${esc(JSON.stringify(r.expected))}   <b>observed</b> ${esc(JSON.stringify(r.observed))}${r.error ? `\n<b>error</b> ${esc(r.error)}` : ""}\n<b>source</b> ${esc(r.source)}\n${esc(r.sql)}</pre>` : "") +
          `</li>`).join("") + `</ul>`;
    };
    return `<div class="card">
      <div class="synth-banner ${c.passed ? "pass" : "fail"}"><span class="verdict">${c.passed ? "CERTIFICATE PASSED" : "CERTIFICATE FAILED"}</span>
        <span>hard ${c.summary.hard.passed}/${c.summary.hard.total}</span><span>advisory ${c.summary.advisory.passed}/${c.summary.advisory.total}</span>${c.summary.plausibility && c.summary.plausibility.total ? `<span title="How the data reads, against what was expected; never gating">plausibility ${c.summary.plausibility.passed}/${c.summary.plausibility.total}</span>` : ""}
        <a href="#" class="synth-link" data-synth="certjson" title="The certificate as JSON: engine, every question, its SQL, expected and observed">certificate.json</a>
        <span class="engine">${esc(c.engine)} · ${esc(c.verifiedAt)}</span></div>
      ${list(c.hard, "Hard — must hold")}${c.advisory.length ? list(c.advisory, "Advisory — soft bounds, alerts") : ""}${c.plausibility && c.plausibility.length ? list(c.plausibility, "Plausibility — how the data reads, never gating", true) : ""}
    </div>`;
  }
  function tablesHtml(ds) {
    const t = ds.tables.find(x => x.name === S.table) || ds.tables[0];
    if (!t) return "";
    const tabs = ds.tables.map(x => `<button class="synth-tab${x.name === t.name ? " active" : ""}${x.name.startsWith("synthy_") ? " log" : ""}" data-synth="table" data-name="${esc(x.name)}">${esc(x.name)}<span class="n">${fmt(x.rows.length)}</span></button>`).join("");
    const head = t.columns.map(c => `<th>${esc(c.name)}${c.role && c.role !== "field" ? `<span class="role ${esc(c.role)}">${esc(c.role)}</span>` : ""}<span class="type">${esc(c.type)}</span></th>`).join("");
    const isNum = c => c.type === "int" || c.type === "decimal";
    /* a row of a root entity's table opens that instance in the Instances card */
    const root = datasetRoots().find(r => r.table === t.name) || null;
    const idCol = root ? identityColumn(t) : null;
    const I = S.instances;
    const body = t.rows.slice(0, PREVIEW_ROWS).map(r => {
      const id = idCol ? r[idCol.name] : undefined;
      const lens = id !== undefined && id !== null && id !== ""
        ? ` class="clickable${I.root === root.entity && I.id != null && String(I.id) === String(id) ? " current" : ""}" data-synth="instance" data-root="${esc(root.entity)}" data-id="${esc(String(id))}" title="Draw ${esc(root.entity)} ${esc(String(id))} and its neighbourhood in the Instances card below"`
        : "";
      return `<tr${lens}>${t.columns.map(c => {
        const v = r[c.name];
        if (v === null || v === undefined || v === "") return `<td class="null">null</td>`;
        return `<td${isNum(c) ? ' class="num"' : ""}>${esc(Synthy.formatCell(v, c.type))}</td>`;
      }).join("")}</tr>`;
    }).join("");
    return `<div class="card">
      <div class="synth-tabs">${tabs}</div>
      <div class="synth-grid-wrap"><table class="synth-grid"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>
      <div class="synth-grid-foot"><span>${fmt(Math.min(PREVIEW_ROWS, t.rows.length))} of ${fmt(t.rows.length)} rows · ${t.columns.length} columns${t.entity ? ` · entity ${esc(t.entity)}` : ""}</span>
        <a href="#" data-synth="csv" data-name="${esc(t.name)}">download ${esc(t.name)}.csv</a>
        <span>warnings: ${ds.warnings.length}</span></div>
    </div>`;
  }


  /* ---- Instances: the object diagram of a lens on the dataset ----
     One or a few root instances — rows of an entity or aggregate table — their
     owned parts and their neighbourhood, drawn as class cards filled in with
     values: the UML object diagram, for reading a domain by example. The lens
     is built by instances-to-diagram.js (SpecyInstanceDiagrams.instanceDiagram,
     metamodel "domain-instance", diagram-engine/docs/DERIVED-DIAGRAMS.md §9)
     from S.dataset and the model parsed in the page, and drawn by the engine as
     a read-only island in the scrolling page (wheel: "page", autoHeight; a
     click selects a card — selectable: true — and the engine's onSelect
     feeds the line under the diagram). The
     mount is owned here: disposed before its host is replaced, when the dataset
     changes and when the tab is left — the handle is also registered in app.js's
     diagramMounts, which renderDetail disposes on a view switch; the shim is
     idempotent, so either path unmounts the React root exactly once. */
  const INSTANCE_LIMIT = 50;        // instances listed in the dropdown
  const INSTANCE_MAX_COUNT = 6;     // "first N" roots side by side
  const INSTANCE_KINDS = new Set(["entity", "aggregate", "readonly-entity", "value"]);

  const mountsRegistry = () => { try { return Array.isArray(diagramMounts) ? diagramMounts : null; } catch (e) { return null; } };
  function disposeInstances() {
    const I = S.instances, h = I.handle;
    if (!h) return;
    I.handle = null;
    const reg = mountsRegistry();
    if (reg) { const i = reg.indexOf(h); if (i >= 0) reg.splice(i, 1); }
    h.unmount();
  }
  function mountInstances(host, file, opts) {
    const handle = SpecyDiagramEngine.mount(host, file, opts);
    let done = false;
    const shim = {
      unmount() {
        if (done) return;
        done = true;
        if (S.instances.handle === shim) S.instances.handle = null;   // disposed by app.js's unmountDiagrams (view switch)
        try { handle.unmount(); } catch (e) { console.warn("instances diagram unmount failed:", e); }
      },
      focus: target => handle.focus(target),
    };
    const reg = mountsRegistry();
    if (reg) reg.push(shim);
    return shim;
  }
  /* a new dataset or scenario: the root is kept (checked against the new roots
     at render time), the instance is forgotten — identities belong to a dataset */
  function resetInstances() {
    disposeInstances();
    const I = S.instances;
    I.id = null; I.selection = null; I.file = null; I.modelId = null;
    I.roots = []; I.rootsFor = null; I.rootsError = null;
  }

  const identityColumn = t => (t.columns || []).find(c => c.role === "identity") || null;
  /* SpecyInstanceDiagrams.roots() of the current dataset, computed once per dataset */
  function datasetRoots() {
    const I = S.instances;
    if (I.rootsFor !== S.dataset) {
      I.rootsFor = S.dataset; I.roots = []; I.rootsError = null;
      const d = ready(S.orgId);
      if (S.dataset && d && typeof SpecyInstanceDiagrams !== "undefined") {
        try { I.roots = SpecyInstanceDiagrams.roots(S.dataset, d.model) || []; }
        catch (e) { console.error("instance roots failed:", e); I.rootsError = e; }
      }
    }
    return I.roots;
  }
  const isRootEntity = entity => datasetRoots().some(r => r.entity === entity);

  /* why the card cannot draw: which piece is missing (like app.js's diagram-missing messages) */
  function instancesMissing() {
    if (typeof SpecyInstanceDiagrams === "undefined")
      return `Instance converter not loaded — <code class="inline">ui/instances-to-diagram.js</code> (<code class="inline">SpecyInstanceDiagrams</code>) must be served next to this page and listed in <code class="inline">index.html</code> before <code class="inline">synth-view.js</code>.`;
    if (typeof SpecyDiagramEngine === "undefined" || !SpecyDiagramEngine || typeof SpecyDiagramEngine.mount !== "function")
      return `Diagram engine not loaded — build <code class="inline">diagram-engine</code> (<code class="inline">npm run build</code>) and copy the bundle to <code class="inline">ui/vendor/specy-diagram-engine.js</code>.`;
    let known = [];
    try { known = typeof SpecyDiagramEngine.knownMetamodels === "function" ? SpecyDiagramEngine.knownMetamodels() || [] : []; } catch (e) { known = []; }
    if (!known.includes("domain-instance"))
      return `The diagram engine bundle has no <code class="inline">domain-instance</code> renderer (it knows: ${known.map(k => `<code class="inline">${esc(k)}</code>`).join(", ") || "nothing"}) — rebuild <code class="inline">diagram-engine</code> (<code class="inline">npm run build</code>) and copy the bundle to <code class="inline">ui/vendor/specy-diagram-engine.js</code>.`;
    return null;
  }

  /* entity name → its class card in the Navigator's own parse of the organization
     (domain-parser.js, MODEL in app.js): the module class diagram's model id and
     the element id, so an instance links to its class. Empty when the Navigator
     has no data for this organization (the converter then emits no classRef). */
  function classRefsOf(orgId) {
    const refs = {};
    if (typeof SpecyDomainDiagrams === "undefined" || typeof MODEL === "undefined" || !MODEL || !Array.isArray(MODEL.organizations)) return refs;
    const o = MODEL.organizations.find(x => x.id === orgId);
    if (!o) return refs;
    for (const c of o.contexts || [])
      for (const m of c.modules || [])
        for (const el of m.elements || []) {
          if (!INSTANCE_KINDS.has(el.kind) || refs[el.name]) continue;   // first wins, as INDEX does
          refs[el.name] = { modelId: SpecyDomainDiagrams.moduleModelId(m, c, orgId), elementId: el.id };
        }
    return refs;
  }

  /* an identity the dropdown (first INSTANCE_LIMIT) does not list: found in the root's table */
  function instanceById(root, id, model) {
    const t = S.dataset.tables.find(x => x.name === root.table);
    const idCol = t ? identityColumn(t) : null;
    if (!idCol) return null;
    const row = t.rows.find(r => String(r[idCol.name]) === String(id));
    if (!row) return null;
    let label = "";
    try { label = SpecyInstanceDiagrams.labelOf(row, t, model) || ""; } catch (e) { label = ""; }
    const stateCol = t.columns.find(c => c.role === "state");
    return { id: row[idCol.name], label: label || `${root.entity} #${String(id).slice(0, 4)}`, state: stateCol ? row[stateCol.name] : undefined };
  }

  const instancesCard = (bar, body) => `<div class="card synth-instances-card"><div class="synth-instances-bar"><span class="synth-instances-title">Instances</span>${bar || ""}</div>${body}</div>`;
  const missingHtml = msg => `<div class="synth-instances-body"><div class="diagram-missing">${msg}</div></div>`;

  function renderInstances() {
    disposeInstances();
    const el = document.getElementById("synth-instances");
    if (!el) return;
    const d = ready(S.orgId);
    if (!S.dataset || !d) { el.innerHTML = ""; return; }
    const missing = instancesMissing();
    if (missing) { el.innerHTML = instancesCard("", missingHtml(missing)); return; }
    const I = S.instances, model = d.model;
    const roots = datasetRoots();
    if (I.rootsError) { el.innerHTML = instancesCard("", missingHtml(`Could not list the instances: ${esc(I.rootsError.message || I.rootsError)}`)); return; }
    if (!roots.length) { el.innerHTML = instancesCard("", missingHtml("No entity of this dataset can be the root of a lens: nothing to draw.")); return; }
    const root = roots.find(r => r.entity === I.root) || roots.find(r => r.kind === "aggregate") || roots.find(r => r.hasMachine) || roots[0];
    I.root = root.entity;
    let instances, current = null;
    try {
      instances = SpecyInstanceDiagrams.instancesOf(S.dataset, model, root.entity, { limit: INSTANCE_LIMIT }) || [];
      if (I.id != null) {
        current = instances.find(x => String(x.id) === String(I.id)) || instanceById(root, I.id, model);
        if (!current) I.id = null;   // not in this dataset (another seed, another table): back to "first N"
      }
    } catch (e) {
      console.error("instances of " + root.entity + " failed:", e);
      el.innerHTML = instancesCard("", missingHtml(`Could not list the instances of <code class="inline">${esc(root.entity)}</code>: ${esc(e && e.message ? e.message : e)}`));
      return;
    }
    I.selection = null;
    el.innerHTML = instancesCard(controlsHtml(roots, root, instances, current),
      `<div id="synth-instances-host" class="synth-instances-host"></div><div id="synth-instances-sel" class="synth-instances-sel">${selectionHtml(null)}</div>`);
    const host = document.getElementById("synth-instances-host");
    let file;
    try {
      const classRefs = classRefsOf(S.orgId);
      const opts = { root: root.entity, depth: I.depth, explodeValues: !!I.explodeValues, history: !!I.history, checks: !!I.checks, classRefs };
      if (current) opts.ids = [current.id]; else opts.count = I.count;
      if (classRefs[root.entity]) opts.classModelId = classRefs[root.entity].modelId;
      if (typeof KINDS !== "undefined" && KINDS) opts.kinds = KINDS;
      file = SpecyInstanceDiagrams.instanceDiagram(S.dataset, model, opts);
    } catch (e) {
      console.error("instance diagram of " + root.entity + " failed:", e);
      host.innerHTML = `<div class="diagram-missing">Could not build the lens on <code class="inline">${esc(root.entity)}</code>: ${esc(e && e.message ? e.message : e)}</div>`;
      return;
    }
    I.file = file; I.modelId = file && file.model ? file.model.id : null;
    try {
      I.handle = mountInstances(host, file, {
        interactive: false, selectable: true, wheel: "page", autoHeight: true, fitView: true, logo: false,
        storagePrefix: I.modelId || undefined,
        onSelect: (ref, node) => setInstanceSelection(node),
        onNavigate: (ref, node) => centerLensOn(node),
      });
    } catch (e) {
      console.error("instance diagram mount failed for " + I.modelId + ":", e);
      host.innerHTML = `<div class="diagram-missing">Could not render diagram <code class="inline">${esc(I.modelId)}</code>: ${esc(e && e.message ? e.message : e)}</div>`;
    }
  }

  function controlsHtml(roots, root, instances, current) {
    const I = S.instances;
    const rootOpts = roots.map(r => `<option value="${esc(r.entity)}"${r.entity === root.entity ? " selected" : ""}>${esc(r.entity)} · ${fmt(r.count)} row${r.count === 1 ? "" : "s"}</option>`).join("");
    const label = x => `${esc(x.label)}${x.state ? ` · ${esc(x.state)}` : ""}`;
    let instOpts = `<option value=""${current ? "" : " selected"}>first ${I.count}</option>`;
    if (current && !instances.some(x => String(x.id) === String(current.id))) instOpts += `<option value="${esc(String(current.id))}" selected>${label(current)}</option>`;
    instOpts += instances.map(x => `<option value="${esc(String(x.id))}"${current && String(x.id) === String(current.id) ? " selected" : ""}>${label(x)}</option>`).join("");
    const more = root.count > instances.length ? `<span class="synth-ctl-hint" title="The dropdown lists the first ${INSTANCE_LIMIT}; click a row of the ${esc(root.table)} preview above to open any other">${fmt(instances.length)} of ${fmt(root.count)} listed</span>` : "";
    const check = (key, text, title) => `<label class="synth-ctl check" title="${esc(title)}"><input type="checkbox" data-inst="${key}"${I[key] ? " checked" : ""}/>${text}</label>`;
    return `<label class="synth-ctl">Root <select data-inst="root" aria-label="Root entity">${rootOpts}</select></label>
      <label class="synth-ctl">Instance <select data-inst="id" aria-label="Instance">${instOpts}</select></label>${more}
      <label class="synth-ctl" title="How many instances side by side when “first N” is selected">N <input type="number" data-inst="count" min="1" max="${INSTANCE_MAX_COUNT}" value="${I.count}"${current ? " disabled" : ""} aria-label="Number of instances" /></label>
      <label class="synth-ctl" title="Reference hops drawn as full cards; past the depth an instance is a dashed ghost">Depth <select data-inst="depth" aria-label="Depth">${[1, 2].map(n => `<option value="${n}"${I.depth === n ? " selected" : ""}>${n}</option>`).join("")}</select></label>
      ${check("explodeValues", "explode values", "A card per value instance (Money, Address…) linked to its owner, instead of the compact text in the row")}
      ${check("history", "history", "The walk of the state machine (synthy_transitions) as a compartment of the card")}
      ${check("checks", "checks", "Derivations and invariants evaluated on the instance, ✓ or ✗")}`;
  }

  /* ---- the line under the diagram: what the clicked card is ---- */
  function setInstanceSelection(node) {
    const I = S.instances;
    I.selection = node ? describeNode(node) : null;
    const el = document.getElementById("synth-instances-sel");
    if (el) el.innerHTML = selectionHtml(I.selection);
  }
  /* what a node of the lens is (contract §9 node data): an instance card, the
     boundary box of an aggregate, or a ghost past the depth */
  function describeNode(node) {
    const d = node.data || {}, type = node.type || "";
    const boundary = type === "aggregate-boundary", ghost = type === "ghost-card";
    const entity = String(d.of || (boundary ? d.subtitle : "") || (ghost ? d.module : "") || "");
    const kind = boundary ? String(d.kindLabel || "Aggregate")
      : String(d.kindTitle || (d.kind && typeof KINDS !== "undefined" && KINDS && KINDS[d.kind] ? KINDS[d.kind].title : "") || "");
    const ref = d.classRef && d.classRef.elementId ? d.classRef : null;
    const elId = String(d.modelRef && d.modelRef.elementId ? d.modelRef.elementId : node.id || "").replace(/^(ghost|boundary):/, "");
    const identity = entity && elId.startsWith(entity + ":") ? elId.slice(entity.length + 1) : null;
    return { name: String(d.name || node.id || ""), entity, kind, ref, identity, boundary, ghost };
  }
  function selectionHtml(sel) {
    if (!sel) return `<span class="synth-sel-hint">Click a card to see what it is an instance of and open its class; double-click an instance to make it the root of the lens.</span>`;
    const I = S.instances;
    const name = `<span class="synth-sel-name">«${esc(sel.name)}»</span>`;
    const cls = sel.entity ? `<b>${esc(sel.entity)}</b>${sel.kind ? ` (${esc(sel.kind)})` : ""}` : "";
    const entity = sel.entity ? `<b>${esc(sel.entity)}</b>` : "";
    const text = sel.boundary
      ? (sel.kind === "Aggregate" ? `${name} is the boundary of ${cls || "an aggregate instance"}` : `${name} is the boundary of ${entity || "an instance"} and its owned parts`)
      : sel.ghost ? `${name} is an instance of ${cls || "an entity"}, outside the lens`
      : `${name} is an instance of ${cls || "a class"}`;
    const links = [];
    if (sel.ref && typeof INDEX !== "undefined" && INDEX && INDEX[sel.ref.elementId])
      links.push(`<a class="synth-link" href="#${esc(sel.ref.elementId)}" data-goto="${esc(sel.ref.elementId)}" title="Open ${esc(sel.entity)} in the Domain Navigator">open the class ↗</a>`);
    const isCurrent = I.id != null && I.root === sel.entity && String(I.id) === String(sel.identity);
    if (sel.identity != null && isRootEntity(sel.entity) && !isCurrent)
      links.push(`<a class="synth-link" href="#" data-synth="lens" data-root="${esc(sel.entity)}" data-id="${esc(sel.identity)}" title="Draw the lens around this instance">make it the root ↗</a>`);
    return text + (links.length ? ` — ${links.join(" · ")}` : "");
  }
  /* double-click on a card (onNavigate): the lens re-centres on that instance */
  function centerLensOn(node) {
    const sel = node ? describeNode(node) : null;
    if (!sel || sel.identity == null || !isRootEntity(sel.entity)) return;
    showInstance(sel.entity, sel.identity, false);
  }
  /* a preview row, a "make it the root" link or a double-click: that instance becomes the lens */
  function showInstance(root, id, scroll) {
    if (!root || id === undefined || id === null) return;
    const I = S.instances;
    I.root = root; I.id = String(id);
    renderTables();      // the row is marked when its table is the root's
    renderInstances();
    if (scroll) { const card = document.getElementById("synth-instances"); if (card) card.scrollIntoView({ behavior: "smooth", block: "start" }); }
  }
  function onInstanceControl(ctl) {
    const I = S.instances, key = ctl.dataset.inst;
    switch (key) {
      case "root": I.root = ctl.value; I.id = null; break;
      case "id": I.id = ctl.value === "" ? null : ctl.value; break;
      case "count": { const n = Math.round(Number(ctl.value)); if (Number.isFinite(n)) I.count = Math.min(INSTANCE_MAX_COUNT, Math.max(1, n)); break; }
      case "depth": I.depth = Number(ctl.value) === 2 ? 2 : 1; break;
      case "explodeValues": case "history": case "checks": I[key] = !!ctl.checked; break;
      default: return;
    }
    if (key === "root" || key === "id") renderTables();
    renderInstances();
  }

  /* ---- events (document-level, so re-rendering never loses them) ---- */
  document.addEventListener("click", e => {
    if (typeof state === "undefined" || state.view !== "synth") return;
    const b = e.target.closest("[data-synth]");
    if (!b) return;
    const act = b.dataset.synth;
    if (act === "csv" || act === "certjson" || act === "lens") e.preventDefault();
    switch (act) {
      case "open": openScenario(b.dataset.name); runCheck(); refresh(); renderContextSelectIfAny(); break;
      case "new": newScenario(); renderContextSelectIfAny(); break;
      case "starter": resetToStarter(); break;
      case "import": { const input = document.getElementById("synth-import"); if (input) { input.value = ""; input.click(); } break; }
      case "tosynth": convertToSynth(); break;
      case "download": downloadScenario(b.dataset.format); break;
      case "delete": deleteScenario(); renderContextSelectIfAny(); break;
      case "generate": doGenerate(); break;
      case "verify": doVerify(); break;
      case "zip": downloadZip(); break;
      case "cancel": if (S.cancel) S.cancel(); break;
      case "csv": downloadCsv(b.dataset.name); break;
      case "certjson": downloadCertificate(); break;
      case "table": S.table = b.dataset.name; renderTables(); break;
      case "question": S.open.has(b.dataset.id) ? S.open.delete(b.dataset.id) : S.open.add(b.dataset.id); renderCert(); break;
      case "instance": case "lens": showInstance(b.dataset.root, b.dataset.id, true); break;
      default: break;
    }
  });
  document.addEventListener("input", e => {
    if (e.target && e.target.id === "synth-editor") onEdit(e.target.value);
  });
  document.addEventListener("change", e => {
    if (e.target && e.target.id === "synth-name") { renameScenario(e.target.value); renderContextSelectIfAny(); renderTreeIfSynth(); }
    if (e.target && e.target.id === "synth-import") importFile(e.target.files && e.target.files[0]);
    if (e.target && e.target.id === "synth-history") setHistory(e.target.value);
    const ctl = e.target && e.target.closest ? e.target.closest("[data-inst]") : null;
    if (ctl) onInstanceControl(ctl);
  });
  function renderContextSelectIfAny() { if (typeof renderContextSelect === "function" && typeof state !== "undefined" && state.view === "synth") renderContextSelect(); }

  return { renderTree, renderMain, selectOptions, onSelect, parsedDomain, state: S };
})();

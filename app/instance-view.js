/* Instance view — the model and its instances side by side (MODEL_TO_INSTANCES.md, phase 2).

   In the Domain Diagram tab (one module, or every concept of a context), a pane opens beside the
   class diagram and draws instances of the model as a UML object diagram:
     - the class cards of entities, aggregates and read-only entities declare a "Show instances"
       action (the engine's declared node actions, DERIVED-DIAGRAMS.md §7), and the diagram bar has
       a "Show instances" button for the selected class card: two clicks from a class to its
       instances;
     - the pane draws one generation (GENERATION-METAMODEL.md), chosen in its picker: made on the
       fly in the page (the starter scenario synthy derives from the model, a fixed seed,
       Synthy.toGeneration; nothing is stored), or a named generation file next to the models
       (serve.sh: GET api/generations, behind `generationStore`). A dataset is drawn through a lens
       (the first N instances of a class, or one instance, and a depth of reference hops); a story
       is drawn whole, with its bounded contexts and its own `view`;
     - the drawing is generation-to-diagram.js (SpecyGenerationDiagrams.generationDiagram) on the
       model parsed in the page by the Langium bundle, the parse synth-view.js already keeps
       (SpecySynth.parsedDomain); the engine mounts it read-only (selectable);
     - selection is synchronized both ways: an instance card selects and frames its class card
       (`classRef`, the class diagram's `focus`; when the class lives in another module or context,
       the class diagram moves there); a class card lists the instances of it the generation holds,
       and the one picked is framed in the instance diagram;
     - a banner says what is on screen: synthetic data, which generation and how it was made, the
       generator's warnings and the converter's diagnostics behind a count, and "stale" when the
       generation's model.digest is not the digest of the model parsed in the page;
     - the place survives a reload: the route `#concepts:<mod|ctx>:<id>/instances/<generation>
       [/<Class>[/<Entity>:<id>]]` (app.js applyHash / diagramHash call takeRoute / applyRoute /
       routeSuffix).

   The pane element and its engine mount outlive a re-render of the class diagram (a toggle, the
   class diagram moving to another module): app.js re-creates the split, afterClassMount puts the
   pane back. The mount is disposed when the Domain Diagram tab is left, the pane is closed or the
   organization changes. Exposed as window.SpecyInstanceView. */
const SpecyInstanceView = (() => {
  const STARTER = "starter";          // the generation made on the fly: the route's name for it
  const SEED = 42;                    // the starter's seed: the same instances on every load
  const LISTED = 50;                  // instances listed in the picker; the count says how many there are
  const MAX_COUNT = 12;               // "first N" side by side (generation-to-diagram.js MAX_ROOTS)
  const CLASS_KINDS = new Set(["entity", "aggregate", "readonly-entity"]);
  const PREFS_KEY = "specy-navigator:instances";             // { count, depth, width }
  const SOURCE_KEY = "specy-navigator:instances-source";     // { orgId: generation last opened }
  const GENERATIONS_API = "api/generations";
  const LABEL_WORDS = ["name", "title", "label", "reference", "number", "code", "email"];

  /* ---- browser storage: reader preferences, never data ---- */
  const readJson = (key, dflt) => { try { const v = JSON.parse(localStorage.getItem(key) || "null"); return v && typeof v === "object" ? v : dflt; } catch (e) { return dflt; } };
  const writeJson = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* private mode: lasts the session */ } };
  const prefs = Object.assign({ count: 3, depth: 1, width: 0 }, readJson(PREFS_KEY, {}));
  const savePrefs = () => writeJson(PREFS_KEY, prefs);
  const defaultSource = orgId => readJson(SOURCE_KEY, {})[orgId] || STARTER;
  const keepSource = (orgId, source) => { const all = readJson(SOURCE_KEY, {}); all[orgId] = source; writeJson(SOURCE_KEY, all); };

  const V = {
    stubs: {},             // orgId → { promise, files, host }: the written stubs beside the model (phase 8)
    orgId: null,
    open: false,
    source: null,          // STARTER | the name of a stored generation
    cls: null,             // { id: Navigator element id | null, name } of the class looked at
    inst: null,            // key <Entity>:<id> of the instance looked at
    lens: { root: null, ids: null },   // dataset: the first N of `root`, or the instances `ids` (keys)
    target: null,          // what to show once the generation is drawn: { kind: "class", cls, soft? } | { kind: "instance", key }
    restore: false,        // a route was applied: frame its class in the class diagram once drawn
    pendingClass: null,    // element id to frame once the class diagram is drawn again elsewhere
    ownFocus: null,        // node id this view focused: its onSelect is not a reader's choice
    selection: null,       // describe() of the selected instance card
    locale: "en",          // how the values are written (the view's `locale`)
    lensFromView: false,   // the lens is the one the generation's view stores
    tests: null,           // the Export tests… form: { from, to, sequence, message, bad }
    saving: null,          // the Save as… form: { phase: form | confirm | changed | writing | done, name, title, message, bad }
    editing: false,        // the Edit switch: the diagram mounted with `edit: true` (§11)
    mountedEdit: false,    // what the mounted diagram was mounted with
    picker: null,          // the reference picker open for a `pick` request
    keepModelId: null,     // { id, lens }: an edit widened the lens, the same diagram drawn again in place
    expanded: { warnings: false, problems: false },   // the lists the banner opens
    domains: {},           // orgId → { status, model, digest, error, promise }
    gens: {},              // `${orgId}|${source}` → { status, phase, gen, index, entry, problems, error, source }
    entries: [],           // the stored generations the server lists (every model)
    listing: null,         // the promise of that list
    pane: null,            // the pane element (kept across re-renders of the class diagram)
    handle: null, file: null, diagnostics: [], drawn: null, drawError: null,
    classHandle: null, classFile: null,
  };

  /* ---- what app.js provides (classic scripts: one global scope, read at call time) ---- */
  const curOrg = () => (typeof org === "function" ? org() : null);
  const index = () => (typeof INDEX !== "undefined" ? INDEX : {});
  const syncHash = () => { if (typeof syncDiagramHash === "function") syncDiagramHash(); };
  const later = fn => setTimeout(fn, 0);   // out of the engine's own callbacks before mounting or unmounting a root
  const fmt = n => Number(n).toLocaleString("en-US");
  const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many || one + "s"}`;
  const day = iso => String(iso || "").slice(0, 10);
  const words = s => String(s || "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  const enc = s => encodeURIComponent(String(s)).replace(/%3A/gi, ":");
  const fileStem = f => String(f || "").split(/[\\/]/).pop().replace(/\.[^.]+$/, "");

  /* ============ stored generations: the one place that knows where they come from ============
     Local: serve.sh lists every *.generation.json next to the models, serves each one, and writes
     `<model>.generations/<name>.generation.json` (from this machine only). The hosted Worker can
     answer the same requests later; until then the list is empty and a write says it is refused. */
  const fetchOpts = () => (typeof NO_CACHE !== "undefined" ? NO_CACHE : { cache: "no-cache" });
  const apiPath = p => `${GENERATIONS_API}/${String(p).split("/").map(encodeURIComponent).join("/")}`;
  const generationStore = {
    async list() {
      const res = await fetch(GENERATIONS_API, fetchOpts());
      if (!res.ok) return [];
      const body = await res.json();
      return (Array.isArray(body && body.generations) ? body.generations : []).filter(e => e && e.name && e.path);
    },
    /* → { doc, etag }: the document and the ETag of its bytes, for an overwrite that must not lose
       a change made since (If-Match) */
    async read(entry) {
      const res = await fetch(apiPath(entry.path), fetchOpts());
      if (!res.ok) throw new Error(`could not read ${entry.path}: HTTP ${res.status}`);
      return { etag: res.headers.get("ETag") || entry.etag || null, doc: await res.json() };
    },
    /* → { created, entry, etag }, or { exists: true } (a new file asked, one is there), or
       { changed: true } (the file is no longer the one read: `etag` given). Without `etag` and
       `overwrite`, only a new file is written. */
    async write(path, doc, { overwrite = false, etag = null } = {}) {
      const guard = etag ? { "If-Match": etag } : overwrite ? {} : { "If-None-Match": "*" };
      const headers = Object.assign({ "Content-Type": "application/json" }, fetchOpts().headers || {}, guard);
      const res = await fetch(apiPath(path), { method: "PUT", headers, body: JSON.stringify(doc, null, 2) + "\n" });
      let body = null;
      try { body = await res.json(); } catch (e) { body = null; }
      if (res.status === 412) return body && body.reason === "changed" ? { changed: true } : { exists: true };
      if (!res.ok) throw new Error(body && body.error ? body.error : `the server does not store generations here (HTTP ${res.status})`);
      return { created: !!body.created, entry: body.entry, etag: res.headers.get("ETag") || (body.entry && body.entry.etag) || null };
    },
  };
  const writablePath = (orgId, name) => `${orgId}.generations/${name}.generation.json`;
  const isWritable = (entry, orgId) => !!entry && entry.path === writablePath(orgId, entry.name);
  const refreshListing = () => { V.listing = null; return listing(); };
  function listing() {
    if (!V.listing) V.listing = generationStore.list().then(list => { V.entries = list; return list; },
      e => { console.warn("could not list the generations:", e); V.entries = []; return []; });
    return V.listing;
  }
  const matchesOrg = (e, orgId) => !!e.model && (e.model.id === orgId || fileStem(e.model.file) === orgId);
  const entriesFor = orgId => V.entries.filter(e => matchesOrg(e, orgId));

  /* ============ the model, parsed in the page (synth-view.js's parse and cache) ============ */
  function domainFor(orgId) {
    let d = V.domains[orgId];
    if (d) return d;
    d = V.domains[orgId] = { status: "loading" };
    if (typeof SpecySynth === "undefined" || typeof SpecySynth.parsedDomain !== "function") {
      d.status = "error"; d.error = "the model parser is not loaded (synth-view.js, vendor/specy-domain-langium.js)";
      d.promise = Promise.resolve(d);
      return d;
    }
    d.promise = SpecySynth.parsedDomain(orgId).then(r => {
      if (r && r.model) {
        d.model = r.model;
        try { d.digest = typeof Synthy !== "undefined" && typeof Synthy.modelDigest === "function" ? Synthy.modelDigest(r.model) : null; }
        catch (e) { console.warn("model digest failed:", e); d.digest = null; }
        d.status = "ready";
        /* its written stubs, read once: the report and the menus name them */
        stubsFor(orgId).then(s => { if (s && s.host && V.orgId === orgId) { try { renderParts(); } catch (e) { /* not drawn yet */ } } });
      } else if (r && r.missing) {
        d.status = "error"; d.error = r.reason || "this organization has no .domain source: instances need the .domain file the server serves";
      } else {
        const first = r && (r.diagnostics || []).find(x => x.severity === "error");
        d.status = "error"; d.error = `the .domain does not parse${first ? ` (${first.line}:${first.column} ${first.message})` : ""}`;
      }
      return d;
    }, e => { d.status = "error"; d.error = String(e && e.message || e); return d; });
    d.promise.then(onLoaded);
    return d;
  }

  /* ============ a generation: made on the fly, or read from a file ============ */
  const genKey = (orgId, source) => `${orgId}|${source}`;
  const currentGen = () => (V.orgId && V.source ? V.gens[genKey(V.orgId, V.source)] || null : null);
  /* A generation record `g`:
       status   loading | ready | error | stale-recipe (a stored recipe written for another version of
                the model: generated again only when the reader asks) | conflicts (the recipe no longer
                fits the model: the generator's conflicts instead of instances)
       gen      the document drawn, individuals included (made in the page, or the file as it is)
       stored   the document as stored (null for the starter); entry its listing entry
       recipeOnly  the stored form is the recipe: the instances are generated again in the page
       inline   the scenario the instances were generated from (stored inline in the recipe) */
  const hasIndividuals = doc => Array.isArray(doc && doc.individuals) && doc.individuals.length > 0;
  const RECIPE_TOOL = "specy-synthy";
  function generationFor(orgId, source) {
    const key = genKey(orgId, source);
    if (V.gens[key]) return V.gens[key];
    const g = V.gens[key] = { status: "loading", phase: "model", source };
    (async () => {
      try {
        const d = await domainFor(orgId).promise;
        if (source === STARTER) {
          if (d.status !== "ready") throw new Error(d.error);
          /* the CLI's starter beside the model, when it pins the model on screen: opened as it is */
          const file = await starterFile(orgId, d);
          if (file && file.doc) Object.assign(g, { gen: file.doc, fromFile: file.path, inline: ((file.doc.recipe || {}).scenario || {}).inline, recipeOnly: true });
          else {
            if (file && file.note) g.starterNote = file.note;
            await generating(g);
            /* exact, as the CLI writes it, off the page's thread: the re-execution of a large plan takes seconds */
            const inWorker = typeof Worker !== "undefined" && typeof Synthy !== "undefined" && Synthy.interpreter && typeof Synthy.interpreter.exactOption === "function";
            Object.assign(g, inWorker ? await starterInWorker(g, orgId, d.model) : starterGeneration(orgId, d.model), { recipeOnly: true });
          }
        } else {
          g.phase = "reading"; onLoaded();
          const find = list => list.find(e => e.name === source && matchesOrg(e, orgId)) || list.find(e => e.name === source) || null;
          g.entry = find(await listing()) || find(await refreshListing());   // a file written since the list was read
          if (!g.entry) throw new Error(`no stored generation named “${source}” next to the models`);
          const read = await generationStore.read(g.entry);
          g.stored = read.doc; g.etag = read.etag;
          g.problems = documentProblems(g.stored);
          if (d.status !== "ready") throw new Error(d.error);
          if (hasIndividuals(g.stored)) g.gen = g.stored;   // a story, or a dataset stored with its instances: drawn as it is
          else {
            const r = g.stored.recipe || {};
            if (r.tool !== RECIPE_TOOL || !r.scenario || !r.scenario.inline)
              throw new Error(`“${source}” holds no instances, and its recipe (${r.tool || "no tool"}) is not one this page can run: it needs ${RECIPE_TOOL} with the scenario inline`);
            g.recipeOnly = true;
            g.inline = r.scenario.inline;
            if (g.stored.model && g.stored.model.digest && d.digest && g.stored.model.digest !== d.digest) { g.status = "stale-recipe"; onLoaded(); return; }
            await generating(g);
            Object.assign(g, (({ gen, skipped }) => ({ gen, skipped }))(fromRecipe(orgId, d.model, g.stored)));
          }
        }
        g.index = indexGeneration(g.gen, d.model);
        g.status = "ready";
        if (g.starterNote) g.notice = { ok: false, text: g.starterNote };
      } catch (e) {
        if (e && e.cancelled) { g.status = "cancelled"; }
        else if (e && Array.isArray(e.conflicts)) { g.status = "conflicts"; g.conflicts = e.conflicts; }
        else { g.status = "error"; g.error = String(e && e.message || e); console.warn(`generation ${source} of ${orgId}:`, e); }
      }
      onLoaded();
    })();
    return g;
  }
  /* <model>.generations/starter.generation.json written by `synthesis generation`: used when it holds instances and
     pins the model on screen (its digest); else ignored, and the note says why */
  async function starterFile(orgId, d) {
    const path = writablePath(orgId, STARTER);
    const entry = (await listing()).find(e => e.path === path);
    if (!entry) return null;
    let doc;
    try { doc = (await generationStore.read(entry)).doc; } catch (e) { return { note: `${path} could not be read (${e.message}): the starter is generated in the page.` }; }
    const digest = doc && doc.model && doc.model.digest;
    if (!hasIndividuals(doc)) return { note: `${path} holds no instances: the starter is generated in the page.` };
    if (!digest || !d.digest || digest !== d.digest)
      return { note: `${path} was written for another version of the model (its digest ${digest ? `${digest.slice(0, 12)}…` : "none"}, the model on screen ${d.digest ? `${d.digest.slice(0, 12)}…` : "unknown"}): the starter is generated in the page instead.` };
    return { doc, path };
  }
  /* The starter generated in a Web Worker that loads this page's synthy: the plan, then the planned history run
     through the interpreter (exactOption, as `synthesis generation` does); its phases posted back, Cancel terminating it */
  const STARTER_WORKER = `importScripts(SYNTHY_URL);
self.onmessage = function (e) {
  var model = e.data.model, inline = e.data.inline, opts = e.data.opts;
  try {
    var ds;
    try { ds = Synthy.generate(model, Synthy.readScenario(JSON.stringify(inline), { format: "json" })); }
    catch (x) { self.postMessage({ error: String(x && x.message || x), conflicts: x && x.conflicts || null }); return; }
    var planned = Synthy.toGeneration(ds, model, opts);
    self.postMessage({ planned: { steps: (planned.log || []).length, individuals: (planned.individuals || []).length } });
    /* emitted as the CLI does, toGeneration with { exact }: its recipe then says history "exact", so that it is produced again as such */
    var exact = {}; for (var k in opts) exact[k] = opts[k]; exact.exact = Synthy.interpreter.exactOption(model, inline);
    self.postMessage({ gen: Synthy.toGeneration(ds, model, exact) });
  } catch (x) { self.postMessage({ error: String(x && x.message || x) }); }
};`;
  function starterInWorker(g, orgId, model) {
    const derived = Synthy.starterScenario(model, { seed: SEED });
    derived.domain = `${orgId}.domain`;
    const inline = canonical(Synthy.readScenario(Synthy.writeScenario(derived, "json"), { format: "json" }));
    checkScenario(model, inline);
    const o = curOrg();
    const opts = { name: STARTER, title: `Starter scenario of ${o ? o.name : orgId}`, description: "Generated in the page from the starter scenario synthy derives from the model: one population per entity, a fixed seed, its history run through the model.",
      model: { id: orgId, file: `${orgId}.domain` }, scenario: { inline }, createdBy: "Specy Navigator" };
    const script = document.querySelector('script[src*="vendor/synthy.js"]');
    const url = new URL(script ? script.getAttribute("src") : "vendor/synthy.js", location.href).href;
    return new Promise((resolve, reject) => {
      const w = new Worker(URL.createObjectURL(new Blob([STARTER_WORKER.replace("SYNTHY_URL", JSON.stringify(url))], { type: "text/javascript" })));
      const done = () => { w.terminate(); g.worker = null; clearInterval(g.progressTimer); g.cancel = null; };
      g.worker = w;
      g.progress = { started: Date.now(), planned: null };
      g.progressTimer = setInterval(() => tickProgress(g), 1000);
      onLoaded();   // the wait drawn again: the progress line and Cancel
      g.cancel = () => { done(); reject(Object.assign(new Error("cancelled"), { cancelled: true })); };
      w.onmessage = e => {
        if (e.data && e.data.planned) { g.progress.planned = e.data.planned; tickProgress(g); return; }
        done();
        if (e.data && e.data.error) reject(Object.assign(new Error(e.data.error), e.data.conflicts ? { conflicts: e.data.conflicts } : {}));
        else resolve({ gen: e.data.gen, inline });
      };
      w.onerror = e => { done(); reject(new Error(`the generation's Worker failed: ${e.message || "no message"}`)); };
      w.postMessage({ model, inline, opts });
    });
  }
  const progressText = g => {
    const s = Math.round((Date.now() - g.progress.started) / 1000), p = g.progress.planned;
    return p ? `Running the planned history through the model: ${fmt(p.steps)} steps, ${fmt(p.individuals)} instances… ${s} s` : `Planning the starter scenario… ${s} s`;
  };
  function tickProgress(g) {
    const el = V.pane && currentGen() === g ? V.pane.querySelector("[data-iv-progress]") : null;
    if (el && g.progress) el.textContent = progressText(g);
  }
  async function generating(g) {
    g.phase = "generating"; onLoaded();
    await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));   // "Generating…" is painted first
  }
  /* The scenario of a recipe, run in the page: checked first, as the Synthetic data tab does, so
     that a conflict or the browser cap is a list of conflicts, not a frozen page. */
  function checkScenario(model, inline) {
    if (typeof Synthy === "undefined") throw new Error("synthy is not loaded (vendor/synthy.js)");
    const scenario = Synthy.readScenario(JSON.stringify(inline), { format: "json" });
    const report = Synthy.check(model, scenario);
    const errors = (report && report.conflicts || []).filter(c => c.severity === "error");
    const caps = report && report.ok && report.summary && typeof Synthy.capsConflict === "function" ? Synthy.capsConflict(report.summary) : null;
    if (errors.length || caps || !report || !report.ok) throw Object.assign(new Error("the recipe does not fit the model"), { conflicts: caps ? [caps, ...errors] : errors });
    return scenario;
  }
  /* only the page's cap: what the model allows, produceAgain says */
  function capOf(model, inline) {
    if (typeof Synthy === "undefined" || typeof Synthy.capsConflict !== "function") return;
    let report;
    try { report = Synthy.check(model, Synthy.readScenario(JSON.stringify(inline), { format: "json" })); } catch (e) { return; }
    const caps = report && report.ok && report.summary ? Synthy.capsConflict(report.summary) : null;
    if (caps) throw Object.assign(new Error(caps.message || "the recipe is above what the page generates"), { conflicts: [caps] });
  }
  function runScenario(model, inline) {
    const scenario = checkScenario(model, inline);
    try { return Synthy.generate(model, scenario); }
    catch (e) { if (e && Array.isArray(e.conflicts)) throw Object.assign(new Error(e.message), { conflicts: e.conflicts }); throw e; }
  }
  /* an exact history, as `synthesis generation` writes it by default (phase 9): the planned history run through the
     interpreter, its log exact and its individuals the interpreter's; a bundle without it, the plan as generated */
  const exactFor = (model, inline) => { const I = typeof Synthy !== "undefined" ? Synthy.interpreter : null; return I && typeof I.exactOption === "function" ? { exact: I.exactOption(model, inline) } : {}; };
  /* the scenario as a recipe keeps it: the JSON document, keys in their canonical order */
  const canonical = s => (typeof Synthy.canonicalScenario === "function" ? Synthy.canonicalScenario(s) : JSON.parse(Synthy.writeScenario(s, "json")));
  /* The starter scenario of the model (one population per entity) with a fixed seed, as `synthy
     generation <model>` derives it, so that the page and the CLI make the same instances. */
  function starterGeneration(orgId, model) {
    const derived = Synthy.starterScenario(model, { seed: SEED });
    derived.domain = `${orgId}.domain`;
    const inline = canonical(Synthy.readScenario(Synthy.writeScenario(derived, "json"), { format: "json" }));
    const dataset = runScenario(model, inline);
    const o = curOrg();
    const gen = Synthy.toGeneration(dataset, model, Object.assign({
      name: STARTER,
      title: `Starter scenario of ${o ? o.name : orgId}`,
      description: "Generated in the page from the starter scenario synthy derives from the model: one population per entity, a fixed seed.",
      model: { id: orgId, file: `${orgId}.domain` },
      scenario: { inline },
      createdBy: "Specy Navigator",
    }, exactFor(model, inline)));
    return { gen, inline };
  }
  /* A stored recipe, generated again in the page against the model on screen, its patches
     replayed in order (GENERATION-METAMODEL.md, Replay): synthy's produceAgain, which names the
     generator's conflicts when the model no longer allows the recipe. The page's own cap (the rows a
     page generates) is checked first, so a recipe too large is refused rather than freezing the page.
     Returns { gen, skipped: [{ patch, reason }] }. */
  function fromRecipe(orgId, model, doc) {
    const inline = doc.recipe.scenario.inline;
    const file = doc.model && doc.model.file ? doc.model.file : `../${orgId}.domain`;
    if (typeof Synthy.produceAgain === "function") {
      capOf(model, inline);
      const r = Synthy.produceAgain(doc, indexOf(model), { model: { id: orgId, file } });
      if (!r.ok) {
        const conflicts = Array.isArray(r.conflicts) ? r.conflicts.slice().sort((x, y) => (x.severity === "error" ? 0 : 1) - (y.severity === "error" ? 0 : 1)) : [];
        if (!conflicts.some(c => c.severity === "error")) conflicts.unshift({ code: "SYN", severity: "error", message: r.reason || "the recipe gives no instances of this model" });
        throw Object.assign(new Error(r.reason), { conflicts });
      }
      return { gen: r.generation, skipped: r.skipped || [] };
    }
    /* a bundle without produceAgain: the instances only, the patches not replayed (said in the banner) */
    const gen = Synthy.toGeneration(runScenario(model, inline), model, Object.assign({
      name: doc.name, title: doc.title, description: doc.description, createdAt: doc.createdAt, createdBy: doc.createdBy,
      model: { id: orgId, file }, scenario: { inline },
    }, exactFor(model, inline)));
    if (doc.view) gen.view = doc.view;
    const unplayed = (doc.patches || []).map((p, i) => ({ patch: i, reason: "this page's synthy cannot replay edits (no produceAgain)" }));
    if (doc.patches && doc.patches.length) gen.patches = doc.patches;
    return { gen, skipped: unplayed };
  }
  /* one DomainIndex per model, for synthy's functions that take one (describePath is called per row) */
  const indexes = new WeakMap();
  const indexOf = model => {
    if (typeof Synthy === "undefined" || typeof Synthy.DomainIndex !== "function") return model;
    if (!indexes.has(model)) indexes.set(model, new Synthy.DomainIndex(model));
    return indexes.get(model);
  };
  /* The reader asked: a stale recipe is generated against the model on screen, and its file is
     updated (same name, the model's new digest). A recipe that no longer fits shows its conflicts. */
  async function regenerateStale() {
    const g = currentGen(), d = domainFor(V.orgId);
    if (!g || g.status !== "stale-recipe" || d.status !== "ready") return;
    g.status = "loading";
    await generating(g);
    try {
      Object.assign(g, (({ gen, skipped }) => ({ gen, skipped }))(fromRecipe(V.orgId, d.model, g.stored)));
      g.index = indexGeneration(g.gen, d.model);
      g.rules = null;
      g.status = "ready";
    } catch (e) {
      if (e && Array.isArray(e.conflicts)) { g.status = "conflicts"; g.conflicts = e.conflicts; }
      else { g.status = "error"; g.error = String(e && e.message || e); }
      update();
      return;
    }
    /* the recipe form of what was produced: the new digest, the patches with what no longer applies marked */
    const doc = recipeDocument(g, { name: g.stored.name, title: g.stored.title, view: g.stored.view, keepCreated: true });
    try {
      if (!isWritable(g.entry, V.orgId)) throw new Error(`${g.entry.path} is not in ${V.orgId}.generations/: save it there to keep the new recipe`);
      const res = await generationStore.write(g.entry.path, doc, { etag: g.etag, overwrite: !g.etag });
      if (res.changed) throw new Error(`${g.entry.path} changed since it was opened: reload it first`);
      g.stored = doc; g.entry = res.entry || g.entry; g.etag = res.etag || g.etag;
      g.notice = { ok: true, text: `Generated again against this model; ${g.entry.path} now records its digest.` };
      refreshListing().then(() => { if (V.pane) renderHead(); });
    } catch (e) {
      g.notice = { ok: false, text: `Generated again against this model, but the file was not updated: ${String(e && e.message || e)}` };
    }
    update();
  }
  /* the schema and the rules of the document (the Langium bundle), for a generation read from a file */
  function documentProblems(gen) {
    if (typeof SpecyDomainLangium === "undefined" || typeof SpecyDomainLangium.validateGeneration !== "function") return [];
    try {
      return SpecyDomainLangium.validateGeneration(gen).filter(x => x.severity === "error" || x.severity === "warning")
        .map(x => ({ severity: x.severity, code: x.code || x.source || "schema", where: "", message: x.message }));
    } catch (e) { console.warn("generation validation failed:", e); return []; }
  }

  /* Every individual of a generation, owned ones included, by class name and by key, with the
     label and the state the cards show (the label as generation-to-diagram.js derives it). */
  function indexGeneration(gen, domain) {
    const G = SpecyGenerationDiagrams;
    const M = G.indexModel(domain);
    const stateFields = new Map();
    const byName = new Map(), byKey = new Map(), tops = new Map();
    const labelOf = (ind, cls) => {
      if (typeof ind.$label === "string" && ind.$label) return ind.$label;
      if (cls) {
        const paths = [];
        const visit = (c, obj, prefix) => {
          for (const f of c.def.fields || []) {
            const v = obj ? obj[f.name] : undefined;
            const t = M.typeOf(f.type);
            if (t.coll || t.map) continue;
            if (t.name === "string" || t.name === "text") { if (typeof v === "string" && v.trim()) paths.push({ segs: prefix.concat(f.name), text: v.trim() }); continue; }
            const vc = M.resolve(t.name, c.context);
            if (vc && vc.kind === "value" && v && typeof v === "object" && !Array.isArray(v) && prefix.length < 4) visit(vc, v, prefix.concat(f.name));
          }
        };
        visit(cls, ind, []);
        for (const w of LABEL_WORDS) { const hit = paths.find(p => p.segs.some(s => String(s).toLowerCase() === w)); if (hit) return hit.text; }
      }
      return `${words(ind.$entity)} #${String(ind.$id).slice(0, 8)}`;
    };
    const stateOf = (ind, cls) => {
      const sm = cls && (cls.def.stateMachines || [])[0];
      if (!sm) return undefined;
      if (!stateFields.has(cls)) stateFields.set(cls, M.stateFieldOf(cls, sm) || null);
      const f = stateFields.get(cls), v = f ? ind[f.name] : undefined;
      return v === null || v === undefined ? undefined : String(v);
    };
    const visit = (ind, top, askingContext) => {
      if (!ind || typeof ind !== "object" || !("$entity" in ind)) return;
      const context = ind.$context || askingContext;
      const cls = (ind.$context && M.classes.get(`${ind.$context}/${ind.$entity}`)) || M.resolve(ind.$entity, context);
      const item = { key: G.keyOf(ind), entity: ind.$entity, id: ind.$id, $context: ind.$context, context: cls ? cls.context : context,
        top: top ? top.key : null, label: labelOf(ind, cls), state: stateOf(ind, cls) };
      if (!byKey.has(item.key)) byKey.set(item.key, item);
      if (!byName.has(item.entity)) byName.set(item.entity, []);
      byName.get(item.entity).push(item);
      if (!top) tops.set(item.entity, (tops.get(item.entity) || 0) + 1);
      for (const [k, v] of Object.entries(ind))
        if (k[0] !== "$" && Array.isArray(v)) for (const x of v) if (x && typeof x === "object" && "$entity" in x) visit(x, top || item, item.context);
    };
    for (const ind of gen.individuals || []) visit(ind, null, undefined);
    const contexts = new Set([...byKey.values()].map(i => i.context).filter(Boolean));
    return { byName, byKey, tops, total: byKey.size, contexts };
  }

  /* the instances of a class the generation holds; a name two contexts declare is told apart by
     the context of the class card */
  function itemsOf(g, cls) {
    if (!g || !g.index || !cls) return [];
    const all = g.index.byName.get(cls.name) || [];
    const hit = cls.id ? index()[cls.id] : null;
    const ctxName = hit && hit.ctx ? hit.ctx.name : null;
    if (!ctxName) return all;
    const here = all.filter(i => !i.context || i.context === ctxName);
    return here.length ? here : all;
  }

  /* ============ classes: the Navigator's element of a class name ============ */
  function classElement(name, contextName, kinds) {
    const o = curOrg();
    if (!o || !name) return null;
    const ok = kinds || CLASS_KINDS;
    const scan = list => { for (const c of list) for (const m of c.modules) for (const el of m.elements) if (el.name === name && ok.has(el.kind)) return el.id; return null; };
    if (contextName) { const hit = scan(o.contexts.filter(c => c.name === contextName)); if (hit) return hit; }
    const here = typeof ctx === "function" ? ctx() : null;
    return (here && scan([here])) || scan(o.contexts);
  }
  function resolveCls() {
    if (V.cls && !V.cls.id) V.cls.id = classElement(V.cls.name);
    return V.cls;
  }
  const classOnLeft = elId => !!V.classFile && !!elId && V.classFile.diagram.nodes.some(n => n.type === "class-card" && n.data && n.data.modelRef && n.data.modelRef.elementId === elId);
  /* frame a class card in the class diagram; when it is drawn in another module or context, the
     class diagram moves there first (the pane stays as it is) */
  function focusClass(elId) {
    if (!elId) return;
    if (classOnLeft(elId)) { if (V.classHandle) V.classHandle.focus({ elementId: elId }); return; }
    const hit = index()[elId];
    if (typeof state === "undefined" || !hit || !hit.ctx || !hit.org || hit.org.id !== state.orgId || state.view !== "diagram") return;
    const moduleScope = state.diagramScope === "module";
    if (!moduleScope && state.diagramScope !== "context") return;
    if (hit.ctx.id === state.ctxId && (!moduleScope || hit.mod.id === state.diagramModId)) return;   // drawn here, hidden by the toggles
    later(() => {
      state.ctxId = hit.ctx.id;
      if (moduleScope) state.diagramModId = hit.mod.id;
      V.pendingClass = elId;
      if (typeof renderContextSelect === "function") renderContextSelect();
      if (typeof renderTree === "function") renderTree();
      if (typeof renderDetail === "function") renderDetail();
    });
  }

  /* ============ organization, route ============ */
  function syncOrg() {
    const o = curOrg(), id = o ? o.id : null;
    if (V.orgId === id) return;
    disposePane();
    Object.assign(V, { orgId: id, open: false, source: null, cls: null, inst: null, lens: { root: null, ids: null }, target: null, restore: false, selection: null,
      locale: "en", lensFromView: false, saving: null });
  }
  /* `<mod|ctx>:<id>/instances/<generation>[@<step>][/<Class>[/<instance key>]]` → the base, and the
     route. The hash arrives decoded (app.js currentHash): an instance key may hold "/", so it is the
     rest. `@<step>`: the cursor, when it is not on the last step (a generation name has no "@"). */
  function takeRoute(rest) {
    const m = /\/instances(?=\/|$)/.exec(rest || "");
    if (!m) return { base: rest, route: null };
    const segs = rest.slice(m.index + m[0].length + 1).split("/");
    /* `<Class>?add`: "Add an instance" from the class card's menu */
    const add = !!segs[1] && segs.length === 2 && /\?add$/.test(segs[1]);
    const cls = segs[1] ? segs[1].replace(/\?add$/, "") : null;
    const at = /^(.*)@(\d+)$/.exec(segs[0] || "");
    return { base: rest.slice(0, m.index), route: { source: (at ? at[1] : segs[0]) || null, cursor: at ? Number(at[2]) : null, cls: cls || null, inst: segs.length > 2 ? segs.slice(2).join("/") || null : null, add } };
  }
  /* applied with the rest of the hash, before rendering (app.js applyHash); null closes the pane */
  function applyRoute(route) {
    syncOrg();
    if (!route) { if (V.open) { V.open = false; disposePane(); } return; }
    const source = route.source || V.source || defaultSource(V.orgId);
    if (source !== V.source) {
      V.source = source; V.lens = { root: null, ids: null }; V.drawn = null; V.saving = null; V.picker = null; V.keepModelId = null; V.tlWant = null;
      disposeHandle();
      const g = V.gens[genKey(V.orgId, source)];
      if (g) g.viewApplied = false;   // opened again: its stored view applies again
    }
    V.open = true;
    V.cls = route.cls ? { id: classElement(route.cls), name: route.cls } : V.cls;
    V.inst = route.inst || null;
    V.target = V.inst ? { kind: "instance", key: V.inst } : V.cls ? { kind: "class", cls: V.cls, soft: true } : null;
    V.restore = true;
    if (route.add && V.cls) V.pendingAdd = V.cls;   // added once the generation is drawn
    if (Number.isInteger(route.cursor)) V.routeCursor = route.cursor;   // applied once the generation is ready
  }
  function routeSuffix() {
    syncOrg();
    if (!V.open) return "";
    const g = currentGen();
    let s = "/instances/" + enc(V.source || STARTER) + (g && g.status === "ready" && !atLast(g) ? "@" + cursorOf(g) : "");
    if (V.cls && V.cls.name) { s += "/" + enc(V.cls.name); if (V.inst) s += "/" + enc(V.inst); }
    return s;
  }
  const baseHash = () => (typeof diagramBaseHash === "function" ? diagramBaseHash() : String(location.hash).split("/instances")[0]);

  /* ============ the class diagram (app.js renderDiagramView / renderContextConceptsView) ============ */
  /* the canvas host, inside a split that holds the pane when it is open */
  function hostHtml() {
    syncOrg();
    const off = V.open ? "" : " hidden";
    return `<div class="iv-split${V.open ? " open" : ""}" id="iv-split"><div id="flow" class="flow-host"></div>` +
      `<div class="iv-resizer" data-iv-resize role="separator" aria-orientation="vertical" aria-label="Resize the instances" tabindex="0" title="Drag to resize; double-click for half and half"${off}></div>` +
      `<div id="iv-slot" class="iv-slot"${off}></div></div>`;
  }
  const barLabel = () => (V.cls && V.cls.name ? `Show instances of ${V.cls.name}` : "Show instances");
  function barButtonHtml() {
    syncOrg();
    return `<button class="diagram-open iv-toggle" data-iv="show" title="Instances of the selected class card, drawn beside this diagram from synthetic data">${esc(barLabel())}</button>`;
  }
  function renderBarButton() { for (const b of document.querySelectorAll('[data-iv="show"]')) b.textContent = barLabel(); }
  /* "Show instances" in the ⋯ menu of every entity, aggregate and read-only entity card, and of
     the ghost of one drawn from another module */
  const isClassNode = n => (n.type === "class-card" || n.type === "ghost-card") && !!n.data && CLASS_KINDS.has(n.data.kind);
  function withActions(file) {
    if (!file || !file.diagram) return file;
    const source = V.open && V.source ? V.source : defaultSource(curOrg() ? curOrg().id : "");
    for (const n of file.diagram.nodes) {
      if (!isClassNode(n)) continue;
      const route = `${baseHash()}/instances/${enc(source)}/${enc(n.data.name)}`;
      n.data.actions = (Array.isArray(n.data.actions) ? n.data.actions : []).concat([{
        id: "show-instances", label: "Show instances", group: "instances", href: route,
        title: `Instances of ${n.data.name}, drawn beside this diagram from synthetic data`,
      }, {
        /* an instance of its own is not a gesture of the instance diagram: it is asked from its class */
        id: "add-instance", label: "Add an instance", group: "instances", href: `${route}?add`,
        title: `A new ${n.data.name} in the instances beside this diagram (an edit, kept in the page until Save as…)`,
      }]);
    }
    return file;
  }
  /* the class diagram was drawn (or the context has nothing to draw: handle and file null) */
  function afterClassMount(handle, file) {
    V.classHandle = handle; V.classFile = file;
    if (!V.open) return;
    if (!attachPane()) return;
    const want = V.pendingClass || (V.restore && resolveCls() ? V.cls.id : null);
    V.pendingClass = null; V.restore = false;
    if (handle && want && classOnLeft(want)) handle.focus({ elementId: want });
    update();
    syncHash();
  }
  /* a class card selected in the class diagram: its instances are listed in the pane */
  function onClassSelect(ref, node) {
    if (!node || !ref || !ref.elementId) return;   // an empty selection keeps the place
    const hit = index()[ref.elementId];
    if (!hit || !hit.el || !CLASS_KINDS.has(hit.el.kind)) return;
    if (V.cls && V.cls.id === ref.elementId) return;
    V.cls = { id: ref.elementId, name: hit.el.name };
    renderBarButton();
    if (V.open) { renderParts(); syncHash(); }
  }
  /* before app.js re-renders the main panel: the pane survives a re-render of this tab's diagram */
  function beforeRender() {
    V.classHandle = null; V.classFile = null;
    const keep = typeof state !== "undefined" && state.view === "diagram" && (state.diagramScope === "module" || state.diagramScope === "context");
    if (!keep) { disposePane(); return; }
    if (V.pane) queueMicrotask(() => { if (V.pane && !V.pane.isConnected) disposePane(); });
  }

  /* ============ the pane ============ */
  /* the pane's legend, one quiet line in its footer: what a domain expert needs to read the
     picture (the strokes are the engine's, DERIVED-DIAGRAMS.md §9 "Edges"); the diagram bar's
     "legend" toggle hides it with the others */
  const stroke = (cls, dashed, head) => `<svg class="iv-stroke ${cls}" width="26" height="8" viewBox="0 0 26 8" aria-hidden="true">` +
    `<line x1="1" y1="4" x2="${head ? 19 : 25}" y2="4"${dashed ? ' stroke-dasharray="4 3"' : ""}/>` +
    (head ? `<path d="M19 1 L25 4 L19 7 Z"/>` : "") + `</svg>`;
  const LEGEND_HTML = `<div class="iv-legend" aria-label="How to read the instances">` +
    `<span class="iv-leg" title="A part of the instance, inside its boundary">${stroke("owns", false, true)}owns</span>` +
    `<span class="iv-leg" title="Points at another instance by its identity">${stroke("refs", false, true)}references</span>` +
    `<span class="iv-leg" title="The same value held in two places: a copy, not a reference">${stroke("same", true, false)}same value, copied not referenced</span>` +
    `<span class="iv-leg" title="A rule of the model evaluated on the instance"><span class="iv-ok">✓</span><span class="iv-ko">✗</span>a rule holds, or is broken</span>` +
    `</div>`;
  function attachPane() {
    const slot = document.getElementById("iv-slot");
    if (!slot) return false;
    if (!V.pane) {
      V.pane = document.createElement("section");
      V.pane.className = "iv-pane";
      V.pane.tabIndex = -1;   // a click on its chrome gives it the focus: the keys of the stepper
      V.pane.setAttribute("aria-label", "Instances");
      V.pane.innerHTML = `<div class="iv-head" data-iv-part="head"></div><div class="iv-save" data-iv-part="save" hidden></div><div class="iv-banner" data-iv-part="banner"></div>` +
        `<div class="iv-lists" data-iv-part="lists"></div><div class="iv-edit-notice" data-iv-part="notice"></div><div class="iv-class" data-iv-part="class"></div>` +
        `<div class="iv-picker" data-iv-part="picker" hidden></div>` +
        `<div class="iv-lens" data-iv-part="lens"></div><div class="iv-timeline" data-iv-part="timeline" hidden></div><div class="iv-host"></div>` +
        `<div class="iv-foot"><div class="iv-sel" data-iv-part="sel"></div>${LEGEND_HTML}</div>`;
    }
    if (V.pane.parentNode !== slot) slot.appendChild(V.pane);
    slot.hidden = false;
    const bar = slot.previousElementSibling;
    if (bar && bar.hasAttribute("data-iv-resize")) bar.hidden = false;
    if (slot.parentElement) slot.parentElement.classList.add("open");
    applyWidth(slot);
    return true;
  }
  function disposeHandle() {
    const h = V.handle;
    V.handle = null; V.file = null; V.drawn = null; V.ownFocus = null; V.diagnostics = [];
    if (h) { try { h.unmount(); } catch (e) { console.warn("instance diagram unmount failed:", e); } }
  }
  function disposePane() {
    disposeHandle();
    V.pane = null; V.selection = null;
  }
  function openPane() {
    V.open = true;
    if (!V.source) V.source = defaultSource(V.orgId);
    if (!attachPane()) return;
    if (V.classHandle && V.cls && V.cls.id && classOnLeft(V.cls.id)) V.classHandle.focus({ elementId: V.cls.id });   // the canvas is narrower now
    update();
    syncHash();
  }
  function closePane() {
    V.open = false;
    disposePane();
    const slot = document.getElementById("iv-slot");
    if (slot) {
      slot.hidden = true; slot.innerHTML = "";
      const bar = slot.previousElementSibling;
      if (bar && bar.hasAttribute("data-iv-resize")) bar.hidden = true;
      if (slot.parentElement) slot.parentElement.classList.remove("open");
    }
    syncHash();
  }
  /* "Show instances" (the card's menu, the bar button): open the pane on that class */
  function showInstancesOf(cls) {
    syncOrg();
    if (cls) V.cls = cls;
    V.target = V.cls ? { kind: "class", cls: V.cls } : null;
    renderBarButton();
    if (!V.open) openPane();
    else { update(); syncHash(); }
  }
  function setSource(source) {
    if (!source || source === V.source) return;
    if (V.picker) cancelPicker();
    V.keepModelId = null; V.tlWant = null;
    V.source = source;
    keepSource(V.orgId, source);
    V.lens = { root: null, ids: null }; V.inst = null; V.selection = null; V.saving = null;
    V.expanded.warnings = V.expanded.problems = false;
    disposeHandle();
    const g = V.gens[genKey(V.orgId, source)];
    if (g) g.viewApplied = false;   // opened again: its stored view applies again
    V.target = V.cls ? { kind: "class", cls: V.cls, keepLens: true } : null;
    update();
    syncHash();
  }
  function onLoaded() { if (V.pane && V.open) update(); }

  /* everything the pane shows follows from V: the generation is loaded, its stored view applied
     once, the lens chosen, the diagram drawn when what it draws changed, what was asked for
     (a class, an instance) turned into the lens and the node to frame, then framed */
  function update() {
    if (!V.pane || !V.orgId) return;
    const d = domainFor(V.orgId);
    const g = V.source ? generationFor(V.orgId, V.source) : null;
    if (!V.listing) listing().then(() => { if (V.pane) renderHead(); });
    const host = V.pane.querySelector(".iv-host");
    const missing = engineMissing();
    if (missing) { disposeHandle(); host.innerHTML = `<div class="diagram-missing">${missing}</div>`; renderParts(); return; }
    if (g && (g.status === "stale-recipe" || g.status === "conflicts") && d.status === "ready") {
      disposeHandle();
      host.innerHTML = g.status === "stale-recipe" ? staleRecipeHtml(g) : conflictsHtml(g);
      renderParts();
      return;
    }
    if (g && g.status === "cancelled") {
      disposeHandle();
      host.innerHTML = `<div class="iv-wait"><p>The starter's generation was cancelled.</p><p><button class="iv-btn primary" data-iv="gen-again">Generate it again</button></p></div>`;
      renderParts();
      return;
    }
    if (g && g.worker && g.progress && g.status !== "ready") {
      disposeHandle();
      host.innerHTML = `<div class="iv-wait"><p>${esc(waitText(g, d))}</p><p class="iv-hint" data-iv-progress>${esc(progressText(g))}</p><p><button class="iv-btn" data-iv="gen-cancel">Cancel</button></p></div>`;
      renderParts();
      return;
    }
    if (!g || g.status !== "ready" || d.status !== "ready") {
      disposeHandle();
      host.innerHTML = `<div class="iv-wait${g && g.status === "error" ? " bad" : ""}">${esc(waitText(g, d))}</div>`;
      renderParts();
      return;
    }
    if (!g.viewApplied) { applyStoredView(g); g.viewApplied = true; g.baseline = null; }
    if (Number.isInteger(V.routeCursor)) { g.cursor = Math.max(0, Math.min(V.routeCursor, lastStep(g))); g.tlLooked = true; V.routeCursor = null; }
    ensureLens(g);
    if (signature(g) !== V.drawn) draw(g, d, host, signature(g));
    if (!g.baseline && V.handle) settleBaseline(g);
    const focus = applyTarget(g);
    if (signature(g) !== V.drawn) draw(g, d, host, signature(g));
    renderParts();
    if (focus) focusInstance(focus);
    /* "Add an instance" asked from a class card before its generation was drawn */
    if (V.pendingAdd) { const cls = V.pendingAdd; V.pendingAdd = null; later(() => addInstanceOf(cls)); }
  }
  function waitText(g, d) {
    if (d.status === "error") return `The model cannot be read in the page: ${d.error}`;
    if (g && g.status === "error") return g.error;
    if (d.status !== "ready") return "Reading the model in the page…";
    if (g && g.phase === "generating") return g.source === STARTER ? "Generating instances in the page from the starter scenario…" : `Generating the instances of ${g.source} in the page from its recipe…`;
    if (g && g.phase === "reading") return `Reading ${g.source}…`;
    return "Loading…";
  }
  /* a stored recipe written for another version of the model: generated again only when asked */
  function staleRecipeHtml(g) {
    const where = g.entry ? g.entry.path : g.source;
    const writable = isWritable(g.entry, V.orgId);
    return `<div class="iv-wait"><p><b>${esc(g.source)}</b> is a recipe written for another version of the model. Its instances are not drawn: they would be made from the model on screen, not the one the recipe was written for.</p>` +
      `<p><button class="iv-btn primary" data-iv="regenerate">Generate it again against this model</button></p>` +
      `<p class="iv-hint">${writable ? `The name is kept; <code>${esc(where)}</code> is updated with the model's new digest.` : `<code>${esc(where)}</code> is outside ${esc(V.orgId)}.generations/ and stays as it is: save the result to keep it.`} If the recipe no longer fits the model, the generator's conflicts are shown instead, and the file is not changed.</p></div>`;
  }
  /* a recipe the generator refuses against this model */
  function conflictsHtml(g) {
    const list = (g.conflicts || []).map(c => `<li><span class="chip ${c.severity === "warning" ? "warn" : "req"}">${esc(c.code || "conflict")}</span> ${esc(c.message)}` +
      (c.declarations || []).map(x => `<div class="iv-decl">${esc(x)}</div>`).join("") + (c.remedy ? `<div class="iv-hint">${esc(c.remedy)}</div>` : "") + `</li>`).join("");
    return `<div class="iv-wait bad"><p><b>${esc(g.source)}</b> no longer fits the model: the generator refuses its recipe. The file is unchanged.</p></div>` +
      `<ul class="iv-list iv-conflicts" aria-label="Conflicts of the recipe">${list || "<li>no conflict was named</li>"}</ul>`;
  }
  function engineMissing() {
    if (typeof SpecyGenerationDiagrams === "undefined") return `The instance converter is not loaded: <code class="inline">generation-to-diagram.js</code> must be listed in <code class="inline">index.html</code>.`;
    if (typeof SpecyDiagramEngine === "undefined" || !SpecyDiagramEngine || typeof SpecyDiagramEngine.mount !== "function") return "The diagram engine is not loaded.";
    let known = [];
    try { known = typeof SpecyDiagramEngine.knownMetamodels === "function" ? SpecyDiagramEngine.knownMetamodels() || [] : []; } catch (e) { known = []; }
    if (!known.includes("domain-instance")) return `The diagram engine bundle has no <code class="inline">domain-instance</code> renderer: rebuild <code class="inline">diagram-engine</code> and copy it to <code class="inline">vendor/</code>.`;
    return null;
  }
  const isStory = g => g && g.gen && g.gen.kind === "story";
  const firstOf = (g, entity, n) => (g.index.byName.get(entity) || []).filter(i => !i.top).slice(0, n || Math.min(MAX_COUNT, prefs.count));
  /* a dataset is never drawn without a lens: the class looked at, else the first class held */
  function ensureLens(g) {
    if (isStory(g) || V.lens.root || (V.lens.ids && V.lens.ids.length)) return;
    const cls = resolveCls();
    const own = cls && itemsOf(g, cls).some(i => !i.top) ? cls.name : null;
    V.lens = { root: own || [...g.index.tops.keys()][0] || null, ids: null };
  }
  /* The view stored with a generation, applied when it is opened: the locale, the lens (roots
     that are the first N of a class read back as "the first N"), and the arrangement the engine
     mounts the diagram with (positions, sizes, fold levels: DERIVED-DIAGRAMS.md §10). A generation
     made in the page and never saved has none. */
  function applyStoredView(g) {
    const view = (g.gen && g.gen.view) || {};
    const n = lastStep(g);
    g.cursor = Number.isInteger(view.cursor) ? Math.max(0, Math.min(view.cursor, n)) : n;
    g.tlLooked = Number.isInteger(view.cursor);   // a view stored at a step is a step looked at
    g.tlOnlyAtOpen = !isStory(g) && !!(view.lens && Array.isArray(view.lens.roots) && view.lens.roots.length);
    if (Number.isInteger(view.cursor) && view.cursor > n) g.notice = { ok: false, text: `The view stored with this generation looks at step ${fmt(view.cursor)}, past its last step (${fmt(n)}): it is opened at the last step.` };
    V.locale = typeof view.locale === "string" && view.locale ? view.locale : "en";
    V.lensFromView = false;
    const obj = o => (o && typeof o === "object" && !Array.isArray(o) ? o : {});
    g.pendingView = g.stored ? { positions: obj(view.positions), sizes: obj(view.sizes), levels: obj(view.levels) } : null;
    if (isStory(g) || !view.lens || !Array.isArray(view.lens.roots) || !view.lens.roots.length) return;
    const G = SpecyGenerationDiagrams;
    const keys = view.lens.roots.map(r => G.keyOf(r)).filter(k => g.index.byKey.has(k));
    if (!keys.length) return;
    if (Number.isInteger(view.lens.depth)) prefs.depth = Math.min(2, Math.max(0, view.lens.depth));
    const entity = g.index.byKey.get(keys[0]).entity;
    const first = firstOf(g, entity, Math.min(MAX_COUNT, keys.length)).map(i => i.key);
    if (keys.length <= MAX_COUNT && first.length === keys.length && first.every((k, i) => k === keys[i])) { prefs.count = keys.length; V.lens = { root: entity, ids: null }; }
    else V.lens = { root: null, ids: keys };
    V.lensFromView = true;
  }
  /* turns what was asked for (a class, an instance) into the lens and the node to frame; called
     once the diagram is drawn, so that an instance the lens already holds is only framed */
  function applyTarget(g) {
    const t = V.target;
    V.target = null;
    if (!t) return null;
    if (t.kind === "class") {
      const items = itemsOf(g, t.cls);
      if (!items.length) { V.inst = null; return null; }
      if (isStory(g)) { if (t.soft) return null; V.inst = items[0].key; return items[0].key; }
      if (t.soft || (t.keepLens && V.lensFromView)) return t.soft && V.inst ? V.inst : null;
      if (items.some(i => !i.top)) { V.lens = { root: t.cls.name, ids: null }; V.inst = null; return null; }
      /* only owned instances (the parts of an aggregate): their owners are the lens */
      const owners = [...new Set(items.map(i => i.top))].slice(0, Math.min(MAX_COUNT, prefs.count));
      V.lens = { root: null, ids: owners };
      V.inst = items[0].key;
      return items[0].key;
    }
    const item = g.index.byKey.get(t.key);
    if (!item) { V.inst = null; return null; }
    V.inst = item.key;
    if (!isStory(g) && !drawnInFull(item.key)) {
      if (item.top) V.lens = { root: null, ids: [item.top] };
      else if (firstOf(g, item.entity).some(i => i.key === item.key)) V.lens = { root: item.entity, ids: null };
      else V.lens = { root: null, ids: [item.key] };
    }
    return item.key;
  }
  const signature = g => (isStory(g) ? `story|${V.source}|${V.locale}` : `dataset|${V.source}|${V.locale}|${JSON.stringify(V.lens)}|${prefs.count}|${prefs.depth}`) + `|@${cursorOf(g)}`;
  const drawnInFull = key => !!V.file && V.file.diagram.nodes.some(n => n.id === key);
  const nodeIdOf = key => (!V.file ? null : V.file.diagram.nodes.some(n => n.id === key) ? key : V.file.diagram.nodes.some(n => n.id === "ghost:" + key) ? "ghost:" + key : null);

  /* The reader arranges the cards (drag, resize, align, Auto layout): in the domain-instance renderer
     `interactive` alone is arrange only — no card deleted, no edge drawn or moved (§11, Modes); the
     Edit switch adds `edit: true`, whose gestures become requests to the page. */
  const ARRANGE = { interactive: true };
  function draw(g, d, host, sig, how) {
    V.drawError = null;
    const editing = V.editing && editingAvailable() && atLast(g);   // at the last step only (the timeline)
    const opts = { org: V.orgId };
    /* A step looked at (DERIVED-DIAGRAMS.md §12): the state at the cursor, from synthy's timeline, drawn
       with the cursor, what the step did (its callout, its marks, its cause), the slots that show their
       final value (≈) and what a reference names that does not exist then. A dataset's lens is the
       instances it draws at the last step, fixed by key (one absent then is drawn as its ghost, "not
       created yet" or "removed"); its rules are evaluated on the cards it draws. The last step is drawn
       as ever; with what it did once the reader looks at the timeline (a generation merely opened is
       not a step looked at). */
    const k = cursorOf(g), n = lastStep(g), past = k < n;
    const t = n && timelineAvailable() && (past || g.tlLooked) ? timelineOf(g) : null;   // made once the reader looks at the timeline
    const at = past && t ? docAt(g, k, isStory(g) ? null : [...drawnAtLast(g)]) : null, doc = at ? at.doc : g.gen;
    /* the cursor, once the reader looks at the timeline (then at the last step too: a stored view.cursor is
       not the reader's); a generation merely opened is drawn without one, so with no step looked at */
    if (n && (past || g.tlLooked)) opts.cursor = k;
    if (t && k >= 1 && (past || g.tlLooked)) { try { opts.step = t.describe(k); } catch (e) { console.warn("step description failed:", e); } }
    /* running the model (§13): the run controls (what is due, a fork from a past step) and each card's operations,
       tried without being applied (synthy's operationsOn, when the bundle has it) */
    const rs = runStateAt(g, k);
    if (rs) {
      opts.run = Object.assign({ due: rs.due, next: rs.next }, past ? { fork: { at: k, after: n - k } } : {});
      /* what the generator left undone (D26): its count and the next one, run one at a time by choice */
      if (rs.undone) Object.assign(opts.run, { undone: rs.undone, undoneNext: rs.undoneNext });
      if (typeof Synthy.interpreter.operationsOn === "function") {
        const model = indexOf(d.model);
        opts.operations = ref => {
          const env = envOfStubs(V.stubs[V.orgId]);
          try { return Synthy.interpreter.operationsOn(model, rs.base, ref, env); }
          catch (e) { if (!(e && e.__stubSuspend)) console.warn("operationsOn failed:", e); return null; }
        };
      }
    }
    if (t && past) {
      /* the slots showing their final value: synthy's inexactAt(k) for a story; for a dataset asked per
         card drawn (inexactAt reads every instance of thousands) */
      const inexact = isStory(g) ? inexactAt(g, k) : null;
      if (inexact) opts.inexact = inexact; else opts.asAtEnd = ref => t.asAtEnd(k, ref);
      if (typeof t.absentAt === "function") opts.absent = t.absentAt(k);
    }
    /* a forked generation: the slots its fork could not hold as of its step, shown as not known */
    const gaps = notKnownAt(g, k);
    if (gaps) opts.notKnown = gaps.map;   // { key: [paths] }: drawn as not known as of this step, at any step
    if (!isStory(g) && at) opts.lens = { roots: lensKeys(g), depth: prefs.depth };   // a root absent at k is its ghost
    else if (!isStory(g)) {
      if (V.lens.ids && V.lens.ids.length) opts.lens = { roots: V.lens.ids, depth: prefs.depth };
      else if (V.lens.root) Object.assign(opts, { entity: V.lens.root, count: Math.min(MAX_COUNT, prefs.count), depth: prefs.depth });
      else { disposeHandle(); host.innerHTML = `<div class="iv-wait">This generation holds no instance that can be drawn.</div>`; V.drawn = sig; return; }
    }
    opts.locale = V.locale || "en";
    if (V.keepModelId && V.keepModelId.lens === JSON.stringify(V.lens)) opts.modelId = V.keepModelId.id;   // an edit widened the lens: the same diagram
    /* editing: every slot row carries its path and what its editor offers (synthy's describePath, §11) */
    if (editing) opts.describe = describeFor(d.model);
    /* a dataset's rules are evaluated by synthy (its checks on the cards): the converter checks the
       structure only; a story keeps the converter's rules, nothing else evaluates them */
    if (!isStory(g) && typeof Synthy !== "undefined" && typeof Synthy.evaluateChecks === "function") opts.rules = false;
    let res;
    try {
      res = SpecyGenerationDiagrams.generationDiagram(doc, d.model, opts);
      /* the checks drawn: the model's rules on the instances this lens draws (so that generated cards
         show ✓ / ✗ as a story's do), field constraints that hold left out; then drawn again with them.
         Off the last step, the rules are not evaluated again on a past state */
      const shown = at ? null : displayed(g, d.model, res.file);
      if (shown) res = SpecyGenerationDiagrams.generationDiagram(shown, d.model, opts);
    }
    catch (e) {
      console.warn("instance diagram failed:", e);
      disposeHandle();
      V.drawError = String(e && e.message || e);
      host.innerHTML = `<div class="iv-wait bad">Could not draw these instances: ${esc(V.drawError)}</div>`;
      V.drawn = sig;
      return;
    }
    /* the same diagram (another language of the values, an edit): drawn again in place, the
       arrangement, the selection and the fold levels kept (DERIVED-DIAGRAMS.md §10); after an edit,
       the cards and rows it changed are marked (§11) */
    V.fileStep = k;   // the step the drawing is of (read by the stepper's sentence on exactness)
    /* the Edit switch on the same diagram: the engine's setEdit when it has one (§12), else mounted again */
    const sameEdit = V.mountedEdit === editing || (!!V.handle && typeof V.handle.setEdit === "function");
    if (V.handle && V.file && typeof V.handle.update === "function" && res.file.model.id === V.file.model.id && sameEdit) {
      try {
        if (V.mountedEdit !== editing) { V.handle.setEdit(editing); V.mountedEdit = editing; }
        const changed = how && how.mark ? changedRows(V.file, res.file, how.first) : null;
        V.handle.update(res.file, changed ? { changed } : undefined);
        V.file = res.file; V.diagnostics = res.diagnostics || []; V.drawn = sig;
        V.menuOf = typeof res.menuOf === "function" ? res.menuOf : null;
        return;
      }
      catch (e) { console.warn("instance diagram update failed, mounted again:", e); }
    }
    /* another diagram (another lens): mounted again; the fold levels of the groups it still has
       are carried over */
    const carried = V.handle && typeof V.handle.getLevels === "function" ? V.handle.getLevels() : null;
    /* the same diagram mounted again (the Edit switch): its arrangement too */
    const placedBefore = V.handle && V.file && V.file.model.id === res.file.model.id && typeof V.handle.getView === "function" ? V.handle.getView() : null;
    disposeHandle();
    V.diagnostics = res.diagnostics || [];
    host.innerHTML = "";
    const groups = new Set(res.file.diagram.nodes.filter(n => res.file.diagram.nodes.some(m => m.parentId === n.id)).map(n => n.id));
    const keep = carried ? Object.fromEntries(Object.entries(carried).filter(([id]) => groups.has(id))) : {};
    /* a stored generation keeps its arrangement in its view, never in this browser; the
       generation made in the page and never saved keeps it in the browser, by lens */
    const view = g.stored ? (g.pendingView || { positions: (placedBefore && placedBefore.positions) || {}, sizes: (placedBefore && placedBefore.sizes) || {}, levels: keep }) : null;
    g.pendingView = null;
    try {
      /* no minimap and no engine legend in a pane this narrow: the pane's footer has its own line */
      V.handle = SpecyDiagramEngine.mount(host, res.file, Object.assign({}, ARRANGE, {
        selectable: true, wheel: "pan", fitView: true, logo: false, minimap: false, legend: false,
        storagePrefix: res.file.model.id,
        persist: !g.stored,
        onSelect: onInstanceSelect,
        onNavigate: onInstanceNavigate,
        onLevelsChange: () => renderHead(),   // "view changed" follows the fold levels…
        onViewChange: () => renderHead(),     // …and the placement
        edit: editing,                        // the Edit switch: a card asks, the page applies (§11)
        onEdit,                               // also when mounted without: setEdit(true) at the last step (§12)
        onInvoke: runAct, onStep: runAct, onRunUntilQuiet: runAct, onInject: runAct, onRunUndone: runAct,   // running the model (§13)
        onMenu: menuAct,                      // a card's operations, tried when its menu opens
      }, view ? { view } : {}));
      V.file = res.file;
      V.menuOf = typeof res.menuOf === "function" ? res.menuOf : null;
      V.mountedEdit = editing;
      if (view && typeof V.handle.getView !== "function" && Object.keys(view.levels).length) V.handle.setLevels(view.levels);   // a bundle without `view`
    } catch (e) {
      console.warn("instance diagram mount failed:", e);
      V.drawError = String(e && e.message || e);
    }
    V.drawn = sig;
  }
  /* the view as opened, once the diagram has settled (the stored arrangement applied, the page's
     own framing done): what "view changed" is told against */
  function settleBaseline(g) {
    const h = V.handle;
    g.baseline = "pending";
    setTimeout(() => requestAnimationFrame(() => {
      if (g.baseline !== "pending") return;
      g.baseline = V.handle === h && h ? viewKey(currentView(g)) : null;
      renderHead();
    }), 400);
  }
  /* The checks a drawing shows, as a generation to draw (null: the generation as it is).
     - Synthy.evaluateChecks (the model's rules on the individuals of a generation) for the entity
       instances of a dataset drawn in full and not evaluated yet, added unless the generation holds
       the same check (instance, path, label); a story carries its own. Rules that cannot be read are
       kept for the banner.
     - Every check is passed to the converter, the field constraints that hold included: it folds those
       into one row per card ("+ N field constraints hold…", their list in its tooltip), so that a card says
       they were checked, as it does on any page drawing the generation with that converter; a broken one
       keeps its own row and band. */
  function displayed(g, model, file) {
    const extra = ruleChecks(g, model, file);
    if (!extra.length) return null;
    return Object.assign({}, g.gen, { checks: (g.gen.checks || []).concat(extra) });
  }
  function ruleChecks(g, model, file) {
    if (isStory(g) || typeof Synthy === "undefined" || typeof Synthy.evaluateChecks !== "function") return [];
    g.rules = g.rules || { done: new Set(), checks: [], unreadable: new Map() };
    const drawn = file.diagram.nodes.filter(n => n.type === "instance-card" && n.data && n.data.kind !== "value" && g.index.byKey.has(n.id)).map(n => n.id);
    const todo = drawn.filter(k => !g.rules.done.has(k));
    if (todo.length) {
      try {
        /* references, not bare keys: they carry $context when two contexts declare the name; child
           entities drawn as cards are listed (they do not come with their owner), value elements do */
        const gaps = notKnownAt(g, lastStep(g));
        const r = Synthy.evaluateChecks(g.gen, model, Object.assign({ about: todo.map(k => refOf(g, k)).filter(Boolean) }, gaps ? { notKnown: gaps.list } : {}));
        const held = new Set((g.gen.checks || []).map(c => `${SpecyGenerationDiagrams.keyOf(c.about)}|${c.path || ""}|${c.label}`));
        for (const c of r.checks || []) {
          if (!held.has(`${SpecyGenerationDiagrams.keyOf(c.about)}|${c.path || ""}|${c.label}`)) g.rules.checks.push(c);
        }
        for (const u of r.unreadable || []) g.rules.unreadable.set(`${u.source && u.source.kind}|${u.entity || ""}|${u.rule}`, u);
      } catch (e) { console.warn("rule checks failed:", e); }
      for (const k of todo) g.rules.done.add(k);
    }
    const drawnSet = new Set(drawn);
    return g.rules.checks.filter(c => drawnSet.has(SpecyGenerationDiagrams.keyOf(c.about)));
  }
  /* what an edit changed on the drawing, for update(file, { changed }) (§11): a card that is new, or
     whose head changed, as a whole; else its rows whose text changed, by path (or `left`: checks,
     history) */
  /* `first`: the card the reader acted on, listed first: the engine keeps the first changed card where
     it was on the screen (§10) */
  function changedRows(oldFile, newFile, first) {
    const rows = n => {
      const m = new Map();
      for (const c of (n.data && n.data.compartments) || []) for (const r of c.rows || []) m.set(r.path || r.left, JSON.stringify([r.left, r.right, r.val, r.title]));
      return m;
    };
    const head = n => JSON.stringify([n.data && n.data.name, n.data && n.data.state]);
    const before = new Map(oldFile.diagram.nodes.map(n => [n.id, n]));
    const changed = {};
    for (const n of newFile.diagram.nodes) {
      if (n.type !== "instance-card") continue;
      const o = before.get(n.id);
      if (!o || head(o) !== head(n)) { changed[n.id] = true; continue; }
      const a = rows(o), b = rows(n);
      const keys = [...b.keys()].filter(k => a.get(k) !== b.get(k));
      if (keys.length) changed[n.id] = keys;
      else if ([...a.keys()].some(k => !b.has(k))) changed[n.id] = true;
    }
    return first && changed[first] ? Object.assign({ [first]: changed[first] }, changed) : changed;
  }
  /* ============ editing in the pane (phase 3, wave 2) ============
     The "Edit" switch mounts the diagram with `edit: true` (DERIVED-DIAGRAMS.md §11): a card asks for
     an edit, the page owns the data. A request becomes one patch (GENERATION-METAMODEL.md, Patch),
     applied by synthy's applyPatch to the generation on screen, carried in memory; synthy keeps the
     rest of the document true (the edit step, the checks evaluated again, what positions no longer
     name removed). A refusal is answered with synthy's reason. The diagram is drawn again in place,
     the cards and rows the edit changed marked. Undo puts back the previous document from memory,
     exactly; a generation reopened later undoes its last patch with synthy. The edits stay in the
     page until Save as… (and leaving the page with edits not saved asks first). */
  const editingAvailable = () => typeof Synthy !== "undefined" && typeof Synthy.applyPatch === "function" && typeof Synthy.describePath === "function";
  /* synthy's describePath, given the individual: a read-only projection's references then accept
     its source context, a collection the model declares without a name is found by what it holds */
  function describeFor(model) {
    const ix = indexOf(model);
    return (cls, path, individual) => { try { return Synthy.describePath(ix, cls, path, individual); } catch (e) { return undefined; } };
  }
  const splitPos = path => { const m = /^(.*)\[(\d+)\]$/.exec(path || ""); return m ? { slot: m[1], pos: Number(m[2]) } : { slot: path || "", pos: null }; };
  /* the individual a key names, owned ones included */
  function individualOf(gen, key) {
    let found = null;
    const visit = ind => {
      if (found || !ind || typeof ind !== "object") return;
      if ("$entity" in ind && SpecyGenerationDiagrams.keyOf(ind) === key) { found = ind; return; }
      for (const [k, v] of Object.entries(ind)) if (k[0] !== "$" && Array.isArray(v)) for (const x of v) if (x && typeof x === "object" && "$entity" in x) visit(x);
    };
    for (const ind of gen.individuals || []) { visit(ind); if (found) break; }
    return found;
  }
  /* the reference a patch names an instance by: from the index (its raw identity, its context), else
     read from the key (an instance the generation does not hold) */
  function refOfKey(g, key) {
    const r = refOf(g, key);
    if (r) return r;
    const i = String(key || "").indexOf(":");
    return i > 0 ? { $ref: key.slice(0, i), id: key.slice(i + 1) } : null;
  }
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const uuid = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID()
    : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 3 | 8)).toString(16); }));
  /* an identity no individual of the class holds, in the spelling its others have */
  function newIdentity(g, entity) {
    const ids = (g.index.byName.get(entity) || []).map(i => i.id);
    const taken = new Set(ids.map(String));
    if (!ids.length || ids.some(x => typeof x === "string" && UUID_RE.test(x))) { let u; do { u = uuid(); } while (taken.has(u)); return u; }
    if (ids.every(x => Number.isInteger(x))) return Math.max(...ids) + 1;
    let n = ids.length + 1, id;
    do { id = `${words(entity).replace(/\s+/g, "-")}-${n++}`; } while (taken.has(id));
    return id;
  }
  /* What an editor adds holds every slot its class declares (GENERATION-METAMODEL.md, Patch, add): a
     value, or null — an empty list for a list, an owned collection or a reference that takes several —
     so that a required slot of the new instance shows ✗ rather than nothing. The identity is set apart. */
  function blankSlots(cls, individual) {
    const out = {};
    let slots = [];
    try { slots = typeof Synthy.describeSlots === "function" ? Synthy.describeSlots(indexOf(domainFor(V.orgId).model), cls, individual) || [] : []; } catch (e) { slots = []; }
    for (const s of slots) {
      if (s.identity || !s.name || s.name[0] === "$" || s.path !== s.name) continue;
      out[s.name] = s.kind === "list" || s.kind === "owned" || (s.reference && s.reference.several) ? [] : null;
    }
    return out;
  }
  /* a new element of an owned collection: a child entity under a new identity, or a value */
  function newElement(g, ownerKey, path, req) {
    const owner = individualOf(g.gen, ownerKey);
    if (!owner) return null;
    const desc = describeFor(domainFor(V.orgId).model)(owner.$entity, path, owner);
    const holds = req.holds || (desc && desc.owned && desc.owned.holds);
    const of = req.of || (desc && desc.owned && desc.owned.of);
    if (!holds) return null;
    if (of === "entity") return Object.assign({ $entity: holds, $id: newIdentity(g, holds) }, owner.$context ? { $context: owner.$context } : {}, blankSlots(holds));
    return blankSlots(holds);
  }
  /* an edit request (§11) → one patch, or why there is none */
  function patchOf(g, req) {
    const key = req.instance;
    const target = key ? refOfKey(g, key) : null;
    const none = { refused: "This names no instance of the generation." };
    switch (req.op) {
      case "set":
        if (!target || !req.path) return none;
        return { patch: { op: "set", target, path: req.path, value: req.value === undefined ? null : req.value } };
      case "relink": {
        if (!target || !req.path) return none;
        /* a reference that takes several targets is relinked as its whole list, composed here from the
           position the request names (or a new last one) */
        const { slot, pos } = splitPos(req.path);
        const ind = individualOf(g.gen, key);
        const desc = ind ? describeFor(domainFor(V.orgId).model)(ind.$entity, slot, ind) : undefined;
        const several = desc && desc.reference ? desc.reference.several : Array.isArray(ind && ind[slot]);
        const to = req.target === null || req.target === undefined ? null : refOfKey(g, req.target);
        if (req.target && !to) return { refused: `${req.target} names no instance.` };
        if (!several) return { patch: { op: "relink", target, path: slot, value: to } };
        const list = Array.isArray(ind && ind[slot]) ? ind[slot].slice() : [];
        if (req.append) { if (to) list.push(to); }
        else if (pos) {
          if (pos < 1 || pos > list.length) return { refused: `${slot} holds no position ${pos}.` };
          if (to) list[pos - 1] = to; else list.splice(pos - 1, 1);
        } else { list.length = 0; if (to) list.push(to); }
        return { patch: { op: "relink", target, path: slot, value: list } };
      }
      case "add": {
        if (!target) return none;
        if (!req.path) return { refused: "An instance of its own is added from its class card (“Add an instance”), or by duplicating one." };
        const value = newElement(g, key, req.path, req);
        if (value === null) return { refused: `${req.path} is not a collection this instance owns.` };
        /* a child entity: synthy's proposal into its owner's collection, when the bundle has it */
        if (value.$entity && typeof Synthy.proposeIndividual === "function") {
          const r = Synthy.proposeIndividual(g.gen, indexOf(domainFor(V.orgId).model), value.$entity, Object.assign({ owner: target }, value.$context ? { context: value.$context } : {}));
          if (r.ok) return { patch: r.patch };
        }
        return { patch: { op: "add", target, path: req.path, value } };
      }
      case "duplicate": {
        if (!target) return none;
        if (typeof Synthy.duplicatePatch !== "function") return { refused: "This page's synthy cannot duplicate an instance." };
        const r = Synthy.duplicatePatch(g.gen, target, {});
        if (!r.ok) return { refused: r.reason };
        /* the copy keeps the display texts and takes a label that tells it from the original (Patch,
           add: a duplicate), in the language the values are written in */
        const it = g.index.byKey.get(key);
        const patch = JSON.parse(JSON.stringify(r.patch));
        if (patch.value && typeof patch.value === "object" && !Array.isArray(patch.value))
          patch.value.$label = `${(it && it.label) || key} ${V.locale === "fr" ? "(copie)" : "(copy)"}`;
        return { patch };
      }
      case "remove":
        if (!target) return none;
        return { patch: Object.assign({ op: "remove", target }, req.path ? { path: req.path } : {}) };
      default:
        return { refused: `“${req.op}” is not an edit this page knows.` };
    }
  }
  /* the bounded context a new individual of a class goes into, when two contexts declare its name */
  function contextFor(cls) {
    const model = domainFor(V.orgId).model;
    const M = SpecyGenerationDiagrams.indexModel(model);
    if (!M.ambiguous(cls.name)) return undefined;
    const hit = cls.id ? index()[cls.id] : null;
    return hit && hit.ctx ? hit.ctx.name : undefined;
  }
  /* A new individual of a class (its own, not owned): synthy's proposal when the bundle has it — a
     fresh identity, its required slots drawn, the initial state of its machine — else its identity
     alone. One `add` patch; refused as any edit is. */
  function newInstancePatch(g, cls) {
    const context = contextFor(cls);
    if (typeof Synthy.proposeIndividual === "function") {
      const r = Synthy.proposeIndividual(g.gen, indexOf(domainFor(V.orgId).model), cls.name, context ? { context } : {});
      return r.ok ? { patch: r.patch } : { refused: r.reason };
    }
    const id = newIdentity(g, cls.name);
    const ctx = context ? { $context: context } : {};
    return { patch: { op: "add", target: Object.assign({ $ref: cls.name, id }, ctx), value: Object.assign({ $entity: cls.name, $id: id }, ctx, blankSlots(cls.name)) } };
  }
  function addInstanceOf(cls) {
    const g = currentGen();
    if (!cls || !g || g.status !== "ready" || !editingAvailable()) return;
    if (!atLast(g)) { g.notice = { ok: false, text: `No ${cls.name} added: ${offLastText(g)}` }; renderParts(); return; }
    if (!V.editing) { V.editing = true; V.drawn = null; }   // an edit: the Edit switch goes on
    const p = newInstancePatch(g, cls);
    const res = p.refused ? p : applyEdit(g, p.patch);
    if (res.refused) { g.notice = { ok: false, text: `No ${cls.name} added: ${res.refused}` }; renderParts(); return; }
    const key = SpecyGenerationDiagrams.keyOf(p.patch.target);
    V.focusAfter = key; V.inst = key;
  }
  /* the engine's request (onEdit): answered at once, or (a pick) once the reader chose */
  function onEdit(req) {
    const g = currentGen();
    if (!g || g.status !== "ready") return { refused: "These instances cannot be edited now." };
    if (!atLast(g)) return { refused: offLastText(g) };   // a fork from a past step is phase 7
    if (req.op === "undo") return undo() ? { done: true } : { refused: "Nothing to undo." };
    if (req.op === "redo") return redo() ? { done: true } : { refused: "Nothing to redo." };
    if (req.op === "pick") { openPicker(g, req); return undefined; }
    const p = patchOf(g, req);
    return p.refused ? { refused: p.refused } : applyEdit(g, p.patch, req.instance);
  }
  const answer = (req, a) => {
    if (req && req.id && V.handle && typeof V.handle.answer === "function") V.handle.answer(req.id, a);
    if (req && typeof req.resolve === "function") req.resolve(a);
  };
  /* ============ running the model (MODEL_TO_INSTANCES.md, phase 7; DERIVED-DIAGRAMS.md §13) ============
     The engine asks (an operation invoked on a card, the next thing due, everything due now); the page runs
     synthy's interpreter, keeps the generation it returns as an edit is kept (the undo history, the count of
     changes not saved), and draws its new last step. A refusal by the model is a step, drawn; a request the
     interpreter cannot run at all is answered with its reason. Acting from a past step forks (decision 13):
     the steps after it are set aside, kept in the history, once the reader has agreed (the request's `fork`). */
  const interpreterAvailable = () => typeof Synthy !== "undefined" && !!Synthy.interpreter && typeof Synthy.interpreter.applyCommand === "function";
  /* the model's commands by name, and the bounded context each name is declared in, from its parsed form */
  const modelNames = new WeakMap();
  function namesOf(model) {
    if (modelNames.has(model)) return modelNames.get(model);
    const commands = new Map(), contexts = new Map();
    const walk = (x, ctx) => {
      if (Array.isArray(x)) { x.forEach(y => walk(y, ctx)); return; }
      if (!x || typeof x !== "object") return;
      if (x.kind === "command" && typeof x.name === "string" && !commands.has(x.name)) commands.set(x.name, x);
      if (ctx && typeof x.name === "string" && !contexts.has(x.name)) contexts.set(x.name, ctx);
      for (const v of Object.values(x)) walk(v, ctx);
    };
    for (const o of model.organizations || []) for (const c of o.contexts || []) walk(c.modules || c, c.name);
    if (!(model.organizations || []).length) walk(model, null);
    for (const x of (model.modules || [])) walk(x, null);
    const out = { commands, contexts };
    modelNames.set(model, out);
    return out;
  }
  /* The operation a request names, as synthy's operationsOn tries it on the state acted on (the card's instance, or
     its class for a creating one): the arguments the card fills, the reader's fields over them, the model's
     defaults (an identity the model draws is the interpreter's). */
  function choiceFor(g, model, base, req) {
    if (typeof Synthy.interpreter.operationsOn !== "function") return { refused: "This page's synthy cannot say what an instance can do (no interpreter.operationsOn)." };
    const it = g.index.byKey.get(String(req.node || "").replace(/^ghost:/, ""));
    if (!it) return { refused: `${req.node} is not an instance of this generation.` };
    /* a creating operation is the class's: asked of the class (no id), the card it was asked from may not exist
       at the step acted from (a ghost, "not created yet") */
    const ref = Object.assign({ $ref: it.entity }, req.create ? {} : { id: it.id }, it.context ? { $context: it.context } : {});
    const res = Synthy.interpreter.operationsOn(model, base, ref);
    const c = ((res && res.operations) || []).find(x => x.operation === req.operation && (req.create ? x.on === "new" : x.on !== "new"));
    if (!c) return { refused: `${it.entity} has no operation “${req.operation}”${req.create ? " creating an instance" : ""} here` };
    if (c.outcome === "not-executable") {
      const m = c.report && (c.report.messages || []).find(x => /^OPS-N/.test(x.code)) || (c.report && c.report.messages || [])[0];
      return { refused: `“${c.operation}” cannot run: ${m ? `${m.code} ${m.message}` : (c.codes || []).join(", ")}` };
    }
    const args = Object.assign({}, c.arguments || {}, req.arguments || {});
    for (const fd of c.fields || []) if (!(fd.name in args) && fd.filled && fd.filled.value !== undefined) args[fd.name] = fd.filled.value;
    /* a field the model fills with a drawn identity (c.generated, R2.20) is left out: applyCommand draws it, the
       same from the same seed and step; the page makes no identity of its own */
    const missing = (c.missing || []).filter(m => args[m] === undefined || args[m] === "");
    if (missing.length) return { refused: `“${c.operation}” needs ${missing.join(", ")}`, fields: Object.fromEntries(missing.map(m => [m, "required"])) };
    if (!c.command) return { evaluate: { operation: c.operation, arguments: args } };
    return { invocation: Object.assign({ command: c.command, operation: c.operation, arguments: args }, c.from ? { from: c.from } : {}) };
  }
  /* What the cards' menus are computed on, at the step looked at: the generation itself at the last step, else its
     state then (synthy's timeline: the individuals at k, the log up to k), which is what an act from there starts
     from once forked; the fork itself is made only when the reader acts. What is due there is counted after the
     step is drawn (null meanwhile: the controls say "…"). Kept for the document and the step. */
  function runStateAt(g, k) {
    if (!interpreterAvailable() || !lastStep(g) && !(g.gen.individuals || []).length) return null;
    if (g.runState && g.runState.gen === g.gen && g.runState.k === k) return g.runState;
    let base = g.gen;
    if (k < lastStep(g)) {
      const tl = timelineAvailable() ? timelineOf(g) : null;
      try { base = tl ? Object.assign({}, g.gen, { individuals: tl.at(k), log: logOf(g).slice(0, k) }) : g.gen; } catch (e) { base = g.gen; }
    }
    g.runState = { gen: g.gen, k, base, due: null, next: "" };
    dueLater(g, g.runState);
    return g.runState;
  }
  /* What the generator left undone at the step (synthy's leftUndone, D26): not due, listed apart, the next first */
  function undoneOf(model, gen, k) {
    const I = Synthy.interpreter;
    if (typeof I.leftUndone !== "function") return {};
    const items = I.leftUndone(model, gen, k < (gen.log || []).length ? { cursor: k } : {}) || [];
    return items.length ? { undone: items.length, undoneNext: items[0] } : {};
  }
  /* What is due at the step: synthy's dueNow at the cursor (no fork); a bundle without it, the agenda of the state */
  function dueOf(model, gen, k, state) {
    const I = Synthy.interpreter;
    if (typeof I.dueNow === "function") {
      const r = I.dueNow(model, gen, k < (gen.log || []).length ? { cursor: k, limit: 1 } : { limit: 1 });
      const item = r.first && r.first[0];
      return Object.assign({ count: r.count, next: item ? item.command || item.event || "" : "", later: r.next || null }, undoneOf(model, gen, k));
    }
    const items = I.agenda(model, state) || [];
    const clock = Date.parse(typeof I.clockOf === "function" ? I.clockOf(state) : "");
    const now = items.filter(it => !Number.isFinite(clock) || Date.parse(it.due) <= clock);
    return { count: now.length, next: now[0] ? now[0].command || now[0].event || "" : "", later: items[now.length] || null };
  }
  /* What is due at the step drawn, counted once the step is drawn (never on the path of a jump), dropped if the
     reader has moved on or is still scrubbing; the step then drawn again with the count (no marks, the same
     diagram updated in place: the engine keeps the viewport, the callout, an open menu or form). */
  function dueLater(g, rs) {
    clearTimeout(V.dueTimer);
    V.dueTimer = setTimeout(function count() {
      V.dueTimer = null;
      const here = () => currentGen() === g && g.runState === rs && g.gen === rs.gen && cursorOf(g) === rs.k;
      if (!here()) return;
      if (V.tlBusy || Number.isInteger(V.tlWant)) { V.dueTimer = setTimeout(count, 120); return; }
      try {
        const r = dueOf(indexOf(domainFor(V.orgId).model), g.gen, rs.k, rs.base);
        rs.due = r.count; rs.next = r.next; rs.undone = r.undone || 0; rs.undoneNext = r.undoneNext || null;
      } catch (e) { console.warn("counting what is due failed:", e); rs.due = 0; }
      const run = V.file && V.file.diagram.run;
      if (!here() || !V.pane || (run && run.due === rs.due && (run.undone || 0) === rs.undone)) return;
      try { draw(g, domainFor(V.orgId), V.pane.querySelector(".iv-host"), signature(g)); } catch (e) { console.warn("drawing the count of what is due failed:", e); }
    }, 60);
  }
  /* The written stubs of a model (OPERATION_SEMANTICS.md §11): <stem>.stubs/*.ts beside <stem>.domain, as the
     server lists them (GET api/stubs/<stem>), each read from its path; run by the stub runner (stub-runner.js: a
     fresh Web Worker per run, no network, no DOM). None listed, or a server without the listing: the default stubs
     act, as without the runner. */
  function stubsFor(orgId) {
    let s = V.stubs[orgId];
    if (s) return s.promise;
    s = V.stubs[orgId] = { files: [], host: null };
    if (typeof SpecyStubRunner === "undefined") { s.promise = Promise.resolve(s); return s.promise; }
    const pathUrl = p => String(p).split("/").map(encodeURIComponent).join("/");
    s.promise = fetch(`api/stubs/${encodeURIComponent(orgId)}`, { cache: "no-cache" })
      .then(r => (r.ok ? r.json() : { files: [] }))
      .then(j => Promise.all((j.files || []).map(x => fetch(pathUrl(x.path), { cache: "no-cache" }).then(r => (r.ok ? r.text() : null), () => null).then(source => Object.assign({}, x, { source })))))
      .then(files => {
        s.files = files.filter(x => typeof x.source === "string");
        const stubs = SpecyStubRunner.stubsOf(s.files);
        const strip = typeof Synthy !== "undefined" && typeof Synthy.stripTypes === "function" ? src => Synthy.stripTypes(src) : null;
        s.host = stubs.size ? SpecyStubRunner.host(stubs, { strip }) : null;
        return s;
      }, e => { console.warn("the written stubs could not be listed:", e); return s; });
    return s.promise;
  }
  /* the RunEnv of the written stubs: the host that runs them, and their sources for synthy to sort (R11.9), list
     (R11.7) and report (OPS-W15) */
  const envOfStubs = s => (s && s.host ? { stubs: s.host, stubSources: s.host.written.map(w => Object.assign({ file: w.file, source: w.source, author: w.author }, w.sha256 ? { sha256: w.sha256 } : {})) } : {});
  /* the stub time budget of a run (R1.8): the generation's run.options.stubTimeBudget, else 100 ms */
  function budgetOf(g) {
    const v = g && g.gen && g.gen.run && g.gen.run.options ? g.gen.run.options.stubTimeBudget : undefined;
    if (Number.isFinite(v)) return v;
    const ms = /^(\d+)\s*ms$/i.exec(String(v || "")), s = /^PT(\d+(?:\.\d+)?)S$/i.exec(String(v || ""));
    return ms ? parseInt(ms[1], 10) : s ? Math.round(parseFloat(s[1]) * 1000) : 100;
  }
  /* the steps a fork sets aside, as a subject: "the step after it is" / "the 37 steps after it are" */
  const setAside = m => (m === 1 ? "the step after it is" : `the ${fmt(m)} steps after it are`) + " set aside";
  const forkText = g => `You are looking at step ${fmt(cursorOf(g))} of ${fmt(lastStep(g))}: acting from it forks a new generation; ${setAside(lastStep(g) - cursorOf(g))}.`;
  /* the offers a refused invocation came with (the operations that would make its precondition hold), by step */
  const offersOfStep = new WeakMap();
  async function runAct(req) {
    const g = currentGen(), d = V.orgId ? domainFor(V.orgId) : null;
    if (!g || g.status !== "ready" || !d || d.status !== "ready") return { refused: "These instances cannot be run now." };
    if (!interpreterAvailable()) return { refused: "This page's synthy has no interpreter." };
    const I = Synthy.interpreter, model = indexOf(d.model);
    const stubs = await stubsFor(V.orgId);
    if (currentGen() !== g) return { refused: "The generation changed before the act could run." };
    const host = stubs.host;
    if (host) host.budgetMs = budgetOf(g);
    const env = envOfStubs(stubs);
    const genBefore = g.gen;
    let base = g.gen, forked = null;
    if (!atLast(g)) {
      if (!req.fork) return { refused: forkText(g) };
      const f = I.fork(model, g.gen, { step: cursorOf(g) });
      if (!f.error && Array.isArray(f.notKnown) && f.notKnown.length) forkGaps.set(f.generation, { at: cursorOf(g), list: f.notKnown });
      if (f.error) return { refused: f.error.message };
      base = f.generation;
      forked = { at: cursorOf(g), after: lastStep(g) - cursorOf(g) };
    }
    let r;
    /* the interpreter's call: an answer for the engine, or the run's result; with written stubs, run again from the
       start each time one has answered in its Worker (stub-runner.js) */
    const act = () => {
      if (req.op === "invoke") {
        const inv = choiceFor(g, model, base, req);
        if (inv.refused) return { answer: Object.assign({ refused: inv.refused }, inv.fields ? { fields: inv.fields } : {}) };
        if (inv.evaluate) {
          /* a safe operation (no command): its value, said in the pane; no step */
          const v = I.evaluate(model, base, inv.evaluate, env);
          if (v.error) return { answer: { refused: v.error.message } };
          g.notice = { ok: true, text: `${inv.evaluate.operation}: ${typeof v.value === "object" ? JSON.stringify(v.value) : String(v.value)} (evaluated on step ${fmt(cursorOf(g))}, no step appended)` };
          later(redraw);
          return { answer: { done: true } };
        }
        return { r: I.applyCommand(model, base, inv.invocation, env) };
      }
      if (req.op === "inject") {
        if (typeof I.inject !== "function") return { answer: { refused: "This page's synthy cannot inject an event." } };
        return { r: I.inject(model, base, Object.assign({ event: req.event, payload: Object.assign({}, req.arguments || {}) }, req.context ? { context: req.context } : {}), env) };
      }
      if (req.op === "run-undone") {
        /* one item the generator left undone, the reader's choice, run at the clock (origin agenda) */
        if (typeof I.runLeftUndone !== "function") return { answer: { refused: "This page's synthy cannot run what the generator left undone." } };
        /* exactly the item the reader read (run.undoneNext.item, sent back by the engine), never another */
        if (!req.item) return { answer: { refused: "No item left undone was named: nothing was run." } };
        return { r: I.runLeftUndone(model, base, { item: req.item }, env) };
      }
      if (req.op === "step") return { r: I.next(model, base, {}, env) };
      if (req.op === "run-until-quiet") return { r: I.runUntilQuiet(model, base, {}, env) };
      return { answer: { refused: `The page does not run “${req.op}”.` } };
    };
    try {
      const out = host ? await SpecyStubRunner.withStubs(host, act) : act();
      if (out.answer) return out.answer;
      r = out.r;
    } catch (e) { console.warn("interpreter failed:", e); return { refused: `The interpreter failed: ${String(e && e.message || e)}` }; }
    /* the reader may have undone, edited or opened another generation while a stub ran */
    if (currentGen() !== g || g.gen !== genBefore) return { refused: "The generation changed while a stub ran: nothing was appended." };
    if (r.error) return { refused: r.error.message };
    const added = (r.generation.log || []).length - (base.log || []).length;
    if (!added && !forked) {
      if (req.op === "invoke") return { refused: "The operation appended no step." };
      if (req.op === "inject") return { refused: "The event appended no step." };
      if (req.op === "run-undone") return { refused: "The item left undone appended no step." };
      /* nothing due now: when the next thing is, if anything is (Step takes it, moving the clock) */
      let later = null;
      try { later = dueOf(model, base, (base.log || []).length, base).later; } catch (e) { later = null; }
      return { refused: later ? `Nothing is due now; the next thing is due ${instantText(later.due, ((g.gen && g.gen.view) || {}).timeZone)} (Step takes it).` : "Nothing is due." };
    }
    if (r.offers && added) offersOfStep.set(r.generation.log[r.generation.log.length - 1], r.offers);
    if (forkGaps.has(base) && !forkGaps.has(r.generation)) forkGaps.set(r.generation, forkGaps.get(base));
    g.undo = (g.undo || []).concat([g.gen]);
    g.redo = [];
    setData(g, r.generation, +1);
    g.cursor = lastStep(g);   // the step the act appended, looked at
    g.tlLooked = true;
    g.notice = forked ? { ok: true, text: `Forked at step ${fmt(forked.at)}: ${setAside(forked.after)} (Undo brings ${forked.after === 1 ? "it" : "them"} back).` }
      : (r.messages || []).length ? { ok: false, text: r.messages.map(m => `${m.code} ${m.message}`).join(" · ") } : null;
    const last = r.generation.log[r.generation.log.length - 1];
    V.actedOn = (last && last.about ? SpecyGenerationDiagrams.keyOf(last.about) : null) || (req.node ? String(req.node).replace(/^ghost:/, "") : null);
    later(redraw);
    return { done: true };
  }
  /* The executability report of the model on screen (OPERATION_SEMANTICS.md §10), by bounded context: each
     operation executable, with a stub, or not executable, with the reason of each code; the other elements
     the report names (events, reactions, invariants, machines) where it says something about them */
  /* A card's menu asked when it opens (§13): its operations tried with the written stubs. The converter computes the
     menu in one go and cannot wait, so the stubs its tries call (the card's, and those of the instances its offers
     act on) are run in their Workers first; the converter then reads their answers. */
  async function menuAct(req) {
    if (!V.menuOf) return { cancelled: true };
    const g = currentGen(), d = V.orgId ? domainFor(V.orgId) : null;
    const s = V.orgId ? await stubsFor(V.orgId) : null;
    if (s && s.host && g && g.status === "ready" && d && d.status === "ready" && typeof Synthy.interpreter.operationsOn === "function") {
      const rs = runStateAt(g, cursorOf(g)), model = indexOf(d.model), env = envOfStubs(s);
      const it = g.index.byKey.get(String(req.node || "").replace(/^ghost:/, ""));
      const warm = async ref => { try { return await SpecyStubRunner.withStubs(s.host, () => Synthy.interpreter.operationsOn(model, rs.base, ref, env)); } catch (e) { return null; } };
      if (it && rs) {
        const res = await warm(Object.assign({ $ref: it.entity, id: it.id }, it.context ? { $context: it.context } : {}));
        for (const c of (res && res.operations) || []) for (const of of c.offers || []) for (const x of of.actions || of.operations || []) {
          const about = x && typeof x === "object" && x.about ? x.about : of.about;
          if (about && typeof about === "object" && about.$ref) await warm(about);
        }
      }
    }
    if (!V.menuOf) return { cancelled: true };
    try { return V.menuOf(req.node) || {}; } catch (e) { console.warn("menu failed:", e); return { cancelled: true }; }
  }
  function reportOf(d) {
    if (!d || d.status !== "ready" || !interpreterAvailable() || typeof Synthy.interpreter.report !== "function") return null;
    const s = V.stubs[V.orgId];
    if (d.report && d.report.model === d.model && d.report.host === (s && s.host)) return d.report;
    let entries = [];
    try { entries = Synthy.interpreter.report(indexOf(d.model), envOfStubs(s)) || []; } catch (e) { console.warn("executability report failed:", e); }
    const subject = el => { const m = /^(?:reaction|error event|event|projection|machine|invariant)\s+([^.\s]+)/.exec(el) || /^([^.\s]+)\./.exec(el); return m ? m[1] : el; };
    const contexts = namesOf(d.model).contexts, byContext = new Map(), counts = { executable: 0, stub: 0, not: 0 };
    /* a name two contexts declare comes prefixed by its context (`Planning.Board."Add a column"`, any kind of element) */
    const ctxNames = new Set(contexts.values());
    /* the prefix only when what follows still names an element: Context.Class.op, or <kind> Context.Name */
    const contextOf = el => { const k = /^(?:reaction|error event|event|projection|machine|invariant)\s+(.+)$/.exec(el), m = k ? /^([^.\s"]+)\.[^.\s"]/.exec(k[1]) : /^([^.\s"]+)\.[^.\s"]+\./.exec(el); return m && ctxNames.has(m[1]) ? m[1] : contexts.get(subject(el)) || ""; };
    for (const e of entries) {
      const ctx = contextOf(e.element);
      if (!byContext.has(ctx)) byContext.set(ctx, []);
      byContext.get(ctx).push(e);
      if (e.class === "executable") counts.executable++; else if (e.class === "with a stub") counts.stub++; else if (e.class === "not executable") counts.not++;
    }
    d.report = { model: d.model, host: s && s.host, entries, byContext, counts };
    return d.report;
  }
  function reportHtml(d) {
    const rep = reportOf(d);
    if (!rep) return "";
    /* an element is "Class.operation", or "<kind> <name>" (reaction, event, error event, projection, machine, invariant) */
    const ctxNames = new Set(namesOf(d.model).contexts.values());
    /* without the context a name may lead with (the report's prefix for a name two contexts declare): the group says it */
    const unprefixed = s => { const m = /^([^.\s"]+)\.(.+\..+)$/.exec(s); return m && ctxNames.has(m[1]) ? m[2] : s; };
    const parts = el => { const k = /^(reaction|error event|event|projection|machine|invariant)\s+(.+)$/.exec(el); if (k) return { where: k[1], name: unprefixed(k[2]) }; const c = /^([^.\s"]+)\.(.+)$/.exec(unprefixed(el)); return c ? { where: c[1], name: c[2].replace(/^"(.*)"$/, "$1") } : { where: "", name: el }; };
    const msgs = e => (e.messages || []).map(m => `<div class="iv-decl"><span class="chip ${e.class === "not executable" ? "req" : "warn"}">${esc(m.code)}</span> ${esc(m.message)}</div>`).join("");
    /* the stubs that answer it (R11.6, R11.9): written, with its file and author, or the default one; and what a
       plausible default lacks (§10.1) */
    const stubsOf = e => (e.stubs || []).map(x => `<div class="iv-decl iv-stub"><span class="chip ${x.author === "default" ? "" : "warn"}">${esc(x.kind || "stub")}</span> ${esc(x.path)}: ${x.author === "default" ? "the default stub" : `written by ${esc(x.author === "agent" ? "an agent" : x.author === "human" ? "a person" : x.author)}${x.file ? `, <code>${esc(x.file)}</code>` : ""}`}</div>`).join("") +
      (e.missing || []).map(x => `<div class="iv-decl iv-stub"><span class="chip req">${esc(x.code)}</span> missing for a stub: ${esc(x.what)}</div>`).join("") +
      /* an operation a stub stands in for: the operations that call it */
      ((e.callers || []).length ? `<div class="iv-decl iv-stub"><span class="chip">called by</span> ${e.callers.map(x => esc(String(x).replace(/"/g, ""))).join(", ")}</div>` : "");
    let html = `<div class="iv-report" aria-label="Executability report">`;
    for (const [ctx, list] of [...rep.byContext.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const ops = list.filter(e => e.class), others = list.filter(e => !e.class && (e.messages || []).length);
      const n = c => ops.filter(e => e.class === c).length;
      html += `<div class="iv-report-ctx"><b>${esc(ctx || "the model")}</b> <span class="iv-hint">${fmt(n("executable"))} run · ${fmt(n("with a stub"))} with a stub · ${fmt(n("not executable"))} do not</span><ul class="iv-list">` +
        ops.filter(e => e.class !== "executable").map(e => { const p = parts(e.element); return `<li><span class="chip ${e.class === "not executable" ? "req" : "warn"}">${esc(e.class)}</span> <span class="iv-where">${esc(p.where)}</span> ${esc(p.name)}${stubsOf(e)}${msgs(e)}</li>`; }).join("") +
        (n("executable") ? `<li class="iv-report-ok"><span class="chip">executable</span> ${ops.filter(e => e.class === "executable").map(e => esc(e.element.replace(/"/g, ""))).join(", ")}</li>` : "") +
        others.map(e => { const p = parts(e.element); return `<li><span class="chip">${esc(p.where || "note")}</span> ${esc(p.name)}${msgs(e)}</li>`; }).join("") +
        `</ul></div>`;
    }
    return html + `</div>`;
  }

  /* `card`: the card the request came from, kept in place on the screen by the redraw */
  function applyEdit(g, patch, card) {
    const before = g.index;
    let r;
    try { r = Synthy.applyPatch(g.gen, indexOf(domainFor(V.orgId).model), patch); }
    catch (e) { console.warn("applyPatch failed:", e); return { refused: `The edit could not be applied: ${String(e && e.message || e)}` }; }
    if (!r.ok) return { refused: r.reason };
    g.undo = (g.undo || []).concat([g.gen]);
    g.redo = [];
    setData(g, r.generation, +1);
    g.notice = r.dangling && r.dangling.length ? danglingNotice(g, before, patch, r.dangling) : null;
    /* an instance of its own an edit adds (a duplicate) joins the lens of a dataset, drawn in place */
    if (patch.op === "add" && !patch.path && !isStory(g)) widenLens(g, SpecyGenerationDiagrams.keyOf(patch.target));
    V.actedOn = card || null;
    later(redraw);
    return { done: true };
  }
  /* the generation on screen is another document: its index again, the rule checks evaluated again
     for what is drawn, the count of edits not saved */
  /* A forked generation's slots not known as of the fork's step (synthesis' fork: notKnown, R12.7): they hold the
     original's final value. Kept by generation object, carried to the generations an edit or an act makes from it;
     a step after the fork that sets one makes it known again. */
  const forkGaps = new WeakMap();
  function notKnownAt(g, k) {
    const fg = forkGaps.get(g.gen);
    if (!fg || !fg.list.length || k < fg.at) return null;
    const set = new Set();
    for (const s of logOf(g).slice(fg.at, k)) for (const c of (s && s.changes) || []) if (c && c.target) set.add(`${SpecyGenerationDiagrams.keyOf(c.target)}|${c.path}`);
    const list = fg.list.filter(x => x && x.target && !set.has(`${SpecyGenerationDiagrams.keyOf(x.target)}|${x.path}`));
    if (!list.length) return null;
    const map = {};
    for (const x of list) (map[SpecyGenerationDiagrams.keyOf(x.target)] = map[SpecyGenerationDiagrams.keyOf(x.target)] || []).push(String(x.path));
    return { list, map };
  }
  function setData(g, gen, delta) {
    if (!forkGaps.has(gen) && forkGaps.has(g.gen) && (gen.log || []).length >= logOf(g).length) forkGaps.set(gen, forkGaps.get(g.gen));
    const onLast = atLast(g);   // an edit appends its step: a cursor on the last step stays on the last step
    g.gen = gen;
    g.cursor = onLast ? lastStep(g) : Math.min(cursorOf(g), lastStep(g));
    g.index = indexGeneration(gen, domainFor(V.orgId).model);
    g.rules = null;
    g.edits = (g.edits || 0) + delta;
  }
  function redraw() {
    const g = currentGen(), d = V.orgId ? domainFor(V.orgId) : null;
    if (!V.pane || !g || g.status !== "ready" || !d || d.status !== "ready") return;
    if (V.lens.ids) V.lens = { root: V.lens.root, ids: V.lens.ids.filter(k => g.index.byKey.has(k)) };   // an undone duplicate leaves the lens
    if (!isStory(g) && !V.lens.root && !(V.lens.ids && V.lens.ids.length)) V.lens = { root: null, ids: null };
    ensureLens(g);
    const first = V.actedOn; V.actedOn = null;
    draw(g, d, V.pane.querySelector(".iv-host"), signature(g), { mark: true, first });
    renderParts();
    if (V.focusAfter) { const key = V.focusAfter; V.focusAfter = null; focusWhenDrawn(key); }   // an instance just added
    syncHash();
  }
  function widenLens(g, key) {
    const keys = V.lens.ids && V.lens.ids.length ? V.lens.ids : V.lens.root ? firstOf(g, V.lens.root).map(i => i.key) : [];
    if (keys.includes(key) || !g.index.byKey.has(key)) return;
    V.lens = { root: null, ids: keys.concat([key]) };
    /* the same diagram, for as long as the lens is this one: update, not a new mount */
    V.keepModelId = V.file ? { id: V.file.model.id, lens: JSON.stringify(V.lens) } : null;
  }
  function undo() {
    const g = currentGen();
    if (!g || g.status !== "ready") return false;
    if (g.undo && g.undo.length) {
      g.redo = (g.redo || []).concat([g.gen]);
      const prev = g.undo[g.undo.length - 1];
      g.undo = g.undo.slice(0, -1);
      setData(g, prev, -1);
      g.notice = null;
      later(redraw);
      return true;
    }
    /* a generation reopened: its last patch undone by synthy, the step it recorded put back */
    if ((g.gen.patches || []).length && typeof Synthy.undoLastPatch === "function") {
      const r = Synthy.undoLastPatch(g.gen, indexOf(domainFor(V.orgId).model));
      if (!r.ok) { g.notice = { ok: false, text: r.reason }; renderParts(); return false; }
      g.redo = (g.redo || []).concat([g.gen]);
      setData(g, r.generation, -1);
      g.notice = null;
      later(redraw);
      return true;
    }
    return false;
  }
  function redo() {
    const g = currentGen();
    if (!g || !g.redo || !g.redo.length) return false;
    g.undo = (g.undo || []).concat([g.gen]);
    const next = g.redo[g.redo.length - 1];
    g.redo = g.redo.slice(0, -1);
    setData(g, next, +1);
    g.notice = null;
    later(redraw);
    return true;
  }
  const canUndo = g => !!g && ((g.undo && g.undo.length > 0) || ((g.gen && g.gen.patches || []).length > 0 && typeof Synthy !== "undefined" && typeof Synthy.undoLastPatch === "function"));
  /* after a deletion: the references left pointing at what it deleted (the document records nothing more) */
  function danglingNotice(g, before, patch, dangling) {
    const label = (ix, key) => { const it = ix && ix.byKey.get(key); return it ? it.label : key; };
    const K = SpecyGenerationDiagrams.keyOf;
    return {
      ok: false, kind: "dangling",
      text: `«${label(before, K(patch.target))}» deleted. ${plural(dangling.length, "reference")} now point${dangling.length === 1 ? "s" : ""} at an instance the generation no longer holds:`,
      items: dangling.map(x => `«${label(g.index, K(x.from))}» · ${x.path} → «${label(before, K(x.to))}»`),
    };
  }
  /* a patch that no longer applies (Replay) is removed only by the reader */
  function removeSkipped(k) {
    const g = currentGen();
    if (!g || g.status !== "ready" || typeof Synthy.removePatch !== "function") return;
    const r = Synthy.removePatch(g.gen, indexOf(domainFor(V.orgId).model), k);
    if (!r.ok) { g.notice = { ok: false, text: r.reason }; renderParts(); return; }
    g.undo = (g.undo || []).concat([g.gen]);
    g.redo = [];
    setData(g, r.generation, +1);
    g.skipped = (g.skipped || []).filter(s => s.patch !== k).map(s => (s.patch > k ? Object.assign({}, s, { patch: s.patch - 1 }) : s));
    later(redraw);
  }
  const patchText = p => (p ? `${p.op} ${SpecyGenerationDiagrams.keyOf(p.target)}${p.path ? ` · ${p.path}` : ""}` : "an edit");

  /* ---- the picker: where a reference points, chosen among the instances of what it accepts ---- */
  function openPicker(g, req) {
    const ind = individualOf(g.gen, req.instance);
    const { slot, pos } = splitPos(req.path || "");
    const desc = ind ? describeFor(domainFor(V.orgId).model)(ind.$entity, slot, ind) : undefined;
    if (!desc || !desc.reference) { answer(req, { refused: `${req.path || "This row"} is not a reference.` }); return; }
    const r = desc.reference;
    V.picker = {
      req, instance: req.instance, slot, pos, append: !!req.append, accepts: r.accepts || [], several: !!r.several,
      canEmpty: !req.append && (pos ? true : r.several || r.min === 0 || desc.optional), query: "",
      label: (g.index.byKey.get(req.instance) || {}).label || req.instance,
    };
    renderParts();
    const q = V.pane && V.pane.querySelector('[data-iv="pick-query"]');
    if (q) q.focus();
  }
  function candidates(g, p) {
    const out = [];
    for (const a of p.accepts) {
      const [ctxName, cls] = a.includes("/") ? a.split("/") : [null, a];
      for (const it of g.index.byName.get(cls) || []) if (!ctxName || it.context === ctxName) out.push(it);
    }
    const q = p.query.trim().toLowerCase();
    return q ? out.filter(it => it.label.toLowerCase().includes(q) || String(it.id).toLowerCase().includes(q) || it.key.toLowerCase().includes(q)) : out;
  }
  function choose(key) {
    const p = V.picker, g = currentGen();
    if (!p || !g) return;
    V.picker = null;
    const res = (() => {
      const pp = patchOf(g, { op: "relink", instance: p.instance, path: p.pos ? `${p.slot}[${p.pos}]` : p.slot, target: key, append: p.append });
      return pp.refused ? { refused: pp.refused } : applyEdit(g, pp.patch, p.instance);
    })();
    answer(p.req, res);
    if (res.refused) { g.notice = { ok: false, text: res.refused }; }
    renderParts();
  }
  /* a cancelled picker is not a refusal: the row goes back to rest, no sentence (§11) */
  function cancelPicker() {
    const p = V.picker;
    V.picker = null;
    if (p) answer(p.req, { cancelled: true });
    renderParts();
  }
  const PICKED = 50;
  function pickerListHtml(g, p) {
    const all = candidates(g, p), shown = all.slice(0, PICKED);
    const items = shown.map(it => `<li><button class="iv-link" data-iv="pick-choose" data-key="${esc(it.key)}">${esc(it.label)}</button>` +
      ` <span class="iv-hint">${esc(it.entity)} · ${esc(String(it.id).slice(0, 12))}${it.state ? ` · ${esc(it.state)}` : ""}</span></li>`).join("");
    return `<ul class="iv-picker-list">${items || `<li class="iv-hint">no instance of ${esc(p.accepts.join(", "))}${p.query ? " matches" : " in this generation"}</li>`}</ul>` +
      (all.length > shown.length ? `<div class="iv-hint">${fmt(all.length - shown.length)} more: narrow the search</div>` : "");
  }
  function pickerHtml(g) {
    const p = V.picker;
    if (!p || !g || !g.index) return "";
    const where = `${p.slot}${p.pos ? `[${p.pos}]` : p.append ? " (a new one)" : ""}`;
    return `<div class="iv-picker-head">Point «${esc(p.label)}» · <b>${esc(where)}</b> at an instance of ${esc(p.accepts.join(" or "))}</div>` +
      `<input type="search" data-iv="pick-query" value="${esc(p.query)}" placeholder="find by name or identity" aria-label="Find an instance" autocomplete="off" />` +
      `<div class="iv-picker-body">${pickerListHtml(g, p)}</div>` +
      `<div class="iv-picker-actions">${p.canEmpty ? `<button class="iv-btn" data-iv="pick-none">${p.pos ? "Take this one out" : "Nothing: empty it"}</button>` : ""}` +
      `<button class="iv-btn" data-iv="pick-cancel">Cancel</button></div>`;
  }
  /* what the last edit says: the references a deletion left dangling, a refusal, a regeneration */
  function noticeHtml(g) {
    const n = g && g.notice;
    if (!n) return "";
    return `<div class="iv-notice${n.ok ? "" : " bad"}">${esc(n.text)}${(n.items || []).length ? `<ul class="iv-dangling">${n.items.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}</div>` +
      `<button class="iv-link" data-iv="notice-close">close</button>`;
  }
  /* leaving the page with edits not saved asks first */
  window.addEventListener("beforeunload", e => {
    if (!Object.values(V.gens).some(g => g && g.edits)) return;
    e.preventDefault();
    e.returnValue = "";
  });

  /* ============ the timeline (MODEL_TO_INSTANCES.md, phase 5) ============
     A generation with a log is looked at as of one step, its cursor (GENERATION-METAMODEL.md, Log):
     0 is before the first step, the last step is the state its individuals hold. The cursor belongs to
     the generation on screen; the route names it when it is not the last step
     (`/instances/<generation>@<k>/…`), and Save as… keeps it in `view.cursor`, never past the last
     step. A move draws the state at the cursor in place (update, the card of the step looked at first
     in `changed`, so that it stays where it is on the screen); moves asked faster than they are drawn
     are dropped, only the last one is drawn. Editing is at the last step only: an edit appends its own
     step, and a cursor on the last step stays on the last step. */
  const logOf = g => (g && g.gen && Array.isArray(g.gen.log) ? g.gen.log : []);
  const lastStep = g => logOf(g).length;
  /* without synthy's timeline nothing steps: the last step */
  const cursorOf = g => { const n = lastStep(g); return g && Number.isInteger(g.cursor) && timelineAvailable() ? Math.max(0, Math.min(g.cursor, n)) : n; };
  const atLast = g => cursorOf(g) === lastStep(g);
  const timelineAvailable = () => typeof Synthy !== "undefined" && typeof Synthy.timeline === "function";
  const offLastText = g => `You are looking at step ${fmt(cursorOf(g))} of ${fmt(lastStep(g))}; go to the last step to edit.`;
  /* synthy's timeline of the document on screen (one per document, made when first asked): the
     individuals as of any step, the same however one gets there; what a step did; what is exact */
  function timelineOf(g) {
    if (!g.tl || g.tl.gen !== g.gen) {
      let t = null;
      try { t = Synthy.timeline(g.gen, indexOf(domainFor(V.orgId).model)); } catch (e) { console.warn("timeline failed:", e); }
      g.tl = { gen: g.gen, t, keys: new Map() };
    }
    return g.tl.t;
  }
  /* every key a list of individuals holds, owned ones included */
  function keysOf(individuals) {
    const out = new Set(), G = SpecyGenerationDiagrams;
    const visit = ind => {
      if (!ind || typeof ind !== "object" || !("$entity" in ind)) return;
      out.add(G.keyOf(ind));
      for (const [k, v] of Object.entries(ind)) if (k[0] !== "$" && Array.isArray(v)) for (const x of v) visit(x);
    };
    for (const ind of individuals || []) visit(ind);
    return out;
  }
  /* The generation as of step k, to draw: synthy's `generationAt(k)` (its individuals then, the rules
     the state then can decide, the same values then, the log whole). A dataset draws a few of its
     thousands of instances: the same document is assembled from `at(k)`, `checksAt(k, { about })` on
     the cards the lens draws, and `sameValuesAt(k)` (app-generation: the same file, byte for byte),
     at a fraction of the cost. Every check is passed: the converter folds the field constraints that hold. */
  function docAt(g, k, about) {
    const t = timelineOf(g), tl = g.tl;
    if (!about && typeof t.generationAt === "function") {
      const doc = t.generationAt(k);
      undecidedAt(g, k, () => t.checksAt(k, {}));
      if (!tl.keys.has(k)) { tl.keys.set(k, keysOf(doc.individuals)); while (tl.keys.size > 8) tl.keys.delete(tl.keys.keys().next().value); }
      return { doc: Object.assign({}, doc, { view: g.gen.view || doc.view }), keys: tl.keys.get(k) };
    }
    const individuals = t.at(k);
    if (!tl.keys.has(k)) {
      tl.keys.set(k, keysOf(individuals));
      while (tl.keys.size > 8) tl.keys.delete(tl.keys.keys().next().value);
    }
    const keys = tl.keys.get(k);
    const refs = about ? about.filter(key => keys.has(key)).map(key => refOf(g, key)).filter(Boolean) : null;
    let checks = [];
    try {
      const r = refs ? t.checksAt(k, { about: refs }) : t.checksAt(k, {});
      checks = r.checks || [];
      undecidedAt(g, k, () => r);
    }
    catch (e) { console.warn("rules at a step failed:", e); }
    return { doc: Object.assign({}, g.gen, { individuals, checks, sameValues: t.sameValuesAt(k) }), keys };
  }
  /* The rules not decided at step k: they read a slot whose value then is not known, synthy's unreadable
     entries of cause "inexact-at-step"; neither ✓ nor ✗ at k. The other causes (not-held, partial, beyond,
     unreadable-rule) are not about the step: the banner counts the rules synthy cannot read. */
  function undecidedAt(g, k, checks) {
    let list = [];
    try { list = ((checks() || {}).unreadable || []).filter(u => u && u.cause === "inexact-at-step"); } catch (e) { list = []; }
    g.tl.undecided = { k, list };
  }
  /* the slots showing their final value at step k (decision 17), by instance: synthy's reading */
  function inexactAt(g, k) {
    const t = timelineOf(g), tl = g.tl;
    if (!t || typeof t.inexactAt !== "function") return null;
    if (!tl.inexact || tl.inexact.k !== k) tl.inexact = { k, map: t.inexactAt(k) || {} };
    return tl.inexact.map;
  }
  /* synthy writes `Context.Entity:id` when two contexts declare the name: the page's keys are `Entity:id` */
  const plainKey = key => { const s = String(key || ""), i = s.indexOf(":"), e = i > 0 ? s.slice(0, i) : s; return e.includes(".") ? e.slice(e.lastIndexOf(".") + 1) + s.slice(i) : s; };
  /* the instances a dataset's lens draws as its roots at the last step */
  const lensKeys = g => (V.lens.ids && V.lens.ids.length ? V.lens.ids : V.lens.root ? firstOf(g, V.lens.root).map(i => i.key) : []);
  const stepKey = s => (s && s.about ? SpecyGenerationDiagrams.keyOf(s.about) : null);
  /* the instances a step touches: the one it is about, those it created or removed, those it changed */
  function stepKeys(s) {
    const G = SpecyGenerationDiagrams, out = new Set();
    const add = r => { if (r && typeof r === "object") out.add(G.keyOf(r)); };
    add(s.about);
    for (const r of s.created || []) add(r);
    for (const r of s.removed || []) add(r);
    for (const c of s.changes || []) add(c && c.target);
    return out;
  }
  /* the card a key is drawn as: its own, else the card of the instance that owns it */
  function cardOfKey(g, key) {
    if (!key || !V.file) return null;
    if (drawnInFull(key)) return key;
    const it = g.index.byKey.get(key);
    return it && it.top && drawnInFull(it.top) ? it.top : null;
  }
  /* The instance cards the pane draws at the last step (the lens and what it draws around it): what
     "the steps about what is drawn" are about */
  function drawnAtLast(g) {
    const sig = `${V.source}|${JSON.stringify(V.lens)}|${prefs.count}|${prefs.depth}|${lastStep(g)}`;
    if (g.tlDrawn && g.tlDrawn.sig === sig) return g.tlDrawn.keys;
    let file = atLast(g) && V.file ? V.file : null;
    if (!file) {
      const opts = { org: V.orgId, locale: V.locale || "en", rules: false, cursor: lastStep(g) };
      if (V.lens.ids && V.lens.ids.length) opts.lens = { roots: V.lens.ids, depth: prefs.depth };
      else if (V.lens.root) Object.assign(opts, { entity: V.lens.root, count: Math.min(MAX_COUNT, prefs.count), depth: prefs.depth });
      try { file = SpecyGenerationDiagrams.generationDiagram(g.gen, domainFor(V.orgId).model, opts).file; } catch (e) { file = null; }
    }
    const keys = new Set(file ? file.diagram.nodes.filter(n => n.type === "instance-card").map(n => n.id) : []);
    g.tlDrawn = { sig, keys };
    return keys;
  }
  /* the stepping restricted to the steps about what is drawn (a dataset): those steps, with 0 and the
     last step; null when every step is stepped through */
  /* "only the steps about what is drawn", per generation: as the reader set it, else on for a generation opened
     with a lens in its stored view (a generation made from a scenario with pins carries them so: its log is
     mostly about what the lens does not draw) */
  const onlyAbout = g => (typeof g.tlOnly === "boolean" ? g.tlOnly : !!g.tlOnlyAtOpen);
  function shownSteps(g) {
    if (!onlyAbout(g) || isStory(g)) return null;
    const drawn = drawnAtLast(g), log = logOf(g);
    const sig = `${g.tlDrawn.sig}|${log.length}`;
    if (g.tlShown && g.tlShown.sig === sig && g.tlShown.gen === g.gen) return g.tlShown.list;
    const about = [];
    log.forEach((s, i) => {
      for (const key of stepKeys(s || {})) {
        const it = g.index.byKey.get(key);
        if (drawn.has(key) || (it && it.top && drawn.has(it.top))) { about.push(i + 1); break; }
      }
    });
    const list = [0].concat(about);
    if (list[list.length - 1] !== log.length) list.push(log.length);
    g.tlShown = { sig, gen: g.gen, list, about: about.length };
    return list;
  }
  /* A move of the cursor: the controls follow at once, the drawing as soon as it can. A move asked
     while another is drawn replaces the one waiting: scrubbing fast draws the last step asked. */
  function moveCursor(k) {
    const g = currentGen();
    if (!g || g.status !== "ready" || !lastStep(g) || !timelineAvailable()) return;
    V.tlWant = Math.max(0, Math.min(lastStep(g), Math.round(Number(k) || 0)));
    renderTimeline(g);
    if (V.tlBusy) return;
    V.tlBusy = true;
    requestAnimationFrame(drawWanted);
  }
  let hashTimer = null;
  const hashSoon = () => { clearTimeout(hashTimer); hashTimer = setTimeout(syncHash, 200); };
  function drawWanted() {
    const g = currentGen(), d = V.orgId ? domainFor(V.orgId) : null;
    const k = V.tlWant;
    V.tlWant = null;
    if (!V.pane || !g || g.status !== "ready" || !d || d.status !== "ready" || !Number.isInteger(k)) { V.tlBusy = false; return; }
    const from = cursorOf(g);
    if (k !== from) {
      g.cursor = k;
      g.tlLooked = true;
      /* the same diagram, drawn at another step: updated in place, not mounted again */
      if (V.file && !V.keepModelId) V.keepModelId = { id: V.file.model.id, lens: JSON.stringify(V.lens) };
      const first = cardOfKey(g, stepKey(logOf(g)[k - 1] || logOf(g)[from - 1]));
      try { draw(g, d, V.pane.querySelector(".iv-host"), signature(g), { mark: true, first }); }
      catch (e) { console.warn("timeline step failed:", e); }
      V.tlDraws = (V.tlDraws || 0) + 1;
      renderHead();
      part("class").innerHTML = classHtml(g);
      hashSoon();
    }
    renderTimeline(g);
    if (Number.isInteger(V.tlWant)) requestAnimationFrame(drawWanted);
    else V.tlBusy = false;
  }
  /* first, back, forward, last: back and forward go to the previous / next step stepped through */
  function stepBy(how) {
    const g = currentGen();
    if (!g || g.status !== "ready" || !lastStep(g)) return;
    const n = lastStep(g), k = Number.isInteger(V.tlWant) ? V.tlWant : cursorOf(g), list = shownSteps(g);
    let to = k;
    if (how === "first") to = 0;
    else if (how === "last") to = n;
    else if (!list) to = how === "back" ? k - 1 : k + 1;
    else if (how === "back") to = [...list].reverse().find(s => s < k) ?? 0;
    else to = list.find(s => s > k) ?? n;
    moveCursor(to);
  }
  /* when a step happened, on the generation's clock, as it is written (its offset kept) */
  function instantText(at, timeZone) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(String(at || ""));
    if (!m) return String(at || "");
    /* the view's time zone: an instant written with an offset shown at its wall time there (GENERATION-METAMODEL.md, View) */
    if (timeZone && m[4] && m[6]) {
      try {
        const d = new Date(String(at));
        const p = Object.fromEntries(new Intl.DateTimeFormat(V.locale === "fr" ? "fr-FR" : "en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).formatToParts(d).map(x => [x.type, x.value]));
        return `${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute} ${timeZone}`;
      } catch (e) { /* an unknown zone: as written */ }
    }
    const date = new Intl.DateTimeFormat(V.locale === "fr" ? "fr-FR" : "en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
      .format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])));
    const zone = !m[6] ? "" : m[6] === "Z" ? " UTC" : ` UTC${m[6]}`;
    return m[4] ? `${date}, ${m[4]}:${m[5]}${zone}` : date;
  }
  /* an instance's label, from the last step; one the generation no longer holds by its entity and id */
  function labelOfKey(g, key) {
    key = plainKey(key);
    const it = key && g.index.byKey.get(key);
    if (it) return it.label;
    const i = String(key || "").indexOf(":");
    return i > 0 ? `${words(key.slice(0, i))} #${key.slice(i + 1, i + 9)}` : String(key || "");
  }
  /* a hand edit, in words, from its patch */
  function editWords(g, s) {
    const G = SpecyGenerationDiagrams, p = s.patch && typeof s.patch === "object" ? s.patch : (g.gen.patches || [])[s.patch];
    const who = `«${labelOfKey(g, stepKey(s) || (p && p.target ? G.keyOf(p.target) : ""))}»`;
    if (!p) return who;
    const val = v => (v === null || v === undefined ? "nothing" : typeof v !== "object" ? String(v) : v.$ref ? `«${labelOfKey(g, G.keyOf(v))}»` : "a value");
    if (p.op === "set") return `${who} · ${p.path} set to ${val(p.value)}`;
    if (p.op === "relink") return `${who} · ${p.path} now points at ${Array.isArray(p.value) ? p.value.map(val).join(", ") : val(p.value)}`;
    if (p.op === "add") return p.path ? `${who} · one added to ${p.path}` : `${who} added`;
    if (p.op === "remove") return p.path ? `${who} · ${p.path} removed` : `${who} deleted`;
    return who;
  }
  /* what step k did, in the reader's words: the operation and its instance, refused and why, what
     caused it */
  function stepHtml(g, k) {
    if (k === 0) return `<span class="iv-hint">Before the first step: what the generation held before anything happened.</span>`;
    const t = timelineAvailable() ? timelineOf(g) : null;
    let s = null;
    try { s = t ? t.describe(k) : null; } catch (e) { s = null; }
    s = s || logOf(g)[k - 1];
    if (!s) return "";
    const key = stepKey(s), who = key ? `«${esc(labelOfKey(g, key))}»` : "";
    const evs = (s.events || []).map(e => e && e.name).filter(Boolean);
    let html;
    if (s.kind === "command") {
      html = `<b>${esc(s.operation || (s.command && s.command.name) || "An operation")}</b>${who ? ` on ${who}` : ""}`;
      if (s.outcome === "rejected") {
        const r = s.rejection || {};
        const why = [r.precondition && `precondition ${r.precondition}`, r.condition, r.state && `the instance was ${r.state}`].filter(Boolean).join(" · ");
        html += ` — <span class="iv-refused"${why ? ` title="${esc(why)}"` : ""}>refused</span>${r.reason ? `: ${esc(r.reason)}` : ""}`;
        /* an invocation refused in this page: what would unblock it (R2.15) */
        const offered = [...new Set((offersOfStep.get(logOf(g)[k - 1]) || []).flatMap(o => o.operations || []))];
        if (offered.length) html += ` · <span class="iv-offers">${offered.length === 1 ? "unblocked by" : "unblocked by one of"} ${offered.map(esc).join(", ")}</span>`;
      } else {
        const t = s.transition;
        if (t && t.to) html += ` <span class="iv-tl-move">${t.from && t.from !== "[*]" ? `${esc(t.from)} → ` : "→ "}${esc(t.to)}</span>`;
        if (evs.length) html += ` · emits ${evs.map(esc).join(", ")}`;
      }
    }
    else if (s.kind === "event") {
      /* how it came: injected by a reader (the step's origin, GENERATION-METAMODEL), else raised by no command */
      const injected = (s.origin || (logOf(g)[k - 1] || {}).origin) === "injection";
      html = `<b>${esc(evs.join(", ") || "An event")}</b>${who ? ` on ${who}` : ""} <span class="iv-hint">— ${injected ? "injected" : "an event no command raised"}</span>`;
    }
    else if (s.kind === "refresh") {
      const raw = logOf(g)[k - 1] || {}, p = s.projection || raw.projection || {}, src = p.source || {};
      const where = (e, c) => (e ? `${esc(e)}${c ? ` (${esc(c)})` : ""}` : "");
      /* what it added or removed, by name (the first two), and how many rows it changed */
      const named = l => { const keys = l.map(x => plainKey(x && (x.key || (x.ref ? SpecyGenerationDiagrams.keyOf(x.ref) : SpecyGenerationDiagrams.keyOf(x))))); return keys.length <= 2 ? `: ${keys.map(k => `«${esc(labelOfKey(g, k))}»`).join(", ")}` : ""; };
      const counts = [[s.created, "added", true], [s.removed, "removed", true], [s.changes, "changed", false]].map(([l, w, name]) => (Array.isArray(l) && l.length ? `${fmt(l.length)} ${w}${name ? named(l) : ""}` : "")).filter(Boolean);
      const by = p.by || s.operation || raw.operation;   // the service projecting it (projection.by; synthy wrote it as operation)
      html = `<b>${where(p.entity, p.context) || who || "A projection"}</b> brought up to date from ${where(src.entity, src.context) || "its source"}${by ? ` by ${esc(by)}` : ""}${counts.length ? ` · ${counts.join(", ")}` : " · nothing changed"}`;
    }
    else if (s.kind === "edit") html = `<b>A hand edit</b>: ${esc(editWords(g, s))}`;
    else html = `${esc(s.kind || "A step")}${who ? ` on ${who}` : ""}`;
    const cb = s.causedBy;
    if (cb && Number.isInteger(cb.step)) {
      const by = [cb.operation && esc(cb.operation), cb.event && esc(cb.event)].filter(Boolean);
      html += ` · caused by <button class="iv-link" data-iv="tl-goto" data-k="${cb.step}" title="Go to the step that caused it">step ${fmt(cb.step)}</button>${by.length ? ` (${by.join(", ")})` : ""}`;
    }
    return html;
  }
  /* below the line: the step's instance when the lens does not draw it (offered, never jumped to),
     what is exact at a past step (decision 17), the restriction to the steps about what is drawn */
  function moreHtml(g, k) {
    const out = [], n = lastStep(g);
    const s = k ? logOf(g)[k - 1] : null, key = stepKey(s);
    /* Edit was on: why it is off here (said in the stepper, whose height does not change) */
    if (V.editing && k < n && editingAvailable()) out.push(`<span class="iv-edit-off" data-iv-off-last>${esc(offLastText(g))}</span>`);
    if (!isStory(g) && k < n && g.tl && g.tl.keys.get(k)) {
      const roots = lensKeys(g), held = roots.filter(r => g.tl.keys.get(k).has(r)).length;
      if (roots.length && !held) out.push(`<span>None of the ${plural(roots.length, "instance")} this lens draws exists yet at step ${fmt(k)}: ${roots.length === 1 ? "it is drawn as its outline" : "they are drawn as their outlines"}.</span>`);
    }
    const exists = key && (k === n ? g.index.byKey.has(key) : !!(g.tl && g.tl.keys.get(k) && g.tl.keys.get(k).has(key)));
    if (key && !isStory(g) && exists && !cardOfKey(g, key))
      out.push(`<span>«${esc(labelOfKey(g, key))}» is not drawn — <button class="iv-link" data-iv="tl-follow" data-key="${esc(key)}" title="Draw the lens around the instance this step is about">draw around it</button></span>`);
    /* decision 17, said once: the slots drawn at this step that show their value at the last step (the
       rows the converter marks ≈, from synthy's reading), by name; the rules are those the state then
       can decide (a slot whose value then is not known is not held: a rule reading it is not decided) */
    if (k < n) {
      const slots = [];
      for (const node of (V.file && V.fileStep === k ? V.file.diagram.nodes : [])) {
        if (node.type !== "instance-card" || (node.data && (node.data.notYet || node.data.gone))) continue;
        for (const r of (node.data.compartments || []).flatMap(c => c.rows || [])) if (r.exact === false) slots.push(`«${labelOfKey(g, node.id)}» · ${r.left}`);
      }
      const said = slots.length > 3 ? `${slots.slice(0, 3).join(", ")} and ${fmt(slots.length - 3)} more` : slots.length > 1 ? `${slots.slice(0, -1).join(", ")} and ${slots[slots.length - 1]}` : slots[0];
      const why = slots.length === 1 ? "shows its value at the last step (≈): the generator did not record when it was set" : "show their value at the last step (≈): the generator did not record when they were set";
      const und = g.tl && g.tl.undecided && g.tl.undecided.k === k ? g.tl.undecided.list : [];
      const undText = !und.length ? "" : ` ${und.length === 1 ? "One is" : `${fmt(und.length)} are`} not decided at this step: <span title="${esc(und.map(u => `${u.rule}: ${u.reason}`).join("\n"))}">${esc(und.slice(0, 2).map(u => u.rule).join(", "))}${und.length > 2 ? "…" : ""}</span>, ${und.length === 1 ? "which reads" : "which read"} a value not known then.`;
      out.push(`<span class="iv-hint iv-tl-exact">${slots.length ? `${esc(said)} ${why}. ` : ""}The rules shown are those the state at this step can decide.${undText}</span>`);
    }
    if (!isStory(g)) {
      const list = shownSteps(g);
      out.unshift(`<label class="iv-ctl" title="Back, forward and the scrubber go only through the steps about an instance drawn here"><input type="checkbox" data-iv="tl-only"${onlyAbout(g) ? " checked" : ""} />only the steps about what is drawn${list ? ` (${fmt(g.tlShown.about)})` : ""}</label>`);
    }
    return out.join(" ");
  }
  /* the stepper, drawn in place: its scrubber is never replaced while it is moved */
  function renderTimeline(g) {
    const el = V.pane && part("timeline");
    if (!el) return;
    const n = g && g.status === "ready" ? lastStep(g) : 0;
    if (!n || !timelineAvailable()) { el.innerHTML = ""; el.dataset.sig = ""; el.hidden = true; return; }
    el.hidden = false;
    const k = Number.isInteger(V.tlWant) ? V.tlWant : cursorOf(g), list = shownSteps(g);
    const pos = list ? Math.max(0, list.filter(s => s <= k).length - 1) : k;
    const sig = `${V.source}|${n}|${list ? list.length : "all"}`;
    if (el.dataset.sig !== sig) {
      el.dataset.sig = sig;
      el.innerHTML = `<div class="iv-tl-bar">` +
        `<button class="iv-btn iv-tl-btn" data-iv="tl-first" title="Before the first step (Home)" aria-label="Before the first step">⏮</button>` +
        `<button class="iv-btn iv-tl-btn" data-iv="tl-back" title="One step back (←)" aria-label="One step back">◀</button>` +
        `<button class="iv-btn iv-tl-btn" data-iv="tl-forward" title="One step forward (→)" aria-label="One step forward">▶</button>` +
        `<button class="iv-btn iv-tl-btn" data-iv="tl-last" title="The last step: the state the generation holds (End)" aria-label="The last step">⏭</button>` +
        `<input type="range" class="iv-tl-scrub" data-iv="tl-scrub" min="0" step="1" aria-label="The step looked at" />` +
        `<span class="iv-tl-count" data-tl="count"></span><span class="iv-tl-at" data-tl="at"></span></div>` +
        `<div class="iv-tl-line" data-tl="line"></div><div class="iv-tl-more" data-tl="more"></div>`;
    }
    const q = sel => el.querySelector(sel);
    const r = q('[data-iv="tl-scrub"]');
    r.max = String(list ? list.length - 1 : n);
    if (Number(r.value) !== pos) r.value = String(pos);
    r.setAttribute("aria-valuetext", k ? `step ${k} of ${n}` : `before the first step, of ${n}`);
    /* a button that turns disabled under the focus would drop it out of the pane, and its keys with it */
    const had = el.contains(document.activeElement) ? document.activeElement : null;
    q('[data-iv="tl-first"]').disabled = q('[data-iv="tl-back"]').disabled = k === 0;
    q('[data-iv="tl-forward"]').disabled = q('[data-iv="tl-last"]').disabled = k === n;
    if (had && had.disabled) V.pane.focus({ preventScroll: true });
    q('[data-tl="count"]').textContent = `step ${fmt(k)} / ${fmt(n)}`;
    let instant = k ? logOf(g)[k - 1].at : "";
    if (!k) { try { instant = timelineOf(g).instantOf(0); } catch (e) { instant = ""; } }
    q('[data-tl="at"]').textContent = instant ? instantText(instant, ((g.gen && g.gen.view) || {}).timeZone) : "";
    /* two lines each; what they cannot show is in their tooltip */
    const line = q('[data-tl="line"]'), more = q('[data-tl="more"]');
    line.innerHTML = stepHtml(g, k);
    more.innerHTML = moreHtml(g, k);
    line.title = line.textContent.trim();
    more.title = more.textContent.trim();
  }
  /* frame an instance this view was asked for (picked in the list, the route, "Show instances");
     its bounded context opens fully first, so a card a story draws name-only (a context at level 2)
     shows its slots — `focus` alone opens a group only as far as drawing the card needs */
  function focusInstance(key) {
    const id = nodeIdOf(key);
    if (!id || !V.handle) return;
    const context = contextGroupOf(id);
    if (context && typeof V.handle.setLevels === "function") {
      const now = typeof V.handle.getLevels === "function" ? (V.handle.getLevels() || {})[context] : undefined;
      if (now !== 3) V.handle.setLevels({ [context]: 3 });
    }
    V.ownFocus = id;
    if (!V.handle.focus(id)) V.ownFocus = null;
  }
  /* after an update (§10) the node an edit added reaches the renderer a moment later: framed once it is there */
  function focusWhenDrawn(key, tries = 12) {
    const id = nodeIdOf(key);
    const h = V.handle;
    if (!id || !h) return;
    setTimeout(() => {
      if (V.handle !== h) return;
      V.ownFocus = id;
      if (h.focus(id)) return;
      V.ownFocus = null;
      if (tries > 1) focusWhenDrawn(key, tries - 1);
    }, 100);
  }
  /* the bounded-context group (`context:<Context>`, §9 of the contract) a node sits in, if any */
  function contextGroupOf(id) {
    if (!V.file) return null;
    const byId = new Map(V.file.diagram.nodes.map(n => [n.id, n]));
    for (let n = byId.get(id), i = 0; n && i < 8; n = byId.get(n.parentId), i++) if (String(n.id).startsWith("context:")) return n.id;
    return null;
  }

  /* ============ the view on screen, and the documents that store it ============ */
  const refOf = (g, key) => {
    const it = g.index.byKey.get(key);
    return it ? Object.assign({ $ref: it.entity, id: it.id }, it.$context ? { $context: it.$context } : {}) : null;
  };
  /* the generation's view as on screen (GENERATION-METAMODEL.md "View"): what it stored, with the
     locale, the lens of a dataset as its roots, and the fold levels of the diagram */
  function currentView(g) {
    const view = JSON.parse(JSON.stringify((g.gen && g.gen.view) || {}));
    view.locale = V.locale || "en";
    if (!isStory(g)) {
      const keys = V.lens.ids && V.lens.ids.length ? V.lens.ids : V.lens.root ? firstOf(g, V.lens.root).map(i => i.key) : [];
      const roots = keys.map(k => refOf(g, k)).filter(Boolean);
      if (roots.length) view.lens = { roots, depth: prefs.depth }; else delete view.lens;
    }
    /* the step looked at, when it is not the last one (a view without a cursor looks at the last step) */
    if (lastStep(g) && !atLast(g)) view.cursor = cursorOf(g); else delete view.cursor;
    const levels = V.handle && typeof V.handle.getLevels === "function" ? V.handle.getLevels() : null;
    if (levels && Object.keys(levels).length) view.levels = levels;
    /* what the reader placed by hand: every node's position and every group's size once anything
       was placed; none while the layout is automatic (DERIVED-DIAGRAMS.md §10) */
    const placed = V.handle && typeof V.handle.getView === "function" ? V.handle.getView() || {} : null;
    if (placed) {
      if (placed.positions && Object.keys(placed.positions).length) { view.positions = placed.positions; view.sizes = placed.sizes || {}; }
      else { delete view.positions; delete view.sizes; }
    }
    return view;
  }
  const sorted = o => Object.keys(o || {}).sort().map(k => [k, o[k]]);
  const viewKey = view => JSON.stringify({
    locale: view.locale || "en", lens: view.lens || null, cursor: Number.isInteger(view.cursor) ? view.cursor : null,
    levels: sorted(view.levels), positions: sorted(view.positions), sizes: sorted(view.sizes),
  });
  /* a stored generation whose view on screen is not the one it was opened with */
  const viewChanged = g => !!g && !!g.stored && g.status === "ready" && !!g.baseline && g.baseline !== "pending" && !!V.handle && viewKey(currentView(g)) !== g.baseline;
  const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  /* A generation made in the page is stored as what reproduces it (decisions 3, 10, 18; "Provenance"):
     the recipe (tool, version, seed, the scenario inline, as-of, horizon), the model's digest, the
     generator's warnings and the view; no individuals, log, checks or same values. */
  function recipeDocument(g, { name, title, view, keepCreated }) {
    const src = g.gen;
    let doc;
    if (typeof Synthy !== "undefined" && typeof Synthy.toRecipeForm === "function") {
      /* synthy's recipe form of what is on screen: the recipe, the warnings, the patches (each still
         marked when it no longer applies); a dataset reproduces itself from them (Provenance) */
      const r = Synthy.toRecipeForm(Object.assign({}, src, { parent: undefined }));
      if (!r.ok) throw new Error(r.reason);
      doc = JSON.parse(JSON.stringify(r.generation));
    } else {
      const recipe = JSON.parse(JSON.stringify(src.recipe || {}));
      if (!recipe.scenario || !recipe.scenario.inline) recipe.scenario = Object.assign({}, recipe.scenario, { inline: g.inline });
      doc = { $schema: src.$schema, kind: "dataset", synthetic: true, model: src.model, recipe,
        warnings: Array.isArray(src.warnings) && src.warnings.length ? src.warnings : undefined,
        patches: Array.isArray(src.patches) && src.patches.length ? src.patches : undefined };
    }
    Object.assign(doc, {
      name, title: title || undefined, description: src.description || undefined,
      createdAt: keepCreated && g.stored && g.stored.createdAt ? g.stored.createdAt : now(),
      createdBy: keepCreated && g.stored && g.stored.createdBy ? g.stored.createdBy : "Specy Navigator",
      model: Object.assign({}, src.model, { id: V.orgId, file: `../${V.orgId}.domain` }),
      view: view && Object.keys(view).length ? view : undefined,
    });
    delete doc.parent;   // a recipe saved under another name records no parent (Fork)
    return JSON.parse(JSON.stringify(doc));   // drops the members left undefined
  }
  /* a story, or any generation that carries individuals, is stored as it is on screen (its edits
     applied, their steps in the log), with the view on screen */
  function storedDocument(g, { name, title, view }) {
    const doc = JSON.parse(JSON.stringify(g.gen));
    doc.name = name;
    if (title) doc.title = title;
    doc.model = Object.assign({}, doc.model, { id: (doc.model && doc.model.id) || V.orgId, file: `../${V.orgId}.domain` });
    if (view && Object.keys(view).length) doc.view = view;
    return doc;
  }
  const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
  /* a name not used by another stored generation of this model */
  function freeName(base) {
    const taken = new Set(entriesFor(V.orgId).map(e => e.name));
    let name = base, i = 2;
    while (taken.has(name) || name === STARTER) name = `${base}-${i++}`;
    return name;
  }
  /* Acceptance tests from the steps of this generation (MODEL_TO_INSTANCES.md phase 9): metamodels' acceptanceTests,
     the code of `specy tests`, from the parser bundle (never a second implementation). Exact steps only: one the log
     does not hold exactly is refused by the function, the step named, as the CLI refuses it. The state after a step
     is passed from synthy's timeline as an optimization only: the document is the same without it (opts.stateAt
     false). Checked by the bundle's validator before it downloads. */
  const testsApi = () => (typeof SpecyDomainLangium !== "undefined" && typeof SpecyDomainLangium.acceptanceTests === "function" ? SpecyDomainLangium : null);
  const testsValidator = api => { const k = Object.keys(api).find(x => /acceptance/i.test(x) && /valid/i.test(x) && typeof api[x] === "function"); return k ? api[k] : null; };
  function testsDefaults(g) {
    const n = lastStep(g), p = g.gen.parent;
    /* a fork: the steps after its point; else the step looked at */
    const from = p && Number.isInteger(p.step) && p.step < n ? p.step + 1 : Math.max(1, cursorOf(g)), to = p && Number.isInteger(p.step) && p.step < n ? n : Math.max(1, cursorOf(g));
    return { from, to, sequence: to - from + 1 > 5 };
  }
  function exportTests(opts) {
    const g = currentGen(), d = V.orgId ? domainFor(V.orgId) : null, api = testsApi();
    if (!api) return { refused: "This page's parser bundle cannot write acceptance tests." };
    if (!g || g.status !== "ready" || !d || d.status !== "ready") return { refused: "These instances cannot be exported now." };
    const n = lastStep(g), from = Math.trunc(Number(opts.from)), to = Math.trunc(Number(opts.to));
    if (!(from >= 1 && to >= from && to <= n)) return { refused: `The steps go from 1 to ${fmt(n)}: from ${opts.from} to ${opts.to} is not a range of them.` };
    const t = timelineAvailable() ? timelineOf(g) : null;
    /* the state after step k (at(0): before the first), as synthy's timeline holds it */
    const stateAt = !t || opts.stateAt === false ? undefined : k => ({ individuals: t.at(k) });
    let res;
    try { res = api.acceptanceTests(g.gen, Object.assign({ model: d.model, from, to, sequence: !!opts.sequence }, opts.wholeState ? { wholeState: true } : {}, stateAt ? { stateAt } : {})); }
    catch (e) { console.warn("acceptance tests failed:", e); return { refused: `The tests could not be written: ${String(e && e.message || e)}` }; }
    const problems = (res && res.problems) || [], said = x => (typeof x === "string" ? x : x && (x.message || x.reason) || JSON.stringify(x));
    /* no document: the function refused the range (a step it cannot hold exactly, named), in its own words */
    if (!res || !res.document) return { refused: problems.filter(x => !x || typeof x !== "object" || x.severity !== "warning").map(said).join("; ") || "No tests were written for these steps.", problems };
    const doc = res.document;
    const validate = testsValidator(api);
    let invalid = [];
    /* the validator's diagnostics: only an error makes the document invalid, a warning is said */
    if (validate) { try { const v = validate(doc), list = Array.isArray(v) ? v : v && Array.isArray(v.diagnostics) ? v.diagnostics : v && Array.isArray(v.errors) ? v.errors : []; invalid = list.filter(x => !x || typeof x !== "object" || x.severity === "error" || x.severity === undefined); } catch (e) { invalid = [String(e && e.message || e)]; } }
    if (invalid.length) return { refused: `The tests written are not valid: ${invalid.slice(0, 3).map(x => (typeof x === "string" ? x : x.message || JSON.stringify(x))).join("; ")}`, document: doc, problems };
    const file = `${(g.gen.name || "generation").replace(/[^A-Za-z0-9._-]/g, "-")}.acceptance.json`;
    if (!opts.noDownload) {
      const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2) + "\n"], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url; link.download = file; document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
    return { done: true, file, document: doc, problems, validated: !!validate };
  }
  function testsHtml(g) {
    const f = V.tests, n = lastStep(g);
    const p = g.gen.parent;
    return `<div class="iv-tests" aria-label="Export as acceptance tests"><b>Acceptance tests</b> <span class="iv-hint">${p ? `a fork of «${esc(p.name || "")}» at step ${fmt(p.step)}: ` : ""}each step a test: the state before it given, the step as when, what it did as then</span><div class="iv-tests-row">` +
      `<label>steps <input type="number" min="1" max="${n}" value="${f.from}" data-iv="tests-from" /></label> <label>to <input type="number" min="1" max="${n}" value="${f.to}" data-iv="tests-to" /></label> <span class="iv-hint">of ${fmt(n)}</span> ` +
      `<label class="iv-ctl" title="One test whose steps follow on from one given state, rather than one test per step"><input type="checkbox" data-iv="tests-seq"${f.sequence ? " checked" : ""} />one test following the steps</label> ` +
      `<button class="iv-btn" data-iv="tests-download">Download</button> <button class="iv-link" data-iv="tests-cancel">Cancel</button></div>` +
      (f.message ? `<div class="${f.bad ? "iv-refused" : "iv-hint"}">${esc(f.message)}</div>` : "") + `</div>`;
  }
  function openSave() {
    const g = currentGen();
    if (!g || g.status !== "ready") return;
    const own = g.stored && isWritable(g.entry, V.orgId);
    V.saving = {
      phase: "form", bad: false, message: "",
      name: own ? g.stored.name : g.stored ? freeName(`${g.stored.name}-view`) : freeName(`${V.orgId}-instances`),
      title: g.stored ? (g.gen && g.gen.title) || "" : "",   // the starter's own title would read like the starter in the picker
    };
    renderParts();
    const input = V.pane && V.pane.querySelector('[data-iv="save-name"]');
    if (input) { input.focus(); input.select(); }
  }
  /* Save as…: written to <model>.generations/<name>.generation.json; a name that exists there is
     overwritten only after the reader confirms; a name another stored generation of this model
     already has elsewhere is refused (names pick generations, in the picker and in the route) */
  async function save(overwrite) {
    const g = currentGen(), s = V.saving;
    if (!g || g.status !== "ready" || !s || s.phase === "writing") return;
    const name = s.name.trim(), title = s.title.trim();
    const fail = message => { s.phase = "form"; s.bad = true; s.message = message; renderParts(); };
    if (!NAME.test(name)) return fail("A name is made of letters, digits, dots, dashes and underscores, and starts with a letter or a digit.");
    if (name === STARTER) return fail("“starter” names the generation made in the page: choose another name.");
    const path = writablePath(V.orgId, name);
    s.name = name; s.title = title; s.phase = "writing"; s.bad = false; s.message = "";
    renderParts();
    await refreshListing();
    const clash = V.entries.find(e => e.name === name && matchesOrg(e, V.orgId) && e.path !== path);
    if (clash) return fail(`A generation named “${name}” is already stored in ${clash.path}: choose another name.`);
    const there = V.entries.find(e => e.path === path) || null;
    /* the file this generation was opened from, changed on disk since (another tab, a tool): its
       ETag is no longer the one read; nothing is written over it */
    const own = !!(g.entry && g.entry.path === path);
    if (own && there && g.etag && there.etag && there.etag !== g.etag) { s.phase = "changed"; renderParts(); return; }
    if (there && !overwrite) { s.phase = "confirm"; renderParts(); return; }
    const view = currentView(g);
    let doc;
    try { doc = g.recipeOnly ? recipeDocument(g, { name, title, view }) : storedDocument(g, { name, title, view }); }
    catch (e) { return fail(`Not saved: ${String(e && e.message || e)}`); }
    /* a copy of a carried generation under another name names it (Fork: a parent without a step) */
    if (!g.recipeOnly && g.stored && g.stored.name !== name) doc.parent = { name: g.stored.name };
    let res;
    try { res = await generationStore.write(path, doc, { etag: there ? (own ? g.etag : there.etag) || null : null, overwrite: !!there }); }
    catch (e) { return fail(`Not saved: ${String(e && e.message || e)}`); }
    if (res.changed) { s.phase = "changed"; renderParts(); return; }
    if (res.exists) { s.phase = "confirm"; renderParts(); return; }
    /* the generation on screen becomes the stored one, as it is drawn: no new drawing; its edits,
       saved now, stay undoable */
    const saved = Object.assign({}, g, { source: name, stored: doc, entry: res.entry || { name, path }, etag: res.etag || null,
      viewApplied: true, notice: null, problems: documentProblems(doc), edits: 0 });
    saved.gen = g.recipeOnly ? Object.assign({}, g.gen, { name, title: doc.title, view: doc.view }) : doc;
    saved.baseline = viewKey(view);
    V.gens[genKey(V.orgId, name)] = saved;
    V.source = name;
    keepSource(V.orgId, name);
    V.drawn = signature(saved);
    V.saving = { phase: "done", message: `Saved as ${path}${g.recipeOnly ? ": the recipe, its edits and this view; its instances are generated again in the page when it is opened" : ", with this view"}.` };
    await refreshListing();
    renderParts();
    syncHash();
  }
  /* the file changed on disk: read it again, the edits made here dropped (asked first) */
  function reloadStored() {
    const g = currentGen();
    if (!g || !g.entry) return;
    if (g.edits && !window.confirm(`Read ${g.entry.path} again? The ${plural(Math.abs(g.edits), "edit")} not saved here will be lost.`)) return;
    delete V.gens[genKey(V.orgId, g.source)];
    V.saving = null;
    disposeHandle();
    refreshListing().then(() => update());
  }
  function saveHtml(g) {
    const s = V.saving;
    if (!s) return "";
    if (s.phase === "done") return `<span class="iv-saved">${esc(s.message)}</span><button class="iv-link" data-iv="save-cancel">close</button>`;
    if (s.phase === "confirm")
      return `<span>“${esc(s.name)}” already exists in ${esc(V.orgId)}.generations/. Overwrite it?</span>` +
        `<button class="iv-btn primary" data-iv="save-overwrite">Overwrite</button><button class="iv-btn" data-iv="save-cancel">Cancel</button>`;
    if (s.phase === "changed")
      return `<span class="iv-changed">${esc(writablePath(V.orgId, s.name))} changed on disk since it was opened (another tab, or a tool): nothing was written over it.</span>` +
        `<button class="iv-btn" data-iv="save-reload" title="Read the file again; the edits made here are dropped">Read it again</button>` +
        `<button class="iv-btn primary" data-iv="save-another" title="Keep both: these edits under a new name">Save under another name</button>` +
        `<button class="iv-btn" data-iv="save-cancel">Cancel</button>`;
    const what = g && g.recipeOnly ? "the recipe, its edits and this view; its instances are generated again in the page when it is opened" : "its instances as they are, its edits included, with this view";
    return `<label class="iv-ctl">Name <input type="text" data-iv="save-name" value="${esc(s.name)}" spellcheck="false" autocomplete="off" aria-label="Name of the generation" /></label>` +
      `<label class="iv-ctl">Title <input type="text" data-iv="save-title" value="${esc(s.title)}" placeholder="optional" aria-label="Title of the generation" /></label>` +
      `<button class="iv-btn primary" data-iv="save-go"${s.phase === "writing" ? " disabled" : ""}>${s.phase === "writing" ? "Saving…" : "Save"}</button>` +
      `<button class="iv-btn" data-iv="save-cancel">Cancel</button>` +
      `<div class="iv-hint iv-save-what">Stored as <code class="iv-save-path">${esc(writablePath(V.orgId, s.name || "…"))}</code>: ${what}.</div>` +
      (s.message ? `<div class="iv-hint${s.bad ? " bad" : ""}" role="status">${esc(s.message)}</div>` : "");
  }

  /* an instance card selected: its class card is selected and framed in the class diagram */
  function onInstanceSelect(ref, node) {
    const own = !!node && V.ownFocus === node.id;
    V.ownFocus = null;
    if (!node) { V.inst = null; V.selection = null; renderParts(); syncHash(); return; }
    const sel = describe(node);
    if (!sel.key) return;   // a bounded context's box
    V.inst = sel.key; V.selection = sel;
    if (!own && sel.classId) {
      if (!sel.value) { V.cls = { id: sel.classId, name: sel.className }; renderBarButton(); }
      focusClass(sel.classId);
    }
    renderParts();
    syncHash();
  }
  /* double-click: in a dataset, the lens is drawn around that instance */
  function onInstanceNavigate(ref, node) {
    const g = currentGen();
    if (!node || !g || g.status !== "ready" || isStory(g)) return;
    const sel = describe(node);
    if (sel.key && g.index.byKey.has(sel.key)) later(() => { V.target = null; centreOn(sel.key); });
  }
  function centreOn(key) {
    const g = currentGen();
    const item = g && g.index && g.index.byKey.get(key);
    if (!item) return;
    V.lens = { root: null, ids: [item.top || item.key] };
    V.target = { kind: "instance", key };
    update();
    syncHash();
  }
  /* what a node of the instance diagram is (§9 node data): an instance card, an aggregate's
     boundary (its root), a ghost past the depth, a value instance; a context box is nothing */
  function describe(node) {
    const d = node.data || {}, type = node.type || "";
    if (type === "aggregate-boundary" && !d.modelRef) return { key: null };
    const key = type === "ghost-card" ? String(node.id).replace(/^ghost:/, "") : (d.modelRef && d.modelRef.elementId) || String(node.id);
    const className = String(d.of || (type === "aggregate-boundary" ? d.subtitle : type === "ghost-card" ? d.module : "") || key.split(":")[0]);
    const g = currentGen();
    const item = g && g.index ? g.index.byKey.get(key) : null;
    const value = d.kind === "value";
    const kinds = value ? new Set(["value"]) : CLASS_KINDS;
    const ref = d.classRef && d.classRef.elementId && index()[d.classRef.elementId] ? d.classRef.elementId : null;
    const classId = ref || classElement(className, item && item.context, kinds);
    return { key, name: String(d.name || key), className, kind: String(d.kindTitle || ""), classId, item, value,
      ghost: type === "ghost-card", boundary: type === "aggregate-boundary" };
  }

  /* ============ rendering the parts of the pane ============ */
  function renderParts() {
    if (!V.pane) return;
    const active = document.activeElement && V.pane.contains(document.activeElement) && document.activeElement.dataset ? document.activeElement.dataset.iv : null;
    renderHead();
    const g = currentGen(), d = V.orgId ? domainFor(V.orgId) : null;
    const save = part("save");
    if (!(document.activeElement && save.contains(document.activeElement) && document.activeElement.tagName === "INPUT")) {   // not while the reader types
      save.innerHTML = saveHtml(g);
      save.hidden = !V.saving;
    }
    part("banner").innerHTML = bannerHtml(g, d);
    part("lists").innerHTML = listsHtml(g);
    part("notice").innerHTML = noticeHtml(g);
    part("class").innerHTML = classHtml(g);
    part("lens").innerHTML = lensHtml(g);
    const picker = part("picker");
    if (!(document.activeElement && picker.contains(document.activeElement) && document.activeElement.tagName === "INPUT")) {
      picker.innerHTML = pickerHtml(g);
      picker.hidden = !V.picker;
    }
    part("sel").innerHTML = selHtml(g);
    renderTimeline(g);
    if (active) { const el = V.pane.querySelector(`[data-iv="${active}"]`); if (el) el.focus({ preventScroll: true }); }
  }
  const part = name => V.pane.querySelector(`[data-iv-part="${name}"]`);
  function renderHead() {
    if (!V.pane) return;
    const mine = entriesFor(V.orgId);
    const opt = (value, text, title) => `<option value="${esc(value)}"${value === V.source ? " selected" : ""}${title ? ` title="${esc(title)}"` : ""}>${esc(text)}</option>`;
    let opts = `<optgroup label="Made in the page">${opt(STARTER, `Starter scenario · seed ${SEED}`, "Generated in this page from the starter scenario synthy derives from the model; nothing is stored")}</optgroup>`;
    const stored = mine.map(e => opt(e.name, `${e.title || e.name}${e.kind === "story" ? " · story" : e.kind === "dataset" ? " · dataset" : ""}`, e.path)).join("");
    opts += `<optgroup label="Stored next to the model">${stored || `<option disabled>${V.listing ? "none for this model" : "…"}</option>`}</optgroup>`;
    if (V.source && V.source !== STARTER && !mine.some(e => e.name === V.source)) opts += opt(V.source, V.source);
    const head = part("head");
    const choosing = document.activeElement && head.contains(document.activeElement) && document.activeElement.tagName === "SELECT";
    if (choosing) return;   // the reader is choosing: the list is re-drawn on the next change
    const g = currentGen();
    const canSave = !!g && g.status === "ready";
    const editable = canSave && editingAvailable();
    const canEdit = editable && atLast(g);   // the timeline: editing at the last step only
    const offLast = editable && !atLast(g) ? offLastText(g) : "";
    const unsaved = g && g.edits ? Math.abs(g.edits) : 0;
    head.innerHTML = `<span class="iv-title">Instances</span>` +
      `<label class="iv-ctl iv-source">Generation <select data-iv="source" aria-label="Generation">${opts}</select></label>` +
      `<label class="iv-ctl iv-edit-switch" title="${esc(canEdit ? "Edit the instances on their cards: each edit is a patch, its rules evaluated again; nothing is stored until Save as…" : offLast || "This page's synthy cannot edit instances")}">` +
      `<input type="checkbox" data-iv="edit"${V.editing && canEdit ? " checked" : ""}${canEdit ? "" : " disabled"} />Edit</label>` +
      /* Undo / Redo with Edit on, and whenever there is a change to undo or redo (an operation run, a fork) */
      (editable && (V.editing || canUndo(g) || (g && g.redo && g.redo.length)) ? `<button class="iv-btn" data-iv="undo"${canEdit && canUndo(g) ? "" : " disabled"} title="${esc(canEdit ? "Undo the last edit" : offLast)}">Undo</button>` +
        `<button class="iv-btn" data-iv="redo"${canEdit && g && g.redo && g.redo.length ? "" : " disabled"} title="${esc(canEdit ? "Redo the edit undone" : offLast)}">Redo</button>` : "") +
      (unsaved ? `<span class="iv-unsaved" title="Kept in this page until Save as…; leaving the page asks first">${plural(unsaved, "edit")} not saved</span>` : "") +
      /* a stored generation keeps the chip's place, hidden while its view is the stored one: the head keeps its
         rows while the reader steps (the cursor is part of the view) */
      (viewChanged(g) ? `<span class="iv-dirty" title="The lens, the language of the values, the fold levels or the step looked at are not the ones stored with this generation: Save as… keeps them">view changed</span>` : g && g.stored ? `<span class="iv-dirty iv-dirty-off" aria-hidden="true">view changed</span>` : "") +
      `<button class="iv-btn" data-iv="save-open"${canSave ? "" : " disabled"} title="Store this generation next to the model, with its view and its edits, under a name">Save as…</button>` +
      (g && g.status === "ready" && lastStep(g) && testsApi() ? `<button class="iv-btn" data-iv="tests-open" aria-expanded="${!!V.tests}" title="Export a range of steps as acceptance tests (given, when, then), as specy tests writes them">Export tests…</button>` : "") +
      `<span class="grow"></span><button class="iv-close" data-iv="close" title="Close the instances" aria-label="Close the instances">×</button>`;
  }
  /* the document the banner speaks of: what is drawn, or, before anything is drawn, what is stored */
  const docOf = g => (g && g.status === "ready" ? g.gen : g && g.stored ? g.stored : null);
  function staleOf(g, d) {
    const doc = docOf(g);
    const want = doc && doc.model ? doc.model.digest : undefined;
    if (!d || !d.digest) return { known: false, why: "the digest of the model on screen is not known" };
    if (!want) return { known: false, why: "this generation does not record the digest of its model" };
    return { known: true, stale: want !== d.digest, want, have: d.digest };
  }
  /* What does not fit the model is two things (GENERATION-METAMODEL.md, "When a patch applies"): the
     structure — what makes the instances instances of the model — and the rules, which an edit may
     break (the patch applies, the rule shows ✗). A broken field constraint (GEN-CONSTRAINT) is a rule:
     counted apart from the mismatches. */
  /* the converter marks each diagnostic (`kind`): structure (what no edit may make), rule (a rule of
     the model broken, which an edit may do: the check shows ✗), view (about what is drawn: not
     counted). A converter without the mark: a broken field constraint is a rule, GEN-EDIT and GEN-VIEW
     are the view. The document's own problems (schema, rules of the document) are structure. */
  const kindOfDiag = x => (x && x.kind) || (x && x.code === "GEN-CONSTRAINT" ? "rule" : x && /^GEN-(EDIT|VIEW|LENS|CURSOR)$/.test(x.code || "") ? "view" : "structure");
  const allProblems = g => (g && g.problems ? g.problems.map(x => Object.assign({ kind: "structure" }, x)) : []).concat(V.diagnostics || []);
  const problemsOf = g => allProblems(g).filter(x => kindOfDiag(x) === "structure");
  const brokenOf = g => allProblems(g).filter(x => kindOfDiag(x) === "rule");
  function bannerHtml(g, d) {
    let html = `<span class="iv-synthetic" title="Every value here is made up: a generation never holds data about real people">Synthetic data</span>`;
    const gen = docOf(g);
    if (!gen) return html + (g && g.status === "error" ? `<span class="chip req">${esc(g.error)}</span>` : "");
    const r = gen.recipe || {};
    const tool = [r.tool, r.version].filter(Boolean).join(" ") || "an unknown tool";
    const fromRecipe = g.recipeOnly && !!g.stored;
    const made = [g.source === STARTER ? (g.fromFile ? `written beside the model by ${tool} (${g.fromFile})` : `generated in this page by ${tool}`)
      : fromRecipe ? (g.status === "ready" ? `generated in this page from its stored recipe, by ${tool}` : `a recipe for ${tool}`)
      : isStory(g) || gen.kind === "story" ? `story written with ${tool}` : `generated by ${tool}`];
    if (r.seed !== undefined && r.seed !== null && r.seed !== "") made.push(`seed ${r.seed}`);
    if (r.asOf) made.push(`as of ${day(r.asOf)}`);
    html += `<span class="iv-gen-name" title="${esc(gen.description || gen.name)}">${esc(gen.title || gen.name)}</span>` +
      `<span class="iv-made">${esc(made.join(" · "))}</span>` +
      (g.index ? `<span class="iv-made">${plural(g.index.total, "instance")}</span>` : "");
    /* a recipe written by another version of the generator: said, not refused */
    const written = fromRecipe && g.stored.recipe ? g.stored.recipe.version : null;
    if (written && typeof Synthy !== "undefined" && Synthy.VERSION && written !== Synthy.VERSION)
      html += `<span class="iv-version" title="The same recipe may give other instances with another version of the generator">recipe of ${esc(r.tool || "synthy")} ${esc(written)}, ${g.status === "ready" ? "generated with" : "this page runs"} ${esc(Synthy.VERSION)}</span>`;
    const st = staleOf(g, d);
    if (st.known && st.stale)
      html += `<span class="iv-stale" title="Made from another version of the model (its digest ${esc(st.want.slice(0, 12))}…, the model on screen ${esc(st.have.slice(0, 12))}…): ${fromRecipe ? "its recipe can be generated again against this model" : "some instances may no longer fit it"}.">stale</span>`;
    else if (st.known)
      html += `<span class="iv-fresh" title="Made from the model on screen (digest ${esc(st.have.slice(0, 12))}…)">same model</span>`;
    else html += `<span class="iv-unknown" title="${esc(st.why)}">model version unknown</span>`;
    const warnings = Array.isArray(gen.warnings) ? gen.warnings : [];
    if (warnings.length)
      html += `<button class="iv-flag warn" data-iv="warnings" aria-expanded="${V.expanded.warnings}" title="What the generator could not make hold or could not read">${plural(warnings.length, "warning")}</button>`;
    const skipped = g.status === "ready" && g.skipped ? g.skipped.length : 0;
    if (skipped)
      html += `<button class="iv-flag bad" data-iv="skipped" aria-expanded="${!!V.expanded.skipped}" title="Edits made on an earlier state that the generation, produced again, no longer lets apply: kept until you remove them">${plural(skipped, "edit")} no longer appl${skipped === 1 ? "ies" : "y"}</button>`;
    const unread = g.rules ? g.rules.unreadable.size : 0;
    if (unread)
      html += `<button class="iv-flag warn" data-iv="unreadable" aria-expanded="${!!V.expanded.unreadable}" title="Rules of the model the page could not evaluate on these instances: their cards show no ✓ or ✗ for them">${plural(unread, "rule")} not checked</button>`;
    const problems = problemsOf(g);
    if (problems.length)
      html += `<button class="iv-flag" data-iv="problems" aria-expanded="${V.expanded.problems}" title="Where this generation does not fit the structure of the model, or the rules of the document; the diagram is still drawn">${plural(problems.length, "mismatch", "mismatches")} with the model</button>`;
    /* the model's executability report (phase 7): what of it the page can run */
    const rep = interpreterAvailable() && d && d.status === "ready" ? reportOf(d) : null;
    if (rep && rep.entries.length)
      html += `<button class="iv-flag${rep.counts.not ? " warn" : ""}" data-iv="report" aria-expanded="${!!V.expanded.report}" title="Which operations of the model the page can run: each operation by context, executable, with a stub, or not, and why">${fmt(rep.counts.executable)} operations run · ${fmt(rep.counts.stub)} with a stub · ${fmt(rep.counts.not)} do not</button>`;
    const broken = brokenOf(g);
    if (broken.length)
      html += `<button class="iv-flag warn" data-iv="broken" aria-expanded="${!!V.expanded.broken}" title="Values that break a field rule of the model (a bound, a length, a pattern, a required slot): allowed, and shown ✗ on their cards">${plural(broken.length, "field rule")} broken</button>`;
    return html;
  }
  function listsHtml(g) {
    const doc = docOf(g);
    if (!doc) return "";
    let html = "";
    const cap = 200;
    if (V.expanded.warnings) {
      const w = doc.warnings || [];
      html += `<ul class="iv-list" aria-label="Warnings of the generator">${w.slice(0, cap).map(x => `<li><span class="chip warn">${esc(x.code || "warning")}</span> ${esc(x.message)}${(x.declarations || []).length ? `<div class="iv-decl">${x.declarations.map(esc).join("<br>")}</div>` : ""}</li>`).join("")}${w.length > cap ? `<li>… ${fmt(w.length - cap)} more</li>` : ""}</ul>`;
    }
    if (V.expanded.skipped && g.skipped && g.skipped.length) {
      const patches = (g.gen && g.gen.patches) || [];
      html += `<ul class="iv-list" aria-label="Edits that no longer apply">${g.skipped.map(s => `<li><span class="chip req">edit ${s.patch + 1}</span> ${esc(patchText(patches[s.patch]))}: ${esc(s.reason)} ` +
        `<button class="iv-link" data-iv="skip-remove" data-k="${s.patch}" title="Take this edit out of the generation">remove it</button></li>`).join("")}</ul>`;
    }
    if (V.expanded.unreadable && g.rules && g.rules.unreadable.size) {
      const u = [...g.rules.unreadable.values()];
      const kind = s => (s && typeof s === "object" ? s.kind : s) || "rule";   // a check's source is { kind, name }
      html += `<ul class="iv-list" aria-label="Rules not checked">${u.slice(0, cap).map(x => `<li><span class="chip warn">${esc(kind(x.source))}</span>${x.entity ? ` <span class="iv-where">${esc(x.entity)}</span>` : ""} ${esc(x.rule)}: ${esc(x.reason)}${x.instances ? ` (${plural(x.instances, "instance")})` : ""}</li>`).join("")}</ul>`;
    }
    const item = x => `<li><span class="chip ${x.severity === "warning" ? "warn" : "req"}">${esc(x.code || "")}</span>${x.where ? ` <span class="iv-where">${esc(x.where)}</span>` : ""} ${esc(x.message)}</li>`;
    if (V.expanded.problems) {
      const p = problemsOf(g);
      html += `<ul class="iv-list" aria-label="Mismatches with the model">${p.slice(0, cap).map(item).join("")}${p.length > cap ? `<li>… ${fmt(p.length - cap)} more</li>` : ""}</ul>`;
    }
    if (V.expanded.report) html += reportHtml(V.orgId ? domainFor(V.orgId) : null);
    if (V.tests && g && g.status === "ready") html += testsHtml(g);
    if (V.expanded.broken) {
      const p = brokenOf(g);
      html += `<ul class="iv-list" aria-label="Field rules broken">${p.slice(0, cap).map(item).join("")}${p.length > cap ? `<li>… ${fmt(p.length - cap)} more</li>` : ""}</ul>`;
    }
    return html;
  }
  function classHtml(g) {
    const cls = resolveCls();
    if (!cls) return `<span class="iv-hint">Select a class card on the left to list its instances here.</span>`;
    const hit = cls.id ? index()[cls.id] : null;
    let html = (hit && hit.el && typeof badge === "function" && typeof kindOf === "function" ? badge(kindOf(hit.el)) : "") + `<span class="iv-class-name">${esc(cls.name)}</span>`;
    if (!g || g.status !== "ready") return html;
    const items = itemsOf(g, cls);
    /* in its place at every step (the strip keeps its height while the reader steps); off the last step
       disabled, saying why */
    const add = editingAvailable() && hit && hit.el && CLASS_KINDS.has(hit.el.kind)
      ? `<button class="iv-link" data-iv="add-instance"${atLast(g) ? "" : " disabled"} title="${esc(atLast(g) ? `A new ${cls.name} in this generation (an edit, kept in the page until Save as…)` : offLastText(g))}">add an instance</button>` : "";
    if (!items.length) {
      html += `<span class="iv-count">no instance in this generation</span>`;
      if (g.source !== STARTER) html += `<button class="iv-link" data-iv="use-starter" title="Generate instances of every entity in the page, from the starter scenario">generate some in the page</button>`;
      return html + add;
    }
    const tops = items.filter(i => !i.top).length;
    html += `<span class="iv-count">${plural(items.length, "instance")} in this generation${tops < items.length ? ` (${tops ? fmt(items.length - tops) + " " : ""}inside ${tops ? "other instances" : "the instances that own them"})` : ""}</span>`;
    const listed = items.slice(0, LISTED);
    const cur = V.inst ? items.find(i => i.key === V.inst) || null : null;
    const opt = i => `<option value="${esc(i.key)}"${cur === i ? " selected" : ""}>${esc(i.label)}${i.state ? ` · ${esc(i.state)}` : ""}</option>`;
    let opts = `<option value=""${cur ? "" : " selected"}>${isStory(g) || cur ? "pick one…" : "pick one, or…"}</option>`;
    if (!isStory(g) && tops) opts += `<option value="@first">the first ${Math.min(MAX_COUNT, prefs.count, tops)} side by side</option>`;
    if (cur && !listed.includes(cur)) opts += opt(cur);
    opts += listed.map(opt).join("");
    html += `<label class="iv-ctl">Instance <select data-iv="pick" aria-label="Instance of ${esc(cls.name)}">${opts}</select></label>`;
    if (items.length > listed.length) html += `<span class="iv-hint" title="The list shows the first ${LISTED}; a double-click on a card draws the lens around it">${fmt(listed.length)} of ${fmt(items.length)} listed</span>`;
    return html + add;
  }
  function lensHtml(g) {
    if (!g || g.status !== "ready") return "";
    const locale = `<label class="iv-ctl" title="How dates, numbers and yes / no are written on the cards">values in <select data-iv="locale" aria-label="Language of the values">` +
      [["en", "English"], ["fr", "French"]].map(([v, t]) => `<option value="${v}"${(V.locale || "en") === v ? " selected" : ""}>${t}</option>`).join("") + `</select></label>`;
    if (isStory(g)) {
      const n = g.index.contexts.size;
      return `<span class="iv-hint">A story is drawn whole: ${plural(g.index.total, "instance")}${n > 1 ? ` across ${n} bounded contexts` : ""}.</span>${locale}`;
    }
    const tops = [...g.index.tops.entries()];
    let html = "";
    if (V.lens.ids && V.lens.ids.length) {
      const it = g.index.byKey.get(V.lens.ids[0]);
      const what = V.lens.ids.length === 1 ? `«${esc(it ? it.label : V.lens.ids[0])}» and its neighbourhood` : `${V.lens.ids.length} ${esc(it ? it.entity : "")} instances and their neighbourhood`;
      html += `<span class="iv-ctl">Drawing ${what}</span>` +
        `<button class="iv-link" data-iv="first" title="Back to the first instances of ${esc(it ? it.entity : "the class")}">the first ${Math.min(MAX_COUNT, prefs.count)} instead</button>`;
    } else {
      const rootOpts = tops.map(([name, n]) => `<option value="${esc(name)}"${name === V.lens.root ? " selected" : ""}>${esc(name)} · ${fmt(n)}</option>`).join("");
      html += `<label class="iv-ctl">Drawing the first <input type="number" data-iv="count" min="1" max="${MAX_COUNT}" value="${Math.min(MAX_COUNT, prefs.count)}" aria-label="How many instances side by side" /></label>` +
        `<label class="iv-ctl">of <select data-iv="root" aria-label="Class drawn">${rootOpts}</select></label>`;
    }
    html += `<label class="iv-ctl" title="Reference hops drawn as full cards around them; past it an instance is a dashed outline">depth <select data-iv="depth" aria-label="Depth">${[0, 1, 2].map(n => `<option value="${n}"${prefs.depth === n ? " selected" : ""}>${n}</option>`).join("")}</select></label>`;
    return html + locale;
  }
  function selHtml(g) {
    const s = V.selection;
    if (!s || !s.key || s.key !== V.inst)
      return `<span class="iv-hint">Click an instance to frame its class on the left; select a class on the left to list its instances.${g && g.status === "ready" && !isStory(g) ? " Double-click an instance to draw the lens around it." : ""}</span>`;
    const name = `<span class="iv-sel-name">«${esc(s.name)}»</span>`;
    const cls = `<b>${esc(s.className)}</b>${s.kind ? ` (${esc(s.kind)})` : ""}`;
    const text = s.boundary ? `${name} with its parts: an instance of ${cls}` : s.ghost ? `${name} is an instance of ${cls}, outside the lens` : `${name} is an instance of ${cls}`;
    const links = [];
    if (s.classId && index()[s.classId]) links.push(`<a class="iv-link" href="#${esc(s.classId)}" data-goto="${esc(s.classId)}" title="Open ${esc(s.className)} in the Domain Navigator">open the class ↗</a>`);
    if (g && g.status === "ready" && !isStory(g) && g.index.byKey.has(s.key) && !(V.lens.ids && V.lens.ids.length === 1 && V.lens.ids[0] === (g.index.byKey.get(s.key).top || s.key)))
      links.push(`<button class="iv-link" data-iv="centre" data-key="${esc(s.key)}" title="Draw the lens around this instance">draw around it</button>`);
    return text + (links.length ? ` — ${links.join(" · ")}` : "");
  }

  /* ---- the pane's width: a drag handle between the two diagrams ---- */
  function applyWidth(slot) { slot.style.flexBasis = prefs.width > 0 ? prefs.width + "px" : ""; }
  function setWidth(slot, width, keep) {
    prefs.width = width > 0 ? Math.round(width) : 0;
    applyWidth(slot);
    if (keep) savePrefs();
  }
  document.addEventListener("pointerdown", e => {
    const bar = e.target.closest && e.target.closest("[data-iv-resize]");
    const slot = bar && bar.nextElementSibling;
    if (!slot || e.button > 0) return;
    e.preventDefault();
    const split = bar.parentElement;
    const move = ev => { const r = split.getBoundingClientRect(); setWidth(slot, Math.min(Math.max(r.right - ev.clientX, 320), Math.max(320, r.width - 240)), false); };
    const up = () => {
      bar.removeEventListener("pointermove", move); bar.removeEventListener("pointerup", up); bar.removeEventListener("pointercancel", up);
      document.body.classList.remove("iv-resizing");
      savePrefs();
    };
    try { bar.setPointerCapture(e.pointerId); } catch (err) { /* no capture: the handle still tracks while hovered */ }
    document.body.classList.add("iv-resizing");
    bar.addEventListener("pointermove", move); bar.addEventListener("pointerup", up); bar.addEventListener("pointercancel", up);
  });
  document.addEventListener("dblclick", e => {
    const bar = e.target.closest && e.target.closest("[data-iv-resize]");
    if (bar && bar.nextElementSibling) setWidth(bar.nextElementSibling, 0, true);
  });
  document.addEventListener("keydown", e => {
    const bar = e.target.closest && e.target.closest("[data-iv-resize]");
    const slot = bar && bar.nextElementSibling;
    if (!slot || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    const max = Math.max(320, bar.parentElement.getBoundingClientRect().width - 240);
    setWidth(slot, Math.min(Math.max(slot.getBoundingClientRect().width + (e.key === "ArrowLeft" ? 32 : -32), 320), max), true);
  });

  /* ---- events (document-level: re-rendering never loses them) ---- */
  /* the "Show instances" entry of a class card's ⋯ menu is a plain `#…/instances/…` link: taken
     here, so that the class diagram is not drawn again */
  document.addEventListener("click", e => {
    const a = e.target.closest && e.target.closest("#flow a[href]");
    const href = a ? a.getAttribute("href") || "" : "";
    if (!href.startsWith("#concepts:") || href.indexOf("/instances/") < 0) return;
    e.preventDefault();
    let raw = href.slice("#concepts:".length);
    try { raw = decodeURIComponent(raw); } catch (err) { /* as written */ }
    const { route } = takeRoute(raw);
    if (!route || !route.cls) return;
    /* the card (or ghost) the menu belongs to names the element; else the class of that name */
    const nodeEl = a.closest(".react-flow__node");
    const nodes = V.classFile ? V.classFile.diagram.nodes : [];
    const card = (nodeEl && nodes.find(n => n.id === nodeEl.dataset.id && isClassNode(n))) || nodes.find(n => n.type === "class-card" && n.data && n.data.name === route.cls);
    const cls = { id: card && card.data.modelRef ? card.data.modelRef.elementId : classElement(route.cls), name: route.cls };
    if (route.add) { V.pendingAdd = cls; V.editing = true; }
    showInstancesOf(cls);
  }, true);
  document.addEventListener("click", e => {
    const b = e.target.closest && e.target.closest("[data-iv]");
    if (!b || b.tagName === "SELECT" || b.tagName === "INPUT") return;
    switch (b.dataset.iv) {
      case "show": showInstancesOf(resolveCls()); break;
      case "close": closePane(); break;
      case "warnings": V.expanded.warnings = !V.expanded.warnings; renderParts(); break;
      case "problems": V.expanded.problems = !V.expanded.problems; renderParts(); break;
      case "unreadable": V.expanded.unreadable = !V.expanded.unreadable; renderParts(); break;
      case "skipped": V.expanded.skipped = !V.expanded.skipped; renderParts(); break;
      case "broken": V.expanded.broken = !V.expanded.broken; renderParts(); break;
      case "report": V.expanded.report = !V.expanded.report; renderParts(); break;
      case "skip-remove": removeSkipped(Number(b.dataset.k)); break;
      case "undo": undo(); break;
      case "redo": redo(); break;
      case "notice-close": { const g = currentGen(); if (g) g.notice = null; renderParts(); break; }
      case "pick-choose": choose(b.dataset.key); break;
      case "pick-none": choose(null); break;
      case "pick-cancel": cancelPicker(); break;
      case "add-instance": addInstanceOf(resolveCls()); break;
      case "use-starter": setSource(STARTER); break;
      case "first": {
        const g = currentGen(), it = g && g.index && V.lens.ids ? g.index.byKey.get(V.lens.ids[0]) : null;
        V.lens = { root: it ? it.entity : null, ids: null };
        update(); break;
      }
      case "centre": centreOn(b.dataset.key); break;
      case "tl-first": stepBy("first"); break;
      case "tl-back": stepBy("back"); break;
      case "tl-forward": stepBy("forward"); break;
      case "tl-last": stepBy("last"); break;
      case "tl-goto": moveCursor(Number(b.dataset.k)); break;
      case "tl-follow": centreOn(b.dataset.key); break;   // asked: the lens drawn around the step's instance
      case "regenerate": regenerateStale(); break;
      case "gen-cancel": { const g = currentGen(); if (g && g.cancel) g.cancel(); break; }
      case "gen-again": { if (V.orgId && V.source) delete V.gens[genKey(V.orgId, V.source)]; update(); break; }
      case "save-open": openSave(); break;
      case "tests-open": { const g = currentGen(); V.tests = V.tests || !g ? null : Object.assign(testsDefaults(g), { message: "", bad: false }); renderParts(); renderHead(); break; }
      case "tests-cancel": V.tests = null; renderParts(); renderHead(); break;
      case "tests-download": {
        const box = V.pane && V.pane.querySelector(".iv-tests");
        const read = s => (box && box.querySelector(`[data-iv="${s}"]`)) || {};
        const want = { from: read("tests-from").value, to: read("tests-to").value, sequence: !!read("tests-seq").checked };
        const r = exportTests(want);
        /* the steps it passed over (R12.10: not exact, or no arguments recorded) are said, the rest exported */
        const passed = r.done ? r.problems.filter(x => x && typeof x === "object" && x.severity === "warning").map(x => x.message || "") : [];
        V.tests = Object.assign({}, V.tests, want, r.done ? { message: `${r.file} downloaded: steps ${want.from} to ${want.to}${passed.length ? `, ${passed.length === 1 ? "one step" : `${passed.length} steps`} passed over: ${passed.join("; ")}` : ""}`, bad: false } : { message: r.refused, bad: true });
        renderParts();
        break;
      }
      case "save-go": save(false); break;
      case "save-overwrite": save(true); break;
      case "save-cancel": V.saving = null; renderParts(); break;
      case "save-reload": reloadStored(); break;
      case "save-another": if (V.saving) { Object.assign(V.saving, { phase: "form", name: freeName(V.saving.name), message: "", bad: false }); renderParts(); } break;
      default: break;
    }
  });
  /* the Save as… form: its fields are kept as typed; Enter saves, Escape cancels */
  /* the picker's search: its list follows what is typed, the field keeps the focus */
  document.addEventListener("input", e => {
    if (!e.target || !e.target.dataset || e.target.dataset.iv !== "pick-query" || !V.picker) return;
    V.picker.query = e.target.value;
    const body = V.pane && V.pane.querySelector(".iv-picker-body");
    if (body) body.innerHTML = pickerListHtml(currentGen(), V.picker);
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && V.picker && e.target && e.target.closest && e.target.closest(".iv-picker")) { e.preventDefault(); cancelPicker(); }
  });
  document.addEventListener("input", e => {
    const c = e.target && e.target.dataset ? e.target.dataset.iv : null;
    if (!V.saving || (c !== "save-name" && c !== "save-title")) return;
    V.saving[c === "save-name" ? "name" : "title"] = e.target.value;
    const path = V.pane && V.pane.querySelector(".iv-save-path");
    if (path && c === "save-name") path.textContent = writablePath(V.orgId, e.target.value.trim() || "…");
  });
  document.addEventListener("keydown", e => {
    const c = e.target && e.target.dataset ? e.target.dataset.iv : null;
    if (!V.saving || (c !== "save-name" && c !== "save-title")) return;
    if (e.key === "Enter") { e.preventDefault(); save(false); }
    else if (e.key === "Escape") { e.preventDefault(); V.saving = null; renderParts(); }
  });
  document.addEventListener("change", e => {
    const c = e.target && e.target.closest ? e.target.closest("[data-iv]") : null;
    if (!c || !V.pane || !V.pane.contains(c)) return;
    switch (c.dataset.iv) {
      case "source": setSource(c.value); break;
      case "locale": V.locale = c.value === "fr" ? "fr" : "en"; update(); break;
      case "edit": V.editing = !!c.checked; if (!V.editing && V.picker) cancelPicker(); V.drawn = null; update(); break;
      case "pick":
        if (c.value === "@first") { V.target = { kind: "class", cls: resolveCls() }; update(); syncHash(); }
        else if (c.value) { V.target = { kind: "instance", key: c.value }; update(); syncHash(); }
        break;
      case "root": V.lens = { root: c.value, ids: null }; update(); break;
      case "count": { const n = Math.round(Number(c.value)); if (Number.isFinite(n)) { prefs.count = Math.min(MAX_COUNT, Math.max(1, n)); savePrefs(); update(); } break; }
      case "depth": prefs.depth = Math.min(2, Math.max(0, Number(c.value) || 0)); savePrefs(); update(); break;
      case "tl-only": { const g = currentGen(); if (g) { g.tlOnly = !!c.checked; renderTimeline(g); } break; }
      default: break;
    }
  });
  /* the scrubber: every position it passes asks for a step; only the last one asked is drawn */
  document.addEventListener("input", e => {
    if (!e.target || !e.target.dataset || e.target.dataset.iv !== "tl-scrub" || !V.pane || !V.pane.contains(e.target)) return;
    const g = currentGen(), list = g ? shownSteps(g) : null, pos = Math.round(Number(e.target.value) || 0);
    moveCursor(list ? list[Math.max(0, Math.min(list.length - 1, pos))] : pos);
  });
  /* the stepper's keys while the pane has the focus, the canvas included, outside the fields: ← → one
     step, Home End the first and the last; the scrubber has its own. In the canvas an arrow that moves
     a selected card arrives already used (defaultPrevented, §12): it does not step */
  document.addEventListener("keydown", e => {
    const t = e.target;
    if (!V.pane || !t || !V.pane.contains(t) || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) || t.isContentEditable) return;
    const how = { ArrowLeft: "back", ArrowRight: "forward", Home: "first", End: "last" }[e.key];
    const g = currentGen();
    if (!how || !g || g.status !== "ready" || !lastStep(g) || !timelineAvailable()) return;
    e.preventDefault();
    stepBy(how);
  });

  return {
    hostHtml, barButtonHtml, withActions, afterClassMount, onClassSelect, beforeRender,
    takeRoute, applyRoute, routeSuffix, generationStore, state: V,
    /* for scripts: the keys step k of the generation on screen touches, as the page reads them */
    /* for scripts: a run request as the engine sends it (§13): { op: "invoke", node, operation, arguments?, fork? },
       { op: "step" }, { op: "run-until-quiet" } → its answer */
    run(req) { return runAct(Object.assign({ source: "script" }, req)); },
    exportTests(opts) { return exportTests(opts || {}); },
    stepKeys(k) { const g = currentGen(), s = g ? logOf(g)[k - 1] : null; return s ? [...stepKeys(s)] : null; },
    /* an edit request as the engine sends it (§11), through the same handler: for scripts, and for an
       engine bundle that cannot send them yet. → its answer; a `pick` → a promise of it */
    request(req) {
      const r = Object.assign({ source: "script" }, req);
      const pending = new Promise(resolve => { r.resolve = resolve; });
      const a = onEdit(r);
      return a === undefined ? pending : a;
    },
  };
})();

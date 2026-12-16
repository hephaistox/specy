#!/usr/bin/env node
/* Validates the synthy → Diagram Engine converter (ui/instances-to-diagram.js)
   against docs/DERIVED-DIAGRAMS.md §9 with a real dataset:
     1. generates synthy's orders example (examples/orders/orders.domain.json +
        orders.synth.json) with synthy's built dist
     2. converts several lenses: { root: "Order" }, three Orders side by side,
        exploded values at depth 2, a Customer, a Payment, plus edge cases
     3. checks each DiagramFile: required fields and metamodel, element /
        relation / node / edge shapes and ids, every edge endpoint among the
        nodes, every modelRef resolving, groups preceding their members, no
        positions, caps, every slot row carrying `val`, history on the Order,
        an `ok` check, a `same-value` edge Order ↔ Payment, Product ghosts
     4. exercises roots(), instancesOf() and labelOf()
     5. writes the richest single-root Order lens to diagram-engine/examples/diagrams/
   The converter's KINDS_FALLBACK is diffed against domain-to-diagram.js's.
   synthy is expected at ../synthesis (override with SYNTHY_DIR); when its
   dist/ is missing the script runs `npm run build` there once.
   Usage: node ui/scripts/check-instance-export.mjs */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const UI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const METAMODELS = process.env.SPECY_METAMODELS ? path.resolve(process.env.SPECY_METAMODELS) : path.resolve(UI, "..", "metamodels");
const ENGINE_EXAMPLES = path.resolve(UI, "..", "diagram-engine", "examples", "diagrams");
const SYNTHY = process.env.SYNTHY_DIR ? path.resolve(process.env.SYNTHY_DIR) : path.resolve(UI, "..", "synthesis");
const DOMAIN_JSON = path.join(SYNTHY, "examples", "orders", "orders.domain.json");
const SCENARIO_JSON = path.join(SYNTHY, "examples", "orders", "orders.synth.json");

const read = f => fs.readFileSync(f, "utf8");
const fail = msg => { console.error("FAIL: " + msg); process.exit(1); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---- synthy's dist (another stream may be rebuilding it: retry once) ---- */
async function loadSynthy() {
  const entry = path.join(SYNTHY, "dist", "index.js");
  if (!fs.existsSync(entry)) {
    console.log(`synthy dist missing — running npm run build in ${SYNTHY}`);
    execSync("npm run build", { cwd: SYNTHY, stdio: "inherit" });
  }
  try { return await import(pathToFileURL(entry).href); }
  catch (e) {
    console.log(`synthy import failed (${e.message}) — retrying in 60 s`);
    await sleep(60_000);
    return import(pathToFileURL(entry).href);
  }
}
const Synthy = await loadSynthy();

/* ---- load both converters in a bare context (no window/document) ---- */
const ctx = vm.createContext({ console, module: { exports: {} } });
vm.runInContext(read(path.join(UI, "domain-to-diagram.js")), ctx, { filename: "domain-to-diagram.js" });
vm.runInContext(read(path.join(UI, "instances-to-diagram.js")), ctx, { filename: "instances-to-diagram.js" });
const { SpecyDomainDiagrams: D, SpecyInstanceDiagrams: I } = vm.runInContext("({ SpecyDomainDiagrams, SpecyInstanceDiagrams })", ctx);
for (const k of ["instanceDiagram", "roots", "instancesOf", "labelOf"])
  if (typeof I[k] !== "function") fail(`SpecyInstanceDiagrams.${k} is not a function`);

const drift = [];
for (const k of new Set([...Object.keys(D.KINDS_FALLBACK), ...Object.keys(I.KINDS_FALLBACK)]))
  if (JSON.stringify(D.KINDS_FALLBACK[k]) !== JSON.stringify(I.KINDS_FALLBACK[k])) drift.push(k);
if (drift.length) fail("KINDS_FALLBACK drifts from domain-to-diagram.js for: " + drift.join(", "));

/* ---- generate ---- */
const domain = JSON.parse(read(DOMAIN_JSON));
const scenario = Synthy.parseScenario(JSON.parse(read(SCENARIO_JSON)));
const t0 = performance.now();
const dataset = Synthy.generate(domain, scenario);
const genMs = Math.round(performance.now() - t0);
const table = name => dataset.tables.find(t => t.name === name);

const errors = [];
const err = (file, msg) => errors.push(`${file && file.model ? file.model.id : "?"}: ${msg}`);

/* ============ §9 contract ============ */

const ELEMENT_TYPES = new Set(["entity-instance", "aggregate-instance", "value-instance"]);
const OF_KINDS = new Set(["entity", "aggregate", "readonly-entity", "value"]);
const VALUE_KINDS = new Set(["id", "str", "num", "bool", "date", "enum", "ref", "owned", "value", "null", "state"]);
const RELATION_TYPES = new Set(["owns", "references", "value-of", "same-value"]);
const NODE_TYPES = new Set(["instance-card", "aggregate-boundary", "ghost-card"]);
const MAX_SLOTS = 14, MAX_HISTORY = 8;

function validate(F, opts) {
  const o = opts || {};
  if (F.version !== 1) err(F, "version must be 1");
  if (!F.model || !F.diagram) { err(F, "missing model/diagram"); return; }
  for (const k of ["id", "name", "metamodel", "elements", "relations"]) if (F.model[k] == null) err(F, "model." + k + " missing");
  if (F.model.metamodel !== "domain-instance") err(F, "metamodel ≠ domain-instance");
  if (!/\.instances\.[\w.\-]+$/.test(F.model.id)) err(F, "model id must be <class model id>.instances.<lens slug>: " + F.model.id);
  for (const k of ["id", "name", "nodes", "edges"]) if (F.diagram[k] == null) err(F, "diagram." + k + " missing");
  if (F.diagram.id !== F.model.id + "#objects") err(F, "diagram.id must be <model id>#objects");
  const L = F.diagram.layout || {};
  if (L.engine !== "dagre" || L.rankdir !== "LR" || L.groupHeader !== 44 || L.groupPadding !== 14 || L.handles !== "auto")
    err(F, "layout hint must be dagre LR with groupHeader 44 / groupPadding 14 / handles auto");
  for (const e of F.diagram.edges) if (e.sourceHandle || e.targetHandle) err(F, `edge ${e.id} names a handle (handles are auto)`);

  /* elements */
  const elIds = new Set(), elById = new Map();
  for (const e of F.model.elements) {
    if (!e.id || !e.type || !e.data) { err(F, "element without id/type/data"); continue; }
    if (elIds.has(e.id)) err(F, "duplicate element id " + e.id);
    elIds.add(e.id); elById.set(e.id, e);
    if (!ELEMENT_TYPES.has(e.type)) err(F, `element ${e.id} type ${e.type} unknown`);
    const d = e.data;
    if (!d.of || !OF_KINDS.has(d.ofKind)) err(F, `element ${e.id} needs data.of + ofKind`);
    if (typeof d.label !== "string" || !d.label) err(F, `element ${e.id} without label`);
    if (!e.id.startsWith(d.of + ":")) err(F, `element id ${e.id} must start with "${d.of}:"`);
    if (e.type === "value-instance") {
      if (d.identity) err(F, `value instance ${e.id} carries an identity`);
      if (!/#\d+$|\.[\w.]+$/.test(e.id)) err(F, `value instance id ${e.id} must end with #<position> or .<slot path>`);
    } else if (!d.identity || d.identity.name == null || d.identity.value == null) err(F, `instance ${e.id} without identity`);
    if (d.state && (typeof d.state.value !== "string" || !d.state.field)) err(F, `element ${e.id} state malformed`);
    if (!Array.isArray(d.slots)) { err(F, `element ${e.id} without slots`); continue; }
    for (const s of d.slots) {
      if (!s.name || !s.type || !VALUE_KINDS.has(s.valueKind)) err(F, `element ${e.id} slot ${JSON.stringify(s).slice(0, 80)} malformed`);
      if (s.valueKind === "null" ? s.value !== null : typeof s.value !== "string") err(F, `element ${e.id} slot ${s.name} value must be text (null only for valueKind null)`);
      if (s.valueKind === "value" && !Array.isArray(s.members)) err(F, `element ${e.id} value slot ${s.name} without members`);
      if (s.valueKind === "ref" && s.target != null && s.target === e.id) err(F, `element ${e.id} references itself`);
    }
    for (const h of d.history || []) if (!h.from || !h.to || h.on == null || !h.at) err(F, `element ${e.id} history entry malformed`);
    for (const c of d.checks || []) if (typeof c.label !== "string" || typeof c.holds !== "boolean" || typeof c.detail !== "string") err(F, `element ${e.id} check malformed`);
  }
  /* second pass: slot targets may name elements declared later */
  for (const e of F.model.elements) for (const s of e.data.slots || []) {
    if (s.target != null && !elIds.has(s.target)) err(F, `element ${e.id} slot ${s.name} target ${s.target} not an element`);
    for (const t of s.targets || []) if (!elIds.has(t)) err(F, `element ${e.id} slot ${s.name} target ${t} not an element`);
  }

  /* relations */
  const relIds = new Set(), relById = new Map();
  for (const r of F.model.relations) {
    if (!r.id || !r.type || !r.sourceElementId || !r.targetElementId) { err(F, "relation incomplete: " + JSON.stringify(r)); continue; }
    if (relIds.has(r.id)) err(F, "duplicate relation id " + r.id);
    relIds.add(r.id); relById.set(r.id, r);
    if (!RELATION_TYPES.has(r.type)) err(F, `relation ${r.id} type ${r.type} unknown`);
    for (const side of ["sourceElementId", "targetElementId"]) if (!elIds.has(r[side])) err(F, `relation ${r.id} ${side} ${r[side]} not an element`);
    if (!r.data || typeof r.data.label !== "string") err(F, `relation ${r.id} without data.label`);
    if (r.type === "owns" && !/^\w+\[\d+\]$|^\w+$/.test(r.data.label)) err(F, `owns relation ${r.id} label should read <slot>[<position>]: ${r.data.label}`);
  }

  /* nodes */
  const nodeIds = new Set(), seenOrder = [], groupIds = new Set(), nodeById = new Map();
  for (const n of F.diagram.nodes) if (n.parentId) groupIds.add(n.parentId);
  for (const n of F.diagram.nodes) {
    if (!n.id || !n.type || !n.data) { err(F, "node without id/type/data"); continue; }
    if (nodeIds.has(n.id)) err(F, "duplicate node id " + n.id);
    nodeIds.add(n.id); nodeById.set(n.id, n);
    if (!NODE_TYPES.has(n.type)) err(F, `node ${n.id} type ${n.type} unknown`);
    if ("position" in n) err(F, `node ${n.id} carries a position`);
    if (n.parentId) {
      if (!seenOrder.includes(n.parentId)) err(F, `member ${n.id} precedes its group ${n.parentId}`);
      if (n.extent !== "parent") err(F, `member ${n.id} without extent "parent"`);
      if (!n.parentId.startsWith("boundary:")) err(F, `member ${n.id} parent ${n.parentId} is not a boundary`);
    }
    seenOrder.push(n.id);
    const ref = n.data.modelRef;
    if (!ref || ref.modelId !== F.model.id || !elIds.has(ref.elementId)) { err(F, `node ${n.id} modelRef does not resolve`); continue; }
    const el = elById.get(ref.elementId);
    switch (n.type) {
      case "aggregate-boundary": {
        if (n.id !== "boundary:" + ref.elementId) err(F, `boundary id ${n.id} ≠ boundary:<root id>`);
        if (!groupIds.has(n.id)) err(F, `boundary ${n.id} has no member`);
        for (const k of ["name", "subtitle", "kind", "kindLabel", "level"]) if (n.data[k] == null) err(F, `boundary ${n.id} data.${k} missing`);
        if (!["Aggregate", "Boundary"].includes(n.data.kindLabel)) err(F, `boundary ${n.id} kindLabel ${n.data.kindLabel}`);
        if (n.data.kindLabel === "Aggregate" && el.data.ofKind !== "aggregate") err(F, `boundary ${n.id} says Aggregate for a ${el.data.ofKind}`);
        /* the root's own card comes first among the members */
        const members = F.diagram.nodes.filter(m => m.parentId === n.id);
        if (!members.length || members[0].id !== ref.elementId) err(F, `boundary ${n.id}: first member must be the root card`);
        break;
      }
      case "instance-card": {
        if (n.id !== ref.elementId) err(F, `node id ≠ element id: ${n.id}`);
        for (const k of ["name", "of", "kind", "kindLabel", "kindTitle", "color", "compartments"]) if (n.data[k] == null) err(F, `card ${n.id} data.${k} missing`);
        if (n.data.of !== el.data.of || n.data.kind !== el.data.ofKind) err(F, `card ${n.id} of/kind disagree with its element`);
        if (n.data.name !== el.data.label) err(F, `card ${n.id} name ≠ element label`);
        if (el.data.state && n.data.state !== el.data.state.value) err(F, `card ${n.id} state chip ≠ element state`);
        if (el.data.classRef && JSON.stringify(n.data.classRef) !== JSON.stringify(el.data.classRef)) err(F, `card ${n.id} classRef ≠ element classRef`);
        const secs = n.data.compartments;
        if (!Array.isArray(secs) || !secs.length) { err(F, `card ${n.id} without compartments`); break; }
        for (const sec of secs) for (const row of sec.rows || []) if (row.left == null) err(F, `card ${n.id} row without left`);
        const first = secs[0].rows;
        if (first.length > MAX_SLOTS + 1) err(F, `card ${n.id} has ${first.length} slot rows (cap ${MAX_SLOTS} + identity)`);
        first.forEach((row, i) => {
          if (row.cls === "more") return;
          if (!VALUE_KINDS.has(row.val)) err(F, `card ${n.id} slot row ${row.left} without val`);
          if (i === 0 && el.data.identity && (row.cls !== "id" || row.val !== "id")) err(F, `card ${n.id} identity row must be first with cls/val id`);
          if (row.val === "ref" && row.target != null && !nodeIds.has(row.target) && !F.diagram.nodes.some(m => m.id === row.target)) err(F, `card ${n.id} ref row ${row.left} target ${row.target} is not a node`);
          if (row.val === "null" && row.right !== "—") err(F, `card ${n.id} null row ${row.left} must read —`);
          if (row.val !== "null" && (row.right == null || row.right === "")) err(F, `card ${n.id} row ${row.left} without right`);
        });
        const hist = secs.find(s => s.rows.length && s.rows[0].cls === "hist");
        if (hist && hist.rows.length > MAX_HISTORY) err(F, `card ${n.id} has ${hist.rows.length} history rows (cap ${MAX_HISTORY})`);
        if (hist) for (const row of hist.rows) if (row.cls !== "more" && !/^.+ → .+$/.test(row.left)) err(F, `hist row ${row.left} must read from → to`);
        const inv = secs.find(s => s.rows.length && s.rows[0].cls === "inv");
        if (inv) for (const row of inv.rows) if (!["ok", "ko"].includes(row.val) || !/^\{ .+ \}$/.test(row.left) || !row.title) err(F, `inv row ${row.left} malformed`);
        if ((el.data.history || []).length && !hist) err(F, `card ${n.id} element has history but no hist rows`);
        if ((el.data.checks || []).length && !inv) err(F, `card ${n.id} element has checks but no inv rows`);
        break;
      }
      case "ghost-card": {
        if (n.id !== "ghost:" + ref.elementId) err(F, `ghost id ${n.id} ≠ ghost:<element id>`);
        for (const k of ["name", "kind", "kindLabel", "kindTitle", "color", "module"]) if (n.data[k] == null) err(F, `ghost ${n.id} data.${k} missing`);
        if (n.data.module !== el.data.of) err(F, `ghost ${n.id} module text must be the entity name`);
        if (nodeIds.has(ref.elementId)) err(F, `ghost ${n.id} duplicates a drawn card`);
        break;
      }
    }
  }
  /* an element drawn once, as a card or a ghost */
  for (const id of elIds) if (!nodeIds.has(id) && !nodeIds.has("ghost:" + id)) err(F, `element ${id} is not drawn`);

  /* edges */
  const edgeIds = new Set();
  const strip = id => id.replace(/^ghost:/, "");
  for (const e of F.diagram.edges) {
    if (edgeIds.has(e.id)) err(F, "duplicate edge id " + e.id);
    edgeIds.add(e.id);
    if (e.type !== "instance-link") err(F, `edge ${e.id} type ${e.type} ≠ instance-link`);
    if (!nodeIds.has(e.source)) err(F, `edge ${e.id} source ${e.source} not a node`);
    if (!nodeIds.has(e.target)) err(F, `edge ${e.id} target ${e.target} not a node`);
    if (e.source.startsWith("ghost:")) err(F, `edge ${e.id} leaves a ghost`);
    const ref = e.data && e.data.modelRef;
    const rel = ref && ref.modelId === F.model.id ? relById.get(ref.relationId) : undefined;
    if (!rel) { err(F, `edge ${e.id} modelRef does not resolve`); continue; }
    if (e.data.rel !== rel.type) err(F, `edge ${e.id} rel ${e.data.rel} ≠ relation type ${rel.type}`);
    if (typeof e.data.label !== "string") err(F, `edge ${e.id} without label`);
    if (strip(e.source) !== rel.sourceElementId || strip(e.target) !== rel.targetElementId) err(F, `edge ${e.id} endpoints disagree with relation ${rel.id}`);
    if (rel.type === "owns") {
      const g = nodeById.get(e.source), m = nodeById.get(e.target);
      if (!m.parentId || (g.parentId || ("boundary:" + g.id)) !== m.parentId) err(F, `owned part ${e.target} is not in its owner's boundary`);
    }
    /* a same-value edge follows the direction of the reference / owns edge joining the pair */
    if (rel.type === "same-value") {
      const j = F.model.relations.find(r => (r.type === "references" || r.type === "owns") &&
        ((r.sourceElementId === rel.sourceElementId && r.targetElementId === rel.targetElementId) || (r.sourceElementId === rel.targetElementId && r.targetElementId === rel.sourceElementId)));
      if (j && j.sourceElementId !== rel.sourceElementId) err(F, `same-value ${rel.id} runs against the ${j.type} ${j.id} joining the same pair`);
    }
    /* a ref row and its edge name the same target */
    if (rel.type === "references") {
      const src = elById.get(rel.sourceElementId);
      const slot = (src.data.slots || []).find(s => s.valueKind === "ref" && s.name === rel.data.label);
      if (!slot || slot.target !== rel.targetElementId) err(F, `references ${rel.id} (${rel.data.label}) has no matching ref slot on ${src.id}`);
    }
  }
  if (F.model.relations.length !== F.diagram.edges.length) err(F, "one relation per edge expected");

  /* every ref slot with a target has its edge */
  for (const e of F.model.elements) {
    const drawnFull = nodeIds.has(e.id);
    for (const s of e.data.slots || []) {
      if (s.valueKind !== "ref" || !s.target) continue;
      const has = F.model.relations.some(r => r.type === "references" && r.sourceElementId === e.id && r.targetElementId === s.target && r.data.label === s.name);
      if (drawnFull && !has) err(F, `ref slot ${e.id}.${s.name} has no references relation`);
      if (!drawnFull && has) err(F, `ghost ${e.id} has an outgoing relation`);
    }
  }

  /* text formats (the audience reads values, never raw cells) */
  for (const e of F.model.elements) for (const s of e.data.slots || []) {
    if (s.valueKind === "date" && !/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(s.value)) err(F, `${e.id}.${s.name} date text "${s.value}"`);
    if (s.valueKind === "bool" && !["true", "false"].includes(s.value)) err(F, `${e.id}.${s.name} bool text "${s.value}"`);
    if (s.valueKind === "num" && !/^-?[\d ]+(\.\d{2})?$/.test(s.value)) err(F, `${e.id}.${s.name} num text "${s.value}"`);
    if (s.valueKind === "value" && s.type === "Money" && !/^-?[\d ]+\.\d{2} [A-Z]{3}$/.test(s.value)) err(F, `${e.id}.${s.name} money text "${s.value}"`);
    if (s.valueKind === "owned" && !/^\d+ \w+$/.test(s.value)) err(F, `${e.id}.${s.name} owned text "${s.value}"`);
  }
  if (o.expect) o.expect(F, { elById, nodeById, relById });
}

/* ============ lenses ============ */

const files = [];
const run = (label, options, expect) => {
  let F;
  try { F = I.instanceDiagram(dataset, domain, options); }
  catch (e) { errors.push(`${label}: threw ${e.stack}`); return null; }
  validate(F, { expect });
  files.push({ label, options, file: F });
  return F;
};
const count = (F, pred) => F.diagram.nodes.filter(pred).length;
const ghostsOf = (F, of) => F.diagram.nodes.filter(n => n.type === "ghost-card" && n.data.module === of);
const cardsOf = (F, of) => F.diagram.nodes.filter(n => n.type === "instance-card" && n.data.of === of);
const edgesOf = (F, rel) => F.diagram.edges.filter(e => e.data.rel === rel);

const ORDERS = table("Order"), LINES = table("OrderLine");
const linesOf = id => LINES.rows.filter(r => r.order_id === id);
const firstOrder = ORDERS.rows[0];

/* 1. one Order */
const order1 = run("Order", { root: "Order" }, (F, { elById }) => {
  const rootId = "Order:" + firstOrder.id;
  const root = elById.get(rootId);
  if (!root) return err(F, "root element missing: " + rootId);
  if (F.model.id !== `Orders.instances.order-${String(firstOrder.id).slice(0, 8)}`) err(F, "default model id: " + F.model.id);
  if (!F.diagram.nodes.find(n => n.id === "boundary:" + rootId)) err(F, "no boundary around the Order");
  if (!(root.data.history || []).length) err(F, "Order has no history");
  if (!root.data.state || root.data.state.machine !== "OrderLifecycle" || root.data.state.value !== firstOrder.status) err(F, "Order state missing / wrong");
  const okChecks = (root.data.checks || []).filter(c => c.holds);
  if (!okChecks.length) err(F, "Order has no ok check");
  if (!okChecks.some(c => c.label === "totalAmount = Σ lines.total")) err(F, "rollup check label: " + JSON.stringify(root.data.checks));
  const n = linesOf(firstOrder.id).length;
  const lines = root.data.slots.find(s => s.name === "lines");
  if (!lines || lines.valueKind !== "owned" || lines.value !== `${n} line${n === 1 ? "" : "s"}` || (lines.targets || []).length !== n) err(F, "lines slot: " + JSON.stringify(lines));
  if (edgesOf(F, "owns").length !== n) err(F, `expected ${n} owns edges, got ${edgesOf(F, "owns").length}`);
  if (cardsOf(F, "OrderLine").length !== n) err(F, "OrderLine cards ≠ lines");
  for (const l of cardsOf(F, "OrderLine")) {
    if (l.parentId !== "boundary:" + rootId) err(F, `line ${l.id} not in the boundary`);
    const el = elById.get(l.id);
    if (!(el.data.checks || []).some(c => c.label === "total = productPrice × quantity" && c.holds)) err(F, `line ${l.id} lacks its product check: ` + JSON.stringify(el.data.checks));
    if (!el.data.slots.some(s => s.name === "productId" && s.valueKind === "ref")) err(F, `line ${l.id} productId is not a reference`);
    if (el.data.slots.some(s => s.name === "order_id" || s.name === "position")) err(F, `line ${l.id} shows its structural columns`);
  }
  if (cardsOf(F, "Customer").length !== 1) err(F, "expected the Customer as one card");
  if (cardsOf(F, "Payment").length !== 1) err(F, "expected the Payment as one card");
  if (!ghostsOf(F, "Product").length) err(F, "expected Product ghosts at depth 1");
  if (cardsOf(F, "Product").length) err(F, "Products must be ghosts at depth 1");
  const cust = root.data.slots.find(s => s.name === "customer");
  if (!cust || cust.valueKind !== "ref" || !cust.target || !cust.target.startsWith("Customer:")) err(F, "customer slot: " + JSON.stringify(cust));
  if (!edgesOf(F, "references").some(e => e.source === rootId && e.target === cust.target && e.data.label === "customer")) err(F, "no Order → Customer edge");
  const pay = cardsOf(F, "Payment")[0];
  if (pay && !edgesOf(F, "references").some(e => e.source === pay.id && e.target === rootId && e.data.label === "order")) err(F, "no Payment → Order edge");
  const sv = edgesOf(F, "same-value");
  if (!sv.some(e => pay && e.source === pay.id && e.target === rootId)) err(F, "no same-value edge Payment → Order (oriented like Payment's `order` reference)");
  if (sv.some(e => e.source === rootId)) err(F, "same-value edge must not run Order → Payment against the reference");
  if (sv.length !== 1 || sv[0].data.label !== "same Money") err(F, "same-value edge label: " + JSON.stringify(sv.map(e => e.data.label)));
  const payEl = pay && elById.get(pay.id);
  if (payEl && !(payEl.data.checks || []).some(c => c.label === "amount = order.totalAmount" && c.holds)) err(F, "Payment equality check: " + JSON.stringify(payEl && payEl.data.checks));
  const svRel = F.model.relations.find(r => r.type === "same-value");
  if (svRel && svRel.data.label !== "totalAmount = amount") err(F, "same-value relation label: " + svRel.data.label);
  const placed = root.data.slots.find(s => s.name === "placedAt");
  if (!placed || placed.valueKind !== "date" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(placed.value)) err(F, "placedAt text: " + JSON.stringify(placed));
  const money = root.data.slots.find(s => s.name === "totalAmount");
  if (!money || money.valueKind !== "value" || money.members.length !== 2 || money.members[0].valueKind !== "num") err(F, "totalAmount slot: " + JSON.stringify(money));
  const card = F.diagram.nodes.find(n => n.id === rootId);
  if (card.data.state !== firstOrder.status) err(F, "state chip missing on the Order card");
  if (card.data.compartments.length !== 3) err(F, `Order card should have slots + history + checks compartments, has ${card.data.compartments.length}`);
  if (card.data.description !== "A customer order") err(F, "Order card description");
  if (!/^Order #[0-9a-f]{8} and its neighbourhood$/.test(F.model.name)) err(F, "lens name: " + F.model.name);
});

/* 2. three Orders side by side */
run("Order ×3", { root: "Order", count: 3 }, F => {
  if (F.model.id !== "Orders.instances.order-x3") err(F, "model id for 3 roots: " + F.model.id);
  if (count(F, n => n.type === "aggregate-boundary") !== 3) err(F, "expected 3 boundaries");
  if (cardsOf(F, "Order").length !== 3) err(F, "expected 3 Order cards");
  if (edgesOf(F, "same-value").length !== 3) err(F, "expected 3 same-value edges");
  if (F.model.name !== "3 Orders side by side") err(F, "lens name: " + F.model.name);
});

/* 3. exploded values, two hops */
run("Order explode d2", { root: "Order", explodeValues: true, depth: 2 }, (F, { elById }) => {
  if (!edgesOf(F, "value-of").length) err(F, "no value-of edges");
  const values = F.model.elements.filter(e => e.type === "value-instance" && !/#\d+$/.test(e.id));
  if (!values.length) err(F, "no exploded value instances");
  if (values.some(v => v.data.of === "EmailAddress")) err(F, "single-member EmailAddress exploded");
  const money = values.find(v => v.id === `Money:Order:${firstOrder.id}.totalAmount`);
  if (!money) err(F, "Order.totalAmount not exploded with the §9 id");
  else {
    const node = F.diagram.nodes.find(n => n.id === money.id);
    if (!node || node.type !== "instance-card" || node.data.kind !== "value") err(F, "Money value card missing");
    if (node && node.parentId !== `boundary:Order:${firstOrder.id}`) err(F, "exploded value of the root should sit in its boundary");
    if (!edgesOf(F, "value-of").some(e => e.source === `Order:${firstOrder.id}` && e.target === money.id && e.data.label === "totalAmount")) err(F, "no value-of edge to the Money card");
  }
  if (ghostsOf(F, "Product").length) err(F, "Products must be cards at depth 2");
  if (!cardsOf(F, "Product").length) err(F, "no Product cards at depth 2");
  for (const p of cardsOf(F, "Product")) {
    const el = elById.get(p.id);
    const tags = el.data.slots.find(s => s.name === "tags");
    if (tags && tags.valueKind !== "null" && !(tags.valueKind === "str" && tags.value.startsWith("["))) err(F, "json tags slot: " + JSON.stringify(tags));
    const avail = el.data.slots.find(s => s.name === "available");
    if (!avail || avail.valueKind !== "bool") err(F, "boolean slot: " + JSON.stringify(avail));
  }
  const rootCard = F.diagram.nodes.find(n => n.id === `Order:${firstOrder.id}`);
  if (!rootCard.data.compartments[0].rows.some(r => r.left === "totalAmount" && r.val === "value")) err(F, "exploded value row must stay on the card");
});

/* 4. a Customer: incoming Orders, no boundary */
const firstCustomer = table("Customer").rows[0];
run("Customer", { root: "Customer" }, F => {
  const id = "Customer:" + firstCustomer.id;
  if (count(F, n => n.type === "aggregate-boundary")) err(F, "a Customer owns nothing: no boundary expected");
  const orders = ORDERS.rows.filter(r => r.customer_id === firstCustomer.id).length;
  const drawn = cardsOf(F, "Order").length;
  if (drawn !== Math.min(orders, 12)) err(F, `expected ${Math.min(orders, 12)} incoming Orders, got ${drawn}`);
  if (orders && !edgesOf(F, "references").some(e => e.target === id && e.data.label === "customer")) err(F, "no Order → Customer edge");
  if (count(F, n => n.type === "ghost-card")) err(F, "incoming references beyond depth must not leave ghosts");
  if (F.model.name !== `Customer ${firstCustomer.name} and its neighbourhood`) err(F, "lens name: " + F.model.name);
  const el = F.model.elements.find(e => e.id === id);
  const addr = el.data.slots.find(s => s.name === "shippingAddress");
  const hasAddr = firstCustomer.shippingAddress_street != null;
  if (!addr || addr.valueKind !== (hasAddr ? "value" : "null")) err(F, "optional Address slot: " + JSON.stringify(addr));
  const email = el.data.slots.find(s => s.name === "email");
  if (!email || email.valueKind !== "value" || email.members.length !== 1 || email.value !== firstCustomer.email_value) err(F, "email slot: " + JSON.stringify(email));
  if (el.data.history) err(F, "a Customer has no machine: no history expected");
});

/* 5. a Payment: its Order as a card, the Customer as a ghost */
const firstPayment = table("Payment").rows[0];
run("Payment", { root: "Payment" }, F => {
  const id = "Payment:" + firstPayment.id;
  if (cardsOf(F, "Order").length !== 1) err(F, "expected the Order as a card");
  if (ghostsOf(F, "Customer").length !== 1) err(F, "expected the Customer as a ghost at depth 2");
  if (cardsOf(F, "OrderLine").length) err(F, "a non-root Order must not draw its lines");
  const order = F.model.elements.find(e => e.data.of === "Order");
  const lines = order && order.data.slots.find(s => s.name === "lines");
  if (!lines || lines.valueKind !== "owned" || lines.targets) err(F, "non-root owned slot must show the count only: " + JSON.stringify(lines));
  if (!edgesOf(F, "same-value").some(e => e.source === id && e.target.startsWith("Order:"))) err(F, "no same-value edge Payment → Order");
  if (!edgesOf(F, "references").some(e => e.source === id && e.data.label === "order")) err(F, "no Payment → Order edge");
  const ghost = ghostsOf(F, "Customer")[0];
  if (ghost && F.diagram.edges.some(e => e.source === ghost.id)) err(F, "edges leave the Customer ghost");
  if (ghost && !edgesOf(F, "references").some(e => e.target === ghost.id && e.data.label === "customer")) err(F, "no Order → ghost Customer edge");
  const pay = F.model.elements.find(e => e.id === id);
  if (!pay.data.state || pay.data.state.machine !== "PaymentLifecycle") err(F, "Payment state");
  if (!(pay.data.history || []).length) err(F, "Payment has no history");
});

/* 6. edge cases */
run("Order ids", { root: "Order", ids: [firstOrder.id], history: false, checks: false }, F => {
  if (F.model.id !== (order1 && order1.model.id)) err(F, "ids: [first id] must give the default lens id");
  if (F.model.elements.some(e => e.data.history || e.data.checks)) err(F, "history/checks must be off");
  if (edgesOf(F, "same-value").length) err(F, "same-value edges need checks");
});
run("Order depth 0", { root: "Order", depth: 0 }, F => {
  if (!ghostsOf(F, "Customer").length || !ghostsOf(F, "Product").length) err(F, "depth 0: neighbours must be ghosts");
  if (cardsOf(F, "Payment").length) err(F, "depth 0: incoming Payment must not be drawn");
  if (cardsOf(F, "OrderLine").length !== linesOf(firstOrder.id).length) err(F, "depth 0: owned parts are still drawn in full");
});
run("Order classRefs", { root: "Order", classModelId: "acme.sales.orders", lens: "demo", classRefs: { Order: { modelId: "acme.sales.orders", elementId: "orders:S:Order" } } }, F => {
  if (F.model.id !== "acme.sales.orders.instances.demo") err(F, "classModelId / lens options: " + F.model.id);
  const card = cardsOf(F, "Order")[0];
  if (!card || !card.data.classRef || card.data.classRef.elementId !== "orders:S:Order") err(F, "classRef not copied on the Order card");
  if (cardsOf(F, "Customer")[0].data.classRef) err(F, "classRef leaked onto another class");
});
run("Order many", { root: "Order", count: 99 }, F => { if (cardsOf(F, "Order").length !== 12) err(F, "count must be capped at 12"); });
/* a dataset without rows, without aggregates, with numeric ids */
const tiny = {
  tables: [
    { name: "Customer", entity: "Customer", columns: table("Customer").columns, rows: [] },
    { name: "Product", entity: "Product", columns: table("Product").columns.map(c => (c.name === "id" ? Object.assign({}, c, { type: "int" }) : c)),
      rows: [{ id: 7, name: "Lamp", description: null, price_amount: 12, price_currency: "EUR", tags: null, rating: null, available: false, stockQuantity: 3 }] },
  ],
  facts: [], plan: { order: ["Product", "Customer"] }, manifest: {}, warnings: [],
};
try {
  const F = I.instanceDiagram(tiny, domain, { root: "Customer" });
  validate(F);
  if (F.diagram.nodes.length) err(F, "a table with 0 rows must give an empty diagram");
  const P = I.instanceDiagram(tiny, domain, { root: "Product" });
  validate(P);
  if (!P.diagram.nodes.some(n => n.id === "Product:7")) err(P, "numeric identity must be stringified in the id");
  if (P.model.id !== "Orders.instances.product-7") err(P, "numeric id lens slug: " + P.model.id);
  const rows = P.diagram.nodes[0].data.compartments[0].rows;
  if (!rows.some(r => r.left === "available" && r.right === "false" && r.val === "bool")) err(P, "boolean false must read false");
  if (!rows.some(r => r.left === "price" && r.right === "12.00 EUR")) err(P, "int-valued decimal must read 12.00 EUR: " + JSON.stringify(rows.find(r => r.left === "price")));
  if (!rows.some(r => r.left === "rating" && r.val === "null")) err(P, "null int must be a null row");
  const R = I.roots(tiny, domain);
  if (R.length !== 2 || R[0].entity !== "Product" || R[1].count !== 0) errors.push("roots(tiny): " + JSON.stringify(R));
} catch (e) { errors.push("tiny dataset threw: " + e.stack); }
try { I.instanceDiagram(dataset, domain, { root: "OrderLine" }); errors.push("root OrderLine (a value type) must throw"); }
catch (e) { if (!/unknown root/.test(e.message)) errors.push("unexpected error for root OrderLine: " + e.message); }
try { I.instanceDiagram(dataset, domain, { root: "Nope" }); errors.push("unknown root must throw"); }
catch (e) { if (!/unknown root "Nope"/.test(e.message)) errors.push("unexpected error for unknown root: " + e.message); }
try { I.instanceDiagram(dataset, domain, {}); errors.push("missing root must throw"); }
catch (e) { if (!/root/.test(e.message)) errors.push("unexpected error for missing root: " + e.message); }

/* ---- pickers ---- */
const roots = I.roots(dataset, domain);
const rootNames = roots.map(r => r.entity);
if (JSON.stringify(rootNames) !== JSON.stringify(["Customer", "Order", "Payment", "Product"])) errors.push("roots(): " + JSON.stringify(rootNames) + " (plan order, entities only)");
for (const r of roots) {
  if (r.table !== r.entity || typeof r.count !== "number" || r.kind !== "entity") errors.push("roots() entry: " + JSON.stringify(r));
  if (r.hasMachine !== ["Order", "Payment"].includes(r.entity)) errors.push(`roots() hasMachine wrong for ${r.entity}`);
  if (r.count !== table(r.table).rows.length) errors.push(`roots() count wrong for ${r.entity}`);
}
const avas = I.instancesOf(dataset, domain, "Customer", { query: "ava" });
if (!avas.length || !avas.every(x => /ava/i.test(x.id + x.label))) errors.push("instancesOf(query ava): " + JSON.stringify(avas.slice(0, 3)));
const some = I.instancesOf(dataset, domain, "Order", { limit: 5 });
if (some.length !== 5 || some.some(x => !x.id || !x.label || !x.state)) errors.push("instancesOf(Order, limit 5): " + JSON.stringify(some));
if (some[0].id !== firstOrder.id || some[0].state !== firstOrder.status) errors.push("instancesOf(Order) first row mismatch");
if (I.instancesOf(dataset, domain, "Nope").length) errors.push("instancesOf(unknown) must be []");
const byId = I.instancesOf(dataset, domain, "Order", { query: String(firstOrder.id).slice(0, 8) });
if (!byId.some(x => x.id === firstOrder.id)) errors.push("instancesOf must match on the id");
if (I.labelOf(firstCustomer, table("Customer"), domain) !== firstCustomer.name) errors.push("labelOf(customer) ≠ name");
if (I.labelOf(firstOrder, table("Order"), domain) !== `order #${String(firstOrder.id).slice(0, 8)}`) errors.push("labelOf(order): " + I.labelOf(firstOrder, table("Order"), domain));
if (I.labelOf(table("Product").rows[0], table("Product"), domain) !== table("Product").rows[0].name) errors.push("labelOf(product) ≠ name");
if (I.labelOf(LINES.rows[0], LINES, domain) !== `order line #${String(LINES.rows[0].id).slice(0, 8)}`) errors.push("labelOf(line): " + I.labelOf(LINES.rows[0], LINES, domain));

/* ---- report ---- */
console.log(`dataset   ${dataset.tables.length} tables, ${dataset.tables.reduce((n, t) => n + t.rows.length, 0)} rows, ${dataset.facts.length} facts  (synthy ${Synthy.VERSION}, ${genMs} ms)`);
console.log(`roots     ${roots.map(r => `${r.entity}(${r.count}${r.hasMachine ? ", machine" : ""})`).join("  ")}`);
console.log("lenses:");
for (const { label, file } of files) {
  const by = {};
  for (const n of file.diagram.nodes) by[n.type] = (by[n.type] || 0) + 1;
  const rels = {};
  for (const r of file.model.relations) rels[r.type] = (rels[r.type] || 0) + 1;
  console.log(`  ${label.padEnd(16)} ${file.model.id.padEnd(40)} ${String(file.diagram.nodes.length).padStart(3)} nodes (${Object.entries(by).map(([k, v]) => `${v} ${k.replace("-card", "").replace("aggregate-", "")}`).join(", ")}) ${String(file.diagram.edges.length).padStart(3)} edges (${Object.entries(rels).map(([k, v]) => `${v} ${k}`).join(", ") || "none"})`);
}

if (errors.length) {
  console.error(`\n${errors.length} contract violation(s):`);
  for (const e of errors.slice(0, 60)) console.error("  - " + e);
  process.exit(1);
}
console.log(`\nOK — all domain-instance DiagramFiles satisfy DERIVED-DIAGRAMS.md §9`);

/* ---- fixture: the richest single-root Order lens (longest walk, most lines) ---- */
const score = r => linesOf(r.id).length + 10 * table("synthy_transitions").rows.filter(t => t.entity === "Order" && t.entity_id === r.id).length;
const best = ORDERS.rows.slice(0, 200).reduce((a, b) => (score(b) > score(a) ? b : a), ORDERS.rows[0]);
const fixture = I.instanceDiagram(dataset, domain, { root: "Order", ids: [best.id] });
validate(fixture);
if (errors.length) { console.error("fixture lens violates the contract: " + errors.join("; ")); process.exit(1); }
fs.mkdirSync(ENGINE_EXAMPLES, { recursive: true });
const out = path.join(ENGINE_EXAMPLES, "navigator-domain-instance.json");
fs.writeFileSync(out, JSON.stringify(fixture, null, 2) + "\n");
console.log(`wrote ${out}  (${fixture.model.id}: ${fixture.diagram.nodes.length} nodes, ${fixture.diagram.edges.length} edges, ${best.status})`);

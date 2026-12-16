#!/usr/bin/env node
/* A hand-written instance story → a generation → a DiagramFile of metamodel "domain-instance"
   (the object diagram of diagram-engine/docs/DERIVED-DIAGRAMS.md §9).

   A story is a few instances chosen and written by hand so that they tell one
   coherent journey across several bounded contexts. It is a kind of generation
   (metamodels/src/metamodels/GENERATION-METAMODEL.md, `"kind": "story"`): this
   script compiles the story module into a generation document, then draws it
   with generation-to-diagram.js, the same converter that draws a generated
   dataset. Two files come out, next to the story:

     <story>.generation.json   the generation, valid against generation.schema.json
     <story>.diagram.json      the object diagram

   The story gives values by field name; everything else comes from the parsed
   `.domain`, and the converter checks the generation against it (strictly: a
   story that drifts from the model does not build):

     - the slots of a card are the fields of its class, in the class's order,
       then its declared references, then its owned collections;
     - every value is checked against the field's type and constraints
       (required / optional / default, enum members, value-type members,
       pattern, min, max, range, minLength, maxLength, past, pastOrPresent);
     - the history of an instance must walk declared transitions of the class's
       first state machine and end in the state the instance is in;
     - a reference must name an instance of the declared class — or, when the
       declared class is a read-only projection, an instance living in the
       context the projection is sourced from (the arrow then goes straight to
       the source of truth);
     - an owned part must be of a class the owner declares under `entities`.

   Usage: node scripts/build-instance-story.mjs <story.mjs> [--out <diagram.json>] [--generation <generation.json>]

   Story module (default export) — unchanged by the generation step:
     {
       domain: "../orders.domain",       relative to the story file
       org: "orders",                    file stem, first segment of the ids
       lens: "checkout", name, description?,
       today: "2026-06-02",              reference date of the `past` constraint
       timeZone?: "Europe/Paris",        the zone of the story's local times (default Europe/Paris)
       locale?: "fr",                    the language of the texts drawn (default fr)
       layout?: {...},                   overrides of the §9 layout hint (top level: the contexts)
       contextLayout?, boundaryLayout?,  hints of the members of a context group / of an aggregate
                                         boundary (a group's hint does not cascade to nested groups)
       contextLevel?: 1 | 2 | 3,         authored fold level of the context groups (default 3)
       contextFoldedWidth?: number,      least width of a context group (room for its title)
       contexts: [{ context, name, subtitle?, level?, layout?, foldedWidth? }],
                                         one outer group per bounded context, in node order
       instances: [{
         key, context, of, id, label,
         owner?: key,                    the instance is an owned part of that one
         values: { field: value },       see "Values" below
         refs?: { reference: key | [keys] | null },
         owns?: { collection: "ChildClass" | ["ChildClass", count] },
         history?: [{ to, at, on? }], checks?: [{ path?, label, holds, detail? }],
                                         `path`: the slot the rule is about (`status`, `payment.method`);
                                         left out, the rule is about the instance as a whole
         hide?: [slot names],            kept in the model, folded behind "+ N autres…"
         explode?: [value slot names],   also drawn as a value-instance card
         ghost?: true, ghostTitle?,      drawn as a ghost card (beyond the lens); values optional
         level?: 1 | 2 | 3, layout?      authored fold level / layout hint of its boundary
       }],
       sameValues?: [{ from: key, to: key, pairs: [[path, path]], label? }]
     }

   Values. A primitive is written as its JS value (dates as ISO text, local times
   without a zone) and formatted for the story's reader; `{ raw, text }` overrides
   the text (an amount with its unit, a lap time); `{ ref: key }` on a uuid field
   draws a reference to that instance; a value type is an object of its members
   (+ `$text`).

   How the story becomes a generation.
     - Instances are `individuals`, each with `$entity`, `$id`, `$context`, `$label`;
       owned parts nested in their owner under the collection's name the story
       gives in `owns` (the author names it; where the model's own expressions name
       a collection, the story uses that name); ghosts are `$partial`, their
       `ghostTitle` their `$description`. An absent value is the model's default
       when it declares one, else `null` (a ghost carries only what the story says).
       A local time gets its seconds and the offset of `timeZone` at that date.
     - `{ raw, text }` and a value's `$text` become `$text` entries by slot path
       (`total`, `pricing.rate`, `lines[1]`: list elements are 1-based);
       `{ ref: key }` the target's id (the converter draws a uuid naming an
       individual as a reference); an owned collection whose `owns` count exceeds
       the parts written gets `$count` (`"$count": { "lines": 12 }`).
     - Histories are `log` steps, merged in time order: accepted command steps
       with the `operation`'s label, the `command` that triggers it when the model
       declares one (`archive` has none), the transition, the created instance on
       the first one, and `exact: false` (a story does not say what else was set).
     - Checks are `checks`; a detail starting with a rule's name (`paymentCaptured :
       …`) gives its `source` (invariant, agreement, precondition), else `note`,
       and its `enforcement`, as a generated dataset's checks say it: rejection for
       a precondition, an invariant's declared strategy, none for an agreement or
       a note.
     - Contexts (with their titles and folded widths), the locale, hidden slots,
       exploded values, layouts and fold levels are `view`.
     - `recipe` is { tool: "specy-story", version, scenario: { file, sha256 }, asOf: today };
       `model` carries the model's file (relative to the generation's folder), the
       SHA-256 of that file and the `digest` of the parsed model (SHA-256 of its
       canonical JSON, the same for every encoding). Every instant written (`createdAt`,
       `asOf`, a step's `at`, a datetime value) carries its offset. `createdAt` is
       kept from the previous build while the story, the model and the tool are
       unchanged. */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "..");
const METAMODELS = process.env.SPECY_METAMODELS
  ? path.resolve(process.env.SPECY_METAMODELS)
  : path.resolve(APP, "..", "metamodels");
const LANGIUM = path.join(METAMODELS, "src", "langium", "specy-domain");
const CLI = path.join(LANGIUM, "out", "cli", "index.js");
const SCHEMA = path.join(METAMODELS, "src", "schemas", "generation.schema.json");
const require = createRequire(import.meta.url);
const G = require(path.join(APP, "generation-to-diagram.js"));

const TOOL = "specy-story", TOOL_VERSION = "1.0.0";

const errors = [];
const fail = msg => { errors.push(msg); };
const isNil = v => v === null || v === undefined;
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const sha256 = file => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
/* model.digest (GENERATION-METAMODEL.md "Provenance"): SHA-256 of the canonical JSON of the parsed
   model — without its top-level $schema and parser, keys of every object sorted, arrays in order,
   no whitespace (as canonicalJson in the metamodels format kit) */
const sortKeys = v => Array.isArray(v) ? v.map(sortKeys)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])])) : v;
const modelDigest = parsedModel => {
  const { $schema, parser, ...rest } = parsedModel;
  void $schema; void parser;
  return crypto.createHash("sha256").update(JSON.stringify(sortKeys(rest))).digest("hex");
};
const rel = (from, to) => path.relative(path.dirname(from), to).split(path.sep).join("/");

/* ============ arguments ============ */

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const storyArg = args.find((a, i) => !a.startsWith("--") && !["--out", "--generation"].includes(args[i - 1]));
if (!storyArg) { console.error("usage: node scripts/build-instance-story.mjs <story.mjs> [--out <diagram.json>] [--generation <generation.json>]"); process.exit(2); }
const storyFile = path.resolve(storyArg);
const story = (await import(pathToFileURL(storyFile).href)).default;
const outFile = opt("--out") ? path.resolve(opt("--out")) : storyFile.replace(/(\.story)?\.mjs$/, ".diagram.json");
const genFile = opt("--generation") ? path.resolve(opt("--generation")) : storyFile.replace(/(\.story)?\.mjs$/, ".generation.json");

/* ============ the parsed domain ============ */

const domainFile = path.resolve(path.dirname(storyFile), story.domain);
let parsed;
try {
  parsed = JSON.parse(execFileSync("node", [CLI, "parse", domainFile], { encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"] }));
} catch (e) {
  console.error(`cannot parse ${domainFile} with ${CLI}\n${e.stderr || e.message}`);
  process.exit(2);
}
const model = G.indexModel(parsed);

/* the rules of the model by name, for the `source` of a check: invariants (of a class, of a
   state), agreements, preconditions — those of the instance's own class first, then the model's */
const rulesIn = root => {
  const rules = new Map();   // name → { kind, enforcement? } (an invariant's declared strategy)
  (function collect(x, key) {
    if (Array.isArray(x)) { for (const y of x) collect(y, key); return; }
    if (!isObj(x)) return;
    if (typeof x.name === "string") {
      const kind = key === "invariants" ? "invariant" : key === "agreements" || x.kind === "agreement" ? "agreement" : x.kind === "precondition" ? "precondition" : null;
      if (kind && !rules.has(x.name)) rules.set(x.name, kind === "invariant" && x.enforcement ? { kind, enforcement: x.enforcement } : { kind });
    }
    for (const [k, v] of Object.entries(x)) if (v && typeof v === "object") collect(v, k);
  })(root, "");
  return rules;
};
const modelRules = rulesIn(parsed), classRules = new Map();
const ruleOf = (name, def) => {
  if (!classRules.has(def)) classRules.set(def, rulesIn(def));
  return classRules.get(def).get(name) || modelRules.get(name);
};
/* what the model does when the rule is broken (GENERATION-METAMODEL.md, Check): a precondition and a
   field constraint are rejected, an invariant follows its declared strategy, nothing enforces an
   agreement, a derivation or a note */
const ENFORCEMENTS = ["rejection", "compensation", "alert"];
const enforcementOf = rule => !rule ? undefined
  : rule.kind === "precondition" || rule.kind === "constraint" ? "rejection"
  : rule.kind === "invariant" && ENFORCEMENTS.includes(rule.enforcement) ? rule.enforcement : undefined;

/* ============ local times → instants ============ */

const TZ = story.timeZone || "Europe/Paris";
const zoneOffset = (utcMs, tz) => {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(new Date(utcMs));
  const get = t => Number(parts.find(p => p.type === t).value);
  return Math.round((Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - utcMs) / 60000);
};
/* "2025-11-18T10:12" → "2025-11-18T10:12:00+01:00" (the offset of TZ at that wall-clock time) */
const instant = text => {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(String(text));
  if (!m || m[4]) return text;
  const wall = `${m[1]}:${m[2] || "00"}${m[3] || ""}`;
  if (TZ === "UTC") return wall + "Z";
  const guess = Date.parse(wall + "Z");
  const off = zoneOffset(guess - zoneOffset(guess, TZ) * 60000, TZ);
  const a = Math.abs(off);
  return `${wall}${off < 0 ? "-" : "+"}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
};

const LOCALE = story.locale || "fr";

/* ============ instances ============ */

const insts = new Map();   // key → { key, a, cls, parts }
for (const a of story.instances || []) {
  if (insts.has(a.key)) fail(`duplicate instance key "${a.key}"`);
  if (!model.contexts.has(a.context)) { fail(`${a.key}: unknown context ${a.context}`); continue; }
  const cls = model.classes.get(`${a.context}/${a.of}`);
  if (!cls) { fail(`${a.key}: no class ${a.of} in context ${a.context}`); continue; }
  if (cls.kind === "enum" || cls.kind === "value") { fail(`${a.key}: ${a.of} is a ${cls.kind}, not an entity`); continue; }
  insts.set(a.key, { key: a.key, a, cls, parts: [] });
}
for (const inst of insts.values()) {
  if (isNil(inst.a.owner)) continue;
  const owner = insts.get(inst.a.owner);
  if (!owner) { fail(`${inst.key}: owner "${inst.a.owner}" is not an instance of the story`); continue; }
  inst.owner = owner;
  owner.parts.push(inst);
}
const refOf = inst => {
  const r = { $ref: inst.a.of, id: inst.a.id };
  if (model.ambiguous(inst.a.of)) r.$context = inst.a.context;
  return r;
};
const keyOf = inst => `${inst.a.of}:${inst.a.id}`;

/* ---- one story value → its generation value; display texts go to `text` by slot path ---- */

const defaultOf = field => {
  const m = (field.constraints || []).map(c => /^default\((.*)\)$/.exec(c)).find(Boolean);
  if (!m) return undefined;
  const d = m[1].trim();
  return d === "true" ? true : d === "false" ? false : /^-?\d+(\.\d+)?$/.test(d) ? Number(d) : d.replace(/^"(.*)"$/, "$1");
};

function single(where, typeName, v, context, p, text) {
  if (isObj(v) && "ref" in v) {
    const target = insts.get(v.ref);
    if (!target) { fail(`${where}: reference to unknown instance "${v.ref}"`); return null; }
    if (typeName !== "uuid") fail(`${where}: { ref } is for a uuid field, not ${typeName}`);
    return String(target.a.id);
  }
  if (isObj(v) && "raw" in v) {
    if (v.text) text[p] = v.text;
    return single(where, typeName, v.raw, context, p, text);
  }
  if (typeName === "datetime" && typeof v === "string") return instant(v);
  if (model.isPrimitive(typeName)) return v;
  const cls = model.resolve(typeName, context);
  if (cls && cls.kind === "value" && isObj(v)) {
    if (v.$text) text[p] = v.$text;
    const out = {};
    for (const f of cls.def.fields || []) out[f.name] = valueOf(`${where}.${f.name}`, f, v[f.name], cls.context, `${p}.${f.name}`, text);
    for (const k of Object.keys(v)) if (k !== "$text" && !(k in out)) out[k] = v[k];   // the converter names it
    return out;
  }
  return v;
}

/* a field (or value member) value; absent → the model's default, else null */
function valueOf(where, field, v, context, p, text) {
  if (isNil(v)) {
    const d = defaultOf(field);
    return d === undefined ? null : valueOf(where, field, d, context, p, text);
  }
  const t = model.typeOf(field.type);
  if (t.coll) return Array.isArray(v) ? v.map((x, i) => single(`${where}[${i + 1}]`, t.name, x, context, `${p}[${i + 1}]`, text)) : v;
  return single(where, t.name, v, context, p, text);
}

function individualOf(inst) {
  const { a, cls } = inst;
  const def = cls.def, ghost = !!a.ghost;
  const text = {}, counts = {};
  const ind = { $entity: a.of, $id: a.id, $context: a.context, $label: a.label };
  if (ghost) ind.$partial = true;
  if (ghost && a.ghostTitle) ind.$description = a.ghostTitle;

  const values = a.values || {};
  const fieldNames = new Set((def.fields || []).map(f => f.name));
  for (const k of Object.keys(values)) if (!fieldNames.has(k)) fail(`${a.key}: ${def.name} has no field "${k}"`);
  for (const f of def.fields || []) {
    if (ghost && isNil(values[f.name])) continue;      // a ghost carries only what the story says
    ind[f.name] = valueOf(`${a.key}.${f.name}`, f, values[f.name], cls.context, f.name, text);
  }

  const refs = a.refs || {};
  const refNames = new Set((def.references || []).map(r => r.name));
  for (const k of Object.keys(refs)) if (!refNames.has(k)) fail(`${a.key}: ${def.name} declares no reference "${k}"`);
  for (const r of def.references || []) {
    const given = refs[r.name];
    const keys = isNil(given) ? [] : Array.isArray(given) ? given : [given];
    if (ghost && !keys.length) continue;
    const targets = keys.map(k => insts.get(k) || (fail(`${a.key}.${r.name}: unknown instance "${k}"`), null)).filter(Boolean);
    const many = !/\.\.1$/.test(String(r.cardinality));
    ind[r.name] = many ? targets.map(refOf) : targets.length > 1 ? targets.map(refOf) : targets.length ? refOf(targets[0]) : null;
  }

  const named = new Map();   // child class → { collection, count }
  for (const [collection, spec] of Object.entries(a.owns || {})) {
    const [child, count] = Array.isArray(spec) ? spec : [spec, undefined];
    if (!(def.entities || []).includes(child)) fail(`${a.key}.${collection}: ${def.name} does not own ${child}`);
    named.set(child, { collection, count });
  }
  for (const p of inst.parts) if (!named.has(p.cls.def.name)) fail(`${p.key}: ${def.name} names no collection of ${p.cls.def.name} in \`owns\``);
  for (const child of def.entities || []) {
    const n = named.get(child);
    if (!n) { if (!ghost) fail(`${a.key}: name the collection of owned ${child} in \`owns\``); continue; }
    const parts = inst.parts.filter(p => p.cls.def.name === child);
    const count = isNil(n.count) ? parts.length : n.count;
    if (count < parts.length) fail(`${a.key}.${n.collection}: count ${count} < ${parts.length} written`);
    ind[n.collection] = parts.map(individualOf);
    if (count !== parts.length) counts[n.collection] = count;
  }

  if (Object.keys(text).length) ind.$text = text;
  if (Object.keys(counts).length) ind.$count = counts;
  return ind;
}
const individuals = [...insts.values()].filter(i => !i.owner).map(individualOf);

/* ---- histories → log steps, in time order (a tie keeps the story's order) ---- */
const steps = [];
for (const inst of insts.values()) {
  const { a, cls } = inst;
  if (!a.history) continue;
  const sm = (cls.def.stateMachines || [])[0];
  if (!sm) { fail(`${a.key}: ${cls.def.name} has no state machine to walk`); continue; }
  let from = "[*]", last = -Infinity;
  for (const h of a.history) {
    const hits = (sm.transitions || []).filter(t => t.from === from && t.to === h.to && (!h.on || t.on === h.on));
    if (!hits.length) { fail(`${a.key}: ${sm.name} has no transition ${from} → ${h.to}${h.on ? ` on "${h.on}"` : ""}`); from = h.to; continue; }
    const label = h.on || hits[0].on;
    const op = (cls.def.operations || []).find(x => x.name === label);
    /* an operation no command triggers (`publier`, called from another operation or a service)
       leaves the step without `command`: the format names a command, and the operation's label
       comes back from the machine's transition */
    const command = op && (op.on || (op.trigger && op.trigger.command));
    const at = instant(h.at), ms = Date.parse(at);
    if (!Number.isFinite(ms)) fail(`${a.key}: history instant ${JSON.stringify(h.at)} is not a date-time`);
    if (ms < last) fail(`${a.key}: the history goes back in time at ${h.at}`);
    last = ms;
    steps.push({ inst, sm, from, to: h.to, label, command, at, ms, order: steps.length });
    from = h.to;
  }
}
steps.sort((x, y) => x.ms - y.ms || x.order - y.order);
const log = steps.map((s, i) => {
  const step = { step: i + 1, at: s.at, kind: "command", outcome: "accepted", about: refOf(s.inst), operation: s.label };
  if (s.command) step.command = { name: s.command };
  step.transition = { machine: s.sm.name, from: s.from, to: s.to };
  if (s.from === "[*]") step.created = [refOf(s.inst)];
  step.exact = false;
  return step;
});

/* ---- checks ---- */
const checks = [];
for (const inst of insts.values()) for (const c of inst.a.checks || []) {
  const m = /^\s*([A-Za-z_]\w*)\s*:/.exec(c.detail || "");
  const rule = m ? ruleOf(m[1], inst.cls.def) : undefined;
  const check = { about: refOf(inst) };
  /* the slot the rule is about: the statement outlives an edit that leaves that slot alone
     (GENERATION-METAMODEL.md, "What an edit leaves behind", Checks) */
  if (c.path) check.path = c.path;
  Object.assign(check, { label: c.label, holds: !!c.holds });
  if (c.detail) check.detail = c.detail;
  check.source = rule ? { kind: rule.kind, name: m[1] } : { kind: "note" };
  const enforcement = enforcementOf(rule);
  if (enforcement) check.enforcement = enforcement;
  checks.push(check);
}

/* ---- same values ---- */
const sameValues = [];
for (const sv of story.sameValues || []) {
  const from = insts.get(sv.from), to = insts.get(sv.to);
  if (!from || !to) { fail(`sameValues: unknown instance "${!from ? sv.from : sv.to}"`); continue; }
  const out = { from: refOf(from), to: refOf(to), pairs: sv.pairs || [] };
  if (sv.label) out.label = sv.label;
  sameValues.push(out);
}

/* ---- view ---- */
const view = { locale: LOCALE };
for (const k of ["layout", "contextLayout", "boundaryLayout", "contextLevel", "contextFoldedWidth"]) if (!isNil(story[k])) view[k] = story[k];
view.contexts = (story.contexts || []).map(c => {
  const out = { context: c.context, name: c.name };
  for (const k of ["subtitle", "level", "layout", "foldedWidth"]) if (!isNil(c[k])) out[k] = c[k];
  return out;
});
const byKey = (pick, name) => {
  const o = {};
  for (const inst of insts.values()) { const v = pick(inst); if (!isNil(v)) o[name ? name(inst) : keyOf(inst)] = v; }
  return Object.keys(o).length ? o : undefined;
};
const extras = {
  hide: byKey(i => i.a.hide),
  levels: byKey(i => i.a.level, i => "boundary:" + keyOf(i)),
  explode: byKey(i => i.a.explode),
  boundaryLayouts: byKey(i => i.a.layout),
};
for (const [k, v] of Object.entries(extras)) if (v) view[k] = v;

if (errors.length) {
  console.error(`${errors.length} error(s) in ${path.relative(process.cwd(), storyFile)}:\n` + errors.map(e => "  - " + e).join("\n"));
  process.exit(1);
}

/* ============ the generation ============ */

const recipe = { tool: TOOL, version: TOOL_VERSION, scenario: { file: rel(genFile, storyFile), sha256: sha256(storyFile) }, asOf: instant(`${story.today}T00:00:00`) };
const modelRef = { id: story.org || path.basename(domainFile).replace(/\.domain$/, ""), file: rel(genFile, domainFile), sha256: sha256(domainFile), digest: modelDigest(parsed) };
if (parsed.parser) modelRef.parser = { name: parsed.parser.name, version: parsed.parser.version };
let createdAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
try {
  const prev = JSON.parse(fs.readFileSync(genFile, "utf8"));
  if (prev.model && prev.model.sha256 === modelRef.sha256 && prev.model.digest === modelRef.digest && prev.recipe && prev.recipe.version === TOOL_VERSION
    && prev.recipe.scenario && prev.recipe.scenario.sha256 === recipe.scenario.sha256 && prev.createdAt) createdAt = prev.createdAt;
} catch (e) { /* first build */ }

const generation = { $schema: "https://specy.ai/schemas/generation/1.json", name: story.lens };
if (story.name) generation.title = story.name;
if (story.description) generation.description = story.description;
Object.assign(generation, { kind: "story", synthetic: true, createdAt, createdBy: "scripts/build-instance-story.mjs", model: modelRef, recipe,
  individuals, log, checks, sameValues, view });

/* the schema, when the metamodels checkout has its validator installed */
const ajvFile = path.join(LANGIUM, "node_modules", "ajv", "dist", "2020.js");
if (fs.existsSync(ajvFile) && fs.existsSync(SCHEMA)) {
  const Ajv2020 = require(ajvFile).default;
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
  /* the schema uses format "date-time", which strict Ajv does not know: RFC 3339, an offset required
     (the same rule as the metamodels format kit, so `specy validate` agrees) */
  ajv.addFormat("date-time", { validate: s => typeof s === "string" && /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/.test(s) && !Number.isNaN(Date.parse(s)) });
  const validate = ajv.compile(JSON.parse(fs.readFileSync(SCHEMA, "utf8")));
  if (!validate(generation)) {
    console.error(`the generation is not valid against ${path.relative(process.cwd(), SCHEMA)}:\n` + validate.errors.slice(0, 20).map(e => `  - ${e.instancePath || "/"} ${e.message}`).join("\n"));
    process.exit(1);
  }
}

/* ============ the diagram ============ */

let file;
try {
  ({ file } = G.generationDiagram(generation, parsed, { strict: true }));
} catch (e) {
  console.error(`${path.relative(process.cwd(), storyFile)} does not fit ${path.relative(process.cwd(), domainFile)}: ${e.message}`);
  process.exit(1);
}

fs.writeFileSync(genFile, JSON.stringify(generation, null, 2) + "\n");
fs.writeFileSync(outFile, JSON.stringify(file, null, 2) + "\n");
const relations = file.model.relations;
const count = t => relations.filter(r => r.type === t).length;
const ghosts = file.diagram.nodes.filter(n => n.type === "ghost-card").length;
console.log(`${path.relative(process.cwd(), genFile)}: ${insts.size} individuals, ${log.length} steps, ${checks.length} checks, ${sameValues.length} same values`);
console.log(`${path.relative(process.cwd(), outFile)}: ${file.model.elements.length} instances (${ghosts} ghosts) in ${(story.contexts || []).length} contexts, `
  + `${count("owns")} owns, ${count("references")} references, ${count("value-of")} value-of, ${count("same-value")} same-value, ${file.diagram.nodes.length} nodes`);

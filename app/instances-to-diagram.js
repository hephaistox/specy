/* Specy Navigator → Specy Diagram Engine: synthy dataset → object diagram.
   Pure functions (no DOM, no React, no synthy import) turning a synthy
   `Dataset` plus the parsed `DomainModel` JSON (what `specy-domain parse`
   emits; in the app `S.domains[orgId].model`) into a DiagramFile of metamodel
   "domain-instance", per the normative contract
   diagram-engine/docs/DERIVED-DIAGRAMS.md §9 (and §2, §3, §7 for the shared
   conventions). This file is the model half: the renderer lives in the engine.

   API (global `SpecyInstanceDiagrams`; `module.exports` under Node):

     instanceDiagram(dataset, domain, options) → DiagramFile
       dataset  synthy Dataset { tables: [{ name, entity?, columns, rows }], manifest, facts, plan, warnings }
       domain   the parsed DomainModel JSON
       options  {
         root: "Order",            entity / aggregate / read-only entity name (required; unknown → Error)
         ids?: string[],           identity values of the root rows to draw (numbers accepted)
         count?: number,           default 1, capped at 12; ignored when ids are given
         depth?: number,           reference hops drawn as full cards (default 1): every `owns` or
                                   `references` hop counts, so with depth 1 the Order's Customer and
                                   Payment are cards and the Product an OrderLine points at is a ghost
         explodeValues?: boolean,  default false: value types stay inline rows; true: a value-instance
                                   card + `value-of` edge per value slot with ≥ 2 members (EmailAddress-like
                                   single-member values stay inline)
         history?: boolean,        default true — synthy_transitions walk of the class's machine
         checks?: boolean,         default true — rollup / product_equality / equality_via_parent facts
                                   evaluated on the drawn rows (+ `same-value` edges)
         lens?: string,            lens slug; default "<root lower>-<first id's first 8 chars>",
                                   or "<root lower>-x<N>" for several roots
         classModelId?: string,    default "<org>.<context>.<module>" of the root's module (dotted,
                                   segments present only), else the module name
         classRefs?: { [entityName]: { modelId, elementId } },  copied onto data.classRef of every
                                   card (element and node) of that class
         kinds?: object            KINDS table (colours / labels); default: the global KINDS when
                                   app.js is loaded, else KINDS_FALLBACK (same table as domain-to-diagram.js)
       }
     roots(dataset, domain) → [{ entity, table, kind, count, hasMachine }]
       entity-like tables only (no value-type tables, no synthy_* logs), in dataset.plan order
     instancesOf(dataset, domain, entity, { limit = 50, query } = {}) → [{ id, label, state }]
       query: case-insensitive substring match on id or label
     labelOf(row, table, domain) → string
       the first non-empty string field named name | title | label | reference | number | code | email
       (in that order; a nested value member such as email.value counts), else "<entity lower> #<id8>"
     KINDS_FALLBACK

   Reading the dataset. Columns are mapped by `Column.role` / `path` / `target`,
   never by name guessing, with one documented exception: a uuid field named
   `<entity>Id` / `<entity>_id` (OrderLine.productId) whose value is the identity
   of a row of that entity's table is drawn as a reference, as the §9 example
   does for Product. Rows are un-flattened by `path`: a value type becomes one
   `value` slot with `members` (nested up to synthy's flattening depth, 4); an
   optional value whose members are all null is one `null` slot. Dates are UTC.

   Shapes (§9). Ids: `<Entity>:<identity>` for entity instances,
   `<Value>:<owner id>#<position>` for owned collection elements,
   `<Value>:<owner id>.<slot>` for exploded values, `boundary:<root id>` and
   `ghost:<id>` for the group and ghost nodes; model id
   `<classModelId>.instances.<lens>`, diagram id `<model id>#objects`. The
   layout hint is dagre LR with groupHeader 44, groupPadding 14 and
   `handles: "auto"` (edges attach to the facing sides; no handles are
   emitted). Groups precede their members; no node carries a position. A
   `same-value` relation between two instances already joined by a
   `references` (or `owns`) relation runs in that relation's direction
   (Payment → Order, like Payment's `order` reference), otherwise from the row
   holding the fk to its parent; its relation label is the equation
   (`totalAmount = amount`), its edge label `same <ValueType>` when both sides
   are members of one value type.

   Lens rules (§9). Roots are drawn at depth 0; owned parts (rows of a
   value-type table — or of a declared child entity of the aggregate — holding
   a fk to the root) are always drawn in full inside the root's
   `aggregate-boundary`, transitively; a root with no owned part has no group.
   Outgoing references past `depth` are `ghost-card`s with no edges of their
   own; incoming references (declared fk columns of entity tables pointing at a
   drawn card) are drawn as full cards up to `depth` and not drawn beyond it
   (there is no slot to anchor a ghost to), at most 12 per card and fk column.
   Owned collections of a non-root card show their count only. Ghost instances
   are model elements too (slots included, targets dropped), so every modelRef
   resolves inside the file. Exploded value instances of a boundary member join
   the boundary.

   Formatting. datetime "YYYY-MM-DD HH:mm" (history keeps the seconds), date
   "YYYY-MM-DD", decimals with thin-space thousands separators and 2 decimals
   ("1 380.46"), ints plain, booleans true/false, enums as stored, json compact,
   null → "—" with valueKind "null". A value with members amount + currency
   reads "1 380.46 EUR"; otherwise its member values joined by ", " and the
   members listed in the row title. Member values stay plain ("1380.46").
   Checks compare numbers with a 1e-6 tolerance or equal after rounding to the
   fact's `decimals`, like synthy's verifier. */

"use strict";

const SpecyInstanceDiagrams = (() => {

  /* ---- Kind registry fallback — a copy of KINDS in app.js / domain-to-diagram.js
     (checked for drift by scripts/check-instance-export.mjs) ---- */
  const KINDS_FALLBACK = {
    "module":                 { label: "M",  title: "Module",                 color: "#172741" },
    "entity":                 { label: "E",  title: "Entity",                 color: "#F65E5E" },
    "readonly-entity":        { label: "E",  title: "Read-only Entity",       color: "#b7a480" },
    "aggregate":              { label: "A",  title: "Aggregate",              color: "#172741" },
    "value":                  { label: "V",  title: "Value Type",             color: "#8d7e63" },
    "enum":                   { label: "En", title: "Enum (Referential)",     color: "#b7a480" },
    "command":                { label: "C",  title: "Command",                color: "#F65E5E" },
    "query":                  { label: "Q",  title: "Query",                  color: "#1e416e" },
    "event":                  { label: "Ev", title: "Event",                  color: "#8d7e63" },
    "reaction":               { label: "Rx", title: "Reaction",               color: "#bf3d5e" },
    "domain-service":         { label: "S",  title: "Domain Service",         color: "#1e416e" },
    "application-service":    { label: "As", title: "Application Service",    color: "#2a5a98" },
    "infrastructure-service": { label: "Is", title: "Infrastructure Service", color: "#4b5d6c" },
    "repository":             { label: "R",  title: "Repository",             color: "#3573c3" },
    "interface":              { label: "I",  title: "Interface",              color: "#3b5468" },
    "invariant":              { label: "P",  title: "Invariant",              color: "#a13e3e" },
    "agreement":              { label: "Ag", title: "Agreement",              color: "#762d2d" },
    "reconciliation":         { label: "Rc", title: "Reconciliation",         color: "#625845" },
  };
  const KIND_SHORT = { "readonly-entity": "Read-only" };

  /* §9 layout hint; `handles: "auto"` lets the engine attach every edge to the
     facing sides, so edges inside a boundary do not run behind the cards and
     the aggregated edges of a folded boundary can attach */
  const LAYOUT = { engine: "dagre", rankdir: "LR", nodesep: 26, ranksep: 90, groupHeader: 44, groupPadding: 14, handles: "auto" };
  const MAX_SLOTS = 14, MAX_HISTORY = 8, MAX_ROOTS = 12, MAX_INCOMING = 12, MAX_SUM_TERMS = 6, VALUE_DEPTH = 4;
  const LABEL_WORDS = ["name", "title", "label", "reference", "number", "code", "email"];
  const LOG_PREFIX = "synthy_";
  const TRANSITIONS = "synthy_transitions";
  const ENTITY_KINDS = new Set(["entity", "readonly-entity", "aggregate"]);
  const THIN = " ";

  /* ============ small helpers ============ */

  const isNil = v => v === null || v === undefined;
  const lowerFirst = s => (s ? s[0].toLowerCase() + s.slice(1) : s);
  const upperFirst = s => (s ? s[0].toUpperCase() + s.slice(1) : s);
  /* "OrderLine" → "order line" */
  const words = s => String(s || "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  const idText = id => String(isNil(id) ? "" : id);
  const idPrefix = id => idText(id).slice(0, 8);
  const dotted = s => String(s == null ? "" : s).trim().replace(/[:/]+/g, ".");
  const slug = s => dotted(s).replace(/\s+/g, "-").replace(/[^\w.\-]+/g, "-");
  const pad2 = n => String(n).padStart(2, "0");
  const plural = (n, name) => {
    if (n !== 1 || !/s$/i.test(name)) return `${n} ${name}`;
    if (/ies$/i.test(name)) return `${n} ${name.slice(0, -3)}y`;
    if (/(ses|xes|zes|ches|shes)$/i.test(name)) return `${n} ${name.slice(0, -2)}`;
    return `${n} ${name.slice(0, -1)}`;
  };

  function capRows(rows, max) {
    if (rows.length <= max) return rows;
    const kept = rows.slice(0, max - 1);
    kept.push({ left: `+ ${rows.length - (max - 1)} more…`, cls: "more" });
    return kept;
  }

  function parseCardinality(raw) {
    const text = String(raw == null ? "1..1" : raw).trim();
    const m = /^(\d+|N|\*)\.\.(\d+|N|\*)$/i.exec(text);
    if (!m) return { min: 1, max: 1, single: true };
    const num = s => (/^\d+$/.test(s) ? Number(s) : Infinity);
    return { min: Number.isFinite(num(m[1])) ? num(m[1]) : 0, max: num(m[2]), single: num(m[2]) === 1 };
  }

  /* ---- formatting ---- */

  /* cross-realm safe (rows made by synthy's bundle, converter run in a vm context) */
  const isDate = v => v instanceof Date || Object.prototype.toString.call(v) === "[object Date]";
  const toDate = v => {
    if (isDate(v)) return isNaN(v.getTime()) ? null : v;
    if (typeof v === "string" || typeof v === "number") {
      const s = typeof v === "string" && /^\d{4}-\d{2}-\d{2}( |T)\d{2}:\d{2}/.test(v) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(v)
        ? v.replace(" ", "T") + "Z" : v;
      const d = new Date(s);
      return isNaN(d.getTime()) ? null : d;
    }
    return null;
  };
  const fmtDate = d => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
  const fmtDateTime = (d, seconds) =>
    `${fmtDate(d)} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}` + (seconds ? `:${pad2(d.getUTCSeconds())}` : "");

  /* plain number text, as synthy's formatCell: no separators, up to 6 decimals */
  const plainNum = v => (typeof v === "number" ? String(Number(v.toFixed(6))) : String(v));
  /* display text: thin-space thousands separators; decimals with 2 decimals, ints plain */
  function displayNum(v, isInt) {
    const n = typeof v === "number" ? v : Number(v);
    if (!Number.isFinite(n)) return String(v);
    if (isInt) return String(Math.trunc(n));
    const [int, frac] = Math.abs(n).toFixed(2).split(".");
    const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, THIN);
    return (n < 0 ? "-" : "") + grouped + "." + frac;
  }
  const fmtFixed = (v, decimals) => (typeof v === "number" ? v.toFixed(decimals == null ? 2 : decimals) : String(v));

  /* text of one scalar cell for a column type; display=true → human form */
  function cellText(v, type, display) {
    if (isNil(v)) return null;
    switch (type) {
      case "date": { const d = toDate(v); return d ? fmtDate(d) : String(v); }
      case "datetime": { const d = toDate(v); return d ? fmtDateTime(d, false) : String(v); }
      case "boolean": return v ? "true" : "false";
      case "int": return display ? displayNum(v, true) : String(Math.trunc(Number(v)));
      case "decimal": return display ? displayNum(v, false) : plainNum(v);
      case "json": return typeof v === "string" ? v : JSON.stringify(v);
      default: return String(v);
    }
  }

  /* the §9 valueKind of a scalar column */
  function scalarKind(colType, fieldType, dom) {
    if (fieldType && dom.kindOf(fieldType) === "enum") return "enum";
    switch (colType) {
      case "int": case "decimal": return "num";
      case "boolean": return "bool";
      case "date": case "datetime": return "date";
      default: return "str";
    }
  }
  const PRIMITIVE_COL = { int: "int", long: "int", decimal: "decimal", double: "decimal", float: "decimal", number: "decimal",
    boolean: "boolean", uuid: "uuid", date: "date", datetime: "datetime" };

  /* ============ domain index ============ */

  /* every construct by name, across every definition group at every nesting
     level, with where it lives (org / context / module) */
  function indexDomain(domain) {
    const byName = new Map();
    const visit = (groups, where) => {
      if (!groups || typeof groups !== "object") return;
      for (const list of Object.values(groups)) {
        if (!Array.isArray(list)) continue;
        for (const c of list) {
          if (!c || typeof c.name !== "string" || byName.has(c.name)) continue;
          const kind = c.kind === "read-only-entity" ? "readonly-entity" : String(c.kind || "");
          byName.set(c.name, Object.assign({ c, kind }, where));
        }
      }
    };
    const visitModule = (m, where) => visit(m && m.definitions, Object.assign({}, where, { module: m && m.name }));
    const visitContext = (ctx, where) => {
      const w = Object.assign({}, where, { context: ctx && ctx.name });
      visit(ctx && ctx.definitions, w);
      for (const m of (ctx && ctx.modules) || []) visitModule(m, w);
    };
    const d = domain || {};
    for (const org of d.organizations || []) for (const ctx of org.contexts || []) visitContext(ctx, { org: org.name });
    for (const ctx of d.contexts || []) visitContext(ctx, {});
    for (const m of d.modules || []) visitModule(m, {});
    visit(d.definitions, {});

    const kindOf = name => { const h = byName.get(name); return h ? h.kind : undefined; };
    const typeOf = raw => {
      const text = String(raw == null ? "" : raw).trim();
      const coll = /^(list|set)<(.+)>$/.exec(text);
      if (coll) return { kind: "collection", name: text, element: typeOf(coll[2]) };
      if (/^map<.+>$/.test(text)) return { kind: "map", name: text };
      if (PRIMITIVE_COL[text] || ["string", "text", "time", "duration"].includes(text)) return { kind: "primitive", name: text, col: PRIMITIVE_COL[text] || "string" };
      const k = kindOf(text);
      if (k === "enum") return { kind: "enum", name: text };
      if (k === "value") return { kind: "value", name: text };
      if (ENTITY_KINDS.has(k)) return { kind: "entity", name: text };
      return { kind: "unknown", name: text, col: "string" };
    };
    const get = name => byName.get(name);
    const isEntityKind = name => ENTITY_KINDS.has(kindOf(name));
    /* "<org>.<context>.<module>", segments present only */
    const classModelIdOf = name => {
      const h = byName.get(name);
      const segs = h ? [h.org, h.context, h.module].filter(Boolean) : [];
      return segs.length ? segs.map(dotted).join(".") : "domain";
    };
    /* the enum field a machine drives: an enum whose members cover every state (as synthy) */
    const stateFieldOf = (c, sm) => {
      const states = (sm.states || []).map(s => s.name);
      for (const t of sm.transitions || []) for (const s of [t.from, t.to]) if (s && s !== "[*]" && !states.includes(s)) states.push(s);
      for (const f of c.fields || []) {
        const t = typeOf(f.type);
        if (t.kind !== "enum") continue;
        const members = ((byName.get(t.name).c.values) || []).map(v => v.name);
        const lower = new Set(members.map(m => m.toLowerCase()));
        if (states.every(s => members.includes(s) || lower.has(s.toLowerCase()))) return f.name;
      }
      return undefined;
    };
    /* the member a value is "named" by, in LABEL_WORDS order, else undefined */
    return { byName, get, kindOf, typeOf, isEntityKind, classModelIdOf, stateFieldOf };
  }

  /* ============ dataset index ============ */

  function indexDataset(dataset, dom) {
    const tables = new Map(), byEntity = new Map();
    for (const t of (dataset && dataset.tables) || []) {
      if (!t || !t.name) continue;
      tables.set(t.name, t);
      if (t.entity && !byEntity.has(t.entity)) byEntity.set(t.entity, t);
    }
    const idColOf = t => (t.columns || []).find(c => c.role === "identity") ||
      (dom.get(t.entity || "") && dom.get(t.entity).c.identity ? (t.columns || []).find(c => c.name === dom.get(t.entity).c.identity.name) : undefined);
    const colByName = (t, name) => (t.columns || []).find(c => c.name === name);
    const colByPath = (t, path) => {
      const key = path.join("\u0000");
      return (t.columns || []).find(c => (c.path || [c.name]).join("\u0000") === key);
    };
    const stateColOf = t => {
      const byRole = (t.columns || []).find(c => c.role === "state");
      if (byRole) return byRole;
      const h = dom.get(t.entity || "");
      const sm = h && (h.c.stateMachines || [])[0];
      const f = sm && dom.stateFieldOf(h.c, sm);
      return f ? colByPath(t, [f]) : undefined;
    };
    const rowCache = new Map();
    const rowsById = t => {
      if (rowCache.has(t.name)) return rowCache.get(t.name);
      const idc = idColOf(t), m = new Map();
      if (idc) for (const r of t.rows || []) m.set(idText(r[idc.name]), r);
      rowCache.set(t.name, m);
      return m;
    };
    const fkCache = new Map();
    const rowsByFk = (t, colName) => {
      const key = t.name + "\u0000" + colName;
      if (fkCache.has(key)) return fkCache.get(key);
      const m = new Map();
      const hasPos = !!colByName(t, "position");
      for (const r of t.rows || []) {
        const v = r[colName];
        if (isNil(v)) continue;
        const k = idText(v);
        if (!m.has(k)) m.set(k, []);
        m.get(k).push(r);
      }
      if (hasPos) for (const list of m.values()) list.sort((a, b) => Number(a.position) - Number(b.position));
      fkCache.set(key, m);
      return m;
    };
    let transCache = null;
    const transitionsOf = (entity, id) => {
      if (!transCache) {
        transCache = new Map();
        const t = tables.get(TRANSITIONS);
        for (const r of (t && t.rows) || []) {
          const k = r.entity + "\u0000" + idText(r.entity_id);
          if (!transCache.has(k)) transCache.set(k, []);
          transCache.get(k).push(r);
        }
        for (const list of transCache.values())
          list.sort((a, b) => { const x = toDate(a.at), y = toDate(b.at); return (x ? x.getTime() : 0) - (y ? y.getTime() : 0); });
      }
      return transCache.get(entity + "\u0000" + idText(id)) || [];
    };
    const facts = (dataset && dataset.facts) || [];
    const isLog = t => String(t.name).startsWith(LOG_PREFIX) && !t.entity;
    /* entity-like tables (no value tables, no logs), plan order first */
    const entityTables = () => {
      const seen = new Set(), out = [];
      const push = t => { if (t && !seen.has(t.name) && t.entity && dom.isEntityKind(t.entity) && !isLog(t)) { seen.add(t.name); out.push(t); } };
      const order = (dataset && dataset.plan && dataset.plan.order) || [];
      for (const name of order) push(byEntity.get(name));
      for (const t of tables.values()) push(t);
      return out;
    };
    return { tables, byEntity, idColOf, colByName, colByPath, stateColOf, rowsById, rowsByFk, transitionsOf, facts, isLog, entityTables };
  }

  /* ============ labels ============ */

  function labelOfIndexed(row, table, dom, ds) {
    const cols = (table.columns || []).filter(c => c.type === "string");
    const text = c => { const v = row[c.name]; return typeof v === "string" && v.trim() ? v.trim() : null; };
    for (const w of LABEL_WORDS) {
      /* a top-level field named w, or a member of a value slot named w (email.value) */
      const hit = cols.find(c => (c.path || [c.name]).some(s => String(s).toLowerCase() === w) && text(c));
      if (hit) return text(hit);
    }
    const idc = ds.idColOf(table);
    const name = table.entity || table.name;
    return idc && !isNil(row[idc.name]) ? `${words(name)} #${idPrefix(row[idc.name])}` : words(name);
  }

  /* ============ the lens ============ */

  function instanceDiagram(dataset, domain, options) {
    const o = options || {};
    if (!o.root) throw new Error("instanceDiagram: options.root (an entity name) is required");
    const dom = indexDomain(domain);
    const ds = indexDataset(dataset, dom);
    const kinds = o.kinds || (typeof KINDS !== "undefined" && KINDS) || KINDS_FALLBACK;
    const kindInfo = kind => kinds[kind] || kinds.entity || KINDS_FALLBACK.entity;

    const rootTable = ds.byEntity.get(o.root);
    const rootHit = dom.get(o.root);
    if (!rootTable || !rootHit || !dom.isEntityKind(o.root)) {
      const known = ds.entityTables().map(t => t.entity).join(", ") || "none";
      throw new Error(`instanceDiagram: unknown root "${o.root}" — no entity table in the dataset (known roots: ${known})`);
    }
    const depth = Number.isFinite(o.depth) ? Math.max(0, Math.floor(o.depth)) : 1;
    const explode = !!o.explodeValues;
    const withHistory = o.history !== false, withChecks = o.checks !== false;
    const classRefs = o.classRefs || {};
    const classModelId = o.classModelId || dom.classModelIdOf(o.root);

    /* ---- root rows ---- */
    const rootIdCol = ds.idColOf(rootTable);
    let rootRows;
    if (Array.isArray(o.ids) && o.ids.length) {
      const byId = ds.rowsById(rootTable);
      rootRows = o.ids.slice(0, MAX_ROOTS).map(id => byId.get(idText(id))).filter(Boolean);
    } else {
      const n = Math.min(MAX_ROOTS, Math.max(1, Number.isFinite(o.count) ? Math.floor(o.count) : 1));
      rootRows = (rootTable.rows || []).slice(0, n);
    }

    /* ---- instance graph ---- */
    const insts = new Map();          // element id → inst
    const queue = [];
    const relations = [], relSeen = new Set();
    const relate = (type, src, tgt, label) => {
      const key = type + "|" + src + "|" + tgt + "|" + label;
      if (relSeen.has(key) || src === tgt) return null;
      relSeen.add(key);
      const r = { id: "r" + relations.length, type, sourceElementId: src, targetElementId: tgt, data: { label } };
      relations.push(r);
      return r;
    };
    /* the structural relation (references / owns) already joining two instances, if any */
    const joining = (a, b) => relations.find(r => (r.type === "references" || r.type === "owns") &&
      ((r.sourceElementId === a && r.targetElementId === b) || (r.sourceElementId === b && r.targetElementId === a)));

    const elementIdOf = (table, row) => {
      const idc = ds.idColOf(table);
      return `${table.entity}:${idc ? idText(row[idc.name]) : (table.rows || []).indexOf(row)}`;
    };
    const makeInst = (table, row, id, d, full, extra) => {
      const hit = dom.get(table.entity);
      const inst = Object.assign({ id, table, row, cls: hit.c, kind: hit.kind, depth: d, full, isRoot: false, owner: null, members: [], slots: null, history: null, checks: [] }, extra || {});
      insts.set(id, inst);
      if (full) queue.push(inst);
      return inst;
    };
    /* reach an instance at depth d: existing one wins (BFS → minimal depth);
       an owned part is always full and may promote a ghost */
    const reach = (table, row, d, opts) => {
      const own = opts && opts.owner;
      const id = own && dom.kindOf(table.entity) === "value"
        ? `${table.entity}:${own.id}#${opts.position}` : elementIdOf(table, row);
      let inst = insts.get(id);
      if (inst) {
        if (own && !inst.full) { inst.full = true; inst.owner = own; queue.push(inst); }
        return inst;
      }
      const full = !!own || d <= depth;
      if (!full && !(opts && opts.ghostOk)) return null;
      inst = makeInst(table, row, id, d, full, own ? { owner: own, position: opts.position, slotName: opts.slotName } : {});
      return inst;
    };

    for (const r of rootRows) {
      const inst = reach(rootTable, r, 0, { ghostOk: true });
      inst.isRoot = true;
    }

    /* ---- slots of one instance ---- */
    const isMoney = members => members.some(m => m.name === "amount") && members.some(m => m.name === "currency");
    const memberText = m => (m.valueKind === "null" ? null : m.value);
    const compactValue = members => {
      const live = members.filter(m => m.valueKind !== "null");
      if (!live.length) return null;
      if (isMoney(members)) {
        const a = members.find(m => m.name === "amount"), c = members.find(m => m.name === "currency");
        const amount = a.valueKind === "null" ? "—" : (typeof a.raw === "number" ? displayNum(a.raw, false) : a.value);
        return c.valueKind === "null" ? amount : `${amount} ${c.value}`;
      }
      return live.map(m => m.display || m.value).join(", ");
    };

    function scalarSlot(inst, name, fieldType, path, nullable) {
      const col = ds.colByPath(inst.table, path);
      const t = dom.typeOf(fieldType);
      const colType = col ? col.type : (t.col || "string");
      const v = col ? inst.row[col.name] : undefined;
      if (isNil(v)) return { name, type: fieldType, valueKind: "null", value: null };
      const kind = scalarKind(colType, fieldType, dom);
      return { name, type: fieldType, valueKind: kind, value: cellText(v, colType, true), raw: v, plain: cellText(v, colType, false) };
    }

    function valueSlot(inst, name, vtName, path, level) {
      const vt = dom.get(vtName);
      const members = [];
      for (const m of (vt && vt.c.fields) || []) {
        const mt = dom.typeOf(m.type);
        const mp = path.concat(m.name);
        if (mt.kind === "value" && level < VALUE_DEPTH) {
          const sub = valueSlot(inst, m.name, m.type, mp, level + 1);
          members.push(sub);
        } else {
          const s = scalarSlot(inst, m.name, m.type, mp);
          const mm = { name: s.name, type: s.type, valueKind: s.valueKind, value: s.valueKind === "null" ? null : s.plain };
          if (s.valueKind !== "null") { mm.display = s.value; mm.raw = s.raw; }
          members.push(mm);
        }
      }
      if (!members.length) return scalarSlot(inst, name, vtName, path);
      const value = compactValue(members);
      if (value === null) return { name, type: vtName, valueKind: "null", value: null };
      /* _raw keeps the display texts for an exploded value card; dropped from the output */
      return { name, type: vtName, valueKind: "value", value, members: members.map(stripMember), _raw: members };
    }
    const stripMember = m => {
      const out = { name: m.name, type: m.type, valueKind: m.valueKind, value: m.value };
      if (m.members) out.members = m.members;
      return out;
    };
    /* the slots of an exploded value card: its members, displayed like any card's values */
    const memberSlots = members => members.map(m => {
      const out = { name: m.name, type: m.type, valueKind: m.valueKind, value: m.valueKind === "null" ? null : (m.display || m.value) };
      if (m.members) out.members = m.members;
      return out;
    });

    /* a reference slot: fk column → target row → (ghost or full) instance */
    function refSlot(inst, name, targetEntity, col) {
      const v = inst.row[col.name];
      if (isNil(v)) return { slot: { name, type: targetEntity, valueKind: "null", value: null } };
      const tt = ds.byEntity.get(targetEntity);
      const trow = tt ? ds.rowsById(tt).get(idText(v)) : undefined;
      if (!trow) return { slot: { name, type: targetEntity, valueKind: "str", value: idText(v) } };
      const target = reach(tt, trow, inst.depth + 1, { ghostOk: true });
      relate("references", inst.id, target.id, name);
      return { slot: { name, type: targetEntity, valueKind: "ref", value: labelOfIndexed(trow, tt, dom, ds), target: target.id }, target };
    }

    /* the tables holding owned parts of a class: value-type rows, or rows of a
       declared child entity, with a fk to the class */
    const ownedTablesOf = cls => {
      const out = [];
      const children = new Set(cls.entities || []);
      for (const t of ds.tables.values()) {
        if (!t.entity || t.entity === cls.name || ds.isLog(t)) continue;
        const k = dom.kindOf(t.entity);
        if (!(k === "value" || children.has(t.entity))) continue;
        const fk = (t.columns || []).find(c => c.role === "fk" && c.target === cls.name);
        if (fk) out.push({ table: t, fk });
      }
      return out;
    };
    const ownedSlotName = (cls, childEntity) => {
      const r = (cls.references || []).find(x => x.target === childEntity && !parseCardinality(x.cardinality).single);
      if (r) return r.name;
      const f = (cls.fields || []).find(x => { const t = dom.typeOf(x.type); return t.kind === "collection" && t.element && t.element.name === childEntity; });
      return f ? f.name : lowerFirst(childEntity) + "s";
    };

    function ownedSlot(inst, name, child, rootId) {
      const rows = ds.rowsByFk(child.table, child.fk.name).get(rootId) || [];
      const slot = { name, type: child.table.entity, valueKind: "owned", value: plural(rows.length, name) };
      const drawn = inst.isRoot || !!inst.owner;      // parts of the aggregate are drawn in full, transitively
      if (drawn && rows.length) {
        slot.targets = [];
        rows.forEach((r, i) => {
          const pos = ds.colByName(child.table, "position") && !isNil(r.position) ? Number(r.position) : i + 1;
          const part = reach(child.table, r, inst.depth + 1, { owner: inst, position: pos, slotName: name });
          slot.targets.push(part.id);
          relate("owns", inst.id, part.id, `${name}[${pos}]`);
          inst.members.push(part);
        });
      }
      return slot;
    }

    function buildSlots(inst) {
      const cls = inst.cls, table = inst.table;
      const slots = [];
      const usedCols = new Set();
      const idc = ds.idColOf(table);
      if (idc) usedCols.add(idc.name);
      const ownerFk = inst.owner
        ? (table.columns || []).find(c => c.role === "fk" && c.target === inst.owner.cls.name && idText(inst.row[c.name]) === idText(inst.owner.row[ds.idColOf(inst.owner.table).name]))
        : null;
      if (ownerFk) usedCols.add(ownerFk.name);
      const posCol = ds.colByName(table, "position");
      if (posCol && posCol.role === "synthetic") usedCols.add(posCol.name);
      const owned = ownedTablesOf(cls);
      const ownedUsed = new Set();
      const myId = idc ? idText(inst.row[idc.name]) : null;

      const fkFor = (name, target) => (table.columns || []).find(c => c.role === "fk" && c.target === target && !usedCols.has(c.name) &&
        (c.name === name + "_id" || c.name === name || (c.path && c.path[0] === name)))
        || (table.columns || []).find(c => c.role === "fk" && c.target === target && !usedCols.has(c.name));

      const pushOwned = (name, childEntity) => {
        const child = owned.find(x => x.table.entity === childEntity && !ownedUsed.has(x.table.name));
        if (!child || myId === null) return false;
        ownedUsed.add(child.table.name);
        slots.push(ownedSlot(inst, name, child, myId));
        return true;
      };

      for (const f of cls.fields || []) {
        const t = dom.typeOf(f.type);
        if (t.kind === "value") { slots.push(valueSlot(inst, f.name, f.type, [f.name], 1)); markPath([f.name]); continue; }
        if (t.kind === "entity") {
          const col = fkFor(f.name, t.name);
          if (col) { usedCols.add(col.name); slots.push(refSlot(inst, f.name, t.name, col).slot); }
          else slots.push({ name: f.name, type: f.type, valueKind: "null", value: null });
          continue;
        }
        if (t.kind === "collection" && t.element && (t.element.kind === "value" || t.element.kind === "entity")) {
          if (!pushOwned(f.name, t.element.name)) slots.push({ name: f.name, type: f.type, valueKind: "owned", value: `0 ${f.name}` });
          continue;
        }
        const col = ds.colByPath(table, [f.name]);
        if (col) usedCols.add(col.name);
        const s = scalarSlot(inst, f.name, f.type, [f.name]);
        /* implicit reference: a uuid field named <entity>Id holding the identity of a row of that entity */
        if (col && col.type === "uuid" && s.valueKind === "str" && col.role !== "identity") {
          const m = /^(.+?)(Id|_id|ID)$/.exec(f.name);
          const cand = m && [upperFirst(m[1]), m[1]].find(n => dom.isEntityKind(n) && ds.byEntity.has(n));
          if (cand) {
            const r = refSlot(inst, f.name, cand, col);
            if (r.slot.valueKind === "ref") { slots.push(r.slot); continue; }
          }
        }
        slots.push(s);
      }
      function markPath(prefix) {
        for (const c of table.columns || []) if (c.path && c.path[0] === prefix[0] && c.path.length > 1) usedCols.add(c.name);
      }
      for (const r of cls.references || []) {
        const card = parseCardinality(r.cardinality);
        if (card.single) {
          const col = fkFor(r.name, r.target);
          if (col) { usedCols.add(col.name); slots.push(refSlot(inst, r.name, r.target, col).slot); }
          else slots.push({ name: r.name, type: r.target, valueKind: "null", value: null });
        } else if (!pushOwned(r.name, r.target)) {
          slots.push({ name: r.name, type: r.target, valueKind: "owned", value: `0 ${r.name}` });
        }
      }
      /* remaining columns: undeclared fks, synthetic state, anything else synthy added */
      for (const c of table.columns || []) {
        if (usedCols.has(c.name)) continue;
        usedCols.add(c.name);
        if (c.role === "fk" && c.target) {
          const name = c.name.replace(/_id$/, "");
          slots.push(refSlot(inst, name, c.target, c).slot);
        } else if (c.role === "state") {
          const sm = (cls.stateMachines || [])[0];
          const v = inst.row[c.name];
          slots.push(isNil(v) ? { name: c.name, type: sm ? sm.name : "state", valueKind: "null", value: null }
            : { name: c.name, type: sm ? sm.name : "state", valueKind: "state", value: String(v) });
        } else if (c.role !== "synthetic") {
          const s = scalarSlot(inst, c.name, c.type, c.path || [c.name]);
          slots.push(s);
        }
      }
      /* owned tables with no declared slot (fk only) */
      for (const child of owned) {
        if (ownedUsed.has(child.table.name) || myId === null) continue;
        ownedUsed.add(child.table.name);
        slots.push(ownedSlot(inst, ownedSlotName(cls, child.table.entity), child, myId));
      }
      return slots.map(s => { const { raw, plain, ...rest } = s; void raw; void plain; return rest; });
    }

    /* incoming references: declared fk columns of entity tables pointing at this card */
    function reachIncoming(inst) {
      if (inst.depth + 1 > depth) return;
      const idc = ds.idColOf(inst.table);
      if (!idc) return;
      const id = idText(inst.row[idc.name]);
      for (const t of ds.entityTables()) {
        for (const c of t.columns || []) {
          if (c.role !== "fk" || c.target !== inst.cls.name) continue;
          const rows = ds.rowsByFk(t, c.name).get(id) || [];
          for (const r of rows.slice(0, MAX_INCOMING)) reach(t, r, inst.depth + 1, { ghostOk: false });
        }
      }
    }

    /* ---- BFS over full instances ---- */
    let qi = 0;
    while (qi < queue.length) {
      const inst = queue[qi++];
      if (inst.slots) continue;
      inst.slots = buildSlots(inst);
      reachIncoming(inst);
    }
    /* ghosts: slots for the model, no edges (relations from ghosts are never created) */
    for (const inst of insts.values()) if (!inst.slots) inst.slots = buildGhostSlots(inst);
    function buildGhostSlots(inst) {
      /* the same un-flattening, but references are named, not followed */
      const slots = [];
      const cls = inst.cls, table = inst.table;
      for (const f of cls.fields || []) {
        const t = dom.typeOf(f.type);
        if (t.kind === "value") slots.push(valueSlot(inst, f.name, f.type, [f.name], 1));
        else if (t.kind === "entity" || t.kind === "collection") continue;
        else { const s = scalarSlot(inst, f.name, f.type, [f.name]); delete s.raw; delete s.plain; slots.push(s); }
      }
      for (const r of cls.references || []) {
        const card = parseCardinality(r.cardinality);
        const col = (table.columns || []).find(c => c.role === "fk" && c.target === r.target);
        if (card.single && col) {
          const v = inst.row[col.name];
          const tt = ds.byEntity.get(r.target);
          const trow = tt && !isNil(v) ? ds.rowsById(tt).get(idText(v)) : undefined;
          slots.push(trow ? { name: r.name, type: r.target, valueKind: "ref", value: labelOfIndexed(trow, tt, dom, ds) }
            : { name: r.name, type: r.target, valueKind: isNil(v) ? "null" : "str", value: isNil(v) ? null : idText(v) });
        }
      }
      return slots;
    }

    /* ---- state + history ---- */
    for (const inst of insts.values()) {
      const sc = ds.stateColOf(inst.table);
      const sm = (inst.cls.stateMachines || [])[0];
      if (sc && !isNil(inst.row[sc.name])) inst.state = { machine: sm ? sm.name : undefined, field: sc.name, value: String(inst.row[sc.name]) };
      if (withHistory && inst.full && (sm || sc)) {
        const rows = ds.transitionsOf(inst.cls.name, inst.row[ds.idColOf(inst.table) ? ds.idColOf(inst.table).name : "id"])
          .filter(r => !sm || !r.machine || r.machine === sm.name);
        if (rows.length) inst.history = rows.map(r => {
          const d = toDate(r.at);
          return { from: String(r.from_state), to: String(r.to_state), on: String(r.on_label == null ? "" : r.on_label), at: d ? fmtDateTime(d, true) : String(r.at) };
        });
      }
    }

    /* ---- checks from the facts ---- */
    const num = v => (typeof v === "number" ? v : (v === null || v === undefined || v === "" ? NaN : Number(v)));
    const near = (a, b, decimals) => Number.isFinite(a) && Number.isFinite(b) &&
      (Math.abs(a - b) <= 1e-6 || Number(a.toFixed(decimals == null ? 2 : decimals)) === Number(b.toFixed(decimals == null ? 2 : decimals)));
    /* dotted field path of a column; a Money's `amount` member reads as the slot itself */
    const pathText = (table, colName) => {
      const col = ds.colByName(table, colName);
      const path = (col && col.path) || [colName];
      if (path.length >= 2 && path[path.length - 1] === "amount") {
        const vt = valueTypeOfPath(table, path.slice(0, -1));
        if (vt && isMoney((vt.fields || []).map(f => ({ name: f.name })))) return path.slice(0, -1).join(".");
      }
      return path.join(".");
    };
    const valueTypeOfPath = (table, path) => {
      let cls = dom.get(table.entity || "");
      cls = cls && cls.c;
      for (const seg of path) {
        const f = cls && (cls.fields || []).find(x => x.name === seg);
        const t = f && dom.typeOf(f.type);
        if (!t || t.kind !== "value") return null;
        cls = dom.get(t.name) && dom.get(t.name).c;
      }
      return cls;
    };
    const refNameOf = (cls, fkCol, target) => {
      const r = (cls.references || []).find(x => x.target === target && (fkCol === x.name + "_id" || fkCol === x.name));
      return r ? r.name : fkCol.replace(/_id$/, "");
    };
    const fullOf = (table, row) => { const i = insts.get(elementIdOf(table, row)); return i && i.full ? i : null; };
    const sameValueLabel = (pt, pc, ct, cc) => {
      const pv = valueTypeOfPath(pt, ((ds.colByName(pt, pc) || {}).path || [pc]).slice(0, 1));
      const cv = valueTypeOfPath(ct, ((ds.colByName(ct, cc) || {}).path || [cc]).slice(0, 1));
      return pv && cv && pv === cv ? `same ${pv.name}` : `${pathText(pt, pc)} = ${pathText(ct, cc)}`;
    };

    const svFacts = new Map();        // same-value relation id → its equality_via_parent fact
    if (withChecks) {
      for (const f of ds.facts) {
        if (f.kind === "rollup") {
          const pt = ds.tables.get(f.parentTable), ct = ds.tables.get(f.childTable);
          if (!pt || !ct) continue;
          const slotName = ownedSlotName(dom.get(pt.entity).c, ct.entity);
          for (const inst of insts.values()) {
            if (!inst.full || inst.table !== pt) continue;
            const id = idText(inst.row[f.parentId]);
            const kids = (ds.rowsByFk(ct, f.fkColumn).get(id) || []).map(r => num(r[f.childColumn])).filter(Number.isFinite);
            const sum = kids.reduce((a, b) => a + b, 0), total = num(inst.row[f.parentColumn]);
            const terms = kids.slice(0, MAX_SUM_TERMS).map(v => fmtFixed(v, f.decimals)).join(" + ") + (kids.length > MAX_SUM_TERMS ? ` + … (${kids.length} terms)` : "");
            inst.checks.push({ label: `${pathText(pt, f.parentColumn)} = Σ ${slotName}.${pathText(ct, f.childColumn)}`, holds: near(sum, total, f.decimals),
              detail: `${fmtFixed(total, f.decimals)} = ${kids.length ? terms : "0 (no " + slotName + ")"}` });
          }
        } else if (f.kind === "product_equality") {
          const t = ds.tables.get(f.table);
          if (!t) continue;
          for (const inst of insts.values()) {
            if (!inst.full || inst.table !== t) continue;
            const a = num(inst.row[f.factorA]), b = num(inst.row[f.factorB]), v = num(inst.row[f.column]);
            inst.checks.push({ label: `${pathText(t, f.column)} = ${pathText(t, f.factorA)} × ${pathText(t, f.factorB)}`, holds: near(a * b, v, f.decimals),
              detail: `${fmtFixed(v, f.decimals)} = ${fmtFixed(a, f.decimals)} × ${Number.isInteger(b) ? b : fmtFixed(b, f.decimals)}` });
          }
        } else if (f.kind === "equality_via_parent") {
          const t = ds.tables.get(f.table), pt = ds.tables.get(f.parentTable);
          if (!t || !pt) continue;
          for (const inst of insts.values()) {
            if (!inst.full || inst.table !== t) continue;
            const prow = ds.rowsById(pt).get(idText(inst.row[f.fkColumn]));
            if (!prow) continue;
            const v = num(inst.row[f.column]), pv = num(prow[f.parentColumn]);
            const ref = refNameOf(inst.cls, f.fkColumn, pt.entity);
            const holds = near(v, pv, f.decimals);
            inst.checks.push({ label: `${pathText(t, f.column)} = ${ref}.${pathText(pt, f.parentColumn)}`, holds, detail: `${fmtFixed(v, f.decimals)} = ${fmtFixed(pv, f.decimals)}` });
            const parent = fullOf(pt, prow);
            if (parent) {
              /* §9: runs like the reference already joining the pair (Payment → Order, as Payment's
                 `order`), so dagre sees no cycle; else from the row holding the fk to its parent */
              const j = joining(inst.id, parent.id);
              const [src, tgt] = j && j.sourceElementId === parent.id ? [parent.id, inst.id] : [inst.id, parent.id];
              const r = relate("same-value", src, tgt, `${pathText(pt, f.parentColumn)} = ${pathText(t, f.column)}`);
              if (r) svFacts.set(r.id, f);
            }
          }
        }
      }
    }

    /* ---- exploded values ---- */
    const valueInsts = [];
    if (explode) {
      for (const inst of [...insts.values()]) {
        if (!inst.full) continue;
        for (const s of inst.slots) {
          if (s.valueKind !== "value" || !s.members || s.members.length < 2) continue;
          const id = `${s.type}:${inst.id}.${s.name}`;
          valueInsts.push({ id, owner: inst, slot: s });
          relate("value-of", inst.id, id, s.name);
        }
      }
    }

    /* ---- ids of the lens ---- */
    const presentIds = new Set([...insts.keys(), ...valueInsts.map(v => v.id)]);
    const roots = [...insts.values()].filter(i => i.isRoot);
    const firstId = roots.length ? idText(roots[0].row[rootIdCol ? rootIdCol.name : "id"]) : "";
    const lens = slug(o.lens || (roots.length === 1 ? `${o.root.toLowerCase()}-${idPrefix(firstId)}` : `${o.root.toLowerCase()}-x${roots.length}`));
    const modelId = `${classModelId}.instances.${lens}`;
    const rootLabel = inst => {
      const l = labelOfIndexed(inst.row, inst.table, dom, ds);
      return l.startsWith(words(inst.cls.name) + " #") ? `${inst.cls.name} #${idPrefix(inst.row[rootIdCol ? rootIdCol.name : "id"])}` : `${inst.cls.name} ${l}`;
    };
    const name = roots.length === 1 ? `${rootLabel(roots[0])} and its neighbourhood`
      : roots.length ? `${roots.length} ${plural(roots.length, o.root + "s").replace(/^\d+ /, "")} side by side` : `${o.root}: no instance`;

    /* ---- model elements ---- */
    const typeOfKind = k => (k === "aggregate" ? "aggregate-instance" : k === "value" ? "value-instance" : "entity-instance");
    const cleanSlots = slots => slots.map(s => {
      const out = Object.assign({}, s);
      delete out._raw;
      if (out.target && !presentIds.has(out.target)) delete out.target;
      if (out.targets) { out.targets = out.targets.filter(t => presentIds.has(t)); if (!out.targets.length) delete out.targets; }
      return out;
    });
    const labelOfInst = inst => (inst.owner && dom.kindOf(inst.cls.name) === "value"
      ? `${inst.slotName}[${inst.position}]` : labelOfIndexed(inst.row, inst.table, dom, ds));
    const elements = [];
    for (const inst of insts.values()) {
      const idc = ds.idColOf(inst.table);
      const d = { of: inst.cls.name, ofKind: inst.kind, label: labelOfInst(inst) };
      if (classRefs[inst.cls.name]) d.classRef = classRefs[inst.cls.name];
      if (idc && inst.kind !== "value") d.identity = { name: idc.name, value: idText(inst.row[idc.name]) };
      if (inst.state) d.state = inst.state;
      d.slots = cleanSlots(inst.slots);
      if (inst.history) d.history = inst.history;
      if (inst.checks.length) d.checks = inst.checks;
      elements.push({ id: inst.id, type: typeOfKind(inst.kind), data: d });
    }
    for (const v of valueInsts) {
      const d = { of: v.slot.type, ofKind: "value", label: `${v.slot.name} = ${v.slot.value}`, slots: memberSlots(v.slot._raw || v.slot.members) };
      if (classRefs[v.slot.type]) d.classRef = classRefs[v.slot.type];
      elements.push({ id: v.id, type: "value-instance", data: d });
    }

    /* ---- compartments ---- */
    const nodeIdOf = id => { const i = insts.get(id); return i && !i.full ? "ghost:" + id : id; };
    const slotRow = s => {
      const row = { left: s.name, right: s.value === null || s.value === undefined ? "—" : s.value, val: s.valueKind };
      switch (s.valueKind) {
        case "value":
          row.title = `${s.type} · ` + (s.members || []).map(m => `${m.name} = ${m.valueKind === "null" ? "—" : m.value}`).join(" · ");
          break;
        case "ref":
          if (s.target && presentIds.has(s.target)) row.target = nodeIdOf(s.target);
          row.title = `${s.name}: ${s.type} → ${s.value}`;
          break;
        case "owned":
          row.title = `${s.name}: ${s.type}` + (s.targets ? ` (${s.targets.length} drawn)` : "");
          break;
        case "null":
          row.title = `${s.name}: ${s.type} — not set`;
          break;
        default:
          row.title = `${s.name}: ${s.type} = ${s.value}`;
      }
      return row;
    };
    const compartmentsOf = el => {
      const secs = [];
      const rows = [];
      if (el.data.identity) rows.push({ left: el.data.identity.name, right: el.data.identity.value, cls: "id", val: "id", title: `${el.data.identity.name} = ${el.data.identity.value}` });
      const slotRows = capRows(el.data.slots.map(slotRow), MAX_SLOTS);
      secs.push({ rows: rows.concat(slotRows) });
      if (el.data.history && el.data.history.length) {
        secs.push({ rows: capRows(el.data.history.map(h => {
          const d = toDate(h.at);
          return { left: `${h.from} → ${h.to}`, right: d ? fmtDateTime(d, false) : h.at, cls: "hist", title: h.on };
        }), MAX_HISTORY) });
      }
      if (el.data.checks && el.data.checks.length)
        secs.push({ rows: el.data.checks.map(c => ({ left: `{ ${c.label} }`, cls: "inv", val: c.holds ? "ok" : "ko", title: c.detail })) });
      return secs;
    };

    /* ---- nodes: boundaries first, each followed by its members; then free cards; then ghosts ---- */
    const nodes = [];
    const placed = new Set();
    const elById = new Map(elements.map(e => [e.id, e]));
    const cardNode = (inst, parentId) => {
      const el = elById.get(inst.id);
      const k = kindInfo(inst.kind);
      const n = { id: inst.id, type: "instance-card" };
      if (parentId) { n.parentId = parentId; n.extent = "parent"; }
      n.data = { modelRef: { modelId, elementId: inst.id } };
      if (el.data.classRef) n.data.classRef = el.data.classRef;
      Object.assign(n.data, { name: el.data.label, of: inst.cls.name, kind: inst.kind, kindLabel: k.label, kindTitle: k.title,
        kindShort: KIND_SHORT[inst.kind] || k.title, color: k.color });
      if (inst.state) n.data.state = inst.state.value;
      n.data.description = inst.cls.description || "";
      n.data.compartments = compartmentsOf(el);
      placed.add(inst.id);
      return n;
    };
    const valueNode = (v, parentId) => {
      const el = elById.get(v.id);
      const k = kindInfo("value");
      const n = { id: v.id, type: "instance-card" };
      if (parentId) { n.parentId = parentId; n.extent = "parent"; }
      n.data = { modelRef: { modelId, elementId: v.id } };
      if (el.data.classRef) n.data.classRef = el.data.classRef;
      Object.assign(n.data, { name: el.data.label, of: v.slot.type, kind: "value", kindLabel: k.label, kindTitle: k.title, kindShort: k.title, color: k.color,
        description: (dom.get(v.slot.type) && dom.get(v.slot.type).c.description) || "",
        compartments: [{ rows: capRows(el.data.slots.map(slotRow), MAX_SLOTS) }] });
      placed.add(v.id);
      return n;
    };
    const valuesOf = inst => valueInsts.filter(v => v.owner === inst);
    const allMembers = root => {           // owned parts, transitively, in owns order
      const out = [];
      const walk = i => { for (const m of i.members) if (!out.includes(m)) { out.push(m); walk(m); } };
      walk(root);
      return out;
    };
    for (const root of roots) {
      const members = allMembers(root);
      if (!members.length) continue;
      const bid = "boundary:" + root.id;
      const k = kindInfo(root.kind);
      nodes.push({ id: bid, type: "aggregate-boundary", data: { modelRef: { modelId, elementId: root.id }, name: elById.get(root.id).data.label,
        subtitle: root.cls.name, kind: root.kind, kindLabel: root.kind === "aggregate" ? "Aggregate" : "Boundary", color: k.color, level: 3 } });
      nodes.push(cardNode(root, bid));
      for (const m of members) if (!placed.has(m.id)) nodes.push(cardNode(m, bid));
      for (const i of [root].concat(members)) for (const v of valuesOf(i)) if (!placed.has(v.id)) nodes.push(valueNode(v, bid));
    }
    for (const root of roots) if (!placed.has(root.id)) nodes.push(cardNode(root, null));
    for (const inst of insts.values()) if (inst.full && !placed.has(inst.id)) nodes.push(cardNode(inst, null));
    for (const v of valueInsts) if (!placed.has(v.id)) nodes.push(valueNode(v, null));
    for (const inst of insts.values()) {
      if (inst.full) continue;
      const k = kindInfo(inst.kind);
      const el = elById.get(inst.id);
      const d = { modelRef: { modelId, elementId: inst.id } };
      if (el.data.classRef) d.classRef = el.data.classRef;
      Object.assign(d, { name: el.data.label, kind: inst.kind, kindLabel: k.label, kindTitle: k.title, color: k.color, module: inst.cls.name });
      nodes.push({ id: "ghost:" + inst.id, type: "ghost-card", data: d });
      placed.add(inst.id);
    }

    /* ---- edges: one per relation ---- */
    const edges = relations.map((r, i) => {
      let label = r.data.label;
      const f = svFacts.get(r.id);
      if (f) label = sameValueLabel(ds.tables.get(f.parentTable), f.parentColumn, ds.tables.get(f.table), f.column);
      return { id: "e" + i, source: nodeIdOf(r.sourceElementId), target: nodeIdOf(r.targetElementId), type: "instance-link",
        data: { modelRef: { modelId, relationId: r.id }, label, rel: r.type } };
    });

    return {
      version: 1,
      model: { id: modelId, name, metamodel: "domain-instance", elements, relations },
      diagram: { id: modelId + "#objects", name, layout: Object.assign({}, LAYOUT), nodes, edges },
    };
  }

  /* ============ pickers for the panel ============ */

  function roots(dataset, domain) {
    const dom = indexDomain(domain);
    const ds = indexDataset(dataset, dom);
    return ds.entityTables().map(t => {
      const hit = dom.get(t.entity);
      return { entity: t.entity, table: t.name, kind: hit.kind, count: (t.rows || []).length,
        hasMachine: !!((hit.c.stateMachines || []).length || ds.stateColOf(t)) };
    });
  }

  function instancesOf(dataset, domain, entity, opts) {
    const { limit = 50, query } = opts || {};
    const dom = indexDomain(domain);
    const ds = indexDataset(dataset, dom);
    const t = ds.byEntity.get(entity);
    if (!t) return [];
    const idc = ds.idColOf(t), sc = ds.stateColOf(t);
    const q = query ? String(query).toLowerCase() : "";
    const out = [];
    for (const r of t.rows || []) {
      const id = idc ? idText(r[idc.name]) : String(out.length);
      const label = labelOfIndexed(r, t, dom, ds);
      if (q && !id.toLowerCase().includes(q) && !label.toLowerCase().includes(q)) continue;
      out.push({ id, label, state: sc && !isNil(r[sc.name]) ? String(r[sc.name]) : undefined });
      if (out.length >= limit) break;
    }
    return out;
  }

  function labelOf(row, table, domain) {
    const dom = indexDomain(domain);
    const ds = indexDataset({ tables: [table] }, dom);
    return labelOfIndexed(row, table, dom, ds);
  }

  return { instanceDiagram, roots, instancesOf, labelOf, KINDS_FALLBACK };
})();

/* Node (scripts/check-instance-export.mjs loads this file through vm; the
   browser ignores this block) */
if (typeof module !== "undefined" && module.exports) module.exports = SpecyInstanceDiagrams;

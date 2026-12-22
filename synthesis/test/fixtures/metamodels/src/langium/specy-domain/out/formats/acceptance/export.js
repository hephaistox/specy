// synced by scripts/sync-fixtures.mjs from metamodels (src/formats/acceptance/export.ts): do not edit

// ../metamodels/src/langium/specy-domain/out/formats/acceptance/document.js
import { parse as parseYaml } from "yaml";

// ../metamodels/src/langium/specy-domain/out/formats/kit/schema.js
import { Ajv2020 } from "ajv/dist/2020.js";

// ../metamodels/src/langium/specy-domain/out/cli/version.js
var ACCEPTANCE_SCHEMA = "https://specy.ai/schemas/acceptance/1.json";

// ../metamodels/src/langium/specy-domain/out/formats/acceptance/document.js
var FILE_NAME = /\.acceptance\.(json|ya?ml)$/i;
function isAcceptanceFileName(fileName) {
  return !!fileName && FILE_NAME.test(fileName);
}

// ../metamodels/src/langium/specy-domain/out/formats/acceptance/export.js
var isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
var clone = (v) => v === void 0 ? v : JSON.parse(JSON.stringify(v));
var isIndividual = (v) => isObject(v) && typeof v.$entity === "string" && (typeof v.$id === "string" || typeof v.$id === "number");
var isRef = (v) => isObject(v) && typeof v.$ref === "string" && (typeof v.id === "string" || typeof v.id === "number");
var keyOf = (entity, id) => `${String(entity)}\0${String(id)}`;
var refKey = (r) => keyOf(r.$ref, r.id);
var indKey = (i) => keyOf(i.$entity, i.$id);
function locate(individuals) {
  const out = /* @__PURE__ */ new Map();
  const walk = (v, root) => {
    if (Array.isArray(v)) {
      for (const x of v) {
        if (isIndividual(x)) {
          out.set(indKey(x), { ind: x, root, list: v });
          walk(x, root);
        } else
          walk(x, root);
      }
    } else if (isObject(v)) {
      for (const [k, x] of Object.entries(v))
        if (!k.startsWith("$"))
          walk(x, root);
    }
  };
  for (const ind of individuals) {
    if (!isIndividual(ind))
      continue;
    out.set(indKey(ind), { ind, root: ind, list: individuals });
    walk(ind, ind);
  }
  return out;
}
function segments(path) {
  const out = [];
  for (const part of path.split(".")) {
    const m = /^([^[\]]*)((?:\[\d+\])*)$/.exec(part);
    if (!m)
      return [];
    if (m[1])
      out.push(m[1]);
    for (const p of m[2].matchAll(/\[(\d+)\]/g))
      out.push(Number(p[1]) - 1);
  }
  return out;
}
function setPath(target, path, value, remove) {
  const segs = segments(path);
  if (!segs.length)
    return;
  let cur = target;
  for (const s of segs.slice(0, -1)) {
    const next = cur[s];
    if (next === void 0 || next === null || typeof next !== "object")
      return;
    cur = next;
  }
  const last = segs[segs.length - 1];
  const holder = cur;
  if (remove) {
    if (Array.isArray(holder) && typeof last === "number")
      holder.splice(last, 1);
    else
      delete holder[last];
  } else
    holder[last] = clone(value);
}
function transitionsOf(s) {
  const list = Array.isArray(s.transitions) ? s.transitions : isObject(s.transition) ? [s.transition] : [];
  return list.flatMap((t) => {
    const about = isRef(t.about) ? t.about : isRef(s.about) ? s.about : void 0;
    return about && typeof t.machine === "string" ? [{ about, machine: t.machine, from: t.from, to: t.to }] : [];
  });
}
function stateFieldResolver(m) {
  return (about, machine, to, ind) => {
    const known = m?.stateFieldOf(String(about.$ref), machine);
    if (known)
      return known;
    if (!ind)
      return void 0;
    for (const n of ["status", "state"])
      if (n in ind)
        return n;
    const holding = Object.keys(ind).filter((k) => !k.startsWith("$") && ind[k] === to);
    return holding.length === 1 ? holding[0] : void 0;
  };
}
function stateBefore(generation, k, stateField) {
  const individuals = clone(Array.isArray(generation.individuals) ? generation.individuals : []);
  const log = Array.isArray(generation.log) ? generation.log : [];
  for (let i = log.length - 1; i >= 0; i--) {
    const s = log[i];
    if (typeof s.step !== "number" || s.step < k)
      break;
    const index = locate(individuals);
    const exact = s.exact !== false;
    const changes = Array.isArray(s.changes) ? s.changes : [];
    for (const c of [...changes].reverse()) {
      if (!isRef(c.target) || typeof c.path !== "string")
        continue;
      const at = index.get(refKey(c.target));
      if (!at)
        continue;
      if ("from" in c)
        setPath(at.ind, c.path, c.from, false);
      else if (exact)
        setPath(at.ind, c.path, void 0, true);
    }
    for (const t of transitionsOf(s).reverse()) {
      if (t.from === "[*]" || typeof t.from !== "string")
        continue;
      const at = index.get(refKey(t.about));
      const field = stateField(t.about, t.machine, t.to, at?.ind);
      if (!at || !field || changes.some((c) => isRef(c.target) && refKey(c.target) === refKey(t.about) && String(c.path).split(/[.[]/)[0] === field))
        continue;
      at.ind[field] = t.from;
    }
    for (const r of [...Array.isArray(s.created) ? s.created : []].reverse()) {
      if (!isRef(r))
        continue;
      const at = locate(individuals).get(refKey(r));
      if (!at)
        continue;
      const j = at.list.indexOf(at.ind);
      if (j >= 0)
        at.list.splice(j, 1);
    }
    for (const r of Array.isArray(s.removed) ? s.removed : [])
      if (isIndividual(r))
        individuals.push(clone(r));
  }
  return individuals;
}
function modelIndex(model) {
  const classes = /* @__PURE__ */ new Map();
  const services = /* @__PURE__ */ new Map();
  const enums = /* @__PURE__ */ new Map();
  const walk = (v) => {
    if (Array.isArray(v))
      v.forEach(walk);
    else if (isObject(v)) {
      if ((v.kind === "entity" || v.kind === "aggregate") && typeof v.name === "string" && !classes.has(v.name))
        classes.set(v.name, v);
      else if (typeof v.kind === "string" && v.kind.endsWith("-service") && typeof v.name === "string" && !services.has(v.name))
        services.set(v.name, v);
      else if (v.kind === "enum" && typeof v.name === "string")
        enums.set(v.name, (Array.isArray(v.values) ? v.values : []).map((x) => isObject(x) ? String(x.name) : String(x)));
      for (const x of Object.values(v))
        walk(x);
    }
  };
  walk(model);
  const opsOf = (owner) => Array.isArray(owner?.operations) ? owner.operations : [];
  const stateField = (cls, machine) => {
    const states = (Array.isArray(machine.states) ? machine.states : []).map((s) => String(s.name));
    const fields = Array.isArray(cls.fields) ? cls.fields : [];
    const typed = fields.find((f) => {
      const values = enums.get(String(f.type).split(/[\s<]/)[0]);
      return values && states.every((s) => values.includes(s));
    });
    return typed ? String(typed.name) : fields.find((f) => f.name === "status" || f.name === "state")?.name;
  };
  const operation = (owner, name) => {
    if (owner && classes.has(owner)) {
      const op = opsOf(classes.get(owner)).find((o) => o.name === name || isObject(o.trigger) && o.trigger.command === name || o.on === name);
      if (op)
        return { op, cls: owner };
    }
    if (owner && services.has(owner)) {
      const op = opsOf(services.get(owner)).find((o) => o.name === name);
      if (op)
        return { op };
    }
    for (const [c, def] of classes) {
      const op = opsOf(def).find((o) => isObject(o.trigger) && o.trigger.command === name || o.on === name);
      if (op)
        return { op, cls: c };
    }
    return void 0;
  };
  const assigns = (op, cls, top, seen, out) => {
    if (seen.has(op))
      return out;
    seen.add(op);
    if (cls) {
      const def = classes.get(cls);
      for (const m of Array.isArray(def.stateMachines) ? def.stateMachines : []) {
        const takes = (Array.isArray(m.transitions) ? m.transitions : []).some((t) => t.on === op.name);
        const field = takes ? stateField(def, m) : void 0;
        if (field)
          out.push({ cls, field, about: top });
      }
    }
    const visit = (v) => {
      if (Array.isArray(v))
        v.forEach(visit);
      else if (isObject(v)) {
        if (v.kind === "sets") {
          const type = typeof v.type === "string" ? v.type : cls;
          for (const a of Array.isArray(v.assignments) ? v.assignments : []) {
            if (type && typeof a.field === "string")
              out.push({ cls: type, field: String(a.field).split(/[.[]/)[0], about: top && type === cls });
          }
        }
        const called = v.kind === "serviceCall" && typeof v.path === "string" ? v.path : v.kind === "call" && isObject(v.path) && typeof v.path.path === "string" ? v.path.path : void 0;
        if (called && called.includes(".")) {
          const dot = called.lastIndexOf(".");
          const target = operation(called.slice(0, dot), called.slice(dot + 1));
          if (target)
            assigns(target.op, target.cls, false, seen, out);
        }
        for (const x of Object.values(v))
          visit(x);
      }
    };
    visit(op.detail);
    return out;
  };
  const stateFieldOf = (cls, machine) => {
    const def = classes.get(cls);
    const m = (Array.isArray(def?.stateMachines) ? def.stateMachines : []).find((x) => x.name === machine);
    return def && m ? stateField(def, m) : void 0;
  };
  return { operation, assigns, stateFieldOf };
}
function notKnownBefore(generation, k, before, m, stateField) {
  const log = Array.isArray(generation.log) ? generation.log : [];
  const index = locate(before);
  const out = /* @__PURE__ */ new Map();
  const refOf = (r) => ({ $ref: r.$ref, id: r.id, ...typeof r.$context === "string" ? { $context: r.$context } : {} });
  for (const s of log) {
    if (typeof s.step !== "number" || s.step < k || s.exact !== false)
      continue;
    const changes = Array.isArray(s.changes) ? s.changes : [];
    const listed = new Set(changes.filter((c) => isRef(c.target) && "from" in c).map((c) => `${refKey(c.target)}\0${String(c.path).split(/[.[]/)[0]}`));
    for (const t of transitionsOf(s)) {
      const field = stateField(t.about, t.machine, t.to, index.get(refKey(t.about))?.ind);
      if (field && t.from !== "[*]")
        listed.add(`${refKey(t.about)}\0${field}`);
    }
    const add = (r, path) => {
      const key = `${refKey(r)}\0${path}`;
      if (!listed.has(key) && index.has(refKey(r)))
        out.set(key, { target: refOf(r), path });
    };
    for (const c of changes)
      if (isRef(c.target) && typeof c.path === "string" && !("from" in c))
        add(c.target, c.path);
    const created = new Set((Array.isArray(s.created) ? s.created : []).filter(isRef).map(refKey));
    const about = isRef(s.about) && !created.has(refKey(s.about)) ? s.about : void 0;
    const found = m && typeof s.operation === "string" ? m.operation(isRef(s.about) ? String(s.about.$ref) : void 0, s.operation) : void 0;
    if (m && found) {
      for (const a of m.assigns(found.op, found.cls, true, /* @__PURE__ */ new Set(), [])) {
        if (a.about) {
          if (about)
            add(about, a.field);
        } else {
          for (const at of index.values())
            if (at.ind.$entity === a.cls && !created.has(indKey(at.ind)))
              add({ $ref: at.ind.$entity, id: at.ind.$id, ...typeof at.ind.$context === "string" ? { $context: at.ind.$context } : {} }, a.field);
        }
      }
    } else if (about) {
      const at = index.get(refKey(about));
      for (const slot of Object.keys(at?.ind ?? {}))
        if (!slot.startsWith("$"))
          add(about, slot);
    }
  }
  return [...out.values()];
}
function namedRoots(v, index, ids, out) {
  if (isRef(v)) {
    const at = index.get(refKey(v));
    if (at)
      out.add(at.root);
  } else if (typeof v === "string" || typeof v === "number") {
    for (const key of ids.get(String(v)) ?? []) {
      const at = index.get(key);
      if (at)
        out.add(at.root);
    }
  }
  if (Array.isArray(v))
    for (const x of v)
      namedRoots(x, index, ids, out);
  else if (isObject(v)) {
    for (const [k, x] of Object.entries(v))
      if (k !== "$id" && k !== "$entity")
        namedRoots(x, index, ids, out);
  }
}
function touched(steps, index, ids) {
  const out = /* @__PURE__ */ new Set();
  for (const s of steps) {
    const { events, removed, ...rest } = s;
    namedRoots(rest, index, ids, out);
    for (const e of Array.isArray(events) ? events : [])
      namedRoots(e.payload, index, ids, out);
    for (const r of Array.isArray(removed) ? removed : []) {
      const at = isIndividual(r) ? index.get(indKey(r)) : void 0;
      if (at)
        out.add(at.root);
    }
  }
  return out;
}
function selectGiven(before, steps, wholeState) {
  if (wholeState)
    return { individuals: before, complete: true };
  const index = locate(before);
  const ids = /* @__PURE__ */ new Map();
  for (const [key, at] of index)
    ids.set(String(at.ind.$id), [...ids.get(String(at.ind.$id)) ?? [], key]);
  const read = steps.every((s) => Array.isArray(s.reads));
  const keep = read ? /* @__PURE__ */ new Set() : touched(steps, index, ids);
  if (read) {
    for (const s of steps) {
      for (const r of s.reads) {
        if (isRef(r)) {
          const at = index.get(refKey(r));
          if (at)
            keep.add(at.root);
        } else {
          const whole = r.all;
          const context = r.$context;
          if (typeof whole !== "string")
            continue;
          for (const at of index.values())
            if (at.ind.$entity === whole && (context === void 0 || at.ind.$context === context))
              keep.add(at.root);
        }
      }
    }
  } else {
    const touchedKeys = /* @__PURE__ */ new Set();
    for (const [key, at] of index)
      if (keep.has(at.root))
        touchedKeys.add(key);
    const hop = /* @__PURE__ */ new Set();
    for (const root of keep)
      namedRoots(stripIdentity(root), index, /* @__PURE__ */ new Map(), hop);
    for (const root of before) {
      if (keep.has(root))
        continue;
      const refs = /* @__PURE__ */ new Set();
      namedRoots(stripIdentity(root), index, /* @__PURE__ */ new Map(), refs);
      for (const r of refs)
        if (keep.has(r))
          hop.add(root);
    }
    for (const r of hop)
      keep.add(r);
  }
  return { individuals: before.filter((i) => keep.has(i)), complete: read };
}
function stripIdentity(ind) {
  const { $id: _id, $entity: _entity, ...rest } = ind;
  return rest;
}
function commandIdentities(model) {
  const out = /* @__PURE__ */ new Map();
  const walk = (v) => {
    if (Array.isArray(v))
      v.forEach(walk);
    else if (isObject(v)) {
      if (v.kind === "command" && typeof v.name === "string" && isObject(v.identity) && typeof v.identity.name === "string")
        out.set(v.name, v.identity.name);
      for (const x of Object.values(v))
        walk(x);
    }
  };
  walk(model);
  return out;
}
var DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
var DATE = /^\d{4}-\d{2}-\d{2}$/;
var UNITS = [["w", 6048e5], ["d", 864e5], ["h", 36e5], ["min", 6e4], ["s", 1e3], ["ms", 1]];
function offset(ms) {
  const sign = ms < 0 ? "-" : "+";
  const abs = Math.abs(ms);
  if (abs === 0)
    return "+0s";
  const [unit, size] = UNITS.find(([, n]) => abs % n === 0);
  return `${sign}${abs / size}${unit}`;
}
function placed(v, p, instants = true) {
  if (typeof v === "string") {
    const bound = p.binds.get(v);
    if (bound !== void 0)
      return { $bind: bound };
    if (instants && DATE_TIME.test(v) && Date.parse(v) === Date.parse(p.at))
      return { $now: "+0s" };
    if (instants && DATE.test(v) && v === p.at.slice(0, 10))
      return { $today: "+0d" };
    if (instants && !p.held.has(v)) {
      if (DATE_TIME.test(v) && Number.isFinite(Date.parse(v)))
        return { $now: offset(Date.parse(v) - Date.parse(p.at)) };
      if (DATE.test(v) && Number.isFinite(Date.parse(`${v}T00:00:00Z`)))
        return { $today: offset(Date.parse(`${v}T00:00:00Z`) - Date.parse(`${p.at.slice(0, 10)}T00:00:00Z`)) };
    }
    return v;
  }
  if (typeof v === "number") {
    const bound = p.binds.get(String(v));
    return bound !== void 0 ? { $bind: bound } : v;
  }
  if (Array.isArray(v))
    return v.map((x) => placed(x, p, instants));
  if (isObject(v))
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, placed(x, p, instants)]));
  return v;
}
function placedRef(r, p) {
  if (!isRef(r))
    return void 0;
  const bound = p.binds.get(String(r.id));
  return { $ref: r.$ref, id: bound !== void 0 ? { $bind: bound } : r.id, ...typeof r.$context === "string" ? { $context: r.$context } : {} };
}
function strings(v, out) {
  if (typeof v === "string")
    out.add(v);
  else if (typeof v === "number")
    out.add(String(v));
  else if (Array.isArray(v))
    for (const x of v)
      strings(x, out);
  else if (isObject(v))
    for (const x of Object.values(v))
      strings(x, out);
  return out;
}
function argumentsOf(s, identities, known) {
  const command = isObject(s.command) ? s.command : {};
  const args = isObject(command.arguments) ? clone(command.arguments) : {};
  const identity = typeof command.name === "string" ? identities.get(command.name) : void 0;
  if (identity !== void 0 && identity in args && !known.has(String(args[identity])))
    delete args[identity];
  return args;
}
function whenOf(s, identities, known, clock, p, issued) {
  const at = typeof s.at === "string" && s.at !== clock ? { at: s.at } : {};
  if (s.kind === "event") {
    const ev = Array.isArray(s.events) ? s.events[0] : void 0;
    const payload = isObject(ev?.payload) ? ev.payload : {};
    return {
      event: String(ev?.name),
      ...isObject(s.about) ? { about: placedRef(s.about, p) } : {},
      payload: placed(payload, p, issued),
      ...at
    };
  }
  const command = isObject(s.command) ? s.command : {};
  const args = argumentsOf(s, identities, known);
  return {
    command: String(command.name),
    ...typeof s.operation === "string" ? { operation: s.operation } : {},
    arguments: placed(args, p, issued),
    ...at
  };
}
function rejectionOf(r) {
  const out = { kind: r.kind };
  for (const m of ["precondition", "invariant", "field", "constraint", "machine", "from", "state"])
    if (r[m] !== void 0)
      out[m] = clone(r[m]);
  if (r.kind === "precondition" && typeof r.reason === "string")
    out.reason = r.reason;
  if (r.unknown === true)
    out.unknown = true;
  if (Array.isArray(r.also) && r.also.length) {
    out.also = r.also.map((a) => ({ precondition: a.precondition, ...typeof a.reason === "string" ? { reason: a.reason } : {}, ...a.unknown === true ? { unknown: true } : {} }));
  }
  return out;
}
function thenOf(s, p) {
  const then = {};
  if (s.kind === "command" && typeof s.outcome === "string")
    then.outcome = s.outcome;
  if (isObject(s.rejection))
    then.rejection = rejectionOf(s.rejection);
  const transitions = Array.isArray(s.transitions) ? s.transitions : isObject(s.transition) ? [s.transition] : [];
  if (transitions.length) {
    then.transitions = transitions.map((t) => ({ about: placedRef(t.about ?? s.about, p), machine: t.machine, from: t.from, to: t.to }));
  }
  if (Array.isArray(s.created) && s.created.length)
    then.created = s.created.map((r) => placedRef(r, p));
  if (Array.isArray(s.removed) && s.removed.length)
    then.removed = s.removed.map((i) => placedRef({ $ref: i.$entity, id: i.$id, ...typeof i.$context === "string" ? { $context: i.$context } : {} }, p));
  if (Array.isArray(s.changes) && s.changes.length) {
    then.changes = s.changes.map((c) => ({
      target: placedRef(c.target, p),
      path: c.path,
      ..."from" in c ? { from: placed(c.from, p) } : {},
      to: c.by === "default" ? { $any: true } : placed(c.to, p)
    }));
  }
  if (s.kind !== "event" && Array.isArray(s.events) && s.events.length) {
    then.events = s.events.map((e) => ({ name: e.name, ...isObject(e.payload) ? { payload: placed(e.payload, p) } : {} }));
  }
  if (Array.isArray(s.calls) && s.calls.length) {
    then.calls = s.calls.map((c) => ({ target: c.target, ...c.arguments !== void 0 ? { arguments: placed(c.arguments, p) } : {} }));
  }
  if (s.returned !== void 0)
    then.returned = placed(s.returned, p);
  if (Array.isArray(s.defects) && s.defects.length)
    then.defects = s.defects.map((d) => d.code);
  if (Array.isArray(s.alerts) && s.alerts.length)
    then.alerts = s.alerts.map((a) => ({ invariant: a.invariant, about: placedRef(a.about, p) }));
  return then;
}
function testName(s) {
  if (s.kind === "event") {
    const ev = Array.isArray(s.events) ? s.events[0] : void 0;
    return `${String(ev?.name ?? "an event")} arrives`;
  }
  const what = typeof s.operation === "string" ? s.operation : isObject(s.command) ? String(s.command.name) : `step ${String(s.step)}`;
  if (s.outcome !== "rejected")
    return `${what}: accepted`;
  const r = isObject(s.rejection) ? s.rejection : {};
  const rule = r.precondition ?? r.invariant ?? r.machine ?? r.field;
  return `${what}: refused (${String(r.kind ?? "rejected")}${rule !== void 0 ? ` ${String(rule)}` : ""})`;
}
var READER = /* @__PURE__ */ new Set(["invocation", "agenda", "injection"]);
function acceptanceTests(generation, options = {}) {
  const problems = [];
  const error = (message, step) => problems.push({ severity: "error", message, ...step !== void 0 ? { step } : {} });
  const warn = (message, step) => problems.push({ severity: "warning", message, ...step !== void 0 ? { step } : {} });
  const log = Array.isArray(generation.log) ? generation.log : [];
  if (!log.length)
    return { problems: [{ severity: "error", message: "the generation has no log: there is no run to export" }] };
  const parent = isObject(generation.parent) ? generation.parent : void 0;
  const firstReader = log.find((s) => typeof s.origin === "string" && READER.has(s.origin))?.step;
  const from = options.from ?? (parent && typeof parent.step === "number" ? parent.step + 1 : firstReader ?? 1);
  const to = options.to ?? log[log.length - 1].step;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > log.length || from > to) {
    return { problems: [{ severity: "error", message: `steps ${from} to ${to}: the log has steps 1 to ${log.length}, and from is at most to` }] };
  }
  const range = log.filter((s) => typeof s.step === "number" && s.step >= from && s.step <= to);
  const byStep = new Map(log.map((s) => [s.step, s]));
  const leadsTo = (s, root) => {
    for (let c = s; isObject(c.causedBy) && typeof c.causedBy.step === "number"; ) {
      if (c.causedBy.step === root)
        return true;
      const next = byStep.get(c.causedBy.step);
      if (!next)
        return false;
      c = next;
    }
    return false;
  };
  const causesOf = (s) => {
    const out = [];
    for (const t of log) {
      if (t.step <= s.step || t.step > to)
        continue;
      if (t.kind === "refresh" && leadsTo(t, s.step))
        continue;
      if (t.at !== s.at || t.origin !== "agenda" || !leadsTo(t, s.step))
        break;
      if (t.kind === "command" || t.kind === "event")
        out.push(t);
    }
    return out;
  };
  const exported = [];
  for (const s of range) {
    if (s.kind === "edit")
      continue;
    if (s.kind === "refresh") {
      warn(`step ${String(s.step)} is a refresh: refreshes are not exported as tests`, s.step);
      continue;
    }
    if (s.exact === false)
      warn(`step ${String(s.step)} is not exact (it may have set what it does not list): it cannot be run again, and is not exported`, s.step);
    else if (s.kind === "command" && !(isObject(s.command) && typeof s.command.name === "string"))
      warn(`step ${String(s.step)} ran ${String(s.operation ?? "an operation")} without a command: no reader can invoke it, and it is not exported`, s.step);
    else if (s.kind === "command" && !isObject(s.command.arguments))
      warn(`step ${String(s.step)} (${String(s.command.name)}) does not record its arguments: it cannot be run again, and is not exported`, s.step);
    else
      exported.push(s);
  }
  if (!exported.length)
    return { problems: [...problems, { severity: "error", message: `steps ${from} to ${to} hold no exact command or event to export` }] };
  const identities = commandIdentities(options.model);
  const modelIdx = options.model ? modelIndex(options.model) : void 0;
  const stateField = stateFieldResolver(modelIdx);
  if (!options.model)
    warn("no model given: a command identity the model draws is kept in the when");
  const isRun = (i) => Array.isArray(i.steps) && typeof i.runUntil === "string";
  const groups = [];
  if (options.sequence) {
    const inCauses = /* @__PURE__ */ new Set();
    const inSequence = [];
    const items = [];
    for (const s of exported) {
      if (inCauses.has(s.step))
        continue;
      const last = items[items.length - 1];
      const armedHere = inSequence.some((k) => leadsTo(s, k));
      inSequence.push(s.step);
      if (s.origin === "agenda" && armedHere) {
        if (last && isRun(last)) {
          last.steps.push(s);
          last.runUntil = String(s.at);
        } else
          items.push({ runUntil: String(s.at), steps: [s] });
        continue;
      }
      items.push(s);
      for (const c of causesOf(s))
        inCauses.add(c.step);
    }
    groups.push(items);
  } else
    for (const s of exported)
      groups.push([s]);
  const stepsOf = (group) => group.flatMap((i) => isRun(i) ? i.steps : [i]);
  const tests = [];
  const actedStubs = /* @__PURE__ */ new Set();
  for (const group of groups) {
    const first = stepsOf(group)[0];
    const k = first.step;
    const beforeIndividuals = clone(options.stateAt ? options.stateAt(k - 1).individuals : stateBefore(generation, k, stateField));
    const all = group.flatMap((i) => isRun(i) ? i.steps : [i, ...causesOf(i)]);
    const selected = selectGiven(beforeIndividuals, all, options.wholeState === true);
    const inGiven = locate(selected.individuals);
    const notKnown = notKnownBefore(generation, k, beforeIndividuals, modelIdx, stateField).filter((n) => inGiven.has(refKey(n.target)));
    if (notKnown.length)
      warn(`the state before step ${k} is not known exactly: ${notKnown.length} slot(s) a later inexact step may have set`, k);
    const clock = String(first.at);
    const answered = all.flatMap((s) => (Array.isArray(s.calls) ? s.calls : []).filter((c) => "result" in c));
    const given = {
      at: clock,
      individuals: selected.individuals,
      complete: selected.complete && !notKnown.length,
      ...notKnown.length ? { notKnown } : {},
      ...isObject(generation.run) && isObject(generation.run.options) ? { run: clone(generation.run.options) } : {}
    };
    const held = strings(selected.individuals, /* @__PURE__ */ new Set());
    for (const c of answered)
      strings(c.result, held);
    const known = /* @__PURE__ */ new Set();
    for (const at of locate(beforeIndividuals).values())
      known.add(String(at.ind.$id));
    const binds = /* @__PURE__ */ new Map();
    const counts = /* @__PURE__ */ new Map();
    const bind = (r) => {
      if (!isRef(r) || binds.has(String(r.id)) || known.has(String(r.id)))
        return;
      const base = String(r.$ref).charAt(0).toLowerCase() + String(r.$ref).slice(1);
      const n = (counts.get(base) ?? 0) + 1;
      counts.set(base, n);
      binds.set(String(r.id), `${base}${n}`);
    };
    let previous = clock;
    const entry = (s, issued) => {
      const p = { held, at: String(s.at), binds };
      const when = whenOf(s, identities, /* @__PURE__ */ new Set([...known, ...binds.keys()]), previous, p, issued);
      for (const r of Array.isArray(s.created) ? s.created : [])
        bind(r);
      previous = String(s.at);
      if (!issued)
        strings(isObject(when.arguments) ? when.arguments : when.payload, held);
      const then = thenOf(s, p);
      const acted = (op, sha) => typeof op === "string" && actedStubs.add(`${op}\0${typeof sha === "string" ? sha : ""}`);
      for (const c of Array.isArray(s.calls) ? s.calls : [])
        acted(c.stub, c.stubSha256);
      acted(s.stub, s.stubSha256);
      for (const c of Array.isArray(s.changes) ? s.changes : [])
        if (c.by !== "default")
          acted(c.by, c.stubSha256);
      const causes = issued ? [] : causesOf(s);
      if (causes.length) {
        when.runUntilQuiet = true;
        then.causes = causes.map((c) => entry(c, true));
      }
      return { step: s.step, when, then };
    };
    const steps = group.map((i) => {
      if (!isRun(i))
        return entry(i, false);
      previous = i.runUntil;
      const causes = i.steps.map((c) => entry(c, true));
      previous = i.runUntil;
      return { when: { runUntil: i.runUntil }, then: { causes } };
    });
    if (answered.length) {
      given.answers = answered.map((c) => {
        const s = all.find((x) => (Array.isArray(x.calls) ? x.calls : []).includes(c));
        const p = { held, at: String(s.at), binds };
        return { target: c.target, ...c.arguments !== void 0 ? { arguments: placed(c.arguments, p) } : {}, result: clone(c.result) };
      });
    }
    const name = options.sequence ? `${String(generation.name)}: steps ${from} to ${to}` : testName(first);
    tests.push({ name, given, steps });
  }
  const relocate = options.relocate ?? ((f) => f);
  const model = clone(isObject(generation.model) ? generation.model : {});
  if (typeof model.file === "string")
    model.file = relocate(model.file);
  const entries = (Array.isArray(generation.stubs) ? generation.stubs : []).filter((s) => typeof s.operation === "string");
  const only = (op) => entries.filter((e) => e.operation === op).length === 1;
  const stubs = entries.filter((s) => s.author !== "default" && (actedStubs.has(`${String(s.operation)}\0${String(s.sha256)}`) || only(s.operation) && actedStubs.has(`${String(s.operation)}\0`))).map((s) => ({ ...clone(s), ...typeof s.file === "string" ? { file: relocate(s.file) } : {} }));
  const document = {
    $schema: ACCEPTANCE_SCHEMA,
    name: options.name ?? `${String(generation.name)}, steps ${from} to ${to}`,
    model,
    source: {
      generation: options.generationFile ?? String(generation.name),
      ...options.generationSha256 ? { sha256: options.generationSha256 } : {},
      from,
      to,
      ...parent ? { parent: clone(parent) } : {}
    },
    ...stubs.length ? { stubs } : {},
    tests
  };
  return { document, problems };
}
function acceptanceFileName(generationFile) {
  const base = generationFile.replace(/\.generation\.(json|ya?ml)$/i, "").replace(/\.(json|ya?ml)$/i, "");
  const name = `${base}.acceptance.json`;
  return isAcceptanceFileName(name) ? name : `${generationFile}.acceptance.json`;
}
export {
  acceptanceFileName,
  acceptanceTests
};

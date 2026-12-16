/* Specy Navigator → Specy Diagram Engine: a generation → an object diagram.

   A generation (metamodels/src/metamodels/GENERATION-METAMODEL.md, schema
   generation.schema.json) is the one document every tool that deals with
   instances reads and writes: a synthy dataset turned into individuals, or a
   story written by hand (scripts/build-instance-story.mjs). This file turns one
   into a DiagramFile of metamodel "domain-instance", per the normative contract
   diagram-engine/docs/DERIVED-DIAGRAMS.md §9 (and §2, §3, §7). Pure functions:
   no DOM, no React, no synthy import.

   API (global `SpecyGenerationDiagrams`; `module.exports` under Node):

     generationDiagram(generation, domain, options) → { file, diagnostics, menuOf }
       menuOf(nodeId) → { operations?, create?, compensations? }  a card's §13 menu, computed when asked: the
                                 host's answer to the engine's onMenu for a card marked askOperations
       generation  the generation document (JSON)
       domain      the parsed model JSON (`specy-domain parse`; in the app `S.domains[orgId].model`)
       options     {
         strict?: boolean,       any diagnostic throws (an Error carrying `.diagnostics`): for build scripts
         rules?: boolean,        default true; false: the model's rules are not evaluated, nor reported (a host
                                 that evaluates them itself); only structure and view diagnostics remain
         locale?: "fr" | "en",   value texts; default view.locale, else "en". fr: 17/05/2026, 110,00, oui;
                                 en: 2026-05-17, 110.00, true
         formats?: { [type | "Class.slot"]: string },   how values read; default view.formats (below)
         timeZone?: string,      an IANA zone ("Europe/Paris"): an instant written with its offset (or Z) is shown
                                 at its wall time there; default view.timeZone, else as written (the wall time
                                 the text carries). A date, or a date-time without offset, is shown as written
         lens?: { roots: [ref | "<Entity>:<id>"], depth?: number },
         entity?: string, count?: number,   a dataset lens on the first `count` (default 1, at most 12)
                                 individuals of that entity
         depth?: number,         reference hops drawn as full cards around the roots (default 1)
         explodeValues?: boolean,  a value-instance card per value slot with ≥ 2 members (as instances-to-diagram.js)
         contexts?, hide?, layout?, contextLayout?, boundaryLayout?, boundaryLayouts?, contextLevel?,
         contextFoldedWidth?, levels?, explode?   override generation.view (see View below)
         asOf?: string,          the instant `past` / `pastOrPresent` are checked against; default recipe.asOf,
                                 else createdAt
         describe?: (className, path, individual) => SlotDescription | undefined,
                                 the description of a slot for its editor (synthy's describePath, passed by
                                 the host: the converter never imports synthy). Asked for every slot row of a
                                 drawn card, the identity included; a row it leaves undescribed is a GEN-EDIT
                                 warning and stays read-only. Turns `paths` on
         cursor?: number,        the step looked at (see "The cursor" below); with it, the host may pass
         step?: object,          what that step did, synthy's `timeline(g).describe(k)` (else read from the log)
         asAtEnd?: (ref) => string[],  the slots of an instance that show their final value at the cursor,
                                 synthy's `timeline(g).asAtEnd(k, ref)` (else: every slot a later step touches)
                                 — the generation itself then being the state at k: synthy's `t.generationAt(k)`
                                 (or `individuals: t.at(k)`, `checks: t.checksAt(k).checks`, `sameValues:
                                 t.sameValuesAt(k)`, the log whole)
         inexact?: { [key]: string[] },  the same for every instance at once, synthy's `t.inexactAt(k)` (keys as
                                 synthy writes them, `Context.Entity:id` or `Entity:id`)
         notKnown?: { [key]: string[] } | [{ target, path }],  the slots a fork could not hold as of its step (synthesis'
                                 `fork(...).notKnown`, R12.7): they keep the original's final value. Marked `known: false`
                                 at any step, the last included, with their own words (diagram.texts.notKnown)
         absent?: { notYet, gone },  synthy's `t.absentAt(k)`: what a reference names that the state at k does not
                                 hold — not created yet (its ghost "not created yet", `data.notYet`) or deleted on
                                 or before k (its ghost "removed", `data.gone`); else read from the log
         paths?: boolean,        every row that shows a slot carries its slot `path` (default: on with
                                 `describe`, else off — the output is then the one drawn before editing)
         run?: { due, fork?: { at, after }, next? },  the host runs the model from this diagram (DERIVED-DIAGRAMS.md
                                 §13): `diagram.run` with what is due, the fork from a past step, every word, and
                                 the external events a reader may inject with their fields
         operations?: (ref) => OperationsOnResult,  what an instance can do now, synthesis' interpreter.operationsOn
                                 on the state drawn; asked only by `menuOf`, for the card whose menu opens and the
                                 instances its offers act on — never while converting
         org?, modelId?, name?,  ids and title of the DiagramFile (defaults below)
         classRefs?: { [className]: { modelId, elementId } },  else derived as the app's parser names classes
         kinds?: object          KINDS table; default the global KINDS when app.js is loaded, else KINDS_FALLBACK
       }
     checkGeneration(generation, domain, options) → diagnostics   the same checks, nothing drawn
     indexModel(domain) → { resolve, classOf, typeOf, contexts, … }  the class index both use
     keyOf(ref | individual) → "<Entity>:<id>"
     sameValue(a, b) → boolean   whether two values are the same (GENERATION-METAMODEL.md, Same value)
     KINDS_FALLBACK, LAYOUT

   A diagnostic is { severity: "error" | "warning", kind, code, where, message }. `kind` says what it is
   about: "structure" — the generation does not fit the model (an unknown entity, slot or member, a value
   of the wrong kind, an enum literal that is no member, a class a reference does not accept) or breaks a
   rule of the document (duplicates, step numbering, a check or step about nothing held): no edit may
   make one; "rule" — a rule of the model is broken (a field constraint, a uuid's format, a cardinality, a
   history that is not a walk of the machine, same values no longer equal): an edit may, and the check
   shows it as not holding; "view" — about what is drawn (`view` entries naming nothing, a lens root not
   held, a row the host left undescribed). Option `rules: false` (the host evaluates the rules itself, as
   the instance pane does with synthy) neither evaluates nor reports the "rule" ones; a build keeps them.
   `where` is an instance key
   (<Entity>:<id>), a slot path under it, `log[i]`, `checks[i]`, `sameValues[i]` or `view.<key>`
   (`log`, `checks`, `sameValues` and `individuals` are 0-based array indexes; slot paths are 1-based).

   Everything the diagram shows that is not a value comes from the model. The
   slots of a card are the class's fields in its order, then its references,
   then its owned collections (in the order of `entities { … }`); types, enum
   members, value-type members and the state machine are the model's. The
   generation is checked against it, and what does not fit is a diagnostic:
   unknown entity, slot or member; a value of the wrong type; an enum literal
   that is not a member; a broken field constraint (required, pattern, min, max,
   range, minLength, maxLength, past, pastOrPresent, unique — `future` and
   `futureOrPresent` hold when a value is set, so a snapshot cannot check them);
   a reference to an instance of a class the reference does not accept (a
   read-only projection accepts an instance of the context it is sourced from:
   the arrow then goes straight to the source of truth); a reference cardinality
   not met; a history that is not a walk of the class's first machine or that
   does not end in the instance's state; an owned part that is not a declared
   child; the rules of the document (§ "Rules of the document": duplicate
   individuals, step numbering, `at` order, `causedBy`, `patch`); a check, step
   or same value about an instance the document does not hold; same values that
   are not equal.

   Reading the generation.
     - Individuals are walked in document order, owned parts inside their owner.
       A reference whose target is a value type (`lines : OrderLine 1..N`) is an
       owned collection of plain objects: each element is drawn as a value
       instance `<Value>:<owner key>#<position>` inside the owner's boundary. A
       field typed `list<Value>` stays one row of text.
     - A reference whose target is a child entity the aggregate declares
       (`entities { OrderLine }` with `lines : OrderLine 1..N`) names that owned
       collection (the contract's Individual): its parts are nested individuals,
       drawn as owned cards of their own identity, in the reference's place among
       the slots; written as { $ref, id } they are refused (GEN-OWNED). A
       reference to an entity outside the aggregate stays a reference.
     - Owned child entities may sit in slots the model does not name (`entities {
       Shipment }`): as the contract says, a collection is recognised by
       what it holds — any slot holding individuals of a declared child is that
       child's collection; an empty list goes to the one child no other slot
       holds, or to the child its name starts with.
     - `$count` { slot: n } is the size of an owned collection held in part: the
       row reads "12, dont 1 ici" / "5, hors de la vue" (fr), "12 lines,
       1 here" (en). Without it a list is complete.
     - A uuid field (or member of an owned value) whose value is the `$id` of
       exactly one individual of the document is drawn as a reference to it
       (`Payment.orderId`, `OrderLine.productId`).
     - `$text` overrides the text of a slot by path: `total`, `pricing.rate`,
       `lines[1]` (an element of a list, 1-based, as a check's `path`).
     - `$description` is the hover text of a ghost, and of a card's head.
     - `$label` names the card; left out, the first non-empty text field (or
       value member) named name | title | label | reference | number | code |
       email, else "<entity> #<id8>" (as instances-to-diagram.js).
     - A slot the document leaves out is unknown, not null: its row reads "—"
       with an "unknown" title. A `$partial` individual shows only what it holds.
     - History rows are the `log` steps about the instance that carry a
       `transition`, in log order (left `from → to`, right the instant as written,
       title the step's `operation`, else the machine's label for the transition);
       check rows are the `checks` about it — on the card of the element of an
       owned collection a check's `path` names (`lines[2]`, `lines[2].total`) when
       that element is drawn, on the card of an exploded value slot it names
       (`totalAmount.amount`), else on the instance's.
     - Slot paths (`$text`, a check's `path`, the `pairs` of a same value,
       `view.hide`) are spelled as the contract's "Convention" says: members
       joined by dots, list elements in brackets counted from 1.
     - Paths on rows (`paths`, or `describe`): the identity row and every slot
       row carry `path`, from the instance the card edits — the card's own
       individual, or for an element of a value collection (`OrderLine:<order>#2`)
       and an exploded value (`Money:<order>.totalAmount`) the instance whose slot
       it is, named by the card's `data.instance` (`lines[2].quantity`,
       `totalAmount.amount`). A reference that takes several targets is a list:
       its rows are `officiels[1]`, `officiels[2]`. A check row carries the
       check's `enforcement` (rejection | compensation | alert) when it has one.
       A field's own constraint that holds (`source.kind: "constraint"`) is no
       row of its own: those of a card fold into one cap row at the end of its
       checks, "+ N field constraints hold…" (fr "+ N contraintes de champ
       respectées…", cls more), its title listing them; a broken one is a row.
       A precondition whose `source.name` is "<Class>.<operation>.<precondition>"
       names the operation it guards: "{ label · before “operation” }" (fr
       "· avant « operation »"); one that does not hold says the refusal it
       announces, "{ label · “operation” would be refused }", `val: "refuses"`,
       no band (it is not a broken rule); one without an operation is drawn as
       written.
     - Editing (`describe`), as DERIVED-DIAGRAMS.md §11 "What the converter
       puts on a card" says: a described row carries `slot`, the description
       without `path` and `name` (members keep their name) plus the raw `value`
       in the individual's spelling (`null` when empty, absent when not held,
       absent too for a collection of child entities, whose elements are cards
       and targets of their own); the rows of a reference that takes several
       targets are described as the whole reference (`officiels`), `value` the
       list (synthy describes the position itself as `editedBy` the whole
       reference, with no operation of its own: the row needs the whole one);
       `reference.accepts` is synthy's, as given (for a read-only entity it lists
       its source context's classes, with `sourcedFrom`). Element and exploded cards carry `data.instance` and `data.path`
       (`lines[2]`, `totalAmount`); every card and ghost `data.of`, and
       `data.context` when the class name is ambiguous. A `references` edge whose
       row can be relinked carries `data.path`. Instance cards declare
       Duplicate and Delete (`edit: { op }`), a boundary one "add" per owned
       collection of its root that can grow (`edit: { op: "add", path, holds, of }`).

   What is drawn: options, else `generation.view`, else a default.
     - Lens: `lens.roots` + `depth`, or `entity` + `count`, or `view.lens`;
       default for a story: every individual (each top-level one is a root);
       a dataset without one throws (name roots, or an entity and a count).
       Roots are drawn in full, their owned parts in full inside their boundary
       (transitively). An outgoing reference within `depth` hops is a full card,
       past it a ghost; an incoming one within `depth` is a full card (at most 12
       per class and slot), past it not drawn. A `$partial` individual and a
       reference to an instance the document does not hold are ghosts.
       Owned collections of a non-root card show their count only.
     - View (also the option names): `contexts` [{ context, name, subtitle?,
       level?, layout?, foldedWidth? }] draws each listed bounded context as an
       outer group `context:<Context>` around its instances, in that order;
       `contextLayout`, `contextLevel`, `contextFoldedWidth` apply to all of them;
       `layout` overrides the top-level hint, `boundaryLayout` the hint inside
       every aggregate boundary, `boundaryLayouts` { key: hint } the hint of one;
       `hide` { key: [slot] } folds slots behind « + N … »; `explode` { key:
       [value slot] } draws a value slot as a card of its own; `levels` { node id:
       1 | 2 | 3 } sets authored fold levels of boundaries; `locale` the texts;
       `timeZone` the zone instants are shown in; `formats` { type | "Class.slot":
       format } how values read: a template over a value's members
       ("{number} / {year}") or a named format for a number ("duration",
       "duration:s", "money:EUR", "unit:m"; see Formats below). A slot's format
       wins over its type's, an instance's `$text` over both; display only.

   Shapes (§9). Element and node ids `<Entity>:<id>`; boundaries
   `boundary:<root key>`; ghosts `ghost:<key>`; context groups
   `context:<Context>` (no modelRef: a context is not an instance). Model id
   `<org>.instances.<generation name>` for a story's default view, else
   `<org>.instances.<generation name>.<root slug>`; org = options.org, else
   `generation.model.id`, else the model file's stem. Layout hint: dagre LR,
   groupHeader 44, groupPadding 14, handles auto, overridden by `view.layout`.
   A folded boundary is 320 px wide (the width of a card). Edges: `owns` first,
   last-first (dagre stacks the targets of a node in the reverse of the order
   their edges were added, so the parts read top to bottom in the order the
   aggregate declares them), then the others. A `same-value` edge runs in the
   direction of the reference joining the pair, when there is one.

   The cursor (MODEL_TO_INSTANCES.md phase 5). Option `cursor: k` (else
   `view.cursor`; 0 is before the first step) draws the generation as of step k,
   read from its own log (the walk is still checked on all of it, so the
   diagnostics do not move): each card's history rows up to k; its state badge
   and the state field's row at k (exact at every step, decision 17); no card
   for an instance a later step creates (nor for what it owns), a reference to
   it drawn as its ghost, "not created yet at step k"; an instance a step at or
   after k removed drawn from that step's `removed`; `exact: false` on the slot
   rows of an instance a later step touches (their values are the final ones),
   never on its state or identity. A cursor on the last step, or none, draws the
   generation as it stands. `stateAt` is the one place that decides which steps
   and which values a card shows: the state at the cursor computed by a host
   (synthy's "generation at k") is passed as the generation itself.
   With the option (a host stepping, not a saved view), `diagram.step`
   (DERIVED-DIAGRAMS.md §12) says what step k did, in this diagram's node ids
   and row keys: step, of, at, kind, outcome, title (the operation; the event;
   the projection refreshed; the edit), command, about, transition, rejection,
   events, cause { step, event, from } (the causing step's instance, drawn as a
   ghost when the lens does not hold it), changed (each change on the row whose
   path is the longest prefix of its path; a whole element, its card; the
   transition, the state field's row), created, removed, exact. Absent at 0.
   An interpreter's exact step says more, and the record carries it: `transitions`
   (several, each on its instance: `about` the node of another instance, whose
   state row is marked changed), the rejection's `kind`, `unknown`,
   `unresolved`, `notHeld`, `also` and `errorEvent`, `probe` (a refusal with no
   consequence), `via` for an event step (delivery: an external event a step
   raised; injection: one nothing caused; clock: a temporal event), `defects`,
   `alerted` (the nodes whose alert-level invariant broke), `calls` (`by`: what
   answered each, a default stub, a written one, nothing), `returned`, and `given` (node → row key →
   default | stub, the rows whose value the model did not compute).
   Option `undecided` (the host's list of rules it could not decide: rule,
   source, about, reason) draws each as a row `val: "undecided"` on the cards of
   its instances, unless the document has a check of that rule. Two checks of
   one instance of the same kind whose names are equal, or one ends with the
   other after a dot (a qualified `source.name`), are one rule: drawn once.
   Every word the reader reads about the step comes from the file, in the
   generation's language (`locale`): `diagram.step.texts`, the callout part by
   part (head, refused, why, reason, transition, events, position, at, after,
   folded), and, in every file drawn at a cursor (the option's or the view's,
   0 included), `diagram.texts`, the words of the marks (the ≈ legend line and
   tooltip, the tags of a created card, of a ghost not created yet or removed,
   and their legend lines, the cause link's legend line). The engine composes
   none of them. */

"use strict";

const SpecyGenerationDiagrams = (() => {

  /* ---- Kind registry fallback — a copy of KINDS in app.js / domain-to-diagram.js ---- */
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

  const LAYOUT = { engine: "dagre", rankdir: "LR", nodesep: 26, ranksep: 90, groupHeader: 44, groupPadding: 14, handles: "auto" };
  const MAX_SLOTS = 14, MAX_HISTORY = 8, MAX_ROOTS = 12, MAX_INCOMING = 12;
  /* a folded boundary is as wide as the cards around it (§9: instance cards are 320 px wide) */
  const BOUNDARY_FOLDED_WIDTH = 320;
  const LABEL_WORDS = ["name", "title", "label", "reference", "number", "code", "email"];
  const FORMAT_KEYS = new Set(["$entity", "$id", "$context", "$label", "$partial", "$description", "$text", "$count"]);
  const VIEW_KEYS = ["contexts", "hide", "layout", "contextLayout", "boundaryLayout", "boundaryLayouts", "contextLevel", "contextFoldedWidth",
    "levels", "explode", "formats"];
  const KIND_OF = { "entity": "entity", "aggregate": "aggregate", "read-only-entity": "readonly-entity", "readonly-entity": "readonly-entity", "value": "value", "enum": "enum" };
  const ENTITY_KINDS = new Set(["entity", "aggregate", "readonly-entity"]);
  const TEXT_TYPES = new Set(["string", "text", "uuid", "duration", "time"]);
  const INT_TYPES = new Set(["int", "long", "integer"]);
  const DECIMAL_TYPES = new Set(["decimal", "double", "float", "number"]);
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const DATE = /^\d{4}-\d{2}-\d{2}$/;
  const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
  const ZONE = /(Z|[+-]\d{2}:?\d{2})$/;
  const THIN = " ";

  /* ============ small helpers ============ */

  const isNil = v => v === null || v === undefined;
  const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  const isObject = v => !!v && typeof v === "object" && !Array.isArray(v);
  const isIndividual = v => isObject(v) && has(v, "$entity");
  const isRef = v => isObject(v) && has(v, "$ref");
  const lowerFirst = s => (s ? s[0].toLowerCase() + s.slice(1) : s);
  const words = s => String(s || "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  const idText = id => String(isNil(id) ? "" : id);
  const idPrefix = id => idText(id).slice(0, 8);
  const slug = s => String(s == null ? "" : s).trim().replace(/[:/]+/g, ".").replace(/\s+/g, "-").replace(/[^\w.\-]+/g, "-");
  /* a key as synthy writes it (Synthy.markOf: `Context.Entity:id` when the individual has a context) → the
     converter's `Entity:id` */
  const fromMark = k => { const t = String(k), i = t.indexOf(":"); if (i < 0) return t; const head = t.slice(0, i); return head.slice(head.lastIndexOf(".") + 1) + t.slice(i); };
  const keyOf = x => (isIndividual(x) ? `${x.$entity}:${idText(x.$id)}` : isRef(x) ? `${x.$ref}:${idText(x.id)}` : String(x));
  const plural = (n, name) => {
    if (n !== 1 || !/s$/i.test(name)) return `${n} ${name}`;
    if (/ies$/i.test(name)) return `${n} ${name.slice(0, -3)}y`;
    if (/(ses|xes|zes|ches|shes)$/i.test(name)) return `${n} ${name.slice(0, -2)}`;
    return `${n} ${name.slice(0, -1)}`;
  };
  const stripZone = at => String(at).replace(ZONE, "");
  /* two values are the same (GENERATION-METAMODEL.md, Same value): equal as JSON values, decimals at the
     precision they are written with (two numbers within half a millionth, Check); and two scalars of
     different kinds when they are written the same (214 and "214", true and "true"; 110 and "110.00" are
     not). A number is written as JSON writes it: a document parsed from `1.10` holds the number 1.1.
     Objects and lists are the same member by member; null only as null */
  const HALF_A_MILLIONTH = 5e-7 + 1e-12;
  const isScalar = v => typeof v === "string" || typeof v === "number" || typeof v === "boolean";
  function sameValue(a, b) {
    if (a === null || b === null || a === undefined || b === undefined) return a === b || (isNil(a) && isNil(b));
    if (typeof a === "number" && typeof b === "number") return a === b || Math.abs(a - b) <= HALF_A_MILLIONTH;
    if (isScalar(a) && isScalar(b)) {
      if (typeof a === typeof b) return a === b;
      const written = v => (typeof v === "string" ? v : JSON.stringify(v));
      return written(a) === written(b);
    }
    if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
    if (isObject(a) && isObject(b)) {
      const ka = Object.keys(a), kb = Object.keys(b);
      return ka.length === kb.length && ka.every(k => has(b, k) && sameValue(a[k], b[k]));
    }
    return false;
  }
  /* a slot path (GENERATION-METAMODEL.md "Convention"): members joined by dots, a list element by its
     position in brackets counted from 1 — "lines[2].total" → [{ name: "lines", index: 2 }, { name: "total" }];
     null when it is not one */
  const parsePath = p => {
    const segs = [];
    for (const part of String(p).split(".")) {
      const m = /^([^.[\]]+)(?:\[(\d+)\])?$/.exec(part);
      if (!m || (m[2] !== undefined && Number(m[2]) < 1)) return null;
      segs.push(m[2] !== undefined ? { name: m[1], index: Number(m[2]) } : { name: m[1] });
    }
    return segs.length ? segs : null;
  };
  function parseCardinality(raw) {
    const m = /^(\d+|N|\*)\.\.(\d+|N|\*)$/i.exec(String(raw == null ? "1..1" : raw).trim());
    if (!m) return { min: 1, max: 1 };
    const num = s => (/^\d+$/.test(s) ? Number(s) : Infinity);
    return { min: Number.isFinite(num(m[1])) ? num(m[1]) : 0, max: num(m[2]) };
  }

  /* ============ texts by locale ============ */

  const wallDate = iso => /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso));
  const wallTime = iso => /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(iso));
  const TEXTS = {
    fr: {
      bool: b => (b ? "oui" : "non"),
      date: iso => { const m = wallDate(iso); return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso); },
      dateTime: iso => { const m = wallTime(iso); return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : TEXTS.fr.date(iso); },
      decimal: n => n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 6 }),
      none: "(aucun)",
      more: n => `+ ${n} autre${n > 1 ? "s" : ""}…`,
      earlier: n => `+ ${n} avant…`,
      notSet: "non renseigné",
      unknown: "non détenu par le document",
      owned: (n, drawn) => (n === drawn ? String(n) : drawn ? `${n}, dont ${drawn} ici` : `${n}, hors de la vue`),
      ownedTitle: (name, type, drawn) => `${name}: ${type}` + (drawn ? ` (${drawn} dessiné${drawn > 1 ? "s" : ""})` : " (hors de la vue)"),
      ghostTitle: (label, cls) => `${label} — hors de la vue (une instance de ${cls})`,
      notYetTitle: (label, cls, k) => `${label} — pas encore créé à l'étape ${k} (une instance de ${cls})`,
      goneTitle: (label, cls, k) => `${label} — supprimé à l'étape ${k} ou avant (une instance de ${cls})`,
      context: "Contexte",
      duplicate: "Dupliquer",
      remove: "Supprimer",
      addTo: slot => `Ajouter dans ${slot}`,
      neighbourhood: label => `${label} et son voisinage`,
      sideBySide: (n, cls) => `${n} ${cls} côte à côte`,
      refreshed: (what, from) => (from ? `${what} rafraîchi depuis ${from}` : `${what} rafraîchi`),
      constraintsHold: n => (n > 1 ? `+ ${n} contraintes de champ respectées…` : "+ 1 contrainte de champ respectée…"),
      guards: op => ` · avant «\u202F${op}\u202F»`,
      refuses: op => ` · «\u202F${op}\u202F» serait refusé`,
      /* a timeline (DERIVED-DIAGRAMS.md §12): the callout of the step, part by part, and the words of its marks */
      edited: (op, path) => { const verb = { set: "modifier", add: "ajouter dans", remove: "supprimer", relink: "relier" }[op]; return verb ? `${verb}${path ? " " + path : ""}` : "modification"; },
      step: {
        head: { event: t => `${t} reçu`, edit: t => `modification à la main\u00A0: ${t}` },
        refused: state => (state ? `refusé dans l'état ${state}` : "refusé"),
        why: (precondition, condition) => [precondition, condition].filter(Boolean).join("\u00A0: "),
        reason: r => `«\u202F${r}\u202F»`,
        transition: (machine, from, to) => `${machine ? machine + "\u00A0: " : ""}${from || "?"} → ${to || "?"}`,
        position: (k, n) => `étape ${k} sur ${n}`,
        after: (event, k) => (event ? `après ${event}` : `après l'étape ${k}`),
        folded: "dans cette boîte",
        /* exact steps (operation semantics): how an event arrived, why a command was refused, what else the step did */
        via: { delivery: t => `${t} livré`, injection: t => `${t} injecté`, clock: t => `${t} échu` },
        refusedBy: {
          malformed: () => "refusé\u00A0: arguments mal formés", "no-target": () => "refusé\u00A0: aucune cible désignée",
          "not-found": () => "refusé\u00A0: l'instance n'existe pas",
          "not-in-state": st => (st ? `refusé\u00A0: aucune transition ne quitte ${st} sur cette opération` : "refusé\u00A0: aucune transition sur cette opération"),
          "transition-precondition": () => "refusé\u00A0: chaque transition possible a une condition fausse",
          invariant: () => "refusé\u00A0: un invariant serait rompu", constraint: () => "refusé\u00A0: une contrainte de champ serait rompue",
          callee: () => "refusé\u00A0: une opération appelée a été refusée", "service-failure": () => "refusé\u00A0: le service a échoué",
          "stub-error": () => "refusé\u00A0: le stub a rompu son contrat",
        },
        unknown: (unresolved, notHeld) => `non décidée\u00A0: ${[...unresolved.map(x => `${x} non résolu`), ...notHeld.map(x => `${x} non détenu`)].join(" ; ") || "une valeur lue n'est pas connue"}`,
        also: (p, c) => `aussi\u00A0: ${p}${c ? " — " + c : ""}`,
        errorEvent: e => `⇢ ${e}`,
        transitionOf: (who, machine, from, to) => `${machine} (${who})\u00A0: ${from || "?"} → ${to || "?"}`,
        defect: (code, message) => `${code}\u00A0: ${message}`,
        alert: (invariant, description, who) => `${invariant}${description ? `\u00A0: ${description}` : ""}${who ? `, sur ${who}` : ""}`,
        call: (target, by, result, file) => `${target}${result !== undefined ? ` → ${result}` : ""}, ${by === "stub" && file ? `répondu par ${file}` : { default: "répondu par le stub par défaut", stub: "répondu par un stub écrit", none: "rien n'a répondu" }[by]}`,
        returned: v => `a renvoyé ${v}`,
        probe: "une sonde\u00A0: refusée exprès, sans conséquence",
      },
      marks: { notKnown: "◌ non connue à cette étape", notKnownTitle: "Non connue à cette étape\u00A0: la valeur à la fin du journal",
        inexact: "≈ valeur à la fin du journal, inexacte à cette étape", inexactTitle: "Inexacte à cette étape\u00A0: la valeur à la fin du journal",
        created: "nouveau", notYet: "pas encore", notYetLegend: "pas encore créé", gone: "supprimé", goneLegend: "supprimé plus tôt", causedBy: "causé par",
        givenDefault: "valeur donnée par défaut", givenStub: "valeur donnée par un stub", alerted: "alerte levée à cette étape",
        undecided: "? non décidée", undecidedTitle: "Non décidée\u00A0: une valeur qu'elle lit n'est pas détenue" },
      /* running the model from the diagram (DERIVED-DIAGRAMS.md §13) */
      run: {
        step: "Pas suivant", stepTitle: next => (next ? `Faire la prochaine chose due\u00A0: ${next}` : "Rien n'est dû"),
        runUntilQuiet: "Exécuter jusqu'à ce que rien ne soit dû",
        runUntilQuietTitle: "Faire ce qui est dû maintenant, et ce que cela rend dû, sans avancer l'horloge",
        counting: "…", countingTitle: "Compte de ce qui est dû…",
        /* what a generator's history armed and never ran: not due, run only by choice */
        undone: n => `${n.toLocaleString("fr-FR")} ${n > 1 ? "laissés" : "laissé"} en suspens par le générateur`,
        undoneTitle: "Réactions, échéances et rafraîchissements que l'historique du générateur a armés et jamais exécutés. Ils ne sont pas dus : ne les exécutez que pour voir ce qu'ils auraient fait.",
        runUndone: "Exécuter le suivant",
        giveFirst: what => `à choisir d'abord : ${what.join(", ")}`, refresh: e => `Rafraîchir ${e}`,
        stubSaid: (ours, theirs) => `${ours} : ${theirs}`,
        undoneNext: (what, about, at, after) => `${what}${about ? ` · ${about}` : ""}${at ? `, dû le ${at}` : ""}${after ? ` (après ${after})` : ""}`, due: n => (n > 1 ? `${n} à faire` : "1 à faire"), quiet: "rien n'est dû",
        fork: (at, after) => `Agir depuis l'étape ${at} crée une nouvelle génération\u00A0: ${after > 1 ? `les ${after} étapes suivantes sont mises` : "l'étape suivante est mise"} de côté.`,
        forkGo: "Bifurquer et agir", cancel: "Annuler", operations: "Opérations", create: "Nouveau", compensate: "Pour la rétablir", inject: "Injecter un événement externe",
        submit: "Exécuter", filled: "donné par la carte", required: "requis",
        broken: agreement => `${agreement} est rompu`, on: (op, who) => `${op} (${who})`,
        /* why a try is refused, on the menu's second line (the entry's ⊘ already says refused) */
        refusedBy: {
          malformed: field => (field ? `${field} est mal formé` : "arguments mal formés"), "no-target": () => "aucune cible désignée",
          "not-found": () => "l'instance n'existe pas",
          "not-in-state": (st, from) => (st ? `impossible depuis l'état ${st}` : "aucune transition sur cette opération") + (from.length ? ` (possible depuis ${from.join(", ")})` : ""),
          "transition-precondition": () => "chaque transition possible a une condition fausse",
          invariant: inv => (inv ? `romprait l'invariant ${inv}` : "romprait un invariant"),
          constraint: (field, c) => (!field ? "romprait une contrainte de champ" : c === "required" || !c ? `${field} est requis` : `${field} : contrainte ${c} non respectée`),
          callee: () => "une opération appelée serait refusée", "service-failure": () => "le service échouerait", "stub-error": () => "le stub romprait son contrat",
        },
        cannot: codes => `ne s'exécute pas${codes ? ` (${codes})` : ""}`,
        narrow: "tapez pour affiner", loading: "…", filledByModel: "donné par le modèle", generated: "généré à l'exécution",
      },
    },
    en: {
      bool: b => (b ? "true" : "false"),
      date: iso => { const m = wallDate(iso); return m ? `${m[1]}-${m[2]}-${m[3]}` : String(iso); },
      dateTime: iso => { const m = wallTime(iso); return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}` : TEXTS.en.date(iso); },
      decimal: n => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 }).replace(/,/g, THIN),
      none: "(none)",
      more: n => `+ ${n} more…`,
      earlier: n => `+ ${n} earlier…`,
      notSet: "not set",
      unknown: "not held by the document",
      owned: (n, drawn, name) => plural(n, name) + (drawn && drawn < n ? `, ${drawn} here` : ""),
      ownedTitle: (name, type, drawn) => `${name}: ${type}` + (drawn ? ` (${drawn} drawn)` : ""),
      ghostTitle: (label, cls) => `${label} — beyond the view (an instance of ${cls})`,
      notYetTitle: (label, cls, k) => `${label} — not created yet at step ${k} (an instance of ${cls})`,
      goneTitle: (label, cls, k) => `${label} — removed at or before step ${k} (an instance of ${cls})`,
      context: "Context",
      duplicate: "Duplicate",
      remove: "Delete",
      addTo: slot => `Add to ${slot}`,
      neighbourhood: label => `${label} and its neighbourhood`,
      sideBySide: (n, cls) => `${n} ${plural(n, cls + "s").replace(/^\d+ /, "")} side by side`,
      refreshed: (what, from) => (from ? `${what} refreshed from ${from}` : `${what} refreshed`),
      constraintsHold: n => (n > 1 ? `+ ${n} field constraints hold…` : "+ 1 field constraint holds…"),
      guards: op => ` · before “${op}”`,
      refuses: op => ` · “${op}” would be refused`,
      edited: (op, path) => (op ? `${op}${path ? " " + path : ""}` : "edit"),
      step: {
        head: { event: t => `${t} arrived`, edit: t => `hand edit: ${t}` },
        refused: state => (state ? `refused in ${state}` : "refused"),
        why: (precondition, condition) => [precondition, condition].filter(Boolean).join(": "),
        reason: r => `“${r}”`,
        transition: (machine, from, to) => `${machine ? machine + ": " : ""}${from || "?"} → ${to || "?"}`,
        position: (k, n) => `step ${k} of ${n}`,
        after: (event, k) => (event ? `after ${event}` : `after step ${k}`),
        folded: "inside this box",
        via: { delivery: t => `${t} delivered`, injection: t => `${t} injected`, clock: t => `${t} came due` },
        refusedBy: {
          malformed: () => "refused: malformed arguments", "no-target": () => "refused: no target designated",
          "not-found": () => "refused: the instance does not exist",
          "not-in-state": st => (st ? `refused: no transition leaves ${st} on this operation` : "refused: no transition on this operation"),
          "transition-precondition": () => "refused: every candidate transition has a false condition",
          invariant: () => "refused: an invariant would break", constraint: () => "refused: a field constraint would break",
          callee: () => "refused: an operation it called was refused", "service-failure": () => "refused: the service failed",
          "stub-error": () => "refused: the stub broke its contract",
        },
        unknown: (unresolved, notHeld) => `not decided: ${[...unresolved.map(x => `${x} unresolved`), ...notHeld.map(x => `${x} not held`)].join("; ") || "a value it reads is not known"}`,
        also: (p, c) => `also: ${p}${c ? " — " + c : ""}`,
        errorEvent: e => `⇢ ${e}`,
        transitionOf: (who, machine, from, to) => `${machine} (${who}): ${from || "?"} → ${to || "?"}`,
        defect: (code, message) => `${code}: ${message}`,
        alert: (invariant, description, who) => `${invariant}${description ? `: ${description}` : ""}${who ? `, on ${who}` : ""}`,
        call: (target, by, result, file) => `${target}${result !== undefined ? ` → ${result}` : ""}, ${by === "stub" && file ? `answered by ${file}` : { default: "answered by the default stub", stub: "answered by a written stub", none: "nothing answered" }[by]}`,
        returned: v => `returned ${v}`,
        probe: "a probe: refused on purpose, no consequence",
      },
      marks: { notKnown: "◌ not known as of this step", notKnownTitle: "Not known as of this step: the value at the end of the log",
        inexact: "≈ value at the end of the log, not exact at this step", inexactTitle: "Not exact at this step: the value at the end of the log",
        created: "new", notYet: "not yet", notYetLegend: "not created yet", gone: "removed", goneLegend: "removed earlier", causedBy: "caused by",
        givenDefault: "value given by default", givenStub: "value given by a stub", alerted: "alert raised at this step",
        undecided: "? not decided", undecidedTitle: "Not decided: a value it reads is not held" },
      run: {
        step: "Step", stepTitle: next => (next ? `Do the next thing due: ${next}` : "Nothing is due"),
        runUntilQuiet: "Run until nothing is due",
        runUntilQuietTitle: "Run what is due now, and what that makes due, without moving the clock forward",
        counting: "…", countingTitle: "Counting what is due…",
        undone: n => `${n.toLocaleString("en-US").replace(/,/g, THIN)} left undone by the generator`,
        undoneTitle: "Reactions, deadlines and refreshes the generator's history armed and never ran. They are not due: run them only if you want to see what they would have done.",
        runUndone: "Run the next one",
        giveFirst: what => `choose the ${what.join(" and the ")} first`, refresh: e => `Refresh ${e}`,
        stubSaid: (ours, theirs) => `${ours}: ${theirs}`,
        undoneNext: (what, about, at, after) => `${what}${about ? ` · ${about}` : ""}${at ? `, due ${at}` : ""}${after ? ` (after ${after})` : ""}`, due: n => `${n} due`, quiet: "nothing is due",
        fork: (at, after) => `Acting from step ${at} forks a new generation: the ${after > 1 ? `${after} steps` : "step"} after it ${after > 1 ? "are" : "is"} set aside.`,
        forkGo: "Fork and act", cancel: "Cancel", operations: "Operations", create: "New", compensate: "To restore it", inject: "Inject an external event",
        submit: "Run", filled: "given by the card", required: "required",
        broken: agreement => `${agreement} is broken`, on: (op, who) => `${op} (${who})`,
        refusedBy: {
          malformed: field => (field ? `${field} is malformed` : "malformed arguments"), "no-target": () => "no target designated",
          "not-found": () => "the instance does not exist",
          "not-in-state": (st, from) => (st ? `not possible from ${st}` : "no transition on this operation") + (from.length ? ` (possible from ${from.join(", ")})` : ""),
          "transition-precondition": () => "every possible transition has a false condition",
          invariant: inv => (inv ? `would break the invariant ${inv}` : "would break an invariant"),
          constraint: (field, c) => (!field ? "would break a field constraint" : c === "required" || !c ? `${field} is required` : `${field}: ${c} not met`),
          callee: () => "an operation it calls would be refused", "service-failure": () => "the service would fail", "stub-error": () => "the stub would break its contract",
        },
        cannot: codes => `cannot run${codes ? ` (${codes})` : ""}`,
        narrow: "type to narrow", loading: "…", filledByModel: "given by the model", generated: "generated when run",
      },
    },
  };

  /* the transitions a step took: `transition` (on the step's instance) or `transitions` (several, each naming its
     instance when it is not the step's), each with its instance as `about` (Generation, Exact steps) */
  const transitionsOf = s => (!s ? [] : isObject(s.transition) ? [Object.assign({}, s.transition, { about: s.about })]
    : Array.isArray(s.transitions) ? s.transitions.filter(isObject).map(tr => Object.assign({}, tr, { about: tr.about || s.about })) : []);

  /* an instant at its wall time in a time zone, as "YYYY-MM-DDTHH:MM"; a text that is not an instant with an
     offset (or Z) as written */
  const zoneFormats = {};
  const wallIn = (iso, tz) => {
    const s = String(iso);
    if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?([Zz]|[+-]\d{2}:\d{2})$/.test(s) || Number.isNaN(Date.parse(s))) return s;
    const fmt = zoneFormats[tz] || (zoneFormats[tz] = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }));
    const p = Object.fromEntries(fmt.formatToParts(new Date(Date.parse(s))).map(x => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  };
  const inZone = (T, tz) => (tz ? Object.assign({}, T, { dateTime: iso => T.dateTime(wallIn(iso, tz)) }) : T);

  /* ============ formats (view.formats): how a value reads ============
     A template (a text holding "{member}", "{member.member}") over the members of a value, each written as the
     diagram writes it; or a named format for a number:
       duration[:ms|:s]  a duration held in milliseconds (the default) or seconds: m:ss.mmm, h:mm:ss.mmm past an
                         hour (m:ss, h:mm:ss for seconds); the same in every language
       money:<ISO 4217>  an amount in a currency: fr 1 234,50 €, en €1 234.50 (the currency's own decimals)
       unit:<symbol>     a quantity in a unit: fr 1 650 m, en 1 650 m
     A space before a symbol does not break; digits are grouped as the diagram's other numbers are (fr: a
     narrow no-break space, en: a space). A named format on a value of one member formats that member. */
  const LOCALE_TAGS = { fr: "fr-FR", en: "en-US" };
  const CURRENCIES = typeof Intl.supportedValuesOf === "function" ? new Set(Intl.supportedValuesOf("currency")) : null;
  const NAMED_FORMAT = /^(?:duration(?::(ms|s))?|money:([A-Z]{3})|unit:(\S.*))$/;
  const numberFormats = {};
  const numberParts = (tag, opts, n, locale) => {
    const k = tag + JSON.stringify(opts);
    const fmt = numberFormats[k] || (numberFormats[k] = new Intl.NumberFormat(tag, opts));
    return fmt.formatToParts(n).map(p => (p.type === "group" && locale !== "fr" ? THIN : p.value)).join("");
  };
  /* undefined when the spec is no named format or the value no finite number */
  function namedFormat(spec, n, locale) {
    const m = NAMED_FORMAT.exec(spec);
    if (!m || typeof n !== "number" || !Number.isFinite(n)) return undefined;
    const tag = LOCALE_TAGS[locale] || LOCALE_TAGS.en;
    if (spec.startsWith("duration")) {
      const seconds = m[1] === "s", sign = n < 0 ? "-" : "", ms = Math.round(Math.abs(seconds ? n * 1000 : n));
      const h = Math.floor(ms / 3600000), min = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
      const p2 = x => String(x).padStart(2, "0");
      return sign + (h ? `${h}:${p2(min)}` : String(min)) + `:${p2(s)}` + (seconds ? "" : `.${String(ms % 1000).padStart(3, "0")}`);
    }
    if (m[2]) return numberParts(tag, { style: "currency", currency: m[2] }, n, locale).replace(/ /g, "\u00A0");
    return `${numberParts(tag, { maximumFractionDigits: 6 }, n, locale)}\u00A0${m[3]}`;
  }

  /* ============ the model ============ */

  /* Every enum, value, entity, aggregate and read-only entity, by "<Context>/<Name>" and by bare
     name, wherever it is declared (organization > context > module, top-level contexts or
     modules, definitions written directly under a context or at the root). A bare name
     resolves in the asking context first, then organization-wide when it is unique. */
  function indexModel(domain) {
    const classes = new Map(), byName = new Map(), contexts = new Map();
    const add = (def, where) => {
      if (!def || typeof def.name !== "string") return;
      const kind = KIND_OF[def.kind];
      if (!kind) return;
      const hit = Object.assign({ def, kind }, where);
      const k = `${where.context || ""}/${def.name}`;
      if (classes.has(k)) return;
      classes.set(k, hit);
      if (!byName.has(def.name)) byName.set(def.name, []);
      byName.get(def.name).push(hit);
    };
    const visitDefs = (defs, where) => {
      for (const list of Object.values(defs || {})) if (Array.isArray(list)) for (const def of list) add(def, where);
    };
    const visitModule = (m, where) => visitDefs(m && m.definitions, Object.assign({}, where, { module: m && m.name }));
    const visitContext = (ctx, where) => {
      if (!ctx) return;
      const w = Object.assign({}, where, { context: ctx.name, shortname: ctx.shortname || ctx.name });
      contexts.set(ctx.name, ctx);
      visitDefs(ctx.definitions, w);
      for (const m of ctx.modules || []) visitModule(m, w);
    };
    const d = domain || {};
    for (const org of d.organizations || []) for (const ctx of org.contexts || []) visitContext(ctx, { org: org.name });
    for (const ctx of d.contexts || []) visitContext(ctx, {});
    for (const m of d.modules || []) visitModule(m, {});
    visitDefs(d.definitions, {});

    const resolve = (name, context) => classes.get(`${context || ""}/${name}`)
      || ((byName.get(name) || []).length === 1 ? byName.get(name)[0] : undefined);
    const ambiguous = name => (byName.get(name) || []).length > 1;
    /* "list<Secteur>" → { coll: true, name: "Secteur" } */
    const typeOf = text => {
      const t = String(text == null ? "" : text).trim();
      const m = /^(list|set)<(.+)>$/.exec(t);
      if (m) return { coll: true, name: m[2].trim() };
      if (/^map<.+>$/.test(t)) return { map: true, name: t };
      return { name: t };
    };
    const isPrimitive = name => TEXT_TYPES.has(name) || INT_TYPES.has(name) || DECIMAL_TYPES.has(name)
      || ["boolean", "date", "datetime", "json"].includes(name);
    /* the enum field a machine drives: the first enum field whose members cover every state */
    const stateFieldOf = (hit, sm) => {
      const states = (sm.states || []).map(s => s.name);
      for (const t of sm.transitions || []) for (const s of [t.from, t.to]) if (s && s !== "[*]" && !states.includes(s)) states.push(s);
      for (const f of hit.def.fields || []) {
        const c = resolve(typeOf(f.type).name, hit.context);
        if (!c || c.kind !== "enum") continue;
        const members = new Set((c.def.values || []).map(x => x.name));
        if (states.every(s => members.has(s))) return f;
      }
      return undefined;
    };
    return { classes, byName, contexts, resolve, ambiguous, typeOf, isPrimitive, stateFieldOf };
  }

  /* ============ the generation, read against the model ============ */

  /* what a diagnostic is about (its `kind`): the structure — the generation does not fit the model, or
     breaks a rule of the document — which no edit may make; a rule of the model — a constraint, a
     cardinality, a history that is not a walk of the machine, two same values no longer equal — which
     an edit may break (the Patch: free with the rules, bound by the structure); or the view — what is
     drawn, not the data. A code whose cases differ passes the kind at the call */
  const KIND_OF_CODE = {
    "GEN-INDIVIDUAL": "structure", "GEN-CONTEXT": "structure", "GEN-ENTITY": "structure", "GEN-DUPLICATE": "structure",
    "GEN-OWNED": "structure", "GEN-REF": "structure", "GEN-SLOT": "structure", "GEN-TYPE": "structure", "GEN-ENUM": "structure",
    "GEN-LOG": "structure", "GEN-CHECK": "structure", "GEN-COUNT": "structure", "GEN-TEXT": "structure",
    "GEN-CONSTRAINT": "rule", "GEN-CARDINALITY": "rule", "GEN-HISTORY": "rule", "GEN-SAME": "rule",
    "GEN-VIEW": "view", "GEN-LENS": "view", "GEN-EDIT": "view",
  };

  function analyse(g, domain, o) {
    const diagnostics = [];
    /* `rules: false`: the host evaluates the model's rules itself (synthy's checks): they are neither
       evaluated nor reported here, only the structure and the view */
    const rulesOn = o.rules !== false;
    const diag = (code, where, message, severity, kind) => {
      const k = kind || KIND_OF_CODE[code] || "structure";
      if (k === "rule" && !rulesOn) return;
      diagnostics.push({ severity: severity || "error", kind: k, code, where, message });
    };
    const model = indexModel(domain);
    const view = Object.assign({}, g.view || {});
    for (const k of VIEW_KEYS) if (has(o, k) && o[k] !== undefined) view[k] = o[k];
    const locale = o.locale || view.locale || "en";
    let timeZone = o.timeZone || view.timeZone;
    if (timeZone) try { new Intl.DateTimeFormat("en", { timeZone }); } catch (e) {
      diag("GEN-VIEW", o.timeZone ? "options.timeZone" : "view.timeZone", `unknown time zone "${timeZone}": instants are shown as written`, "warning");
      timeZone = undefined;
    }
    const T = inZone(TEXTS[locale] || TEXTS.en, timeZone);
    /* view.formats: by "Class.slot", else by the slot's type; checked once the model is indexed */
    const formats = isObject(view.formats) ? view.formats : {};
    const formatOf = (owner, field, typeName) => {
      const f = has(formats, `${owner}.${field}`) ? formats[`${owner}.${field}`] : has(formats, typeName) ? formats[typeName] : undefined;
      return typeof f === "string" && f ? f : undefined;
    };
    for (const [k, spec] of Object.entries(formats)) {
      const where = `view.formats["${k}"]`;
      if (typeof spec !== "string" || !spec) { diag("GEN-VIEW", where, "a format is a text: a template or a named format", "warning"); continue; }
      if (!spec.includes("{") && !NAMED_FORMAT.test(spec)) diag("GEN-VIEW", where, `"${spec}" is no template and no named format (duration, duration:s, money:<ISO 4217>, unit:<symbol>)`, "warning");
      else if (/^money:/.test(spec) && CURRENCIES && !CURRENCIES.has(spec.slice(6))) diag("GEN-VIEW", where, `unknown currency ${spec.slice(6)}`, "warning");
      const dot = k.indexOf(".");
      const cls = model.resolve(dot < 0 ? k : k.slice(0, dot));
      if (dot < 0 ? !cls && !model.isPrimitive(k) : !cls || !(cls.def.fields || []).some(x => x.name === k.slice(dot + 1)))
        diag("GEN-VIEW", where, dot < 0 ? `the model declares no type ${k}` : `${k.slice(0, dot)} has no field ${k.slice(dot + 1)}`, "warning");
    }
    const warnedTemplates = new Set();
    /* a value's text by a format: a template over its members, a named format on its one member; undefined if none applies */
    const formatValue = (spec, members, where) => {
      if (!spec) return undefined;
      if (!spec.includes("{")) {
        const nums = members.filter(m => typeof m.raw === "number");
        return members.length === 1 && nums.length === 1 ? namedFormat(spec, nums[0].raw, locale) : undefined;
      }
      const memberAt = p => p.split(".").reduce((ms, name, i, all) => {
        if (!ms) return undefined;
        const m = ms.find(x => x.name === name);
        return i === all.length - 1 ? m : m && m.members;
      }, members);
      return spec.replace(/\{([\w.]+)\}/g, (all, p) => {
        const m = memberAt(p);
        if (!m && !warnedTemplates.has(spec + p)) { warnedTemplates.add(spec + p); diag("GEN-VIEW", where, `the template "${spec}" names no member ${p}`, "warning"); }
        return !m || m.valueKind === "null" ? "" : String(m.value);
      }).replace(/[ \t]{2,}/g, " ").trim();
    };
    const asOf = String(o.asOf || (g.recipe && g.recipe.asOf) || g.createdAt || "");

    /* ---- pass 1: the records, in document order (an owner, then its parts) ---- */
    const recs = [], byKey = new Map(), byId = new Map(), seen = new Set();
    const register = rec => {
      recs.push(rec);
      if (byKey.has(rec.key)) diag("GEN-DUPLICATE", rec.key, `two instances have the key ${rec.key}`);
      else byKey.set(rec.key, rec);
    };
    const childOf = (ownerRec, k) => {
      const field = (ownerRec.cls.def.fields || []).find(f => f.name === k);
      const ref = (ownerRec.cls.def.references || []).find(r => r.name === k);
      return { field, ref };
    };
    /* a reference to a child entity the aggregate declares (`entities { OrderLine }`, `lines : OrderLine 1..N`)
       names that owned collection (Individual: "the name of an owned collection is the name of the reference
       that declares it"): its parts are nested individuals, never { $ref, id }. A reference to an entity
       outside the aggregate is a reference */
    const ownedBy = (cls, r) => {
      const target = r && model.resolve(r.target, cls.context);
      return !!target && ENTITY_KINDS.has(target.kind) && (cls.def.entities || []).includes(target.def.name) ? target : null;
    };
    function walk(ind, owner, slotName, position, where) {
      if (!isIndividual(ind) || isNil(ind.$id)) { diag("GEN-INDIVIDUAL", where, "an individual needs $entity and $id"); return; }
      const askingContext = ind.$context || (owner && owner.cls.context);
      let cls;
      if (ind.$context) {
        cls = model.classes.get(`${ind.$context}/${ind.$entity}`);
        if (!cls && !model.contexts.has(ind.$context)) diag("GEN-CONTEXT", where, `no bounded context ${ind.$context} in the model`);
        else if (!cls) diag("GEN-ENTITY", where, `context ${ind.$context} declares no ${ind.$entity}`);
      } else {
        cls = model.resolve(ind.$entity, askingContext);
        if (!cls && model.ambiguous(ind.$entity)) diag("GEN-CONTEXT", where, `${ind.$entity} is declared in ${model.byName.get(ind.$entity).length} contexts: $context is required`);
        else if (!cls) diag("GEN-ENTITY", where, `the model declares no ${ind.$entity}`);
      }
      if (!cls) return;
      if (!ENTITY_KINDS.has(cls.kind)) { diag("GEN-ENTITY", where, `${ind.$entity} is a ${cls.kind}, not an entity`); return; }
      const ident = `${cls.def.name}|${cls.context || ""}|${idText(ind.$id)}`;
      if (seen.has(ident)) diag("GEN-DUPLICATE", where, `${keyOf(ind)} appears twice (an individual appears once)`);
      seen.add(ident);
      const rec = { key: keyOf(ind), ind, cls, owner: owner || null, slotName, position, partial: ind.$partial === true, parts: [],
        text: isObject(ind.$text) ? ind.$text : {}, textPrefix: "" };
      if (owner && owner.cls.context !== cls.context) diag("GEN-OWNED", rec.key, `an owned part lives in its owner's context (${owner.cls.context}), not ${cls.context}`);
      if (owner && !(owner.cls.def.entities || []).includes(cls.def.name))
        diag("GEN-OWNED", rec.key, `${owner.cls.def.name} does not own ${cls.def.name} (entities { ${(owner.cls.def.entities || []).join(" ")} })`);
      register(rec);
      const ids = idText(ind.$id);
      if (!byId.has(ids)) byId.set(ids, []);
      byId.get(ids).push(rec);
      if (owner) owner.parts.push(rec);
      for (const k of Object.keys(ind)) {
        if (k.startsWith("$")) continue;
        const v = ind[k];
        const { field, ref } = childOf(rec, k);
        const target = ref && model.resolve(ref.target, cls.context);
        if (ref && target && target.kind === "value") {
          /* an owned collection of plain objects (`lines : OrderLine 1..N`) */
          if (isNil(v)) continue;
          (Array.isArray(v) ? v : [v]).forEach((obj, i) => {
            const item = { key: `${target.def.name}:${rec.key}#${i + 1}`, obj, cls: target, owner: rec, slotName: k, position: i + 1,
              valueItem: true, parts: [], text: rec.text, textPrefix: `${rec.textPrefix}${k}[${i + 1}].` };
            recs.push(item);
            rec.parts.push(item);
          });
          continue;
        }
        if (ref && ownedBy(cls, ref)) {
          /* the owned collection the reference names: its parts nested, in its order */
          if (isNil(v)) continue;
          (Array.isArray(v) ? v : [v]).forEach((x, i) => {
            if (isIndividual(x)) walk(x, rec, k, i + 1, `${rec.key}.${k}[${i + 1}]`);
            else diag("GEN-OWNED", `${rec.key}.${k}[${i + 1}]`, `${k} is the owned collection of ${ref.target}: its parts are nested individuals, not references`);
          });
          continue;
        }
        if (field || ref) {
          if (isIndividual(v) || (Array.isArray(v) && v.some(isIndividual)))
            diag("GEN-REF", `${rec.key}.${k}`, "a reference is { $ref, id }, not an embedded individual");
          continue;
        }
        if (isIndividual(v)) { diag("GEN-OWNED", `${rec.key}.${k}`, "an owned collection is a list"); walk(v, rec, k, 1, `${rec.key}.${k}`); continue; }
        if (Array.isArray(v) && v.some(isIndividual)) v.forEach((x, i) => {
          if (isIndividual(x)) walk(x, rec, k, i + 1, `${rec.key}.${k}[${i + 1}]`);
          else diag("GEN-OWNED", `${rec.key}.${k}[${i + 1}]`, "an element of an owned collection is an individual");
        });
      }
    }
    (Array.isArray(g.individuals) ? g.individuals : []).forEach((ind, i) => walk(ind, null, null, null, `individuals[${i}]`));

    /* ---- pass 2: the slots of every record, each value checked against its declared type ---- */
    const uuidTarget = v => { const list = byId.get(idText(v)); return list && list.length === 1 && !list[0].valueItem ? list[0] : undefined; };
    const textAt = (rec, path) => { const t = rec.text[rec.textPrefix + path]; return typeof t === "string" ? t : undefined; };
    const valueText = members => {
      const amount = members.find(m => m.name === "amount"), currency = members.find(m => m.name === "currency");
      if (amount && currency && amount.valueKind !== "null") return currency.valueKind === "null" ? amount.value : `${amount.value} ${currency.value}`;
      return members.filter(m => m.valueKind !== "null").map(m => m.value).join(", ");
    };

    function checkConstraints(where, constraints, raw, typeName) {
      if (!rulesOn) return;
      for (const c of constraints || []) {
        let m;
        if ((m = /^pattern\((.*)\)$/.exec(c))) { let re; try { re = new RegExp(`^(?:${m[1]})$`); } catch (e) { continue; } if (!re.test(String(raw))) diag("GEN-CONSTRAINT", where, `"${raw}" does not match pattern(${m[1]})`); }
        else if ((m = /^min\((-?[\d.]+)\)$/.exec(c))) { if (typeof raw === "number" && raw < Number(m[1])) diag("GEN-CONSTRAINT", where, `${raw} < min(${m[1]})`); }
        else if ((m = /^max\((-?[\d.]+)\)$/.exec(c))) { if (typeof raw === "number" && raw > Number(m[1])) diag("GEN-CONSTRAINT", where, `${raw} > max(${m[1]})`); }
        else if ((m = /^range\((-?\d+(?:\.\d+)?)(?:\.\.|,\s*)(-?\d+(?:\.\d+)?)\)$/.exec(c))) { if (typeof raw === "number" && (raw < Number(m[1]) || raw > Number(m[2]))) diag("GEN-CONSTRAINT", where, `${raw} outside range(${m[1]}..${m[2]})`); }
        else if ((m = /^minLength\((\d+)\)$/.exec(c))) { if (typeof raw === "string" && raw.length < Number(m[1])) diag("GEN-CONSTRAINT", where, `"${raw}" shorter than minLength(${m[1]})`); }
        else if ((m = /^maxLength\((\d+)\)$/.exec(c))) { if (typeof raw === "string" && raw.length > Number(m[1])) diag("GEN-CONSTRAINT", where, `"${raw}" longer than maxLength(${m[1]})`); }
        else if ((c === "past" || c === "pastOrPresent") && asOf && (typeName === "date" || typeName === "datetime") && typeof raw === "string") {
          const strict = c === "past";
          if (typeName === "date" || strict) {
            const day = raw.slice(0, 10), today = asOf.slice(0, 10);
            if (strict ? day >= today : day > today) diag("GEN-CONSTRAINT", where, `${raw} is not ${strict ? "in the past of" : "at or before"} ${today}`);
          } else {
            const a = ZONE.test(raw) && ZONE.test(asOf) ? Date.parse(raw) : NaN, b = Date.parse(asOf);
            const after = Number.isFinite(a) && Number.isFinite(b) ? a > b : stripZone(raw).slice(0, 19) > stripZone(asOf).slice(0, 19);
            if (after) diag("GEN-CONSTRAINT", where, `${raw} is after ${asOf}`);
          }
        }
      }
    }

    /* one primitive value → { valueKind, value } */
    function primitive(where, typeName, raw, rec, path, fmt) {
      let text, valueKind;
      if (TEXT_TYPES.has(typeName)) {
        if (typeof raw !== "string") diag("GEN-TYPE", where, `expected text for ${typeName}, got ${JSON.stringify(raw)}`);
        else if (typeName === "uuid" && !UUID.test(raw)) /* a text that is no uuid fits the slot (synthy's fits): the format is a rule */ diag("GEN-TYPE", where, `"${raw}" is not a uuid`, undefined, "rule");
        text = String(raw); valueKind = "str";
      } else if (INT_TYPES.has(typeName)) {
        if (!Number.isInteger(raw)) diag("GEN-TYPE", where, `expected an integer, got ${JSON.stringify(raw)}`);
        text = String(raw); valueKind = "num";
      } else if (DECIMAL_TYPES.has(typeName)) {
        if (typeof raw !== "number") diag("GEN-TYPE", where, `expected a number, got ${JSON.stringify(raw)}`);
        text = typeof raw === "number" ? T.decimal(raw) : String(raw); valueKind = "num";
      } else if (typeName === "boolean") {
        if (typeof raw !== "boolean") diag("GEN-TYPE", where, `expected true / false, got ${JSON.stringify(raw)}`);
        text = T.bool(!!raw); valueKind = "bool";
      } else if (typeName === "date") {
        if (!DATE.test(String(raw))) diag("GEN-TYPE", where, `expected a date YYYY-MM-DD, got ${JSON.stringify(raw)}`);
        text = T.date(String(raw)); valueKind = "date";
      } else if (typeName === "datetime") {
        if (!DATETIME.test(String(raw))) diag("GEN-TYPE", where, `expected an ISO 8601 instant, got ${JSON.stringify(raw)}`);
        text = T.dateTime(String(raw)); valueKind = "date";
      } else {
        text = typeof raw === "string" ? raw : JSON.stringify(raw); valueKind = "str";
      }
      const over = textAt(rec, path);
      if (over === undefined && fmt && !fmt.includes("{")) { const f = namedFormat(fmt, raw, locale); if (f !== undefined) text = f; }
      return { valueKind, value: over !== undefined ? over : text };
    }

    /* a single (non-list) value of a declared type; `card` allows the uuid → reference reading */
    function single(rec, where, path, typeName, v, context, card, fmt) {
      if (model.isPrimitive(typeName)) {
        if (card && typeName === "uuid" && typeof v === "string") {
          const t = uuidTarget(v);
          if (t && t !== rec) return { valueKind: "ref", value: undefined, refTo: t.key, raw: v };
        }
        return Object.assign(primitive(where, typeName, v, rec, path, fmt), { raw: v });
      }
      const cls = model.resolve(typeName, context);
      if (!cls) { diag("GEN-TYPE", where, `unknown type ${typeName}`); return { valueKind: "str", value: String(v), raw: v }; }
      if (cls.kind === "enum") {
        const names = (cls.def.values || []).map(x => x.name);
        if (!names.includes(v)) diag("GEN-ENUM", where, `${JSON.stringify(v)} is not a member of enum ${typeName} { ${names.join(" ")} }`);
        const over = textAt(rec, path);
        return { valueKind: "enum", value: over !== undefined ? over : String(v), raw: v };
      }
      if (cls.kind === "value") {
        if (!isObject(v) || isRef(v) || isIndividual(v)) { diag("GEN-TYPE", where, `value type ${typeName} is written as an object of its members`); return { valueKind: "str", value: String(v), raw: v }; }
        const known = new Set((cls.def.fields || []).map(f => f.name));
        for (const k of Object.keys(v)) if (!known.has(k)) diag("GEN-SLOT", where, `${typeName} has no member "${k}"`);
        const members = (cls.def.fields || []).map(f => fieldSlot(rec, `${where}.${f.name}`, `${path}.${f.name}`, f, v, cls.context, false, false, cls.def.name));
        const over = textAt(rec, path);
        const formatted = over === undefined ? formatValue(fmt, members, where) : undefined;
        return { valueKind: "value", value: over !== undefined ? over : formatted !== undefined ? formatted : valueText(members), members, raw: v };
      }
      if (ENTITY_KINDS.has(cls.kind)) {
        diag("GEN-TYPE", where, `a field cannot be typed by the ${cls.kind} ${typeName}: declare a reference`);
        return { valueKind: "str", value: isRef(v) ? keyOf(v) : String(v), raw: v };
      }
      diag("GEN-TYPE", where, `a field cannot be typed by the ${cls.kind} ${typeName}`);
      return { valueKind: "str", value: String(v), raw: v };
    }

    /* one field (class field or value member) → slot, with its slot path from the instance the
       card edits (`status`, `totalAmount.amount`, `lines[2].quantity` for an element of a value
       collection, whose card edits its owner) */
    function fieldSlot(rec, where, path, field, container, context, card, partial, owner) {
      const s = fieldSlotOf(rec, where, path, field, container, context, card, partial, owner || rec.cls.def.name);
      if (s) s.path = rec.textPrefix + path;
      return s;
    }
    function fieldSlotOf(rec, where, path, field, container, context, card, partial, owner) {
      const t = model.typeOf(field.type);
      const fmt = formatOf(owner, field.name, t.name);
      if (!has(container, field.name)) {
        if (partial) return null;
        return { name: field.name, type: field.type, valueKind: "null", value: null, unknown: true };
      }
      const v = container[field.name];
      const cons = field.constraints || [];
      if (isNil(v)) {
        if (cons.includes("required")) diag("GEN-CONSTRAINT", where, "required field without a value");
        return { name: field.name, type: field.type, valueKind: "null", value: null };
      }
      if (t.coll) {
        if (!Array.isArray(v)) { diag("GEN-TYPE", where, `${field.type} is written as an array`); return { name: field.name, type: field.type, valueKind: "str", value: String(v) }; }
        const items = v.map((x, i) => single(rec, `${where}[${i + 1}]`, `${path}[${i + 1}]`, t.name, x, context, false, fmt));
        const complex = items.some(i => i.valueKind === "value");
        const over = textAt(rec, path);
        return { name: field.name, type: field.type, valueKind: "str",
          value: over !== undefined ? over : items.length ? items.map(i => i.value).join(complex ? " · " : ", ") : T.none, raw: v };
      }
      if (t.map) {
        const over = textAt(rec, path);
        return { name: field.name, type: field.type, valueKind: "str", value: over !== undefined ? over : JSON.stringify(v), raw: v };
      }
      const s = single(rec, where, path, t.name, v, context, card, fmt);
      checkConstraints(where, cons, s.raw, t.name);
      const slot = { name: field.name, type: field.type, valueKind: s.valueKind, value: s.value, raw: s.raw };
      if (s.members) slot.members = s.members;
      if (s.refTo) slot.refTo = s.refTo;
      return slot;
    }

    /* is `target` (a record, or a class hit for an instance the document does not hold) an acceptable
       value of a reference declared with class `declared`? A read-only projection accepts an instance
       of the context it is sourced from */
    function refAccepts(declared, targetCls, context) {
      if (targetCls.def.name === declared) return true;
      const d = model.resolve(declared, context);
      return !!d && d.kind === "readonly-entity" && d.def.sourcedFrom === targetCls.context;
    }
    const unheld = new Map();     // key → { key, entity, id, cls }
    function refTarget(where, ref, declared, context) {
      if (!isRef(ref) || isNil(ref.id)) { diag("GEN-REF", where, `a reference is { "$ref": "<Entity>", "id": … }, got ${JSON.stringify(ref)}`); return null; }
      const key = keyOf(ref);
      const held = byKey.get(key);
      let cls = held && !held.valueItem ? held.cls : undefined;
      if (!cls) {
        cls = ref.$context ? model.classes.get(`${ref.$context}/${ref.$ref}`) : (model.resolve(ref.$ref, context) || model.resolve(ref.$ref));
        if (!cls) { diag("GEN-REF", where, `the model declares no ${ref.$ref}${ref.$context ? " in " + ref.$context : ""}`); return null; }
        if (!unheld.has(key)) unheld.set(key, { key, entity: ref.$ref, id: ref.id, cls });
      }
      if (!refAccepts(declared, cls, context)) diag("GEN-REF", where, `${cls.def.name} (${cls.context || "no context"}) is not a ${declared}`);
      return key;
    }

    const uniques = new Map();   // "<Class>.<field>" → Map(value text → key)
    function slotsOf(rec) {
      const def = rec.cls.def, ctx = rec.cls.context;
      const slots = [];
      if (rec.valueItem) {
        if (!isObject(rec.obj) || isRef(rec.obj) || isIndividual(rec.obj)) { diag("GEN-TYPE", rec.key, `an element of ${rec.slotName} is a plain object of the members of ${def.name}`); return slots; }
        const known = new Set((def.fields || []).map(f => f.name));
        for (const k of Object.keys(rec.obj)) if (!known.has(k)) diag("GEN-SLOT", rec.key, `${def.name} has no member "${k}"`);
        for (const f of def.fields || []) slots.push(fieldSlot(rec, `${rec.key}.${f.name}`, f.name, f, rec.obj, ctx, true, false));
        return slots;
      }
      const ind = rec.ind, partial = rec.partial;
      const declared = new Set([...(def.fields || []).map(f => f.name), ...(def.references || []).map(r => r.name)]);
      /* a slot the model does not name holds owned individuals: a list of them, or an empty list */
      const ownedList = v => isIndividual(v) || (Array.isArray(v) && (!v.length || v.some(isIndividual)));
      for (const k of Object.keys(ind)) {
        if (k.startsWith("$")) { if (!FORMAT_KEYS.has(k)) diag("GEN-SLOT", rec.key, `unknown format property ${k}`); continue; }
        if (!declared.has(k) && !ownedList(ind[k])) diag("GEN-SLOT", `${rec.key}.${k}`, `${def.name} has no field, reference or owned collection "${k}"`);
      }
      /* fields, in the class's order */
      for (const f of def.fields || []) {
        const s = fieldSlot(rec, `${rec.key}.${f.name}`, f.name, f, ind, ctx, true, partial);
        if (!s) continue;
        slots.push(s);
        if (rulesOn && (f.constraints || []).includes("unique") && !isNil(s.raw)) {
          const u = `${def.name}.${f.name}`, text = JSON.stringify(s.raw);
          if (!uniques.has(u)) uniques.set(u, new Map());
          const prev = uniques.get(u).get(text);
          if (prev) diag("GEN-CONSTRAINT", `${rec.key}.${f.name}`, `${text} is not unique: ${prev} holds it too`);
          else uniques.get(u).set(text, rec.key);
        }
      }
      /* declared references (a reference to a value type is an owned collection of plain objects) */
      for (const r of def.references || []) {
        const where = `${rec.key}.${r.name}`;
        const card = parseCardinality(r.cardinality);
        const target = model.resolve(r.target, ctx);
        if (!target) diag("GEN-TYPE", where, `unknown type ${r.target}`);
        if (target && (target.kind === "value" || ownedBy(rec.cls, r))) {
          if (!has(ind, r.name)) { if (!partial) slots.push({ name: r.name, type: r.target, valueKind: "null", value: null, unknown: true, path: r.name }); continue; }
          const items = rec.parts.filter(p => p.slotName === r.name);
          if (items.length < card.min) diag("GEN-CARDINALITY", where, `cardinality ${r.cardinality} needs ${card.min} element${card.min > 1 ? "s" : ""}`);
          if (items.length > card.max) diag("GEN-CARDINALITY", where, `cardinality ${r.cardinality} allows ${card.max}`);
          slots.push({ name: r.name, type: r.target, valueKind: "owned", parts: items, path: r.name });
          continue;
        }
        if (!has(ind, r.name)) { if (!partial) slots.push({ name: r.name, type: r.target, valueKind: "null", value: null, unknown: true, path: r.name }); continue; }
        const given = ind[r.name];
        if (card.max > 1 && !isNil(given) && !Array.isArray(given)) diag("GEN-REF", where, `cardinality ${r.cardinality}: write a list of references`);
        if (card.max === 1 && Array.isArray(given)) diag("GEN-REF", where, `cardinality ${r.cardinality}: write one reference or null, not a list`);
        const refs = isNil(given) ? [] : Array.isArray(given) ? given : [given];
        if (refs.length < card.min) diag("GEN-CARDINALITY", where, `cardinality ${r.cardinality} needs a target`);
        if (refs.length > card.max) diag("GEN-CARDINALITY", where, `cardinality ${r.cardinality} allows ${card.max} target${card.max > 1 ? "s" : ""}`);
        if (!refs.length) { slots.push({ name: r.name, type: r.target, valueKind: "null", value: null, path: r.name }); continue; }
        refs.forEach((x, i) => {
          const key = refTarget(refs.length > 1 ? `${where}[${i + 1}]` : where, x, r.target, ctx);
          const name = refs.length > 1 ? `${r.name}[${i + 1}]` : r.name;
          /* a reference that takes several is a list: each row is one position of it */
          const path = card.max > 1 ? `${r.name}[${i + 1}]` : r.name;
          /* `listOf`: the row is one position of a list of references, edited as the whole list */
          const listOf = card.max > 1 ? r.name : undefined;
          if (key) slots.push({ name, type: r.target, valueKind: "ref", refTo: key, path, listOf });
          else slots.push({ name, type: r.target, valueKind: "str", value: isRef(x) ? keyOf(x) : String(x), path, listOf });
        });
      }
      /* owned collections, in the order of `entities { … }`; those a reference names are drawn above, as the reference */
      const named = new Set((def.references || []).map(r => ownedBy(rec.cls, r)).filter(Boolean).map(t => t.def.name));
      const children = (def.entities || []).filter(c => !named.has(c));
      const collections = new Map();   // slot name → child class name
      for (const k of Object.keys(ind)) {
        if (k.startsWith("$") || declared.has(k) || !ownedList(ind[k])) continue;
        const parts = rec.parts.filter(p => p.slotName === k);
        const of = parts.length ? parts[0].cls.def.name : undefined;
        if (of) collections.set(k, of);
        else collections.set(k, null);
      }
      for (const [k, of] of collections) {
        if (of) continue;
        const free = children.filter(c => ![...collections.values()].includes(c));
        const byName = free.filter(c => k === c || k.toLowerCase().startsWith(lowerFirst(c).toLowerCase()));
        const pick = byName.length === 1 ? byName[0] : free.length === 1 ? free[0] : undefined;
        if (pick) collections.set(k, pick);
        else if (!children.length) diag("GEN-SLOT", `${rec.key}.${k}`, `${def.name} has no field, reference or owned collection "${k}"`);
        else diag("GEN-OWNED", `${rec.key}.${k}`, `cannot tell which of ${children.join(", ")} the empty collection "${k}" holds`);
      }
      for (const child of children) {
        const mine = [...collections].filter(([, of]) => of === child).map(([k]) => k);
        /* a collection the document does not hold at all: named as a generator would name it when the
           model's expressions do not (the child's name with a lower-case initial) */
        if (!mine.length) { if (!partial) slots.push({ name: lowerFirst(child), type: child, valueKind: "null", value: null, unknown: true, path: lowerFirst(child) }); continue; }
        for (const k of mine) slots.push({ name: k, type: child, valueKind: "owned", parts: rec.parts.filter(p => p.slotName === k), path: k });
      }
      return slots;
    }
    for (const rec of recs) rec.slots = slotsOf(rec);

    /* ---- $text paths must name a slot ---- */
    for (const rec of recs) {
      if (rec.valueItem || !rec.ind.$text) continue;
      if (!isObject(rec.ind.$text)) { diag("GEN-TEXT", rec.key, "$text is an object of slot path → text"); continue; }
      const names = new Set(rec.slots.map(s => s.name.replace(/\[\d+\]$/, "")));
      for (const p of Object.keys(rec.ind.$text)) {
        const head = p.split(/[.[]/)[0];
        if (!names.has(head)) diag("GEN-TEXT", `${rec.key}.$text`, `"${p}" names no slot of ${rec.cls.def.name}`, "warning");
      }
    }

    /* ---- $count: the size of an owned collection held in part ---- */
    for (const rec of recs) {
      if (rec.valueItem || isNil(rec.ind.$count)) continue;
      if (!isObject(rec.ind.$count)) { diag("GEN-COUNT", rec.key, "$count is an object of slot name → size"); continue; }
      for (const [k, n] of Object.entries(rec.ind.$count)) {
        const s = rec.slots.find(x => x.name === k && x.valueKind === "owned");
        if (!s) diag("GEN-COUNT", `${rec.key}.$count`, `"${k}" names no owned collection of ${rec.cls.def.name}`);
        else if (!Number.isInteger(n) || n < s.parts.length) diag("GEN-COUNT", `${rec.key}.$count`, `${k}: ${n} is fewer than the ${s.parts.length} element(s) the document holds`);
      }
    }

    /* ---- labels ---- */
    const derivedLabel = rec => {
      const paths = [];
      const visit = (cls, obj, prefix) => {
        for (const f of cls.def.fields || []) {
          const v = obj ? obj[f.name] : undefined;
          const t = model.typeOf(f.type);
          if (t.coll || t.map) continue;
          if (["string", "text"].includes(t.name)) { if (typeof v === "string" && v.trim()) paths.push({ segs: prefix.concat(f.name), text: v.trim() }); continue; }
          const c = model.resolve(t.name, cls.context);
          if (c && c.kind === "value" && isObject(v) && prefix.length < 4) visit(c, v, prefix.concat(f.name));
        }
      };
      visit(rec.cls, rec.ind, []);
      for (const w of LABEL_WORDS) {
        const hit = paths.find(p => p.segs.some(s => String(s).toLowerCase() === w));
        if (hit) return hit.text;
      }
      return `${words(rec.cls.def.name)} #${idPrefix(rec.ind.$id)}`;
    };
    for (const rec of recs) rec.label = rec.valueItem ? `${rec.slotName}[${rec.position}]`
      : typeof rec.ind.$label === "string" && rec.ind.$label ? rec.ind.$label : derivedLabel(rec);
    for (const u of unheld.values()) u.label = `${words(u.entity)} #${idPrefix(u.id)}`;
    const labelOfKey = key => (byKey.has(key) ? byKey.get(key).label : unheld.has(key) ? unheld.get(key).label : key);

    /* ---- the log: rules of the document, then the walk of each instance ---- */
    const log = Array.isArray(g.log) ? g.log : [];
    /* instances the log says existed and are gone: an individual in a step's `removed` (an instance
       of its own deleted) or in the `from` of a change (a child entity taken out of its owner's
       collection), with everything nested in it. A step about one of them is about an instance
       the document held then (GENERATION-METAMODEL.md, Patch, "What an edit leaves behind") */
    const formerly = new Set();
    const collectGone = v => {
      if (Array.isArray(v)) { v.forEach(collectGone); return; }
      if (!isObject(v)) return;
      if (isIndividual(v) && !isNil(v.$id)) formerly.add(keyOf(v));
      for (const [k, x] of Object.entries(v)) if (!k.startsWith("$") && x && typeof x === "object") collectGone(x);
    };
    for (const s of log) {
      if (!s) continue;
      collectGone(s.removed);
      for (const c of Array.isArray(s.changes) ? s.changes : []) if (c) collectGone(c.from);
    }
    /* the cursor (options, else view.cursor): the step looked at, 0 being before the first. A cursor on
       the last step, or none, draws the generation as it stands after its log */
    const asked = Number.isInteger(o.cursor) ? o.cursor : Number.isInteger(view.cursor) ? view.cursor : undefined;
    const cursor = asked === undefined || asked >= log.length ? undefined : Math.max(0, asked);
    /* at a cursor the individuals may be the state then (a host's, synthy's `at(k)`): an instance the log
       creates later (`created`, a first transition from [*]) is known to it though the state does not hold it */
    const createdByLog = new Set();
    if (cursor !== undefined) for (const s of log) {
      if (!s) continue;
      for (const c of Array.isArray(s.created) ? s.created : []) if (isRef(c)) createdByLog.add(keyOf(c));
      for (const tr of transitionsOf(s)) if (tr.from === "[*]" && isRef(tr.about)) createdByLog.add(keyOf(tr.about));
    }
    let lastAt = null;
    log.forEach((s, i) => {
      const where = `log[${i}]`;
      if (s.step !== i + 1) diag("GEN-LOG", where, `step ${s.step} where ${i + 1} was expected (numbered from 1 without gaps)`);
      if (lastAt !== null && typeof s.at === "string" && Date.parse(s.at) < Date.parse(lastAt)) diag("GEN-LOG", where, `at ${s.at} is before the previous step's ${lastAt}`);
      if (typeof s.at === "string") lastAt = s.at;
      if (s.causedBy && !(s.causedBy.step < s.step)) diag("GEN-LOG", where, `causedBy.step ${s.causedBy.step} is not before step ${s.step}`);
      if (s.kind === "edit" && !(Array.isArray(g.patches) && Number.isInteger(s.patch) && s.patch >= 0 && s.patch < g.patches.length)) diag("GEN-LOG", where, `patch ${s.patch} is not an index of patches`);
      if (s.about && !byKey.has(keyOf(s.about)) && !formerly.has(keyOf(s.about)) && !createdByLog.has(keyOf(s.about))) diag("GEN-LOG", where, `about ${keyOf(s.about)}: the document holds no such instance, and no step removed one`);
    });

    /* stateAt(cursor): what a card shows as of a step — its slots (`valuesOf`) and the steps that
       had happened (`steps`). Today the cursor is not read: the final state and every step. The
       state as of a step goes here and nowhere else: undo the steps after it, last first (a
       `changes` entry puts back its `from`, a `created` instance does not exist yet, a
       `transition` puts back its `from` state), and keep the steps up to it. */
    const stateAt = k => ({ cursor: k, steps: k === undefined ? log : log.filter(s => s && Number.isInteger(s.step) && s.step <= k), valuesOf: rec => rec.slots });
    const state = stateAt(cursor);
    /* the steps that move a machine, by the key of the instance they are about, in log order, the whole
       log: the walk is checked on all of it, whatever the cursor; the rows drawn stop at the cursor
       (grouped once: a dataset has thousands of instances and thousands of steps) */
    const stepsAbout = new Map();   // instance key → [{ s: the step, tr: its transition on that instance }]
    for (const s of log) for (const tr of transitionsOf(s)) {
      if (!isRef(tr.about)) continue;
      const k = keyOf(tr.about);
      if (!stepsAbout.has(k)) stepsAbout.set(k, []);
      stepsAbout.get(k).push({ s, tr });
    }

    for (const rec of recs) {
      if (rec.valueItem) continue;
      const def = rec.cls.def;
      const sm = (def.stateMachines || [])[0];
      /* the walk follows the first machine (the state field drawn); a transition of another machine the class
         declares is the step's too, and one of a machine it does not declare is a mistake */
      const moves = stepsAbout.get(rec.key) || [];
      for (const { s, tr } of moves) if (!(def.stateMachines || []).some(m => m.name === tr.machine))
        diag("GEN-HISTORY", `log[${s.step - 1}]`, `${def.name} has no machine ${tr.machine}`, undefined, "structure");
      const steps = sm ? moves.filter(m => m.tr.machine === sm.name) : moves;
      if (sm) {
        const field = model.stateFieldOf(rec.cls, sm);
        if (field && has(rec.ind, field.name) && !isNil(rec.ind[field.name])) {
          rec.state = { machine: sm.name, field: field.name, value: String(rec.ind[field.name]) };
          const states = new Set((sm.states || []).map(s => s.name));
          if (!states.has(rec.state.value)) diag("GEN-HISTORY", rec.key, `"${rec.state.value}" is not a state of ${sm.name}`);
        }
      }
      if (!steps.length) continue;
      if (!sm) { diag("GEN-HISTORY", rec.key, `${def.name} has no state machine to walk`, undefined, "structure"); continue; }
      /* the state at the cursor: the last transition up to it, else the state the first one after it
         leaves ("[*]": the instance is not created yet at the cursor) */
      if (state.cursor !== undefined) {
        const upTo = steps.filter(m => m.s.step <= state.cursor);
        rec.stateAtCursor = upTo.length ? upTo[upTo.length - 1].tr.to : steps[0].tr.from;
      }
      let from = null;
      const walked = steps.map(({ s, tr }) => {
        const on = (s.command && s.command.name) || (s.events && s.events[0] && s.events[0].name) || "";
        const where = `log[${s.step - 1}]`;
        if (from !== null && tr.from !== from) diag("GEN-HISTORY", where, `${rec.key} leaves ${tr.from} but was in ${from}`);
        /* the operation that ran (its label, as the machine's transitions name it); a transition on another
           instance is that of an operation the step called inline, which the step does not name */
        const inline = isRef(s.about) && isRef(tr.about) && keyOf(tr.about) !== keyOf(s.about);
        const op = !inline && typeof s.operation === "string" && s.operation ? s.operation : undefined;
        const hits = (sm.transitions || []).filter(t => t.from === tr.from && t.to === tr.to && (!op || t.on === op));
        if (!hits.length) diag("GEN-HISTORY", where, `${sm.name} has no transition ${tr.from} → ${tr.to}${op ? ` on "${op}"` : ""}`);
        from = tr.to;
        return { step: s.step, row: { from: tr.from, to: tr.to, on: op || (hits[0] && hits[0].on) || on, at: stripZone(s.at) }, instant: s.at };
      });
      /* the individuals hold the state after the log, or — a host's state as of the cursor — the state then */
      if (rec.state && from !== rec.state.value && rec.stateAtCursor !== rec.state.value) diag("GEN-HISTORY", rec.key, `the history ends in ${from} but ${rec.state.field} = ${rec.state.value}`);
      /* the history drawn: the steps up to the cursor */
      const shownSteps = walked.filter(w => state.cursor === undefined || w.step <= state.cursor), shown = shownSteps.map(w => w.row);
      if (shown.length) rec.history = shown;
      /* the instants with their offset, for a time zone (the file's history keeps the wall time as written) */
      if (shown.length) rec.historyInstants = shownSteps.map(w => w.instant);
    }

    /* ---- at a cursor: what does not exist yet, and what a later step touches ----
       notYet: an instance a later step creates (`created`, or its first transition from [*]), with
       what it owns. laterTouched: an instance a step after the cursor is about, changes, creates or
       removes — its values other than its state are the final ones (decision 17), not those at the
       cursor, unless the host converts the state at the cursor itself */
    const notYet = new Set(), laterTouched = new Set();
    if (state.cursor !== undefined) {
      for (const s of log) {
        if (!s || !(s.step > state.cursor)) continue;
        for (const c of Array.isArray(s.created) ? s.created : []) if (isRef(c)) notYet.add(keyOf(c));
        if (s.about) laterTouched.add(keyOf(s.about));
        for (const tr of transitionsOf(s)) if (isRef(tr.about)) laterTouched.add(keyOf(tr.about));
        for (const c of Array.isArray(s.changes) ? s.changes : []) if (c && isRef(c.target)) laterTouched.add(keyOf(c.target));
        for (const c of Array.isArray(s.created) ? s.created : []) if (isRef(c)) laterTouched.add(keyOf(c));
        for (const r of Array.isArray(s.removed) ? s.removed : []) if (isIndividual(r)) laterTouched.add(keyOf(r));
      }
      for (const rec of recs) if (rec.stateAtCursor === "[*]") notYet.add(rec.key);
      for (const rec of recs) for (let o = rec.owner; o; o = o.owner) if (notYet.has(o.key)) { notYet.add(rec.key); break; }
    }

    /* ---- checks: about an instance, narrowed by `path` to a slot or to an element of an owned
       collection (lines[2], lines[2].total). Where it is drawn depends on what is drawn, so the
       diagram places it: on the element's card, on an exploded value's card, else the owner's ---- */
    const checks = [];
    const rulesSeen = new Map();   // instance key → [{ kind, name }]
    const sameRule = (a, b) => a === b || a.endsWith("." + b) || b.endsWith("." + a);
    (Array.isArray(g.checks) ? g.checks : []).forEach((c, i) => {
      const rec = c.about && byKey.get(keyOf(c.about));
      if (!rec) { diag("GEN-CHECK", `checks[${i}]`, `about ${c.about ? keyOf(c.about) : "nothing"}: the document holds no such instance`); return; }
      /* a note is named by the author's handle of its instance, not by a declaration: two notes are two statements */
      if (isObject(c.source) && c.source.kind !== "note" && typeof c.source.name === "string" && c.source.name) {
        const seen = rulesSeen.get(rec.key) || [];
        if (seen.some(x => x.kind === c.source.kind && sameRule(x.name, c.source.name))) return;
        seen.push({ kind: c.source.kind, name: c.source.name });
        rulesSeen.set(rec.key, seen);
      }
      const out = { holder: rec, part: null, slot: null, row: { label: c.label, holds: !!c.holds, detail: c.detail || "" },
        /* a field's own constraint (required, a range, a pattern, an enum's members…), as a generator writes it */
        fieldConstraint: isObject(c.source) && c.source.kind === "constraint",
        /* a precondition names the operation it guards: "<Class>.<operation>.<precondition>" */
        operation: isObject(c.source) && c.source.kind === "precondition" && typeof c.source.name === "string" && /^[^.]+\..+\.[^.]+$/.test(c.source.name)
          ? c.source.name.slice(c.source.name.indexOf(".") + 1, c.source.name.lastIndexOf(".")) : undefined,
        /* an agreement that does not hold: its card offers the compensations (R9.3) */
        agreement: isObject(c.source) && c.source.kind === "agreement" && typeof c.source.name === "string" && !c.holds ? c.source.name : undefined };
      /* what the model does when the rule is broken: drawn on the row, so a rule the model rejects
         can be told from one it only reports (absent: nothing enforces it) */
      if (["rejection", "compensation", "alert"].includes(c.enforcement)) out.row.enforcement = c.enforcement;
      else if (!isNil(c.enforcement)) diag("GEN-CHECK", `checks[${i}]`, `enforcement ${JSON.stringify(c.enforcement)} is not rejection, compensation or alert`);
      if (typeof c.path === "string" && c.path) {
        const segs = parsePath(c.path);
        const head = segs && segs[0];
        /* `path` says what the rule is about, not where it is drawn: a plain slot, the identity
           included, leaves the row in its instance's rules; only an element of an owned collection
           (drawn as a card of its own) or an exploded value takes it to that card */
        const idName = !rec.valueItem && rec.cls.def.identity ? rec.cls.def.identity.name : null;
        const slot = head && (rec.slots.find(s => s.name === head.name || s.name.replace(/\[\d+\]$/, "") === head.name)
          || (head.name === idName && !head.index ? { name: idName, valueKind: "id" } : undefined));
        if (!segs) diag("GEN-CHECK", `checks[${i}]`, `path ${JSON.stringify(c.path)} is not a slot path`);
        else if (!slot) diag("GEN-CHECK", `checks[${i}]`, `path ${c.path}: ${rec.cls.def.name} has no slot "${head.name}"`);
        else if (head.index && slot.valueKind === "owned") {
          out.part = slot.parts.find(p => p.position === head.index) || null;
          if (!out.part) diag("GEN-CHECK", `checks[${i}]`, `path ${c.path}: ${head.name} holds no element ${head.index}`);
        } else out.slot = head.name;
      }
      checks.push(out);
    });

    /* ---- same values: equal, as the writer said ---- */
    const rawAt = (rec, p) => {
      const segs = parsePath(p);
      if (!segs) return undefined;
      const idName = rec.cls.def.identity && rec.cls.def.identity.name;
      let v = rec.valueItem ? rec.obj : rec.ind;
      segs.forEach((s, i) => {
        /* the identity, named by its field (Same value): its value is the $id, unless the individual repeats it as a slot */
        if (i === 0 && !rec.valueItem && s.name === idName && !s.index && !has(rec.ind, idName)) { v = rec.ind.$id; return; }
        if (isIndividual(v) && v.$entity && s.name === "$id") { v = v.$id; return; }
        v = isObject(v) ? v[s.name] : undefined;
        if (s.index) v = Array.isArray(v) ? v[s.index - 1] : undefined;
      });
      return isRef(v) ? v.id : v;
    };
    const sameValues = [];
    (Array.isArray(g.sameValues) ? g.sameValues : []).forEach((sv, i) => {
      const where = `sameValues[${i}]`;
      const from = sv.from && byKey.get(keyOf(sv.from)), to = sv.to && byKey.get(keyOf(sv.to));
      if (!from || !to) { diag("GEN-SAME", where, `${!from ? "from" : "to"} names no instance of the document`, undefined, "structure"); return; }
      if (rulesOn) for (const [pf, pt] of sv.pairs || []) {
        const a = rawAt(from, pf), b = rawAt(to, pt);
        if (isNil(a) || !sameValue(a, b)) diag("GEN-SAME", where, `${from.key}.${pf} = ${to.key}.${pt}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
      }
      sameValues.push({ from, to, pairs: sv.pairs || [], label: sv.label });
    });

    /* ---- the view names instances of the document ---- */
    const viewKeys = (obj, name) => { if (isObject(obj)) for (const k of Object.keys(obj)) if (!byKey.has(k)) diag("GEN-VIEW", `view.${name}`, `${k} is not an instance of the document`, "warning"); };
    viewKeys(view.hide, "hide"); viewKeys(view.explode, "explode"); viewKeys(view.boundaryLayouts, "boundaryLayouts");
    for (const c of Array.isArray(view.contexts) ? view.contexts : []) if (!model.contexts.has(c.context)) diag("GEN-VIEW", "view.contexts", `no bounded context ${c.context} in the model`);

    return { diagnostics, diag, model, view, locale, T, recs, byKey, unheld, labelOfKey, sameValues, checks, rulesSeen, state, log, notYet, laterTouched };
  }

  function failOn(diagnostics, strict) {
    if (!strict || !diagnostics.length) return;
    const e = new Error(`${diagnostics.length} diagnostic(s):\n` + diagnostics.map(d => `  - ${d.where}: ${d.message}`).join("\n"));
    e.diagnostics = diagnostics;
    throw e;
  }

  function checkGeneration(generation, domain, options) {
    return analyse(generation || {}, domain, options || {}).diagnostics;
  }

  /* ============ the diagram ============ */

  /* the lines of one list a step's callout shows before its "+ N more" line */
  const LINES_CAP = 4;
  /* the model's external events (`external event E from S`), with their bounded context and fields: what a reader may
     inject (operation semantics R8.3) */
  const externalEventsCache = new WeakMap();
  const externalEventsOf = domain => {
    if (!isObject(domain)) return [];
    if (externalEventsCache.has(domain)) return externalEventsCache.get(domain);
    const out = [];
    const walk = (x, context) => {
      if (Array.isArray(x)) { x.forEach(y => walk(y, context)); return; }
      if (!isObject(x)) return;
      if (x.kind === "external-event" && typeof x.name === "string") out.push({ name: x.name, context, about: x.about, description: x.description, fields: Array.isArray(x.fields) ? x.fields : [] });
      for (const [k, v] of Object.entries(x)) if (v && typeof v === "object") walk(v, k === "contexts" ? undefined : Array.isArray(x.modules) && typeof x.name === "string" && !x.kind ? x.name : context);
    };
    walk(domain, undefined);
    externalEventsCache.set(domain, out);
    return out;
  };
  const eventKindsCache = new WeakMap();
  const eventKindsOf = domain => {
    if (!isObject(domain)) return new Map();
    if (eventKindsCache.has(domain)) return eventKindsCache.get(domain);
    const kinds = new Map();
    const walk = x => {
      if (Array.isArray(x)) { x.forEach(walk); return; }
      if (!isObject(x)) return;
      /* every kind a name is declared with: two contexts may declare one name, an external event in one */
      if (typeof x.kind === "string" && /event$/.test(x.kind) && typeof x.name === "string") (kinds.get(x.name) || kinds.set(x.name, new Set()).get(x.name)).add(x.kind);
      for (const v of Object.values(x)) if (v && typeof v === "object") walk(v);
    };
    walk(domain);
    eventKindsCache.set(domain, kinds);
    return kinds;
  };
  /* the commands of the model, by name: their fields (the identity first) and their context */
  const commandsCache = new WeakMap();
  const commandsOf = domain => {
    if (!isObject(domain)) return new Map();
    if (commandsCache.has(domain)) return commandsCache.get(domain);
    const out = new Map();
    const walk = (x, context) => {
      if (Array.isArray(x)) { x.forEach(y => walk(y, context)); return; }
      if (!isObject(x)) return;
      if (x.kind === "command" && typeof x.name === "string" && !out.has(x.name))
        out.set(x.name, { context, fields: [].concat(isObject(x.identity) ? [x.identity] : [], Array.isArray(x.fields) ? x.fields : []).filter(isObject) });
      for (const [k, v] of Object.entries(x)) if (v && typeof v === "object") walk(v, k === "contexts" ? undefined : Array.isArray(x.modules) && typeof x.name === "string" && !x.kind ? x.name : context);
    };
    walk(domain, undefined);
    commandsCache.set(domain, out);
    return out;
  };
  /* the label of the operation that handles each command (the first declared), by the command's name */
  const handlersCache = new WeakMap();
  const operationLabelsOf = domain => {
    if (!isObject(domain)) return new Map();
    if (handlersCache.has(domain)) return handlersCache.get(domain);
    const out = new Map();
    const walk = x => {
      if (Array.isArray(x)) { x.forEach(walk); return; }
      if (!isObject(x)) return;
      if (typeof x.name === "string" && typeof x.on === "string" && !out.has(x.on)) out.set(x.on, x.name);
      for (const v of Object.values(x)) if (v && typeof v === "object") walk(v);
    };
    walk(domain);
    handlersCache.set(domain, out);
    return out;
  };
  /* the commands each agreement's reconciliation compensates with (R9.3), by the agreement's name */
  const compensationsCache = new WeakMap();
  const compensationCommandsOf = domain => {
    if (!isObject(domain)) return new Map();
    if (compensationsCache.has(domain)) return compensationsCache.get(domain);
    const out = new Map();
    const walk = x => {
      if (Array.isArray(x)) { x.forEach(walk); return; }
      if (!isObject(x)) return;
      if (x.kind === "agreement" && typeof x.name === "string" && isObject(x.reconciliation) && Array.isArray(x.reconciliation.compensation) && !out.has(x.name))
        out.set(x.name, x.reconciliation.compensation.filter(c => typeof c === "string"));
      for (const v of Object.values(x)) if (v && typeof v === "object") walk(v);
    };
    walk(domain);
    compensationsCache.set(domain, out);
    return out;
  };

  function generationDiagram(generation, domain, options) {
    const o = options || {};
    const g = generation || {};
    /* at a cursor, an instance a step removed at or after it existed then: it is drawn from that step's
       `removed` (the individual as it was) when the document no longer holds it — at the step that
       removed it, as going (§12 `removed`) */
    const kAsked = Number.isInteger(o.cursor) ? o.cursor : g.view && Number.isInteger(g.view.cursor) ? g.view.cursor : undefined;
    let gen = g;
    if (kAsked !== undefined && Array.isArray(g.log)) {
      const held = new Set();
      const walkHeld = list => { for (const i of Array.isArray(list) ? list : []) if (isIndividual(i)) { held.add(keyOf(i)); for (const v of Object.values(i)) if (Array.isArray(v)) walkHeld(v); } };
      walkHeld(g.individuals);
      const back = [];
      for (const s of g.log) if (s && s.step >= Math.max(1, kAsked) && Array.isArray(s.removed))
        for (const ind of s.removed) if (isIndividual(ind) && !held.has(keyOf(ind))) { held.add(keyOf(ind)); back.push(ind); }
      if (back.length) gen = Object.assign({}, g, { individuals: (Array.isArray(g.individuals) ? g.individuals : []).concat(back) });
    }
    const A = analyse(gen, domain, o);
    const { diagnostics, diag, model, view, T, recs, byKey, unheld, labelOfKey, state } = A;
    const kinds = o.kinds || (typeof KINDS !== "undefined" && KINDS) || KINDS_FALLBACK;
    const kindInfo = kind => kinds[kind] || kinds.entity || KINDS_FALLBACK.entity;

    /* ---- ids ---- */
    const stem = g.model && g.model.file ? String(g.model.file).split(/[\\/]/).pop().replace(/\.[^.]+$/, "") : "";
    const org = o.org || (g.model && g.model.id) || stem || "domain";
    const implicitShort = (stem || org).split(/\W+/).map(w => w[0] || "").join("").toUpperCase() || "CTX";
    const classRefs = o.classRefs || {};
    const classRefOf = cls => {
      if (classRefs[cls.def.name]) return classRefs[cls.def.name];
      if (!cls.module) return undefined;
      const short = cls.shortname || implicitShort;
      return { modelId: `${org}.${short}.${cls.module}`, elementId: `${org}:${short}:${cls.def.name}` };
    };

    /* at a cursor, an instance a later step creates has no card (nor what it owns): what refers to it
       draws its ghost, "not created yet" */
    const notYet = A.notYet;
    /* the host's reading of what a reference names that the state at the cursor does not hold (synthy's
       timeline `absentAt(k)`): not created yet, or gone (a step deleted it on or before the cursor); else the
       log's: `created` after the cursor, `removed` on or before it */
    const gone = new Set();
    if (Number.isInteger(o.cursor) && isObject(o.absent)) {
      for (const k of Array.isArray(o.absent.notYet) ? o.absent.notYet : []) notYet.add(fromMark(k));
      for (const k of Array.isArray(o.absent.gone) ? o.absent.gone : []) gone.add(fromMark(k));
    } else if (Number.isInteger(o.cursor)) {
      for (const st of A.log) if (st && st.step <= o.cursor) for (const r of Array.isArray(st.removed) ? st.removed : []) if (isIndividual(r) && !byKey.has(keyOf(r))) gone.add(keyOf(r));
    }
    /* ---- the lens ---- */
    const tops = recs.filter(r => !r.owner && !r.valueItem);
    const lensOpt = o.lens && Array.isArray(o.lens.roots) && o.lens.roots.length ? o.lens : null;
    const viewLens = view.lens && Array.isArray(view.lens.roots) && view.lens.roots.length ? view.lens : null;
    let roots, depth, everything = false;
    /* a root the state at the cursor does not hold because it is not created yet, or removed, is drawn as its
       ghost (so a stepper's fixed roots keep their place and say why); any other root not held is a mistake */
    const absentRoots = [];
    const rootsOf = (list, where) => list.map(x => {
      const k = keyOf(x), r = byKey.get(k);
      if (!r && (notYet.has(k) || gone.has(k))) { absentRoots.push(x); return undefined; }
      if (!r) diag("GEN-LENS", where, `root ${k} is not an instance of the document`);
      return r;
    }).filter(Boolean);
    if (lensOpt) { roots = rootsOf(lensOpt.roots, "options.lens"); depth = lensOpt.depth; }
    else if (o.entity) {
      const n = Math.min(MAX_ROOTS, Math.max(1, Number.isFinite(o.count) ? Math.floor(o.count) : 1));
      roots = tops.filter(r => r.cls.def.name === o.entity).slice(0, n);
      /* at a cursor the state may hold none yet (a stepper draws an empty diagram); outside one it is a mistake */
      if (!roots.length && Number.isInteger(o.cursor)) diag("GEN-LENS", "options.entity", `no individual of ${o.entity} at step ${o.cursor}`, "warning");
      else if (!roots.length) throw new Error(`generationDiagram: no individual of ${o.entity} in the generation`);
    } else if (viewLens) { roots = rootsOf(viewLens.roots, "view.lens"); depth = viewLens.depth; }
    else if (g.kind === "story") { roots = tops; everything = true; }
    else throw new Error("generationDiagram: a dataset needs a lens — options.lens.roots, or options.entity (and count)");
    depth = Number.isFinite(o.depth) ? Math.max(0, Math.floor(o.depth)) : Number.isFinite(depth) ? Math.max(0, Math.floor(depth)) : everything ? 0 : 1;

    /* ---- reach: full cards, ghosts ---- */
    const full = new Map();      // key → { rec, depth, root, boundary }
    const ghosts = new Map();    // key → { rec | unheld }
    const queue = [];
    const isRoot = new Set(roots.map(r => r.key));
    /* the parts of a root are claimed by its boundary at once, before any reference reaches them */
    const drawFull = (rec, d, boundary) => {
      if (notYet.has(rec.key)) return;
      if (rec.partial) { if (!full.has(rec.key)) ghosts.set(rec.key, { rec }); return; }
      if (full.has(rec.key)) return;
      ghosts.delete(rec.key);
      full.set(rec.key, { rec, depth: d, boundary });
      queue.push(rec);
      if (boundary) for (const p of rec.parts) drawFull(p, d + 1, boundary);
    };
    const drawGhost = key => {
      if (full.has(key) || ghosts.has(key)) return;
      const gh = byKey.has(key) ? { rec: byKey.get(key) } : { unheld: unheld.get(key) };
      if (notYet.has(key)) gh.notYet = true;
      else if (gone.has(key)) gh.gone = true;
      ghosts.set(key, gh);
    };
    for (const r of roots) drawFull(r, 0, isRoot.has(r.key) ? r : null);
    /* the absent roots, and a root held but created after the cursor (no card): their ghosts */
    for (const x of absentRoots) {
      const k = keyOf(x);
      if (!byKey.has(k) && !unheld.has(k)) {
        const entity = isRef(x) ? x.$ref : k.slice(0, k.indexOf(":")), id = isRef(x) ? x.id : k.slice(k.indexOf(":") + 1);
        const cls = isRef(x) && x.$context ? model.classes.get(`${x.$context}/${entity}`) : model.resolve(entity);
        if (cls) unheld.set(k, { key: k, entity, id, cls, label: `${words(entity)} #${idPrefix(id)}` });
      }
      if (byKey.has(k) || unheld.has(k)) drawGhost(k);
    }
    for (const r of roots) if (!full.has(r.key) && (notYet.has(r.key) || gone.has(r.key))) drawGhost(r.key);
    const refSlots = rec => rec.slots.filter(s => s.valueKind === "ref" && s.refTo);
    const incoming = new Map();  // target key → [{ rec, slot }]
    for (const r of recs) if (!r.owner && !r.valueItem) for (const s of refSlots(r)) {
      if (!incoming.has(s.refTo)) incoming.set(s.refTo, []);
      incoming.get(s.refTo).push({ rec: r, slot: s });
    }
    for (let qi = 0; qi < queue.length; qi++) {
      const rec = queue[qi];
      const at = full.get(rec.key);
      for (const s of refSlots(rec)) {
        const t = byKey.get(s.refTo);
        if (t && !t.partial && !notYet.has(t.key) && at.depth + 1 <= depth) drawFull(t, at.depth + 1, null);
        else drawGhost(s.refTo);
      }
      if (at.depth + 1 <= depth) {
        const perSlot = new Map();
        for (const { rec: src, slot } of incoming.get(rec.key) || []) {
          const k = `${src.cls.def.name}.${slot.name.replace(/\[\d+\]$/, "")}`;
          perSlot.set(k, (perSlot.get(k) || 0) + 1);
          if (perSlot.get(k) <= MAX_INCOMING) drawFull(src, at.depth + 1, null);
        }
      }
    }
    /* ---- the step looked at (DERIVED-DIAGRAMS.md §12), when the host steps (option `cursor`, 1 to the
       length of the log): the instance its causing step is about is drawn, as a ghost when the lens
       does not hold it, so the cause has an end ---- */
    const log = A.log;
    const lookedAt = Number.isInteger(o.cursor) && o.cursor >= 1 && log.length ? Math.min(o.cursor, log.length) : 0;
    /* what the step did: the host's description when it gives one (synthy's timeline `describe(k)`: every
       change with before and after, the causing step's instance), else the log's step */
    const described = lookedAt && isObject(o.step) ? o.step : null;
    const stepLooked = lookedAt ? (described || log[lookedAt - 1]) : null;
    let causeKey = null;
    const causedBy = stepLooked && stepLooked.causedBy;
    if (causedBy && Number.isInteger(causedBy.step)) {
      const cs = log[causedBy.step - 1];
      const causeRef = isRef(causedBy.about) ? causedBy.about : cs && isRef(cs.about) ? cs.about : null;
      if (causeRef) {
        causeKey = keyOf(causeRef);
        if (!full.has(causeKey) && !byKey.has(causeKey) && !unheld.has(causeKey)) {
          const cls = causeRef.$context ? model.classes.get(`${causeRef.$context}/${causeRef.$ref}`) : model.resolve(causeRef.$ref);
          if (cls) unheld.set(causeKey, { key: causeKey, entity: causeRef.$ref, id: causeRef.id, cls, label: `${words(causeRef.$ref)} #${idPrefix(causeRef.id)}` });
        }
        if (byKey.has(causeKey) || unheld.has(causeKey)) drawGhost(causeKey);
        else causeKey = null;
      }
    }

    const isDrawn = key => full.has(key) || ghosts.has(key);
    const nodeIdOfKey = key => (full.has(key) ? key : ghosts.has(key) ? "ghost:" + key : null);

    /* ---- exploded values ---- */
    const exploded = new Map();   // rec key → [{ id, rec, slot }]
    for (const [key, { rec }] of full) {
      if (rec.valueItem) continue;
      const names = isObject(view.explode) && Array.isArray(view.explode[key]) ? view.explode[key]
        : o.explodeValues ? rec.slots.filter(s => s.valueKind === "value" && (s.members || []).length >= 2).map(s => s.name) : [];
      for (const name of names) {
        const s = rec.slots.find(x => x.name === name);
        if (!s || s.valueKind !== "value") { diag("GEN-VIEW", `view.explode`, `${key}: cannot explode "${name}" (not a value slot)`, "warning"); continue; }
        if (!exploded.has(key)) exploded.set(key, []);
        exploded.get(key).push({ id: `${model.typeOf(s.type).name}:${key}.${s.name}`, rec, slot: s });
      }
    }

    /* ---- checks, placed: on the card of the element a check's path names when that element is
       drawn, on the card of an exploded value slot it names, else on its instance's card ---- */
    const checksByKey = new Map();
    /* a field constraint that holds is no news: its row is folded into one per card that counts them */
    const quietChecks = new WeakSet();
    /* a precondition's row says which operation it guards (half a sentence otherwise) */
    const guards = new WeakMap();
    /* the agreements broken on an instance, by its key */
    const brokenOn = new Map();
    for (const c of A.checks) {
      if (c.fieldConstraint && c.row.holds) quietChecks.add(c.row);
      if (c.operation) guards.set(c.row, c.operation);
      if (c.agreement) brokenOn.set(c.holder.key, (brokenOn.get(c.holder.key) || []).concat(c.agreement));
      let key = c.holder.key;
      if (c.part && full.has(c.part.key)) key = c.part.key;
      else if (c.slot) { const v = (exploded.get(c.holder.key) || []).find(x => x.slot.name === c.slot); if (v) key = v.id; }
      if (!checksByKey.has(key)) checksByKey.set(key, []);
      checksByKey.get(key).push(c.row);
    }

    /* ---- output slots: texts that depend on what is drawn ---- */
    const drawnParts = s => (s.parts || []).filter(p => full.has(p.key) && full.get(p.key).boundary);
    /* `rec` holds the slot: its `$count` gives the size of an owned collection held in part, its
       `$text` a display text; a ghost's slots name their targets without pointing at them */
    const countOf = (rec, s) => {
      const c = rec && !rec.valueItem && isObject(rec.ind.$count) ? rec.ind.$count[s.name] : undefined;
      return Number.isInteger(c) && c >= s.parts.length ? c : s.parts.length;
    };
    const outSlot = (s, ghost, rec) => {
      let out;
      if (s.valueKind === "owned") {
        const drawn = ghost ? [] : drawnParts(s);
        const over = rec ? rec.text[rec.textPrefix + s.name] : undefined;
        out = { name: s.name, type: s.type, valueKind: "owned", value: typeof over === "string" ? over : T.owned(countOf(rec, s), drawn.length, s.name) };
        if (drawn.length) out.targets = drawn.map(p => p.key);
      } else if (s.valueKind === "ref" && s.refTo) {
        out = { name: s.name, type: s.type, valueKind: "ref", value: labelOfKey(s.refTo) };
        if (!ghost && isDrawn(s.refTo)) out.target = s.refTo;
      } else {
        out = { name: s.name, type: s.type, valueKind: s.valueKind, value: isNil(s.value) ? null : s.value };
        if (s.members) out.members = s.members.filter(Boolean).map(m => outSlot(m, true));
        if (s.unknown) out.unknown = true;
      }
      if (s.path) out.path = s.path;     // kept off the model's elements (clean), drawn on rows when paths are on
      if (s.listOf) out.listOf = s.listOf;
      return out;
    };

    /* ---- editing (MODEL_TO_INSTANCES.md phase 3): slot paths on rows, and the description of each
       row's slot. The converter does not read the model's structure a second time for an editor: the
       host passes `describe(className, path, individual)` (synthy's describePath) and the converter
       asks it for every slot row of a drawn card. Without it, no row is editable, rows carry no path
       unless `paths: true`, and the output is the one drawn before editing existed. ---- */
    const describe = typeof o.describe === "function" ? o.describe : null;
    const pathsOn = o.paths === false ? false : o.paths === true || !!describe;
    /* the instance a card's rows edit: itself, or the owner of an element of a value collection */
    const editedBy = rec => (rec.valueItem ? rec.owner : rec);
    /* the raw value at a slot path of an individual, in its own spelling; held: false when the
       document does not hold it */
    const valueAt = (rec, p) => {
      const segs = parsePath(p);
      if (!segs) return { held: false };
      const idName = rec.cls.def.identity && rec.cls.def.identity.name;
      if (segs.length === 1 && !segs[0].index && segs[0].name === idName) return { held: true, value: rec.ind.$id };
      let v = rec.ind;
      for (const s of segs) {
        if (!isObject(v) || !has(v, s.name)) return { held: false };
        v = v[s.name];
        if (s.index) { if (!Array.isArray(v) || s.index > v.length) return { held: false }; v = v[s.index - 1]; }
      }
      return { held: true, value: v === undefined ? null : v };
    };
    /* synthy's SlotDescription → the row's `slot` (§11 RowSlot): no `path`, no `name` (a member keeps
       its name), the raw value when the document holds it */
    const toRowSlot = (desc, keepName) => {
      const out = { kind: desc.kind, type: desc.type };
      if (keepName) out.name = desc.name;
      for (const [k, v] of Object.entries(desc)) {
        if (k === "path" || k === "name" || k === "kind" || k === "type") continue;
        if (k === "members" && Array.isArray(v)) out.members = v.map(m => toRowSlot(m, true));
        else if ((k === "list" || k === "owned") && isObject(v) && isObject(v.element)) out[k] = Object.assign({}, v, { element: toRowSlot(v.element, false) });
        else out[k] = v;
      }
      return out;
    };
    /* every slot row of a card, described: node id → (row path → RowSlot). A row the host leaves
       undescribed is a GEN-EDIT warning and stays read-only */
    const rowSlots = new Map();
    const describeRows = (nodeId, instanceRec, slots) => {
      if (rowSlots.has(nodeId)) return rowSlots.get(nodeId);
      const byPath = new Map();
      rowSlots.set(nodeId, byPath);
      if (!describe || !instanceRec || instanceRec.partial) return byPath;
      for (const s of slots) {
        if (!s.path) continue;
        /* a position of a list of references is edited as the whole reference */
        const asked = s.listOf || s.path;
        let desc;
        try { desc = describe(instanceRec.cls.def.name, asked, instanceRec.ind); }
        catch (e) { desc = undefined; }
        if (!desc) { diag("GEN-EDIT", `${nodeId}`, `no description for ${instanceRec.cls.def.name} ${asked}: the row "${s.name}" is not editable`, "warning"); continue; }
        /* what a reference accepts is synthy's to say (the projection and its source context's classes,
           `reference.sourcedFrom`): taken as given, one reading of the structure */
        const slot = toRowSlot(desc, false);
        /* the raw value; a collection of child entities holds individuals, which are cards and targets
           of their own: its slot carries no value */
        const at = valueAt(instanceRec, asked);
        const ofEntities = slot.kind === "owned" && slot.owned && slot.owned.of === "entity";
        const ordered = { kind: slot.kind, type: slot.type };
        if (at.held && !ofEntities) ordered.value = at.value;
        byPath.set(s.path, Object.assign(ordered, slot));
      }
      return byPath;
    };
    const slotsOfCard = (nodeId, instanceRec, rec) => {
      const idName = !rec.valueItem && rec.cls.def.identity ? rec.cls.def.identity.name : null;
      return describeRows(nodeId, instanceRec, (idName ? [{ name: idName, path: idName }] : []).concat(slotsByKey.get(nodeId) || []));
    };

    /* ---- elements ---- */
    const typeOfKind = k => (k === "aggregate" ? "aggregate-instance" : k === "value" ? "value-instance" : "entity-instance");
    const identityOf = rec => {
      const idf = rec.cls.def.identity;
      if (!idf) { diag("GEN-ENTITY", rec.key, `${rec.cls.def.name} declares no identity`); return undefined; }
      const t = model.typeOf(idf.type).name;
      let value = idText(rec.ind.$id);
      if (t === "uuid" && !UUID.test(value)) diag("GEN-TYPE", `${rec.key}.$id`, `"${value}" is not a uuid`, undefined, "rule");
      if (t === "date" || t === "datetime") value = t === "date" ? T.date(value) : T.dateTime(value);
      return { name: idf.name, value };
    };
    /* the state a card shows: at the cursor when a step is looked at (none while the instance is not
       created yet), else the instance's own */
    const shownState = rec => (!rec.state ? undefined : rec.stateAtCursor === undefined ? rec.state
      : rec.stateAtCursor === "[*]" ? undefined : Object.assign({}, rec.state, { value: rec.stateAtCursor }));
    const elements = [], elById = new Map(), slotsByKey = new Map();
    const pushElement = el => { elements.push(el); elById.set(el.id, el); };
    for (const rec of recs) {
      if (!isDrawn(rec.key)) continue;
      const ghost = !full.has(rec.key);
      const slots = ghost && ghosts.get(rec.key).notYet ? [] : state.valuesOf(rec).filter(Boolean).map(s => outSlot(s, ghost, rec));
      /* the state field is exact at every step (decision 17): its row shows the state at the cursor */
      const st = shownState(rec);
      if (st && rec.state && st.value !== rec.state.value) { const row = slots.find(x => x.name === rec.state.field); if (row) row.value = st.value; }
      slotsByKey.set(rec.key, slots);
      const d = { of: rec.cls.def.name, ofKind: rec.cls.kind };
      const cref = classRefOf(rec.cls);
      if (cref) d.classRef = cref;
      d.label = rec.label;
      if (!rec.valueItem) { const id = identityOf(rec); if (id) d.identity = id; }
      if (st && !ghost) d.state = st;
      d.slots = slots.map(clean);
      if (rec.history && !ghost) d.history = rec.history;
      if (checksByKey.has(rec.key) && !ghost) d.checks = checksByKey.get(rec.key);
      pushElement({ id: rec.key, type: typeOfKind(rec.cls.kind), data: d });
      for (const v of exploded.get(rec.key) || []) {
        const vc = model.resolve(model.typeOf(v.slot.type).name, rec.cls.context);
        const vd = { of: vc.def.name, ofKind: "value" };
        const vref = classRefOf(vc);
        if (vref) vd.classRef = vref;
        vd.label = `${v.slot.name} = ${v.slot.value}`;
        const vslots = (v.slot.members || []).filter(Boolean).map(m => outSlot(m, true));
        slotsByKey.set(v.id, vslots);
        vd.slots = vslots.map(clean);
        if (checksByKey.has(v.id)) vd.checks = checksByKey.get(v.id);
        pushElement({ id: v.id, type: "value-instance", data: vd });
      }
    }
    for (const [key, gh] of ghosts) {
      if (!gh.unheld) continue;
      const u = gh.unheld;
      const d = { of: u.cls.def.name, ofKind: u.cls.kind };
      const cref = classRefOf(u.cls);
      if (cref) d.classRef = cref;
      d.label = u.label;
      if (u.cls.def.identity) d.identity = { name: u.cls.def.identity.name, value: idText(u.id) };
      d.slots = [];
      pushElement({ id: key, type: typeOfKind(u.cls.kind), data: d });
    }
    function clean(s) {
      const out = { name: s.name, type: s.type, valueKind: s.valueKind, value: s.value };
      if (s.members) out.members = s.members.map(clean);
      if (s.target) out.target = s.target;
      if (s.targets) out.targets = s.targets;
      return out;
    }

    /* ---- relations: owns, references, value-of, then same-value ---- */
    const relations = [];
    const rel = (type, source, target, label) => { const r = { id: "r" + relations.length, type, sourceElementId: source, targetElementId: target, data: { label } }; relations.push(r); return r; };
    for (const el of elements) {
      if (!full.has(el.id)) continue;
      for (const s of slotsByKey.get(el.id) || []) {
        if (s.valueKind === "owned") (s.targets || []).forEach((t, i) => rel("owns", el.id, t, `${s.name}[${i + 1}]`));
        else if (s.valueKind === "ref" && s.target) rel("references", el.id, s.target, s.name).slotPath = s.path;
      }
      for (const v of exploded.get(el.id) || []) rel("value-of", el.id, v.id, v.slot.name);
    }
    const joined = new Set(relations.filter(r => r.type === "references" || r.type === "owns").map(r => `${r.sourceElementId}|${r.targetElementId}`));
    for (const sv of A.sameValues) {
      if (!full.has(sv.from.key) || !full.has(sv.to.key)) continue;
      const equation = sv.pairs.map(([pf, pt]) => `${pf} = ${pt}`).join(", ");
      /* runs in the direction of the reference joining the pair, when there is one (§9) */
      const reversed = !joined.has(`${sv.from.key}|${sv.to.key}`) && joined.has(`${sv.to.key}|${sv.from.key}`);
      const r = reversed ? rel("same-value", sv.to.key, sv.from.key, equation) : rel("same-value", sv.from.key, sv.to.key, equation);
      r.edgeLabel = sv.label || equation;
    }

    /* ---- compartments (§9): identity, slots (hidden ones folded), history, checks ---- */
    /* a row is not exact at the cursor when a later step touches its instance (its value is the final
       one, decision 17); the state field and the identity are */
    const rowKeys = new Map();     // node id → Map(slot path → row key: its path, else its left)
    const keyRow = (nodeId, path, key) => { if (!path) return; if (!rowKeys.has(nodeId)) rowKeys.set(nodeId, new Map()); rowKeys.get(nodeId).set(path, key); };
    /* the host's reading when it gives one (synthy's timeline: `asAtEnd(ref)`, the slots of that instance
       that show their final value at the cursor); else the log's: every slot of an instance a later step
       touches, its state and identity apart */
    /* synthy's `inexactAt(k)`: { key: [slots showing their final value] } for every instance that has any */
    const inexactMap = isObject(o.inexact) ? new Map(Object.entries(o.inexact).map(([k, v]) => [fromMark(k), Array.isArray(v) ? v.map(String) : []])) : null;
    /* a fork's slots not known as of its step (R12.7), at any cursor, the last included */
    const notKnownMap = new Map();
    if (isObject(o.notKnown)) for (const [k, v] of Object.entries(o.notKnown)) notKnownMap.set(fromMark(k), Array.isArray(v) ? v.map(String) : []);
    else if (Array.isArray(o.notKnown)) for (const x of o.notKnown) if (isObject(x) && isRef(x.target) && typeof x.path === "string")
      notKnownMap.set(keyOf(x.target), (notKnownMap.get(keyOf(x.target)) || []).concat(x.path));
    const asAtEndOf = new Map();
    const finalSlots = inst => {
      if (!asAtEndOf.has(inst.key)) {
        const ref = { $ref: inst.cls.def.name, id: inst.ind.$id };
        if (inst.ind.$context) ref.$context = inst.ind.$context;
        let list;
        try { list = o.asAtEnd(ref); } catch (e) { list = []; }
        asAtEndOf.set(inst.key, Array.isArray(list) ? list.map(String) : []);
      }
      return asAtEndOf.get(inst.key);
    };
    const related = (p, q) => p === q || p.startsWith(q + ".") || p.startsWith(q + "[") || q.startsWith(p + ".") || q.startsWith(p + "[");
    const inexactAt = (rec, s) => {
      if (A.state.cursor === undefined || !rec || !s.path) return false;
      const inst = editedBy(rec);
      if (inexactMap) return (inexactMap.get(inst.key) || []).some(q => related(s.path, q));
      if (typeof o.asAtEnd === "function") return finalSlots(inst).some(q => related(s.path, q));
      return A.laterTouched.has(inst.key) && !(rec.state && s.name === rec.state.field && !rec.valueItem);
    };
    const notKnownAt = (rec, s) => !!(notKnownMap.size && rec && s.path && (notKnownMap.get(editedBy(rec).key) || []).some(q => related(s.path, q)));
    const slotRow = (s, described, rec) => {
      const row = { left: s.name, right: s.value === null ? "—" : s.value, val: s.valueKind };
      switch (s.valueKind) {
        case "value": row.title = `${s.type} · ` + (s.members || []).map(m => `${m.name} = ${m.valueKind === "null" ? "—" : m.value}`).join(" · "); break;
        case "ref":
          if (s.target) row.target = nodeIdOfKey(s.target);
          row.title = `${s.name}: ${s.type} → ${s.value}`;
          break;
        case "owned": row.title = T.ownedTitle(s.name, s.type, (s.targets || []).length); break;
        case "null": row.title = `${s.name}: ${s.type} — ${s.unknown ? T.unknown : T.notSet}`; break;
        default: row.title = `${s.name}: ${s.type} = ${s.value}`;
      }
      /* the slot path: the row's stable name (an edit's path, the rows `update(file, { changed })` names) */
      if (pathsOn && s.path) row.path = s.path;
      /* what the editor offers, refuses and warns (§11): only on a row the host described */
      const slot = described && s.path ? described.get(s.path) : undefined;
      if (slot) row.slot = slot;
      /* not known as of the step (a fork's slot, R12.7) says more than "shows its final value": one mark, that one */
      if (notKnownAt(rec, s)) row.known = false;
      else if (inexactAt(rec, s)) row.exact = false;
      return row;
    };
    /* a precondition of an operation the instance could run next says whether that operation would be refused now
       (operation semantics §2, not a property the state breaks, §5): one that does not hold is drawn as the refusal
       it announces (`val: "refuses"`, the operation named, no band of a broken rule whatever its enforcement); one
       that holds keeps its ✓, the operation named. A precondition naming no operation is drawn as written */
    const checkRow = c => {
      const op = guards.get(c);
      if (op && !c.holds) return { left: `{ ${c.label}${T.refuses(op)} }`, cls: "inv", val: "refuses", title: c.detail };
      const row = { left: `{ ${c.label}${op ? T.guards(op) : ""} }`, cls: "inv", val: c.holds ? "ok" : "ko", title: c.detail };
      if (c.enforcement) row.enforcement = c.enforcement;
      return row;
    };
    /* the rules the host could not decide on an instance (`undecided`: synthy's `unreadable` entries — rule, source,
       about, reason): a row each, neither holding nor broken, unless the document has a check of that rule */
    const undecidedByKey = new Map();
    for (const u of Array.isArray(o.undecided) ? o.undecided : []) {
      if (!isObject(u)) continue;
      const label = u.label || u.rule || (isObject(u.source) && u.source.name) || "";
      if (!label) continue;
      for (const ref of (Array.isArray(u.about) ? u.about : [u.about]).filter(isRef)) {
        const k = keyOf(ref);
        if (!undecidedByKey.has(k)) undecidedByKey.set(k, []);
        undecidedByKey.get(k).push({ label, reason: typeof u.reason === "string" ? u.reason : "", kind: isObject(u.source) ? u.source.kind : undefined, name: isObject(u.source) ? u.source.name : u.rule });
      }
    }
    const undecidedRows = key => (undecidedByKey.get(key) || [])
      .filter(u => !(A.rulesSeen.get(key) || []).some(x => (!u.kind || x.kind === u.kind) && u.name && (x.name === u.name || x.name.endsWith("." + u.name) || u.name.endsWith("." + x.name))))
      .map(u => ({ left: `{ ${u.label} }`, cls: "inv", val: "undecided", title: u.reason || T.marks.undecidedTitle }));
    /* the rule rows of a card: each check, but the field constraints that hold, folded into one "+ N" row */
    const checkRows = list => {
      const quiet = list.filter(r => quietChecks.has(r)), rows = list.filter(r => !quietChecks.has(r)).map(checkRow);
      if (quiet.length) rows.push({ left: T.constraintsHold(quiet.length), cls: "more", title: quiet.map(r => `✓ ${r.label}`).join("\n") });
      return rows;
    };
    const capped = (key, slots, hide) => {
      const hidden = new Set(hide || []);
      for (const h of hidden) if (!slots.some(s => s.name === h || s.name.startsWith(h + "["))) diag("GEN-VIEW", "view.hide", `${key}: no slot "${h}"`, "warning");
      const shown = slots.filter(s => !hidden.has(s.name) && !hidden.has(s.name.replace(/\[\d+\]$/, "")));
      const kept = shown.slice(0, MAX_SLOTS);
      const described = rowSlots.get(key);
      const rec = full.has(key) ? full.get(key).rec : undefined;
      const rows = kept.map(s => slotRow(s, described, rec));
      for (const s of kept) keyRow(key, s.path, pathsOn ? s.path : s.name);
      const rest = slots.filter(s => !kept.includes(s));
      if (rest.length) rows.push({ left: T.more(rest.length), cls: "more", title: rest.map(s => `${s.name} = ${s.value === null ? "—" : s.value}`).join("\n") });
      for (const s of rest) keyRow(key, s.path, T.more(rest.length));     // a folded slot is known by the « + N » row
      return rows;
    };
    const compartmentsOf = key => {
      const el = elById.get(key), d = el.data, secs = [];
      const hide = isObject(view.hide) ? view.hide[key] : undefined;
      const rows = d.identity ? [{ left: d.identity.name, right: d.identity.value, cls: "id", val: "id", title: `${d.identity.name} = ${d.identity.value}` }] : [];
      if (rows.length && pathsOn) rows[0].path = d.identity.name;
      if (rows.length) keyRow(key, d.identity.name, d.identity.name);
      if (rows.length && rowSlots.has(key) && rowSlots.get(key).has(d.identity.name)) rows[0].slot = rowSlots.get(key).get(d.identity.name);
      secs.push({ rows: rows.concat(capped(key, slotsByKey.get(key), hide)) });
      if (d.history && d.history.length) {
        const instants = (byKey.get(key) || {}).historyInstants || [];
        const hist = d.history.map((h, i) => ({ left: `${h.from} → ${h.to}`, right: T.dateTime(instants[i] || h.at), cls: "hist", title: h.on }));
        const kept = hist.slice(-MAX_HISTORY);
        if (kept.length < hist.length) kept.unshift({ left: T.earlier(hist.length - kept.length), cls: "more" });
        secs.push({ rows: kept });
      }
      const undecided = undecidedRows(key);
      if ((d.checks && d.checks.length) || undecided.length) secs.push({ rows: checkRows(d.checks || []).concat(undecided) });
      return secs;
    };

    /* ---- lens name and model id ---- */
    const title = g.title || g.name || "generation";
    /* roots of several classes (a scenario's pins, a story drawn through its lens): a journey, named as the
       generation is; roots of one class: that class side by side, or one instance and its neighbourhood */
    const mixed = !everything && new Set(roots.map(r => r.cls.def.name)).size > 1;
    const lensSlug = everything ? "" : mixed ? `x${roots.length}` : roots.length === 1 ? `${roots[0].cls.def.name.toLowerCase()}-${idPrefix(roots[0].ind.$id)}` : `${(roots[0] ? roots[0].cls.def.name : "lens").toLowerCase()}-x${roots.length}`;
    const modelId = o.modelId || `${org}.instances.${slug([g.name || "generation", lensSlug].filter(Boolean).join("."))}`;
    /* "Order #7f3d1ee2" for a derived label, the label alone when it already names the class */
    const rootLabel = r => {
      const cls = r.cls.def.name, l = r.label;
      if (l.startsWith(words(cls) + " #")) return `${cls} #${idPrefix(r.ind.$id)}`;
      return l.toLowerCase().startsWith(cls.toLowerCase()) || l.toLowerCase().startsWith(words(cls)) ? l : `${cls} ${l}`;
    };
    const name = o.name || (everything || mixed ? title : roots.length === 1 ? T.neighbourhood(rootLabel(roots[0])) : T.sideBySide(roots.length, roots[0] ? roots[0].cls.def.name : ""));

    /* ---- nodes: per context group (when the view lists contexts): its roots in document order
       (a boundary followed by its members, or a card), its other cards, its ghosts ---- */
    const nodes = [], placed = new Set();
    const inGroup = (n, parentId) => {
      if (parentId) { n.parentId = parentId; n.extent = "parent"; }
      placed.add(n.data && n.data.modelRef ? n.data.modelRef.elementId : n.id);
      return n;
    };
    /* a card stands for one instance of a class: `data.context` when two contexts declare that name (§11) */
    const contextOfClass = (data, cls) => { if (pathsOn && cls.context && model.ambiguous(cls.def.name)) data.context = cls.context; };
    /* add, duplicate, delete: declared actions with an `edit` field, shown by the engine when editing is on */
    const instanceActions = rec => (describe && !rec.valueItem && !rec.partial
      ? [{ label: T.duplicate, edit: { op: "duplicate" } }, { label: T.remove, edit: { op: "remove" } }] : null);
    /* ---- running the model (§13): what each instance can do now, as the host's interpreter answers it (option
       `operations`: ref → synthesis' operationsOn, called once per instance card drawn), turned into menu entries
       and forms; nothing runs here ---- */
    const R = T.run;
    const operationsFn = typeof o.operations === "function" ? o.operations : null;
    const refOfRec = rec => Object.assign({ $ref: rec.ind.$entity, id: rec.ind.$id }, rec.ind.$context ? { $context: rec.ind.$context } : {});
    const choicesByKey = new Map();
    const choicesOf = key => {
      if (!operationsFn) return null;
      if (choicesByKey.has(key)) return choicesByKey.get(key);
      const rec = byKey.get(key);
      let res = null;
      if (rec && !rec.valueItem && isIndividual(rec.ind)) {
        try { res = operationsFn(refOfRec(rec)); }
        catch (e) { diag("GEN-RUN", key, `the host could not say what ${rec.label} can do: ${(e && e.message) || e}`, "warning"); }
      }
      const list = isObject(res) && Array.isArray(res.operations) ? res.operations.filter(c => isObject(c) && typeof c.operation === "string" && c.operation) : null;
      choicesByKey.set(key, list);
      return list;
    };
    /* a field of a command, as §13 has it: a slot's kind (§11) with what fills it. A field designating an entity
       is a reference whatever its type (a uuid, a value naming the instance): its candidates are the instances of
       that class the document holds, drawn ones first, each with the value the command expects */
    const CANDIDATES_CAP = 50;
    const candidatesOf = (accepts, asRef) => {
      const of = recs.filter(r => !r.valueItem && isIndividual(r.ind) && accepts.includes(r.cls.def.name));
      /* `node`: the card or the ghost that stands for it, when drawn */
      return of.filter(r => isDrawn(r.key)).concat(of.filter(r => !isDrawn(r.key))).slice(0, CANDIDATES_CAP).map(r =>
        Object.assign(isDrawn(r.key) ? { node: nodeIdOfKey(r.key) } : {}, { label: r.label, value: asRef ? refOfRec(r) : r.ind.$id }));
    };
    const fieldOf = (f, context) => {
      if (!isObject(f) || typeof f.name !== "string" || typeof f.kind !== "string") return null;
      const slot = toRowSlot(f, false);
      const out = { name: f.name, label: f.name, kind: f.kind, type: f.type };
      const by = isObject(f.filled) ? f.filled.by : undefined;
      if (by) {
        out.filled = by === "card" ? "card" : "model";
        if (f.filled.value !== undefined) out.value = f.filled.value;
        else if (by === "generated") out.text = R.generated;   /* a correlation identity, made when invoked */
      }
      else if (f.suggested !== undefined) out.value = f.suggested;
      if (f.required === false) out.optional = true;
      for (const k of ["enum", "rules", "members", "list", "owned"]) if (slot[k] !== undefined) out[k] = slot[k];
      const accepts = !by && (typeof f.designates === "string" ? [f.designates] : f.kind === "reference" && isObject(f.reference) && Array.isArray(f.reference.accepts) ? f.reference.accepts : null);
      if (accepts && accepts.length) {
        out.kind = "reference";
        delete out.members;
        out.reference = { accepts, candidates: candidatesOf(accepts, f.kind === "reference") };
      } else if (!by && context) { const sg = suggestionsFor(f, context); if (sg) out.suggestions = sg; }
      return out;
    };
    const fieldsOf = (list, context) => (Array.isArray(list) ? list : []).map(x => fieldOf(x, context)).filter(Boolean);
    /* why a try was refused, in the document's language: the model's own words for a precondition, ours otherwise */
    const refusalOf = rj => {
      if (!isObject(rj)) return undefined;
      const RB = R.refusedBy;
      let text;
      if ((rj.kind === "precondition" || rj.kind === "transition-precondition") && (rj.reason || rj.precondition || rj.condition))
        text = rj.reason ? String(rj.reason) : T.step.why(rj.precondition, rj.condition);
      else if (rj.kind === "not-in-state") text = RB["not-in-state"](rj.state, Array.isArray(rj.from) ? rj.from : []);
      else if (rj.kind === "constraint") text = RB.constraint(rj.field, rj.constraint);
      else if (rj.kind === "invariant") text = RB.invariant(rj.invariant);
      else if (rj.kind === "malformed") text = RB.malformed(rj.field);
      /* a stub that failed, or broke its contract: our words, then its own (what the step's callout shows too) */
      else if ((rj.kind === "stub-error" || rj.kind === "service-failure") && typeof rj.reason === "string" && rj.reason) text = R.stubSaid(RB[rj.kind](), rj.reason);
      else if (RB[rj.kind]) text = RB[rj.kind]();
      if (rj.unknown || Array.isArray(rj.unresolved) || Array.isArray(rj.notHeld))
        text = [text, T.step.unknown(Array.isArray(rj.unresolved) ? rj.unresolved : [], Array.isArray(rj.notHeld) ? rj.notHeld : [])].filter(Boolean).join(" — ");
      return text;
    };
    /* why it cannot run: the report's first message for the class (§10), else its codes */
    const cannotOf = rp => {
      const ms = isObject(rp) && Array.isArray(rp.messages) ? rp.messages.filter(m => isObject(m) && m.code) : [];
      const m = ms.find(x => /^OPS-N/.test(x.code)) || ms[0];
      return m ? T.step.defect(m.code, m.message) : R.cannot(isObject(rp) && Array.isArray(rp.codes) ? rp.codes.join(", ") : "");
    };
    /* an offered operation as an entry on the instance it acts on (R2.15): that instance's own try of it gives
       its fields. An offer naming no instance drawn in full cannot be invoked from here: it is left out */
    const offerOn = (op, key, here) => {
      const target = (choicesOf(key) || []).find(c => c.operation === op && c.on !== "new");
      const out = { operation: op, label: key === here ? op : R.on(op, labelOfKey(key)), about: key };
      const fl = target ? fieldsOf(target.fields, target.context) : [];
      if (fl.length) out.fields = fl;
      return out;
    };
    const offersOf = (choice, here) => {
      const out = [];
      for (const of of Array.isArray(choice.offers) ? choice.offers : []) {
        if (!isObject(of)) continue;
        /* `actions`: each offered operation on the instance it acts on; else the operations by label */
        for (const item of Array.isArray(of.actions) ? of.actions : Array.isArray(of.operations) ? of.operations : []) {
          const op = typeof item === "string" ? item : isObject(item) && typeof item.operation === "string" ? item.operation : null;
          if (!op) continue;
          const named = isObject(item) && item.about !== undefined ? item.about : isRef(of.about) ? of.about : isObject(of.about) ? of.about[op] : undefined;
          const abouts = (Array.isArray(named) ? named : named !== undefined ? [named] : []).filter(isRef).map(keyOf).filter(k => full.has(k));
          if (!abouts.length) diag("GEN-RUN", here, `"${op}" is offered for "${choice.operation}" on no instance drawn: left out of the menu`, "warning");
          for (const k of abouts) if (!out.some(x => x.operation === op && x.about === k)) out.push(offerOn(op, k, here));
        }
      }
      return out;
    };
    /* a broken agreement drawn on the instance: the operations of its reconciliation's compensating commands (R9.3,
       as the model declares them) this instance can be the target of, as its own tries say */
    const compensating = compensationCommandsOf(domain);
    const compensationsOf = (rec, choices) => (brokenOn.get(rec.key) || []).filter((name, i, all) => all.indexOf(name) === i).map(name => {
      const bare = name.slice(name.lastIndexOf(".") + 1), commands = compensating.get(bare) || compensating.get(name) || [];
      const ops = choices.filter(c => c.on !== "new" && commands.includes(c.command) && c.outcome !== "not-executable");
      return ops.length ? { agreement: name, label: R.broken(bare), offers: ops.map(c => offerOn(c.operation, rec.key, rec.key)) } : null;
    }).filter(Boolean);
    /* the entity a field of a command or an event designates (OPERATION_SEMANTICS R2.5, revised 2026-11-23): one of
       its context whose identity has the field's type, named `<e>Id` or `<e>` + the identity's name (`clubCode`);
       or, for a value-typed identity no other entity of the context shares, named as the identity */
    const spelledFor = (fd, inContext) => {
      const name = String(fd && fd.name || ""), type = model.typeOf(String(fd && fd.type || "")).name;
      if (!name || !type) return { byName: [], byIdentity: [] };
      const of = [...model.classes.values()].filter(c => ENTITY_KINDS.has(c.kind) && c.def.identity && inContext(c.context || undefined)
        && model.typeOf(String(c.def.identity.type)).name === type);
      const cap = t => t.charAt(0).toUpperCase() + t.slice(1), low = t => t.charAt(0).toLowerCase() + t.slice(1);
      const valueTyped = c => { const t = model.resolve(type, c.context); return !!t && t.kind === "value"; };
      return { byName: of.filter(c => name === `${low(c.def.name)}Id` || name === low(c.def.name) + cap(c.def.identity.name)),
        byIdentity: of.filter(c => c.def.identity.name === name && name !== "id" && valueTyped(c)) };
    };
    const designatedBy = (fd, context) => {
      const { byName, byIdentity } = spelledFor(fd, c => c === (context || undefined));
      return byName[0] || (byIdentity.length === 1 ? byIdentity[0] : null);
    };
    /* a field the model does not designate, whose name and type would by those spellings in another context: that
       entity's instances help the reader type the identity (each labelled with its context). Not a designation:
       no card, the value sent is the identity as typed (lead's ruling, 2026-11-23) */
    const suggestionsFor = (fd, context) => {
      const { byName, byIdentity } = spelledFor(fd, c => c !== (context || undefined) && c !== undefined);
      const classes = byName.concat(byIdentity);
      if (!classes.length) return null;
      const of = recs.filter(r => !r.valueItem && isIndividual(r.ind) && classes.includes(r.cls));
      if (!of.length) return null;
      return of.filter(r => isDrawn(r.key)).concat(of.filter(r => !isDrawn(r.key))).slice(0, CANDIDATES_CAP)
        .map(r => ({ label: r.cls.context ? `${r.label} · ${r.cls.context}` : r.label, value: r.ind.$id }));
    };
    /* an external event's fields for the inject form: a field typed by an entity, or one that designates an
       entity (R2.5), picks among that class's instances */
    const PRIM_KIND = { string: "text", text: "text", uuid: "text", int: "integer", integer: "integer", long: "integer", decimal: "decimal", float: "decimal",
      double: "decimal", boolean: "boolean", date: "date", datetime: "instant", instant: "instant", time: "time", duration: "duration" };
    const injectFieldsOf = ev => (ev.fields || []).filter(fd => isObject(fd) && typeof fd.name === "string" && fd.name).map(fd => {
      const type = String(fd.type || "string"), ty = model.typeOf(type), cls = !model.isPrimitive(ty.name) ? model.resolve(ty.name, ev.context) : null;
      const named = designatedBy(fd, ev.context);
      const target = cls && ENTITY_KINDS.has(cls.kind) ? cls : named;
      const out = { name: fd.name, label: fd.name, kind: target ? "reference" : cls && cls.kind === "enum" ? "enum" : cls && cls.kind === "value" ? "value" : PRIM_KIND[ty.name] || "text", type };
      if (!(fd.constraints || []).includes("required")) out.optional = true;
      if (out.kind === "enum") out.enum = { name: cls.def.name, members: (cls.def.values || []).map(v => v.name) };
      if (target) out.reference = { accepts: [target.def.name], candidates: candidatesOf([target.def.name], target === cls) };
      else { const sg = suggestionsFor(fd, ev.context); if (sg) out.suggestions = sg; }
      return out;
    });
    const runEntriesOf = rec => {
      const choices = choicesOf(rec.key);
      if (!choices) return {};
      const out = {};
      const operations = choices.filter(c => c.on !== "new").map(c => {
        const status = c.outcome === "rejected" ? "refused" : c.outcome === "not-executable" ? "not-executable" : c.outcome === "undecided" ? "undecided" : "accepted";
        const entry = { operation: c.operation, label: c.operation, status };
        let fields = fieldsOf(c.fields, c.context);
        /* undecided (R2.17, case 2.38): it names this card, but its own target is the reader's to give: the fields
           still missing come first in its form, named in the entry's `needs` (final, 2026-11-23; the engine marks them), and the entry says which to give */
        let reason;
        if (status === "undecided") {
          const names = (Array.isArray(c.missing) && c.missing.length ? c.missing : Array.isArray(c.undecided) ? c.undecided : []).map(String);
          const wanted = fields.filter(x => names.includes(x.name));
          fields = wanted.concat(fields.filter(x => !names.includes(x.name)));
          const said = wanted.map(x => { const fd = (c.fields || []).find(y => y && y.name === x.name); return fd && typeof fd.designates === "string" ? words(fd.designates) : x.name; });
          if (said.length) { entry.needs = wanted.map(x => x.name); reason = R.giveFirst(said); }
        } else reason = status === "refused" ? refusalOf(c.rejection) : status === "not-executable" ? cannotOf(c.report) : undefined;
        if (reason) entry.reason = reason;
        if (status === "refused") { const offers = offersOf(c, rec.key); if (offers.length) entry.offers = offers; }
        entry.fields = fields;
        return entry;
      });
      if (operations.length) out.operations = operations;
      /* the class's creating operations; one that cannot run is not offered */
      const create = choices.filter(c => c.on === "new" && c.outcome !== "not-executable").map(c => ({ operation: c.operation, label: c.operation, fields: fieldsOf(c.fields, c.context) }));
      if (create.length) out.create = create;
      const compensations = compensationsOf(rec, choices);
      if (compensations.length) out.compensations = compensations;
      return out;
    };

    const cardNode = (rec, parentId) => {
      const el = elById.get(rec.key), k = kindInfo(rec.cls.kind);
      slotsOfCard(rec.key, editedBy(rec), rec);      // described before its rows are drawn
      const data = { modelRef: { modelId, elementId: rec.key } };
      if (el.data.classRef) data.classRef = el.data.classRef;
      Object.assign(data, { name: rec.label, of: rec.cls.def.name, kind: rec.cls.kind, kindLabel: k.label, kindTitle: k.title, color: k.color });
      contextOfClass(data, rec.cls);
      if (shownState(rec)) data.state = shownState(rec).value;
      /* an element of a value collection has no identity: its rows are slots of its owner, under its position */
      if (pathsOn && rec.valueItem) { data.instance = rec.owner.key; data.path = `${rec.slotName}[${rec.position}]`; }
      data.description = (!rec.valueItem && typeof rec.ind.$description === "string" && rec.ind.$description) || rec.cls.def.description || "";
      data.compartments = compartmentsOf(rec.key);
      const actions = instanceActions(rec);
      if (actions) data.actions = actions;
      /* the run on: the engine asks for the card's menu when it opens (§13, onMenu), the host answers with menuOf */
      if (operationsFn && !rec.valueItem) data.askOperations = true;
      return inGroup({ id: rec.key, type: "instance-card", data }, parentId);
    };
    const valueNode = (v, parentId) => {
      const el = elById.get(v.id), k = kindInfo("value");
      const vc = model.resolve(model.typeOf(v.slot.type).name, v.rec.cls.context);
      slotsOfCard(v.id, editedBy(v.rec), { valueItem: true });
      const data = { modelRef: { modelId, elementId: v.id } };
      if (el.data.classRef) data.classRef = el.data.classRef;
      const described = rowSlots.get(v.id);
      const member = { valueItem: true, owner: v.rec };      // its rows are members of a slot of v.rec
      const secs = [{ rows: slotsByKey.get(v.id).map(s => slotRow(s, described, member)) }];
      for (const s of slotsByKey.get(v.id)) keyRow(v.id, s.path, pathsOn ? s.path : s.name);
      if (el.data.checks) secs.push({ rows: checkRows(el.data.checks) });
      Object.assign(data, { name: el.data.label, of: vc.def.name, kind: "value", kindLabel: k.label, kindTitle: k.title, color: k.color });
      contextOfClass(data, vc);
      /* an exploded value's rows are members of a slot of the instance it belongs to */
      if (pathsOn) { data.instance = v.rec.key; data.path = v.slot.path; }
      Object.assign(data, { description: vc.def.description || "", compartments: secs });
      return inGroup({ id: v.id, type: "instance-card", data }, parentId);
    };
    const ghostNode = (key, parentId) => {
      const el = elById.get(key), gh = ghosts.get(key);
      const cls = gh.rec ? gh.rec.cls : gh.unheld.cls, k = kindInfo(cls.kind);
      const data = { modelRef: { modelId, elementId: key } };
      if (el.data.classRef) data.classRef = el.data.classRef;
      const said = gh.rec && typeof gh.rec.ind.$description === "string" && gh.rec.ind.$description;
      Object.assign(data, { name: el.data.label });
      /* a ghost is a drop target too: the class it stands for (§11) */
      if (pathsOn) { data.of = cls.def.name; contextOfClass(data, cls); }
      Object.assign(data, { kind: cls.kind, kindLabel: k.label, kindTitle: k.title, color: k.color, module: cls.def.name,
        title: gh.notYet ? T.notYetTitle(el.data.label, cls.def.name, o.cursor) : gh.gone ? T.goneTitle(el.data.label, cls.def.name, o.cursor) : said || T.ghostTitle(el.data.label, cls.def.name) });
      /* the canvas may draw it apart from a ghost beyond the lens (agreed for §12) */
      if (gh.notYet) data.notYet = true;
      if (gh.gone) data.gone = true;
      return inGroup({ id: "ghost:" + key, type: "ghost-card", data }, parentId);
    };
    const membersOf = root => {
      const out = [];
      const walk = r => { for (const p of r.parts) if (full.has(p.key) && full.get(p.key).boundary === root) { out.push(p); walk(p); } };
      walk(root);
      return out;
    };
    const contextOf = key => { const r = byKey.get(key); return r ? r.cls.context : unheld.has(key) ? unheld.get(key).cls.context : undefined; };
    const emit = (inScope, parentId) => {
      for (const root of roots.filter(r => full.has(r.key) && !placed.has(r.key) && inScope(r.key))) {
        const members = membersOf(root);
        const values = [root, ...members].flatMap(r => exploded.get(r.key) || []);
        if (!members.length && !values.length) { nodes.push(cardNode(root, parentId)); continue; }
        const bid = "boundary:" + root.key, k = kindInfo(root.cls.kind);
        const bdata = { modelRef: { modelId, elementId: root.key }, name: root.label, subtitle: root.cls.def.name, kind: root.cls.kind,
          kindLabel: root.cls.kind === "aggregate" ? "Aggregate" : "Boundary", color: k.color,
          level: (isObject(view.levels) && view.levels[bid]) || 3, foldedWidth: BOUNDARY_FOLDED_WIDTH };
        const own = isObject(view.boundaryLayouts) ? view.boundaryLayouts[root.key] : undefined;
        if (own || view.boundaryLayout) bdata.layout = Object.assign({}, view.boundaryLayout, own);
        /* one "add" per owned collection of the root the host lets grow (reachable while the boundary is folded) */
        if (describe) {
          const described = slotsOfCard(root.key, root, root);
          const adds = (slotsByKey.get(root.key) || []).filter(s => s.valueKind === "owned" && described.get(s.path) && (described.get(s.path).edit || []).includes("add"))
            .map(s => { const d = described.get(s.path); return { label: T.addTo(s.name), edit: Object.assign({ op: "add", path: s.path }, d.owned ? { holds: d.owned.holds, of: d.owned.of } : {}) }; });
          if (adds.length) bdata.actions = adds;
        }
        nodes.push(inGroup({ id: bid, type: "aggregate-boundary", data: bdata }, parentId));
        nodes.push(cardNode(root, bid));
        for (const m of members) nodes.push(cardNode(m, bid));
        for (const v of values) nodes.push(valueNode(v, bid));
      }
      for (const rec of recs) {
        const at = full.get(rec.key);
        if (!at || at.boundary || isRoot.has(rec.key) || placed.has(rec.key) || !inScope(rec.key)) continue;
        nodes.push(cardNode(rec, parentId));
        for (const v of exploded.get(rec.key) || []) nodes.push(valueNode(v, parentId));
      }
      for (const rec of recs) if (ghosts.has(rec.key) && !placed.has(rec.key) && inScope(rec.key)) nodes.push(ghostNode(rec.key, parentId));
      for (const [key, gh] of ghosts) if (gh.unheld && !placed.has(key) && inScope(key)) nodes.push(ghostNode(key, parentId));
    };
    const groups = Array.isArray(view.contexts) ? view.contexts : [];
    if (groups.length) {
      for (const c of groups) {
        const inScope = key => contextOf(key) === c.context;
        if (![...full.keys(), ...ghosts.keys()].some(inScope)) continue;
        const gid = "context:" + c.context;
        const gdata = { name: c.name || c.context, subtitle: c.subtitle, kind: "context", kindLabel: T.context, level: c.level || view.contextLevel || 3 };
        if (c.layout || view.contextLayout) gdata.layout = Object.assign({}, view.contextLayout, c.layout);
        const fw = c.foldedWidth || view.contextFoldedWidth;
        if (fw) gdata.foldedWidth = fw;
        nodes.push({ id: gid, type: "aggregate-boundary", data: gdata });
        emit(inScope, gid);
      }
      const strays = [...full.keys(), ...ghosts.keys()].filter(key => !placed.has(key));
      if (strays.length) {
        diag("GEN-VIEW", "view.contexts", `${[...new Set(strays.map(k => contextOf(k) || "(no context)"))].join(", ")} not listed: ${strays.length} instance(s) drawn outside the context groups`, "warning");
        emit(() => true, null);
      }
    } else emit(() => true, null);

    /* ---- edges: one per relation, `owns` first and last-first ---- */
    /* a reference edge whose row the host lets relink names that row's path: its end can be dragged (§11) */
    const relinkPath = r => {
      if (r.type !== "references" || !r.slotPath) return undefined;
      const s = (rowSlots.get(r.sourceElementId) || new Map()).get(r.slotPath);
      return s && (s.edit || []).includes("relink") ? r.slotPath : undefined;
    };
    const edgeOf = (r, i) => {
      const e = { id: "e" + i, source: nodeIdOfKey(r.sourceElementId) || r.sourceElementId, target: nodeIdOfKey(r.targetElementId) || r.targetElementId, type: "instance-link",
        data: { modelRef: { modelId, relationId: r.id }, label: r.edgeLabel || r.data.label, rel: r.type } };
      const p = relinkPath(r);
      if (p) e.data.path = p;
      return e;
    };
    const all = relations.map(edgeOf);
    const edges = [...all.filter(e => e.data.rel === "owns").reverse(), ...all.filter(e => e.data.rel !== "owns")];

    /* ---- `diagram.step` (§12): what the step looked at did, in node ids and row keys of this diagram ---- */
    /* a refresh names its projection (Log: `projection: { entity, context?, source? }`); the description may
       leave it out, the log's step has it */
    const projectionOf = s => (isObject(s.projection) ? s.projection : lookedAt && log[lookedAt - 1] && isObject(log[lookedAt - 1].projection) ? log[lookedAt - 1].projection : null);
    /* "ListedProduct refreshed from Product", the contexts named when the diagram shows several; without a
       projection, the classes the step created or changed */
    const drawnContexts = new Set([...full.values()].map(f => f.rec.cls.context).filter(Boolean));
    const refreshTitle = s => {
      const p = projectionOf(s);
      const named = (entity, context) => {
        if (!entity) return "";
        const ctx = context || ((model.resolve(entity) || {}).context);
        return drawnContexts.size > 1 && ctx ? `${entity} (${ctx})` : entity;
      };
      if (p && p.entity) return T.refreshed(named(p.entity, p.context), p.source ? named(p.source.entity, p.source.context) : "");
      const classes = [...new Set([...(Array.isArray(s.created) ? s.created : []).map(x => (isObject(x) && isRef(x.ref) ? x.ref : x)),
        ...(Array.isArray(s.changes) ? s.changes : []).map(c => c && c.target)].filter(isRef).map(x => x.$ref))];
      return classes.length ? T.refreshed(classes.join(", "), "") : "";
    };
    /* a value the step returned or a call answered, written as the rows write values */
    const valueWords = v => {
      if (isNil(v)) return "—";
      if (typeof v === "number") return Number.isInteger(v) ? String(v) : T.decimal(v);
      if (typeof v === "boolean") return T.bool(v);
      if (typeof v === "string") return DATETIME.test(v) ? T.dateTime(v) : DATE.test(v) ? T.date(v) : v;
      if (Array.isArray(v)) return v.map(valueWords).join(", ");
      if (isRef(v)) return labelOfKey(keyOf(v));
      if (isObject(v) && typeof v.amount === "number" && typeof v.currency === "string") return `${T.decimal(v.amount)} ${v.currency}`;
      if (isObject(v)) return Object.values(v).map(valueWords).join(", ");
      return String(v);
    };
    let stepRecord;
    if (stepLooked) {
      const s = stepLooked;
      const r = { step: lookedAt, of: log.length, at: s.at, kind: s.kind };
      if (s.kind === "command" && s.outcome) r.outcome = s.outcome;
      const patch = s.kind !== "edit" ? undefined : isObject(s.patch) ? s.patch : Array.isArray(g.patches) ? g.patches[s.patch] : undefined;
      r.title = s.kind === "command" ? (s.operation || (s.command && s.command.name) || "")
        : s.kind === "event" ? ((s.events && s.events[0] && (typeof s.events[0] === "string" ? s.events[0] : s.events[0].name)) || "")
        : s.kind === "refresh" ? refreshTitle(s)
        : T.edited(patch && patch.op, patch && patch.path);
      if (s.command && s.command.name) r.command = s.command.name;
      const aboutKey = isRef(s.about) ? keyOf(s.about) : null;
      const aboutNode = aboutKey && nodeIdOfKey(aboutKey);
      if (aboutNode) r.about = aboutNode;
      /* an exact step's fields: the host's description may not carry them, the log's step does */
      const ls = log[lookedAt - 1] || {};
      const pick = k => (s[k] !== undefined ? s[k] : ls[k]);
      if (s.transition) r.transition = { machine: s.transition.machine, from: s.transition.from, to: s.transition.to };
      const severalTransitions = !s.transition && Array.isArray(pick("transitions")) && pick("transitions").length ? pick("transitions") : null;
      const rejection = pick("rejection");
      if (isObject(rejection)) {
        r.rejection = {};
        for (const k of ["kind", "precondition", "condition", "state", "reason", "errorEvent"]) if (!isNil(rejection[k])) r.rejection[k] = rejection[k];
        if (rejection.unknown === true) r.rejection.unknown = true;
        for (const k of ["unresolved", "notHeld"]) if (Array.isArray(rejection[k]) && rejection[k].length) r.rejection[k] = rejection[k].map(String);
        if (Array.isArray(rejection.also) && rejection.also.length)
          r.rejection.also = rejection.also.filter(isObject).map(a => Object.assign({ precondition: a.precondition }, a.condition ? { condition: a.condition } : {}, a.reason ? { reason: a.reason } : {}, a.unknown === true ? { unknown: true } : {}));
      }
      if (pick("probe") === true) r.probe = true;
      /* an event step: how it arrived — delivered from another context (an external event a step raised, R8.2),
         injected by the reader (one nothing caused, R8.3), or raised by the clock (a temporal event) */
      if (s.kind === "event") {
        const ek = eventKindsOf(domain).get(r.title) || new Set();
        /* the step says who added it (Generation, "Who added a step"): a reader's injection whatever the event's kind */
        if (pick("origin") === "injection") r.via = "injection";
        else if (ek.has("external-event")) r.via = pick("causedBy") ? "delivery" : "injection";
        else if (ek.has("temporal-event")) r.via = "clock";
      }
      const eventName = e => (typeof e === "string" ? e : e && e.name);
      if (Array.isArray(s.events) && s.events.length && s.kind !== "event") r.events = s.events.map(eventName).filter(Boolean);
      if (causeKey && nodeIdOfKey(causeKey)) {
        r.cause = { step: s.causedBy.step };
        if (s.causedBy.event) r.cause.event = s.causedBy.event;
        r.cause.from = nodeIdOfKey(causeKey);
      }
      /* what it set: each change on the row whose path is the longest prefix of the change's path, on the
         instance's card, an element card or an exploded value's card; a whole element, its card; the
         transition, the state field's row */
      const changed = {};
      const mark = (nodeId, key) => {
        if (!nodeId || changed[nodeId] === true) return;
        if (key === true) { changed[nodeId] = true; return; }
        (changed[nodeId] = changed[nodeId] || []).includes(key) || changed[nodeId].push(key);
      };
      const cardsOf = key => [key, ...[...full.values()].filter(f => f.rec.valueItem && f.rec.owner.key === key).map(f => f.rec.key), ...(exploded.get(key) || []).map(v => v.id)]
        .filter(id => rowKeys.has(id));
      /* the row a slot path is drawn on: an element's card whole, else the row whose path is its longest prefix */
      const rowFor = (key, p) => {
        const element = [...full.values()].find(f => f.rec.valueItem && f.rec.owner.key === key && `${f.rec.slotName}[${f.rec.position}]` === p);
        if (element) return { id: element.rec.key, rowKey: true };
        let best = null;
        for (const id of cardsOf(key)) for (const [q, rowKey] of rowKeys.get(id))
          if ((p === q || p.startsWith(q + ".") || p.startsWith(q + "[")) && (!best || q.length > best.q.length)) best = { id, q, rowKey };
        return best;
      };
      const markPath = (key, p) => { const at = rowFor(key, p); if (at) mark(at.id, at.rowKey); };
      for (const c of Array.isArray(s.changes) ? s.changes : []) if (c && isRef(c.target) && typeof c.path === "string") markPath(keyOf(c.target), c.path);
      if (s.transition && aboutKey && byKey.has(aboutKey) && byKey.get(aboutKey).state) markPath(aboutKey, byKey.get(aboutKey).state.field);
      /* several transitions: each on its instance, the state field of its machine marked */
      if (severalTransitions) {
        r.transitions = severalTransitions.filter(isObject).map(tr => {
          const out = { machine: tr.machine, from: tr.from, to: tr.to };
          const key = isRef(tr.about) ? keyOf(tr.about) : aboutKey;
          if (key && key !== aboutKey) { const node = nodeIdOfKey(key); if (node) out.about = node; out.who = labelOfKey(key); }
          const rec = key && byKey.get(key), machine = rec && (rec.cls.def.stateMachines || []).find(m => m.name === tr.machine);
          const field = machine && model.stateFieldOf(rec.cls, machine);
          if (field) markPath(key, field.name);
          return out;
        });
      }
      if (Object.keys(changed).length) r.changed = changed;
      /* the rows whose value the model did not compute (changes[].by): a creation's default, or a stub's */
      const givenBy = {};
      for (const c of Array.isArray(pick("changes")) ? pick("changes") : []) {
        if (!c || !c.by || !isRef(c.target) || typeof c.path !== "string") continue;
        const at = rowFor(keyOf(c.target), c.path);
        if (at && at.rowKey !== true) (givenBy[at.id] = givenBy[at.id] || {})[at.rowKey] = c.by === "default" ? "default" : "stub";
      }
      if (Object.keys(givenBy).length) r.given = givenBy;
      /* what the model contradicts, the alerts, the calls and what answered them, what the operation returned */
      const defects = (Array.isArray(pick("defects")) ? pick("defects") : []).filter(d => d && d.code);
      if (defects.length) r.defects = defects.map(d => ({ code: String(d.code), message: String(d.message || "") }));
      const alerts = (Array.isArray(pick("alerts")) ? pick("alerts") : []).filter(a => a && a.invariant);
      /* the cards whose alert-level invariant broke (§12 `alerted`), and a line each */
      const alertLines = alerts.map(a => { const key = isRef(a.about) ? keyOf(a.about) : null; return { invariant: String(a.invariant), description: a.description, key, node: key && nodeIdOfKey(key) }; });
      const alerted = [...new Set(alertLines.map(a => a.node).filter(Boolean))];
      if (alerted.length) r.alerted = alerted;
      const stubAuthor = new Map((Array.isArray(g.stubs) ? g.stubs : []).filter(isObject).map(x => [x.operation, x.author]));
      /* a written stub's file, as the generation records it (relative to the generation's folder) */
      const stubFile = new Map((Array.isArray(g.stubs) ? g.stubs : []).filter(x => isObject(x) && x.author !== "default" && typeof x.file === "string" && x.file).map(x => [x.operation, x.file]));
      const calls = (Array.isArray(pick("calls")) ? pick("calls") : []).filter(c => c && c.target);
      if (calls.length) r.calls = calls.map(c => {
        /* §12: what answered it (`by`); its target and result go into its line */
        const by = !c.stub ? "none" : stubAuthor.get(c.stub) === "default" ? "default" : "stub";
        return Object.assign({ by, target: String(c.target), result: c.result !== undefined ? valueWords(c.result) : undefined }, by === "stub" && stubFile.has(c.stub) ? { file: stubFile.get(c.stub) } : {});
      });
      if (pick("returned") !== undefined && r.outcome !== "rejected") r.returned = valueWords(pick("returned"));
      /* the log names them by reference (created) or as the individual (removed); a description as { ref, key } */
      const nodesOf = list => (Array.isArray(list) ? list : []).map(x => (isObject(x) && isRef(x.ref) ? x.ref : x))
        .map(x => (isRef(x) || isIndividual(x) ? nodeIdOfKey(keyOf(x)) : null)).filter(Boolean);
      if (nodesOf(s.created).length) r.created = nodesOf(s.created);
      if (nodesOf(s.removed).length) r.removed = nodesOf(s.removed);
      if (s.exact === false) r.exact = false;
      /* a refresh is about no card of its own: the cards it created, changed or removed, and the context group holding
         them all, when one does (where the engine puts its callout) */
      if (s.kind === "refresh") {
        /* the service that refreshed it: `projection.by`, else (an earlier build) the step's `operation` */
        const proj = projectionOf(s);
        if (proj) r.projection = Object.assign({}, proj, !proj.by && s.operation ? { by: s.operation } : {});
        const touched = new Set([...(r.created || []), ...Object.keys(r.changed || {}), ...(r.removed || [])]);
        const cards = nodes.map(n => n.id).filter(id => touched.has(id));
        if (cards.length) r.cards = cards;
        const parents = new Set(cards.map(id => { let n = nodes.find(x => x.id === id); while (n && n.parentId && !n.parentId.startsWith("context:")) n = nodes.find(x => x.id === n.parentId); return n && n.parentId; }));
        if (cards.length && parents.size === 1 && [...parents][0]) r.group = [...parents][0];
      }
      /* every word the reader reads about the step, in the generation's language: the engine composes none */
      const W = T.step, texts = {};
      texts.head = r.via ? W.via[r.via](r.title) : (W.head[s.kind] || (x => x))(r.title);
      if (r.outcome === "rejected") {
        const rj = r.rejection || {};
        texts.refused = rj.kind && rj.kind !== "precondition" && W.refusedBy[rj.kind] ? W.refusedBy[rj.kind](rj.state) : W.refused(rj.state);
        if (rj.precondition || rj.condition) texts.why = W.why(rj.precondition, rj.condition);
        if (rj.reason) texts.reason = W.reason(rj.reason);
        if (rj.unknown || rj.unresolved || rj.notHeld) texts.unknown = W.unknown(rj.unresolved || [], rj.notHeld || []);
        if (rj.also) texts.also = rj.also.map(a => W.also(a.precondition, a.condition));
        if (rj.errorEvent) texts.errorEvent = W.errorEvent(rj.errorEvent);
        if (r.probe) texts.probe = W.probe;
      } else {
        if (r.transition && (r.transition.from || r.transition.to)) texts.transition = W.transition(r.transition.machine, r.transition.from, r.transition.to);
        if (r.transitions) texts.transitions = r.transitions.map(tr => (tr.who ? W.transitionOf(tr.who, tr.machine, tr.from, tr.to) : W.transition(tr.machine, tr.from, tr.to)));
        if (r.events) texts.events = `⇢ ${r.events.join(", ")}`;
        if (r.returned !== undefined) texts.returned = W.returned(r.returned);
      }
      if (r.calls) { texts.calls = r.calls.map(c => W.call(c.target, c.by, c.result, c.file)); r.calls = r.calls.slice(0, r.calls.length > LINES_CAP + 1 ? LINES_CAP : r.calls.length).map(c => Object.assign({ by: c.by, target: c.target }, c.file ? { file: c.file } : {})); }
      if (r.defects) texts.defects = r.defects.map(d => W.defect(d.code, d.message));
      if (alertLines.length) texts.alerts = alertLines.map(a => W.alert(a.invariant, a.description, a.key && a.key !== aboutKey ? labelOfKey(a.key) : ""));
      /* the labels were for the words: the record names cards by node id */
      for (const x of r.transitions || []) delete x.who;
      /* a long list of lines is capped here, with its own "+ N more" line (§12: the callout draws every line given;
         `texts.calls[i]` goes with `calls[i]`, so the records are capped alike) */
      for (const k of ["also", "transitions", "calls", "defects", "alerts"])
        if (Array.isArray(texts[k]) && texts[k].length > LINES_CAP + 1) texts[k] = texts[k].slice(0, LINES_CAP).concat(T.more(texts[k].length - LINES_CAP));
      texts.position = W.position(r.step, r.of);
      if (r.at) texts.at = T.dateTime(r.at);
      if (r.cause) texts.after = W.after(r.cause.event, r.cause.step);
      texts.folded = W.folded;
      r.texts = texts;
      stepRecord = r;
    }

    /* `diagram.run` (§13): the host runs the model from this diagram (option `run`: what is due, the next item's words,
       the fork when acting from a past step) */
    function runOf() {
      if (!isObject(o.run)) return {};
      /* what is due, once the host has counted it: counted after the step is drawn, off its path (null meanwhile) */
      const counted = Number.isInteger(o.run.due) && o.run.due >= 0, due = counted ? o.run.due : null;
      const run = counted ? { due } : {};
      const fork = isObject(o.run.fork) && Number.isInteger(o.run.fork.at) ? { at: o.run.fork.at, after: Number.isInteger(o.run.fork.after) ? o.run.fork.after : 0 } : null;
      if (fork) run.fork = fork;
      run.texts = { step: R.step, stepTitle: counted ? R.stepTitle(typeof o.run.next === "string" ? o.run.next : "") : R.countingTitle,
        runUntilQuiet: R.runUntilQuiet, runUntilQuietTitle: R.runUntilQuietTitle, due: counted ? R.due(due) : R.counting, quiet: R.quiet, forkGo: R.forkGo, cancel: R.cancel, operations: R.operations, create: R.create, compensate: R.compensate, inject: R.inject,
        submit: R.submit, filled: R.filled, filledByModel: R.filledByModel, required: R.required, narrow: R.narrow, loading: R.loading };
      if (fork) run.texts.fork = R.fork(fork.at, fork.after);
      /* what the generator's history left undone (armed by recipe steps, due before its as-of): counted apart, never due */
      if (Number.isInteger(o.run.undone) && o.run.undone > 0) {
        run.undone = o.run.undone;
        Object.assign(run.texts, { undone: R.undone(o.run.undone), undoneTitle: R.undoneTitle, runUndone: R.runUndone });
        /* the one the reader may run, by choice (D26): the agenda's first item as the host gave it (`item`, sent back
           unchanged by the engine) and its words for the button's tooltip: its command's operation or its event, the
           instance it is about, when it was due */
        const given = o.run.undoneNext;
        const item = isObject(given) && isObject(given.item) ? given.item : isObject(given) ? given : null;
        if (item) {
          const what = typeof item.command === "string" && item.command ? operationLabelsOf(domain).get(item.command) || item.command
            : typeof item.event === "string" && item.event ? item.event
            : item.kind === "refresh" && isObject(item.projection) && item.projection.entity ? R.refresh(String(item.projection.entity)) : String(item.kind || "");
          /* what it is about: the item's `about`, else the argument that designates an entity (R2.5: `<entity>Id`) */
          let aboutRef = isRef(item.about) ? item.about : null;
          if (!aboutRef && isObject(item.arguments) && typeof item.command === "string") {
            const cmd = commandsOf(domain).get(item.command);
            for (const fd of cmd ? cmd.fields : []) {
              const v = item.arguments[fd.name], c = v != null && typeof v !== "object" ? designatedBy(fd, item.context || cmd.context) : null;
              if (c) { aboutRef = { $ref: c.def.name, id: v }; break; }
            }
          }
          const ak = aboutRef ? keyOf(aboutRef) : null;
          const about = !ak ? "" : byKey.has(ak) || unheld.has(ak) ? labelOfKey(ak) : `${words(aboutRef.$ref)} #${idPrefix(aboutRef.id)}`;
          const after = isObject(item.causedBy) && typeof item.causedBy.event === "string" && item.causedBy.event !== what ? item.causedBy.event : "";
          const label = isObject(given) && typeof given.label === "string" && given.label ? given.label
            : R.undoneNext(what, about, typeof item.due === "string" && item.due ? T.dateTime(item.due) : "", after);
          run.undoneNext = { item: JSON.parse(JSON.stringify(item)), label };
        }
      }
      /* the external events a reader may inject (R8.3; the app is the only way to): each with its fields, a uuid named
         after a class (paymentId) offered the instances of that class the document holds */
      /* the external events a reader may inject (R8.3; the app is the only way to), with their fields: bounded by the
         model's events, not by the cards drawn */
      const inject = externalEventsOf(domain).map(ev => Object.assign({ event: ev.name, label: ev.name }, ev.context ? { context: ev.context } : {}, { fields: injectFieldsOf(ev) }));
      if (inject.length) run.inject = inject;
      return { run };
    }
    const file = {
      version: 1,
      model: { id: modelId, name, metamodel: "domain-instance", elements,
        relations: relations.map(r => ({ id: r.id, type: r.type, sourceElementId: r.sourceElementId, targetElementId: r.targetElementId, data: r.data })) },
      diagram: Object.assign({ id: modelId + "#objects", name, layout: Object.assign({}, LAYOUT, isObject(view.layout) ? view.layout : {}) },
        stepRecord ? { step: stepRecord } : {}, kAsked !== undefined || notKnownMap.size ? { texts: Object.assign({}, T.marks) } : {}, runOf(), { nodes, edges }),
    };
    if (g.description) file.model.description = g.description;
    failOn(diagnostics, o.strict);
    /* what a card can do, computed when the reader opens its menu (never for every card on each step): the
       entries of §13 for that card, a plain copy the host answers the engine's onMenu with */
    const fresh = x => JSON.parse(JSON.stringify(x));
    const menuOf = nodeId => {
      const rec = typeof nodeId === "string" && full.has(nodeId) ? byKey.get(nodeId) : null;
      return rec && !rec.valueItem && operationsFn ? fresh(runEntriesOf(rec)) : {};
    };
    return { file, diagnostics, menuOf };
  }

  return { generationDiagram, checkGeneration, indexModel, keyOf, sameValue, KINDS_FALLBACK, LAYOUT };
})();

/* Node (scripts/build-instance-story.mjs); the browser ignores this block */
if (typeof module !== "undefined" && module.exports) module.exports = SpecyGenerationDiagrams;

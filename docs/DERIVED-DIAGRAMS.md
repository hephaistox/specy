# Derived diagrams, mount API and the `domain-class` / `state-machine` metamodels

This document is the contract shared by the engine renderers and by external
converters (the Specy Navigator's `domain-to-diagram.js`) that turn a parsed
`.domain` model into a `DiagramFile`. Everything here is normative.

## 1. Mount API (bundle global)

The IIFE bundle exposes `window.SpecyDiagramEngine`:

```ts
type MountOptions = {
  fitView?: boolean;          // default true
  storagePrefix?: string;     // default: model.metamodel
  interactive?: boolean;      // default true; false = read-only embed
  wheel?: 'pan' | 'page';     // default 'pan'; 'page' for islands inside a scrolling page
  autoHeight?: boolean;       // default false; renderer sets container height from the layout result
  logo?: boolean;             // default true; false hides the specy.ai corner logo (host already branded)
  onNavigate?: (ref: { modelId: string; elementId: string } | undefined, node: DiagramNode) => void;
};

SpecyDiagramEngine.mount(container: HTMLElement | string, file: DiagramFile, opts?: MountOptions): { unmount(): void };
SpecyDiagramEngine.knownMetamodels(): string[];
```

- `mount` validates `file` exactly like the data loader, picks the renderer
  from `file.model.metamodel`, and renders into `container` (an element or an
  element id). It returns a handle whose `unmount()` disposes the React root.
- Several diagrams may be mounted on one page at the same time. Nothing in
  the engine may assume a single instance: no `window`-level key listeners,
  no `document.getElementById(containerId)` lookups, no module-level mutable
  state keyed on one diagram.
- Node double-click calls `opts.onNavigate(node.data.modelRef, node)` and also
  dispatches `new CustomEvent('specy-diagram:navigate', { detail: { modelRef, nodeId } })`
  on the container.
- `mount` guarantees the container has an `id` (it assigns one when missing)
  and passes it as `containerId`; renderers use it only to reach their own
  container element (e.g. for `autoHeight`), never to find other instances.
- Renderers wrap their output so that all `EngineOptions` are honoured:
  `interactive: false` → `DiagramRenderer` disables drag/resize/reconnect/
  delete/undo/selection; `wheel: 'page'` → `zoomOnScroll`, `panOnScroll` and
  `preventScrolling` are all off; `autoHeight` → after layout the renderer
  sets `container.style.height = <layout height + 40>px`.
- The legacy auto-bootstrap (`window.SPECY_DIAGRAM` + `#diagram`) keeps working
  unchanged; it is just `mount()` called at load time.

## 2. Layout hint

`Diagram` gains an optional `layout` field:

```ts
type Diagram = {
  id: string; name: string;
  layout?: { engine?: 'dagre'; rankdir?: 'LR' | 'TB' | 'RL' | 'BT'; nodesep?: number; ranksep?: number; marginx?: number; marginy?: number; shelf?: boolean; shelfGap?: number };
  nodes: DiagramNode[];   // position is OPTIONAL when layout is present
  edges: DiagramEdge[];
};
```

`src/layout.ts` exports `layoutDiagram(diagram, hint, measure?)`. Renderers
call it themselves (they know how to size their nodes); `DiagramRenderer`
also calls it as a generic fallback when `diagram.layout` is set and some
node lacks a position. Positions persisted in localStorage by the user
override computed ones (existing behaviour of `DiagramRenderer`), so an
auto-laid-out diagram can be hand-tuned.

## 3. `domain-class` metamodel (module class diagram)

One DiagramFile per **module** of a bounded context.

```jsonc
{
  "version": 1,
  "model": {
    "id": "<org>.<context>.<module>",
    "name": "<module name>",
    "metamodel": "domain-class",
    "elements": [
      {
        "id": "<element id from the parser>",
        "type": "entity",                       // entity | readonly-entity | aggregate | value | enum | domain-service | application-service | infrastructure-service | interface
        "data": {
          "name": "RideRequest",
          "description": "…",
          "module": "rides",                    // home module name
          "identity": "id: RideRequestId",       // optional
          "fields":     [{ "name": "…", "type": "…", "optional": false, "note": "…" }],
          "operations": [{ "label": "…", "sig": "(…): …" }],
          "values":     ["…"],                   // enum literals
          "exposes":    ["…"],                   // interface signatures
          "invariants": ["…"]                    // names of invariants scoped to this element
        }
      }
    ],
    "relations": [
      {
        "id": "r0",
        "type": "contains",                     // contains | calls | delegates-to | describes | exposes | projects | composes | reference | attribute-type
        "sourceElementId": "…", "targetElementId": "…",
        "data": { "label": "CONTAINS" }         // label as drawn; reference: "name card"; attribute-type: field name
      }
    ]
  },
  "diagram": {
    "id": "<model id>#class", "name": "<module name>",
    "layout": { "engine": "dagre", "rankdir": "LR", "nodesep": 26, "ranksep": 80 },
    "nodes": [
      { "id": "<element id>", "type": "class-card",
        "data": { "modelRef": { "modelId": "…", "elementId": "…" },
                  "name": "…", "kind": "entity", "kindLabel": "E", "kindTitle": "Entity", "kindShort": "Entity", "color": "#F65E5E",
                  "description": "…",
                  "compartments": [ { "rows": [ { "left": "id", "right": "RideRequestId", "cls": "id", "title": "identity id: RideRequestId" } ] } ] } },
      { "id": "ghost:<element id>", "type": "ghost-card",
        "data": { "modelRef": { "modelId": "<home module model id>", "elementId": "…" },
                  "name": "…", "kind": "value", "kindLabel": "V", "kindTitle": "Value Type", "color": "#8d7e63", "module": "<home module name>" } }
    ],
    "edges": [
      { "id": "e0", "source": "…", "target": "…", "type": "class-edge",
        "data": { "modelRef": { "modelId": "…", "relationId": "r0" }, "label": "CONTAINS", "strong": true, "quiet": false } }
    ]
  }
}
```

Rules (ported from the Navigator's `diagram.js`):

- Node `data.compartments` is **precomputed by the converter** (identity row
  first with `cls: "id"`, then typed fields `name : Type?`, then enum literals
  `cls: "lit"`, then operations `cls: "op"` (`label` left, `sig` right;
  interfaces use their `exposes` strings), then `{ invariant }` rows
  `cls: "inv"`). Rows are capped: 12 fields, 10 operations, 8 literals; the
  cap row is `{ "left": "+ N more…", "cls": "more" }`.
- The renderer sizes cards from the compartments: `HEAD 40 + Σ(10 + rows × 18) + 2`
  px high; width 260 for entities/aggregates/services, 250 for interfaces,
  220 for values/enums; ghosts 190 × 44. Then it calls `layoutDiagram` with
  the diagram's hint. Any node that already has a position is left alone.
- Edge styling: `strong` → 1.8 px, `quiet` → opacity .55, else 1.2 px; navy
  stroke `var(--ds-blue-700, #172741)`; closed arrow head; label in Fira Code
  9 px on a `#f6f7f8` chip.
- Cross-module endpoints are `ghost-card` nodes (dashed, badge + name + home
  module). Edges whose endpoint is hidden or unknown are simply absent from
  the file — the converter decides visibility (category toggles), not the
  renderer.
- Double-click → `onNavigate(data.modelRef)`; for ghosts the ref points at the
  element's *home* module model.
- Visual language: reproduce the Navigator's `.specy-node` / `.cc-*` /
  `.specy-ghost` / `.specy-legend` CSS from `ui/app.css`, expressed with the
  design tokens in `src/styles/ds-tokens.css` (always with a hex fallback:
  `var(--ds-blue-700, #172741)`).

## 4. `state-machine` metamodel (UML statechart)

One DiagramFile per **machine** of an entity or aggregate. This **replaces**
the previous timeline renderer, which is re-registered as `state-timeline`
and keeps reading `window.STATEMACHINE` for backwards compatibility.

```jsonc
{
  "version": 1,
  "model": {
    "id": "<element id with ':' → '.'>.<machine slug>",   // e.g. business-loan.BL.Loan.From-disbursement-to-closure
    "name": "<Entity> · <machine>",
    "metamodel": "state-machine",
    "elements": [
      { "id": "[*]",      "type": "initial", "data": {} },                              // present iff the machine has an initial state / start transitions
      { "id": "<state>",  "type": "state",   "data": { "name": "Requested", "description": "…", "invariants": ["…"], "initial": true, "final": false } }
    ],
    "relations": [
      { "id": "t0", "type": "transition", "sourceElementId": "[*]", "targetElementId": "Requested", "data": { "operation": "Request ride", "guard": "…" } },
      { "id": "t1", "type": "transition", "sourceElementId": "Requested", "targetElementId": "Assigned", "data": { "operation": "Assign driver", "guard": "" } }
    ]
  },
  "diagram": {
    "id": "<model id>#statechart", "name": "<Entity> · <machine>",
    "layout": { "engine": "dagre", "rankdir": "TB", "nodesep": 55, "ranksep": 65 },
    "nodes": [
      { "id": "[*]",     "type": "sm-initial", "data": { "modelRef": { "modelId": "…", "elementId": "[*]" } } },
      { "id": "<state>", "type": "sm-state",   "data": { "modelRef": { "modelId": "…", "elementId": "<state>" }, "name": "…", "description": "…", "invariants": ["…"], "initial": true, "final": false } }
    ],
    "edges": [
      { "id": "t1", "source": "Requested", "target": "Assigned", "type": "sm-transition",
        "data": { "modelRef": { "modelId": "…", "relationId": "t1" }, "operation": "Assign driver", "guard": "" } }
    ]
  }
}
```

Rules (ported from the Navigator's `buildStateGraph` and the three custom
edges):

- The renderer sizes states (`36 + name.length × 7`, widened by invariant
  rows, clamped 110–250; height `33 + (invariants ? 6 + n × 16 : 0)`, +3 for
  final states with invariants; initial dot 16 × 16), runs dagre TB **without
  self-loops**, then post-processes edges:
  - self-loop → arc on the right of the state, nested outward when several;
  - target above source → "back" bow around the left side;
  - long edge whose straight line would cross a state → sideways bow that
    clears the obstacle (try offsets −110, 110, −180, 180);
  - otherwise a "fan" edge whose endpoints are spread along the node border
    and whose label is staggered vertically among siblings.
- Label: `operation [guard]`, guard truncated at 30 chars.
- Final states double-bordered; invariants render as `{ … }` rows.
- Read-only by default in the Navigator (`interactive: false`, `wheel: 'page'`),
  but the renderer must work with editing on too.
- Visual language: `.specy-state`, `.specy-state-invs`, `.specy-sm-initial`
  from `ui/app.css`, on design tokens with fallbacks.

## 5. Storage prefixes

Derived diagrams are keyed per model so edits never bleed across modules or
machines: the Navigator passes `storagePrefix = model.id`. Renderers must use
`useStoragePrefix()` / the prefix prop, never a literal.

## 6. Element ids

Node ids equal the parser's element ids (`<fileStem>:<ctxShort>:<Name>` shape —
context-scoped, no module segment; see `ui/domain-parser.js` `idOf`). Model ids
use the same segments joined with `.` (`moduleModelId` / `machineModelId` in
`ui/domain-to-diagram.js`). They are stable across re-parses, which is
what makes persisted positions meaningful for derived diagrams. Ghost node
ids are prefixed `ghost:`. State ids are the bare state names within one
machine's file.

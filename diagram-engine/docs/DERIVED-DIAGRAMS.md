# Derived diagrams, mount API, groups / node actions, and the `domain-class` / `state-machine` / `software-architecture` / `domain-instance` metamodels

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
  selectable?: boolean;       // default: interactive; true = a read-only embed still selects (onSelect), no edits
  wheel?: 'pan' | 'page';     // default 'pan'; 'page' for islands inside a scrolling page
  autoHeight?: boolean;       // default false; renderer sets container height from the layout result
  logo?: boolean;             // default true; false hides the specy.ai corner logo (host already branded)
  minimap?: boolean;          // default true; false hides the overview minimap (domain-class, domain-instance)
  legend?: boolean;           // default true; false hides the edge legend panel (domain-class, domain-instance)
  onNavigate?: (ref: { modelId: string; elementId: string } | undefined, node: DiagramNode) => void;
  onSelect?: (ref: { modelId: string; elementId: string } | undefined, node: DiagramNode | undefined) => void;
  onLevelsChange?: (levels: Record<string, 1 | 2 | 3>, changed: string[]) => void;
  persist?: boolean;          // default true; false: the engine never touches localStorage (§10)
  view?: DiagramView;         // the initial view, applied instead of what localStorage holds (§10)
  onViewChange?: (view: DiagramView) => void;   // debounced, once per gesture (§10)
  edit?: boolean;             // default false; true: the reader edits the instances (§11); needs interactive
  onEdit?: (request: EditRequest) => void | EditAnswer | Promise<EditAnswer | void>;   // §11
};

type DiagramView = {          // = positions / sizes / levels of a generation's `view`
  positions: Record<string, { x: number; y: number }>;    // by node id; parent-relative for group members
  sizes: Record<string, { width: number; height: number }>;
  levels: Record<string, 1 | 2 | 3>;                       // chosen levels, by group node id
};

type MountHandle = {
  unmount(): void;
  focus(target: string | { elementId: string }): boolean;
  setLevels(levels: Record<string, 1 | 2 | 3>): boolean;   // { [group node id]: level }
  getLevels(): Record<string, 1 | 2 | 3>;                  // every group's level
  fitView(): void;
  update(file: DiagramFile, opts?: { changed?: Record<string, true | string[]> }): void;   // §10, §11
  getView(): DiagramView;                                                                 // §10
  answer(id: string, answer: EditAnswer): boolean;                                        // §11
  setEdit(on: boolean): void;                                                             // §12
};

SpecyDiagramEngine.mount(container: HTMLElement | string, file: DiagramFile, opts?: MountOptions): MountHandle;
SpecyDiagramEngine.knownMetamodels(): string[];
```

- `mount` validates `file` exactly like the data loader, picks the renderer
  from `file.model.metamodel`, and renders into `container` (an element or an
  element id). It returns a handle whose `unmount()` disposes the React root
  and whose `focus(target)` selects one node — a node id, or `{ elementId }`
  for the node whose `data.modelRef.elementId` matches — and frames it: the
  groups that fold it away are opened just enough to draw it (its parent at
  level 2 at least, every higher group at 3), it becomes the only selected
  node, and the viewport fits it (animated; a group is framed with its
  members). Until the user pans / zooms or changes the fold levels, auto
  re-layouts keep framing it. `focus` may be called right after `mount`
  (the target is kept until the renderer is ready); it returns false when
  the diagram has no such node.
- `setLevels({ [nodeId]: 1 | 2 | 3 })` sets the fold level (§7) of one or
  several groups. Each entry does what that group's `1 | 2 | 3` control
  does — a group set to 2 or 3 opens its enclosing groups to 3, a group set
  to 1 deselects its members, the levels persist under
  `<storagePrefix>-group-levels` when `interactive`, a frozen diagram
  re-flows around its hand placement (§2) and persists the result — but the
  call is **one** fold change: one re-layout, whatever the number of groups
  (a frozen re-flow sees every change at once, as with the top-right
  `Groups` panel). An enclosing group whose level the call also sets keeps
  that level: an explicit level wins over an implied opening, whatever the
  order of the keys, so a one-entry call is exactly a click on that
  control and a snapshot from `getLevels()` is restored exactly. Like a
  control, it forgets a node `focus` framed (and a `fitView` request); call
  `focus` or `fitView` after it to frame something in the new arrangement.
  Ids that are not groups and invalid levels are ignored; it returns false
  when none of the ids is a group. `getLevels()` returns the level every
  group is set to (the reader's or host's choice, else the authored
  `data.level`, else 3; a group inside a level-2 group is drawn folded
  whatever its own level), so `setLevels(getLevels())` changes nothing.
- `fitView()` frames the whole diagram (animated). Until the user pans /
  zooms or the fold levels change, re-layouts keep framing it — in a frozen
  diagram too, whose re-flow otherwise leaves the viewport alone — so
  `setLevels(…)` followed by `fitView()` frames the re-laid-out diagram.
- All handle methods may be called right after `mount`: `focus`, `setLevels`
  and `fitView` are kept, in order, until the renderer is ready; `getLevels`
  answers from the file, the persisted levels and the pending `setLevels`.
- `update(file)` redraws a new version of the same diagram in place, and
  `view` / `getView()` / `onViewChange` / `persist` hand the reader's
  arrangement to the host: §10.
- Fold-level changes call `opts.onLevelsChange(levels, changed)` — `levels`
  as `getLevels()` returns them, `changed` the ids of the groups whose level
  changed — whoever made them: a group's control or menu, the top-right
  `Groups` panel, `focus` opening the groups around its target, `setLevels`.
  The engine also dispatches `new CustomEvent('specy-diagram:levels', {
  detail: { levels, changed } })` on the container. The initial levels are
  not reported; a call that changes nothing reports nothing.
- Selection changes call `opts.onSelect(node.data.modelRef, node)` with the
  most recently selected node (user click or `focus`), and
  `opts.onSelect(undefined, undefined)` once the selection is empty; the
  engine also dispatches `new CustomEvent('specy-diagram:select', { detail:
  { modelRef, nodeId } })` on the container. The initial, empty selection is
  not reported.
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
  delete/undo and, unless `selectable: true`, selection; `wheel: 'page'` → `zoomOnScroll`, `panOnScroll` and
  `preventScrolling` are all off; `autoHeight` → after layout the renderer
  sets `container.style.height = <layout height + 40>px`.
- `logo`, `minimap` and `legend` drop the engine's own chrome for a host
  that brings its own or embeds the diagram in a narrow pane; every
  renderer that draws the piece honours the option (the minimap and the
  legend exist in `domain-class` and `domain-instance` only).
- The legacy auto-bootstrap (`window.SPECY_DIAGRAM` + `#diagram`) keeps working
  unchanged; it is just `mount()` called at load time.

## 2. Layout hint

`Diagram` gains an optional `layout` field:

```ts
type Diagram = {
  id: string; name: string;
  layout?: {
    engine?: 'dagre'; rankdir?: 'LR' | 'TB' | 'RL' | 'BT'; nodesep?: number; ranksep?: number;
    marginx?: number; marginy?: number; shelf?: boolean; shelfGap?: number;
    groupPadding?: number;   // inner padding of a group around its members (default 16)
    groupHeader?: number;    // room for a group's header above its members (default 60)
    shelfColumns?: number;   // columns of the edge-less members' grid inside a group (default ≈ √n)
    handles?: 'auto';        // edges without handles get their sides from the current geometry
  };
  nodes: DiagramNode[];   // position is OPTIONAL when layout is present
  edges: DiagramEdge[];
};
```

`src/layout.ts` exports `layoutDiagram(diagram, hint, measure?, options?)`.
Renderers call it themselves when they know how to size their nodes
(`domain-class`, `state-machine`); every node then has a position and the
generic path below is off.

**Groups.** The layout is group-aware (§7): each group's visible members are
laid out in the group's own frame — dagre on the edges between them, a grid
(`shelfColumns`) for the edge-less ones — the group is sized to fit them
under a `groupHeader` band with `groupPadding` around, and the group then
takes part in its parent's layout as one box. An edge between nodes deeper in
the tree counts, at each level, between the ancestors of its endpoints that
are siblings there. Hidden members (inside a folded group) are skipped and
lift to the folded box, which is laid out at its folded size. A group's
`data.layout` overrides the hint for its members (e.g. its own `rankdir`):
the hint that applies to a group is the diagram's `layout` merged with the
group's own `data.layout`. It governs that group only — how its members are
arranged, and its own frame (`groupHeader`, `groupPadding`) — and never
cascades: a group nested in it merges its own `data.layout` over the
diagram's hint, not over its parent's. The header of a group drawn open is
exactly as tall as the `groupHeader` of the hint that applies to it: the
engine hands that height to the group node (`GroupNode` sets the CSS custom
property `--specy-group-header`, which a renderer's styles use for the header
band — the `domain-instance` renderer does), so the band and the room the
layout reserves never disagree. A converter sets a header's height through
the hint only.

**Generic auto layout (`DiagramRenderer`).** A diagram with a `layout` hint
and at least one node without `position` is *auto-laid-out*:

1. *seed* — laid out synchronously with explicit sizes or the 200 × 60
   default, every group open, then at the persisted fold levels. Nodes that
   carry only `style.width` keep no height: React Flow measures them from
   their content (text wraps at the authored width).
2. *measured* — once React Flow has measured every drawn node, the diagram is
   laid out again with the real sizes, then fitted. The viewport stays
   invisible until then (at most 1.5 s), so the seed is never seen.
3. *reflow* — while the diagram is **pristine**, every fold-level change and
   every change of a drawn leaf's measured size (a group unfolded, web fonts
   landing) re-runs the layout; a level change also re-fits the viewport.

The user's first drag, align / distribute or resize ends the pristine state:
the diagram is **frozen**. The position of every node and the size of every
group are persisted (`<prefix>-node-positions` / `-node-sizes`), what the user
placed stays where they put it, and a reload reproduces it exactly. An
**Auto layout** button (top-right, next to the group levels) drops those
edits — not the fold levels — and returns to the pristine layout; "Clear
modifications" does the same and also resets the levels.

**A fold-level change never leaves boxes overlapping**, pristine or frozen. A
box that opens grows and one that folds shrinks; the layout follows:

- *pristine* — the whole diagram is laid out again (step 3 above);
- *frozen* — the hand placement is kept and the diagram re-flows just enough
  (`reflowFrozen` in `src/utils/auto-layout.ts`):
  1. the **inside** of a group is laid out again, by the auto layout and in
     the group's own frame, when the stored one was arranged for another
     configuration: the group's level changed (name-only members ↔ full
     members), it is drawn at this level for the first time, or one of its
     member groups was folded or unfolded while it was itself folded. A group
     folded and opened again at the same level keeps its inside, hand-placed
     members included;
  2. a group whose drawn size changed keeps its **top-left corner**, and the
     siblings it faces keep their **distance** to it, down first, then across:
     a box below it is pushed down by what it grew and comes back up by what
     it shrinks, a box to its right likewise; a box pushed that way pushes the
     boxes behind it in turn. Two boxes side by side that both grow push by
     the larger growth, not by the sum. A box that is not in the way does not
     move, and a box that did not change is only an obstacle: nothing is
     brought closer to it than the layout's `nodesep` / `ranksep` (the smaller
     of the two), or than it already was;
  3. the enclosing group grows or shrinks by the change of its content's
     extent and is, in turn, a changed box among its own siblings — up to the
     top level.

  Folding back therefore restores the arrangement the user had. The viewport
  does not move (the control that was clicked stays under the pointer) unless
  the host focused a node, which is then framed. The new positions and group
  sizes are persisted. A hand-placed diagram without a `layout` hint is not
  concerned: it is authored fully open, and folding only shrinks its boxes.

`handles: 'auto'`: an edge that names neither `sourceHandle` nor
`targetHandle` is attached, on every render, to the sides facing each other
(`pickSides`, centre-delta rule, on the drawn — projected — rectangles), so
edges follow drags and folds. Converters of auto-laid-out diagrams should
leave handles out.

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
- Class cards and ghosts carry the `⋯` action menu of §7 (highlight
  incoming / outgoing, isolate, and the declared `data.actions`) over their
  top-left corner; it changes nothing in the geometry above.
- Visual language: reproduce the Navigator's `.specy-node` / `.cc-*` /
  `.specy-ghost` / `.specy-legend` CSS, now in `src/DomainClassApp.css` (it
  left `app/app.css` in app commit `021b22d`), expressed with the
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
  in `src/StateChartApp.css` (they left `app/app.css` in app commit
  `021b22d`), on design tokens with fallbacks.

## 5. Storage prefixes

Derived diagrams are keyed per model so edits never bleed across modules or
machines: the Navigator passes `storagePrefix = model.id`. Renderers must use
`useStoragePrefix()` / the prefix prop, never a literal.

## 6. Element ids

Node ids equal the parser's element ids (`<fileStem>:<ctxShort>:<Name>` shape —
context-scoped, no module segment; see `app/domain-parser.js` `idOf`). Model ids
use the same segments joined with `.` (`moduleModelId` / `machineModelId` in
`app/domain-to-diagram.js`). They are stable across re-parses, which is
what makes persisted positions meaningful for derived diagrams. Ghost node
ids are prefixed `ghost:`. State ids are the bare state names within one
machine's file.

## 7. Groups, detail levels and node actions (engine-wide)

These apply to every metamodel rendered through `DiagramRenderer`.

### Groups

- A node is a **group** iff some other node names it as `parentId`. Members
  carry `parentId` and `extent: "parent"` and their `position` is
  **parent-relative** (React Flow subflow semantics). A group must precede its
  members in `diagram.nodes`; the engine re-orders defensively but converters
  should emit them in that order.
- Groups nest (a group may be a member of another group).
- A diagram with groups either ships a position for every node (hand-placed,
  e.g. `src/architecture-data.ts`) or ships none and a `layout` hint: the
  layout is group-aware and sizes the groups (§2).
- A group node's `data` may carry `level` (`1 | 2 | 3`, the authored default,
  3 when absent), `foldedWidth` (width of the level-1 box, default 220) and
  `layout` (hint overrides for its members, §2).
- Detail levels: **1** — the group is a compact box showing its name; members
  and their internal edges are hidden; every edge between a member and a node
  outside the group is re-attached to the group, aggregated **one edge per
  (source, target)** with `data: { aggregated: true, count, members: [{ id,
  label, sourceName, targetName }] }` and the id `agg:<source>:<target>`;
  it is drawn as a plain line with no label (hovering it lists its members)
  (an edge already drawn between that source and target joins the
  aggregate). **2** — members render name-only (`data.compact: true`, fixed
  30 px height, authored width and position). **3** — as authored.
- Nesting: folding a group hides everything below it, whatever the inner
  levels; a group that is a member of an open level-2 group is drawn as its
  folded box (like a leaf drawn name-only). With system ⊃ container ⊃
  component nesting, "all groups 1 / 2 / 3" are the C4 context / container /
  component views. Opening a group (level 2 or 3) from its control or menu
  opens its enclosing groups to level 3. A group's `1 | 2 | 3` control shows
  the level it is drawn at.
- Levels persist under `<storagePrefix>-group-levels` (only when
  `interactive`) and are cleared by "Clear modifications". Folding is a view
  operation: it is not part of the undo history and never appears in an
  export (exports contain the base nodes/edges — no `hidden`, no `agg:`).
- A host sets and reads levels through the mount handle (`setLevels`,
  `getLevels`) and follows them with `onLevelsChange` /
  `specy-diagram:levels` (§1); `setLevels` behaves as the controls do.
- **Edges give way over group headers.** Edges are stacked above the group
  boxes (opaque bodies must not hide them). An edge takes the pointer only
  through its invisible band (React Flow's interaction path, 20 px, hit on
  its stroke only — never the area between a curve and its chord) and its
  invisible reconnect anchors; over the header band of every group drawn
  open (`groupHeader` tall, §2; 60 px when the diagram has no hint) and over
  the whole box of every group drawn folded, those hit areas are clipped
  away. A click there reaches the group's menu, its `1 | 2 | 3` control or
  its title (drag, double-click); everywhere else an edge stays selectable
  and hoverable as before. Nothing is drawn differently. An edge drawn
  without a band (`interactionWidth: 0`) keeps its line as hit area.
- `EntityRelationApp` registers the group node type as `er-group`; its header
  shows the name, an optional `subtitle`, a `1 | 2 | 3` control and the action
  menu; double-clicking the header cycles the level. The top-right panel's
  `Groups 1 2 3` sets every group (the button of the level they all share is
  lit). A diagram without an `er-frame` gets the frame's Import / Export /
  Clear modifications menu in a top-left panel.

### Node actions

- Built-in actions: highlight incoming / highlight outgoing (only when the
  node has a visible edge in that direction), isolate neighbourhood (only
  when it has any visible edge), clear highlight (while active); groups add
  collapse / compact / expand. Highlighting is transient view state: lit
  nodes/edges get the `is-highlighted` class, the rest `is-dimmed` (dimmed
  edges also get `data.dimmed: true` for their labels); Escape or a pane
  click clears it. A highlighted member lights its group box; a highlighted
  group lights its members.
- Declared actions: `data.actions: DeclaredNodeAction[]` with
  `{ id?, label, href?, target?, navigate?, group?, title? }` — see the README
  "Node actions" section for the rules. A renderer may add metamodel-specific
  actions through `DiagramRenderer`'s `resolveActions` prop.
- The `⋯` trigger sits in the node's top-left corner and replaces the top-left
  resize handle; group and frame headers render it inline. Every node kind
  has it: `er-*` nodes (through `NodeShell`), groups, and the `class-card`
  and `ghost-card` of `domain-class` (also the ghosts of `domain-instance`),
  where it overlays the card's corner without changing its size — so a
  converter may declare `data.actions` on class cards (e.g. a "Show
  instances" link). A node with no
  applicable action (unconnected, no declared actions, no active highlight)
  renders no trigger and keeps its top-left resize handle.

## 8. `software-architecture` metamodel (C4-style)

One DiagramFile per **system in focus** (a `.arch` file). Rendered by
`EntityRelationApp`. Two variants share the model below:

- *hand-placed* — the reference dataset `src/architecture-data.ts` (the
  Sniplink example of `metamodels/examples/url-shortener/url-shortener.arch`):
  every node positioned and sized, the system drawn as the decorative
  `er-frame`;
- *derived* — the Specy Navigator's converter (`app/arch-to-diagram.js`,
  fixture `examples/diagrams/navigator-architecture.json`): no positions,
  `layout: { engine: "dagre", rankdir: "TB", handles: "auto", … }`, the
  system is a foldable `er-group` (`kind: "system"`) containing the
  containers, so the fold levels are the C4 zoom levels (§7). Model id
  `<file stem>-architecture`; leaves carry only `style.width`.

```jsonc
{
  "model": {
    "id": "<system slug>-architecture", "name": "…", "metamodel": "software-architecture",
    "elements": [
      { "id": "Visitor",        "type": "person",         "data": { "name": "Visitor", "kind": "person", "kindLabel": "Person", "subtitle": "<description>" } },
      { "id": "AcmeCdn",        "type": "externalSystem", "data": { "name": "AcmeCdn", "kind": "externalSystem", "kindLabel": "External system", "align": "left", "subtitle": "<description>", "body": { "kind": "kv", "rows": [{ "key": "provides", "value": "EdgeRouting" }] } } },
      { "id": "Sniplink",       "type": "system",         "data": { "name": "Sniplink", "description": "…", "satisfies": ["REQ-NFR-008"], "boundedContexts": ["…"] } },
      { "id": "EdgeApi",        "type": "container",      "data": { "name": "EdgeApi", "kind": "container", "kindLabel": "Container", "subtitle": "<technology>", "description": "…", "provides": ["…"], "satisfies": ["…"], "level": 3 } },
      { "id": "LinkController", "type": "component",      "data": { "name": "LinkController", "kind": "component", "kindLabel": "Component", "align": "left", "subtitle": "«LinkShortening»", "attributes": ["<description>"], "body": { "kind": "kv", "rows": [{ "key": "provides", "value": "LinkCommands, LinkQueries" }, { "key": "requires", "value": "SafetyScanning" }, { "key": "publishes", "value": "LinkShortened → linkEvents" }, { "key": "realizes", "value": "\"Link Shortening\"" }, { "key": "satisfies", "value": "REQ-LNK-001" }] }, "actions": [{ "label": "Open domain module", "href": "/domain/link-shortening/" }] } },
      { "id": "linkEvents",     "type": "channel",        "data": { "name": "linkEvents", "kind": "channel", "kindLabel": "Channel", "align": "left", "subtitle": "on EventBus", "attributes": ["<description>"], "body": { "kind": "kv", "rows": [{ "key": "carries", "value": "LinkShortened, …" }] } } }
    ],
    "relations": [
      { "id": "c10", "type": "connect",    "sourceElementId": "LinkController", "targetElementId": "SafetyScanner", "data": { "interface": "SafetyScanning", "protocol": "gRPC", "style": "sync", "description": "…" } },
      { "id": "p01", "type": "publishes",  "sourceElementId": "LinkController", "targetElementId": "linkEvents", "data": { "messages": ["LinkShortened", "LinkDeactivated"] } },
      { "id": "s01", "type": "subscribes", "sourceElementId": "ClickAggregator", "targetElementId": "clickEvents", "data": {} }
    ]
  },
  "diagram": {
    "nodes": [
      { "id": "node-frame",          "type": "er-frame",   "position": { "x": 300, "y": 60 },  "style": { "width": 1290, "height": 1120 }, "selectable": false, "draggable": false, "zIndex": -1,
        "data": { "modelRef": { "modelId": "…", "elementId": "Sniplink" }, "name": "Sniplink — system in focus", "selectable": false, "draggable": false, "zIndex": -1 } },
      { "id": "node-EdgeApi",        "type": "er-group",   "position": { "x": 600, "y": 130 }, "style": { "width": 580, "height": 310 }, "data": { "modelRef": { "…": "…" }, "name": "EdgeApi", "kind": "container", "subtitle": "Clojure/Ring + Reitit", "level": 3 } },
      { "id": "node-LinkController", "type": "er-concept", "parentId": "node-EdgeApi", "extent": "parent", "position": { "x": 20, "y": 50 }, "style": { "width": 170, "height": 240 }, "data": { "…": "…" } }
    ],
    "edges": [
      { "id": "edge-c10", "type": "er-edge", "source": "node-LinkController", "target": "node-SafetyScanner", "sourceHandle": "source-bottom", "targetHandle": "target-top", "markerEnd": "url(#er-arrow)",
        "style": { "stroke": "#F65D60", "strokeWidth": 1.8 },
        "data": { "modelRef": { "modelId": "…", "relationId": "c10" }, "label": "SafetyScanning · gRPC", "description": "…", "points": [] } }
    ]
  }
}
```

Rules:

- Drawn as nodes: `person`, `externalSystem`, `container`, `component`,
  `channel`. The `system` is the decorative `er-frame` (hand-placed) or an
  `er-group` with `kind: "system"` whose members are the containers
  (derived). A container with
  components (or a broker with channels) is an `er-group` whose members carry
  `parentId`; a black-box container is a plain `er-concept`. `boundedContext`,
  `interface`, and `environment` are not drawn — they appear as the component
  subtitle (`«Context»`), as `provides` / `requires` rows and edge labels, and
  not at all, respectively.
- Drawn as edges: `connect` (label `<interface> · <protocol>`, or the protocol
  alone; `style` `sync` solid 1.8 px, `async` dashed `6 4`, `streaming`
  dashed `2 3`), `publishes` (dashed, label `publishes <messages>`) and
  `subscribes` (dashed, label `subscribes`). `provides` / `requires` /
  `realizes` / `satisfies` are body rows, `hostedOn` is group membership,
  `deploys` is not drawn. A connector from a component to its **own**
  container is kept in the model but not drawn (it would become a self-loop
  when the group folds). The derived variant merges parallel connectors
  (same source, target and style) into one edge listing `data.relationIds`,
  and shortens labels (the full protocol stays in `data.description`).
- `data.kind` selects the node colouring (`er-node--kind-<kind>`); `kindLabel`
  is the eyebrow text.
- Ids: element ids are the `.arch` identifiers; node ids are `node-<id>`, edge
  ids `edge-<relation id>`.

## 9. `domain-instance` metamodel (object diagram)

One DiagramFile per **lens**: one or a few root instances of an entity or
aggregate, their owned parts, and their neighbourhood, taken from a synthy
dataset (or hand-written). It is the object diagram of UML in the visual
language of §3: an instance card is its class card filled in. The audience is
non-technical, so every value is already formatted text, every reference is
drawn as an arrow to the instance it names, and the boundary of an aggregate
is a foldable box.

```jsonc
{
  "version": 1,
  "model": {
    "id": "<class model id>.instances.<lens slug>",    // storage prefix, e.g. acme.mobility.rides.instances.order-7f3d1ee2
    "name": "<lens name>",                               // e.g. "Order #7f3d and its neighbourhood"
    "metamodel": "domain-instance",
    "elements": [
      {
        "id": "Order:7f3d1ee2-…",                      // see Ids below
        "type": "entity-instance",                     // entity-instance | aggregate-instance | value-instance
        "data": {
          "of": "Order",                                 // the class's name, as the ubiquitous language says it
          "ofKind": "entity",                            // entity | aggregate | readonly-entity | value
          "classRef": { "modelId": "<class model id>", "elementId": "<class element id>" },   // optional: the element in the domain-class model
          "label": "order #7f3d",                        // short human handle: a name-like field, else "<entity> #<id prefix>"
          "identity": { "name": "id", "value": "7f3d1ee2-…" },                               // absent for value instances
          "state": { "machine": "OrderLifecycle", "field": "status", "value": "delivered" },   // optional: first machine of the class
          "slots": [                                     // one per field of the class, in the class's order; references and owned collections included
            { "name": "status",      "type": "OrderStatus", "valueKind": "enum",  "value": "delivered" },
            { "name": "totalAmount", "type": "Money",       "valueKind": "value", "value": "1 380.46 EUR",
              "members": [ { "name": "amount", "type": "decimal", "valueKind": "num", "value": "1380.46" },
                           { "name": "currency", "type": "string", "valueKind": "str", "value": "EUR" } ] },
            { "name": "customer",    "type": "Customer",    "valueKind": "ref",   "value": "Ava Harrison", "target": "Customer:7a7cd291-…" },
            { "name": "lines",       "type": "OrderLine",   "valueKind": "owned", "value": "2 lines", "targets": [ "OrderLine:Order:7f3d1ee2-…#1", "OrderLine:Order:7f3d1ee2-…#2" ] },
            { "name": "placedAt",    "type": "datetime",    "valueKind": "date",  "value": "2025-06-07 22:56" },
            { "name": "cancelledAt", "type": "datetime",    "valueKind": "null",  "value": null }
          ],
          "history": [                                   // optional: the machine's walk (synthy_transitions)
            { "from": "[*]", "to": "draft", "on": "Place a new order", "at": "2025-06-07 22:56:42" }
          ],
          "checks": [                                    // optional: derivations / invariants evaluated on this instance
            { "label": "totalAmount = Σ lines.total", "holds": true, "detail": "1380.46 = 690.23 × 2" }
          ]
        }
      }
    ],
    "relations": [
      { "id": "r0", "type": "owns",       "sourceElementId": "Order:7f3d…",   "targetElementId": "OrderLine:Order:7f3d…#1",       "data": { "label": "lines[1]" } },
      { "id": "r1", "type": "references", "sourceElementId": "Order:7f3d…",   "targetElementId": "Customer:7a7c…",                "data": { "label": "customer" } },
      { "id": "r2", "type": "references", "sourceElementId": "Payment:91e0…", "targetElementId": "Order:7f3d…",                   "data": { "label": "order" } },
      { "id": "r3", "type": "value-of",   "sourceElementId": "Order:7f3d…",   "targetElementId": "Money:Order:7f3d….totalAmount", "data": { "label": "totalAmount" } },
      { "id": "r4", "type": "same-value", "sourceElementId": "Order:7f3d…",   "targetElementId": "Payment:91e0…",                 "data": { "label": "totalAmount = amount" } }
    ]
  },
  "diagram": {
    "id": "<model id>#objects", "name": "<lens name>",
    "layout": { "engine": "dagre", "rankdir": "LR", "nodesep": 26, "ranksep": 90, "groupHeader": 44, "groupPadding": 14, "handles": "auto" },
    "nodes": [
      { "id": "boundary:Order:7f3d…", "type": "aggregate-boundary",
        "data": { "modelRef": { "modelId": "…", "elementId": "Order:7f3d…" },
                  "name": "order #7f3d", "subtitle": "Order", "kind": "aggregate", "kindLabel": "Aggregate", "level": 3 } },
      { "id": "Order:7f3d…", "type": "instance-card", "parentId": "boundary:Order:7f3d…", "extent": "parent",
        "data": { "modelRef": { "modelId": "…", "elementId": "Order:7f3d…" },
                  "classRef": { "modelId": "<class model id>", "elementId": "<class element id>" },
                  "name": "order #7f3d", "of": "Order",
                  "kind": "entity", "kindLabel": "E", "kindTitle": "Entity", "color": "#F65E5E",
                  "state": "delivered",
                  "description": "A customer order",
                  "compartments": [
                    { "rows": [
                      { "left": "id",          "right": "7f3d1ee2-…",   "cls": "id", "val": "id",    "title": "id = 7f3d1ee2-…" },
                      { "left": "status",      "right": "delivered",    "val": "enum" },
                      { "left": "totalAmount", "right": "1 380.46 EUR", "val": "value", "title": "Money · amount = 1380.46 · currency = EUR" },
                      { "left": "customer",    "right": "Ava Harrison", "val": "ref",   "target": "Customer:7a7c…" },
                      { "left": "lines",       "right": "2 lines",      "val": "owned" },
                      { "left": "cancelledAt", "right": "—",            "val": "null" }
                    ] },
                    { "rows": [ { "left": "[*] → draft", "right": "2025-06-07 22:56", "cls": "hist", "title": "Place a new order" } ] },
                    { "rows": [ { "left": "{ totalAmount = Σ lines.total }", "cls": "inv", "val": "ok", "title": "1380.46 = 690.23 × 2" } ] }
                  ] } },
      { "id": "ghost:Product:67f1…", "type": "ghost-card",
        "data": { "modelRef": { "modelId": "…", "elementId": "Product:67f1…" },
                  "name": "Product #67f1", "kind": "entity", "kindLabel": "E", "kindTitle": "Entity", "color": "#F65E5E", "module": "Product" } }
    ],
    "edges": [
      { "id": "e0", "source": "Order:7f3d…",   "target": "OrderLine:Order:7f3d…#1",       "type": "instance-link", "data": { "modelRef": { "modelId": "…", "relationId": "r0" }, "label": "lines[1]",    "rel": "owns" } },
      { "id": "e1", "source": "Order:7f3d…",   "target": "Customer:7a7c…",                "type": "instance-link", "data": { "modelRef": { "modelId": "…", "relationId": "r1" }, "label": "customer",    "rel": "references" } },
      { "id": "e3", "source": "Order:7f3d…",   "target": "Money:Order:7f3d….totalAmount", "type": "instance-link", "data": { "modelRef": { "modelId": "…", "relationId": "r3" }, "label": "totalAmount", "rel": "value-of" } },
      { "id": "e4", "source": "Order:7f3d…",   "target": "Payment:91e0…",                 "type": "instance-link", "data": { "modelRef": { "modelId": "…", "relationId": "r4" }, "label": "same Money",  "rel": "same-value" } }
    ]
  }
}
```

Rules:

- **A lens, never the table.** The converter chooses the roots (one instance,
  or a few side by side) and a `depth` of reference hops drawn as full cards
  (default 1). Owned parts are always drawn in full inside their boundary.
  Incoming references to a drawn instance (a `Payment` whose `order` is the
  root) are drawn at depth 1 like outgoing ones. Every `owns` or `references`
  hop counts: the `Product` an `OrderLine` names is two hops from the `Order`.
  Past the depth an instance reached by an outgoing reference is a
  `ghost-card` (dashed; its `module` text is the entity name; no edge leaves
  it) and an incoming reference is simply not drawn (no slot anchors it), so
  the picture stays bounded whatever the dataset size.
- **Boundary.** A root that is an aggregate, or an entity that owns a
  collection of value instances, becomes an `aggregate-boundary` group whose
  members are its own card first, then its owned parts (the `owns` relations),
  then, when values are exploded, the value instances of those members.
  The group node type is the engine's `GroupNode`, so §7 applies: level 1 is
  one box per instance (the "three orders" view), level 3 shows every slot.
  `kindLabel` is `Aggregate` for a declared aggregate, `Boundary` otherwise.
  An instance that owns nothing gets no group. Owned = what the aggregate
  declares (`contains` / child entities) + collections of value instances
  (`lines : OrderLine 1..N`); an entity reached through a reference is
  outside, referenced by identity.
- **Context groups.** A lens that crosses bounded contexts (a story) may
  draw each context as an outer group around its instances:

  ```jsonc
  { "id": "context:Engagement", "type": "aggregate-boundary",
    "data": { "name": "④ Engagement", "subtitle": "Engage Sports · le pilote s'inscrit et paie",
              "kind": "context", "kindLabel": "Contexte", "level": 2, "foldedWidth": 480,
              "layout": { "rankdir": "RL", "nodesep": 28, "ranksep": 96, "groupHeader": 64, "groupPadding": 20 } } }
  ```

  - It is the engine's group node (§7) with `data.kind: "context"`. No model
    element stands behind it: no `modelRef`, no `classRef` (a bounded
    context is not an instance), so `onSelect` and `onNavigate` (a
    double-click on its body) report it with an undefined ref. Its id is
    `context:<Context>`, the context's name as the model declares it.
  - `name` is its title (the context's name, or the step of a story it
    stands for); `subtitle`, optional, one line (where the context lives,
    what happens there); `kindLabel` the word for "context" in the reader's
    language.
  - Members: the aggregate boundaries of that context's instances (each
    still followed by its own members), its cards that are in no boundary,
    its ghosts. Nesting is context ⊃ boundary ⊃ cards: a context group is
    never a member of another group, and every card in it is an instance of
    that context (an owned part lives in its owner's context). Context
    groups come in the converter's order; an instance whose context is not
    drawn as a group stays at the top level.
  - `data.layout` applies to the context group alone (§2): its `rankdir`,
    `nodesep`, `ranksep`, `shelfColumns` arrange its boundaries and cards,
    its `groupHeader` and `groupPadding` its own frame. The boundaries inside
    it are laid out with the diagram's hint and their own `data.layout`,
    never with the context's.
  - `data.level` is the authored level (default 3): 3 shows every slot; 2
    shows each boundary folded (one box per aggregate) and each free card
    name-only — who is there; 1 is one box per context — the journey at a
    glance, `foldedWidth` wide (default 220). Opening a boundary inside a
    context at level 2 opens the context to 3 (§7).
  - Look: quieter than an aggregate boundary — a thin solid light line, a
    white body — with the title in large type (17 pt), readable at the zoom
    that shows the whole lens. Kind label, title and subtitle share one
    header line, where the subtitle gives way (ellipsis) before the title is
    cut. The header band is exactly the context's `groupHeader` (§2). A host
    may still style one context by its node id (a story's target state).
- **Compartments** are precomputed by the converter, as in §3: the identity
  row first (`cls: "id"`, `val: "id"`), then one row per slot in the class's
  field order, `val` telling the renderer how to draw the value:
  `id | str | num | bool | date | enum | ref | owned | value | null | state`
  (`state` only for a machine's synthetic state column; a declared enum field
  driving the machine reads `enum`, as above, and the head chip carries the
  state); then, optional, the history rows (`cls: "hist"`, left `from → to`, right
  the instant, title the operation); then, optional, the evaluated checks
  (`cls: "inv"`, `val: "ok" | "ko" | "refuses" | "undecided"`, title the
  arithmetic or the reason): `ko` is a broken rule (its band by its
  `enforcement`, §11); `refuses` a precondition that does not hold — the
  operation, named in the row, would be refused — drawn with the refusal's `⊘`
  in plum, never a broken rule's `✗` or band, whatever its `enforcement`;
  `undecided` a rule not decided at this step (a value it reads is not held),
  drawn `?`, neither `✓` nor `✗`, with its legend line (§12); a precondition
  that holds is `ok`, its quiet `✓`. Caps: 14 slots,
  8 history rows; the cap row is `{ "left": "+ N more…", "cls": "more" }`. The
  checks section may end with one cap row too, folding the checks that hold
  and say nothing to a reader (field constraints): `{ "left": "+ 31 field
  constraints hold…", "cls": "more", "title": "<the list>" }`, a broken one
  keeping its own `inv` row (and its band, §11). A cap row is drawn as text
  only: no ✓ / ✗, no pen, no mark; it is not a rule. A
  `ref` row's `right` is the target's label and its `target` the node id; an
  `owned` row's `right` is a count (`2 lines`). A `value` row shows the compact
  text of the value instance (`amount` + `currency` → `1 380.46 EUR`; otherwise
  the member values joined by `, `) and lists its members in the title. When
  the converter **explodes** values, the row stays and a `value-instance` card
  is drawn too, linked by `value-of`.
- **State.** `data.state` on a card draws a chip in the head after the name
  (the current state of the class's first machine); the state's slot row is
  still drawn.
- **Geometry.** The §3 formula (`HEAD 40 + Σ(10 + rows × 18) + 2`); instance
  cards are 320 px wide, value-instance cards 240 px, ghosts 190 × 44. The
  renderer measures every card and writes `width` / `height`, but leaves
  positions to the engine's generic auto layout (§2), so folding a boundary
  re-flows the diagram. Boundaries are sized by the layout (`groupHeader` 44,
  `groupPadding` 14).
  The default hint carries `handles: 'auto'` (§2): edges attach on the sides
  facing each other, which boundaries and aggregated edges need; cards and
  ghosts expose invisible handles on all four sides. A converter may choose
  another `rankdir` for a lens, and a hand-written file any hint.
- **Edges** (`instance-link`: bezier, closed arrow head, Fira Code 9 px label
  chip): `owns` 1.8 px navy; `references` 1.2 px navy; `value-of` 1.2 px at
  opacity .55; `same-value` dashed `4 3` in `var(--ds-red-350, #bf3d5e)` with
  no arrow head (it reads both ways). A `same-value` edge between two
  instances that a `references` edge already joins runs in the **same
  direction** as that reference (it reads both ways, and an opposite pair
  would be a cycle for the layout); the renderer draws it beside the
  reference, offset from the handle centre. `instance-of` is never drawn: it
  is `classRef`. A `ref` row and its edge name the same target.
- **Navigation.** Double-click → `onNavigate(data.modelRef)`. The host reads
  `node.data.classRef` from `onSelect` to focus the class card of the
  instance's type in a `domain-class` diagram mounted beside.
- **Ids.** Element ids and node ids are equal: `<Entity>:<identity value>`
  for an entity instance, `<Value>:<owner element id>#<position>` for an
  element of an owned collection, `<Value>:<owner element id>.<slot path>` for
  an exploded value; boundary nodes `boundary:<root id>`, ghosts `ghost:<id>`,
  context groups `context:<Context>`.
  Synthy's identities are stable for a seed, so persisted positions survive a
  regeneration.
- **Visual language**: the §3 CSS (`.specy-node` / `.cc-*` / `.specy-ghost` /
  `.specy-legend`) plus `.cc-row .cc-type.val-*` value styles (enum as a chip,
  ref underlined, null dimmed, num right-aligned mono) and `.specy-state-chip`
  in the head; design tokens with hex fallbacks, as everywhere.

## 10. Updating a mounted diagram, and its view

Two engine-wide foundations for hosts whose data changes under a drawn
diagram (hand edits, a timeline's steps, an interpreter's commands) and that
store how a diagram is arranged (a generation's `view`, decision 18 of the
model → instances plan).

### `handle.update(file, opts?)`

`update` hands the mounted diagram a new version of **the same diagram** and
redraws it in place.

- `file.model.id` and `file.model.metamodel` must be those of the mounted
  file. Anything else — another model, another lens with another model id —
  is a remount (`unmount()` then `mount()`); `update` then throws and draws
  nothing. An invalid file throws too (checked as `mount` checks it) and
  leaves the drawing untouched. `update` returns nothing; it may be called
  right after `mount`.
- Identity is the node id, and the edge id. A node that keeps its id and its
  `parentId` keeps:
  - its position — where the reader put it, or where the layout had put it;
  - its selection, and the size the reader gave it by resizing it;
  - its fold level (a group): levels are kept by id, a new group starts at
    its authored `data.level`, and a level chosen for a group that
    disappears is remembered and applies again if the group comes back.

  It takes from the new file everything else: `data` (its content), `type`,
  and the size the renderer derives from the content (a card whose content
  changed is measured again). A node whose `parentId` changed is treated as
  removed from its old group and added to its new one.
- **What the reader acted on stays where it was on the screen.** The
  update may move it in the diagram — a pristine diagram is laid out again,
  and an edit can change more than its card: a value no longer equal to its
  copy drops a same-value edge, and the layout changes with it; in a placed
  one, its group may move — so the viewport follows it: after the update, the
  viewport is shifted by that node's displacement, and the node is drawn at
  the same place on the screen. That node is the first of `opts.changed`
  that is drawn before and after the update, else a node selected before and
  after; when there is none, the viewport does not move. Either way the
  sticky fit of §1 ends as a pan would end it; `focus`, `fitView` and the
  fit-view control frame again after an update.
- **Pristine** (nothing placed by hand, §2): the whole diagram is laid out
  again, as a fold change does.
- **Placed** (frozen, §2): the hand placement is kept and the diagram
  re-flows just enough, by the rules of a frozen fold change:
  - a node whose drawn size changed keeps its top-left corner; the siblings
    it faces keep their distance to it (pushed when it grows, brought back
    when it shrinks); its group grows or shrinks by the change of its
    content's extent and is, in turn, a changed box among its own siblings,
    up to the top level;
  - an **added** node is placed in its group's frame next to what it is
    linked to: after the last of the nodes linked like it to the same
    neighbour (below them in an `LR` / `RL` frame, to their right in a `TB` /
    `BT` one), else one rank after its neighbour, else after the frame's
    content; it never lands on a placed box (it slides along until it fits).
    It is then a box growing from nothing at that spot — the boxes behind it
    keep their distance — and its group grows;
  - an added **group** is laid out inside by the auto layout. When it takes
    in a node that was in the same frame before — a card that gains owned
    parts becomes an aggregate boundary — it takes that node's place: the
    card grows into its boundary;
  - a **removed** node is a box shrinking to nothing: what stood behind it
    comes back by its size. It leaves with its edges;
  - so adding then removing a node (a timeline step forward, then back)
    gives the arrangement back. Groups drawn folded are kept consistent the
    same way, for when they are opened; the new positions and group sizes
    are persisted (unless `persist: false`) and reported (`onViewChange`).
- Renderers that place every node themselves (`domain-class`,
  `state-machine`) give every node its new position; only the nodes the
  reader moved keep theirs. `state-timeline` does not support `update`. In
  `EntityRelationApp`, the updated diagram replaces an imported one.
- Edges are taken as given. An edge that keeps its id keeps its selection,
  and its control points when its ends did not change. An aggregated edge
  (§7) follows from the new edges.
- The undo history is cleared (an undo would bring back the old data: the
  host owns the history of the data). A highlight whose nodes are gone is
  cleared; a focused node that is gone is forgotten.
- `opts.changed`, optional: `{ [nodeId]: true | string[] }` — the nodes this
  version changed, and for a card the rows that changed, by their `path` (or
  `left` for a row without one): drawn as §11 "What changed, shown" says.
- The layout after an update is the one a first mount of the new file
  gives at the same levels: the engine keeps every node's measured size
  through an update (a node React Flow receives without one is taken as
  unmeasured, and is then neither framed nor laid out again).
- Cost: a pristine update is one layout of the diagram; a placed one only
  touches the groups that changed and lays out only added groups. It is meant
  to be called on every edit and on every step of a timeline.

### The view: `view`, `getView()`, `onViewChange`, `persist`

The **view** is how the reader arranged the diagram — not the data, and not
the viewport (pan and zoom are not part of it):

```ts
type DiagramView = {
  positions: Record<string, { x: number; y: number }>;    // every node, once placed
  sizes: Record<string, { width: number; height: number }>;
  levels: Record<string, 1 | 2 | 3>;
};
```

- `positions` — by node id, **parent-relative for a group's members** (the
  coordinates of a diagram node, §7). Empty while the layout is automatic
  (pristine); once the reader has placed something, the position of every
  node, so the diagram reopens exactly. "Auto layout" returns to an empty
  placement (`positions` and `sizes` both `{}`). In a diagram the renderer
  lays out itself (`domain-class`, `state-machine`) or that ships every
  position, only the nodes the reader moved.
- `sizes` — the size of every group once placed, and of every node the
  reader resized. A card's content size is not part of the view: it follows
  the data.
- `levels` — the fold levels the reader or the host chose (controls, menus,
  the `Groups` panel, `setLevels`, `focus`), by group id. Groups at their
  authored level are not listed. `getLevels()` gives every group's level.
- These are the `positions`, `sizes` and `levels` of a generation's `view`
  (`generation.schema.json`, `$defs/view`); edge edits (reconnections,
  control points) are not part of it.

API:

- `mount(…, { view })` — the initial view, applied **instead of** what the
  browser's localStorage holds for this `storagePrefix` (with `persist` on,
  it replaces those entries, edge edits included). A view with positions
  opens the diagram placed (frozen); without, the layout is automatic with
  the view's levels. A view that names nodes or groups the diagram does not
  have is applied to the others and never fails; nodes it does not name are
  placed as added nodes are by `update` (above). Invalid entries are
  ignored.
- `handle.getView()` — the current view, for the nodes the diagram has now.
  Applying it to a fresh mount (`view`) of the same file reproduces the
  arrangement exactly.
- `onViewChange(view)` — called when `getView()` would return something new:
  a drag, a resize, align / distribute, a fold change, "Auto layout", the
  re-flow of a placed diagram after a fold change or an `update`. It is
  debounced (250 ms after the last change, never during a drag or a resize),
  so one gesture gives one call. The initial view is not reported. A
  pristine re-layout (after a fold change or an update) changes no position
  of the view and reports only the levels, if they changed.
- `persist: false` — the engine neither reads nor writes the browser's
  localStorage (positions, sizes, levels, edge edits, an imported diagram):
  it keeps them in memory for the life of the mount. The host is then the
  one source of truth: it passes `view` at mount and stores what
  `onViewChange` (or `getView`) gives it. Default true: the engine persists
  under `storagePrefix` as before (§5, §7), and `interactive: false` still
  writes nothing.

## 11. Editing instances in the diagram

The principle (model → instances plan, phase 3): **a card asks for an edit;
the host owns the data**, applies the patch (`GENERATION-METAMODEL.md`,
Patch) and converts again; the converter keeps owning the content of a card;
the renderer only draws and asks. Nothing on a card ever changes locally:
every change comes back through `handle.update(file)` (§10). The line
between what an editor refuses and what it lets through is the Patch's:
**the structure binds, the rules do not**.

### Modes

| mount options | the reader may |
| --- | --- |
| `interactive: false` | look, select when `selectable` (unchanged) |
| `interactive: true` (default) | **arrange**: move, resize, align / distribute, "Auto layout", fold, select; undo what they arranged |
| `interactive: true, edit: true` | arrange, and **edit**: every request of this section |

In a renderer that draws data (`domain-instance`), arranging never touches
the data: no node is deleted, no edge is drawn, reconnected or bent, by any
key or gesture, with or without `edit`. (`EntityRelationApp` keeps its local
diagram edits.) `edit` is ignored when `interactive` is false.

### What the converter puts on a card

- A **row that shows a slot** carries `path`, the slot path from the
  instance the card edits (the card's `data.instance`, else
  `data.modelRef.elementId`): `status`, `totalAmount`, `lines[2].quantity`
  (Generation metamodel, Convention). `more`, `hist` and `inv` rows have no
  path.
- A row that **can be edited** carries `slot`: what the editor offers,
  refuses and warns — synthy's `SlotDescription` (`describePath`) without
  its `path` and `name`, plus the raw value:

  ```ts
  type RowSlot = {
    kind: 'text' | 'integer' | 'decimal' | 'boolean' | 'date' | 'instant' | 'time' | 'duration'
        | 'enum' | 'value' | 'list' | 'reference' | 'owned';
    type: string;                       // as the model writes it: Money, OrderStatus, uuid, list<string>
    value?: unknown;                    // the RAW value, in the spelling of an individual (never the display
                                        // text); null when empty; absent when the document does not hold it
    optional: boolean;                  // null is a value the model allows (a list is emptied with [])
    identity?: true;                    // shown, never edited
    edit: ('set' | 'relink' | 'add' | 'remove')[];   // the patch operations that reach it
    enum?: { name: string; members: string[] };      // by name, as the document writes them
    members?: (RowSlot & { name: string })[];        // a value type: its members, described the same way
    list?: { element: RowSlot; set: boolean };       // a list (or a set) of plain values
    reference?: { accepts: string[]; several: boolean; min: number; max?: number };
    owned?: { holds: string; of: 'entity' | 'value'; min: number; max?: number; element?: RowSlot };
    rules?: { min?: number; max?: number; minLength?: number; maxLength?: number; pattern?: string; unique?: boolean };
  };
  ```

  The engine never derives an editor from a row's `val` (a uuid drawn as a
  `ref` row with an arrow is a `text` slot); a row without `slot` is
  read-only, and so is a slot with `identity` or an empty `edit`. A collection
  of child entities (`owned.of: 'entity'`) carries no `value`: its elements
  are individuals, drawn as cards of their own; a collection of values
  carries its list.
- A **reference that takes several targets** has one row per position
  (`officiels[1]`, `officiels[2]`; an empty one is a single row
  `officiels`). Each of those rows carries the slot of the **whole
  reference** (`kind: 'reference'`, `several: true`, `value` the whole list),
  its `path` naming the position.
- A card stands for one instance: its `data.of` (the class name) and, when
  two bounded contexts declare a class of that name, `data.context`. **Ghost
  cards carry `of` and `context` too** (`context` only when two contexts
  declare a class of that name). `reference.accepts` lists the classes a
  reference accepts as `Class`, or `Context/Class` for such a name; a
  reference to a read-only entity also lists every entity, aggregate and
  read-only entity of its source context (Individual: "an instance of the
  bounded context the read-only entity is sourced from"). A card is accepted
  when its `of` (and `context`, for a `Context/Class` entry) matches one
  entry.
- An **element of a value collection** drawn as a card carries
  `data.instance` (its owner's key) and `data.path`, its position from the
  owner (`lines[2]`); its rows' paths run under it (`lines[2].quantity`). An
  exploded value carries `data.instance` and `data.path` (`totalAmount`).
- An `instance-link` edge with `rel: 'references'` carries `data.path`, the
  path of the reference row it draws (from the source card's edited
  instance), when that row's slot can be relinked.
- A check row (`cls: 'inv'`) carries `enforcement` when the model enforces
  the rule (`rejection` | `compensation` | `alert`; absent for an agreement,
  a derivation, a note).
- Add, duplicate and delete are **declared actions** with an `edit` field
  (types.ts `DeclaredNodeAction`): `{ label: "Duplicate", edit: { op:
  "duplicate" } }`, `{ label: "Delete", edit: { op: "remove" } }`, on a
  boundary `{ label: "Add a line", edit: { op: "add", path: "lines" } }`.
  They are shown only when `edit` is on. The `edit` object is copied into
  the request, so a host may add the fields it needs (`of` for a new
  instance of its own).

### What the reader does, with `edit: true`

- **A row.** An editable row shows a pen at its right when the card is
  hovered or selected (keyboard: Tab to the card, Enter selects it, Tab
  reaches its pens, Enter opens). Opening it draws the editor under the row:
  - text, time, duration: a text field; integer, decimal: a number field;
    boolean: true / false; date: a date field (`YYYY-MM-DD`); instant: a
    text field taking RFC 3339 with its offset; enum: its members by name;
    a value type: a small form of its members, committed as one object; a
    list: one field per element, add and remove, committed as the whole
    list; a reference: "Choose another…" and, when it may be, "Empty"; an
    owned collection: "Add";
  - **refused while typing** — no request can be sent — what is not of the
    kind: letters in a number, a decimal in an integer, a date that is not a
    day, an instant without its offset, a name that is not a member, a value
    a set already holds (`fits` in synthy);
  - **warned, and sent** — what breaks a rule: a bound, a length, the
    pattern, `unique`, a required slot emptied;
  - Enter (or the ✓ button) commits; Escape (or ×) cancels and restores the
    row. A committed row is **pending** until the host answers.
- **A reference's arrow.** The end of a relinkable reference edge shows a
  knob when the edge or its source card is selected. Dragging it draws the
  edge to the pointer and lights the cards the reference accepts (ghost
  cards included, never a card a folded group hides); releasing on one of
  them sends a `relink`; releasing anywhere else, or Escape, sends nothing.
  Emptying a reference, and a target that is not on the canvas, are asked
  from the row ("Empty", "Choose another…": the host shows its own picker).
- **Actions and keys.** A declared `edit` action sends its request. Delete
  (or Backspace) on selected instance cards sends a `remove` for each: an
  instance card removes its instance; an element card removes its position
  (`data.instance` + `data.path`); boundaries, ghosts and exploded values
  are left alone. Nothing disappears or appears until an `update`.
- **Undo.** The engine's history holds only what the reader arranged since
  the last `update` (an update clears it). Ctrl/Cmd+Z undoes that first; when
  there is nothing left, it sends an `undo` request (the host undoes its last
  patch). Ctrl/Cmd+Shift+Z / Ctrl+Y redo likewise. One chronological history,
  without two merged.

### One request, one answer

```ts
type EditRequest = {
  id: string;               // unique on the page: '<container id>#<n>'
  op: 'set' | 'relink' | 'pick' | 'add' | 'duplicate' | 'remove' | 'undo' | 'redo';
  source: 'row' | 'drag' | 'action' | 'key';
  nodeId?: string;          // the card the request comes from (for a drag, the source card)
  edgeId?: string;          // a drag: the edge whose end was dragged
  instance?: string;        // the instance the patch targets: data.instance ?? data.modelRef.elementId
  path?: string;            // the slot path from `instance`
  value?: unknown;          // set: the raw value, null empties (a list: [] empties)
  target?: string | null;   // relink: the key of the instance the reference — or, with a position in
                            // `path`, that position — now points at; null empties it / takes the position out
  append?: boolean;         // relink / pick on a reference that takes several targets: a new last target
                            // (`path` names the slot, without a position)
  [extra: string]: unknown; // fields of a declared action's `edit`
};
type EditAnswer = { done: true } | { refused: string } | { cancelled: true };   // refused: a sentence, shown in place

mount(…, { edit: true, onEdit?: (request: EditRequest) => void | EditAnswer | Promise<EditAnswer | void> });
handle.answer(id: string, answer: EditAnswer): boolean;    // false when no request of that id waits
```

- Every request goes to `onEdit` and is dispatched as `new
  CustomEvent('specy-diagram:edit', { detail: request })` on the container,
  so two diagrams on one page never mix theirs.
- The host answers by returning (or resolving to) an `EditAnswer`, or later
  with `handle.answer(id, …)`. **done**: the patch applied; an `update`
  follows (until it comes, the row stays pending). **refused**: nothing
  changed; the editor opens again on the reader's value with the sentence
  under it (a card-level request shows it on the card). **cancelled**: there
  is nothing to do — the reader closed the host's picker after a `pick`, or
  the host dropped the request — and nothing to say: the row or card goes
  back to rest, not pending, no sentence, editable again. Valid for any
  request. An `update` closes every editor and settles every pending
  request.
- `pick` asks the host to choose a target itself (its own picker); `undo`
  and `redo` carry no instance.
- The engine checks the structure it can see (the kind of a value, the
  classes a reference accepts) and nothing else: the host's `applyPatch`
  stays the judge, and its refusal is shown like any other.

### What changed, shown

`update(file, { changed })`, `changed: { [nodeId]: true | string[] }`: the
cards named are marked as changed for a moment (1.6 s), the whole card
(`true`) or the rows listed — by `path`, or by `left` for a row without one
(history, checks). The mark fades; with `prefers-reduced-motion: reduce` it
does not move, it is shown and removed.

### Broken rules

A check row whose rule does not hold (`val: 'ko'`) is drawn by its
`enforcement`: `rejection` — the model refuses such a state — red, on a
tinted band; `compensation` and `alert` — the model reacts or reports —
amber, with ↺ or ⚠; none (an agreement, a derivation, a note) as before, a red ✗ on no band.

### Known limits

- **An update closes every editor**, also those of rows it did not change.
  A reader typing while an update arrives (a timeline step, an edit made
  elsewhere) loses what they typed. When phase 5 steps a timeline under an
  open editor, an update should keep open the editors of the rows it left
  unchanged (same node id, same row path, same `slot.value`).
- **Positions and whole lists.** A reference that takes several targets is
  edited by position in the requests (`officiels[2]`, `append`), but the
  patch the host makes relinks the whole list (Patch, relink): a position is
  not an identity, and the whole list replays to what the reader left. The
  host composes the list; the requests stay position-level.
- **An instance of its own** (not an element of a collection) has no built-in
  gesture: a host offers it as a declared action whose `edit` carries what
  it needs (`{ op: "add", of: "Order" }`).

## 12. The step being looked at (a timeline)

A host steps through a generation's log (model → instances plan, phase 5):
on every move it converts **the state as of the cursor** and calls
`handle.update(file, { changed })` (§10). The file then says which step the
cursor stands on, and the diagram shows it: what the step did, on the card
it is about; what it changed; where it came from. Nothing of it is a state
the reader edits: at an earlier step the host turns editing off
(`handle.setEdit(false)`; editing a past step forks, decision 13).

### What the converter puts in the file

```jsonc
"diagram": {
  "step": {                                      // absent before the first step (cursor 0) and outside a timeline
    "step": 7, "of": 42,                         // the cursor and the length of the log
    "at": "2025-06-08T03:12:14Z",                // on the generation's clock
    "kind": "command",                           // command | event | refresh | edit (Log)
    "outcome": "accepted",                       // a command: accepted | rejected
    "title": "Confirm an order after payment",   // the operation; the event that arrived; a refresh: the whole phrase; the edit
    "command": "ConfirmOrder",                   // optional: the command that triggered the operation
    "about": "Order:7f3d…",                      // the node of the instance the step is about, when the diagram has it (a ghost included)
    "cards": ["ListedProduct:p1", "…"],          // a refresh (no about): the nodes it created, changed or removed, in node order
    "group": "context:Storefront",               // a refresh: the context group holding all of cards, when one does
    "projection": { "entity": "ListedProduct", "context": "Storefront",
                    "source": { "entity": "Product", "context": "Catalogue" } },   // a refresh, for the host
    "transition": { "machine": "OrderLifecycle", "from": "draft", "to": "confirmed" },
    "rejection": { "precondition": "paid", "condition": "payment.status = captured",
                   "state": "draft", "reason": "The order is not paid" },   // a rejected command
    "events": ["OrderConfirmed"],                // what it emitted
    "cause": { "step": 6, "event": "PaymentCaptured", "from": "Payment:91e0…" },
    "changed": { "Order:7f3d…": ["confirmedAt", "status"] },   // what it set: node id → true | row keys
    "created": ["Shipment:2a1c…"],               // instances it created
    "removed": ["Coupon:77ab…"],                 // instances it removed, still drawn at this step
    "exact": false,                              // its changes may be incomplete (Log, Exactness)
    "texts": {                                   // the callout, part by part, each a full line in the generation's language
      "head": "PaymentFailed reçu",              // what ran: a command's title, "<event> arrived", a refresh's phrase, "hand edit: <title>"
      "refused": "refusé dans l'état draft",     // a rejected command
      "why": "paymentMustBeCaptured : Payment.status = captured",
      "reason": "« An order is only confirmed once … »",
      "transition": "OrderLifecycle : draft → cancelled",
      "events": "⇢ OrderCancelled",
      "position": "étape 323 sur 552",
      "at": "08/08/2026 14:44",                  // formatted as the rows format dates
      "after": "après PaymentFailed",            // when there is a cause
      "folded": "dans cette boîte"               // shown only while the card is folded away
    }
  },
  "texts": {                                     // in every file drawn at a cursor, cursor 0 included,
                                                 // and in every file with a row not known (below)
    "inexact": "≈ valeur à la fin du journal, inexacte à cette étape",       // the legend line
    "inexactTitle": "Inexacte à cette étape : la valeur à la fin du journal", // the ≈ tooltip
    "notKnown": "◌ non connue à cette étape",                               // the legend line
    "notKnownTitle": "Non connue à cette étape : la valeur à la fin du journal", // the ◌ tooltip
    "created": "nouveau",                        // a created card's tag
    "notYet": "pas encore", "notYetLegend": "pas encore créé",
    "gone": "supprimé", "goneLegend": "supprimé plus tôt",
    "causedBy": "causé par"                      // the cause's legend line
  },
  "nodes": [ … ], "edges": [ … ]
}
```

- **Every word a reader reads about the step comes from the file**, in the
  generation's language: `step.texts` for the callout, `diagram.texts` for
  the words that are not the step's own (a not-yet ghost may be drawn at
  cursor 0, where there is no step). The engine composes no sentence: it adds
  only its icons (`▶ ⚡ ↻ ✎ ⊘`) and the ` · ` between the meta parts, and
  uses its own English for a phrase the file does not give (the English is
  what the examples above say in English; a reason in curly quotes). The
  cause's chip is `⚡ <event>` (data, not a word). The engine's chrome
  (Groups, Auto layout, the legend's own lines) is not about a step and keeps
  its words.

- Ids are **node ids** of this diagram; row keys are as in §11 (a row's
  `path`, else its `left`). A step about an instance the diagram does not
  draw has no `about`; the host's stepper says it, the canvas does not.
- `cause.from` is the node of the instance the **causing** step is about.
  When that instance is not drawn (beyond the lens, the state does not hold
  it), the converter draws it as a ghost card (§9) so the cause has an end.
- `removed`: the instances the step removed are not in the state after it.
  The converter keeps them drawn **at that step**, taken from the state
  before it, so the reader sees what went; at the next step they are gone.
- A row whose value is **not exact** at this step carries `exact: false`:
  a slot whose value at this step is not known and is shown as at the end
  (the generation contract's Exactness; synthy gives it per slot,
  `Synthy.timeline(…).asAtEnd(k, ref)`). The mark follows the steps, not the
  kind of generation: a story whose steps are read from a log that does not
  record what they set (a hand-written story today) carries it on the slots a later
  inexact step may have set; a generation whose steps carry their `changes`
  (the interpreter's, a story once its steps record them) carries none. The
  state field is always exact.
- A row whose value is **not known as of this step** carries `known: false`
  (R12.7). A fork from a past step of an inexact log keeps some slots with
  their final value, because it cannot rebuild what they held then
  (synthesis' `fork(...).notKnown`). The converter marks such a row at any
  step of the fork, its last included, until a step sets the slot. It is
  only a mark, never a change and never a broken rule: a quiet `◌` before
  the value, which is muted. Its tooltip is `diagram.texts.notKnownTitle`
  and the legend line is `texts.notKnown`; the file carries `texts`
  whenever a row is not known, even with no cursor. There is no band, no
  change mark, no pen of its own and no request. A rule that reads such a
  slot is the undecided check row (`val: "undecided"`, §9: "?", never ✗ or
  a band), as synthesis evaluates it with `notKnown`. `known: false` wins
  over `exact: false`: a row shows one mark, never both (the converter
  writes only `known: false`). The state field is exact, so it is never
  marked.
- **A refresh** (a read-only projection brought up to date from its source)
  has no `about`: it is about `cards`, usually several, and `group` when
  one context group holds them all. Its `title` is the whole phrase, in the
  generation's language (`ListedProduct (Storefront) refreshed from Product
  (Catalogue)`, the contexts named when the drawing spans several): the
  engine does not compose it. A projected instance has no card before its
  refresh step.
- **Ghosts at a step.** A reference to an instance **not created yet** at
  this step is drawn to its ghost (§9) with `data.notYet: true` and a title
  saying so; one to an instance **removed** at or before this step, to its
  ghost with `data.gone: true`. So a reference never dangles, and stepping
  never adds or removes an edge for it; the ghost becomes a card once the
  cursor passes the creation.

### What the engine draws

- **The step, on its card.** A callout sits on top of the card the step is
  about, above its head: one line for what ran (`▶ Confirm an order after
  payment`, `⚡ PaymentCaptured arrived`, `↻ ListedProduct refreshed from
  Product`, `✎ hand edit`), one for its effect (the transition `draft → confirmed`, the
  events emitted `⇢ OrderConfirmed`) and, for a refused command, `⊘
  refused`, the precondition and its condition, the reason, in the colour of
  a refusal — not the red band of a broken rule of the state (§11): the
  state did not change. The callout lies over the diagram and never resizes
  the card, so nothing moves for it; it takes no pointer events. When the
  card is folded away, the callout goes on the box that holds it. A refresh's
  callout goes on `group`, above its header over the column of its first
  card (within the group), else on the first of `cards`.
  The callout covers what lies just above the card (often its group's
  header); the controls there still work, since it takes no pointer events.
  When the view leaves no room above the card (the card near the canvas's
  top), the callout goes below it; with no room there either, it stays at
  the canvas's top edge.
- **What it changed.** The rows of `changed` are marked for as long as the
  step is the cursor (§11's marks, without their 1.6 s fade); a card named
  `true` is marked whole. `created` cards are drawn as new, `removed` cards
  as going (faded, a dashed outline, the name struck) and take no request:
  no pen, no `+`, no edit action, no Delete, not a reference's target.
  Neither mark changes the card's geometry.
- **Where it came from.** `cause` is drawn as a link from the `from` card to
  the `about` card (a refresh: its `group`, else the first of its `cards`), labelled `⚡ <event>`: amber, dashed, flowing toward the
  step, with its own head — never a reference, an ownership or a same value.
  It runs a little beside a reference between the same two cards (on the
  other side from a same value), and its chip sits just out of the causing
  card, beside the line, above the cards — where no mid-way label is.
  It crosses bounded contexts like any edge; when one of its ends is folded
  away, it goes to the box that folds it, on its own (never merged into an
  aggregated edge). It takes no part in the layout: stepping does not move a
  card because a cause appeared or went.
- **Not exact.** A row with `exact: false` shows its value after a quiet
  `≈`, and the legend says `≈ value at the end of the log, not exact at this
  step` while such a row is drawn.
- **Not yet, removed.** A ghost with `data.notYet` is drawn hollow, dotted,
  tagged `not yet`; one with `data.gone`, greyed, its name struck, tagged
  `removed` — both apart from a ghost beyond the lens (dashed, untagged),
  at the same size. The legend says `not created yet` / `removed earlier`
  while such a ghost is drawn.
- **Kept in place.** Between two steps (either file carries a step) the
  viewport depends on the step alone, never on the path that led to it: the
  step's card goes where it was on the screen when the reader last set the
  view — the **reference**, taken at the first step after the reader (or
  the host: fit, focus) moved the view, a fold changed, or cards were
  arranged by hand. What holds its place is, in order, `about`, `group`,
  the cards of `cards`, those of `changed`, then those of `opts.changed`;
  a card created at this step that was drawn as its ghost before (`ghost:<id>`,
  §9) takes the place the ghost had; one not drawn at the reference (created
  since, folded away), the box that holds it and was drawn then; else the
  first node drawn both then and now. Its **top-left corner** is what is
  kept. Then the view shifts just enough for the head of the card the
  callout is on (its first rows) with room for the callout above it, then
  for the heads of the other cards the step names, changed, created,
  removed — as many as fit with it, in that order. Only heads count: a card a step makes
  taller or shorter does not move the view. A framing the engine makes at a
  step (the first fit, a host's `focus` on the step's own card) is followed
  by the same shift, so a step opened by a link shows the view stepping to
  it gives; a host's `focus` on another node (a ghost, a neighbour) keeps
  its own framing. A card that
  several steps in a row are about stays put; forward then back, a long scrub with moves dropped, or a
  jump give each step the same view; the drawing never drifts across a
  long walk. (Outside a timeline an update keeps the changed or selected
  card where it was just before, §10.) With a step in the file, the
  transient 1.6 s marks of `opts.changed` are not drawn (the step's own,
  lasting ones are).

### Exact steps (phase 6)

A step an interpreter appends is **exact** (the generation contract, Exact steps,
Probes) and says more. The converter carries it into `diagram.step`, and
writes every word in `step.texts` as for any step. All of it is optional.

```jsonc
"step": {
  …,
  "probe": true,                                 // a refusal a generator made on purpose: no consequence
  "via": "delivery",                             // an event step: delivered from a step elsewhere | injection (from outside) | clock (came due)
  "rejection": { …, "kind": "precondition",      // which rule refused it (eleven kinds): read for its family, never shown
                 "unknown": true, "unresolved": ["Customer"], "notHeld": ["customer.status"],
                 "also": [ { "precondition": "paid", "condition": "payment.status = captured" } ],
                 "errorEvent": "OrderConfirmationRejected" },   // the error event the refusal raised
  "transitions": [ { "machine": "OrderLifecycle", "from": "draft", "to": "confirmed" },
                   { "machine": "PaymentLifecycle", "from": "pending", "to": "captured", "about": "Payment:91e0…" } ],
  "alerted": ["Product:p7"],                     // node ids whose alert-level invariant broke at this step
  "given": { "Order:7f3d…": { "confirmedAt": "default", "trackingCode": "stub" } },  // row key → who gave the value (changes[].by)
  "calls": [ { "by": "stub", "file": "orders.stubs/NotificationService.notifyCustomer.ts" },
             { "by": "default" }, { "by": "none" } ],                          // one per call, in order: what answered it
                                                 // file: a written stub's, as the generation records it (phase 8)
  "texts": {
    …,
    "unknown": "not decided: Customer unresolved; customer.status not held",
    "also": ["also paid: payment.status = captured"],                         // one line per other failing precondition
    "transitions": ["OrderLifecycle: draft → confirmed", "PaymentLifecycle (payment 91e0): pending → captured"],
    "calls": ["NotificationService.notifyCustomer, answered by orders.stubs/NotificationService.notifyCustomer.ts",
              "Shipping.reserve(order 7f3d) → sent, answered by the default stub",
              "Shipping.PrepareShipment, nothing answered"],                  // texts.calls[i] goes with calls[i]
    "returned": "returned the order 7f3d",
    "defects": ["OPS-D01: the transition sets status to confirmed, an assignment to placed; the transition applied"],
    "alerts": ["lowStock: stock below its threshold, on product p7"],
    "probe": "a probe: refused on purpose, no consequence",
    "errorEvent": "⇢ OrderConfirmationRejected"
  }
},
"texts": { …, "givenDefault": "value given by default", "givenStub": "value given by a stub", "alerted": "alert raised at this step",
           "undecided": "? not decided", "undecidedTitle": "Not decided at this step: a value it reads is not held" }
```

- **The callout's lines**, in this order: the probe's line; the refusal's
  (`refused`, `why`, `reason`, then `unknown`, each of `also`, and the
  `errorEvent` it raised); the
  transitions (one line each, `transitions` replacing the one `transition`);
  `events`; each call; `returned`; each defect; each alert. The engine adds a
  mark before a line — `?` not decided, `⊘` also, `⚙` a call a stub answered
  (muted for the default stub), `○` a call only recorded, `↩` returned, `◇`
  a defect, `⚠` an alert — and no word. A call answered by a **written**
  stub carries its `file` (relative to the generation's folder, phase 8), and
  its line names it in the file's words. Where the line holds `file`, the
  engine draws that part as code, breakable after `/` and `.`, and the line
  wraps so the whole name is read; the room above the card counts it.
  Elsewhere a line is cut with an ellipsis, its tooltip the whole line. A line
  that does not name its `file` is drawn as written, with nothing added; the
  default stub's has no `file`. The converter caps a long list with
  its own "+ N more" line. Missing texts fall back to the engine's English
  from the data where it has some (unknown, also, transitions).
- **How an event arrived** (`via`, an event step): a mark beside its `⚡` —
  `⇄` delivered from a step elsewhere, `⤓` injected from outside, `◷` came
  due on the clock; the head line's words are the file's (`PaymentFailed
  delivered`, `… injected`, `… came due`).
- **A refusal's family**, from `rejection.kind`, shown only by the stripe on
  the callout's left, the refusal's colour kept: the request (`malformed`,
  `no-target`, `not-found`), the instance's state (`not-in-state`,
  `precondition`, `transition-precondition`), a rule the step would break
  (`invariant`, `constraint`), an operation it called (`callee`), a service
  outside the model (`service-failure`, `stub-error`; dashed).
- **A probe** is a refusal without consequence and never reads as one with
  consequences, nor as a broken rule: a light callout with a dashed border and
  `◌` where a refusal has `⊘`, no family; its card outlined dashed and grey;
  no change mark (it changed nothing) and no band.
- **Card marks.** `alerted`: the card ringed in amber (the broken check
  itself is the converter's `inv` row with its `alert` enforcement, §11).
  `given`: a quiet `◇` (default) or `⚙` (a stub) after the row's value, its
  tooltip `texts.givenDefault` / `givenStub`; each adds its legend line, as
  `alerted` does. A rule row `val: "undecided"` (§9) adds the legend line
  `texts.undecided` (tooltip `undecidedTitle`); a row `val: "refuses"` (§9)
  is drawn as a refusal, never as a broken rule. A transition on another
  instance marks that card through
  `changed` (its state row). None of it changes a card's size, and the
  callout lies over the diagram as for any step.

### Stepping

- **Still.** The picture is a function of the file and of the reader's
  arrangement: forward then back gives the same document and the same
  viewport. Every mark lives in the file, none in time. On an automatic
  layout this holds by construction (the layout is a function of the file).
  Once the reader has placed cards by hand (§10, frozen), the engine
  remembers the arrangement each version was left in, by its shape (the
  nodes, their parents, the cards' sizes, the fold levels): coming back to
  a version with nothing moved since gives its arrangement back, instead of
  placing its added cards anew. A hand move, a fold or unfold, or a card
  measured to a new size forgets that memory (the next steps place cards as
  §10 says); a version of a shape never left is placed as §10 says.
  Two details hold the picture to the pixel: React Flow measures a card's
  handles in the DOM whenever its box is first drawn or changes size (a card
  a step made taller), at the zoom of that moment — a pixel or two apart from
  the synthetic ones it takes from the node object — so the engine hands a
  just-measured card back to it once, and every link ends where the node's
  size says; and an appearing card fades in without any transform. What is left is outside the document: edge labels are
  positioned elements whose DOM order follows when each edge first
  appeared, and Chrome may anti-alias the same curve differently depending
  on its layer history.
- **Fast.** A held key or a dragged scrubber may call `update` tens of times
  a second. Calls made before the diagram has drawn the previous one are
  coalesced: only the last file is laid out and drawn, nothing queues up.
- **Editing.** `handle.setEdit(on: boolean)` turns editing on or off on a
  mounted diagram (as the `edit` option); turning it off closes the open
  editor and drops pending requests. A host shows earlier steps with editing
  off, and the last step with editing as it wants.
- **Keys.** The host owns stepping. The engine binds no key for it, and
  neither Left nor Right. The one engine gesture with arrow keys is
  arranging: a focused, selected card moves with them, and such a key
  arrives at the host already `defaultPrevented`; a host steps only on keys
  that are not.

### Known limits

- **An update closes the open editor** (§11, Known limits). Any update does:
  a timeline step, the host's answer to another request, a regeneration.
  A reader who has just opened an editor (right after a relink, while the
  host is still sending the version that settles it) sees it close and must
  open it again; what they had typed is lost. Not fixed in phase 5: keeping
  open the editor of a row the update left unchanged (same node id, same row
  path, same `slot.value`) is the remedy. Stepping through earlier steps
  with editing off (`setEdit(false)`) never meets it: no editor is open.
- **The callout covers** what lies just above (or, flipped, just below) its
  card, often its group's header; it takes no pointer events, so the
  controls there still work.

## 13. Interactive: running the model from the diagram

A host that runs the model (phase 7: the pane, with the interpreter) lets the
reader act on the instances drawn: invoke an operation on a card, create an
instance, take the next step that is due, run until nothing is. The engine
only draws and asks: every act is a **request** to the host, answered as an
edit request is (§11), and what the act did comes back as a new version of the
diagram through `update` — a timeline step (§12). Every word comes from the
file, the engine's English standing in only for a word it does not give.
Nothing here moves or resizes a card: the menu and the form lie over the
diagram.

### What the converter puts in the file

```jsonc
"diagram": {
  "run": {                                   // present when the host runs the model from this diagram
    "due": 2,                                // what is due now (reactions, deadlines, refreshes); 0: nothing; absent or null: not counted yet
    "undone": 4326,                          // what a generator's history left undone (armed by recipe steps, due before the as-of): not due
    "undoneNext": { "item": "…", "label": "PaymentDue · payment x1" },   // the first of them in the agenda's order: what the request names, its words
    "fork": { "at": 12, "after": 37 },       // the cursor is at a past step: acting forks from step 12, the 37 after it set aside
    "inject": [                              // the model's external events the reader may inject
      { "event": "PaymentFailed", "label": "PaymentFailed", "context": "Ordering", "fields": [ … ] } ],   // context: when two contexts name an event alike
    "texts": {
      "step": "Step", "stepTitle": "Do the next thing due: PaymentCaptured → Confirm the order",
      "runUntilQuiet": "Run until nothing is due", "runUntilQuietTitle": "Take every step due, one after the other",
      "undone": "4 326 left undone by the generator", "undoneTitle": "…its warning…", "runUndone": "Run the next one",
      "due": "2 due", "quiet": "nothing is due",
      "fork": "Acting from step 12 forks a new generation: the 37 steps after it are set aside.",
      "forkGo": "Fork and act", "cancel": "Cancel",
      "operations": "Operations", "create": "New", "compensate": "To restore it",
      "inject": "Inject an external event…",
      "submit": "Run", "filled": "given by the card", "filledByModel": "given by the model", "required": "required",
      "narrow": "type to narrow"                 // under a long list of candidates, after "+N"
    }
  },
  "nodes": [ { "id": "Order:o1", "type": "instance-card", "data": { …,
    "operations": [                          // the operations that target this instance, tried without being applied
      { "operation": "Confirm an order after payment",   // what the request names: the model's label or name
        "label": "Confirm the order",                    // the entry's words
        "status": "accepted",                            // accepted | refused | not-executable | undecided
        "needs": ["paymentId"],                          // undecided: the fields still to give for it to run (never offers)
        "reason": "An order is only confirmed once paid",// refused, not executable: why
        "offers": [                                      // a refusal: the operations that would unblock it, each an entry
          { "operation": "Capture the payment", "label": "Capture the payment (payment x1)", "about": "Payment:x1", "fields": [ … ] } ],
        "fields": [ … ] }                                // the command's fields (below)
    ],
    "create": [                                          // the class's creating operations: a new instance
      { "operation": "Place a new order", "label": "New order…", "fields": [ … ] } ],
    "compensations": [                                   // a broken agreement the instance takes part in (R9.3)
      { "agreement": "IdentiteDeLEpreuve", "label": "AG2 · même n° partout is broken",
        "offers": [ { "operation": "…", "label": "…", "about": "<node id>", "fields": [ … ] } ] } ]
  } } ]
}
```

**The menu asked when it opens.** Computing every card's operations on every
step is costly on a large generation (a deep jump into a dataset of thousands of steps), so a
card may instead say `"askOperations": true` and carry none: when the
reader opens its `⋯` menu (with `diagram.run`), the engine asks the host for
it — `onMenu({ id, op: "menu", node })` and the `specy-diagram:menu` event —
shows `texts.loading` (default `…`) under `texts.operations` while it waits, and draws the answer
`{ "operations"?, "create"?, "compensations"? }` (the entries above) as it
draws carried ones; `{ "cancelled": true }` draws nothing. The answer is
kept until the next update (reopened, the menu is not asked again); an answer
that comes after the menu closed is dropped (reopened, it asks again); an
update closes an open menu and forgets the answers. Carried
`data.operations` / `create` / `compensations` keep working.

A **field** is the command's field as the model declares it, with what fills
it: `{ "name", "label"?, "kind", "type"?, "value"?, "text"?, "filled"?: "card" |
"model", "optional"?, "enum"?, "rules"?, "members"?, "list"?, "owned"?,
"reference"?: { "accepts", "candidates": [ { "node", "label", "value"? } ] } }`.
`kind`, `enum`, `rules`, `members`, `list` and `owned` are a slot's (§11):
`text | integer | decimal | boolean | date | instant | time | duration | enum
| value | list | owned | reference` — a value type with its members, a list
or an owned collection of its element, given with the editors of §11. A
reference (an entity, or a value that designates one) lists its
`candidates`; a candidate's `value` is what the command expects (an id, a
`{ "$ref", "id" }`) and is sent as is, `node` and `label` only shown. A field
the model does not designate but whose name and type match another
context's entity identity may carry `"suggestions": [ { "label", "value" } ]`
(that entity's instances, labelled with their context): the field keeps its
kind and is typed into, the suggestions offered as the reader types (a
`<datalist>`), any other value accepted — what is sent is what is in the
box. A reference never carries suggestions. A field `filled` by the card (the target, its
owner) or by the model (a default, the clock) is shown with its `value` — or
its `text`, the value as words when the value alone says nothing ("generated
when run") — and not edited, its tooltip `texts.filled` (by the card) or
`texts.filledByModel` (by the model); the others are given by the reader.

### What the engine draws

- **The operation menu.** The `⋯` menu of an instance card (the one the
  built-ins and declared actions use) gains a section headed
  `texts.operations`: one entry per operation, in the file's order — `▶`
  accepted; `⊘` refused, its `reason` on a second line, and under it each
  offer as an indented entry (`↳`, on the instance `about` names) the reader
  can pick; `⊝` not executable, greyed, its `reason` on a second line, not
  pickable; `?` undecided — it can run once the reader gives a field the card
  cannot fill (its target, typically, R2.17) — pickable, quiet, its `reason`
  (the file's words) on a second line, never the refusal's plum: picking it
  opens the form with the fields `needs` names first, required and marked. Then, for each broken agreement the instance takes part in, a
  section headed `texts.compensate`: the agreement's line (`⚠`), not an
  action, and under it its offers, picked as a refusal's are. Then a section
  headed `texts.create`, one entry per creating operation. A refused entry stays pickable: the host runs it and the
  refusal becomes a step. An entry without a field to give asks at once; one
  with fields to give opens the form. The menu is shown only when
  `diagram.run` is present, and is a dropdown: the card keeps its size.
- **The command form.** Over the card (a panel in the viewport's coordinates,
  as the callout is, but taking the pointer), titled with the entry's label:
  one line per field, a filled one read-only with its value (`texts.filled`
  as tooltip), the others with the editors of §11 — a text, a number, a date
  or an instant, a select for an enum or a boolean, the members of a value,
  the elements of a list or an owned collection, and for a reference a field
  to type into that filters its `candidates` by label (a story may hold
  thousands: the first 50 that match are listed, then `+N` and
  `texts.narrow`; arrows move, Enter takes) — and `texts.required` on a
  required one left empty. A value not of its kind is refused before sending, as in §11.
  `texts.submit` asks (Enter); `texts.cancel` or Escape closes. A refusal
  comes back on the form, its sentence under the fields and a field's own
  message beside it, everything typed kept; `done` closes it when the
  update comes.
- **The run controls.** With `diagram.run`, a small panel over the canvas:
  `texts.step` (its tooltip `stepTitle`; disabled while nothing is due),
  `texts.runUntilQuiet` (its tooltip `runUntilQuietTitle`), and what is due
  (`texts.due` / `texts.quiet`). A host may draw a step first and count what
  is due after: `due` absent or null is *not counted yet* — `texts.due`
  (default `…`) is shown and both controls stay on (the host refuses a Step
  with nothing due) — and the count comes as an `update` of the same file
  where only `run` differs: such an update moves nothing and closes nothing
  (the viewport, the step's marks, an open menu, form or editor stay). With
  `run.undone` > 0, a quiet line under the controls says `texts.undone` (its
  tooltip `undoneTitle`, the warning) with a small `texts.runUndone` that
  runs **the next one** — `run.undoneNext`, its tooltip that item's `label` —
  by the reader's choice, one per click, never all of them (D26), asking
  first at a past step as every act does. The request names the item as the
  file does, so the click runs exactly the one the reader read; without
  `undoneNext` (or without its `item`), the line and no button. While
  a request waits, its control says so and asks nothing more. With
  `run.inject`, `texts.inject` lists the external events (label, context) —
  straight to the one when there is one — and opens the chosen event's form
  in the panel, the same form as an operation's.
  The panel never covers the `⋯` of the cards the reader is about to open:
  the selected ones, the one the host focused, those the step shows. A fit
  (the first one, `fitView`, `focus`) leaves the panel's height free at the
  top. After any update, and when the panel grows or shrinks (the undone
  line, the inject form), the view moves down just enough, never sideways
  and never more than the canvas's height. A host panel may ask for the same
  rule with the class `specy-keep-clear`.
- **Forking.** With `run.fork` (the cursor at a past step), the controls show
  `texts.fork`, and every act — an entry, a form sent, Step, Run until
  nothing is due — first asks the reader, in place: `texts.fork` with
  `texts.forkGo` and `texts.cancel`. The request then carries the `fork`.

### Requests and answers

```ts
type InvokeRequest = { id: string; op: 'invoke'; node: string;             // the card (for create: the card it was asked from)
                       operation: string; create?: boolean;
                       arguments: Record<string, unknown>;                  // the fields the reader gave, by name
                       fork?: { at: number; after: number } };
type StepRequest = { id: string; op: 'step' | 'run-until-quiet' | 'run-undone'; fork?: { at: number; after: number };
                     item?: unknown };                                   // run-undone: run.undoneNext.item, as the file names it
type InjectRequest = { id: string; op: 'inject'; event: string; context?: string;   // context when the entry has one
                       arguments: Record<string, unknown>; fork?: { at: number; after: number } };
type RunAnswer = { done: true } | { refused: string; fields?: Record<string, string> } | { cancelled: true };
type MenuRequest = { id: string; op: 'menu'; node: string };              // a card with askOperations, its menu opened
type MenuAnswer = { operations?: Entry[]; create?: Entry[]; compensations?: Entry[] } | { cancelled: true };
// mount options: onInvoke(req), onStep(req), onRunUntilQuiet(req), onRunUndone(req), onInject(req): a RunAnswer, a Promise of one, or nothing;
// onMenu(req): a MenuAnswer, a Promise of one, or nothing (then handle.answer(id, menuAnswer))
// events, bubbling from the container: specy-diagram:invoke | step | run-until-quiet | run-undone | inject | menu
// handle.answer(id, answer) settles a request as for an edit (§11)
```

An offer, or a compensation's, is invoked as an operation of the instance it
names (`node` = its `about`); a creating one with `create: true` and `node`
the card it was asked from. `arguments` holds only what the reader gave: the
host fills the rest.

**A refusal by the model is a step.** An operation the model refuses (a
precondition, an invariant, no transition) is run by the host, appended as a
rejected step and answered `done`: the update shows it as §12 draws a
refusal — its family's stripe, its reason, the error event it raised — and
never as a probe (a probe is only the generator's). `{ refused, fields? }` is
for what the host cannot run at all (no handler for the operation, a field
not of its kind, a required one missing): the form keeps what was typed and
says why. `done` keeps the control busy until the update; an update settles
every request and closes the form, as it does editors (§11, Known limits).

### Keys

None of its own: Enter and Escape in the form only.

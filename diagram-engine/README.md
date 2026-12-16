# Specy Diagram Engine

A React + Vite bundle that renders Specy diagrams from a single JSON file.
One bundle, multiple metamodels — the engine picks the right renderer at
runtime based on `model.metamodel` in the data file.

## Supported metamodels

| `model.metamodel`                                                       | Renderer             |
| ----------------------------------------------------------------------- | -------------------- |
| `mindmap`                                                               | `MindmapApp`         |
| `entity-relation`, `product-req`, `system-req`, `software-architecture` | `EntityRelationApp`  |
| `domain-class`                                                          | `DomainClassApp`     |
| `domain-instance`                                                       | `DomainInstanceApp`  |
| `state-machine`                                                         | `StateChartApp`      |
| `state-timeline`                                                        | `StateTimelineApp`   |

`software-architecture` (C4-style system / container / component diagrams)
uses **foldable groups**: a node whose id other nodes name as `parentId` is a
group with three detail levels (1 = name only, 2 = name-only members, 3 = full
members); edges into a folded group are aggregated, one per direction. See
`docs/DERIVED-DIAGRAMS.md` §7 for the contract.

`domain-class` draws one module of a bounded context as UML class cards
(`docs/DERIVED-DIAGRAMS.md` §3). `domain-instance` is its object diagram: the
same cards filled in with the values of concrete instances (an order, its
lines, its payment, its customer), a state chip for the current state of the
instance's machine, the walk of that machine and the invariants evaluated on
the instance as extra compartments, references drawn as arrows to the
instance they name, and each aggregate (or each entity owning a collection of
value instances) as a foldable `aggregate-boundary` group. The data comes
from a synthy dataset or is hand-written; the renderer sizes the cards and
leaves the positions to the engine's auto layout. See §9 and the fixture
`examples/diagrams/domain-instance-sample.json` (dev page
`index-domain-instance.html`).

## Runtime integration

Host page:

```html
<div id="diagram"></div>
<script type="application/json" id="diagram-data">
  { "model": { "id": "...", "metamodel": "entity-relation", ... },
    "diagram": { "nodes": [...], "edges": [...] } }
</script>
<script>
  window.SPECY_DIAGRAM = {
    containerId: "diagram",
    dataElementId: "diagram-data",
    fitView: true
  };
</script>
<script src="/js/specy-diagram-engine.js"></script>
```

The data loader resolves sources in this order:

1. `window.SPECY_DIAGRAM.data` — inline JS object.
2. `<script type="application/json" id="<dataElementId>">` — inline JSON block.
3. `window.SPECY_DIAGRAM.dataUrl` — fetch fallback.
4. Built-in mindmap fallback — for the dev server only.

On unknown metamodel or malformed data, the engine renders a clear error
message inside the mount container (no silent blank section).

## Programmatic mount API

The bundle also exposes `window.SpecyDiagramEngine` for hosts that hold the
`DiagramFile` themselves or need several diagrams on one page. The legacy
`window.SPECY_DIAGRAM` bootstrap above is just `mount()` called at load time
(it runs only when `window.SPECY_DIAGRAM` is set or a `#diagram` element exists).

```ts
type MountOptions = {
  fitView?: boolean;          // default true
  storagePrefix?: string;     // default: model.metamodel (localStorage namespace for user edits)
  interactive?: boolean;      // default true; false = read-only embed (no drag/resize/reconnect/delete/undo, nothing persisted)
  selectable?: boolean;       // default: interactive; true lets a read-only embed select nodes and edges (onSelect fires) without any editing
  wheel?: 'pan' | 'page';     // default 'pan'; 'page' lets the wheel scroll the host page instead
  autoHeight?: boolean;       // default false; renderer sets container height from the layout result
  logo?: boolean;             // default true; false hides the specy.ai corner logo
  minimap?: boolean;          // default true; false hides the overview minimap (domain-class, domain-instance)
  legend?: boolean;           // default true; false hides the edge legend panel (domain-class, domain-instance)
  onNavigate?: (ref: { modelId: string; elementId: string } | undefined, node: DiagramNode) => void; // node double-click
  onSelect?: (ref: { modelId: string; elementId: string } | undefined, node: DiagramNode | undefined) => void; // selection change
  onLevelsChange?: (levels: Record<string, 1 | 2 | 3>, changed: string[]) => void; // fold levels changed
  persist?: boolean;          // default true; false: never read or write localStorage (the host keeps the view)
  view?: DiagramView;         // initial arrangement, applied instead of what localStorage holds
  onViewChange?: (view: DiagramView) => void; // debounced, once per gesture
  edit?: boolean;             // default false; true: the reader edits instances — every edit a request (§11)
  onEdit?: (request: EditRequest) => void | EditAnswer | Promise<EditAnswer | void>;
};

type DiagramView = {          // a generation's view: positions / sizes / levels
  positions: Record<string, { x: number; y: number }>; // parent-relative for group members
  sizes: Record<string, { width: number; height: number }>;
  levels: Record<string, 1 | 2 | 3>;                    // the levels chosen, by group id
};

type MountHandle = {
  unmount(): void;
  focus(target: string | { elementId: string }): boolean;
  setLevels(levels: Record<string, 1 | 2 | 3>): boolean;  // several groups, one re-layout
  getLevels(): Record<string, 1 | 2 | 3>;
  fitView(): void;
  update(file: DiagramFile, opts?: { changed?: Record<string, true | string[]> }): void; // same model, redrawn in place
  getView(): DiagramView;
  answer(id: string, answer: { done: true } | { refused: string } | { cancelled: true }): boolean; // to an edit request
  setEdit(on: boolean): void;   // editing on / off on the mounted diagram (an earlier timeline step: off)
};
// running the model (§13), with `diagram.run` in the file: onInvoke / onStep / onRunUntilQuiet options,
// specy-diagram:invoke | step | run-until-quiet events, answered like edits (handle.answer)

SpecyDiagramEngine.mount(container: HTMLElement | string, file: DiagramFile, opts?: MountOptions): MountHandle;
SpecyDiagramEngine.knownMetamodels(): string[];
```

`mount` validates `file` like the data loader, assigns the container an id
when it has none, renders the error block **and throws** on invalid data or an
unknown metamodel. `handle.focus(nodeId | { elementId })` selects one node and
frames it, opening the groups that fold it away; `onSelect` reports the
selected node (or `undefined` when the selection empties). Node double-click calls `onNavigate(node.data.modelRef, node)`
and dispatches a bubbling `specy-diagram:navigate` CustomEvent
(`detail: { modelRef, nodeId }`) on the container.
`handle.setLevels({ [groupId]: level })` folds or unfolds groups as their
`1 | 2 | 3` controls do, as one fold change (one re-layout); `getLevels()` reads every
group's level; `onLevelsChange` and the `specy-diagram:levels` event
(`detail: { levels, changed }`) report every change, whoever made it;
`fitView()` frames the whole diagram, also after the re-layout a fold change
just started. See `docs/DERIVED-DIAGRAMS.md` §1.
`handle.update(file)` redraws a new version of the same diagram in place
(nodes and edges matched by id keep their placement, selection and level; the
viewport stays; a placed diagram re-flows just enough), and `view` /
`getView()` / `onViewChange` / `persist: false` let a host store the reader's
arrangement itself. See `docs/DERIVED-DIAGRAMS.md` §10.
In `domain-instance`, `interactive: true` lets the reader arrange only (no
local deletion, no new or reconnected edge); `edit: true` adds editors on the
cards, a reference's end dragged onto another card, declared edit actions and
the Delete key — each a request to `onEdit` / the `specy-diagram:edit` event,
answered by returning `{ done }` / `{ refused }` / `{ cancelled }` or with `handle.answer`, the
new data coming back through `update(file, { changed })`. See §11.
A host stepping through a generation's log sets `diagram.step` in each file
it passes to `update`: the engine draws the step on the card it is about (a
callout: what ran, its transition and events, or why it was refused), marks
what it changed, created and removed for as long as it is the cursor, links
it to its cause (`⚡ <event>`, amber, across contexts, also to a folded box),
shows `≈` on values not exact at that step, tells ghosts not created yet or
already removed from ghosts beyond the lens, puts a refresh on the context
group it touched, and gives each step the same view however it was reached
(no drift across a long scrub); `setEdit(false)` for the earlier steps.
Left / Right are the host's. See §12.
A host that runs the model puts `diagram.run` in the file and operations on
the cards: the engine adds the operation menu (accepted, refused with what
would unblock it, not executable, new), a command form with the editors of
§11, Step / Run until nothing is due, and asks the reader before an act at a
past step forks — every act a request (`onInvoke`, `onStep`,
`onRunUntilQuiet`). See §13.

Two diagrams on one page:

```html
<div id="rides-classes" style="height:520px"></div>
<div id="ride-lifecycle" style="height:420px"></div>
<script src="/js/specy-diagram-engine.js"></script>
<script>
  Promise.all([
    fetch('/diagrams/rides.class.json').then((r) => r.json()),
    fetch('/diagrams/ride.statechart.json').then((r) => r.json()),
  ]).then(([classes, lifecycle]) => {
    const a = SpecyDiagramEngine.mount('rides-classes', classes, {
      storagePrefix: classes.model.id,
      onNavigate: (ref) => ref && location.assign(`/model/${ref.modelId}#${ref.elementId}`),
    });
    const b = SpecyDiagramEngine.mount(document.getElementById('ride-lifecycle'), lifecycle, {
      interactive: false, wheel: 'page',
    });
    // later: a.unmount(); b.unmount();
  });
</script>
```

Every instance owns its keyboard/wheel listeners (scoped to its wrapper, which
is focusable), so undo/redo and Delete only act on the focused diagram.

The mouse works as on a whiteboard (Miro-style), for every metamodel:

| Gesture | Interactive (default) | `interactive: false` |
| --- | --- | --- |
| Wheel / two-finger scroll | pans the board (Shift+wheel pans horizontally on Windows/Linux) | same, unless `wheel: 'page'` |
| Ctrl/Cmd+wheel, trackpad pinch | zooms | zooms |
| Click | selects the node or edge under the pointer; Ctrl/Cmd+click adds to the selection; a click on the empty board clears it | same with `selectable: true`, otherwise — |
| Press and drag on the empty board | rectangle selection | pans the board |
| Press and drag on a node | moves it | pans the board |
| Space+drag | pans the board | pans the board |

## DiagramFile shape

```ts
type DiagramFile = {
  version?: number;
  exportedAt?: string;
  metamodel?: Metamodel;  // optional: full vocabulary for advanced tooling
  model: Model;           // REQUIRED; model.metamodel is the dispatch key
  diagram: Diagram;       // nodes[] and edges[] (React Flow shape)
};
```

`model.metamodel` is a non-empty string naming the renderer. The top-level
`metamodel` object is optional; when absent, the loader synthesizes an empty
vocabulary stub named after `model.metamodel`.

## Node actions

A node with at least one applicable action gets a `⋯` action menu in its
top-left corner. The engine provides built-in actions (highlight incoming /
outgoing connections and isolate the neighbourhood, when the node has such
edges, and for groups the detail level); a host adds its own entries by
declaring them on the node's `data.actions`:

```json
{ "id": "node-LinkController", "type": "er-concept",
  "data": {
    "modelRef": { "modelId": "sniplink-architecture", "elementId": "LinkController" },
    "name": "LinkController",
    "actions": [
      { "label": "Open domain module", "href": "/domain/link-shortening/" },
      { "label": "REQ-LNK-001", "href": "/sysreq/#REQ-LNK-001", "group": "satisfies" },
      { "label": "Open in navigator", "navigate": true }
    ]
  } }
```

- `href` renders a link — a new tab for absolute `http(s)` URLs, the same tab
  otherwise (`target: "_blank" | "_self"` overrides).
- `navigate: true` renders a command with the same effect as double-clicking
  the node: `onNavigate(node.data.modelRef, node)` plus the
  `specy-diagram:navigate` event.
- Entries without a `label`, or with neither `href` nor `navigate`, are
  ignored. `group` (default `links`) sections the menu; order is preserved.

## Adding a new metamodel

1. Implement `MyApp.tsx` with the uniform renderer props:

   ```ts
   type Props = { diagram: Diagram; model: Model; containerId: string; fitView: boolean };
   export default function MyApp({ diagram, model, containerId, fitView }: Props) { ... }
   ```

2. Register it in `src/renderer-registry.ts`:

   ```ts
   import MyApp from './MyApp';
   export const renderers = {
     ...
     'my-metamodel': MyApp,
   };
   ```

3. `npm run build` and copy `dist/specy-diagram-engine.js` to the consumer.

No changes needed to `main.jsx`, `data-loader.ts`, or `vite.config.js`.

## Hugo integration

See `examples/hugo/` for a minimal Hugo template. Drop the diagram JSON at
`data/diagrams/<name>.json`, copy `layouts/shortcodes/diagram.html`, then
use in Markdown:

```markdown
{{< diagram name="<name>" >}}
```

## Development

```bash
npm install
npm run dev        # Vite dev server at http://localhost:5173
npm run build      # produces dist/specy-diagram-engine.js
npm run lint
```

The Vite lib build's entry point is `src/main.jsx` → single IIFE bundle
with CSS inlined by `vite-plugin-css-injected-by-js`.

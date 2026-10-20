# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Specy Diagram Engine: a React 19 + Vite 7 + TypeScript project built on **@xyflow/react** v12 (React Flow). It ships as a **single IIFE bundle** (`dist/specy-diagram-engine.js`, CSS inlined) that a host page (e.g. a Hugo site) drops in with a `<script>` tag. The bundle exposes `window.SpecyDiagramEngine.mount(container, file, opts)` and picks the renderer at runtime from `model.metamodel`; several diagrams may be mounted on one page.

See `README.md` for the host-page integration contract (`mount()` / `window.SPECY_DIAGRAM`, the `DiagramFile` shape, Hugo shortcode) and `docs/DERIVED-DIAGRAMS.md` for the normative contract of the mount API, `EngineOptions`, the layout hint and the derived metamodels.

## Development Commands

```bash
npm run dev        # Vite dev server on 0.0.0.0:5173 (HMR)
npm run build      # lib build → dist/specy-diagram-engine.js (empties dist/ first)
npm run typecheck  # tsc --noEmit
npm run lint       # ESLint on js/jsx/ts/tsx
npm run preview
```

- There are no automated tests. Verify changes by loading the dev pages below.
- `npm run typecheck` and `npm run lint` must stay clean.
- `node scripts/export-diagram.mjs` regenerates `examples/diagrams/domain-concept.json` from `src/mindmap-data.ts`.

### Dev pages

Each metamodel has a standalone HTML page + `*-main.tsx` entry that mounts its renderer with hardcoded data. These exist only under `npm run dev`; they are not part of the build.

| Page | Entry | Data |
| --- | --- | --- |
| `index.html` | `src/mindmap-main.tsx` | `src/mindmap-data.ts` |
| `index-entity-relation.html` | `src/entity-relation-main.tsx` | `src/entity-relation-data.ts` |
| `index-prd.html` | `src/prd-main.tsx` | `src/prd-data.ts` |
| `index-sysreq.html` | `src/sysreq-main.tsx` | `src/sysreq-data.ts` |
| `statemachine.html` | `src/statemachine-main.tsx` | `public/statemachine-data.js` (`window.STATEMACHINE`) — the `state-timeline` renderer |
| `statechart.html` | `src/statechart-main.tsx` | `src/statechart-data.ts` — the `state-machine` UML statechart renderer |
| `index-domain-class.html` | `src/domain-class-main.tsx` | `src/domain-class-data.ts` — the `domain-class` module class diagram renderer |
| `index-architecture.html` | `src/architecture-main.tsx` | `src/architecture-data.ts` — the `software-architecture` (C4-style) renderer on `EntityRelationApp`; the Sniplink `.arch` example. Containers with components are foldable `er-group`s; exercises groups, aggregated edges and the node action menu. Logs `onNavigate` to the console |
| `index-dist.html` | built `dist/specy-diagram-engine.js` | smoke-tests the real bundle; run `npm run build` first. Instance 1 is the legacy bootstrap (`window.SPECY_DIAGRAM` with legacy `nodes`/`edges`, which the loader ignores → built-in mindmap fallback); instance 2 calls `SpecyDiagramEngine.mount()` on `examples/diagrams/domain-concept.json` with `interactive:false, wheel:'page'` and logs `onNavigate` / the `specy-diagram:navigate` event |

The dev server serves `/dist/specy-diagram-engine.js` raw from disk (`serveWidgetRaw` plugin in `vite.config.js`) so `index-dist.html` always sees the latest build.

## Architecture

### Bundle flow

1. `src/main.jsx` — the lib entry; its named exports become `window.SpecyDiagramEngine.*`. `mount(container, file, opts)` validates the file (`assertDiagramFile`), guarantees the container has an id (`specy-diagram-<n>`), looks up the renderer, and renders `StrictMode > ReactFlowProvider > EngineOptionsContext.Provider > App` with `createRoot`; it returns `{ unmount(), focus(target) }` — `focus` goes through a per-mount `FocusChannel` (in `EngineOptions`, set by `mount()` only) to `DiagramRenderer.requestFocus`, which opens the folding groups, selects the node and frames it (re-layouts keep framing it via `focusTargetRef` until a user pan / zoom / level change); selection changes are reported through `onSelect` + `specy-diagram:select`. On invalid file / unknown metamodel it renders the error block into the container **and throws**. The legacy auto-bootstrap runs at load only when `window.SPECY_DIAGRAM` is set or `#diagram` exists, and is `loadDiagramFile()` + `mount()`. It also imports `styles/ds-tokens.css` so the injected CSS ships the design tokens as `:root` fallbacks.
2. `src/data-loader.ts` — `loadDiagramFile()` resolves data in order: `window.SPECY_DIAGRAM.data` → inline `<script type="application/json">` → `dataUrl` fetch → built-in mindmap fallback (dev only). `assertDiagramFile` validates only `model.id`, `model.metamodel` and `diagram.nodes/edges`; `toAppState` wraps a file into `AppState`.
3. `src/renderer-registry.ts` — `model.metamodel` → component map, plus the uniform `RendererProps` contract: `{ diagram, model, containerId, fitView, storagePrefix }`.

### EngineOptions and multi-instance rules

`src/components/EngineOptionsContext.ts` carries the `mount()` options (`fitView`, `storagePrefix`, `interactive`, `wheel`, `autoHeight`, `onNavigate`) to every renderer, node and edge via `useEngineOptions()` (node/edge components are instantiated by React Flow and cannot receive props). `DiagramRenderer` honours them: `interactive: false` → no drag/connect/reconnect/delete/undo/selection menu, drag pans instead, and **nothing is written to localStorage**; `wheel: 'page'` → `zoomOnScroll`, `panOnScroll`, `preventScrolling` all off. `NodeShell` hides its resizer when not interactive. Explicit renderer props (`panOnScroll`, `elementsSelectable`) still win over the option-derived defaults.

Nothing in the engine may assume a single instance: no `window`/`document` key listeners, no `document.getElementById(containerId)` to find *this* instance, no module-level mutable state keyed on one diagram. `DiagramRenderer` scopes its keydown (undo/redo, Delete), ctrl-wheel zoom and edge-click listeners to its own focusable `.diagram-wrapper` (`tabIndex=0`, ref). `containerId` is only for renderers that must reach their own container (e.g. `autoHeight`). Node double-click calls `onNavigate(node.data.modelRef, node)` and dispatches a bubbling `specy-diagram:navigate` CustomEvent on the wrapper.

### Layout stage

`src/layout.ts` (`layoutDiagram`, `needsLayout`, dagre) positions nodes that lack a `position` when `diagram.layout` is set. It is **group-aware**: bottom-up, each group's visible members are laid out in the group's frame (dagre + a grid for edge-less members), the group is sized to fit under its header, edges are lifted to the ancestors that are siblings at each level, hidden members are skipped. Renderer Apps that know their node sizes call it themselves (`DomainClassApp`, `statechart-geometry.ts` — they rely on the default `writeLeafSizes: true`).

`DiagramRenderer` owns the generic **auto layout** of derived diagrams (a `layout` hint + nodes without positions; pure half in `src/utils/auto-layout.ts`): `seedLayout` before measurement, then `relayoutBase` in a layout effect once `useNodesInitialized()` is true, on every fold-level change and on every measured-size change of a leaf drawn in full (`fullSizesRef`, fed by `dimensions` changes without `setAttributes`) — only while *pristine*. The first drag / align / resize freezes it (`persistLayout` writes every position and group size); the "Auto layout" button in the top-right panel (`resetLayout`) returns to pristine. The viewport is hidden (`.is-measuring`) until the first measured fit. `layout.handles: 'auto'` makes `autoEdgeSides` pick the sides of handle-less edges from the projected geometry on every render. Saved localStorage deltas are applied after the seed (`restoreNodes`), so a frozen diagram reloads exactly.

| `model.metamodel` | Renderer |
| --- | --- |
| `mindmap` | `MindmapApp` |
| `entity-relation`, `product-req`, `system-req`, `software-architecture` | `EntityRelationApp` |
| `domain-class` | `DomainClassApp` |
| `state-machine` | `StateChartApp` |
| `state-timeline` | `StateTimelineApp` (still reads `window.STATEMACHINE`, not the props) |

Adding a metamodel = implement a component accepting `RendererProps` and add one registry entry. If it is structurally an entity-relation diagram, just map the name to `EntityRelationApp`.

### Groups (fold levels) and node actions

Both live in the shared layer and are documented normatively in `docs/DERIVED-DIAGRAMS.md` §7.

- **Groups are structural**: a node is a group iff another node has `parentId === its id` (React Flow subflow: members carry `extent: 'parent'` and parent-relative positions; a group must precede its members in `nodes`). In the `*-data.ts` files, author `CanvasNode.parent` with **absolute** coordinates — `canvasDiagramToReactFlow()` orders parents first and derives the relative positions (`src/utils/node-order.ts`).
- **Groups nest**: `displayStateOf(nodes, levels)` resolves how every node is drawn (`full` / `compact` / `folded` / `hidden`) — folding hides the whole subtree, a group inside an open level-2 group is drawn folded. The projection, edge aggregation, highlight, `deselectMembers` and the `GroupContext` (`getLevelOf` = drawn level, `getDisplayOf`) all read it; `setLevel(id, 2|3)` opens the enclosing groups to 3.
- **Folding is a projection, never a mutation** (`src/utils/group-projection.ts`): `DiagramRenderer` keeps its base `nodes`/`edges` untouched and passes `projectNodes()` / `projectEdges()` output to `<ReactFlow>` — hidden members at level 1, `data.compact` members at fixed height at level 2, synthetic `agg:<src>:<tgt>` edges (one per direction, `data.count`/`members`) for edges into a folded group. React Flow's changes are routed back to the base state (`replace` items are un-projected, changes to `agg:` ids dropped, a resize refreshes the node's synthetic `handles`). Every projected size sets `style`, `width`/`height`, `measured` **and** `handles` together — React Flow prefers `handles` over measured bounds whenever the node object changes. Fold state lives in `GroupContext` (`useGroups()`), persists under `<prefix>-group-levels` (interactive only), is not undoable, and never reaches an export (`FrameNode` exports through `BaseGraphContext`).
- `GroupNode.tsx` (`er-group` in `EntityRelationApp`) is built on `NodeShell` so aggregated edges find the usual `source-*`/`target-*` handles; its body is opaque (plain fill), which relies on the **stacking order** inside the viewport: group boxes (React Flow's 0 + nesting depth, +1000 selected) < edge labels 1500 < edge layer 2000 < connection line 2500 < leaf nodes (`LEAF_NODE_Z` = 3000, set on display by `layerNodes()` in `group-projection.ts`, +1000 selected) < a node with its menu open 10000 (a group's body turns transparent meanwhile) < the selection menu. Keep new overlays inside that scale (`DiagramRenderer.css`, `NodeShell.css`). Grouped diagrams either ship every position (hand-placed) or none (auto layout sizes the groups).
- **Node actions**: `NodeShell` takes `actions?: NodeAction[]` and renders `NodeActionMenu` (`⋯`) in the top-left corner, hiding the top-left resize knob (`NodeShell.css`). Node components get their actions from `useNodeActions(id, data, { type, isGroup })` (`NodeActionsContext.ts`) = shared built-ins (`builtinActions.ts`: highlight incoming/outgoing, isolate, clear, group levels) + the App's resolver (`DiagramRenderer` prop `resolveActions`, default = the node's declared `data.actions`, see `src/actions.ts`). Highlight is transient state in `HighlightContext` applied as `is-highlighted` / `is-dimmed` classes (`src/utils/highlight.ts`). `NodeActionMenu` scopes dismissal to itself (outside `pointerdown` while open, Escape on the menu) — no `window` key listeners.

### Data model (`src/types.ts`)

Three layers: **Metamodel** (element/relation type vocabulary) → **Model** (elements and relations) → **Diagram** (React Flow `nodes`/`edges` whose `data` references model elements). `AppState` holds arrays of each; `DiagramFile` is the on-disk/export shape. `CanvasDiagram` + `canvasDiagramToReactFlow()` is a JSON-Canvas-like authoring format used by the `*-data.ts` files.

### Shared rendering layer (`src/components/`)

- `DiagramRenderer.tsx` — the one place `<ReactFlow>` is instantiated. Controlled base state (`useState` + `applyNodeChanges`/`applyEdgeChanges` through the group projection), undo/redo (Ctrl/Cmd+Z), ctrl-wheel zoom, selection menu, layout fallback, `EngineOptions` gating, group levels, highlight, and **localStorage persistence** of user edits (only when interactive). Provides `GroupContext`, `BaseGraphContext`, `HighlightContext`, `NodeActionsContext`.
- `NodeShell.tsx` — common node wrapper (handles, resizer with optional `minWidth`/`minHeight`, size persistence, optional corner action menu). `ConceptNode`, `EntityRelationNode`, `GroupNode` build on it.
- `NodeActionMenu.tsx` — the `⋯` trigger + dropdown (`placement: 'corner' | 'inline'`), also used by `FrameNode`'s Import/Export/Clear menu and `GroupNode`'s header.
- `EntityRelationNode.tsx` — node `data` may carry `subtitle`, `attributes`, `body` (`list` | `paragraph` | `code` | `kv`), `variant: 'annotation'`, `align: 'left'`, `emphasis`, `url`, `kind`/`kindLabel` (per-type colouring + eyebrow), and renders name-only when the projection sets `compact`.
- `EntityRelationEdge.tsx` — labels, cardinalities, control points; draws `data.aggregated` edges as plain, label-less lines (an SVG `<title>` lists the members on hover) and dims its labels on `data.dimmed`.
- `src/utils/edge-geometry.ts` (`pickSides` by centre-delta, shared by the data files and the projection), `src/utils/node-order.ts`, `src/utils/group-projection.ts`, `src/utils/highlight.ts` — pure, non-component modules.
- `src/edges/EditableEdge/` + `src/hooks/useEditableBezier.ts` — edges with draggable control points (adapted from the React Flow Pro example in `editable-edge-pro-example/`).

### Persistence and `storagePrefix`

User edits are stored as deltas in localStorage under `<prefix>-node-positions` (parent-relative for group members), `-node-sizes`, `-edge-connections`, `-edge-points`, `-group-levels`; `EntityRelationApp` also uses `<prefix>-model`, `<prefix>-diagram` and the window events `<prefix>:imported` / `<prefix>:reset` for its Export / Import / Clear modifications menu (`buildStorageKeys()` is the canonical list — add any new delta key there so Clear/Import wipe it).

- In the bundle, `main.jsx` passes the metamodel name as `storagePrefix`, so metamodels sharing a renderer don't overwrite each other. The dev pages pass their own (`prd`, `sysreq`, `architecture`); `MindmapApp` hardcodes `mindmap`.
- Node and edge components are instantiated by React Flow via `nodeTypes`/`edgeTypes` and cannot receive props. Pass configuration to them through context: `StoragePrefixContext` (prefix), `SeedModelContext` in `EntityRelationApp.tsx` (model used as export fallback), and the `DiagramRenderer`-provided `GroupContext` / `HighlightContext` / `NodeActionsContext` / `BaseGraphContext`.
- Never hardcode a storage key in a node/edge component — use `useStoragePrefix()`.
- `canvasDiagramToReactFlow()` copies the JSON Canvas top-level `CanvasEdge.label` onto `data.label` (it overrides a `label` placed inside `data`), so author edge labels on the canvas edge itself.

## Configuration

- **Vite** (`vite.config.js`): lib mode, entry `src/main.jsx`, IIFE named `SpecyDiagramEngine`, `emptyOutDir: true`, `vite-plugin-css-injected-by-js`, `process.env.NODE_ENV` forced to `production`. `server.allowedHosts` lists a Tailscale hostname; pages served from it over plain HTTP are not a secure context, so APIs like `crypto.randomUUID` are unavailable there (see the fallback in `useEditableBezier.ts`).
- **TypeScript**: strict, `allowJs: false` — `src/main.jsx` is the only JS source and is not type-checked.
- **ESLint**: flat config with `typescript-eslint`, React Hooks and React Refresh; unused vars allowed when matching `^[A-Z_]`; ignores `dist/`. Keep non-component exports out of component files (`react-refresh/only-export-components`).

## Other directories

- `examples/hugo/` — Hugo shortcode + sample data; `examples/diagrams/` — exported `DiagramFile` JSON.
- `editable-edge-pro-example/`, `react-flow-packages/` — upstream reference code, not part of the build.
- `AGENTS.md` still describes the original single-`App.jsx` scaffold and is out of date.

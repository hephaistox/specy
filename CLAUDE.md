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
| `index-dist.html` | built `dist/specy-diagram-engine.js` | smoke-tests the real bundle; run `npm run build` first. Instance 1 is the legacy bootstrap (`window.SPECY_DIAGRAM` with legacy `nodes`/`edges`, which the loader ignores → built-in mindmap fallback); instance 2 calls `SpecyDiagramEngine.mount()` on `examples/diagrams/domain-concept.json` with `interactive:false, wheel:'page'` and logs `onNavigate` / the `specy-diagram:navigate` event |

The dev server serves `/dist/specy-diagram-engine.js` raw from disk (`serveWidgetRaw` plugin in `vite.config.js`) so `index-dist.html` always sees the latest build.

## Architecture

### Bundle flow

1. `src/main.jsx` — the lib entry; its named exports become `window.SpecyDiagramEngine.*`. `mount(container, file, opts)` validates the file (`assertDiagramFile`), guarantees the container has an id (`specy-diagram-<n>`), looks up the renderer, and renders `StrictMode > ReactFlowProvider > EngineOptionsContext.Provider > App` with `createRoot`; it returns `{ unmount() }`. On invalid file / unknown metamodel it renders the error block into the container **and throws**. The legacy auto-bootstrap runs at load only when `window.SPECY_DIAGRAM` is set or `#diagram` exists, and is `loadDiagramFile()` + `mount()`. It also imports `styles/ds-tokens.css` so the injected CSS ships the design tokens as `:root` fallbacks.
2. `src/data-loader.ts` — `loadDiagramFile()` resolves data in order: `window.SPECY_DIAGRAM.data` → inline `<script type="application/json">` → `dataUrl` fetch → built-in mindmap fallback (dev only). `assertDiagramFile` validates only `model.id`, `model.metamodel` and `diagram.nodes/edges`; `toAppState` wraps a file into `AppState`.
3. `src/renderer-registry.ts` — `model.metamodel` → component map, plus the uniform `RendererProps` contract: `{ diagram, model, containerId, fitView, storagePrefix }`.

### EngineOptions and multi-instance rules

`src/components/EngineOptionsContext.ts` carries the `mount()` options (`fitView`, `storagePrefix`, `interactive`, `wheel`, `autoHeight`, `onNavigate`) to every renderer, node and edge via `useEngineOptions()` (node/edge components are instantiated by React Flow and cannot receive props). `DiagramRenderer` honours them: `interactive: false` → no drag/connect/reconnect/delete/undo/selection menu, drag pans instead, and **nothing is written to localStorage**; `wheel: 'page'` → `zoomOnScroll`, `panOnScroll`, `preventScrolling` all off. `NodeShell` hides its resizer when not interactive. Explicit renderer props (`panOnScroll`, `elementsSelectable`) still win over the option-derived defaults.

Nothing in the engine may assume a single instance: no `window`/`document` key listeners, no `document.getElementById(containerId)` to find *this* instance, no module-level mutable state keyed on one diagram. `DiagramRenderer` scopes its keydown (undo/redo, Delete), ctrl-wheel zoom and edge-click listeners to its own focusable `.diagram-wrapper` (`tabIndex=0`, ref). `containerId` is only for renderers that must reach their own container (e.g. `autoHeight`). Node double-click calls `onNavigate(node.data.modelRef, node)` and dispatches a bubbling `specy-diagram:navigate` CustomEvent on the wrapper.

### Layout stage

`src/layout.ts` (`layoutDiagram`, `needsLayout`, dagre) positions nodes that lack a `position` when `diagram.layout` is set. Renderer Apps that know their node sizes call it themselves; `DiagramRenderer` runs it as a generic fallback (no-op when every node is positioned) **before** applying the saved localStorage deltas, so user-moved positions still override computed ones.

| `model.metamodel` | Renderer |
| --- | --- |
| `mindmap` | `MindmapApp` |
| `entity-relation`, `product-req`, `system-req` | `EntityRelationApp` |
| `state-machine` | `StateMachineApp` (still reads `window.STATEMACHINE`, not the props) |

Adding a metamodel = implement a component accepting `RendererProps` and add one registry entry. If it is structurally an entity-relation diagram, just map the name to `EntityRelationApp`.

### Data model (`src/types.ts`)

Three layers: **Metamodel** (element/relation type vocabulary) → **Model** (elements and relations) → **Diagram** (React Flow `nodes`/`edges` whose `data` references model elements). `AppState` holds arrays of each; `DiagramFile` is the on-disk/export shape. `CanvasDiagram` + `canvasDiagramToReactFlow()` is a JSON-Canvas-like authoring format used by the `*-data.ts` files.

### Shared rendering layer (`src/components/`)

- `DiagramRenderer.tsx` — the one place `<ReactFlow>` is instantiated. Controlled-component pattern (`useNodesState`/`useEdgesState`), undo/redo (Ctrl/Cmd+Z), ctrl-wheel zoom, selection menu, layout fallback, `EngineOptions` gating and **localStorage persistence** of user edits (only when interactive).
- `NodeShell.tsx` — common node wrapper (handles, resizer, size persistence). `ConceptNode`, `EntityRelationNode` build on it.
- `EntityRelationNode.tsx` — node `data` may carry `subtitle`, `attributes`, `body` (`list` | `paragraph` | `code` | `kv`), `variant: 'annotation'`, `align: 'left'`, `emphasis`, `url`.
- `src/edges/EditableEdge/` + `src/hooks/useEditableBezier.ts` — edges with draggable control points (adapted from the React Flow Pro example in `editable-edge-pro-example/`).

### Persistence and `storagePrefix`

User edits are stored as deltas in localStorage under `<prefix>-node-positions`, `-node-sizes`, `-edge-connections`, `-edge-points`; `EntityRelationApp` also uses `<prefix>-model`, `<prefix>-diagram` and the window events `<prefix>:imported` / `<prefix>:reset` for its Export / Import / Clear modifications menu.

- In the bundle, `main.jsx` passes the metamodel name as `storagePrefix`, so metamodels sharing a renderer don't overwrite each other. The dev pages pass their own (`prd`, `sysreq`); `MindmapApp` hardcodes `mindmap`.
- Node and edge components are instantiated by React Flow via `nodeTypes`/`edgeTypes` and cannot receive props. Pass configuration to them through context: `StoragePrefixContext` (prefix) and `SeedModelContext` in `EntityRelationApp.tsx` (model used as export fallback).
- Never hardcode a storage key in a node/edge component — use `useStoragePrefix()`.

## Configuration

- **Vite** (`vite.config.js`): lib mode, entry `src/main.jsx`, IIFE named `SpecyDiagramEngine`, `emptyOutDir: true`, `vite-plugin-css-injected-by-js`, `process.env.NODE_ENV` forced to `production`. `server.allowedHosts` lists a Tailscale hostname; pages served from it over plain HTTP are not a secure context, so APIs like `crypto.randomUUID` are unavailable there (see the fallback in `useEditableBezier.ts`).
- **TypeScript**: strict, `allowJs: false` — `src/main.jsx` is the only JS source and is not type-checked.
- **ESLint**: flat config with `typescript-eslint`, React Hooks and React Refresh; unused vars allowed when matching `^[A-Z_]`; ignores `dist/`. Keep non-component exports out of component files (`react-refresh/only-export-components`).

## Other directories

- `examples/hugo/` — Hugo shortcode + sample data; `examples/diagrams/` — exported `DiagramFile` JSON.
- `editable-edge-pro-example/`, `react-flow-packages/` — upstream reference code, not part of the build.
- `AGENTS.md` still describes the original single-`App.jsx` scaffold and is out of date.

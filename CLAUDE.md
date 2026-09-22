# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Specy Diagram Engine: a React 19 + Vite 7 + TypeScript project built on **@xyflow/react** v12 (React Flow). It ships as a **single IIFE bundle** (`dist/specy-diagram-engine.js`, CSS inlined) that a host page (e.g. a Hugo site) drops in with a `<script>` tag. The bundle renders one diagram from a JSON data file and picks the renderer at runtime from `model.metamodel`.

See `README.md` for the host-page integration contract (`window.SPECY_DIAGRAM`, the `DiagramFile` shape, Hugo shortcode).

## Development Commands

```bash
npm run dev        # Vite dev server on 0.0.0.0:5173 (HMR)
npm run build      # lib build → dist/specy-diagram-engine.js (empties dist/ first)
npm run typecheck  # tsc --noEmit
npm run lint       # ESLint on js/jsx/ts/tsx
npm run preview
```

- There are no automated tests. Verify changes by loading the dev pages below.
- `npm run typecheck` currently reports 2 known errors (`StateMachineApp.tsx` edge type, `DiagramRenderer.tsx` `selectionMode`); don't mistake them for regressions.
- `node scripts/export-diagram.mjs` regenerates `examples/diagrams/domain-concept.json` from `src/mindmap-data.ts`.

### Dev pages

Each metamodel has a standalone HTML page + `*-main.tsx` entry that mounts its renderer with hardcoded data. These exist only under `npm run dev`; they are not part of the build.

| Page | Entry | Data |
| --- | --- | --- |
| `index.html` | `src/mindmap-main.tsx` | `src/mindmap-data.ts` |
| `index-entity-relation.html` | `src/entity-relation-main.tsx` | `src/entity-relation-data.ts` |
| `index-prd.html` | `src/prd-main.tsx` | `src/prd-data.ts` |
| `index-sysreq.html` | `src/sysreq-main.tsx` | `src/sysreq-data.ts` |
| `statemachine.html` | `src/statemachine-main.tsx` | `public/statemachine-data.js` (`window.STATEMACHINE`) |
| `index-dist.html` | built `dist/specy-diagram-engine.js` | smoke-tests the real bundle; run `npm run build` first. It sets legacy `nodes`/`edges` on `window.SPECY_DIAGRAM`, which the loader ignores, so it shows the built-in mindmap fallback |

The dev server serves `/dist/specy-diagram-engine.js` raw from disk (`serveWidgetRaw` plugin in `vite.config.js`) so `index-dist.html` always sees the latest build.

## Architecture

### Bundle flow

1. `src/main.jsx` — the lib entry. Calls `loadAppState()`, looks up the renderer, mounts it inside `StrictMode` + `ReactFlowProvider`, and renders an error block into the container on failure (never a silent blank).
2. `src/data-loader.ts` — resolves data in order: `window.SPECY_DIAGRAM.data` → inline `<script type="application/json">` → `dataUrl` fetch → built-in mindmap fallback (dev only). Validates only `model.id`, `model.metamodel` and `diagram.nodes/edges`.
3. `src/renderer-registry.ts` — `model.metamodel` → component map, plus the uniform `RendererProps` contract: `{ diagram, model, containerId, fitView, storagePrefix }`.

| `model.metamodel` | Renderer |
| --- | --- |
| `mindmap` | `MindmapApp` |
| `entity-relation`, `product-req`, `system-req` | `EntityRelationApp` |
| `state-machine` | `StateMachineApp` (still reads `window.STATEMACHINE`, not the props) |

Adding a metamodel = implement a component accepting `RendererProps` and add one registry entry. If it is structurally an entity-relation diagram, just map the name to `EntityRelationApp`.

### Data model (`src/types.ts`)

Three layers: **Metamodel** (element/relation type vocabulary) → **Model** (elements and relations) → **Diagram** (React Flow `nodes`/`edges` whose `data` references model elements). `AppState` holds arrays of each; `DiagramFile` is the on-disk/export shape. `CanvasDiagram` + `canvasDiagramToReactFlow()` is a JSON-Canvas-like authoring format used by the `*-data.ts` files.

### Shared rendering layer (`src/components/`)

- `DiagramRenderer.tsx` — the one place `<ReactFlow>` is instantiated. Controlled-component pattern (`useNodesState`/`useEdgesState`), undo/redo (Ctrl/Cmd+Z), ctrl-wheel zoom, selection menu, and **localStorage persistence** of user edits.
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

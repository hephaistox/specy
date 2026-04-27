# Specy Diagram Engine

A React + Vite bundle that renders Specy diagrams from a single JSON file.
One bundle, multiple metamodels — the engine picks the right renderer at
runtime based on `model.metamodel` in the data file.

## Supported metamodels

| `model.metamodel` | Renderer                   |
| ----------------- | -------------------------- |
| `mindmap`         | `MindmapApp`               |
| `entity-relation` | `EntityRelationApp`        |
| `state-machine`   | `StateMachineApp`          |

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

# Using the Specy Diagram Engine in a Hugo site

This directory is a minimal template showing how to embed a Specy diagram
in a Hugo static site. It contains:

```
examples/hugo/
├── data/diagrams/           # put one JSON file per diagram here
├── layouts/shortcodes/
│   └── diagram.html         # shortcode: {{< diagram name="..." >}}
└── static/js/               # drop specy-diagram-engine.js here
```

## 1 — Build the engine bundle

From the repository root:

```bash
npm install
npm run build
```

This produces `dist/specy-diagram-engine.js` (CSS is inlined via
`vite-plugin-css-injected-by-js`, so this single file is all you need).

Copy it into your Hugo site:

```bash
cp dist/specy-diagram-engine.js /path/to/your/hugo/static/js/
```

## 2 — Author a diagram

A diagram file bundles three layers — `metamodel`, `model`, `diagram` —
into a single JSON:

```json
{
  "metamodel": { "name": "mindmap", "elementTypes": [...], "relationTypes": [...] },
  "model":     { "id": "...", "name": "...", "metamodel": "mindmap",
                 "elements": [...], "relations": [...] },
  "diagram":   { "id": "...", "name": "...",
                 "nodes": [...], "edges": [...] }
}
```

See `../diagrams/domain-concept.json` for a complete working example
(same content as the built-in dev fallback).

Drop your file at `data/diagrams/<name>.json` in your Hugo site. Hugo
picks up the `data/` folder automatically and exposes it to templates
as `site.Data.diagrams.<name>`.

## 3 — Copy the shortcode

Copy `layouts/shortcodes/diagram.html` from this directory into your
Hugo site's `layouts/shortcodes/diagram.html`.

## 4 — Embed in a page

In any Markdown page:

```markdown
{{< diagram name="domain-concept" >}}
```

Optional height:

```markdown
{{< diagram name="domain-concept" height="720px" >}}
```

## How it works

The shortcode renders:

1. A `<div id="diagram-<name>">` container sized by `height`.
2. A `<script type="application/json" id="diagram-<name>-data">` block
   containing the JSON (inlined via Hugo's `jsonify`).
3. A small `<script>` that sets `window.SPECY_DIAGRAM` with the container
   id and data element id.
4. The engine bundle.

The engine's data loader resolves sources in this order:

1. `window.SPECY_DIAGRAM.data` — inline JS object (if a template sets one).
2. `<script type="application/json" id="<dataElementId>">` — inline
   JSON block **(what the shortcode uses)**.
3. `window.SPECY_DIAGRAM.dataUrl` — fetch fallback.
4. Built-in fallback — only when running the dev server standalone.

No extra HTTP round-trip, no CORS; the page is self-contained.

## One diagram per page (v1)

The current loader supports one diagram per page. Multi-diagram
support can be added later without changing the file format — only
the loader and the shortcode.

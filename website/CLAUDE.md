# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Specy.ai marketing website — a multilingual (EN/FR) static site built with Hugo + Tailwind CSS, deployed to Cloudflare Workers.

## Build & Development Commands

```bash
npm run dev          # Concurrent: Tailwind CLI watch + Hugo server (localhost:1313)
npm run dev:css      # Tailwind CLI watch only (writes static/css/styles.css)
npm run build:css    # Tailwind CLI minified one-shot
npm run build        # Production: build:css then `hugo` → /public
./sync-diagram-engine.sh      # Sync the diagram engine bundle from the sibling ../diagram-engine/dist/
./scripts/sync-metamodels.sh  # Sync the metamodel pages + diagrams from the sibling ../metamodels
./scripts/sync-schemas.sh     # Sync the JSON Schemas served at /schemas/<name>/1.json from ../metamodels and ../synthesis
```

Requires Go 1.21+ and Hugo (extended; uses Hugo modules for the PaperMod theme — declared in `go.mod` but the site overrides essentially every PaperMod template, so it acts as a stub theme rather than a visual base).

## Architecture

**Static site generator**: Hugo. Markdown in `content/` → templates in `layouts/` → static HTML in `public/`.

**CSS pipeline** (the authoritative one): `assets/css/main.css` is the single source. `layouts/partials/head.html` invokes Hugo's asset pipe — `resources.Get "css/main.css" | css.TailwindCSS | fingerprint` — which runs the Tailwind 4 CLI from `node_modules` (allowed in `hugo.toml`, `security.exec`) and emits a content-hashed `/css/main.<hash>.css` into `public/`. The `<link>` tag references that fingerprinted URL with an SRI integrity hash, so browsers re-fetch automatically when the source changes.

The Tailwind CLI (`npm run build:css`) writes `static/css/styles.css` for the dev workflow, but this file is gitignored and **not** linked by any template — Hugo's pipeline is the one that actually serves CSS in dev and production alike.

**Deployment**: Cloudflare Workers serves `./public` (configured in `wrangler.jsonc`). `npm run build` must run before `wrangler deploy` so that Hugo regenerates `public/` (including the fingerprinted CSS).

**i18n**: English (default) and French. French content uses the `.fr.md` suffix (e.g., `stay-in-the-friction.fr.md`). Default language is *not* under `/en/` — French lives at `/fr/...`.

**Syntax highlighting**: Prism.js, with a custom Specy DSL grammar. Files under `static/js/prism/` and `static/css/prism-specy.css` are loaded by `head.html`.

### Key Directories

- `content/`
  - `_index.md`, `about.md` — site root
  - `blog/` — articles (EN + `.fr.md` siblings); `*.draft.md` are ignored by Hugo (see `hugo.toml`)
  - `examples/uber/` — worked-example walkthroughs (RideNow)
  - `reference/` — concepts and metamodels: `concepts/`, `domain/`, `home/`, `prd/`, `sysreq/`
- `layouts/`
  - `index.html` — homepage (single large file)
  - `_default/` — `baseof`, `single`, `about`, `reference-concept` and a `_markup/` overrides folder
  - `blog/`, `examples/`, `reference/` — section list/single templates plus `*-content` and `*-mindmap` views
  - `partials/` — `head.html`, `header.html`, `footer.html`, `blog-tag.html`, `examples-nav.html`, `reference-nav.html`
  - `shortcodes/diagram.html` — invoked from reference/example pages to embed mermaid-style diagrams
- `assets/css/main.css` — master stylesheet (design system + Tailwind directives)
- `static/js/specy-diagram-engine.js` — the Specy Diagram Engine bundle, **synced via `./sync-diagram-engine.sh`** from the sibling `../diagram-engine/dist/` (github.com/specy-ai/specy/tree/main/diagram-engine); do not edit directly. `static/js/specy-mindmap.js` is its older predecessor.
- `static/img/` — SVG logos and feature icons

### Design System (in `assets/css/main.css`)

- **Colors**: coral accent `#E46863`, dark blue `#1B2A35` (Tailwind token `specy-dark-blue`, `@theme` in `main.css`), warm cream gradients
- **Fonts**: EB Garamond (headings), IBM Plex Sans Condensed (body, declared on `.specy-body`), Fira Code (code) — loaded from Google Fonts in `head.html`
- **Component class families**: `.specy-hero`, `.specy-secondary-section`, `.specy-card`, `.specy-circle-card`, `.specy-btn-coral`/`.specy-btn-ghost`/`.specy-btn-header`, `.specy-usecase-*` (tabbed panels), `.specy-nav-*` (header + dropdown), `.blog-article-*`
- **Animations**: `.scroll-reveal` with stagger delays, driven by IntersectionObserver in `index.html`'s inline JS

### Homepage Structure (`layouts/index.html`)

Single large file. Sections in order: Hero → `#specs` (abstraction-stack diagram + skills row) → `#data` (fixtures artifact + tenets, plus the `#codeOverlay` modal used by expandable artifacts) → `#paths` (greenfield/brownfield tabbed panels) → Contact form. All interactive behavior is vanilla JS at the bottom of the file — no framework. The former Distill/Dialogue/Spec carousel section is parked in `partials/skills-in-action.html` (not rendered anywhere; see the usage comment in that file before re-including it).

## Conventions

- Hugo markdown rendering has `unsafe = true` (raw HTML allowed in content).
- Hugo ignores `*.draft.md` (`ignoreFiles` in `hugo.toml`).
- The Tailwind theme (`@theme` in `main.css`) is intentionally minimal — colors/typography live in the classes of `main.css`.
- The diagrams are owned by the sibling `diagram-engine` repo — always update there and re-run `./sync-diagram-engine.sh`. The metamodel pages and the JSON Schemas are owned by the sibling `metamodels` repo (and `synthesis` for its output schemas) — edit there and re-run `./scripts/sync-metamodels.sh` / `./scripts/sync-schemas.sh`.
- No test framework or linter is configured.
- Review process for content/design decisions is documented in `WEBSITE_TEAM.md`, in the private `specy-ai/private` repository.

## Skills

Project-level skills live in `.claude/skills/`:

- `writing-review` — reviews and critiques writing using Zinsser's *On Writing Well* principles (clarity, clutter, verbs, adjectives, openings/closings, voice, verdict)

# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Specy.ai marketing website — a multilingual (EN/FR) static site built with Hugo, Tailwind CSS, and deployed to Cloudflare Workers.

## Build & Development Commands

```bash
npm run dev          # Start Hugo server + Tailwind watch (localhost:1313)
npm run build        # Production build: minify CSS + Hugo build → /public
npm run build:css    # Tailwind CSS only (minified)
npm run dev:css      # Tailwind CSS watch mode only
./sync-mindmap.sh    # Sync mindmap JS from sibling open-domains/react-flow/dist/
```

Hugo requires Go 1.21+ and Hugo v0.112.0+. Uses Hugo modules (not git submodules) for the PaperMod theme.

## Architecture

**Static site generator**: Hugo with PaperMod theme (imported via Hugo modules in `go.mod`).

**Content pipeline**: Markdown in `content/` → Hugo templates in `layouts/` → static HTML in `public/`.

**CSS pipeline**: `assets/css/main.css` (Tailwind + custom design system) → compiled by Tailwind CLI → `static/css/styles.css`. The compiled CSS is checked into git.

**Deployment**: Cloudflare Workers serves the `/public` directory (configured in `wrangler.jsonc`).

**i18n**: Two languages configured — English (default) and French. French content uses `.fr.md` suffix (e.g., `stay-in-the-friction.fr.md`).

### Key Directories

- `layouts/` — Hugo templates: `index.html` (homepage), `partials/` (head, header, footer), section-specific templates under `blog/`, `reference/`, `_default/`, `taxonomy/`
- `content/` — Hugo content: `_index.md` (homepage content), `blog/`, `reference/concepts/`
- `content/blog/utils/` — Prompt files and writing utilities (not rendered by Hugo)
- `assets/css/main.css` — Master stylesheet with the full Specy design system
- `static/js/specy-mindmap.js` — Minified React Flow visualization (synced from external project, do not edit directly)
- `static/img/` — SVG logos and feature icons

### Design System (in `assets/css/main.css`)

- **Colors**: Accent coral `#E46863`, dark blue `#1B2A35` (specy-dark-blue), warm cream gradients
- **Fonts**: EB Garamond (headings), IBM Plex Sans Condensed (body), Fira Code (code)
- **Components**: `.specy-hero`, `.specy-btn-coral`, `.specy-btn-ghost`, `.specy-card`, `.specy-circle-card`, `.specy-usecase-item/.specy-usecase-panel`
- **Animations**: `.scroll-reveal` with stagger delays via IntersectionObserver

### Homepage Structure (`layouts/index.html`)

Multi-section landing page: Hero → Vision (3D cube + 3-column cards) → Use Cases (tabbed panels) → Features (3 cards) → Contact form. Interactive elements use vanilla JS (no framework).

## Conventions

- Hugo markdown rendering has `unsafe = true` enabled (raw HTML allowed in content files)
- Hugo ignores `*.draft.md` files (`ignoreFiles` in `hugo.toml`). Prompt files use `.prompt.md` suffix and are stored in `content/blog/utils/`
- Tailwind custom color `specy-dark-blue` is defined in `tailwind.config.js`
- The mindmap visualization comes from the sibling `open-domains/react-flow` project — use `sync-mindmap.sh` to update it
- No test framework or linter is configured
- Review process for content/design decisions is documented in `TEAM.md`

## Skills

Project-level skills are in `.claude/skills/`:

- `writing-review` — Reviews and critiques writing using Zinsser's *On Writing Well* principles (7-step structured review: clarity, clutter, verbs, adjectives, openings/closings, voice, verdict)

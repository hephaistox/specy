# Repository Guidelines

## Project Structure & Module Organization
- `src/main.jsx` boots the Vite runtime and mounts the root `<App />`.
- `src/App.jsx` contains the React Flow canvas setup; reusable UI pieces live alongside it under `src/`.
- Place static media under `src/assets`; Vite inlines small files automatically.
- `public/` serves raw files (favicons, manifest) that must keep their filenames.
- Keep experimental flows or utilities in feature folders (`src/flows/exampleFlow.jsx`) to avoid bloating `App.jsx`.

## Build, Test, and Development Commands
```bash
npm install        # install or update dependencies
npm run dev        # start Vite dev server with Fast Refresh on http://localhost:5173
npm run build      # generate a production bundle in dist/ (checks for type and lint errors during build)
npm run preview    # serve the dist/ bundle locally for smoke tests
npm run lint       # run ESLint with the flat config in eslint.config.js
```

## Coding Style & Naming Conventions
- Use modern ES modules, functional React components, and React hooks (`useState`, `useCallback`) rather than class components.
- Prefer 2-space indentation, trailing semicolons, and single quotes to match the current code style.
- Name nodes and edges descriptively (`n1-start`, `edge-login`) so React Flow inspection is clear.
- Keep component files PascalCase (`FlowSidebar.jsx`), hooks camelCase (`useViewportSize.js`), and CSS modules kebab-case.
- Run `npm run lint` before pushing; the config enforces React Hooks rules and forbids unused vars unless intentionally capitalized (see `no-unused-vars` override).

## Testing Guidelines
- Automated tests are not scaffoled yet; when adding them, colocate UI tests under `src/__tests__` and snapshot React Flow states with Vitest + Testing Library.
- Prior to every PR, exercise critical flows manually: load the graph, drag nodes, add/remove edges, and verify persistence logic if implemented.
- Document reproduction steps for any new bugfix test cases directly in the PR body.

## Commit & Pull Request Guidelines
- Follow short, imperative commit titles (`Add minimap controls`, `Fix edge drag flicker`); reference issue IDs when applicable.
- Keep PRs scoped to a single feature or fix, include an overview, screenshots/GIFs for UI changes, and a checklist of manual verifications.
- Link to relevant tickets, call out follow-up work, and request review once CI (lint/build) passes locally.

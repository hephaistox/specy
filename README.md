# Specy

Specy defines the domain concepts a piece of software handles, in five languages (`.prd`, `.sysreq`,
`.domain`, `.arch`, `.synth`), and turns them into code, diagrams and data. This repository holds every
part of it, one folder per component.

| Folder | What it is | Stack | License |
|---|---|---|---|
| [`metamodels/`](metamodels/) | The languages: EBNF grammars, metamodels in prose, JSON Schemas, Langium parsers with the `specy` CLI and LSP server, tree-sitter grammars, the DSL / JSON / YAML / Markdown converters, the example corpus | TypeScript, Langium | MIT |
| [`skills/`](skills/) | The `specy` Claude Code plugin: skills that design, extract and refactor PRDs, system requirements, domain models and architectures, and generate code from them. The built plugin is committed in `skills/dist/` | Markdown, Bash | MIT |
| [`synthesis/`](synthesis/) | synthy (`specy-synthy`, CLI `synthesis`): synthetic data for a `.domain`, driven by `.synth` scenarios; runs the model's operations, reports what is executable, writes generation documents | TypeScript | MIT |
| [`diagram-engine/`](diagram-engine/) | One React Flow bundle (`window.SpecyDiagramEngine`) that renders every Specy diagram from a JSON file: mindmap, entity-relation, domain class and instance, state machine, architecture | React 19, Vite | MIT |
| [`app/`](app/) | The Specy navigator: browse a model, its diagrams and its synthetic data in the browser (no build step), plus `app/hosting/`, the Worker that serves it at app.specy.ai | Plain JS, Cloudflare Workers | MIT |
| [`website/`](website/) | specy.ai: documentation and reference pages, the published metamodels and JSON Schemas | Hugo, Tailwind, Cloudflare Workers | MIT |
| [`eval/`](eval/) | Evaluation harness: how much of a real application's domain model the tools recover from its code alone | Node | MIT |

## Install the Claude Code plugin

The `specy` plugin is built into `skills/dist/` and committed, so installing it needs no clone:

```bash
claude plugin marketplace add specy-ai/specy
claude plugin install specy@specy
```

## Dependencies

`A ──▶ B` reads "A depends on B". Solid lines are build or code dependencies; dotted lines are looser
(a tool called at run time if present, or links only).

```mermaid
graph LR
  mm[metamodels]
  de[diagram-engine]
  sk[skills]
  sy[synthesis]
  ap[app]
  ws[website]
  ev[eval]
  sk -->|build copies grammars, schemas, examples| mm
  sy -->|reads parser output, vendors schemas and fixtures| mm
  mm -.->|runtime: specy instances, run, report, stub-types| sy
  ap -->|vendors browser bundle| mm
  ap -->|vendors synthy.js, runs its suites| sy
  ap -->|vendors engine bundle| de
  ws -->|publishes metamodels, diagrams, schemas| mm
  ws -->|publishes synthy schemas| sy
  ws -->|vendors engine bundle| de
  ws -.->|links| sk
  ev --> mm
  ev --> sk
  ev --> sy
```

**Foundations.** `diagram-engine` depends on no other folder, and `metamodels` needs none to build (it calls
synthy at run time, when present). Changes start in these two and flow to the others.

| Folder | Depends on | How |
|---|---|---|
| `skills` | `metamodels` | `skills/src/skills/build.sh` copies the grammars, metamodel references, JSON Schemas and example files from `metamodels/` into each skill of `skills/dist/`, which is committed, so the installed plugin needs no metamodels checkout. |
| `synthesis` | `metamodels` | Its input is the JSON that `specy-domain parse` emits (versioned by `PARSER_VERSION` in `metamodels/src/langium/specy-domain/src/cli/version.ts`). `npm run sync:fixtures` vendors the schemas and regenerates the parsed fixtures from every `.domain` in `metamodels/examples/`. Its tests compare its copies against the sources in `metamodels/`, and against the built `specy` CLI and browser bundle when those exist. Given a `.domain` in DSL form, it parses it with the built metamodels CLI. |
| `metamodels` | `synthesis` (run time only) | `specy instances`, `specy run`, `specy report` and `specy stub-types` delegate to synthy's CLI, looked up when the command runs (`--synthy`, `$SYNTHY_CLI`, `synthesis` on the PATH, `../synthesis/dist/cli.js`). Never a build dependency: the contract is pinned by tests against a fake synthy, and against the real one when it is built. |
| `app` | `diagram-engine` | `vendor/specy-diagram-engine.js` is `diagram-engine`'s `npm run build` output, copied. The app's converters write their reference outputs to `diagram-engine/examples/diagrams/navigator-*.json`, and the derived diagrams follow `diagram-engine/docs/DERIVED-DIAGRAMS.md`. |
| `app` | `metamodels` | `vendor/specy-domain-langium.js` is the Langium browser bundle (`npm run build:browser` in `metamodels/src/langium/specy-domain`), copied. The check scripts load models from `metamodels/examples/`. |
| `app` | `synthesis` | `vendor/synthy.js` is synthy's browser bundle (`npm run build`, `dist/bundle/synthy.js`), copied. The operation-semantics suite runs from `synthesis/conformance/`, and `scripts/check-instance-export.mjs` checks the app's export against synthy. |
| `website` | `metamodels` | `website/scripts/sync-metamodels.sh` publishes the metamodel pages (`metamodels/src/metamodels/*.md`, whose heading texts are link anchors) and the metamodel diagrams. `website/scripts/sync-schemas.sh` serves the seven model schemas at `https://specy.ai/schemas/<name>/1.json`. |
| `website` | `synthesis` | `website/scripts/sync-schemas.sh` also serves `synthy-manifest`, `synthy-questions` and `synthy-certificate`. |
| `website` | `diagram-engine` | `website/sync-diagram-engine.sh` copies the engine bundle into the site. |
| `website` | `skills` (links) | The install button and GitHub links point to the plugin. No files are shared. |
| `eval` | `metamodels`, `skills`, `synthesis` | The harness runs the `specy` CLI, the plugin in `skills/dist/` and synthy against a subject application (`eval/harness/lib.mjs`, `TOOLS`). |

Process, not code: language and grammar changes in `metamodels` are reviewed with the design panels
(`CORE_TEAM.md`, `VISION_TEAM.md`, and the `/review` and `/vision` commands that apply them). They live in
the private `specy-ai/private` repository, with the other internal documents (vision, marketing, plans such
as `MODEL_TO_INSTANCES.md`, which some code comments cite).

### Build order

1. `metamodels` (`./build.sh`) and `diagram-engine` (`npm run build`), independently.
2. `synthesis` (`npm run build`) and `skills` (`./src/skills/build.sh`).
3. `app` and `website`, which only copy the bundles and files built above.

### After a change, propagate it

| Changed | Then |
|---|---|
| A grammar or metamodel in `metamodels` | Rebuild the plugin (`skills/src/skills/build.sh`) and commit `skills/dist/`. |
| A schema or the parser's JSON output | `npm run sync:fixtures` in `synthesis`, then its tests. `website/scripts/sync-schemas.sh`. |
| Metamodel prose or a metamodel diagram | `website/scripts/sync-metamodels.sh`, then deploy the site. |
| The metamodels browser bundle | Copy `metamodels/src/langium/specy-domain/out/browser/specy-domain-langium.js` to `app/vendor/`. |
| The synthy browser bundle or one of its schemas | Copy `synthesis/dist/bundle/synthy.js` to `app/vendor/`. `website/scripts/sync-schemas.sh`. |
| The diagram engine | Copy `diagram-engine/dist/specy-diagram-engine.js` to `app/vendor/`. `website/sync-diagram-engine.sh`. |

Each folder's own `CLAUDE.md` or `README.md` lists the finer contracts (shared algorithms that must change in
two folders together, conformance fixtures, version bumps).

## Paths between folders

Every folder finds its siblings as `../<folder>`, the layout the separate repositories already used, so the
scripts work unchanged. The environment overrides each folder documents (`SPECY_METAMODELS`, `SYNTHY_CLI`,
`SYNTHESIS` and the like) still apply.

## This repository is public

Client models and client material never go in it. The app serves models from its folder but git-ignores
them (`app/.gitignore`); keep anything else that belongs to a client under `app/local/`, or list its names
in `.git/info/exclude`. Cloudflare account details come from the environment (`CLOUDFLARE_ACCOUNT_ID`),
never from a committed file.

## History

Each folder was imported from its own repository (`specy-ai/<name>`; `eval/` was `specy-ai/specy-eval`), now archived,
by a subtree merge: one merge commit per folder places that repository's files under it, after its history
was cleaned of what is not public. `git log --follow <file>` and `git blame` reach the original commits.
`app/` is the exception: it was imported as a snapshot of `specy-ai/app` (one commit), whose history stays
in that private repository. To list a folder's imported history:

```bash
git log "HEAD^{/Merge specy-ai/metamodels into}^2"
```

CI lives at the root: `.github/workflows/synthesis.yml` runs the `synthesis` tests on changes under
`synthesis/`.

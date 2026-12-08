# Synthy roadmap

Synthy turns a Specy `.domain` model plus a declared scenario into data that satisfies
both, and proves it with a certificate an independent SQL engine re-verifies. This file
is the plan: twelve milestones, each with a goal, scope, what "done" means, and what it
depends on. Effort figures are rough focused-work estimates, not commitments.

Renumbered on 2026-10-27: M4 (JSON and YAML scenario formats) was inserted after M3; the
former M4–M7 are now M5–M8. Renumbered again on 2026-10-28: M8 (typed values) was inserted
after M7; the former M8 (the certificate as an asset) is now M9.

Guiding principles, so the milestones can be judged against them:

1. The `.domain` is the source of truth for structure; the scenario adds outcomes only.
2. Domain invariants are hard. Outcomes bend, or the run refuses with a compiler-style conflict.
3. Facts are written from declarations, never measured; verification shares no code with generation.
4. Anchored randomness: a change touches only the columns it names.
5. The generator is a deterministic program. A language model writes scenarios, vocabulary and the
   text of fields no rule reads; it decides no fact, and what it wrote is pinned (M15).

---

## M0 — Vertical slice · done (2026-10-23)

TypeScript engine, JSON scenario, DuckDB-wasm verification, CLI (`check`, `generate`,
`verify`), 37 tests. The orders example yields five tables plus event, command and
transition logs; certificate 79/79 hard questions. Proven: exact curves in cents, exact
mixes and shares, roll-ups, derived equalities, product invariants solved for an integer
factor, state-machine walks with ordered timestamps and lifecycle-owned nulls, anchoring.

Open from M0: the browser adapter is untested (closed by M3); the serializer `kind` fix in specy-skill is
uncommitted and the project is not under git (both closed by M1).

---

## M1 — Harden and package · done (2026-10-26, publish pending)

**Goal.** Make the slice trustworthy on every Specy example and installable.

**Delivered.** All eleven specy-skill example domains run check → generate → certify
with a derived starter scenario and pass (`test/examples.test.ts` pins each one's
warnings). Doing so surfaced and fixed: a crash when a machine's states matched no
enum field (states now match members by name or case and store the enum literal; a
synthetic `_state` column otherwise, SYN-W006); reference cycles through optional
references (`Loan.schedule 0..1` ↔ `Schedule.loanId`), now broken by deferring the
optional side and filling it from the row that points back (SYN-W008); models with
nothing to generate (SYN-W009). `specy-domain` 1.1.0 stamps `parser: { name, version }`
on its JSON and synthy refuses older output (SYN-E021); the `kind` discriminator
change is committed in specy-skill. CLI: `starter`, `--json`, `--dry-run`,
`--format csv|json`, exit codes 0/1/2/3. fast-check property tests for the
apportionment core; a CLI test; `scripts/bench.mjs` (100 000 orders, 1.76 M rows,
5.6 s, down from 8.4 s after memoised lookups, cached expression parsing and cheaper
log materialisation); `CHANGELOG.md`; GitHub Actions workflow; git repository
initialised; version 0.2.0, `npm pack` verified (780 kB).

**Left open.** `npm publish` needs an npm login on this machine; the CI workflow has
not run on GitHub yet (no remote). Constructs still handled by fallback rather than
semantics are the SYN-W00x warnings above; `enum X of ValueType` instances,
temporal events, agreements and `map<K,V>` fields parse and generate (as json
columns or plain values) but carry no facts of their own, which is M5/M7 ground.

**Scope.**
- `git init`, CI (build, typecheck, tests), `CHANGELOG.md`, publish `specy-synthy@0.2.0`.
- Commit the `kind` discriminator change in specy-skill and pin the minimum parser version synthy accepts.
- Run `check` + `generate` + `certify` on every example domain in specy-skill: url-shortener,
  business-loan, the six ride-now contexts, all-constructs. Each must pass or fail with an
  intentional, explained conflict. This is where unhandled constructs surface: aggregates
  with child `entities {}`, read-only entities, `enum X of ValueType`, temporal events,
  agreements, `map<K,V>`, self-references.
- Property tests for apportionment (fast-check): sums, bounds, category counts, for random inputs.
- CLI ergonomics: `--json` output, stable exit codes, `--dry-run` (= check with plan), `--format csv|json`.
- Performance baseline: 100k orders with lines and payments; profile and remove per-row hashing hot spots.

**Done when.** CI is green; every specy-skill example generates with a passing certificate
or a documented conflict; 100k-order run completes in under 30 s; 0.2.0 is on npm.

**Depends on.** Nothing. **Risk.** Example domains expose metamodel corners the index does
not model yet; budget half the milestone for that.

---

## M2 — The `.synth` language · done (2026-10-26)

**Goal.** Replace JSON with a Specy-style DSL that the editor validates against the `.domain`.

**Delivered.** In specy-skill: `src/metamodels/SYNTH-METAMODEL.md` (scenario, populations,
the six outcome kinds, dot-paths, givens, options, conflicts, traceability, what the
certificate proves), `src/grammars/synth.ebnf` with its semantic rules and codes, the
Langium language `specy-synth` in the existing package (one shared service set with
`specy-domain`; a scope provider that resolves every dot-path segment from the previous
one, a linker whose errors name what was expected and the closest candidate, a validator
mirroring the planner's refusals with the same `SYN-E…` codes, a cascade filter), the
`specy-synth parse | validate` CLI, `parseSynth` in the browser bundle, the language server
serving both languages, 18 tests, a tree-sitter grammar with highlights, README and
TREE-SITTER docs, `examples/ecommerce/v2/orders.synth`. In synthy: `.synth` input on the
CLI (domain inferred from `domain-source`), `printScenario`, `starter --format synth`,
`satisfies` on outcomes carried into the certificate, the app tab editing `.synth` text.
Decision: all Specy grammars live in specy-skill; synthy owns the engine and the printer.

**Left open.** Hover and go-to-definition work through Langium's defaults but have no
tests; a `.synth` opened outside a workspace that contains its `.domain` reports the
domain as not loaded instead of loading it on demand; multi-file domains (one `.synth`
against several `.domain` files) are not supported; percentages print only when exact.

**Scope (as planned).**
- `SYNTH-METAMODEL.md` in specy-skill: Scenario, Population (count | per), Given, Outcome
  kinds (curve, total, share, mix, rate, rollup), Options, dot-path references, `satisfies [REQ-…]`
  traceability on outcomes. Written like the other metamodels, with the EBNF paired section by section.
- `synth.ebnf` and a Langium grammar in specy-skill (same toolchain as `.domain`), a
  tree-sitter grammar for highlighting, and `specy-synth parse → JSON`. The JSON stays
  the interchange format synthy consumes, so the engine does not change.
- Cross-file soundness in the editor: a Langium scope provider loads the referenced
  `.domain` and resolves every dot-path, flags unknown members, type mismatches, machines
  and states. This is the "check the soundness of the domain element" requirement,
  surfaced at edit time rather than at generation time.
- Rewrite `examples/orders/orders.synth.json` as `orders.synth`; keep the JSON as the parsed fixture.
- Decide and document: where grammars live (recommendation: all Specy grammars in
  specy-skill; synthy owns only the engine).

**Done when.** The orders scenario is a `.synth` file that parses to the current JSON,
a bad path is red in the editor, and the metamodel doc is linked from the Specy README.

**Depends on.** M1 (construct coverage decides what the DSL must express).

---

## M3 — Specy app integration · done (2026-10-24, JSON scenarios)

**Goal.** Small generations and certificates without leaving the browser.

**Delivered.** `dist/bundle/synthy.js` (IIFE, 315 kB) and `.mjs` via esbuild; the
Langium `specy-domain` parser built for the browser (`npm run build:browser`, 600 kB,
output byte-identical to the CLI's JSON); `createBrowserEngine` exercised and fixed
(absolute URLs, same-origin worker without the blob shim, `onProgress`, `bundles` for
self-hosting); a **Synthetic data** tab in the Specy app (`ui/synth-view.js`,
`ui/synth.css`): scenarios per organization in localStorage, starter scenario derived
from the model, live check with conflicts/plan/warnings, Generate, table preview with
column roles, certificate split hard/advisory with SQL on expand, zip/CSV/certificate
downloads; `SYN-E020` cap at 50 000 rows pointing to the CLI; `hosting/build.sh`
ships the new files. Tests: `test/browser.test.ts` (Chromium, self-hosted DuckDB,
CSV bytes equal Node's) and `test/app.test.ts` (the tab end to end, jsDelivr answered
from node_modules). 43 tests green.

**Left for M2.** The editor experience: `.synth` text instead of JSON, dot-paths
validated against the `.domain` in the editor. Also worth doing: run the Langium parse
in a worker for the 200 kB models, and a CSP for the hosted Worker (noted in
`hosting/README.md`).

**Scope.**
- Browser build of synthy (esbuild, ESM, no Node imports in the core; DuckDB loaded
  lazily only when verifying). Host the worker and wasm under `ui/vendor` or use jsDelivr.
- Exercise and fix `createBrowserEngine`; add a Playwright test that generates and certifies in Chromium.
- App surfaces: scenario pane next to the `.domain`; live `check` showing conflicts and
  the plan summary while typing; Generate; table preview with column roles (identity, fk,
  state, clock); certificate view split hard / advisory; download CSV, JSON, zip.
- Caps for in-browser runs (rows, time) with a clear message pointing to the CLI beyond them.

**Done when.** A user opens a `.domain` in the app, writes a scenario, sees a passing
certificate and downloads the tables. Works with a JSON scenario after M1; with `.synth`
after M2.

**Depends on.** M1; M2 for the editor experience. Can start on JSON in parallel with M2.
**Risk.** duckdb-wasm size and cross-origin headers; mitigated by lazy load and a fallback
"generate only" mode.

---

## M4 — Scenario storage formats: JSON and YAML · done (2026-10-27)

**Delivered.** In specy-skill: `src/schemas/synth-scenario.schema.json` (JSON Schema 2020-12
written in the keyword subset draft-07 validators also read; `$id`
`https://specy.ai/schemas/synth-scenario/1.json`), a Storage formats section in
`SYNTH-METAMODEL.md` (clause-to-key table, rules of the document, YAML rules, editors, what
conversion does not keep) linked from the README, `specy-synth parse -f json|yaml` with
`$schema` on its output and canonical key order, 8 schema tests, package 1.3.0. In synthy
(0.4.0): `src/scenario/format.ts` (`detectFormat`, `readScenario`, `writeScenario`,
`canonicalScenario`), a loader that refuses unknown keys with the closest name and accepts
percentage strings (`SYN-E022`), the editor's option and range rules in the planner,
`SYN-W010`, `synthy convert`, every encoding usable alone on `check` and `generate`, YAML
models, `--json` failure documents, the schema shipped as `specy-synthy/schema`,
`examples/orders/orders.synth.yaml`, the app's import, convert and three-way download, 34 new
tests (113 in all) including the agreement corpus and two fast-check properties. The YAML
language server that VS Code's YAML extension runs (1.25, driven headless) validates the
example through its modeline and flags a typo in a key on its line.

**Deviations.** The schema is not served from the Specy app host: `app.specy.ai` sits behind
Cloudflare Access, so editors could not fetch it there. The `$id` names `specy.ai` instead,
and editors use the local copy (modeline, `json.schemas`, or `convert --schema <path>`)
until the file is published. To keep conversion lossless the document was narrowed to what
`.synth` can write (see CHANGELOG 0.4.0, Changed).

**Left open.** Publish the schema at `https://specy.ai/schemas/synth-scenario/1.json`; until
then a JSON file whose `$schema` is that URL makes VS Code report it cannot load the schema.
The Specy VS Code extension does not yet associate `*.synth.json` and `*.synth.yaml` with the
schema. VS Code itself was not opened; the editor check ran through the language server.
Entity-qualified dwell keys (`Order.draft->confirmed`), which the planner can read, are out of
the document until `.synth` can write them. A `.synth` string cannot hold a double quote, so
one in a JSON or YAML description becomes `'` when printed.

**Goal.** Make JSON and YAML first-class encodings of a scenario, equal to `.synth`:
documented in the metamodel, checked by a published JSON Schema, read and written by synthy
and the Specy app, and convertible in every direction without loss.

**Why now.** JSON exists today only as "what `specy-synth parse` emits": no schema, no
format version, a hand-rolled loader, and `synthy check x.synth.json` still needs the domain
argument. YAML does not exist. Programs, MCP clients and LLM skills (M6) write JSON or YAML
far more reliably than a DSL, and the certificate files (M9) will need the same `$schema`
and versioning conventions. Fixing the document before M5 means every new construct lands
in the three encodings at once instead of being retrofitted.

**Design.** One document model, three encodings. The document is synthy's `Scenario`
(`src/scenario/model.ts`), exactly the tree `specy-synth parse` emits; YAML is that same
tree, not a second language: no YAML-only or JSON-only construct, outcomes stay an array
discriminated by `kind`, dot-paths stay strings the engine resolves on its own index.
`.synth` remains the text people edit, with dot-path validation in the editor; JSON and
YAML are what programs store and exchange, with structural validation from the schema in
any editor that understands `$schema` (VS Code JSON, yaml-language-server modeline) and
semantic validation from `synthy check`. Conversion is lossless on the document model;
comments, layout and the `72%` spelling of an inexact fraction are not part of it.

**Scope (as planned).**

In specy-skill (owner of the definition):
- `src/schemas/synth-scenario.schema.json`: JSON Schema 2020-12, hand-written, descriptions
  taken from the metamodel, versioned `$id` (`…/synth-scenario/1.json`). It encodes what the
  loader checks: `count` xor `per`, `exactly` xor `min`/`max`, `kind`-discriminated `oneOf`,
  period keys (`2025`, `2025-01`, `2025-01-15`, `2025-W03`, `2025-Q1`), fractions as a number
  in `[0, 1]` or a percent string, durations, dwell keys `from->to`, `satisfies` id lists;
  `$schema` and `parser` allowed, unknown keys refused. Order checks (`horizon.from` before
  `horizon.to`) stay in the loader, where a schema cannot express them. The schema
  is the formal companion of the metamodel for the document, as the EBNF is for the text.
- `SYNTH-METAMODEL.md`: a **Storage formats** section: one document, three encodings; the
  clause-to-key table (`domain-source` → `domain`, `as-of` → `asOf`, `per Order 1..5` →
  `per`/`min`/`max`, `over n rows` → `counts`, `draft --> confirmed : 4h` → `dwell`
  `"draft->confirmed": "4h"`, `72%` → `0.72` or `"72%"`); the orders scenario in YAML; the
  `$schema` key and the yaml-language-server modeline; YAML rules (YAML 1.2 core schema, so
  `2025-01-01` and `yes` are strings; `true`/`false` share keys come back as the strings the
  schema expects; aliases accepted, anchors never written, custom tags refused, duplicate
  keys an error); what conversion cannot keep. Linked from the Specy README.
- `specy-synth parse -f json|yaml` (mirrors `specy-domain parse -f`), output carrying
  `$schema` and `parser`; build script smoke-tests `-f yaml`; a test validates the orders
  output against the schema (ajv as a devDependency) and a corpus of invalid documents fails it.
  `specy-synth validate` stays `.synth`-only: dot-path diagnostics with positions need the
  text; for JSON and YAML that job is `synthy check`.
- Serve the schema from the Specy app host under `/schemas/` so `$schema` resolves in
  editors; README folder tree and `CLAUDE.md` gain `src/schemas/`. Package 1.3.0.

In synthy (owner of readers, writers and the engine):
- `src/scenario/format.ts`: `detectFormat(text | fileName)` (`scenario` keyword → `.synth`,
  leading `{` → JSON, otherwise YAML; extensions `.synth`, `.synth.json`/`.json`,
  `.synth.yaml`/`.synth.yml`/`.yaml`/`.yml`), `readScenario(text, { format?, fileName? })`
  (YAML through the `yaml` package, the one specy-skill already uses, 1.2 core schema,
  duplicate keys refused, custom tags refused), `writeScenario(s, 'json' | 'yaml')` with one
  canonical key order (the metamodel's: `$schema`, `name`, `description`, `domain`,
  `requirementsSource`, `satisfies`, `seed`, `horizon`, `asOf`, `populations`, `outcomes`,
  `givens`, `options`), two-space indentation, block-style YAML, quoting only where the
  core schema would retype a value, no anchors. Writers emit `$schema` and never `parser`:
  `parser` is provenance and only `specy-synth` writes it.
- Loader: fractions accept `"72%"` strings wherever `.synth` accepts `72%` (share, mix,
  rate, `null-rate`) and normalise to numbers; `$schema` accepted and checked by its trailing
  `synth-scenario/<major>.json` (another major → `SYN-W010`); unknown top-level and
  outcome keys refused with their names (typo protection, same answer as the schema);
  `ScenarioFormatError` gets the code `SYN-E022` so `--json` reports carry it.
- CLI: `check|generate <scenario>` alone infers the model from `domain` for every encoding,
  not only `.synth`; `synthy convert <scenario> --to synth|json|yaml [--out FILE]` (`.synth`
  in through `specy-synth`, `.synth` out through `printScenario`); `starter --format
  synth|json|yaml`; `.domain.yaml` accepted next to `.domain.json` since the parser already
  emits it. The `generate` bundle's scenario copy stays JSON and gains `$schema`.
- Library and browser: export `readScenario`, `writeScenario`, `detectFormat`; publish the
  schema as `specy-synthy/schema` (`dist/schema/synth-scenario.schema.json`, copied from
  specy-skill by `sync:fixtures`, with a test asserting the copy equals the source when the
  sibling checkout exists). The browser bundle grows by the `yaml` package (about 100 kB).
- Specy app: pasted or imported text is detected (`.synth`, JSON, YAML) and converted to
  `.synth` on import so the editor keeps its red squiggles; **Import file** and **Download
  as `.synth` / `.json` / `.yaml`**; storage in localStorage stays `.synth` text.
- Tests: schema conformance of every fixture the loader accepts (orders JSON, the starter of
  all eleven domains, the print round-trip corpus); an **agreement test** running a corpus of
  valid and invalid documents through both the loader and the schema (the drift guard
  between the hand-rolled validator and the hand-written schema); round trips
  `.synth → json → yaml → json` deep-equal and `yaml → .synth → yaml` byte-equal on the
  canonical writer; a fast-check property `read(write(s)) = s` over random valid scenarios
  for both encodings; the YAML gotcha corpus above; CLI cases (`check orders.synth.yaml`
  alone, the six `convert` directions, `starter --format yaml`); an app test pasting YAML.
- Fixtures and docs: `examples/orders/orders.synth.yaml` regenerated by `sync:fixtures` from
  the `.synth`; README formats paragraph, command table and limits; `CHANGELOG.md`; synthy 0.4.0.

**Done when.** `synthy check examples/orders/orders.synth.yaml` passes with no domain
argument; the three encodings of the orders scenario convert into one another and every
one validates against the published schema; a `.synth.yaml` with a typo in a key is
underlined in VS Code through the schema modeline; the metamodel's Storage formats section
is linked from the Specy README.

**Depends on.** M2. **Risk.** YAML's implicit typing; contained by the 1.2 core schema, the
gotcha corpus and the schema's string patterns. The only moving part is the loader/schema
pair, which the agreement test pins.

---

## M5 — Semantic depth: the invertible subset · done (2026-10-27)

**Delivered.**
- **Preconditions.** Every precondition of a walked transition is read once and classified
  by what it reads (`src/engine/conditions.ts`), then made to hold:
  - paths that break a condition on the row's own walk are never walked;
  - fields generated after the walk are pinned on the rows that take the transition;
  - a child generated `per` a parent is walked against the parent's fixed history;
  - a row behind a plain reference is chosen among those that satisfy the condition.
- **Joint walks.** A child's paths and their interleavings with each parent path are
  enumerated at plan time (`coupling.ts`, `joint.ts`), and its instants are placed by a
  temporal network (`stn.ts`). A child mix is met exactly by a max flow, and an impossible
  one is `SYN-E017` at check time.
- **Reactions** follow their triggers within a latency, on the same row, the `per` parent or
  the `per` children, as transitions or as logged operations. Error and external events no
  walk emits are recorded as causes (`causality.ts`).
- **Temporal events** with a fixed offset are deadlines; recurring ones are logged on their
  cron schedule.
- **Logs** link commands and events through `caused_by`.
- **`synthy_rejections`** holds commands that must be refused, certified to break their
  condition (`rejections.ts`).
- **Invariants:**
  - row and state invariants are repaired;
  - `every` bodies are repaired per child;
  - `exists`, child aggregates, alert-level invariants and agreements are advisory SQL
    questions (`invariants.ts`, `repair.ts`, `invfacts.ts`).
- **Outcomes:** compound rate predicates, shares `given` another column, curves and rates on
  `per` populations keyed by the parent's clock, several time axes per entity, and the options
  `reaction-latency` and `rejections`. All of it is in `.synth`, JSON and YAML: Langium grammar,
  validator, scope and JSON model, schema, EBNF, tree-sitter highlights, specy-synth 1.4.0.
- **The invertible subset table** is in the README ([What synthy enforces](README.md#what-synthy-enforces))
  and summarized in `SYNTH-METAMODEL.md`.
- **Codes:** `SYN-E017`, `SYN-W011` and `SYN-W012` are new; `SYN-W001` and `SYN-W007` are
  narrowed.
- **Tests:** 147 in synthy, 34 new in four files; 30 in the Langium package.
- **Done-when met:**
  - the orders example passes with no `SYN-W007`, with the Payment walked against its Order;
  - every orders precondition holds and is certified;
  - rejected commands are generated and certified on six example domains;
  - the subset table is published.

**Deviations.**
- **Coupled walks run parent first:** a child adapts to its parent's fixed history, never the
  reverse. This keeps the solver local, as the risk note asked. A parent only walks paths a
  child can follow and keeps a few seconds between steps for the child's.
- **Commands from users:** a reaction's command may also come from a user, so a transition a
  reaction can issue is not forced to have a trigger. It gets one when the trigger is an event
  no walk emits, and a parent prefers paths a child can cause.
- **Reactions across plain references are reported**, not enforced.
- **Agreements are checked, not enforced:** they accept a window of inconsistency by
  definition.
- **The orders example now raises `SYN-W001`** for `productMustBeAvailable`, an invariant
  that reads a field OrderLine does not have; it was silently ignored before.

**Left open.**
- **External events** cannot be supplied as givens; they are synthesized as causes.
- **Temporal events:**
  - an offset computed from a field (`estimatedDriverArrivalTime + 5 min`) is reported;
  - a recurring event that would drive transitions on every row is reported.
- **Rejected commands:**
  - a precondition on a start transition gets none: no row exists yet to send it to;
  - commands carry no arguments in the history, so argument preconditions only shape the
    rejected commands.
- **Rates and shares:**
  - a rate's predicate reads one entity;
  - a share's `given` is a column of its own row.
- **Editor gap:** the editor does not know which fields a walk sets, so a second time axis on
  such a field is refused by the generator only (`SYN-E006`).
- **Performance:** generation of the 100 000-order benchmark went from 5.6 s to 7.6 s, with
  9% more rows.


**Goal.** Enforce more of what the `.domain` says, and document exactly what is enforced,
checked, or ignored.

**Scope (as planned).**
- Cross-entity coupling between walks. When a transition precondition reads another
  entity's state (`Payment.status = captured` before `confirmed`), walk parent and child
  jointly: the child's path must reach the required state before the parent's instant.
  Scope to parent–child pairs first; arbitrary graphs later.
- Reactions as causal chains: an event in A `triggered-by` → command in B at t + dwell,
  including external events declared as givens.
- Temporal events: `offset` after a reference event and `schedule` cron become timed transitions.
- Negative fixtures: for every `precondition … rejects`, emit commands that must fail with
  the declared error event, in a `synthy_rejections` table with facts. Misata has nothing like this.
- Quantified invariants (`every x in lines { … }`) enforced per child; `exists` checked.
- Per-entity curves on `per` populations through the parent clock; several time axes per entity.
- Rates with compound predicates; shares conditioned on another column.
- `agreement` predicates across aggregates translated to SQL and checked.
- Publish the **invertible subset table**: for every metamodel construct, enforced /
  checked / reported. Honest coverage is a feature.

**Done when.** The orders example passes with no SYN-W007 warning, rejection fixtures are
generated and certified, and the subset table is in the docs.

**Depends on.** M1. **Risk.** Joint walks are the first genuine constraint-solving step;
keep the solver local (pair-wise) and refuse combinatorial cases with a conflict.

---

## M6 — Skills and agent surface · done (2026-10-27)

**Delivered.**
- **`specy:synth-design`** (specy-skill): from a `.domain` and prose, it writes a `.synth` and runs
  `check` until sound. It never writes rows.
  - It carries an inventory method, a phrasebook (prose → construct), a typical-fix table per code,
    and a worked example.
  - Its examples and phrasebook snippets are checked against the orders model.
  - Runtime files: the synth grammar, the synth and domain metamodels, the scenario schema, and the
    orders pair.
- **`specy:domain-build-fixtures`** (specy-skill): it puts certified data where a stack's tests read
  it, runs the certificate in the project's own runner, and writes loaders, tests that the code
  refuses the refused commands, and a `fixtures.report`.
  - Four heuristics: dbt, Java/Spring, TypeScript/NestJS, Clojure.
  - Each certificate harness (dbt singular tests, JUnit 5 + DuckDB JDBC, vitest +
    `@duckdb/node-api`, clojure.test + DuckDB JDBC) was run against synthy's exports.
- **`synthy mcp`**: a Model Context Protocol server on stdio, written without an SDK and tested with
  the official client.
  - Tools: `check`, `generate`, `certify`, `explain_conflict`, `starter`, `convert`, `trace`,
    `export`.
  - Resources: the scenario schema and the code catalogue.
- **`synthy explain`** and a code catalogue (`src/check/codes.ts`). Every code has a rule, causes,
  remedies and a before/after that a test runs against the orders model. The language server now
  codes unresolved names (E001, E005, E006, E007, E008, E009).
- **`synthy export --to files|dbt|edn`** re-certifies, refuses uncertified data, and removes what an
  earlier export left. Every output folder also gets `load.sql`.
- **Traceability.**
  - Domain `satisfies` ids (operations, precondition clauses, invariants, reactions, temporal
    events) flow onto the questions, beside the outcomes' ids.
  - `traceability.json` and `synthy trace` give requirement → declarations → fixture files →
    questions → verdicts, with titles, uncovered and unknown ids from `requirements-source`.
- **Engine fixes found by the acceptance run.**
  - A curve's declared row counts are certified.
  - Rejected commands are sent only where they test their precondition (`in_source_state`).
  - `count()` of a single value.
  - Manifest columns carry `role`, `path`, `target`, `nullable`.
- **Tests:** 202 in synthy, 55 of them new; 30 in the Langium package.
- **Done-when met, by fresh agents working from the skills alone.**
  - "Give me a bad quarter for this domain" on the orders model gave `bad-quarter.synth`. It was
    sound on the first check, and its data certified (now 114/114 hard, 3/4 advisory). It ships as
    `examples/orders/bad-quarter.synth`.
  - `domain-build-code` generated a TypeScript project from the same model.
  - `domain-build-fixtures` put the data into that project: the certificate as 114 vitest tests,
    loaders through the code's own rehydration, row validity, refused commands, history replay.
  - `npm test` passes. Code-versus-model disagreements are marked, not hidden, and
    `npm run fixtures:regen` reproduces the fixtures.

**Deviations.**
- **The MCP server has no SDK:** the protocol surface it uses is small, and a runtime dependency
  would have weighed on every CLI install. Conformance is checked with the official client, a dev
  dependency.
- **Fixture placement is the skill's job; encodings are synthy's.** `export` writes formats (`files`,
  `edn`, `dbt`), not stacks, and the skill chooses the folder. This keeps the "LLMs never write rows"
  rule mechanical.
- **Part of M9 came early:** the dbt seeds and tests, and `load.sql`.
- **The certificate harnesses need DuckDB, not synthy**, so a project's test run does not depend on
  the generator. `specy-synthy/node` `verifyDirectory` remains for projects that prefer it.
- **The plugin does not register the MCP server:** synthy is not on npm yet, and a server that cannot
  start would fail every plugin user's session.

**Left open.**
- **Publishing:** `npm publish` (it also makes `npx -y specy-synthy mcp` work), registering the MCP
  server in the `specy` plugin, and serving the scenario schema at its `$id`.
- **Plausibility** gaps found by the acceptance run moved to M7:
  - referenced rows created after the rows that reference them;
  - reaction-forced steps squeezed before as-of.
- **Model gaps** the acceptance run found in the orders example (specy-skill):
  - `PaymentFailed` is never emitted;
  - "Process payment for an order" drives both `[*] → pending` and `pending → captured`, so the
    generated code skips `pending` and cannot fail a payment;
  - `productMustBeAvailable` reads a product the order line only names by id (`SYN-W001`), so lines
    reference unavailable products.
- **Rejected commands carry no arguments** beyond those that break an argument condition.
- **The dbt tests are DuckDB SQL**; another warehouse needs a DuckDB target for them.

**Goal.** Make synthy usable by saying what you want.

**Scope (as planned).**
- `specy:synth-design`: from prose plus a `.domain`, write a `.synth`; run `check` in a
  loop until sound; never emit rows. The LLM supplies vocabulary and scenario shape only.
- `specy:domain-build-fixtures`: generate, certify, and write fixtures where the target
  stack expects them: dbt seeds, Spring test resources, NestJS fixtures, Clojure test
  data; wire the certificate into the project's test run. Pairs with `domain-build-code`.
- MCP server exposing `check`, `generate`, `certify`, `explain-conflict`.
- Traceability: outcomes with `satisfies [REQ-…]` produce a requirement → fixture → question map.

**Done when.** "Give me a bad quarter for this domain" produces a `.synth`, a certified
dataset and fixtures a generated project's tests consume.

**Depends on.** M2 (the skill writes `.synth`), M4 (the MCP server and the skill exchange
scenarios as JSON or YAML with the published schema), M3 optional.

---

## M7 — Givens, vocabulary, realism within bounds · done (2026-10-28)

**Delivered.**
- **Givens read against the model** (`src/engine/givens.ts`).
  - A given is read against the table the entity would have. Columns are mapped in the given's
    block (`price.amount from "price_eur"`), or matched by path or column name, or read from nested
    JSON.
  - Every cell is coerced and checked like a generated value; a problem is `SYN-E023` with the
    file and line. An unread file column is `SYN-W014`.
- **Give and generate.** Given rows go through the generator with what they supply fixed:
  identities, clocks, defaults, references and outcomes fill the rest. An outcome on a supplied
  column is `SYN-E014`. A hard question asks that every supplied value arrived unchanged.
- **Enum instances and read-only entities.**
  - `enum X of ValueType` instances are given (matched by the code field) or derived one per member;
    a field of that type holds one of them.
  - Read-only entities are ordinary givens, usually with generated identities.
- **Vocabulary packs as data files** (`src/vocab/packs`): `intl` (default), `en-US`, `en-GB`,
  `fr-FR`, `de-DE`, `es-ES`, `it-IT`, `nl-NL`, and pack files that extend one.
  - A row's name, email, address, postcode and phone come from one person in one place.
  - Each text value forks its stream, so a pack swap changes text columns only. The anchoring test
    flips packs and compares every other column.
- **Word lists** for single text fields (`Product.name words "vocab/wines.txt"`), checked against
  the field (`SYN-E024`). The skill's vocabulary step writes them, never rows.
- **Distribution hints**: `uniform`, `lognormal median sigma` and `zipf` on numbers, enums,
  word-listed text and references.
  - On a summed column the hint shapes the exact split.
  - `SYN-E025` refuses a shape that does not fit; `SYN-W013` reports one an outcome overrides.
- **Plausibility, fixed and reported.**
  - References follow creation order (`src/engine/precedence.ts`): a referenced row exists first,
    a free clock moves back or forward when none does, and a back-pointing optional reference picks
    a follow-up.
  - Constrained walks avoid endings with an effect in flight at as-of.
  - The certificate's third tier, `plausibility`, holds checks with a tolerance that never gate,
    in the CLI, MCP, dbt (warn), EDN and the app.
- **Language** (specy-synth 1.5.0): grammar, EBNF, tree-sitter, JSON Schema, metamodel sections,
  editor validation with the planner's codes, printer and canonical writers.
- **Done-when met**, as a test (`test/givens.test.ts`, "done when"):
  - `examples/orders/catalogue.synth` runs the 42 products of `catalogue.csv` through unchanged,
    with French customers, best sellers and regulars;
  - flipping `locale fr` to `de` changes no numeric, date, enum, boolean or id column;
  - both datasets certify.
- **`since`** on count populations: customers who existed before the period.
- **Acceptance run** with a fresh agent and the skill alone:
  - a French wine shop's own catalogue export (French headers and yes/no values, columns the
    model lacks) became a certified Q3 dataset, all plausibility checks passing and the file
    unchanged;
  - its findings were fixed: localized yes/no, column-wide problems reported once, remedies,
    declared defaults on given rows, file-order popularity, `SYN-W013` on computed columns, future
    dates near as-of, quieter `SYN-W003`, and the skill's wording on scale and computed columns.
- 244 synthy tests (42 new), 35 in the Langium package.

**Deviations.**
- **Plausibility is a certificate tier, not a separate report.** The questions run in the same SQL
  harnesses as the others, with a tolerance, so dbt and the skills' harnesses carry them without
  new code.
- **References were fixed in the generator, not only reported.** The plausibility section counts
  what remains: pairs of rows that both walk a lifecycle.
- **Enum instances are not emitted as a table;** they flow into the columns of their value type.
- **The default pack changed the text of every dataset:** forking streams for text was the price
  of the anchoring property.

**Left open.**
- Values the model does not link stay independent: an order line's price against its product's,
  an order's shipping address against its customer's.
- Given rows of an entity with a state machine are not walked: no history, no logs.
- A given entity with a uuid identity loses the file's own key unless the model has a field for it.
- References between two walked entities can still be out of order. Fixing that needs joint
  placement of the two walks.
- The benchmark moved from 7.4 s to 8.4 s for 1.92 M rows: per-row personas and reference ordering.

**Goal.** Better-looking data without compromising conformance.

**Scope (as planned).**
- Givens: CSV/JSON loaders with coercion and validation against the domain; `enum X of
  ValueType` instances and read-only entities as givens; a give-and-generate mix (some
  columns supplied, the rest generated).
- Locale vocabulary packs as data files (names, cities, streets, phone shapes), selectable
  per scenario; swapping a pack changes only vocabulary columns (anchoring test).
- Optional distribution hints per field (`lognormal`, `uniform`, `zipf`) as advisory shape,
  never overriding an exact outcome.
- Optional LLM vocabulary step in the skill: generate word lists, never rows.
- Plausibility the M6 acceptance run found missing:
  - a row reached through a plain reference exists before the row that references it (customers
    created before their orders), as `per` children already follow their parent;
  - steps a reaction forces near as-of are not squeezed into its last seconds;
  - an advisory "plausibility" section of the report for what the certificate does not cover.

**Done when.** A real product catalogue flows through unchanged, the locale pack flips
without touching numeric columns, and the certificate still passes.

**Depends on.** M1.

---

## M8 — Typed values: generators bound to value types · done (2026-10-28)

**Delivered.**
- **Nineteen kinds** (`src/kinds`), each a generator and a validity test: `email`, `phone`, `url`,
  `slug`, `postcode`, `iban`, `bic`, `siren`, `siret`, `vat`, `isbn`, `ean`, `card`, `color`, `ip`,
  `plate`, `percentage`, `money`, and `text` for none.
  - They are dependency-free and draw from the value's forked stream and the row's persona: the
    IBAN, BIC, VAT number and plate are the row's country's, and the SIREN, SIRET and French VAT
    number of a row agree.
  - IBANs carry their national checks (FR, ES, IT, BE).
  - Values stay harmless: fiction phone ranges, example domains, RFC 5737 IPs, test card ranges.
- **A reverse-regex generator** (`src/kinds/regex.ts`) for the subset RE2 reads as JavaScript does.
  It budgets `minLength`/`maxLength` across the pattern and checks every value with the JavaScript
  RegExp, so it can fail but never mismatch. What it refuses (lookaround, backreferences, `\b`,
  `\p{…}`, POSIX classes) is `SYN-W016`.
- **Binding**, with nothing added to the domain language:
  - a vocabulary binding comes first (`AccountNumber as iban`, `Customer.contact as phone`; JSON
    `vocabulary.bindings`);
  - then the name of the field's value type, of the field, or of the field holding its value type;
  - then the pattern, then today's heuristics.
  `SYN-E024` refuses what cannot apply. `SYN-W017` reports a name ruled out by the field's
  constraints.
- **Certificate**: hard questions for every `pattern`, `minLength` and `maxLength`, and a
  check-digit question per typed column (IBAN mod-97 folded nine digits at a time, Luhn, GS1, seven
  VAT rules). The SQL has no lambdas, and a test makes it agree with the JavaScript checks value by
  value.
- **Givens**: a typed cell goes through the kind's test (`SYN-E023`, with `as text` in the remedy).
- **Faker, offline**: `synthy vocab pack --faker <locale>` and `synthy vocab words --faker
  <module.method>` compile files a scenario names; `@faker-js/faker` is an optional peer
  dependency.
- **Language** (specy-synth 1.6.0): grammar, EBNF, tree-sitter, JSON Schema enum, editor validation
  and completion, a Typed values section of the metamodel, phrasebook entries in `synth-design`.
- **Done-when met**, as tests (`test/typed.test.ts`, "typed values, done when"):
  - `BankAccount.iban : Iban` with `pattern("^FR\\d{2}[A-Z0-9]{23}$")` holds IBANs that pass mod-97
    in DuckDB, with no binding, under the `intl` pack;
  - `Swift as iban` overrides a type named like a BIC;
  - every pattern of the orders example (and of the test domain) has a hard question that passes;
  - flipping `fr` to `de` changes text columns only.
- The three orders examples generate byte-identical tables, and the benchmark is unchanged
  (16.3 s against 16.2 s on the same machine). 306 synthy tests (62 new), 47 in the Langium
  package.

**Deviations.**
- **The pattern constrains the kind instead of preceding it.** Taken literally, "binding, then
  pattern, then name" cannot meet the done-when: a reverse regex for `^FR\d{2}[A-Z0-9]{23}$`
  makes IBANs that fail mod-97. A name's kind therefore comes before the pattern, but only when 32
  fixed samples show its values can satisfy the pattern and lengths. Each value is drawn again until
  it matches, and the pattern's generator is the fallback.
- **Kind names are single identifiers**: `postcode` and `card` rather than `postal-code` and
  `card-number`, which `.synth` would have to quote. `text` was added to turn inference off.
- **Faker compiles files a scenario names, not built-in packs.** The curated packs keep their
  coherent places (a city with its postcode shape and region) and fiction phone ranges, the browser
  bundle stays small, and no existing dataset changes. A compiled pack extends the built-in pack of
  its language and says that its phones are not fiction ranges. The CLI command replaces the
  planned dev script, so users compile the locales they need.
- **Patterns outside the subset get no SQL question** rather than one DuckDB might read differently;
  `SYN-W016` says so.

**Left open.**
- A kind does not reach the elements of a `list<string>`.
- `phone` and `postcode` check a shape, not a numbering plan. `vat` checks seven countries and
  others' shape only. Given IBANs are checked for mod-97 and length, not for their national digits.
- A country a kind has no format for gives German values (en-US IBANs).
- A Specy standard library of value types (`std.Iban`) remains the domain language's decision.

**Goal.** A value type of the domain model (`EmailAddress`, `PhoneNumber`, `Iban`, `Siret`,
`Money`, `Percentage`, `Slug`…) yields valid instances of that concept, not strings that look
like one; and the certificate verifies what the model declares about them. Faker does this
with typed generators (`finance.iban()`); synthy's unit of typing is the value type, which
is the domain's own name for the concept and already carries its constraints and invariants.

**Why now.** `genString` reads the field's name and treats `pattern(...)` as a hint: an `@`
means an email, a digit class means `#####`, anything else a filler word. A generated value
is never checked against its pattern, and the certificate has a question for `bounds` only,
none for `pattern`, `minLength` or `maxLength`. So `value Iban { value : string
pattern("^FR\\d{2}[A-Z0-9]{23}$") }` yields `48213` in silence. Given rows are checked
against the pattern (SYN-E023), generated rows are not: the two halves disagree.

**Scope (as planned).**
- **A registry of typed generators**, dependency-free, deterministic from the row's forked
  stream, each a pair `generate(stream, locale, persona, constraints)` / `validate(value)`:
  `email`, `phone`, `url`, `slug`, `postal-code`, `iban` (mod-97, country from the pack),
  `bic`, `siren`, `siret` (Luhn), `vat` (per-country shape and check), `isbn`, `ean`,
  `card-number` (Luhn, test prefixes only), `percentage`, `money` (amount and the pack's
  currency), `color`, `ip`, `plate` (per locale). Persona-coherent: the email is the row's
  person, the IBAN country is the pack's country, the phone follows the pack's shapes.
- **Binding to the model**, by precedence:
  1. an explicit binding in the scenario's vocabulary block, `Iban as iban` or
     `Customer.contact as phone`: a value type or a field path realised by a named kind; the
     editor and SYN-E024 refuse an unknown kind, or one whose output cannot satisfy the
     field's constraints;
  2. the value type's `pattern(...)` (or a `matches` invariant): a reverse-regex generator
     producing strings that match (literals, classes, `\d \w \s`, quantifiers, groups,
     alternation, anchors); unsupported syntax is a warning and a fallback, never a silent
     mismatch;
  3. the value type's name and its field's name as the default (`EmailAddress`, `PhoneNumber`,
     `Iban`, `Siret`, `Url`, `Slug`, `Percentage`, `Money`): today's field-name heuristics
     lifted to the type level, where the domain actually names the concept.
  The `.domain` stays free of generation concerns; no annotation is added to the domain
  language. The alternative, a Specy standard library of value types (`std.Iban`) that the
  binding would reference by type, is a domain-language decision and is left to its author.
- **Certificate.** Hard questions for `pattern`, `minLength` and `maxLength` on every string
  column (DuckDB `regexp_matches`, `length`), and, for kinds whose check is expressible in
  SQL (Luhn, mod-97 by 9-digit chunks, EAN), a hard question "every X has a valid check
  digit". These questions exist before M9 freezes the certificate schema.
- **Givens.** A given cell of a bound value type goes through the same `validate`, so an
  invalid IBAN in a file is SYN-E023 with a remedy, and files and generated rows meet one
  definition.
- **Vocabulary from Faker, offline.** A devDependency script compiles `@faker-js/faker` locale
  data into pack files (real-sized lists, more locales), and `synthy vocab words --faker
  <method> --locale fr -n 200` writes word lists. Faker never runs at generation time: its
  locale data changes between releases (fixtures in git would drift), it is seeded as a whole
  (per-value anchoring would need a reseed per value), and it is heavy in the browser bundle.
  Its identifier algorithms are not reused either: synthy's must also run inside the
  certificate's SQL.
- **Editor and docs.** `as <kind>` in the vocabulary block of `.synth` and in the two other
  encodings; the schema's enum of kinds; a "Typed values" section of the metamodel with the
  kinds table and the precedence; skill phrasebook entries ("French IBANs", "valid SIRET
  numbers"); the new codes.

**Done when.** A `BankAccount.iban : Iban` column holds IBANs that pass mod-97 in DuckDB with
no binding in the scenario (name and pattern suffice); an explicit `as iban` overrides a
mis-named type; every `pattern` of the orders example has a hard question that passes; a
pack swap still changes text columns only.

**Depends on.** M7 (packs, personas, forked streams). M9 freezes the certificate schema after it.

---

## M9 — The certificate as an asset · done (2026-11-03)

**Delivered.**
- **Output format 1**, frozen: `schema/synthy-manifest`, `synthy-questions` and `synthy-certificate`
  (JSON Schema 2020-12, `$id` `https://specy.ai/schemas/<name>/1.json`).
  - manifest.json and certificate.json name theirs in `$schema`, and the manifest's versions the folder.
  - Later versions add members only. synthy reads format 0 and refuses a later major.
  - A test keeps the schema's question kinds equal to the generator's (`FACT_KINDS`).
- **Digests:**
  - the certificate's `files` holds the SHA-256 of every table file and of questions.json, as `generate`,
    `verify` and `export` wrote or read them;
  - the manifest's `inputs` holds the SHA-256 of the files the data was made from (model, scenario,
    givens, pack, word lists), by path from the scenario;
  - the SHA-256 is dependency-free, so the browser's zip carries the same digests.
- **`verify.py`**, in every folder and zip: Python's standard library and `duckdb`, no synthy.
  - It checks the digests, loads CSV, JSON or Parquet with the manifest's types, asks every question
    and compares by the certificate's rule.
  - DuckDB's file access is off while it asks.
  - On the orders example, DuckDB 2.0 for Python agrees with DuckDB-wasm 1.5 on all 131 questions.
  - A changed status fails the digest and three hard questions.
- **Export targets:**
  - `parquet`, through DuckDB, re-verified by `synthy verify` and `verify.py`;
  - `postgres`: `postgres.sql` with the CSVs, loaded into PostgreSQL 17 with the certified counts and
    sums;
  - `evalpack` (below).
  - Every exported folder but the dbt project carries `verify.py`.
- **Evalpack.**
  - Each question gets `ask`, its plain form, with its own SQL and answer where the certificate's
    differ (sums as amounts).
  - The export keeps the hard questions whose plain answer DuckDB confirms.
  - questions.jsonl (for the agent) is kept apart from gold.jsonl (for the scorer).
  - schema.sql describes the entity tables, with no row counts.
  - `run.py` scores `--predictions`, an `--agent` command, or `--gold`, with the agent's SQL kept off
    the file system.
- **Advisory report.** `report.md` and `report.json` come from the DuckDB session that certified.
  - They hold null rates, exact distinct counts, ranges and quartiles, means, true shares, and the
    coverage of enum members and states.
  - The manifest's columns now list the `values` the model allows.
- **Done when:**
  - the orders certificate re-verifies from Python 3.12 with only `duckdb` installed;
  - an evalpack from the orders example (69 questions: 25 aggregate, 44 integrity) ran against an
    unrelated SQL agent, Claude Haiku, shown only the questions and the schema. It scored 69/69,
    scored by `run.py` with DuckDB.
- Generated tables are byte-identical to 0.8.0 on the three orders examples, and the benchmark is
  unchanged (16.6 s against 16.6 s). 328 synthy tests (20 new); CI installs Python and `duckdb`.

**Deviations.**
- **No `.duckdb` file.** DuckDB-wasm 1.5.4 in Node does not persist a database it writes: an attached
  file, or one opened as the main database, keeps its empty header whatever `CHECKPOINT` says, and the
  rows stay in the WAL. A native DuckDB for one target was not worth a dependency, so the target was
  dropped. `--to parquet` then `duckdb synthy.duckdb < load.sql` makes one.
- **questions.json stays a bare array** rather than an object carrying `$schema`. The fixture tests
  domain-build-fixtures generates (Java, TypeScript, Clojure) read it as an array, so the manifest
  versions it.
- **"SQL inserts" are `postgres.sql`.** It is plain PostgreSQL (UUID, JSONB, NUMERIC, TIMESTAMP),
  and most of it loads elsewhere. The CSVs travel with it, so the certificate is re-verified there.
- **The evalpack leaves out free-form questions** (logs, preconditions, reactions, invariants as SQL):
  there is no plain way to ask them. It keeps the integrity questions, marked as such.
- **The report is node-side**, written by `generate` and `verify`; the browser's zip has none.
- **Fixed on the way:** a required member of an optional value was declared not nullable. Loading
  `postgres.sql` into PostgreSQL found it.

**Left open.**
- Publishing the schemas at their `$id`s, and signing the certificate. Today its digests tie the
  answers to the files, not the certificate to its author.
- The evalpack is easy:
  - its questions name columns almost as the schema does;
  - its integrity answers are 0, which a wrong query can hit;
  - harder phrasings (domain words, joins asked in business terms) and questions with non-zero integrity
    answers (an uncertified variant of the data) would make it discriminate.
- `postgres.sql` declares no foreign keys, and the questions are not translated to PostgreSQL.
- The report surfaces what the model does not tie together. On the orders example, `failureReason` is
  filled on 81 % of payments while 4.8 % failed.

**Scope (as planned).**
- Versioned JSON schema for `manifest.json`, `questions.json`, `certificate.json`; digests
  of inputs; a tiny standalone `verify.py` needing only duckdb, so an auditor needs no synthy.
- Output targets through DuckDB: Parquet, a `.duckdb` file, SQL inserts; dbt seed export;
  Postgres load script.
- Evalpack export: natural-language question + gold SQL + answer per fact, for text-to-SQL
  and data-agent evaluation, shipping only questions that verified.
- Advisory report: distribution summaries, null rates, coverage of enum members and states,
  so a reader can judge plausibility separately from conformance.

**Done when.** A certificate re-verifies from Python with only duckdb installed, and an
evalpack from the orders example runs against an unrelated SQL agent.

**Depends on.** M1; M4 for the `$schema` and versioning conventions the certificate files
reuse; M5 for richer questions; M8 for the pattern and check-digit questions the frozen
schema must carry.

---

## M10 — Generators from the model · done (2026-11-03)

**Delivered.**
- **The spec** (`src/codegen/spec.ts`): each value type and entity as one individual's generator needs
  it, read off the plan a scenario (or the starter one) gives: fields and nested values, owned collections
  with their cardinality, references as ids, bounds, lengths, patterns, `unique`, the kind of each text
  field (the planner's inference and bindings), the hint of each number, enum and state weights from the
  mixes and shares, the derivations inside the element (invariants `x = expr`, and the scenario's rollups
  over an owned collection) and the row invariants over its own fields. What reaches another row, reads a
  field a collection's element has not, or calls what the target cannot compute is a note on the element.
- **The fast-check emitter** (`src/codegen/fastcheck.ts`, `runtime-fc.ts`, `tsexpr.ts`): a type, an
  `arb<Name>()` and a `check<Name>()` per element; one persona per individual, passed down to value types;
  derivations as a `map`, rejection-level invariants as a `filter`, both in the check; alert-level ones
  reported as `alert: …`; the runtime imported as a namespace, so an element named `Slug` or `Iban` never
  shadows the kind it is made with; `fc.record` with ordinary prototypes; a kinds runtime holding only the
  kinds the model uses, each a generator and a validator written in fast-check's idiom and aligned on
  synthy's own validators (the seven VAT checks included).
- **`synthy codegen`** and the MCP `codegen` tool; `codegen` and `buildSpec` in the library.
- **Done when:**
  - the orders module type-checks with `strict` and `noUnusedLocals` against fast-check alone;
  - 1 000 draws of each of its eight arbitraries pass the emitted checks and synthy's validators;
  - `arbOrder` yields totals that are the sum of the lines' totals, and lines whose total is price ×
    quantity;
  - its property test passes under vitest in a project with fast-check and vitest installed and nothing
    else (8 tests, 1 000 draws each).
- The emitted kinds agree with synthy's in both directions over the eight packs; the eleven example
  domains emit modules whose every arbitrary draws. 352 tests (24 new) across 29 files.

**Deviations.**
- **One target.** fast-check is delivered; jqwik and test.check are not. The spec is language-neutral and
  the emitter is some 500 lines, so each is a day's work when a Java or Clojure project asks; writing them
  blind, with no project to run them in, would have produced code nobody had executed.
- **Alert-level invariants are reported, not filtered.** The model lets the data break them, and a filter
  on a derived sum (`totalAmount <= 10000` over lines of `price × quantity`) can starve the draw.
- **Owned collections are capped** at five items, or the declared maximum when lower.
- **`unique` is not carried**: it is a property of a population, not of one individual.
- **Default ranges are small** when the model gives none (an amount up to 1 000, an integer up to 100):
  an individual should look plausible, and `generate` is the place for wide populations.

**Left open.**
- jqwik and test.check emitters from the same spec.
- Coherence across individuals is the test's: `{ persona }` and `{ <ref>Id }` make several agree; nothing
  draws a customer and her orders together.
- A lifecycle is not walked: the state follows the mix, the instants are independent dates.
- Patterns go through fast-check's `stringMatching`, whose subset is not RE2's; a pattern it refuses
  fails when the arbitrary is built, and the emitted property test names it.
- The spec's per-field decisions come from the plan, so a scenario that cannot be planned (a conflict)
  falls back to names only, with a note.

**Scope (as planned).**

**Goal.** Emit, from a `.domain` and optionally a `.synth`, source code that generates individuals
of each value type and entity in a project's own test suite: a property-based *arbitrary* per
element that carries the element's shape, its constraints, its typed kinds and the marginal
distributions the scenario declares. Synthy stays the generator of populations; the emitted code
is the generator of one valid individual, where a unit test or a property test needs one.

**Why now.** Projects that take synthy's fixtures still hand-write factories and arbitraries for
their unit tests, and those drift from the model: a `Money` factory that forgets `min(0)`, an
email that no longer matches the pattern, an IBAN that is a string of the right length. Everything
such a factory needs is already decided in the planner (`columnsFor`, `TypedFields`, the realism
hints, the kinds and their validators); it is only not written out.

**Scope.**
- **A language-neutral spec** of each element (`src/codegen/spec.ts`): fields and their types,
  nested value types, collections and their cardinality, references, enum members with weights (a
  scenario's mix) and the machine's states likewise, constraints (`min`/`max`, lengths, `pattern`,
  `unique`), the kind each text field is made with, the distribution hint of each numeric field
  (`uniform`, `lognormal`, `zipf`), the derivations held inside the element (`total = price ×
  quantity`, an aggregate's `total = sum(lines.total)`) and the row invariants over its own fields.
  What cannot be carried (a precondition on another row, an exact population mix, a lifecycle
  walked against a parent) is named in the emitted code, not silently dropped.
- **Targets**, one emitter each from the spec:
  - `fast-check` (TypeScript): `arbitraries.ts` with one `Arbitrary<T>` and one type per element, a
    `kinds.ts` runtime holding the kinds the model uses (generator and validator, fast-check idiom,
    no dependency on synthy), and a property test per element that re-checks 1 000 draws against
    the constraints and validators;
  - `jqwik` (Java) and `test.check` (Clojure), the other two stacks `domain-build-code` emits, from
    the same spec.
- **`synthy codegen <domain> [<scenario>] --to fast-check|jqwik|test.check --dest DIR`**, and an
  MCP tool. With a scenario, the enum and state weights, the distribution hints and the bindings
  come from it; without one, members are equally likely and kinds come from names.
- **Agreement with synthy:** a test draws from every emitted arbitrary of every example domain and
  runs synthy's own validators (the kinds' `problem`, the patterns, the bounds, the enum members)
  over the draws; and the emitted validators accept what synthy generates.

**Done when.** `synthy codegen examples/orders/orders.domain examples/orders/orders.synth --to
fast-check` emits code that type-checks with only `fast-check` installed; 1 000 draws of each of its
arbitraries pass synthy's validators; `arbOrder` yields orders whose `totalAmount` is the sum of
their lines' totals and whose lines' totals are `price × quantity`; and the emitted property test
passes under vitest in a project that has never installed synthy.

**Depends on.** M8 for the kinds and the per-field typing; M7 for the distribution hints; M9 is
independent (the emitted code carries no certificate, by design: it generates individuals, not
populations with an answer key).

---

## M11 — Conditional realism and grammars · done (2026-11-05)

**Goal.** Draw a row attribute by attribute: the value of one field decides how the next is drawn,
as the adjacency rules of a tile-based procedural generator (Wave Function Collapse, MarkovJunior)
decide a cell from its neighbours, but over the attributes of a row, in a static order, soft, and
certified. Compose text from a grammar written once as data (Tracery), so a language model supplies
vocabulary and shape at design time and never a row.

**Delivered.**
- **Conditional rules** (specy-synth 1.8.0, synthy 0.11.0): `Field when Other = value <shape>` in
  the `distributions` block, in `.synth`, JSON (`when: { field, value }`) and YAML. A rule holds on
  the rows its condition selects, the rule without `when` on the others: a field's rules are its
  conditional distribution. The condition reads one enum, boolean, whole-number or text field of
  the row itself or of its `per` parent (`Payment.method when Order.status = cancelled`), stored on
  that table: not a reference, not through one, not a derived column, not a field inside the value
  the rule decides (SYN-E025, the editor and the planner alike).
- **The `among` shape**: fixed values, uniform (`among [ GBP ]`) or weighted (`among [ CHF: 80%,
  EUR: 20% ]`), on enums, booleans, numbers and text; checked against members, bounds, lengths,
  patterns and the sum of the weights (SYN-E025); never on a reference or a summed column.
- **A static field order**: the planner sorts each entity's top-level fields once, from the scenario
  alone (Kahn, declaration order as the tie-break), so the conditioning field is drawn before the
  conditioned one and every column stays anchored; a cycle is SYN-E026. `test/rules.test.ts` shows a
  rule changing the column it names and nothing else.
- **The model wins**: a walked precondition that pins the field, or a rejection-level invariant the
  repair pass makes hold (`bankTransferMinimum` turns a few small bank transfers into cards), keeps
  its value; the generator counts those rows and the certificate's question allows them, saying so.
- **Grammars** (`vocabulary { Book.title grammar "titles.json" by Book.genre }`): Tracery-style
  rules (`#symbol#`, modifiers `capitalize`, `capitalizeAll`, `lower`, `upper`, `a`, `s`), the row's
  persona and the pack's words as built-in symbols, `origin` or the symbol the `by` value names;
  compiled at check (undefined symbols, unknown modifiers, no start: SYN-E024), expanded from the
  value's forked stream; read next to the scenario by the CLI and the MCP server, recorded in the
  manifest's inputs (role `grammar`), given inline (`rules`) in the browser.
- **Plausibility**: each rule observed where it applies (a conditional rule over the rows its
  condition selects, through the parent when it reads one; the default over the rest), `among` by
  membership and by the heaviest weight.
- **Language and tooling**: Langium grammar, validator (the same codes, including the cycle check),
  normalizer, printer, Markdown writer and reader, EBNF, JSON Schema (`when`, `values`, `grammars`),
  tree-sitter, metamodel (Vocabulary, Distributions, Conflicts, Plausibility, storage table), the
  synth-design skill (guidance and phrasebook), `examples/ecommerce/v2/rules.synth` with two grammar
  files, synced into synthy as `examples/orders/rules.synth`. 189 specy-domain tests, 370 synthy tests.
- **Also fixed**: synthy now reads the literals specy-domain 1.7.0 tags (`kind: number | string |
  boolean | null`) and negated `contains`; the fixtures were re-synced from parser 1.8.0.

**Left open.** A letter-level Markov chain for names (infinite plausible names without a list) would
be a small `text` kind. Conditions compare with `=` only, one per rule; a condition through a plain
reference (a line's price from its product's category) is refused rather than resolved after the
reference pass. The fast-check arbitraries draw fields independently and do not carry rules or
grammars. A learned adjacency table (WFC's overlapping model, MarkovJunior's learned rules) is mimic
mode, deliberately last.

**Depends on.** M7 (packs, personas, forked streams), M8 (typed fields), M9 (the certificate schema:
the new questions are plausibility SQL, no schema change).

---

## M12 — Publish · in progress (2026-11-05)

**Goal.** Make what exists reachable: the package on npm, the schemas at their `$id`, the MCP
server in the specy plugin, the scenario schema wired into editors. Nothing new in the engine.

**Scope.**
- `npm publish specy-synthy@0.11.0` (needs an npm login on this machine); then `npx -y specy-synthy mcp`
  works from anywhere.
- Serve `https://specy.ai/schemas/synth-scenario/1.json`, `synthy-manifest/1.json`,
  `synthy-questions/1.json`, `synthy-certificate/1.json` and `domain-model/1.json` publicly (not behind
  the app's Cloudflare Access), with CORS and a long cache, from the files specy-skill owns.
- Register `synthesis mcp` in the specy plugin manifest, so an agent with the plugin has `check`,
  `generate`, `certify`, `explain_conflict`, `codegen` without configuration.
- Associate `*.synth.json` and `*.synth.yaml` with the scenario schema in the Specy VS Code extension
  (`jsonValidation`, `yamlValidation`), and drop the modeline from the shipped YAML example.

**Done when.** `npx -y specy-synthy@0.11.0 check examples/orders/orders.synth.json` runs on a machine
with nothing else installed; `curl https://specy.ai/schemas/synth-scenario/1.json` returns the schema
with the headers above; VS Code reports a typo in a key of `orders.synth.yaml` without a modeline.

---

## M13 — Realism through references · done (2026-11-05)

**Delivered** (specy-synth 1.9.0, synthy 0.12.0), built by two teammates from the plan below and
integrated on main:
- **Copies through a reference**: `Order.shippingAddress from Order.customer.shippingAddress`
  (JSON `shape: from`, `source`), a value type copied whole; the source crosses exactly one declared
  reference or entity-typed field, its type equals the field's; refused with the arithmetic of why
  (two references, an inferred key, a collection, a type mismatch, the identity, a reference the
  generator fills after both tables exist); W013 when an outcome, a given, a derivation or the walk
  owns any column of the field. Where the referenced value is null the field keeps its own draw.
- **Conditions and `by` through a reference**: `Order.totalAmount.currency when
  Order.customer.shippingAddress.country = GB among [ GBP ]`, `Payment.failureReason grammar … by
  Payment.order.status`; also through a `per` child's parent's reference (`OrderLine.x when
  Order.customer.status = …`), which the editor allows too.
- **Late fields**: the planner marks the fields a copy or a reference-reading rule decides (and the
  fields whose rules read those) as drawn after the reference pass, in the entity's one static order;
  the late pass runs the same per-field body as the loop (pins, `unique`, persona, model overrides).
  A copy is applied after the field's own draw, so its stream advances as without the rule: the three
  orders examples are byte-identical, the benchmark unchanged (17.2 s against 18.8 s for the previous
  tree on the same slower day).
- **Certificate**: a copy asks, through the join, that every row carries its target's value (an OR
  over the flattened columns, the model-override tolerance of M11); a reference condition scopes its
  question through the same join (`r`, `r2`, … per distinct reference; the parent's reference joins
  twice); the "where no condition holds" scope unions the joins.
- **Language**: grammar (`shape='from' source=SynthPath`), normalizer, printer, Markdown (a `source`
  column), validator (the same refusals, one hop allowed for `when` and `by`; the editor now resolves
  a path through an inferred key so it can refuse it by name), EBNF (16c, 16e), JSON Schema,
  metamodel, tree-sitter, the synth-design phrasebook; `examples/ecommerce/v2/links.synth` with
  `vocab/failure-reasons.json`, synced as `examples/orders/links.synth` (+ `.json`). specy-domain 196
  tests; synthy `test/links.test.ts` (13) and `test/links-example.test.ts`.

**Left open.** An inferred key (`productId : uuid`) is not a reference a rule may read through:
declare the reference. One hop only. The SYN-W008 refusal (a reference filled after both tables
exist) is the planner's alone; the editor cannot see the generation order. The fast-check
arbitraries draw fields independently and carry neither copies nor reference conditions. The orders
model lets only active customers order, so a rule on orders of suspended customers selects no row:
the model wins, and the example conditions on the customer's address instead.

**Goal.** Let a row's realism reach the rows it references, the one gap M7 and M11 left: today a
line's price is independent of its product's, an order's shipping address of its customer's, and a
rule reads the row itself or its `per` parent only. After M13 the graph of attributes recurses
through references, still in a static order, still soft, still certified.

**Two constructs, both in the `distributions` block.**

1. **A copy through a reference**: `Order.shippingAddress from Order.customer.shippingAddress`.
   - `.synth`: `<field> from <path>`; JSON `{ "field": "Order.shippingAddress", "shape": "from",
     "source": "Order.customer.shippingAddress" }`; YAML the same. `from` is already a keyword.
   - The source is a path from the same entity through exactly one declared reference or
     entity-typed field (`references { customer : Customer }`, `supplier : Supplier`), then fields
     of the target, nested value types allowed. Not an inferred key (`productId : uuid`) in this
     milestone, not a collection, not two references. Its type equals the target field's: the same
     primitive, the same value type (copied whole, every column), the same enum. (SYN-E025)
   - A copy through a reference the generator fills after both tables exist (`SYN-W008`, a cycle
     broken through an optional reference) is refused (SYN-E025): the source is not there when the
     row is made.
   - On a column an outcome sets or sums, a given supplies, an invariant computes or a walk manages:
     SYN-W013, never applies. On the identity, the per key or a reference column: SYN-E025.
   - Where the reference is null (an optional reference with no target), the field keeps the value
     it was generated with.
   - May carry `when` like any rule: `Order.shippingAddress when Order.channel = web from
     Order.customer.shippingAddress`.
2. **A condition through a reference**: `Order.totalAmount.currency when Order.customer.status =
   suspended among [ EUR ]`, and a grammar's `by` likewise (`Product.description grammar "b.json" by
   Product.supplier.tier`).
   - The condition's path crosses exactly one declared reference (as above) to an enum, boolean,
     whole-number or text field of the target. The same limits as M11 otherwise. No grammar change:
     the editor already resolves `Order.customer.status`; the validator and the planner stop refusing
     the one-hop case.

**How the engine does it.** References are chosen after the fields today, so a field that a copy or
a reference-reading rule decides cannot be drawn in the field loop. The planner marks such fields
**late**: drawn after the reference pass, in the same static order (Kahn over the entity's fields,
late fields after early ones; a field whose rule reads a late field is late too). The late pass
reuses the field loop's logic (pins, `unique`, the persona, the site) with a site that also gives
the referenced rows (`site.linked(name)` → the target's row by the id the reference pass chose).
A copy is a late field whose draw is the referenced value. Walk pins and invariant repairs still
win and are counted, as in M11. Anchoring holds: a late field draws from its own forked stream.

**Certificate.** Plausibility questions as in M11, with a join to the target: a copy asks that the
column equals the target's (`COUNT(*) WHERE o.x IS DISTINCT FROM c.y` expected 0, the tolerance the
rows the model overrode); a condition through a reference scopes its rule's question through the
same join. A copy of a value type asks every column.

**Language.** Langium grammar (`shape='from' source=SynthPath`), normalizer (`source`), printer,
Markdown writer and reader (a `source` column), validator (type agreement of a `from`; `when` and
`by` through one declared reference), EBNF, JSON Schema (`from` in the shape enum, `source`, the
`allOf` rules), metamodel (Distributions: a `from` row in the table, the reference paragraph;
Conflicts; storage table), tree-sitter, tests. specy-synth 1.9.0.

**Split.** One teammate on the language (specy-skill, branch `m13-references`), one on the engine
(synthy, branch `m13-references`, JSON scenarios in the tests, the parser-dependent tests skipping);
integration (the example `examples/ecommerce/v2/links.synth`, the format byte test, `sync:fixtures`,
README, CHANGELOG 0.12.0) on `main` afterwards.

**Done when.** On the orders model, `Order.shippingAddress from Order.customer.shippingAddress` makes
every order's address its customer's (the certificate asks it, through the join); `Order.totalAmount
.currency when Order.customer.status = suspended among [ EUR ]` holds on the rows it selects; a copy
through an inferred key, two references or a mismatched type is refused with the arithmetic of why;
the three orders examples stay byte-identical; the benchmark stays under 18 s.

**Depends on.** M11 (rules, field order, the site, the plausibility scopes). M12 is independent.

---

## Generations: instances as one document · done (2026-11-10, unreleased)

Phase 1 of the Specy app's model-to-instances plan, synthy's part.
The format is the metamodels repo's `GENERATION-METAMODEL.md` and `generation.schema.json`.

**Delivered.**
- `toGeneration(dataset, domain, options)` (`src/emit/generation.ts`, exported, in the browser bundle):
  a dataset as a generation document. `individuals`: every entity row once, value types nested,
  references as `{ $ref, id }`, owned collections inside their owner (value-type elements as plain
  objects, an aggregate's child entities as individuals), `$context` when two contexts declare a name.
  `log`: one step per operation run (operation, command, transition, created instance, changes, events,
  `causedBy`), per rejected command (precondition, condition, state, reason), per event no command raised; numbered from 1,
  in time, causes first; `exact: false` on every accepted step. `checks`: rollups, products and
  equalities through a reference on each instance, and `sameValues` for the equalities that hold.
  `individuals: none` keeps the recipe alone. Byte-identical for the same dataset and options.
- `synthesis generation [<domain>] [<scenario>]`: from a scenario, or from the model's starter scenario
  (kept inline in the recipe); `--model-id`, `--model-file`, `--model-sha256`, `--scenario-file` record
  what the caller gave (`specy instances` in metamodels delegates here).
- `synthesis show <generation.json> <Entity> <id>`, formerly in the backlog below: one individual of a
  written generation, nested ones included, with its checks and its history from the log.
- `schema/generation.schema.json`, synced from metamodels by `npm run sync:fixtures`;
  `test/generation.test.ts` validates the documents of the orders example, the teaching example and
  every example domain with metamodels' Ajv options, and the rules the schema cannot state.

**Left for later.** Commands with their arguments (phase 9 of the plan), so a step can be exact; a
creation step for the rows of entities without a machine; checks beyond the three fact kinds (bounds,
patterns, row invariants, preconditions per instance).

---

## M14 — The twin: a model served as its API · done except the rule-abiding plan (2026-12-02, unreleased)

**Status (2026-12-02).** Built: `specy-synthy/twin` (`createTwin`, `fetch`, `command`, `read`, `list`,
`advance`, `fork`, `snapshot`, `reset`, `session`), the twin document and its schema
(`schema/twin.schema.json`), `checkTwin` (`TWIN-E000` to `E009`, `TWIN-W001` to `W003`), `bindTwin`,
sessions by header, the manual and the wall clock, the control routes, the store (`fileStore` and
`serveTwin` in `specy-synthy/node`), `synthesis twin`, `twin bind`, `twin check`, R11.5's paragraph on
whose stubs a twin runs, the browser test, the bench. The Done-when holds on the trainings application,
in its repository: `trainings.twin.json` binds 57 of the 58 operations of `docs/api/openapi.json` and
lists the last; `docs/synthesis/twin/journey.mjs` runs the journey through `fetch` (95 checks) and
`reexecute` gives the generation back.

The bench (`npm run bench:twin`, the roster fixture, one process):

| Steps in the log | Accepted commands/s | Refused/s | Reads/s | Lists of 50/s | Heap |
|---:|---:|---:|---:|---:|---:|
| 1 000 | 2 846 | 3 560 | 15 846 | 5 151 | 19 MB |
| 10 000 | 2 939 | 3 459 | 37 266 | 2 282 | 44 MB |
| 100 000 | 127 | 222 | 26 196 | 64 | 311 MB |

Flat to 10 000 steps. At 100 000 a step copies three arrays as long as the log (the log, the roots, the
individuals): a generation is a plain document, in and out. A checkpoint, or a log the steps share,
would remove them; it is a rule of the operation semantics to write first (R1.6), and is not done.

Found on the way and fixed (`CHANGELOG.md`): an instance keyed by `String(id)` where its identity is a
value; `findBy<Field>` reading every instance at every step; the state's index keeping every earlier
array alive; a command's argument not held to the constraints of its value type (R2.4).

**Open.**
- **The planned history does not abide by the rules yet** (the first item of the scope below, not
  started). The exact history of the trainings starter scenario refuses `ScheduleSession` and
  `EvaluateTrainer`; the twin is seeded empty and filled by commands, or seeded with `history:
  'planned'`.
- A child is indexed by its identity alone. The default stub of an operation that returns a value type
  gives a scalar. No specy-skill skill completes a twin document yet.
- On the trainings twin: the members of a wire resource the model does not hold are left out;
  `import_learners` answers the client's learners; a malformed value answers 400 where the application
  answers 422 with its own code.

**Goal.** Call synthesis from inside an application as a library that stands in for an existing system: a
world seeded once from a scenario, then run by the interpreter, answering the routes of that system's
OpenAPI description. A `POST` is a command, a `GET` reads the state the commands left, and a refusal is
the model's own. No language model in this milestone.

**Decisions (2026-12-02).** The routes come from the OpenAPI description of the real system, for the
moment (a `.arch` interface may give them later). The twin is plausible and rule-abiding: it is not
measured against recorded traffic. It ships as a subpath of this package, `specy-synthy/twin`.

**The example it is built with** (decided 2026-12-02): the trainings application, a model extracted from
running code (`trainings.domain`: one context, seven modules, 15 aggregates) and its integration API,
`/api/v1`. **It lives in the application's repository, not here**: the model, its stubs
(`trainings.stubs/`), the OpenAPI description, the twin document to come, and
`docs/synthesis/` (the report of the corrections and a replay of 147 commands). What it gives today:
- **The OpenAPI description exists**: `docs/api/openapi.json`, generated from the list of 58 operations the
  routes and the MCP tools are both made from. A success is a generic `DataEnvelope`, so the response
  schemas say little: what an instance looks like on the wire is written in the twin document, from the
  handlers and the acceptance tests. An error is `{ error: { code, message } }`, behind a bearer key (401,
  and 403 when a read key writes), with the application's convention for statuses: 404 for what does not
  exist, 409 for a conflict with what does, 422 for a rule refused, 400 for a body that does not parse.
- **The model runs** (corrected 2026-12-02, rather than the semantics widened). `synthesis report`: 93
  elements executable, 24 with a stub, 1 not (a reaction that issues one command a learner), where it was
  59, 8 and 42. Every command operation names its instance (`resolves`) and what it writes (`creates`,
  `sets`); a rule over all the instances of a class reads them from a repository, handed to a domain
  service's operation when it quantifies; 14 stubs hold what the language does not state (a minted
  identifier, a derived slug, an element taken out of a list). The replay answers as expected on its 147
  steps, the refusals with the application's codes in their reasons.
- **Its starter generation stops at the first session**: 208 of 523 planned steps accepted (every client,
  manager, program, trainer and learner), none of the 20 sessions, since the generator plans
  `ScheduleSession` with no trainer.

**Scope.**
- **First, the planned history abides by the rules.** The model runs; a seeded world needs sessions, and
  the generator does not yet plan arguments the model accepts: a list a precondition wants non-empty
  (`trainerSlugs`), a map whose keys a rule fixes (the ratings of a grid), an argument that must equal a
  slot of the instance another argument names (the client of a payment is the session's), the dates of a
  list, a required member of a value. Each is planned from the rule that judges it, or the scenario states
  it. Done when the starter generation of the trainings model holds sessions with their enrollments and
  attendance, and no step is refused for the shape of an argument. Until then the twin is seeded by a
  scenario of commands, as the replay does.
- **What the model asked of the interpreter** (done 2026-12-02, `CHANGELOG.md`): identities typed by a
  value type in `resolves`, in finders and in the states kept in the log; an optional argument left out
  read as null; a stub called through its port; an instance a service creates entering its machine; an
  operation stub taking a child out of its aggregate; a command step recording what it removed. Still
  open: a child is indexed by its identity alone, so two aggregates holding a child of the same name share
  one place in the index (an enrollment is named by its learner).
- **A refusal by a machine carries no code.** Signing a convention twice is refused by its state machine
  before the precondition that says `CONVENTION_ALREADY_ORG_SIGNED` is read. The twin document maps a state
  refusal of an operation to the code and the status the application gives, or the model moves the reason
  to the transition.
- **The world is seeded, not generated per request.** `createTwin(model, options)` runs
  `interpreter.generate(model, { scenario, seed })` once (the starter scenario when none is given), or
  takes a generation. Outcomes, mixes, rollups and coupled walks are solved over the whole population, so
  a row made on demand could not agree with the list it belongs to. From there every request is the
  interpreter's: `applyCommand`, `evaluate`, `readView`, the repository operations R3.9 derives
  (`getById`, `findBy<Field>`, `search`).
- **A twin document** (`orders.twin.json`, JSON or YAML, its schema in `schema/`): the OpenAPI file, and
  for each operation what it is bound to: a command with where each argument comes from (path, query,
  body), an instance read, a list (a repository finder, with the filters, the order and the paging the
  route declares), or a safe operation evaluated; and how an instance is written on the wire where the
  response schema does not spell its slots as the model does. Accepted steps answer with the status the
  description declares; each rejection kind has a status (`not-found` 404, `malformed` 400, a
  precondition, a state, an invariant or a constraint 409, `service-failure` 502), which the twin document
  may set for a precondition by its name (the trainings application answers 422 for a rule refused and
  409 for a conflict), and a body carrying the reason the model gives; a route bound to nothing answers 501 and names itself.
- **`checkTwin(model, openapi, twin)`**, before any request: every route bound or listed as unbound,
  every required member of a response reachable from a slot, kinds and enum members agreeing, each with a
  code of its own family, as `check` does for a scenario. `synthesis twin bind <openapi> <domain>` writes
  a first twin document from the names (an `operationId` and a command, a schema and an entity); a
  specy-skill skill completes it, as `synth-design` completes a scenario.
- **One entry, `twin.fetch(request): Promise<Response>`**, on the Fetch API's types: Node's `http`
  through three lines, a Worker as is, a page through a service worker or a mocking library. Pure and
  browser-safe, in the bundle, no new dependency. It returns a promise from the first version, so that
  M16 changes no signature. Beside it, `command`, `read`, `list`, `advance`, `fork`, `snapshot` for a
  caller that has no HTTP.
- **A session** owns the current generation: one writer at a time, reads on the last committed state. A
  header names a session, a fork of the seeded world made on first use and dropped on reset, so that
  two tests, or two agents, never see each other's steps; the generations share what they do not change.
- **The clock** (R1.5): `manual`, the default, moves only when told; `wall` follows the instant the host
  gives and runs what fell due before each request. Control routes under a prefix the host opts into:
  advance the clock, reset, snapshot, the tail of the log, what is due.
- **A store** `{ load, save }`: memory by default, a file in `specy-synthy/node`.
- **Stubs**: the default ones and those the host gives when it creates the twin, never one a request
  carries. R11.5 says a stub never runs on a hosting server: it is amended to say whose stubs a deployed
  twin runs, and that Node's `vm` confines mistakes, not adversaries.
- **A long life, measured first.** A step copies the log and the agenda is a function of the log (R1.6):
  right for a story, unmeasured for a process that answers for days. `npm run bench:twin` gives the cost
  of a request against the length of the log. If it grows, a checkpoint (the state, the items armed, the
  counters) becomes a rule of the operation semantics with its conformance cases, since R1.6 says the
  agenda is not stored.
- `synthesis twin <domain> [<scenario>] --openapi api.yaml --twin orders.twin.json --port 4010`.

**Done when.** The trainings application's OpenAPI description (`docs/api/openapi.json`) has a twin
document, in its repository, that `checkTwin` passes, every route bound or listed. Through `fetch`, a test registers a
client, a trainer and two learners, schedules a session of a program, enrolls the learners, records
attendance, completes the session, and reads back through the `GET` routes what the log says. Registering
a second client under the same slug answers 409, enrolling beyond the capacity answers 409 with the
reason of `enrollmentWithinCapacity`, a learner of a client nobody registered answers 404, and each error
body carries the code the application gives. Two sessions of the twin do not see each other's
registrations; the same seed and the same requests give the same generation byte for byte, and
`reexecute` gives it back; the browser test runs the same requests in a page; the bench states requests
per second at 1 000 and at 100 000 steps. The application's own API acceptance tests are the reference a
reader compares against; running them on the twin is left open with recorded traffic.

**Left open.** Authentication (any credential is accepted), webhooks and other outgoing calls, GraphQL
and gRPC, latency and fault injection, a route bound to a `.arch` interface, an identity nobody created
answered by a proposed individual seeded by the identity (`proposeIndividual`), and conformance to
recorded traffic (`runAcceptance` already runs such a document; mimic mode stays last).

**Depends on.** The interpreter and exact histories (phase 9), generations.

---

## M15 — Inferred fields · done except the language tooling (2026-12-02, unreleased)

**Status (2026-12-02).** Built: `vocabulary.infers` in JSON and YAML; the planner's leaf rule and
`SYN-E030`; `generate()` unchanged; `enrich`, `enrichPinned`, `inferenceEstimate` (`specy-synthy/infer`);
the lock (`InferenceLock`, `<scenario>.inferences.jsonl`); the three policies; the bounds, asked again
once; the manifest's `inferred` and the input role `inferences`; `recipe.options.inferences`,
`canProduceAgain` and `produceAgain` with the lock; `check` stating what each prompt sends;
`synthesis generate --inferences pinned`. The Done-when holds on the trainings model
(`docs/synthesis/infer/infer.mjs` in its repository, 22 checks, with the script's own inferrer): 284
texts asked for 100 evaluations and 78 payments, `live` then `pinned` byte for byte, no call after a
column is added, `SYN-E030` for the conclusion and for an identity.

Decided while building:
- `enrich(dataset, options)`: the dataset carries the plan of its inferences, so the scenario is not
  passed again.
- A per-row text has a key of its own row (the row's identity is in it): two evaluations with the same
  conclusion read differently. A pool's key has the values only.
- A generation names its lock in `recipe.options.inferences`; the slot-by-slot `by: "inferred"` is
  written where the history is exact (a planned step states what it created, not its slots).
- The command line asks no model: `live` is a program's.

**Open.** The language tooling of the last scope item (the `.synth` grammar, the validator, the
printer, the EBNF, the scenario's JSON Schema, the metamodel, the synth-design skill): they live in
metamodels and specy-skill, and the printer here refuses an inferred field instead of dropping it. The
MCP server's sampling. The fast-check arbitraries take the fallback. A precondition on the argument of
the command that creates the row is not counted as a read of the field.

**Goal.** Let a language model write the text of a field from the row's other values, where a grammar
reads as one: a support message that names its order's state, a review that fits its rating. The run that
calls the model is not reproducible; what it wrote is recorded, and every run after it is.

**Principle 5 becomes**: the generator is a deterministic program; a language model writes scenarios,
vocabulary and the text of fields no rule reads; it decides no fact, and what it wrote is pinned.

**Scope.**
- **A field's source, not a mode of the engine.** `Ticket.body infer "…{order.status}…"` in the
  `vocabulary` block, with the grammar or word list it falls back to; JSON and YAML alike. The
  placeholders name fields of the row, of its `per` parent, or through one declared reference (M13's
  rule).
- **A leaf, checked.** An inferred field is text; it is not an identity, not `unique`, and nothing reads
  it: no invariant, precondition, derivation, rollup, condition, outcome, copy, grammar's `by`, operation
  or other inferred field. The planner knows what each rule reads; a field that is read is a conflict
  with its own code. So no fact, no question of the certificate and no other column depends on a model's
  answer. A rule may ask whether an optional inferred field is defined, never what it says: the
  deterministic pass decides that it is there, and the model writes the text. The trainings model has the
  case: `TrainerEvaluation.developmentActions` is free text, and `actionsWhenNotPlainlyConfirmed`
  requires it when the conclusion is not a plain confirmation.
- **Two shapes.** A **pool** (the default): for each value of the fields it is keyed by, the model
  writes *n* texts once, and each row draws one from its own forked stream; after that it is a word
  list. **Per row**: the prompt carries the row's values; `check` states the number of calls before any
  is made, and a limit sends the rows beyond it to the fallback.
- **After the deterministic pass.** `generate()` stays synchronous and pure and gives every inferred
  field its fallback, so a dataset is whole without a model. `enrich(dataset, scenario, { inferrer,
  policy, lock })` is the one asynchronous function: it reads final values (after repair and the exact
  history) and replaces the field. The host gives the `Inferrer`, a function from a batch of prompts to a
  batch of texts, as it gives the SQL engine and the stub host; the package ships none and holds no key.
  An adapter for one provider is a package of its own.
- **A lock**, `<scenario>.inferences.jsonl`: one line per text, keyed by the digest of the model's
  name, the prompt and the values it carried. Three policies: `off` (fallbacks, no call, the default),
  `pinned` (the lock alone; a key it lacks takes the fallback and is reported), `live` (calls for the
  keys it lacks, and appends). The values in a prompt come from anchored streams, so adding a column or
  an outcome changes no key and makes no call. The lock is an input of the recipe with its digest (role
  `inferences`): with it, `produceAgain` gives the same bytes; without it, `canProduceAgain` says so.
- **Bounds held.** A text that breaks the field's length or pattern is asked again, then replaced by the
  fallback; the manifest marks the column `inferred` and counts both. The certificate asks of it what it
  asks of any text column, and nothing about what it says.
- **What leaves the machine.** A prompt carries row values, a given's among them. `check` lists the
  fields each prompt sends and names the given files they come from; `off` and `pinned` send nothing.
- **In a generation**, the slot's creation records `by: "inferred"` (the member is a free string today;
  metamodels' description says so).
- **Language and tooling** (specy-skill): the grammar, the validator with the same code, the printer,
  the EBNF, the JSON Schema, the metamodel, the synth-design skill, which still writes no row.

**Done when.** On the trainings model, a scenario infers `TrainerEvaluation.strengths` and
`improvements` per row from the evaluation's ratings and conclusion, `developmentActions` where the
invariant requires it, and `PaymentRecord.notes` from a pool. With an inferrer that the test supplies:
`live` then `pinned` give the same dataset and the same generation, byte for byte; adding a column to the scenario makes no call; a text that breaks its
pattern falls back and is counted; a rule that reads an inferred field is refused by `check`; a scenario
without `infer` writes the bytes it writes today.

**Left open.** The MCP server asking its client's model through the protocol's sampling, so that an
agent's own model fills the lock; an advisory question judged by a model; the fast-check arbitraries,
which take the fallback.

**Depends on.** M11 (grammars, forked streams), M13 (reading through a reference), M9 (the manifest's
inputs; `inferred` is an optional member, within the schema's major).

---

## M16 — Inference inside the twin · done except the generation schema (2026-12-02, unreleased)

**Status (2026-12-02).** Built: the twin's `inferences` option (read when read, the lock as the memo,
`twin.inferences()`); prompt stubs (`<Owner>.<operation>.prompt.md`), `applyCommandInferring`,
`runUntilInferring`, `applyCommandAnswered`; R11.1, R11.5, R11.7, R11.9 and R11.10 amended; five
conformance cases with recorded answers (11.26 to 11.30) and the `reviewing` model. The Done-when holds:
the trainings twin (`docs/synthesis/twin/infer.mjs` in its repository, 14 checks) lists 100 trainer
evaluations with no call, reads 3 with 3 calls, and a twin started from the generation it left and its
lock answers the same reads with no inferrer; on the orders model `NotificationService.notifyCustomer` is
answered by a prompt and its generation is re-executed with no inferrer, step for step
(`test/inferred-stubs.test.ts`, conformance 11.26).

Decided while building:
- The texts are not written into the generation. The lock is the memo and a read lays them over the
  instance, so a read changes no slot and the generation re-executes as it did. The generation a twin
  leaves answers the same reads with its lock, under `pinned`.
- A slot a step wrote keeps what the step wrote: the overlay holds only while the slot has the value the
  deterministic pass gave it.
- `notifyCustomer` returns nothing. A prompt for such an operation writes what the service said; the
  call records it as its result and no rule reads it (R11.1).
- Without a model a prompt stub does not act and the default stub answers, as a field takes its fallback.
- The trainings world is the planned one (`history: 'planned'`): its exact history refuses
  `EvaluateTrainer`, the ratings being drawn without their grid (M14's open item).

**Open.** The generation schema's `stubs.author` (metamodels) does not name `inferred`: a generation
that lists an inferred stub does not pass it until it does. A pool is read from the lock only: a twin
does not ask for a pool's texts.

**Goal.** A twin whose texts and whose unmodelled services are answered by a language model, paid for
only where a request reads them, and replayed without one.

**Scope.**
- **Read when read.** A twin created with an inferrer under `live` fills a per-row inferred field the
  first time an instance is read; the lock is the memo, and a read appends no step. `pinned` and `off`
  answer as M15 says.
- **Inferred stubs.** A service operation without a body may be answered by a prompt
  (`<model>.stubs/<Operation>.prompt.md`) instead of a function, when its return type is text, an enum or
  a value of those: a fraud verdict, the wording of a notification. The interpreter stays synchronous: the
  host suspends the call (`StubSuspend`), awaits the model, and runs the action again with the answer, as
  R11.5 already lets a Web Worker do. The answer is in the step's `calls`, so `reexecute` asks nobody.
- **The semantics say so.** R11.1 gains the kind of author (`inferred`, in the generation schema's
  `stubs.author`), R11.5 its exception: an inferred stub's determinism is that of its recorded answer.
  Conformance cases with a recorded answer.

**Done when.** The twin of the trainings application, with a supplied inferrer, lists 100 trainer
evaluations and makes no call, reads 3 of them and makes 3; the generation it leaves answers the same
reads with no inferrer. None of the eight services the trainings model stubs returns prose (a rendered
PDF, a message id, nothing), so the inferred stub is proved where the model has one: the orders model's
`NotificationService.notifyCustomer`, answered by a prompt, its generation re-executed with no inferrer,
step for step.

**Depends on.** M14, M15.

---

## M17 — Guarded effects · planned (written 2026-12-08)

**Status (2026-12-08).** Nothing built. The language has the construct since parser 2.3.0 (metamodels,
unreleased there): `creates`, `sets`, `emits` and a call may end with `when { predicate }`, and so may an
`emits` on a transition; the parsed form carries the predicate as `when` on the clause (DOMAIN-METAMODEL.md,
Guarded effect; `domain.ebnf`, rule 28; MODEL-FORMATS.md, Guarded effects in the parsed form). The fixtures
regenerated from 2.3.0 hold guarded clauses (`test/fixtures/domains/all-constructs.domain.json`) and the
tests pass, because none of them depends on what a guard decides.

**What is wrong today.** Nothing in synthesis reads `when`. The interpreter's `effects` (`src/interpreter/step.ts`)
runs a guarded `creates`, `sets` or call whatever its guard says and queues a guarded `emits` as any other;
the generator's `stepEffect` (`src/engine/walk.ts`) does the same for a walked transition; the report calls
the operation executable. A model with a guard therefore runs to a wrong state with no message. MODEL-FORMATS
asks a tool that runs a model to evaluate `when` or refuse the model: synthesis does neither.

**Goal.** A guarded effect happens when its guard holds and not otherwise, in the interpreter, in the
generator's histories and in what the report says, with the semantics written before the code.

**Scope.**
- **First, alone if the rest waits: say so.** A new not-executable code, OPS-N11, "‹clause› of ‹operation›
  is guarded, which this build does not evaluate", raised by the report for every clause that carries `when`,
  and the same refusal by `run` and by the generator's walk. It is removed by the next item. A few lines, and
  it ends the silent wrong answer.
- **The semantics** (`docs/OPERATION_SEMANTICS.md`), as the metamodel states them:
  - R3.2: the guard of a `creates`, a `sets` or a call is evaluated at the clause's position, on the state
    the previous clauses left, before any of its right-hand sides or arguments. False: the clause does
    nothing, no right-hand side is evaluated, no callee runs, no stub is invoked and the step records no
    call. The step goes on: a guard never refuses.
  - R6.1: an `emits` raises its event when its guard holds; the guard is evaluated with the payload, on the
    state after the transitions, with the bindings the clause ran with (the variable of a `foreach`). The
    same for an `emits` a transition declares (D14). An event not raised triggers no reaction and is absent
    from the step's events.
  - R3.3 gains two rows: the guard of a `creates`, `sets` or call reads the state left by the previous
    clauses; the guard of an `emits` reads the state after the transitions.
  - R3.1: a guard resolves names as the clause it guards does.
  - R3.12: a guarded call that does not happen contributes none of its callee's effects or events.
  - **D30, to decide.** What a guard that is neither true nor false does. Recommended: an unknown guard
    does not hold, as a `where` selects (D25) and a reaction's guard fires (R6.5); a guard that reads what
    the document does not hold refuses the step as unknown, as a `foreach` over a collection not held does
    (R3.7), because the state after the step could not be stated. Alternatives for Appendix C: unknown
    refuses, as a precondition (D5); not held does not fire, as a reaction's guard (D16).
  - Appendix A.1 records the grammar change as built in 2.3.0; A.2 lists this milestone under Open until
    it is done.
- **The interpreter** (`src/interpreter/step.ts`): the guard in `effects` before `creates`, `sets` and
  `call`; for `emits`, kept with the pending clause and evaluated where the payload is, for
  `transitionEmits` too. A guard goes through the paths its clause's expressions already take: the
  command-reading test (`readsCommand`) and the step's read set (`reads`, D28), so that a given exported
  from a step holds what its guards read. `BUILT_CHANGES` gains `D30`.
- **The report** (`src/interpreter/report.ts`): a guard is read as an effect expression, so a name it does
  not resolve is OPS-N03 and a function it calls with no declaration is OPS-N04, on the clause that carries
  it. What an operation may emit, create or set stays the list of its clauses, guarded or not: OPS-D04, the
  offers of R2.15 (`offers.ts`) and the events a reaction may wait for read "may", not "does". An operation
  stub replaces the effect clauses with their guards (R11.1): nothing to add to the stub contract or to
  `stub-types.ts`.
- **The generator** (`src/engine/walk.ts`, `stepEffect` and the walk that fires a path): a guard is
  evaluated against what the walk knows, as an assignment's right-hand side is. True, the clause counts as
  today; false, it is left out; not evaluable, the fields of a guarded `sets` become opaque, as a
  right-hand side the walk cannot evaluate makes them, and a guarded `emits` gets a warning of the family
  of SYN-W022 (a precondition the walk cannot check). The alignment of §13.3 must hold on a model with
  guards: a history the generator wrote, replayed through the interpreter, raises the same events.
- **To audit, expecting no change:** `src/interpreter/arguments.ts` (what a replayed command's arguments
  are derived from: a guarded `creates` or `sets` is a source only where its guard held), `operations.ts`,
  `model.ts`, `src/edits/timeline.ts`, `src/emit/generation.ts`. No schema changes: a step already
  records the events it raised, the slots it set and the calls it made, and an acceptance test's closed
  then (D27) already asserts that an event is absent.
- **`opaque` guards.** An `observed` model may write `when { opaque "…" }`. Synthesis reads no `opaque`
  expression anywhere yet and the fixture sync skips observed models. Until that is taken up as a whole,
  an opaque guard makes its clause not executable, with the words of the guard in the message, and an
  operation stub is the way to run it.
- **Conformance** (`conformance/`): guarded clauses in `operation-semantics.shop.domain`, and cases for
  each rule above: a guard true and false on each of the four clauses; inside a `foreach`, per item; an
  `emits` written before the `sets` that makes its guard true, which is raised; a guard on a transition's
  `emits`; a false call that invokes no stub and records no call; an unknown guard; a guard not held; an
  operation whose effects are all guarded and all false, accepted with no change.
- **Parser floor.** `MIN_PARSER_VERSION` stays 1.1.0: older output has no guard to misread.

**Done when.** The new conformance cases pass and the earlier ones are unchanged; `synthesis report` on
`all-constructs` names no OPS-N11; a generation of a model with guarded effects re-executes step for
step (`reexecute`, R12.9) and its exported acceptance tests run from their givens (R12.10); the generator's
replay cases (12.04 to 12.09) have a counterpart on a model with a guarded `sets` and a guarded `emits`;
`specy run` and `specy report` from the metamodels repository pass against the built CLI.

**Depends on.** Parser 2.3.0 (metamodels). Independent of M14 to M16, which evaluate no clause themselves:
the twin and the inferred stubs get the guard through the interpreter.

**Effort.** About three days: half a day for OPS-N11, one for the semantics, the interpreter and the
report with their cases, one and a half for the generator and its alignment.

---

## Later / backlog

- Streaming generation for 10M+ rows with per-batch anchoring.
- Mimic mode: learn marginals from real data, declare the scenario on top. Deliberately
  last; it is the crowded half of the market and orthogonal to spec-as-truth.
- Differential-privacy claims: out of scope unless mimic mode exists.
- Scenario composition: import a base scenario and override outcomes ("same business, bad quarter").
- Diff two certificates / two datasets across schema versions.
- Individuals beyond the library: `individual(dataset, entity, id)` and `toObjects(table)` read the flat
  tables back as nested instances (unreleased, with `examples/orders/teaching.synth`, the three-order
  example the Specy app's `domain-instance` diagrams are drawn from). The `synthesis show` command is done
  (2026-11-10, on a generation document rather than an output folder: see "Generations" above); left
  for later is naming owned collections as the model does without a `DomainIndex` (the manifest would
  carry the reference name next to the `per` key).
- Types a model imports from another file. A field typed by a type the `.domain` does not declare (a
  shared kernel's value type or identity type) resolves to `unknown`, and its column is null on every row,
  though the field is neither `optional` nor `required`. Found with the starter scenarios (2026-11-10):
  payment `Amount` (`Payment.committedFare`, `Payment.refundedAmount`, `DriverBalance.availableBalance`,
  `.pendingBalance`, `.totalEarnings`, `.totalPayouts`, `.instantPayoutsTodayAmount`, `Receipt.originalTotal`,
  `Receipt.refundAmount`, `RefundRequest.requestedAmount`, `RiderAccount.outstandingDebt`); url-shortener
  `PublisherId` and `ShortLinkId` (`ShortLink.publisherId`, `Click.shortLinkId`, `Bookmark.shortLinkId` and
  `.publisherId`, `SharedCollection.createdBy`, `WorkspaceMember.publisherId`, and about a dozen more `*Id`
  fields); ride-management `FareEstimate`, whose members are typed `Amount`, `Distance`, `Duration`
  (`RideRequest.committedFare`, `Ride.committedFare`). Needs the imported model read with the scenario's
  domain (or the types inlined by the parser), then the usual generators.
- A deferred back-reference through an inferred key leaves rows unfilled. business-loan
  `CollectionEscalation.loanId : uuid` (an inferred key back to `Loan`, whose `escalation` is 0..1) is filled
  after both tables exist from the loan that points at the escalation; the 21 escalations of 50 no loan points
  at keep it null, where a declared deferred reference takes a random target (SYN-W008). Give the inferred key
  the same fallback, or say why it stays null.
- Rules the generator breaks without saying so, found by `evaluateChecks` on the starter generations
  (2026-11-10). Invariants of a value type held as a field are neither enforced nor checked, with no warning:
  driver-management `AverageRating.consistentAggregate` (`value = ratingSum / totalRatings`, 82 of 100) and
  `InspectionResult.expiryAfterInspection` (`expiresAt > inspectedAt`, 1), retail-media
  `Flight.startsBeforeItEnds` (2). A state invariant on a field the lifecycle owns is not repaired: a large
  model's `paidAt is defined or amount = 0` (33). An enum whose members declare a value
  (`decreasingPoints = 2`) is written by member name, where the format and the certificate's allowed values expect
  the literal: the same model's ranking type (100). Enforce them, or warn and ask the
  certificate as `SYN-W012` does.

---

## Decisions to take now

| Decision | Recommendation | Why |
|---|---|---|
| Where the `.synth` grammar lives | specy-skill, alongside the other DSLs | One toolchain, one metamodel style, editor support for free |
| Interchange format | the parsed JSON, versioned by `$schema`; YAML as a second encoding of the same document (M4) | Engine stays parser-agnostic; browser and CLI share one path |
| Scenario file extension | `.synth` | Short, matches the tool, does not collide with Specy's existing extensions |
| Where the scenario JSON Schema lives | specy-skill `src/schemas/`, next to the metamodel and the EBNF; synthy vendors a copy | The definition repo owns every formal description of the language; the engine repo proves it conforms |
| YAML scenarios | a second encoding of the one document model, never a second language | One loader shape, one schema, lossless conversion; no YAML-only constructs to keep in sync |
| Cross-entity coupling scope for M5 | parent–child pairs only, parent first | Keeps the solver local; reports the rest explicitly (done) |
| Certificate stability | freeze schema at M9, mark earlier as `0.x` | Switching cost comes from adoption of the format, not the algorithm |

## Suggested order

M1 → M2 → M3 → M4 → M5 → M6 → M7 → M8 → M9 → M10 → M11. M3 may start on JSON scenarios right after M1 if the
app integration is the priority; M4 goes before M5 so the document is fixed before new
constructs arrive in three encodings at once; M8 goes before M9 so the questions it adds
(patterns, lengths, check digits) are in the certificate schema when M9 freezes it.

M14 → M15 → M16. The twin goes first: it touches no principle, and its `fetch` and its session are the
shape M16's lazy inference has to fit. M15 stands alone and may run beside M14, since it only adds a pass
after `generate`.

M17 depends on none of them. Its first scope item (OPS-N11, saying that a guard is not evaluated) goes
before any release that reads parser 2.3.0's output; the rest may follow.

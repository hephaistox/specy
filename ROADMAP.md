# Synthy roadmap

Synthy turns a Specy `.domain` model plus a declared scenario into data that satisfies
both, and proves it with a certificate an independent SQL engine re-verifies. This file
is the plan: eight milestones, each with a goal, scope, what "done" means, and what it
depends on. Effort figures are rough focused-work estimates, not commitments.

Guiding principles, so the milestones can be judged against them:

1. The `.domain` is the source of truth for structure; the scenario adds outcomes only.
2. Domain invariants are hard. Outcomes bend, or the run refuses with a compiler-style conflict.
3. Facts are written from declarations, never measured; verification shares no code with generation.
4. Anchored randomness: a change touches only the columns it names.
5. The generator is a deterministic program. Skills and LLMs write scenarios, never rows.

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
columns or plain values) but carry no facts of their own, which is M4/M6 ground.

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

## M2 — The `.synth` language · ~7 days

**Goal.** Replace JSON with a Specy-style DSL that the editor validates against the `.domain`.

**Scope.**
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

## M4 — Semantic depth: the invertible subset · ~10 days

**Goal.** Enforce more of what the `.domain` says, and document exactly what is enforced,
checked, or ignored.

**Scope.**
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

## M5 — Skills and agent surface · ~5 days

**Goal.** Make synthy usable by saying what you want.

**Scope.**
- `specy:synth-design`: from prose plus a `.domain`, write a `.synth`; run `check` in a
  loop until sound; never emit rows. The LLM supplies vocabulary and scenario shape only.
- `specy:domain-build-fixtures`: generate, certify, and write fixtures where the target
  stack expects them: dbt seeds, Spring test resources, NestJS fixtures, Clojure test
  data; wire the certificate into the project's test run. Pairs with `domain-build-code`.
- MCP server exposing `check`, `generate`, `certify`, `explain-conflict`.
- Traceability: outcomes with `satisfies [REQ-…]` produce a requirement → fixture → question map.

**Done when.** "Give me a bad quarter for this domain" produces a `.synth`, a certified
dataset and fixtures a generated project's tests consume.

**Depends on.** M2 (the skill writes `.synth`), M3 optional.

---

## M6 — Givens, vocabulary, realism within bounds · ~5 days

**Goal.** Better-looking data without compromising conformance.

**Scope.**
- Givens: CSV/JSON loaders with coercion and validation against the domain; `enum X of
  ValueType` instances and read-only entities as givens; a give-and-generate mix (some
  columns supplied, the rest generated).
- Locale vocabulary packs as data files (names, cities, streets, phone shapes), selectable
  per scenario; swapping a pack changes only vocabulary columns (anchoring test).
- Optional distribution hints per field (`lognormal`, `uniform`, `zipf`) as advisory shape,
  never overriding an exact outcome.
- Optional LLM vocabulary step in the skill: generate word lists, never rows.

**Done when.** A real product catalogue flows through unchanged, the locale pack flips
without touching numeric columns, and the certificate still passes.

**Depends on.** M1.

---

## M7 — The certificate as an asset · ~5 days

**Goal.** Make the output portable, re-verifiable by strangers, and useful beyond fixtures.

**Scope.**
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

**Depends on.** M1; M4 for richer questions.

---

## Later / backlog

- Streaming generation for 10M+ rows with per-batch anchoring.
- Mimic mode: learn marginals from real data, declare the scenario on top. Deliberately
  last; it is the crowded half of the market and orthogonal to spec-as-truth.
- Differential-privacy claims: out of scope unless mimic mode exists.
- Scenario composition: import a base scenario and override outcomes ("same business, bad quarter").
- Diff two certificates / two datasets across schema versions.

---

## Decisions to take now

| Decision | Recommendation | Why |
|---|---|---|
| Where the `.synth` grammar lives | specy-skill, alongside the other DSLs | One toolchain, one metamodel style, editor support for free |
| Interchange format | the parsed JSON, versioned | Engine stays parser-agnostic; browser and CLI share one path |
| Scenario file extension | `.synth` | Short, matches the tool, does not collide with Specy's existing extensions |
| Cross-entity coupling scope for M4 | parent–child pairs only | Keeps the solver local; refuses the rest explicitly |
| Certificate stability | freeze schema at M7, mark earlier as `0.x` | Switching cost comes from adoption of the format, not the algorithm |

## Suggested order

M1 → M2 → M3 → M4 → M5 → M6 → M7. M3 may start on JSON scenarios right after M1 if the
app integration is the priority; M6 and M7 are independent of each other and can slot in
wherever a change of pace is useful.

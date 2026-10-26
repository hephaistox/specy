# specy-synthy

Spec-conformant synthetic data for Specy `.domain` models.

You already have the schema: entities, value types, enums, references, state
machines, invariants. Synthy reads it, you declare the **outcomes** the data must
add up to, and it manufactures rows that satisfy both at once, then proves it
with a certificate that DuckDB verifies independently.

```
.domain  ──┐
           ├──► check ──► generate ──► tables + facts ──► certify (DuckDB) ──► certificate.json
.synth   ──┘
```

The answer key exists before the data does. `SELECT SUM(amount) WHERE month = '2025-03'`
has a known result the moment you write `"2025-03": 210000`, and your dbt model,
Spark job or dashboard tile either returns it or has a bug.

## Status

v0.2.0. Every example domain shipped with specy-skill, from the five-entity orders
model to the 53-entity retail-media one, runs the whole loop with a derived starter
scenario and passes its certificate ([table below](#every-example-domain-passes)).
The Specy app has a **Synthetic data** tab that parses the `.domain` in the page,
checks the scenario as you type, generates, verifies with DuckDB-wasm and downloads
the same files the CLI writes. The scenario format is JSON today; a `.synth` DSL in
the Specy style is the next milestone (see [ROADMAP.md](ROADMAP.md)).

## Try it

```bash
npm install && npm run build
node dist/cli.js starter  examples/orders/orders.domain.json > first.synth.json    # a feasible first scenario
node dist/cli.js check    examples/orders/orders.domain.json examples/orders/orders.synth.json
node dist/cli.js generate examples/orders/orders.domain.json examples/orders/orders.synth.json --out out
node dist/cli.js verify   out                                                      # re-verifies from the files alone
```

| Command | Does | Flags |
|---|---|---|
| `check <domain> <scenario>` | soundness and feasibility, prints the plan | `--json` |
| `generate <domain> <scenario>` | tables, facts, questions, certificate into `--out` | `--out DIR` `--seed S` `--format csv\|json` `--no-verify` `--dry-run` `--json` |
| `verify <out-dir>` | re-runs every question of `questions.json` against the table files | `--json` |
| `starter <domain>` | a feasible scenario derived from the model: one population per entity, children per parent | `--seed S` `--count N` `--reference-count N` `--months N` |

Human output goes to stderr. With `--json`, stdout carries one JSON document: the
report for `check`, the run summary with the certificate for `generate`, the
certificate for `verify`; `starter` always prints the scenario. Exit codes are
stable: **0** done, **1** the declarations cannot all hold (a conflict, an
infeasible generation, a failed certificate), **2** usage or input problem,
**3** unexpected error.

The domain input is the JSON that `specy-domain parse` emits, version **1.1.0 or
newer**: it stamps `parser: { name, version }` on its output and carries the `kind`
discriminators the expression reader needs. Older or unknown output is refused
(`SYN-E021`) rather than certified against misread invariants. Pass a `.domain`
file directly when the parser is reachable (`--parser`, `$SPECY_DOMAIN_CLI`, or
`../specy-skill` next to the working directory).

## What a scenario declares

```jsonc
{
  "seed": 42,
  "horizon": { "from": "2025-01-01", "to": "2025-07-01" },
  "populations": [
    { "entity": "Customer", "count": 200 },
    { "entity": "Order", "count": 1200 },
    { "entity": "OrderLine", "per": "Order", "min": 1, "max": 5 },
    { "entity": "Payment", "per": "Order", "exactly": 1 }
  ],
  "outcomes": [
    { "kind": "curve",  "measure": "Order.totalAmount.amount", "by": "Order.placedAt", "period": "month",
      "values": { "2025-01": 180000, "2025-02": 195000 } },
    { "kind": "mix",    "machine": "Order.OrderLifecycle", "values": { "delivered": 0.72, "cancelled": 0.10, "draft": 0.18 } },
    { "kind": "share",  "dimension": "Payment.method", "values": { "creditCard": 0.6, "paypal": 0.4 } },
    { "kind": "rate",   "predicate": "Product.available = true", "values": 0.9 },
    { "kind": "rollup", "total": "Order.totalAmount.amount", "parts": "OrderLine.total.amount" }
  ],
  "givens": [ { "entity": "Product", "csv": "products.csv" } ]
}
```

| Kind | Pins | Exactness |
|---|---|---|
| `curve` | SUM(measure) per period | to the cent, by construction |
| `total` | SUM(measure) overall | to the cent |
| `share` | rows per category of an enum or boolean | exact integer counts |
| `mix` | rows ending in each state of a machine | exact integer counts, every row reached its state by a valid path |
| `rate` | rows satisfying `field = value`, overall or per period | exact integer counts |
| `rollup` | parent total = Σ child measure | to the cent, per parent |

Everything else comes from the `.domain`: bounds, enums, FK cardinality, state
machines (which also drive timestamps, event and command logs, and which
lifecycle fields stay null), equality invariants (`payment.amount = order.total`
is derived, `total = price × quantity` is solved for an integer factor), and
conditional invariants (`if method = bankTransfer { total >= 50 }` restricts which
rows may take that category).

## Principles

- **Domain invariants are hard; outcomes bend or the run refuses.** A scenario that
  needs 200 orders summing to 100 when every order is at least 1 is a compiler
  error naming both declarations and the arithmetic, not a warning.
- **Facts, not measurements.** Every certificate question is derived from a
  declaration before or while rows are generated, never read back from the data.
  DuckDB, which shares no code with the generator, answers it.
- **Anchored randomness.** Each generation site draws from its own seeded stream.
  Adding an outcome or a column leaves every other column byte-identical, so
  fixtures can live in git and diffs stay readable.
- **The LLM never writes a row.** A skill may write the scenario; the engine is a
  deterministic program.

## Every example domain passes

`test/examples.test.ts` runs the starter scenario of each specy-skill example
through check, generate and certify, and pins the warnings it may raise. The
fixtures are the parsed JSON under `test/fixtures/domains` (`npm run sync:fixtures`
regenerates them from a sibling specy-skill checkout).

| Example | Entities | Rows | Hard questions | Advisory | Warnings |
|---|---|---|---|---|---|
| all-constructs | 3 | 871 | 24/24 | 0/0 | SYN-W006 |
| business-loan | 11 | 2573 | 86/86 | 6/6 | SYN-W008 |
| driver-management | 3 | 1140 | 36/36 | 2/2 | |
| geolocation-routing | 2 | 200 | 16/16 | 0/0 | SYN-W002 |
| orders | 5 | 1887 | 67/67 | 2/2 | SYN-W007 |
| payment | 5 | 2300 | 69/69 | 2/2 | |
| retail-media | 53 | 6104 | 160/160 | 5/5 | SYN-W002, SYN-W006 |
| ride-management | 5 | 1744 | 60/60 | 4/4 | |
| rider-management | 1 | 1000 | 26/26 | 0/0 | |
| shared | 0 | 0 | 0/0 | 0/0 | SYN-W009 |
| url-shortener | 14 | 4561 | 88/88 | 0/0 | SYN-W002, SYN-W006 |

Warnings are the honest edge of the certificate, each one a construct synthy
handles by a documented fallback rather than silently:

| Code | Meaning |
|---|---|
| `SYN-W002` | a machine without a datetime field: a synthetic `_at` column carries the start instant |
| `SYN-W006` | a machine without an enum field covering its states: a synthetic `_state` column carries the final state |
| `SYN-W007` | a transition precondition on another entity's state is reported, not enforced (walks are independent until M4) |
| `SYN-W008` | two entities reference each other; the optional side is filled once both tables exist, from the row that points back |
| `SYN-W009` | the scenario declares no population (a model of value types and enums only) |

A machine whose states match an enum's members by name or by case (`Submitted`
for `submitted`) stores the enum literal; the certificate checks the stored value.

## Performance

`npm run bench -- 100000` generates 100 000 orders with their lines, payments and
the three log tables, 1.76 million rows, in about 5.6 s on an M-series laptop
(≈310 000 rows/s) with a 1.4 GB heap; no Node flag needed. The CI workflow runs the
same benchmark with a 30 s budget on a shared runner.

## In the browser

```bash
npm run build          # tsc, then dist/bundle/synthy.js (IIFE, window.Synthy), synthy.mjs (ESM), demo.html
```

```html
<script src="synthy.js"></script>
<script>
  const report  = Synthy.check(domainJson, scenario);                 // conflicts + plan, as the user types
  const dataset = Synthy.generate(domainJson, scenario);              // pure; nothing fetched
  const engine  = await Synthy.createBrowserEngine();                 // DuckDB-wasm from jsDelivr, or pass { bundles }
  const cert    = await Synthy.certify(dataset, engine);
  const zip     = Synthy.datasetArchive(dataset, { certificate: cert, scenario });   // the CLI's output folder, zipped
</script>
```

Also there: `starterScenario(domain)` (a feasible first scenario derived from the
model), `estimateRows(summary)` and `capsConflict(summary)` (the in-browser cap,
50 000 rows, as a `SYN-E020` conflict pointing to the CLI), `parserCompatibility(domain)`,
`datasetFiles`, `zipStore`. ESM consumers import `specy-synthy/browser`; the raw
bundles are under `specy-synthy/bundle/*`. `dist/bundle/demo.html` is a bare harness page.

The Specy app (`specy-skill/ui`) vendors `dist/bundle/synthy.js` next to the
Langium parser built for the browser (`specy-domain` `npm run build:browser`), so
a `.domain` is parsed in the page by the CLI's own parser. `test/browser.test.ts`
runs the bundle in Chromium and checks the CSV bytes equal Node's for the same
seed; `test/app.test.ts` drives the app's tab end to end when `../specy-skill`
is checked out next to this folder.

## Library use

```ts
import { generate, certify, check, datasetFiles } from 'specy-synthy';
import { createNodeEngine } from 'specy-synthy/verify/node';      // or createBrowserEngine from 'specy-synthy/verify/browser'

const dataset = generate(domainJson, scenario);                   // pure, runs in the browser
const engine = await createNodeEngine();
const certificate = await certify(dataset, engine);
const files = datasetFiles(dataset, { certificate, scenario, format: 'json' });   // what generate writes
```

`check(domain, scenario)` returns conflicts and a plan summary without generating
anything; the Specy app shows it while the user edits the scenario.

## Known limits (v0.2)

- Walks are independent per entity: a precondition on another entity's state
  (`Payment.status = captured` before shipping) is reported, not enforced.
- Only `Entity.field = literal` and boolean predicates for rates; one time axis per entity.
- Curves and totals need a `count` population; use a rollup to reach children.
- Invariants synthy cannot read are listed as warnings and are neither enforced nor checked.
- A deferred reference (SYN-W008) takes the row that points back, or a random target
  when nothing does; it does not reason about cardinality beyond 0..1.
- Scenario is JSON; `.synth` DSL, EBNF and tree-sitter grammar are not written yet.
- In the browser, the whole dataset lives in memory and DuckDB-wasm is fetched from
  jsDelivr (about 36 MB) the first time a certificate is verified; above 50 000 rows
  the page refuses and points to the CLI.

## Layout

```
src/domain     types for the parsed .domain JSON, DomainIndex, expression AST, parser version pin
src/scenario   scenario model, loader, starter scenario
src/check      conflicts, soundness and feasibility
src/engine     plan, apportionment (exact splits), walks, values, generate, facts, row estimate
src/verify     questions from facts, SqlEngine, DuckDB adapters (node, browser), certificate
src/emit       dataset, CSV, JSON rows, zip (store-only), the output file bundle shared by CLI and browser
src/cli.ts     the command line; src/browser.ts the browser entry (bundled into dist/bundle)
browser/       demo.html harness page
scripts/       build-browser (esbuild), bench, sync-fixtures
test/          vitest suites: engine, property tests, every example domain, CLI, DuckDB certificate,
               Chromium (bundle, Specy app tab); fixtures/domains holds the parsed examples
examples/      orders domain (parsed) and scenario
.github/       CI: typecheck, build, tests in Chromium, benchmark, pack
```

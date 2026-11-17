# specy-synthy

Individuals for a Specy `.domain` model. Every entity, aggregate, value type, enum, reference,
state machine and invariant the model declares becomes rows that are instances of it: a
`Customer` with an `EmailAddress` that matches its pattern, an `Order` whose `Money` total is the
sum of its `OrderLine`s, whose `OrderLifecycle` was walked step by step to the state it carries,
and whose `Payment` was captured before it was confirmed, because the model says so.

The model is the source of truth for structure and behaviour. A scenario (`.synth`) adds only what
the model cannot say: how many, over which period, which mix of states, which totals. Synthy
manufactures rows that satisfy both at once, writes the answer key before the rows, and proves
the result with a certificate that DuckDB verifies independently.

```
.domain  ──┐
           ├──► check ──► generate ──► tables + facts ──► certify (DuckDB) ──► certificate.json
.synth   ──┘
```

## From the model to individuals

Take the `Order` aggregate as `examples/orders/orders.domain` declares it (abridged):

```
value Money {
    fields {
        amount : decimal min(0)
        currency : string default("EUR") maxLength(3)
    }
}

value EmailAddress {
    fields { value : string pattern("^[^@]+@[^@]+\\.[^@]+$") }
}

entity Order :: "A customer order" {
    identity id : uuid
    fields {
        status : OrderStatus default("draft")
        totalAmount : Money
        shippingAddress : Address
        placedAt : datetime optional pastOrPresent
        confirmedAt : datetime optional pastOrPresent
        …
    }
    references {
        customer : Customer 1..1
        lines : OrderLine 1..N
    }
    operations {
        machine OrderLifecycle {
            [*] --> draft on "Place a new order"
            draft --> confirmed on "Confirm an order after payment"   // precondition: Payment.status = captured
            confirmed --> shipped on "Ship a confirmed order"
            …
        }
    }
    invariants { totalAmount.amount >= 0 … }
}
```

`synthesis generate examples/orders/orders.synth` makes 1 200 orders of it. One of them, across the
tables it touches:

```
Order.csv            id 7f3d1ee2-…   status delivered   totalAmount_amount 1380.46   totalAmount_currency EUR
                     shippingAddress_street "56 School Lane"   _city Belfast   _zipCode "BT5 7PJ"   _country GB
                     placedAt 2025-06-07 22:56:42   confirmedAt 06-08 03:12:14   shippedAt 06-10 22:42:05   deliveredAt 06-11 12:25:27
                     customer_id 7a7cd291-…
OrderLine.csv        order_id 7f3d1ee2-…   position 1   productId 67f14a04-…   quantity 2   productPrice_amount 690.23   total_amount 1380.46
Payment.csv          order_id 7f3d1ee2-…   amount_amount 1380.46   method paypal   status captured   processedAt 2025-06-08 03:04:25
Customer.csv         id 7a7cd291-…   name "Ava Harrison"   email_value ava.harrison712@example.net   status active
                     shippingAddress 111 West Street, London SW11 6PF, GB   createdAt 2025-05-08 07:02:13
synthy_transitions   [*] → draft 06-07 22:56:42 · draft → confirmed 06-08 03:12:14 · confirmed → shipped 06-10 22:42:05 · shipped → delivered 06-11 12:25:27
```

Everything in those rows is there because a declaration asked for it. The `Money` value type is an
instance inside the row, one column per member, `min(0)` and `maxLength(3)` held. The two `Money`
amounts agree with the line's `2 × 690.23` because the model derives the total. The payment was
captured at 03:04 and the order confirmed at 03:12, because `Confirm an order after payment` has the
precondition `Payment.status = captured`. The customer was created a month before her order and is
`active`, because `Place a new order` requires it. Belfast goes with `BT5 7PJ` and London with
`SW11 6PF` because the row's persona is drawn once, from one place.

Construct by construct:

| Specy construct | What synthy generates | Where it lands |
|---|---|---|
| `entity`, aggregate root, with `identity id : uuid` | one individual per row, as many as the scenario's population says (`Order.count = 1200`) or as many per parent as a `per` population says; a fresh identity each | a table named after the entity, column `id` |
| `fields { x : T }`, `required`, `optional`, `default` | a value of the type on every row, null only where the field is optional | a typed column (`int`, `decimal`, `boolean`, `uuid`, `date`, `datetime`, `string`, `json`) |
| a value type as a field (`totalAmount : Money`) | an instance of the value type inside the row: each member a column, its constraints held, nested value types flattened too | `totalAmount_amount`, `totalAmount_currency`; the manifest's `path` says which value type they came from |
| a value type that names a concept (`EmailAddress`, `Iban`, `Siret`, `Percentage`, `Money`) or carries a `pattern` | an instance of the concept, not a string shaped like one: the row's own person's email, an IBAN of the row's country that passes mod-97, a SIRET that passes Luhn and agrees with the row's SIREN | the column; the certificate asks the pattern, the lengths and the check digits ([Typed values](#typed-values)) |
| `enum` field (`status : CustomerStatus`) | one member per row, in the mix the scenario declares or spread otherwise, stored as its literal | a string column; the manifest lists the members under `values` |
| `enum X of ValueType` (declared instances) | the instances become the vocabulary of that value type's columns; given rows supply them | the columns of the fields typed `X` |
| `references { customer : Customer 1..1 }` | a reference that resolves: the row points at a `Customer` generated before it, and the cardinality is met on both sides | a `customer_id` column with `role: fk` and `target: Customer` |
| an owned collection of value types (`lines : OrderLine 1..N`) | one individual per element, `per` its owner, between 1 and N of them as declared | a table of its own with `order_id` and `position` |
| `machine OrderLifecycle` | every row walks a valid path from `[*]`, step by step and in time, to the state it ends in; the scenario's mix of final states is exact; the fields its transitions set (`confirmedAt`, `shippedAt`) are set when they fired | the `status` column (`role: state`); every step in `synthy_transitions` |
| operations and their preconditions | a transition fires only where its preconditions hold, including those that read another row (`Payment.status = captured`, `Customer.status = active`); every command is logged, and for each precondition **rejected commands** are sent where it is false, for the implementation under test to refuse | `synthy_commands`, `synthy_rejections` |
| events, reactions, temporal events | every event a transition emits, with the command that caused it; a reaction's command follows its trigger within the latency; a deadline fires when it passes | `synthy_events` with `caused_by` |
| `invariants` on the row, on a state, `every x in lines { … }` | repaired row by row until they hold; alert-level invariants may be broken by design and are reported instead | the rows; a hard or advisory question each |
| derivations (`total = sum(lines.total)`, `a = b × c`, `x = parent.y`) | solved: the parent's value is the sum, the product, the parent's | rollup, product and equality questions |
| field constraints (`min`, `max`, `minLength`, `maxLength`, `pattern`, `unique`) | values within; distinct where `unique` | bounds, length, pattern and distinct-count questions |

Nothing is added to the domain language: synthy reads the model as `specy-domain parse` emits it.
The construct-by-construct account, including what is reported when a construct cannot be made to
hold, is in [What synthy enforces](#what-synthy-enforces); every example domain shipped with specy-skill,
eleven of them up to 53 entities, runs this loop ([table](#every-example-domain-passes)). The same individuals
can be drawn one at a time in a project's unit tests: `synthesis codegen` writes them as fast-check arbitraries
([Generators from the model](#generators-from-the-model)).

The answer key exists before the data does. `SELECT SUM(amount) WHERE month = '2025-03'`
has a known result the moment you write `2025-03: 210000`, and your dbt model,
Spark job or dashboard tile either returns it or has a bug.

## Status

v0.12.0. Every example domain shipped with specy-skill, from the five-entity orders
model to the 53-entity retail-media one, runs the whole loop with a derived starter
scenario and passes its certificate ([table below](#every-example-domain-passes)).
Scenarios are written in **`.synth`**, a Specy-style language whose grammar, metamodel
and language server live in specy-skill: every entity, field, state and enum member a
scenario names is resolved against the `.domain` in the editor, with the planner's
conflict codes raised before any row exists. The same scenario is stored as **JSON or
YAML** too: one document in three encodings, described by a published JSON Schema and
converted between them without loss, so programs and language models can write
scenarios without learning the language. The Specy app has a **Synthetic data**
tab that parses the `.domain` and the `.synth` in the page, checks the scenario as you
type, imports and downloads it in the three encodings, generates, verifies with
DuckDB-wasm and downloads the same files the CLI writes.

The generator now honours most of what a `.domain` says about behaviour, and states
the rest ([What synthy enforces](#what-synthy-enforces)):
- a transition fires only when its preconditions hold, including those that read another
  row (a payment is captured before its order is confirmed);
- a reaction's command follows the event that triggers it;
- a temporal event fires when its deadline passes;
- rejection-level invariants are repaired row by row.

Each precondition also gets **rejected commands**: commands sent where the condition is
false, which the implementation under test must refuse.

An agent can now drive the whole loop ([For agents](#for-agents-skills-and-the-mcp-server)):
- two Specy skills: `specy:synth-design` turns "give me a bad quarter" into a scenario that checks,
  and `specy:domain-build-fixtures` puts the certified data into a project's tests;
- `synthesis mcp`, a Model Context Protocol server with `check`, `generate`, `certify` and
  `explain_conflict` among its tools.

The certificate travels with the data: `synthesis export` writes dbt seeds with one singular test per
question, or test resources for Java, TypeScript and Clojure next to a `load.sql` any DuckDB client
runs ([Fixtures in a project](#fixtures-in-a-project)). Requirement ids flow from the scenario and
from the domain onto the questions, and `traceability.json` maps each requirement to its fixtures
and questions ([Requirement traceability](#requirement-traceability)).

The data now reads like a business without costing conformance ([Realism within bounds](#realism-within-bounds)):
- **givens**: a real catalogue or master data flows through unchanged, checked against the model
  cell by cell, with the columns it leaves out generated around it, and a certificate question
  that asks every supplied value arrived unchanged;
- **vocabulary**: locale packs shipped as data files, and word lists for single text fields, so a
  row's name, email, address and phone come from one person in one place, and swapping packs
  changes text columns only;
- **distributions**: lognormal and Zipf hints (skewed prices, best sellers, regulars) that shape
  values without ever moving an outcome;
- **conditional rules and grammars** (M11): a rule with `when` holds where one field of the row, or
  of its `per` parent, equals a value, so a row is drawn attribute by attribute (the currency follows
  the country, five-star products cost more, cancelled orders paid by bank transfer); `among` draws
  fixed values, equally likely or by weight; a Tracery-style grammar composes a text field, written
  once as data and expanded per row by the engine ([Realism within bounds](#realism-within-bounds));
- **realism through references** (M13): a copy through a declared reference (`Order.shippingAddress
  from Order.customer.shippingAddress`), and conditions and grammars that read a referenced row's
  field, drawn after the reference is chosen and certified through the join;
- **plausibility**: a third section of the certificate, never gating. Referenced rows are created
  first (customers before their orders), and steps are no longer crowded before the snapshot.

Values are now instances of what the model names them ([Typed values](#typed-values)): an `Iban` value
type yields IBANs that pass mod-97, a `siret` field SIRETs that pass Luhn and agree with the row's
SIREN and VAT number, and the certificate asks every `pattern`, `minLength` and `maxLength` of the
model, and every check digit, as a hard question DuckDB answers. Nothing is added to the domain
language: the value type's name and constraints say it, and a scenario binds a kind where they do
not (`AccountNumber as iban`).

The certificate is now an asset of its own ([The certificate as an asset](#the-certificate-as-an-asset)).
The output folder has a frozen format, described by three published JSON Schemas. The certificate records
the SHA-256 of every file its answers hold for, and the manifest those of the files the data was made from.
`verify.py`, written into every folder, re-verifies the certificate with Python and DuckDB alone, no synthy.
`synthesis export` also writes Parquet, a PostgreSQL script, and an **evalpack**: the questions as a text-to-SQL
test with gold answers and a scorer. `report.md` shows how the data looks, column by column, apart from
whether it conforms.

The individuals can also be drawn in a project's own tests, without synthy
([Generators from the model](#generators-from-the-model)): `synthesis codegen` emits one fast-check arbitrary,
one type and one check per value type and entity, with the kinds, constraints, derivations and invariants an
individual holds on its own, weighted by the scenario. The emitted code depends on fast-check alone.

M10 was the last numbered milestone; the backlog is in [ROADMAP.md](ROADMAP.md).

## Try it

```bash
npm install && npm run build
node dist/cli.js starter  examples/orders/orders.domain --format synth > first.synth   # a feasible first scenario
node dist/cli.js check    examples/orders/orders.synth                                 # the domain comes from domain-source
node dist/cli.js check    examples/orders/orders.synth.yaml                            # the same scenario as YAML
node dist/cli.js convert  examples/orders/orders.synth --to yaml                       # .synth, JSON, YAML: any direction
node dist/cli.js generate examples/orders/orders.synth --out out
node dist/cli.js generate examples/orders/catalogue.synth --out shop                   # a real catalogue, French customers, best sellers
node dist/cli.js verify   out                                                          # re-verifies from the files alone
python out/verify.py                                                                     # the same with Python and duckdb, no synthy
node dist/cli.js export   out --to dbt --dest my-dbt-project                           # seeds + one dbt test per question
node dist/cli.js explain  SYN-E017                                                     # the rule behind a code, with an example
```

| Command | Does | Flags |
|---|---|---|
| `check [<domain>] <scenario>` | soundness and feasibility, prints the plan | `--json` |
| `generate [<domain>] <scenario>` | tables, facts, questions, certificate into `--out` | `--out DIR` `--seed S` `--format csv\|json` `--no-verify` `--dry-run` `--json` |
| `verify <out-dir>` | re-runs every question of `questions.json` against the table files (CSV, JSON or Parquet), rewrites the certificate with their digests and the report | `--json` |
| `trace <out-dir>` | the requirement → fixture → question map | `--json` |
| `export <out-dir>` | re-certifies, then writes the fixtures where a stack reads them | `--to files\|dbt\|edn\|postgres\|parquet\|evalpack` `--dest DIR` `--format csv\|json` `--prefix P` `--force` `--json` |
| `codegen <domain> [<scenario>]` | emits generators of individuals (one arbitrary and one check per value type and entity) for a project's tests | `--to fast-check` `--dest DIR` `--json` |
| `explain <code>…` | a code's rule, usual causes, what to change, a before/after | `--all` `--json` |
| `mcp` | a Model Context Protocol server on stdio | `--parser PATH` |
| `convert <scenario>` | the scenario in another encoding, canonical | `--to synth\|json\|yaml` `--out FILE` `--schema URI` `--no-schema` `--modeline PATH` |
| `starter <domain>` | a feasible scenario derived from the model: one population per entity, children per parent | `--format synth\|json\|yaml` `--schema URI` `--modeline PATH` `--seed S` `--count N` `--reference-count N` `--months N` |

`<scenario>` is one document in three encodings: `.synth`, JSON (`.synth.json`) or YAML
(`.synth.yaml`). Each names its model (`domain-source` in `.synth`, the `domain` key in
JSON and YAML), resolved next to the scenario, so `<domain>` may be omitted. When that
`.domain` is missing, or no parser is reachable, synthy reads the parsed model next to it
(`orders.domain.json` or `.yaml`). A `.synth` is parsed by `specy-synth`, the Langium CLI
that ships next to `specy-domain` in specy-skill; synthy finds it where it finds the domain
parser, and without one reads the parsed copy next to the scenario (`rules.synth.json` or
`.yaml`) when there is one. JSON and YAML need nothing but synthy.

`generate` writes one table per row source. The four log tables are:
- `synthy_transitions`: every step of every walk.
- `synthy_events`: every event, whether a transition emitted it, it was recorded as a
  transition's cause, a deadline fired it, or an operation run by a reaction emitted it.
  `caused_by` names the command or the reference event behind it.
- `synthy_commands`: every command. `caused_by` names the event a reaction answered.
- `synthy_rejections`: commands that must be refused. Each names its precondition, the reason
  the domain declares, the error event, the state the row stood in, and the arguments that
  break it. It is sent from a state where its operation applies (`in_source_state` true), so the
  precondition is what refuses it. The exception is a precondition that only restates the row's
  state (`status = authorized` on a transition from `authorized`): it is also sent from other
  states, where the state machine refuses it just as well (`in_source_state` false).

The questions (`questions.json`, `questions.sql`) and `certificate.json` sit next to them, with
`load.sql` (the DuckDB statements that load every table with its exact types, one per line),
`verify.py`, `report.md` and `traceability.json`. `manifest.json` describes each column:
- its type, and whether it is nullable;
- its role (`identity`, `fk`, `state`, `clock`, `field`);
- its path inside the entity when it flattens a value type (`totalAmount_amount` is
  `["totalAmount", "amount"]`);
- the entity a foreign key points at;
- the values an enum or a machine allows.

See [The certificate as an asset](#the-certificate-as-an-asset).

Human output goes to stderr. With `--json`, stdout carries one JSON document: the
report for `check`, the run summary with the certificate for `generate`, the
certificate for `verify`; `starter` and `convert` without `--out` print the scenario. A
failure under `--json` is a document too, `{ ok: false, error: { code, message, problems } }`,
with the conflict code when there is one (`SYN-E022` for a malformed scenario document). A `.synth`
the parser refuses comes back the same way, each diagnostic a located problem
(`3:9 [error SYN-E001] 'Oder' is not an entity … Did you mean 'Order'?`). Exit codes are
stable: **0** done, **1** the declarations cannot all hold (a conflict, an
infeasible generation, a failed certificate), **2** usage or input problem,
**3** unexpected error.

The domain input is the JSON (or YAML) that `specy-domain parse` emits, version **1.1.0 or
newer**: it stamps `parser: { name, version }` on its output and carries the `kind`
discriminators the expression reader needs. Older or unknown output is refused
(`SYN-E021`) rather than certified against misread invariants. Pass a `.domain`
file directly when the parser is reachable (`--parser`, `$SPECY_DOMAIN_CLI`, or
`../metamodels` next to the working directory).

### A three-order teaching example

`examples/orders/teaching.synth` is the orders model at a size you can read instance by
instance: two customers, three products, three orders in three different final states
(delivered, confirmed, cancelled), one to three lines and exactly one payment each, a fixed
seed, one month of horizon. It is the example the object diagrams in the Specy app are drawn
from, and `teaching.synth.json` next to it is its parsed copy (`npm run sync:fixtures` re-makes it).

```bash
node dist/cli.js check    examples/orders/teaching.synth                               # sound and feasible at these counts
node dist/cli.js generate examples/orders/teaching.synth --out teaching                # 3 orders, 5 lines, 3 payments, 15 transitions
node dist/cli.js verify   teaching                                                     # hard 108/108, advisory 4/4
```

The mix `delivered: 34%, confirmed: 33%, cancelled: 33%` over three rows is one order in each
state, exactly; the share of payment methods gives one of each; the rollup makes each order's
total the sum of its lines. A `rate Customer.status = active : 100%` keeps both customers able
to place an order, which "Place a new order" requires: with two customers and no such rate, a
seed could draw neither active and leave the orders nowhere to go. `individual(dataset, 'Order', id)`
([Library use](#library-use)) returns each order with its lines, its customer, its payment and
its walk as one nested object.

## For agents: skills and the MCP server

The engine is a deterministic program; an agent writes scenarios and never rows. Two skills of the
`specy` Claude Code plugin (specy-skill) carry that rule:

| Skill | From | To |
|---|---|---|
| `specy:synth-design` | a `.domain` and prose ("give me a bad quarter", "French customers and our real catalogue") | a `.synth` that `check` finds sound, then on request a certified dataset; the skill reads the model, turns the prose into figures, writes the scenario, maps the user's files as givens, writes word lists of single values (never rows), and runs the check loop |
| `specy:domain-build-fixtures` | a scenario and a project (dbt, Java/Spring, TypeScript/NestJS, Clojure) | the data where the project's tests read it, the certificate as tests of the project's runner, loaders, tests that the code refuses the refused commands, and a `fixtures.report` |

Both drive synthy through its CLI (`--json` everywhere) or through its MCP server:

```bash
claude mcp add synthy -- node /path/to/specy-synthy/dist/cli.js mcp     # or: npx -y specy-synthy mcp, once published
```

| Tool | Does |
|---|---|
| `check` | soundness and feasibility: `{ ok, conflicts, summary }` as `synthesis check --json` gives it, or `{ ok: false, diagnostics }` for a `.synth` that does not parse |
| `generate` | rows, questions, certificate, `load.sql` and the traceability map into a folder; answers with the failed questions only |
| `certify` | re-runs a folder's questions, as a stranger would |
| `explain_conflict` | a code or a conflict as `check` returned it: the rule, the causes, what to change, a before/after |
| `starter`, `convert` | a feasible first scenario; the same scenario in another encoding |
| `trace`, `export` | the requirement map; the fixtures for a stack |

It also serves the scenario JSON Schema (`synthy://schema/synth-scenario.json`) and the codes
(`synthy://codes`) as resources, and tells the client how to work in its instructions. The server
speaks the protocol's stdio transport (versions 2024-11-05 to 2025-11-25) without an SDK;
`test/mcp.test.ts` drives it with the official client.

Every conflict code has an entry in `src/check/codes.ts`: its rule, usual causes, what to change,
and a before/after written against the orders example that `test/codes.test.ts` runs through the
parser and the planner. The language server raises the same codes, unresolved names included.

## Fixtures in a project

`synthesis export <out-dir>` re-certifies a folder, refuses it when the certificate fails (`--force`
overrides), and writes it where a stack reads test data:

| `--to` | Writes | Verified with |
|---|---|---|
| `dbt` | `seeds/synthy/<seed>.csv` with their `column_types`; `tests/synthy/synthy_qNNNN.sql`, one singular test per question (hard: `error`, advisory: `warn`, tagged `synthy`); `synthy/` with the manifest, questions, certificate and map | dbt-duckdb: 114 tests pass and 1 warns on the orders example, exactly the certificate; a tampered seed fails the matching tests |
| `files` | the tables (`--format csv\|json`), `load.sql`, questions, certificate, map | JUnit 5 + DuckDB JDBC, vitest + `@duckdb/node-api`: one test per hard question, all passing |
| `edn` | the same, plus `edn/<Entity>.edn` (maps with `#uuid`, `#inst`, `12.50M`) and `edn/questions.edn` | clojure.test + DuckDB JDBC |
| `postgres` | the CSV folder, plus `postgres.sql`: `CREATE TABLE` (identities as primary keys) and batched `INSERT`s in one transaction, for `psql -f` or a Testcontainers init script | loaded into PostgreSQL 17: row counts, sums and types as certified; the questions stay DuckDB SQL, `verify.py` runs them on the CSVs |
| `parquet` | `<Table>.parquet` written by DuckDB, `load.sql` reading them | `synthesis verify` and `verify.py` re-verify the Parquet folder |
| `evalpack` | a text-to-SQL test of the certified questions ([below](#evalpack)) | `run.py --gold` scores every gold answer |

Every folder `export` writes (but the dbt project) carries `verify.py`, and its certificate records the
SHA-256 of the exported files. The harnesses themselves live in the `domain-build-fixtures` skill, one per stack. They need DuckDB
and the files, not synthy: run `load.sql` after `SET file_search_path = '<folder>'`, then each
question, and compare with synthy's rule (numbers within 1e-9, the rest as text). `test/export.test.ts`
checks on every example domain that each dbt test fails exactly when its certificate question fails.

## Generators from the model

`synthesis generate` makes populations. A unit test or a property test often needs one valid individual,
and projects write factories for that by hand, which drift from the model: a `Money` factory that forgets
`min(0)`, an email that no longer matches its pattern. `synthesis codegen` writes those generators from the
model instead, with everything the planner already knows about each field:

```sh
synthesis codegen examples/orders/orders.domain examples/orders/orders.synth --to fast-check --dest test/generators
```

```
test/generators/
  arbitraries.ts        one type, one arb<Name>() and one check<Name>() per value type and entity
  kinds.ts              the runtime: personas, numbers, dates, and the kinds the model uses, each a generator and a validator
  vocabulary.ts         the scenario's pack cut to what a generator needs; the currency, as-of and horizon
  arbitraries.test.ts   a vitest property test: 1 000 draws of each arbitrary pass its check
  README.md             what is carried, what is not, and how to use it
```

The emitted module depends on [fast-check](https://fast-check.dev) alone. The `OrderLine` of the orders
example comes out as (abridged):

```ts
export function arbOrderLine(p?: k.Persona): fc.Arbitrary<OrderLine> {
    return (p ? fc.constant(p) : k.arbPersona())
        .chain(p =>
            fc.record({
                productId: k.uuid(),
                quantity: k.uniformNumber(1, 1000, 0),          // quantity : int min(1) max(1000)
                productPrice: arbMoney(p),
                total: arbMoney(p),
            }, { noNullPrototype: true }),
        )
        .map(o => { /* total.amount = productPrice.amount * quantity */ … })
        .filter(o => k.cmp(">", o.quantity, 0));               // positiveQuantity
}
```

and `arbOrder()` draws an order whose `status` follows the scenario's mix, whose `lines` are one to five
`OrderLine`s and whose `totalAmount` is their sum (the scenario's rollup), with a `customerId` that is a
fresh uuid or one of the ids the test passes: `arbOrder({ customerId: existingIds })`.

What one individual carries, as the spec (`src/codegen/spec.ts`) reads it off the plan:
- the shape: fields, nested value types, owned collections within their cardinality, references as ids;
- the constraints: bounds, lengths, patterns (`fc.stringMatching`), `required`/`optional` at the scenario's null rate;
- the kinds: an `Iban` value type gives IBANs that pass mod-97, an `EmailAddress` the persona's email, a
  `Siret` one that agrees with the persona's SIREN; the same inference and bindings as `generate`;
- one persona per individual, so a customer's name, email and address agree; a value type takes it as a
  parameter (`arbEmailAddress(p)`), and `arbOrder({ persona })` makes several individuals agree;
- the scenario's weights (a mix of states, a share of an enum) and distribution hints (`lognormal`, `zipf`);
- the derivations the individual holds on its own (`total = price × quantity`, an aggregate's sum over its
  lines) in a `map` after the draw, and its rejection-level invariants as a `filter`; both are also in the
  `check`, so the two cannot drift apart.

What it does not carry is said in each arbitrary's doc comment and the README, never dropped in silence:
exact population mixes and curves; a lifecycle walked step by step with the instants it sets (the state is
drawn in the mix, the dates are independent); preconditions and invariants that read another row
(`Payment.amount = order.totalAmount`); `unique` across draws; alert-level invariants, which the check reports
as `alert: …` and the filter leaves alone, since the model lets the data break them.

The emitted kinds agree with synthy's: `test/codegen.test.ts` draws from every emitted kind and runs
synthy's validators over the values, and feeds synthy's generators to the emitted validators, over the eight
packs. On the orders example, the emitted module type-checks with `strict` and `noUnusedLocals` against
fast-check alone, 1 000 draws of each of its eight arbitraries pass the emitted checks and synthy's own
validators, and its property test passes under vitest in a project that has fast-check and vitest installed
and nothing else. The eleven example domains all emit modules whose every arbitrary draws (a value type
that holds itself, directly or through a list, is left empty, with a note).

One target for now, `fast-check`; the spec is language-neutral, and jqwik (Java) and test.check (Clojure)
are emitters still to write. The MCP server has the same `codegen` tool.

## Requirement traceability

Requirement ids reach the questions from two sides:
- the scenario: an outcome's `satisfies [REQ-…]`, and the scenario's own list;
- the domain: the `satisfies` of the operation whose precondition a question checks (or of the
  precondition itself), of an invariant, a reaction, a temporal event or an agreement.

`traceability.json`, written by `generate` and refreshed by `verify`, `export` and `trace`, turns
them around. For each requirement it lists:
- the declarations citing it;
- the tables holding the evidence, as files relative to the folder (or to the dbt project);
- the questions, and what the certificate answered.

Each requirement gets a status: `verified`, `failed`, `advisory` (only advisory questions) or
`unverified` (no certificate yet). When the scenario declares `requirements-source`, synthy reads the
`.sysreq` for titles. Requirements no question covers are then listed as `uncovered`, and ids the
file does not declare as unknown. `synthesis trace <out-dir>` prints the map as a table.

## The certificate as an asset

A folder synthy writes describes itself and can be re-verified by anyone, without synthy:

```
synthy-out/
  Order.csv …               the tables (CSV, JSON rows, or Parquet after an export)
  manifest.json             tables and columns (type, role, path in the entity, allowed values), inputs with their SHA-256, the plan
  questions.json            one question per fact: gold SQL, expected answer, tier, and its plain form (ask)
  certificate.json          every answer and verdict, and the SHA-256 of every table file and of questions.json
  verify.py                 re-verifies the certificate with Python and DuckDB alone
  load.sql, questions.sql   the same for any DuckDB client
  report.md, report.json    how the data looks, column by column (advisory)
  scenario.json, traceability.json
```

**Format 1.** `manifest.json` and `certificate.json` name their JSON Schema in `$schema`
(`https://specy.ai/schemas/synthy-manifest/1.json`, `…/synthy-certificate/1.json`). `questions.json`
stays a bare array, which the fixture code `domain-build-fixtures` generates reads as one; its schema is
`…/synthy-questions/1.json`, and the manifest's `$schema` versions the whole folder. The schemas ship in
`schema/` (`specy-synthy/schema/synthy-certificate.schema.json`). Format 1 is frozen: a later synthy adds
members, never removes or changes one, and a reader ignores members it does not know. synthy reads
folders of format 0 (before v0.9) and refuses a later major.

**Digests.** The certificate records the SHA-256 of every table file and of `questions.json`: the bytes its
answers hold for. `synthesis verify` and `synthesis export` record the bytes on disk. The manifest lists the files
the data was made from, with the SHA-256 of their bytes: the model, the scenario, given rows, a pack, word
lists. Paths are given from the scenario's folder, so `sha256sum` reproduces each digest and no machine's
own directories leak into the folder.

**verify.py.**

```sh
pip install duckdb
python synthy-out/verify.py               # or: python verify.py <folder> [--json] [--ignore-digests]
```

The script first checks every file against its recorded digest. It then loads the tables with the
manifest's types, asks every question, and compares each answer by the certificate's rule. It exits 0 when
the files are the certified ones and every hard question holds, and 1 otherwise.

It needs nothing but the standard library and `duckdb`, and shares no code with synthy. It turns DuckDB's
file access off before asking, so an edited `questions.json` cannot read or write files.

On the orders example, DuckDB 2.0 for Python agrees with DuckDB-wasm 1.5 on all 131 questions. Changing one
order's status in `Order.csv` fails the digest and three hard questions: the status counts, and the
transition log, which no longer ends where the row says.

<a id="evalpack"></a>**Evalpack.** `synthesis export <out-dir> --to evalpack --dest DIR` turns the questions
into a text-to-SQL test. Each hard question with a plain form, whose plain answer DuckDB confirms on the
data, becomes an item:
- `questions.jsonl` for the agent, and `gold.jsonl` (SQL, answer, tolerance) for the scorer, kept apart;
- `schema.sql`: the agent's view, with types and what the model says of each column (references, allowed
  values, value-type paths), and no row counts;
- `run.py` scores with DuckDB alone:
  - `--predictions answers.jsonl` scores a file of answers;
  - `--agent "command"` asks a command each question, as JSON on stdin, and reads its SQL on stdout;
  - `--gold` checks the harness itself.

A sum is asked as an amount, rounded to its decimals (`What is the total total amount of the Order records
with a placed at in March 2025, rounded to 2 decimals?`), not in the certificate's integer units. Free-form
questions are left out: they ask about synthy's own logs, or restate a precondition in SQL. Only the entity
tables travel. The orders example gives 69 questions: 25 aggregate (counts and sums) and 44 integrity (how
many rows break a rule of the model, 0 in certified data).

An agent unrelated to synthy (Claude Haiku), shown only `questions.jsonl` and `schema.sql`, wrote its SQL
without seeing the data and scored 69/69. That says the pack runs end to end. It also says the pack is easy:
the questions name columns almost as the schema does, and an integrity question's 0 can be hit by a wrong
query.

**Report.** `generate` and `verify` write `report.md` (and `report.json`). For every column of every entity
table it gives:
- the null rate and the distinct count;
- for numbers and instants, the range and quartiles, and for numbers the mean;
- for booleans, the share of true;
- for an enum's members or a machine's states, how many rows hold each, and which none hold.

It asserts nothing and never gates: the certificate says whether the data holds what was declared, and the
report shows what it looks like. On the orders example it shows what the certificate cannot see.
`Payment.failureReason` is filled on 81 % of payments, yet only 4.8 % failed: the model does not tie the
field to the state.

## What a scenario declares

```
scenario OrdersH1_2025 :: "Six months of e-commerce orders" {
    domain-source "orders.domain"
    seed 42
    horizon 2025-01-01 .. 2025-07-01

    populations {
        Customer  count 200
        Order     count 1200
        OrderLine per Order 1..5
        Payment   per Order exactly 1
    }

    outcomes {
        curve monthlyRevenue Order.totalAmount.amount by Order.placedAt per month {
            2025-01: 180000
            2025-02: 195000
        }
        mix Order.OrderLifecycle { delivered: 72%  cancelled: 10%  draft: 18% }
        share Payment.method given Payment.status {
            captured: { creditCard: 60%  paypal: 40% }
            refunded: { creditCard: 100% }
        }
        rate Product.available = true : 90%
        rollup Order.totalAmount.amount from OrderLine.total.amount satisfies [REQ-FIN-002]
    }

    givens {
        Product csv "catalogue.csv" { name from "title"  price.amount from "price_eur" }
    }

    vocabulary { locale fr }

    distributions {
        OrderLine.productId zipf 1.1
        Order.customer      zipf 0.8
    }

    options { reaction-latency 30s  rejections 3 }
}
```

The language is defined in specy-skill: the metamodel
([`SYNTH-METAMODEL.md`](../metamodels/src/metamodels/SYNTH-METAMODEL.md)), the grammar
(`synth.ebnf`), the Langium language `specy-synth` whose editor validation resolves every
dot-path against the `.domain` and raises the planner's codes, and a tree-sitter grammar.
`specy-synth parse` turns the text into the document this engine reads
(`examples/orders/orders.synth.json` is that output, `orders.synth.yaml` the same as YAML).
JSON and YAML are first-class encodings of that document, for programs and language models:
the JSON Schema `schema/synth-scenario.schema.json` (owned by specy-skill, shipped as
`specy-synthy/schema`) gives editors completion and errors on unknown keys, and the metamodel's
[Storage formats](../metamodels/src/metamodels/SYNTH-METAMODEL.md#storage-formats) section maps
each clause to its key. Fractions may be written `0.72` or `"72%"`. YAML is read with the 1.2
core schema and refuses duplicate keys, non-core tags and merge keys; writers are canonical,
so synthy and `specy-synth parse` write the same bytes. `printScenario` writes the language
back, so the starter the app shows is the scenario the engine runs. An outcome's `satisfies`
ids travel onto its facts and into the certificate's questions.

| Kind | Pins | Exactness |
|---|---|---|
| `curve` | SUM(measure) per period | to the cent, by construction |
| `total` | SUM(measure) overall | to the cent |
| `share` | rows per category of an enum or boolean | exact integer counts |
| `mix` | rows ending in each state of a machine | exact integer counts, every row reached its state by a valid path |
| `rate` | rows satisfying a predicate over enum and boolean columns (`and`, `or`, `not`, `!=`), overall or per period | exact integer counts |
| `rollup` | parent total = Σ child measure | to the cent, per parent |

A share may be **given** another column of the same rows, the state or a column another
share sets: one split per value. A curve or a per-period rate on a `per` population is keyed
by its parent's clock (`curve Payment.amount.amount by Order.placedAt per month`): each period
holds the children of the parents placed in it. An entity may have **several time axes**: the
first is its clock, the others are date fields the walk does not set, each placed in its
declared periods. `reaction-latency` (default 1 minute) bounds the delay between an event and
the command a reaction issues; `rejections` (default 3) sets the rejected commands per
precondition.

Everything else comes from the `.domain`, as [the table below](#what-synthy-enforces)
details. It includes:
- bounds, enums and FK cardinality;
- state machines, which drive timestamps, the event and command logs, and which lifecycle
  fields stay null;
- the preconditions of the transitions they walk;
- reactions and temporal events;
- equality invariants (`payment.amount = order.total` is derived, and
  `total = price × quantity` is solved for an integer factor);
- row invariants, which are repaired;
- conditional invariants (`if method = bankTransfer { total >= 50 }` restricts which rows
  may take that category).

## Realism within bounds

Conformance first: none of what follows can make a certificate fail, and none of it moves an
outcome. Everything is declared in the scenario and runs identically in the CLI and the browser.

**Givens.** A given supplies rows instead of generating them: a product catalogue, master data
owned by another context (a `read-only entity`), the instances of an `enum X of ValueType`. It is
read against the table synthy would generate: each column takes the file column the given maps to
it (`price.amount from "price_eur"`), or one spelled like its path or column name. Every cell is
coerced and checked like a generated value (type, bound, length, pattern, enum member, required,
unique, the row's invariants), and a problem names the file and the line (`SYN-E023`); an unread
file column is a warning (`SYN-W014`). The columns the file leaves out are generated: identities,
clocks, references, and any outcome on them; a field with a declared `default` takes it. Yes/no
columns may read `oui`/`non`, `ja`/`nein`, `sí`/`no`. A hard question compares every supplied value
of every row with the table. `examples/orders/catalogue.synth` runs the 42 products of
`catalogue.csv` through unchanged.

**Vocabulary.** Text comes from a locale pack, data files under `src/vocab/packs`: `intl` (the
default, a European mix), `en-US`, `en-GB`, `fr-FR`, `de-DE`, `es-ES`, `it-IT`, `nl-NL`, or a pack
file of your own that extends one (`pack "vocab/fr-ch.json"`). A row's name, email, address,
postcode and phone come from one person living in one place of the pack; birth dates are an adult's.
A word list gives one text field its values (`Product.name words "vocab/wines.txt"`); the
`synth-design` skill writes such lists, never rows. Each text value draws from a stream of its own,
so swapping packs leaves every number, date, enum, boolean and identity byte-identical
(`test/realism.test.ts` flips packs and compares).

**Distributions.** `uniform`, `lognormal median m sigma s` and `zipf e` shape numbers, enums,
word-listed text and references (`Order.customer zipf 0.8`: the oldest customers order most; over a
given, the file's first rows are the most popular). On a
column an outcome sums, the shape decides how each sum is split; on a column an outcome sets, it is
refused with a warning (`SYN-W013`). A shape the field cannot take is `SYN-E025`.

**Conditional rules.** A rule with `when` holds on the rows where one field equals a value, the rule
without `when` on the others, so a field's rules are its conditional distribution and a row is drawn
attribute by attribute, the way a tile-based procedural generator draws a cell from the cells next to
it. `Product.price.amount when Product.rating = 5 lognormal median 120` gives five-star products
another median; `Order.totalAmount.currency when Order.shippingAddress.country = GB among [ GBP ]`
makes the currency follow the country; `Payment.method when Order.status = cancelled among
[ bankTransfer: 80%, paypal: 20% ]` reads the `per` parent's state. A condition reads one enum,
boolean, whole-number or text field the row (or its parent) stores itself; the planner orders each
entity's fields once, from the scenario alone, so the conditioning field is drawn first and every
column stays anchored (`test/rules.test.ts`: a rule changes the column it names and nothing else).
Rules that read each other in a cycle are `SYN-E026`. The model still wins: a walked precondition
that pins the field, or a rejection-level invariant the repair pass makes hold (`bankTransferMinimum`
on a small order), takes precedence on its rows, and the certificate says on how many. `among` also
works without a condition (`Product.rating among [ 3, 4, 5 ]`). `examples/orders/rules.synth` runs
all of it.

**Grammars.** A text field that is composed rather than listed (titles, product names, blurbs) takes
a grammar in the Tracery style, a JSON file next to the scenario: each key a symbol, each value a list
of texts in which `#symbol#` names another symbol and `#noun.capitalize#` applies a modifier
(`capitalize`, `capitalizeAll`, `lower`, `upper`, `a`, `s`). `Product.name grammar
"vocab/product-names.json"` expands `origin`; `Product.description grammar "vocab/blurbs.json" by
Product.available` starts from the symbol the row's value names (`true`, `false`, an enum member),
`origin` otherwise. A grammar may name the row's own person and place (`#first#`, `#last#`, `#city#`,
`#region#`, `#country#`) and the pack's words (`#word#`, `#noun#`, `#line#`, `#company#`,
`#number#`), so a title and an email agree. Each expansion draws from the value's forked stream: a
grammar changes its column only. The `synth-design` skill writes grammars, never rows.

**Through a reference.** A row's realism reaches the rows it references. `Order.shippingAddress
from Order.customer.shippingAddress` copies the customer's address, a value type copied whole; the
source crosses exactly one declared reference or entity-typed field, and its type equals the
field's. A condition or a grammar's `by` may read through a reference the same way:
`Order.totalAmount.currency when Order.customer.shippingAddress.country = GB among [ GBP ]`,
`Payment.failureReason grammar "reasons.json" by Payment.order.status`, or a `per` child reading
through its parent's reference. References are chosen after the fields, so the planner marks such
fields, and the fields whose rules read them, as drawn after the reference pass, in the entity's one
static order; a copy is applied after the field's own draw, so every other column keeps its bytes.
Not an inferred key (`productId : uuid`), not two references, not a collection (`SYN-E025`). The
certificate asks a copy through the join (every row carries its target's value, with the
model-override tolerance), and scopes a reference condition's question through it.
`examples/orders/links.synth` runs all of it.

**Rows that predate the period.** `Customer count 300 since 2023-01-01` spreads the customers'
creation from that date, so a quarter does not start with an empty customer base.

**Plausibility.** `certificate.json` has a third section next to hard and advisory questions:
checks with an expected value and a tolerance, reported and never gating. A row reached through a
plain reference is created before the row that names it (synthy picks among rows that exist,
moves a free clock back, or the referencing row's free clock forward), and the check counts what
two lifecycles left out of order. No machine crowds its steps before as-of: an ending that needs an
effect still in flight at the snapshot is used only when the mix requires it. Each distribution
rule is compared with the data where it applies: a conditional rule over the rows its condition
selects (through the parent when it reads one), the default over the rest, and an `among` over the
values it lists. dbt exports them as `warn` tests that honour the tolerance.

## Typed values

A value type of the model names a concept, `EmailAddress`, `Iban`, `Siret`, `Percentage`, and
synthy generates valid instances of it, not strings that look like one. A **kind** is such a
concept with a generator and a validity test (`synthesis vocab kinds` lists them): `email`, `phone`,
`url`, `slug`, `postcode`, `iban`, `bic`, `siren`, `siret`, `vat`, `isbn`, `ean`, `card`, `color`,
`ip`, `plate`, `percentage`, `money`, and `text` for none.

A field gets its kind from, in order:
1. a binding in the scenario's vocabulary: `AccountNumber as iban`, `Customer.contact as phone`;
2. the name of its value type (`EmailAddress.value`, `PhoneNumber.number`), its own name
   (`Company.siret`), or the name of the field holding its value type (`BankAccount.iban :
   AccountNumber`), when the kind's values can satisfy the field's pattern and lengths;
3. its `pattern(...)` alone: strings generated to match it;
4. otherwise the field-name heuristics, which pick words from the pack.

The pattern constrains every kind: a value that does not match is drawn again, then the pattern's
own generator takes over, and a kind reads the country the pattern fixes (`^FR\d{2}…` gives
French IBANs whatever the pack). Otherwise kinds follow the row's persona: its email is its person,
its IBAN, BIC, VAT number and plate are its country's, and its SIREN, SIRET and French VAT number
agree. Values stay harmless: phones in fiction ranges, addresses at example domains, IPs in the
documentation blocks, cards in processor test ranges. A pack swap still changes text columns only.

The certificate asks what the model declares about text, as hard questions:
- every `pattern`, through DuckDB's `regexp_matches`;
- every `minLength` and `maxLength`;
- for kinds with a check digit, that every value has a valid one: IBAN mod-97 (folded nine digits at
  a time), Luhn for SIREN, SIRET, cards and Italian VAT numbers, GS1 for EAN and ISBN, the national
  rules of seven VAT formats.

These checks are written in SQL without lambdas, so any DuckDB answers them, and a test makes them
agree with the JavaScript checks value by value. A given file meets the same definition: an invalid
IBAN in a column typed as IBAN is `SYN-E023`, with `as text` as the way out when the column is not
what its name says.

The planner refuses a binding that cannot apply (`SYN-E024`): an unknown kind, an entity alone, a
field of another sort, a value type with several candidate fields, or a kind none of whose values
fits the field. It warns on a pattern it cannot generate from (lookaround, backreferences,
`\b`, `\p{…}`; `SYN-W016`, and no question is asked about it), and on a name whose kind the
field's constraints rule out (`SYN-W017`).

**Vocabulary from Faker, once.** With `@faker-js/faker` installed (an optional peer dependency),
`synthesis vocab pack --faker pt-BR --out vocab/pt-BR.json` compiles a pack file for any of Faker's
locales, extending the built-in pack of its language, and `synthesis vocab words --faker
commerce.productName --locale fr -n 200 --out vocab/products.txt` writes a word list. Faker never
runs while synthy generates: the files are what the scenario names, so fixtures do not drift with
Faker's releases. A compiled pack pairs cities with postcode shapes at random and takes Faker's
phone shapes, which are not fiction ranges; the built-in packs stay curated.

## What synthy enforces

The invertible subset of the domain metamodel: for each construct, how the generator makes
it hold, which question the certificate asks, and what is reported instead when it cannot.
A hard question gates the certificate; an advisory one is reported only (an alert-level rule,
an agreement, a rule the data may break by design).

| Construct | Generation | Certificate | Otherwise |
|---|---|---|---|
| Field type, `required`, `optional`, enum, `default` | values of the type, nulls only where optional | not null, allowed values | — |
| `min`, `max`, `range`, `x cmp literal` invariants | values within; alert-level bounds may be exceeded by curves | bounds (hard, or advisory for alert) | — |
| `unique` | redrawn until distinct | distinct count | refused when the domain is too small |
| Reference cardinality, `per` populations | exact children per parent within the cardinality | cardinality, foreign keys | — |
| State machine | every row walks a valid path from `[*]`; the mix is exact | the log ends in the row's state; timestamps in order | a machine with no start transition is not walked |
| Precondition on the row's state or on fields its walk sets | paths that break it are never walked | held at every transition it guards | — |
| Precondition on the row's other fields (`= v`, `in`, bounds, `is defined`) | rows that take the transition get values that satisfy it | held | other forms: `SYN-W007` |
| Precondition on the `per` parent (`Order.status = draft`) | the child's steps are placed where the parent's history allows them | held | — |
| Precondition on the `per` children (`Payment.status = captured`) | every child is in that state when the parent's step fires; a parent that reads a child gets one | held | two child entities in one condition: `SYN-W007` |
| Precondition on a referenced row (`Customer.status = active`) | only rows for which it holds at that instant are referenced | held | two plain references in one condition: `SYN-W007` |
| Precondition on the command's arguments | not represented: commands carry no payload | rejected commands break it | — |
| Precondition comparing `now()` with a field, calling a function | — | — | `SYN-W007` |
| Every readable precondition | rejected commands: sent where the row could take the transition but the condition is false | each one breaks its condition; it names the row's state | a precondition on a start transition gets none |
| Reaction driving a transition (same row, `per` parent, `per` children) | the transition follows the trigger within the reaction latency when the row can take it | the forced transitions happened | another target, a guard the walk cannot decide: `SYN-W011` |
| Reaction running an operation outside the machine, or another context's command | the command, and the events its operation emits, are logged | every trigger issued its command | unresolvable target: `SYN-W011` |
| Error or external event no walk emits | recorded as the cause of the transition a reaction drives in response | `caused_by` links are consistent | — |
| Temporal event: a fixed offset after an event, or at a walk-set instant | a deadline: the row takes the reaction's transition when it passes, other exits come first | fires exactly on time, whenever due | an offset computed from a field: `SYN-W011` |
| Recurring temporal event | logged on its cron schedule, with the commands its reactions issue | — | driving transitions: `SYN-W011` |
| `x = sum(children.y)` | a rollup | parent equals the sum | — |
| `a = b × c`, `x = parent.y` | solved, derived | product, equality through the reference | — |
| Row invariant over the row's fields and referenced rows (`if`, `or`, `and`, `not`, comparisons, `now()`) | repaired: fields nothing else pinned take values that make it true | holds, SQL CHECK semantics (a null comparison does not break it) | alert-level: advisory; other forms: `SYN-W012` |
| State invariant | repaired on the rows that end in that state | holds in that state | as above |
| `every x in children { body }` | the body is repaired on each child | holds on every child | a body reading more than the child: `SYN-W001` |
| `exists x in children where p`, aggregates over children | — | advisory | `SYN-W012` at rejection level |
| Agreement | — | advisory, a query over its participants | not readable as a query: `SYN-W001` |
| Postcondition, operation outside any machine, service, repository, interface | not generated (an operation runs only when a reaction issues its command) | — | — |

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

| Example | Entities | Rows | Rejected commands | Hard questions | Advisory | Plausibility | Warnings |
|---|---|---|---|---|---|---|---|
| all-constructs | 3 | 1316 | 0 | 34/34 | 2/2 | 1/1 | SYN-W001, SYN-W006 |
| business-loan | 11 | 2885 | 0 | 98/98 | 6/7 | 3/4 | SYN-W001, SYN-W008, SYN-W011 |
| driver-management | 3 | 1257 | 18 | 70/70 | 3/4 | 2/2 | SYN-W011, SYN-W012 |
| geolocation-routing | 2 | 200 | 0 | 23/23 | 0/0 | 0/0 | SYN-W002 |
| orders | 5 | 2069 | 9 | 100/100 | 4/4 | 3/3 | SYN-W001 |
| payment | 5 | 2942 | 21 | 118/118 | 2/2 | 4/5 | SYN-W001, SYN-W011 |
| retail-media | 53 | 6104 | 0 | 164/164 | 5/6 | 2/2 | SYN-W002, SYN-W006, SYN-W012 |
| ride-management | 5 | 1922 | 33 | 126/126 | 4/5 | 3/3 | SYN-W007, SYN-W011 |
| rider-management | 1 | 1192 | 12 | 51/51 | 0/0 | 1/1 | SYN-W001, SYN-W007 |
| shared | 0 | 0 | 0 | 0/0 | 0/0 | 0/0 | SYN-W009 |
| url-shortener | 14 | 6105 | 6 | 116/116 | 0/3 | 5/5 | SYN-W001, SYN-W002, SYN-W006, SYN-W011 |

The two plausibility notes are pairs of rows that both walk a lifecycle, so neither clock can move:
3 business-loan escalations created before their loan (the follow-up a loan points at), 2 payment
receipts dated before their payment.

Warnings are the honest edge of the certificate, each one a construct synthy
handles by a documented fallback rather than silently (`synthesis explain <code>` tells more):

| Code | Meaning |
|---|---|
| `SYN-W002` | a machine without a datetime field: a synthetic `_at` column carries the start instant |
| `SYN-W006` | a machine without an enum field covering its states: a synthetic `_state` column carries the final state |
| `SYN-W001` | an invariant or an agreement synthy cannot read: neither enforced nor checked |
| `SYN-W007` | a transition precondition the walk cannot decide (a field generated after it in a form synthy does not pin, `now()` arithmetic, an unknown function, two joined rows at once): neither enforced nor checked |
| `SYN-W011` | a reaction or a temporal event synthy does not carry out (its target is not reachable through a `per` or a reference, its guard or offset reads what the walk cannot decide) |
| `SYN-W012` | a rejection-level invariant the certificate checks (advisory) but the generator does not enforce: an `exists`, an aggregate over children, a form the repair does not solve |
| `SYN-W008` | two entities reference each other; the optional side is filled once both tables exist, from the row that points back |
| `SYN-W009` | the scenario declares no population (a model of value types and enums only) |

A machine whose states match an enum's members by name or by case (`Submitted`
for `submitted`) stores the enum literal; the certificate checks the stored value.

## Performance

`npm run bench -- 100000` generates 100 000 orders with their lines, payments and
the log tables, 1.92 million rows, in about 8.4 s on an M-series laptop (≈230 000 rows/s)
with a 1.7 GB heap; no Node flag needed. Since v0.5 the payments are walked against their
orders and the logs carry the reactions' commands; since v0.7 each row draws its person and place
from a stream of its own and references follow creation order, about 13 % more time for the same
rows. The typed values of v0.8 cost nothing measurable: 16.3 s against 16.2 s for v0.7 on the
same (slower) Linux machine. Neither do v0.9's digests, report and `verify.py`, which are written with
the folder after generation: 16.6 s against 16.6 s. The CI workflow runs the same benchmark with a 30 s budget on a
shared runner.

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

Also there: `readScenario(text)` and `writeScenario(scenario, 'synth' | 'json' | 'yaml')`
(the three encodings; `detectFormat(text)` tells them apart), `starterScenario(domain)` (a
feasible first scenario derived from the model), `estimateRows(summary)` and `capsConflict(summary)` (the in-browser cap,
50 000 rows, as a `SYN-E020` conflict pointing to the CLI), `parserCompatibility(domain)`,
`datasetFiles`, `zipStore`. ESM consumers import `specy-synthy/browser`; the raw
bundles are under `specy-synthy/bundle/*`. `dist/bundle/demo.html` is a bare harness page.

The Specy app (`specy-skill/ui`) vendors `dist/bundle/synthy.js` next to the
Langium parser built for the browser (`specy-domain` `npm run build:browser`), so
a `.domain` is parsed in the page by the CLI's own parser. `test/browser.test.ts`
runs the bundle in Chromium and checks the CSV bytes equal Node's for the same
seed; `test/app.test.ts` drives the app's tab end to end when `../metamodels`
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
anything; the Specy app shows it while the user edits the scenario. `explain(code | conflict)`
returns a code's catalogue entry.

```ts
import { toObjects, individual, DomainIndex } from 'specy-synthy';

const orders = toObjects(dataset.tables.find(t => t.name === 'Order'));   // totalAmount: { amount, currency }, …
const one = individual(dataset, 'Order', orders[0].id, { index: new DomainIndex(domainJson) });
one.lines[0].total.amount;            // the owned OrderLine rows, in position order
one.customer.name;                    // the Customer it points at, embedded (depth 1; a { $ref, id } stub at depth 0)
one.$referencedBy.Payment[0].method;  // the rows pointing at it
one.$history.at(-1).to;               // its walk, from synthy_transitions; equals one.status
```

The tables are flat; these read them back as individuals. `toObject(table, row)` and
`toObjects(table)` un-flatten a row along the columns' `path`, so a value type is a nested
object again and an absent optional value is `null` rather than an object of nulls; cells are
typed as the JSON files are (`jsonCell`). `individual(dataset, entity, id, { depth, index })`
assembles one instance across the tables: its slots, its owned collections (value types `per`
it, each element keeping `position` and dropping the key to its owner), the rows it references
embedded up to `depth` hops (default 1) and `{ $ref, id }` beyond, the rows that reference it
under `$referencedBy`, and its machine walk under `$history`; `$entity` and `$id` name it. A
reference back to an individual already on the path is a stub at any depth. Everything is read
from the dataset's own columns (`role`, `target`, `path`); the `DomainIndex` is optional and
only names owned collections as the model does (`lines` rather than `OrderLine`). Dependency-free
and browser-safe (it is in the bundle): the Specy app's converter from a dataset to a
`domain-instance` diagram may read individuals this way, and so may a test that wants one
order as the aggregate it models rather than five rows across three tables.

```ts
import { verifyDirectory, exportFixtures, runGenerate } from 'specy-synthy/node';   // the CLI's file-level pipeline

const { certificate, trace, report } = await verifyDirectory('test/fixtures/synthy');   // writes nothing unless { write: true }
await exportFixtures('synthy-out', { to: 'dbt', dest: 'analytics' });
await exportFixtures('synthy-out', { to: 'evalpack', dest: 'evalpack' });            // or 'parquet', 'postgres', 'files', 'edn'
```

```ts
import { codegen } from 'specy-synthy';

const { spec, files } = codegen(domainJson, scenario, { to: 'fast-check' });   // files: vocabulary.ts, kinds.ts, arbitraries.ts, …
```

```ts
import { describeData, reportMarkdown, sha256 } from 'specy-synthy';
import certificateSchema from 'specy-synthy/schema/synthy-certificate.schema.json' with { type: 'json' };

const report = await describeData(dataset.manifest, engine);       // after certify, on the same engine
```

```ts
import { readScenario, writeScenario } from 'specy-synthy';
import schema from 'specy-synthy/schema' with { type: 'json' };     // the scenario document's JSON Schema

const scenario = readScenario(yamlText);                            // JSON or YAML, validated; "72%" becomes 0.72
const yaml = writeScenario(scenario, 'yaml');                       // canonical, $schema first
const synth = writeScenario(scenario, 'synth');                     // the language, through printScenario
```

## Known limits (v0.12)

- **Couplings:** two walks are coupled only when one row is generated `per` the other.
  - A precondition on a row reached through a plain reference restricts which row is referenced.
  - A reaction across a plain reference is reported (`SYN-W011`).
  - Coupled walks run parent first: a child adapts to its parent's history, never the reverse.
- **Commands:** commands carry no arguments. A precondition on them is not represented in the data;
  it only shapes rejected commands.
- **Rejected commands:** a precondition on a start transition gets none, because no row exists yet
  to send the command to.
- **Temporal events:**
  - an offset computed from a field (`ETA + 5 min`) is reported;
  - a recurring event that would drive transitions on every row is reported;
  - external events cannot be supplied as givens yet.
- **Reaction guards:**
  - a guard on a forced transition is decided on the row's walk;
  - a guard reading the event payload or a gateway is reported for transitions, and evaluated
    on the finished rows for logged commands.
- **Rates and shares:**
  - a rate's predicate reads one entity and at most 4096 combinations of its columns;
  - a share is given a column of its own row only.
- **Curves and totals:** a total needs a `count` population. A curve on a `per` population is keyed
  by the parent's clock. Use a rollup to reach the children otherwise.
- **Invariants:** those synthy cannot read are listed as warnings and are neither enforced nor
  checked. Those it can only check are advisory questions (`SYN-W012`).
- A deferred reference (SYN-W008) takes the row that points back, or a random target
  when nothing does; it does not reason about cardinality beyond 0..1.
- `.synth` input needs the `specy-synth` parser built in specy-skill; without it synthy reads
  JSON and YAML only. One `.domain` per scenario.
- The schema is served at its address, `https://specy.ai/schemas/synth-scenario/1.json`, so a
  JSON file's `$schema` works in VS Code as is; offline, point editors at the local copy (a YAML
  modeline, or `convert --schema <path>` for JSON).
- **Plausibility:**
  - when both rows walk a lifecycle (or an outcome dates them), a reference may still point at a row
    created later; the plausibility section counts these;
  - values the model does not link stay independent: an order line's `productPrice` and its
    product's `price`, an order's shipping address and its customer's address;
  - an ending with an effect in flight at as-of is still used when the mix cannot be met otherwise;
  - a given entity whose identity is a uuid gets generated ids: the file's own key (a SKU, a
    reference) is kept only if the model has a field for it.
- **Givens:**
  - given rows of an entity with a state machine are not walked: the file supplies the state, and
    no history or log rows exist for them;
  - an empty CSV cell is a null;
  - the instances of an `enum X of ValueType` flow into the columns of that type and are not
    written as a table of their own;
  - in the browser, givens, pack files and word list files must be inline (`rows`, `values`).
- **Vocabulary:** one pack per scenario; a word list gives a field its values but not how they pair
  with another field's (a city with its postcode comes only from packs); a grammar's symbols are
  checked by `check`, not in the editor, and its output is checked against the field's pattern only
  after the fact (eight redraws, then the certificate reports).
- **Typed values:**
  - a kind generates a text field, or a percentage or an amount; a kind does not reach the elements
    of a list of text;
  - `phone` and `postcode` check a shape, not a numbering plan; `vat` checks seven countries and
    reads others' shape only; national IBAN checks are computed for France, Spain, Italy and Belgium
    and not tested on given files, only mod-97 and the length are;
  - a country a kind has no format for writes German values (an en-US row's IBAN);
  - a pattern outside the generated subset is not asked in SQL (`SYN-W016`).
- **Distributions:** dates take `uniform` only (their periods are set with curves and rates); a hint
  on a column an outcome sums shapes the split, not the column's marginal.
- **Conditional rules:** one conditioning field per rule, compared with `=`; it belongs to the row
  itself, to its `per` parent, or to a row reached through one declared reference (a line's price
  cannot read its product's category through `productId : uuid`, an inferred key: declare the
  reference), never to a column an invariant computes; a rule reads no field inside the value it
  decides; `among` holds no weights that vary with a second field (use a rule per value). A copy
  reads through one reference, never two, and where the referenced value is null the field keeps its
  own draw. The generated fast-check arbitraries draw fields independently: conditional rules,
  copies and grammars are not carried into them.
- The dbt tests are DuckDB SQL: on another warehouse, keep the seeds and run the `synthy` tests
  against a DuckDB target (the skill's dbt heuristic shows how).
- The MCP server reads a `.synth` from a file only; JSON and YAML may also come inline. It serves
  stdio, not HTTP.
- The skills find synthy on the PATH, through `$SYNTHY_CLI`, or as a checkout; `npx specy-synthy`
  waits for the npm release.
- **The certificate as an asset:**
  - the output schemas are served at their addresses (`https://specy.ai/schemas/synthy-*/1.json`);
  - the certificate is not signed: its digests tie the answers to the files, not the certificate to its
    author;
  - synthy writes no `.duckdb` database: DuckDB-wasm in Node does not persist one (its checkpoints never
    reach the file). Export Parquet and run `duckdb synthy.duckdb < load.sql` there instead;
  - `postgres.sql` declares no foreign keys (an advisory reference may dangle, two entities may reference
    each other), and the questions stay DuckDB SQL;
  - the evalpack leaves out the free-form questions (preconditions, reactions, invariants as SQL); the
    report is written by the CLI and the MCP server, not by the browser's zip;
  - the manifest lists input files in node runs only: the browser and inline scenarios have none.
- **Generators from the model:**
  - one target, fast-check; jqwik and test.check have no emitter yet;
  - a lifecycle is not walked: the state follows the mix, the instants are independent dates;
  - rules through a reference or over another row are not carried (the arbitrary says so); two individuals
    agree only when the test passes one persona or one set of ids to both;
  - a rejection-level invariant on a derived value is a filter fast-check keeps drawing for; a model that
    makes it rare makes the generator slow;
  - `unique` cannot hold across independent draws;
  - a pattern goes through fast-check's `stringMatching`, whose regular-expression subset is not RE2's; a
    pattern it refuses fails when the arbitrary is built, and the emitted property test says which;
  - the vocabulary carries 40 items per list of the pack, not the pack.
- In the browser, the whole dataset lives in memory and DuckDB-wasm is fetched from
  jsDelivr (about 36 MB) the first time a certificate is verified; above 50 000 rows
  the page refuses and points to the CLI.

## Layout

```
src/domain     types for the parsed .domain JSON, DomainIndex, expression AST, parser version pin
src/scenario   scenario model, loader, the three encodings (format.ts), .synth printer, starter scenario
schema/        the scenario document's JSON Schema (a copy of specy-skill's, kept equal by a test), and the output
               folder's three (synthy-manifest, synthy-questions, synthy-certificate, format 1)
src/check      conflicts, soundness and feasibility, the code catalogue (codes.ts)
src/vocab      locale vocabulary packs (packs/*.json, data files), the Vocabulary that draws from them, and
               grammar.ts (Tracery-style grammars: compile, expand, modifiers, built-in symbols)
src/kinds      typed values: the kinds (index.ts), their check digits (checks.ts), the reverse-regex generator (regex.ts)
src/engine     plan, apportionment (exact splits and a max-flow split), walks, values, generate, facts, row estimate;
               givens (reading a given against its table), realism (vocabulary, grammars, distribution rules and
               the field order they need, planned),
               typed (which kind, pattern or heuristic makes each text field),
               precedence (references in creation order), plausibility (the certificate's third section), columns;
               conditions (preconditions read once), coupling and joint (walks against a parent, interleavings),
               stn (temporal networks), causality and causalfacts (reactions, deadlines, logs), cron,
               rejections (negative fixtures), invariants, repair and invfacts, condsql (conditions as SQL)
src/verify     questions from facts (and their plain form), check digits as SQL (checksql.ts), SqlEngine, DuckDB adapters,
               certificate, traceability map, the advisory report (report.ts)
src/emit       dataset, CSV, JSON rows, zip (store-only), load.sql, the output file bundle shared by CLI and browser;
               formats (output format 1), sha256, verify.py (verifypy.ts), postgres.sql, the evalpack and its run.py
src/node       reading inputs and output folders, the generate and verify pipelines, export, .sysreq reader,
               Faker compiled into packs and word lists (specy-synthy/node)
src/codegen    generators from the model: the spec read off the plan (spec.ts), expressions as TypeScript (tsexpr.ts),
               the fast-check emitter (fastcheck.ts) and the runtime it ships (runtime-fc.ts: helpers, personas, kinds)
src/mcp        the MCP server (stdio)
src/cli.ts     the command line; src/browser.ts the browser entry (bundled into dist/bundle)
browser/       demo.html harness page
scripts/       build-browser (esbuild), bench, sync-fixtures
test/          vitest suites: engine, property tests, every example domain, CLI, DuckDB certificate,
               Chromium (bundle, Specy app tab), the MCP server (official client), export and
               traceability, the code catalogue; fixtures/domains holds the parsed examples
examples/      orders domain (source and parsed) and scenario (.synth, JSON, YAML)
.github/       CI: typecheck, build, tests in Chromium, benchmark, pack
```

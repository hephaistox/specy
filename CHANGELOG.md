# Changelog

## Unreleased

### Changed
- **The command is `synthesis`** (was `synthy`): the `bin` entry, `npm run synthesis`, the usage text, the messages
  and remedies that name a command, the generated dbt headers and fast-check banner, the MCP `check` tool's
  description, README and the unshipped ROADMAP items. Not renamed: the package (`specy-synthy`), the MCP server's
  name (`synthy`), the browser bundle (`dist/bundle/synthy.js`, `window.Synthy`), the files and tables it writes
  (`synthy-out/`, `synthy_transitions`, `synthy-manifest`), the `SYNTHY_*` variables, the dbt tags, and the released
  entries below. The package was never published, so there is no `synthy` alias.

### Added
- **Rows read back as individuals** (`src/emit/objects.ts`, exported, in the browser bundle): `toObject(table, row)`
  and `toObjects(table)` un-flatten a row along the columns' `path`, so a value type is a nested object again
  (`totalAmount: { amount, currency }`) and an absent optional value is `null`, cells typed as the JSON files are;
  `individual(dataset, entity, id, { depth, index })` assembles one instance across the tables: its slots, its
  owned collections in `position` order (the key to the owner dropped), the rows it references embedded up to
  `depth` hops (default 1) and `{ $ref, id }` stubs beyond, the rows that reference it under `$referencedBy`, its
  walk from `synthy_transitions` under `$history`, `$entity` and `$id`; a reference back to an ancestor is a stub
  at any depth. Read from the dataset's own columns (`role`, `target`, `path`); a `DomainIndex` only names owned
  collections as the model does (`lines`). The Specy app's converter from a dataset to a `domain-instance`
  (object) diagram reads individuals this way. `test/objects.test.ts` (13 tests).
- **A teaching scenario**, `examples/orders/teaching.synth` (+ `teaching.synth.json`, its parsed copy, re-made by
  `npm run sync:fixtures`): two customers, three products, three orders in three different final states
  (`mix` 34/33/33 % over three rows is one each), one to three lines and one payment each, a three-way payment
  share, the rollup, a rate keeping both customers active (with two customers and no such rate, a seed could
  draw neither active and "Place a new order" would have no customer to resolve), seed 12, one month of horizon.
  Certifies (hard 108/108, advisory 4/4, plausibility 3/3). The example the object diagrams use.
  `test/teaching.test.ts` (5 tests); README: "A three-order teaching example", `toObjects` / `individual` under
  "Library use".

## 0.12.0 — 2026-11-05 · M13, realism through references

### Added
- **A copy through a reference** in the `distributions` block: `Order.shippingAddress from
  Order.customer.shippingAddress` (JSON `{ "shape": "from", "source": "Order.customer.shippingAddress" }`,
  YAML the same, printed as `<field> from <source>`). The source crosses exactly one declared reference or
  entity-typed field of the row's entity, then fields of the target (nested value types allowed), and has
  the field's own type: the same primitive, the same value type (copied whole, every column), the same
  enum. Refused with the arithmetic of why (`SYN-E025`): a source that stays on the row, crosses two
  references, an inferred key, a collection, or a reference the generator fills after both tables exist
  (`SYN-W008`); a type that differs; the identity; a reference as the field. A copy on a column an outcome
  sets or sums, a given supplies or an invariant computes is `SYN-W013`, never applies. Where the reference
  or the referenced value is null, the field keeps the value it was drawn with. A copy may carry `when`.
- **A condition through a reference**: `Order.totalAmount.currency when Order.customer.status = suspended
  among [ EUR ]`, and a grammar's `by` likewise (`by Payment.order.status`); a `per` child may also read
  through its parent's reference (`OrderLine.quantity when Order.customer.status = …`). One declared
  reference, then the same limits as M11; two references, an inferred key or a collection are `SYN-E025`.
- **Late fields**: a field that a copy or a reference-reading rule or grammar decides is drawn after the
  references are chosen, in the entity's static field order, with the same logic as the field loop (pins,
  `unique`, the persona, the model's overrides counted); a field whose rule reads a late field is late too.
  `Plan.lateFields` lists them per entity; `fieldOrder` now also holds entities with late fields. Scenarios
  without the new constructs generate byte-identical tables.
- **Plausibility**: a copy asks that every row carries its target's value, through the join (`COUNT(*)
  WHERE t.x IS DISTINCT FROM r.y`, every column of a value type, expected 0, the rows the model overrode as
  tolerance); a condition through a reference scopes its rule's question through the same join.
- `examples/orders/links.synth` (+ `links.synth.json`, its parsed copy, and `vocab/failure-reasons.json`): the
  order ships to its customer's address, British customers' orders are billed in pounds, a payment's failure
  text follows its order's state. `test/links.test.ts` (13 tests: copies, conditions and grammars through
  references, late-field propagation, the refusals, anchoring, determinism, the certificate's joins, the
  document) and `test/links-example.test.ts` (the example end to end, through the parsed copy on CI).
- A `.synth` scenario is read from the parsed copy next to it when no parser is reachable (0.11.0's fallback)
  applies to the example on CI.

### Changed
- `Shape` admits `from`; `Distribution` gains `source` (canonical key order: field, when, shape, median,
  sigma, exponent, source, values, description). `When` and `GrammarPlan.by` gain `via`; `Rule` gains
  `copy`; `FieldSite` gains `linked` and `parentLinked`. `RealismPlan` and `Plan` gain `lateFields`. The
  planner resolves realism after the generation order, so a deferred reference is known to it.
- `SYN-E025` and `SYN-W013` cover copies and conditions through a reference.

### Requires
- specy-skill with `specy-domain` 1.9.0 (`from` in `.synth`, `when` and `by` through one reference, the
  scenario schema with `source`; the editor raises the same refusals as the planner). The parsed JSON of
  1.8.0 scenarios reads unchanged.

## 0.11.0 — 2026-11-05 · M11, conditional realism and grammars

### Added
- **Conditional rules** in the `distributions` block: `Field when Other = value <shape>` (JSON `when: { field,
  value }`). A rule holds on the rows its condition selects, the rule without `when` on the others: a field's
  rules are its conditional distribution, and a row is drawn attribute by attribute. The condition reads one
  enum, boolean, whole-number or text field of the row itself or of its `per` parent, stored on that table
  (`SYN-E025` otherwise). The planner fixes each entity's field order once, from the scenario alone, so the
  conditioning field is drawn first and every column stays anchored; rules that read each other in a cycle
  are `SYN-E026` (new code).
- **The `among` shape**: fixed values, uniform (`among [ GBP ]`) or weighted (`among [ CHF: 80%, EUR: 20% ]`;
  JSON `values` as a list or a map), on enums, booleans, numbers and text, checked against the field.
- **Grammars** in the vocabulary: `Book.title grammar "titles.json" by Book.genre`. Tracery-style rules
  (`#symbol#`, modifiers `capitalize`, `capitalizeAll`, `lower`, `upper`, `a`, `s`; built-in `#first#`,
  `#last#`, `#city#`, `#region#`, `#country#`, `#word#`, `#noun#`, `#line#`, `#company#`, `#number#`),
  compiled at `check` (`SYN-E024` for an undefined symbol, an unknown modifier, no start symbol), expanded
  from the value's forked stream; `origin`, or the symbol the row's `by` value names. Files are read next to
  the scenario (CLI, MCP) and recorded in the manifest's `inputs` (role `grammar`); inline `rules` elsewhere.
- **Plausibility** questions per rule where it applies: a conditional rule over the rows its condition
  selects (joined to the parent when it reads one), the default over the rest; `among` by membership and by
  its heaviest weight. Rows where the model set the field instead (a walked precondition, an invariant's
  repair) are counted and allowed by the question's tolerance, which says so.
- `examples/orders/rules.synth` with `vocab/product-names.json` and `vocab/blurbs.json`, and `rules.synth.json`,
  its parsed copy; `test/rules.test.ts` (20 tests: anchoring, order, parent conditions, weights, grammars, files,
  the document, the example).
- A `.synth` scenario is read from the parsed copy next to it (`rules.synth.json`, `.yaml`) when no specy-synth
  parser is reachable, as a `.domain` already was from its `.domain.json`; the CLI notes which file it read.

### Changed
- `Scenario.distributions[].shape` admits `among`; `Distribution` gains `when` and `values`; `VocabularyDecl`
  gains `grammars`. `RealismPlan` and `Plan` gain `rules`, `grammars` and `fieldOrder`; `hints` keeps the
  unconditional uniform, lognormal and zipf hints. `FieldSite` gains `row` and `parent`.
- `SYN-E024`, `SYN-E025` and `SYN-W013` cover the new declarations; the metamodel's tables and the skill's
  phrasebook with them.
- The manifest's input roles gain `grammar` (a member added to format 1, never removed).

### Fixed
- synthy reads the literals specy-domain 1.7.0 tags (`kind: number | string | boolean | null`) and negated
  `contains`; without it every rejection-level invariant with a literal was reported as unreadable. The
  fixtures and the orders model JSON are re-synced from parser 1.8.0.

### Requires
- specy-skill with `specy-domain` 1.8.0 (`when`, `among`, `grammar` in `.synth`; the scenario schema with
  `when`, `values` and `grammars`).

## 0.10.0 — 2026-11-03 · M10, generators from the model

### Added
- **`synthy codegen <domain> [<scenario>] --to fast-check --dest DIR`**, and an MCP `codegen` tool: one
  fast-check arbitrary, one TypeScript type and one check per value type and entity of the model, for a
  project's own tests. The emitted module depends on fast-check alone.
  - `arbitraries.ts`: `arb<Name>()`, `check<Name>()`, the types, and `arbitraries`/`checks` maps;
    `kinds.ts`: the runtime (personas, numbers, dates, helpers) and the kinds the model uses, each a
    generator and a validator; `vocabulary.ts`: the pack cut to 40 items per list, the currency, as-of and
    the horizon; `arbitraries.test.ts`: a vitest property test, 1 000 draws per arbitrary; `README.md`.
  - A value type's arbitrary takes an optional persona, an entity's draws one: a customer's name, email
    and address are one person's; `arbOrder({ persona, customerId })` makes individuals agree and takes
    the ids a test holds.
  - Carried: shape, nested values, owned collections (capped at five or the declared max), references
    as ids, bounds, lengths, patterns (`fc.stringMatching`), kinds (the planner's inference and
    bindings), the scenario's mixes, shares and distribution hints, the derivations an individual holds
    (`total = price × quantity`, the rollup over its lines) as a `map`, its rejection-level invariants as a
    `filter`; all of it in the check too.
  - Not carried, and said in each arbitrary's doc comment: population mixes and curves, walked
    lifecycles, rules through a reference or over another row, `unique`; alert-level invariants are
    reported by the check (`alert: …`), never filtered.
  - A value type that holds itself (directly or through a list) is left empty, with a note; a quantifier
    whose body reads a field the collection's element has not is refused, like SYN-W001.
- **The generator spec** (`src/codegen/spec.ts`, `buildSpec`, exported): a language-neutral account of
  each element, read off the same plan `generate` runs from, so kinds, bindings, hints and mixes are the
  engine's decisions. jqwik and test.check emitters can be written from it.
- **Agreement tests** (`test/codegen.test.ts`, 24 tests): the emitted kinds' values pass synthy's
  validators and synthy's values pass the emitted validators, over the eight packs; the orders module
  type-checks with `strict` and `noUnusedLocals`; 1 000 draws per element pass both checks; derivations,
  persona coherence, the mix and the ids hold; the emitted property test passes under vitest; every
  example domain emits a module whose arbitraries draw.

### Changed
- `vitest.config.ts` excludes `test/.codegen/**`, where the codegen tests write the modules they draw from.

## 0.9.0 — 2026-11-03 · M9, the certificate as an asset

### Added
- **Output format 1**, frozen, with a JSON Schema per file in `schema/` (`specy-synthy/schema/*`):
  `synthy-manifest`, `synthy-questions`, `synthy-certificate`, published at
  `https://specy.ai/schemas/<name>/1.json`. `manifest.json` and `certificate.json` name theirs in
  `$schema`, first key. `questions.json` stays a bare array, versioned by the manifest. Later versions
  add members, never remove or change one. synthy reads format 0 folders and refuses a later major.
- **Digests.** `certificate.json` records `files`: the SHA-256 of every table file and of
  `questions.json`. `generate`, `verify` and `export` each record the bytes they wrote or read. The
  manifest lists `inputs`: the model, the scenario, given files, a pack and word lists, each with the
  SHA-256 of its bytes and its path from the scenario's folder. The SHA-256 is dependency-free
  (`src/emit/sha256.ts`), so the browser's zip carries the same digests; Node uses its native hash.
- **`verify.py`** in every output folder and zip: re-verifies the certificate with Python and the
  `duckdb` package alone. It checks the digests, loads the tables with the manifest's types (CSV, JSON
  or Parquet), asks every question and compares by the certificate's rule. `--json` and
  `--ignore-digests` are available. DuckDB's file access is off while it asks.
- **Export targets** (`synthy export --to …`, and the MCP `export` tool):
  - `postgres`: the CSV folder plus `postgres.sql`, `CREATE TABLE` (identities as primary keys, `NOT NULL`
    from the model) and batched `INSERT`s in one transaction. Loaded into PostgreSQL 17 on the orders
    example;
  - `parquet`: `<Table>.parquet` written by DuckDB, a `load.sql` reading them. `synthy verify` and
    `verify.py` re-verify Parquet folders;
  - `evalpack`: a text-to-SQL test. Each hard question with a plain form, whose plain answer DuckDB
    confirms, becomes an item. `questions.jsonl` (for the agent) is kept apart from `gold.jsonl` (SQL,
    answer, tolerance). `schema.sql` describes the entity tables with what the model says of each
    column, and no row counts. `run.py` scores `--predictions`, an `--agent` command, or `--gold`.
    The orders example gives 69 questions; an unrelated agent (Claude Haiku), shown only the questions
    and the schema, scored 69/69.
  Every exported folder but the dbt project carries `verify.py`.
- **Plain questions:** each question but the free-form ones carries `ask`, the fact in words
  (`How many Order records have status 'delivered'?`). A sum is asked as an amount rounded to its
  decimals, with its own SQL, answer and tolerance.
- **Advisory report:** `report.md` and `report.json`, written by `generate` and `verify` from the same
  DuckDB session. For every column of every entity table they give:
  - the null rate and the exact distinct count;
  - for numbers and instants, the range and quartiles, and for numbers the mean and standard deviation;
  - for booleans, the share of true;
  - for an enum's members or a machine's states, how many rows hold each, and which none hold.
  `describeData` and `reportMarkdown` are in the library.
- The manifest's columns list the `values` an enum or a machine allows.
- `SqlEngine.rows(sql)`, optional, in both DuckDB adapters.
- CI installs Python and `duckdb`: `verify.py` and `run.py` are tested on every push.

### Changed
- `load.sql` reads Parquet folders too, and says `python verify.py` does the whole check.
- `export --to files --format json` now writes `"format": "json"` into the exported manifest.
  Before, it kept the source folder's format, and `synthy verify` looked for CSVs.

### Fixed
- A required member of an optional value (`Customer.shippingAddress.street`, the address being
  optional) was declared `nullable: false` in the manifest, although every row without an address
  holds null there. The flag is now true. A given file whose rows leave such a value out is no longer
  refused (SYN-E023). Found by loading `postgres.sql` into PostgreSQL.

### Unchanged
- Generated tables are byte-identical to 0.8.0 on the three orders examples, and the 100 000-order
  benchmark is unchanged (16.6 s against 16.6 s).
- 328 tests across 28 files pass.

## 0.8.0 — 2026-10-28 · M8, typed values

### Added
- **Kinds of typed values** (`src/kinds`): `email`, `phone`, `url`, `slug`, `postcode`, `iban`, `bic`,
  `siren`, `siret`, `vat`, `isbn`, `ean`, `card`, `color`, `ip`, `plate`, `percentage`, `money`, and
  `text` for none. Each pairs a generator with a validity test. Generators are dependency-free and
  draw from the value's own stream and the row's persona:
  - an IBAN, a BIC, a VAT number, a plate are of the row's country, and a kind reads the country a
    pattern fixes (`^FR…`);
  - IBANs carry their national check (France's RIB key, Spain's, Italy's CIN, Belgium's) and the
    mod-97 digits;
  - a row's SIREN, SIRET and French VAT number agree;
  - phones stay in the packs' fiction ranges, IPs in RFC 5737's blocks, cards in processor test
    ranges.
  A country a kind has no format for gives German values.
- **Binding to the model**, without touching the domain language:
  1. a binding in the vocabulary: `AccountNumber as iban`, `Iban.value as iban`,
     `Customer.contact as phone` (JSON and YAML: `vocabulary.bindings: [ { target, kind } ]`);
  2. the name of the field's value type, of the field, or of the field holding its value type,
     when the kind's values can satisfy the field's pattern and lengths (32 fixed samples tell);
  3. the field's `pattern` alone, through a **reverse-regex generator** (`src/kinds/regex.ts`). It
     reads literals, classes, `.`, `\d \w \s`, quantifiers, groups and alternation, the subset
     DuckDB's RE2 reads as JavaScript does, and budgets lengths across the pattern so that
     `minLength` and `maxLength` hold.
  The pattern constrains every kind: a value that misses is drawn again, then the pattern's
  generator takes over.
- **Certificate questions** on text, all hard:
  - every `pattern` (`regexp_matches`), every `minLength` and `maxLength`;
  - for typed columns, a check-digit question: IBAN mod-97 with the registry's lengths, Luhn
    (SIREN, SIRET, cards, Italian VAT), GS1 (EAN, ISBN), seven national VAT rules.
  The SQL uses no lambdas, so any DuckDB answers it (`src/verify/checksql.ts`), and a test makes it
  agree with the JavaScript checks on valid, digit-changed and transposed values. Each orders
  example gains 12 questions (one pattern, eleven lengths) and still passes.
- **Givens meet the same definition**: a cell of a typed column must be a valid instance of its
  kind (`SYN-E023`, grouped per column, with a remedy that names `as text`).
- **Codes**: `SYN-E024` also refuses bindings: an unknown kind (with the closest one), an entity
  alone, a field of another sort, a value type with several candidate fields, a path through a
  reference, a kind whose values fit none of the field's lengths or pattern, a target bound twice.
  `SYN-W016` warns on a pattern synthy cannot generate from (no SQL question is asked about it);
  `SYN-W017` on a name whose kind the field's constraints rule out.
- **`synthy vocab`**: `kinds` lists the kinds; `words --faker <module.method> --locale L -n N` and
  `pack --faker <locale>` compile word lists and pack files from `@faker-js/faker`, an optional
  peer dependency. Faker never runs while synthy generates. A compiled pack extends the built-in
  pack of its language, follows the locale's street-number order, and keeps the parent's words
  where Faker's are Latin.
- **Language** (specy-skill, `specy-synth` 1.6.0): `<target> as <kind>` in the vocabulary block of
  the grammar, the EBNF and tree-sitter. The JSON Schema enumerates the kinds. The editor raises
  `SYN-E024` with the planner's rules and completes kinds after `as`. The metamodel has a Typed
  values section, and the `synth-design` skill has phrasebook entries ("French IBANs", "valid SIRET
  numbers", "test card numbers").
- 306 tests (62 new) in 27 files.

### Changed
- Nothing in the data of a scenario whose fields the old heuristics already typed: the `email`,
  `phone`, `url` and `postcode` kinds draw exactly what the heuristics drew, and the three orders
  examples generate byte-identical tables. Fields that only a kind now recognises change: a
  `PhoneNumber.number` is a phone rather than a code, a `licencePlate` a plate, an `Iban.value` an
  IBAN, an unbounded `Percentage` a number in `[0, 100]`.
- Parsed fixtures carry the parser header 1.6.0.

## 0.7.0 — 2026-10-28 · M7, givens, vocabulary, realism within bounds

### Added
- **Givens read against the model.** A given is read against the table synthy would generate for
  its entity.
  - Each column takes the file column the given maps to it (`.synth`:
    `Product csv "catalogue.csv" { price.amount from "price_eur" }`; JSON: `columns`), else one
    spelled like its path (`price.amount`) or its column name (`price_amount`), else nested objects
    in JSON rows. A reference reads its key from `customer`, `customerId` or `customer_id`.
  - Every cell is coerced to its column's type and checked like a generated value: type, bound,
    length, pattern, enum member, temporal constraint, required, not optional, unique, identity,
    the row's own invariants, a state of the machine. Each problem is `SYN-E023`, with the file and
    the line.
  - A file column nothing reads is `SYN-W014`.
- **Give and generate.** Given rows go through the generator with what they supply fixed. Synthy
  generates the rest:
  - identities, clocks, defaults and references;
  - text from the vocabulary;
  - any outcome on a column the given does not supply.
  An outcome on a supplied column, a `per` population on given rows, or a mix on them is
  `SYN-E014`. A supplied key that names no row stops the generation.
- **Given rows certified unchanged.** A hard question compares every supplied value of every row
  with the table, 500 rows a question. Above 10 000 rows, each column is fingerprinted instead.
- **Enum instances.** A given for an `enum X of ValueType` supplies the values of the value type,
  matched to members by its `code` field. A field of that type holds one of them. Without a given,
  there is one instance per member: its code is the member, and its other fields are generated
  once. A member without a given instance is `SYN-W015`.
- **Vocabulary packs**, as data files (`src/vocab/packs/*.json`):
  - `intl` (the default, a European mix whose product words are English), `en-US`, `en-GB`, `fr-FR`,
    `de-DE`, `es-ES`, `it-IT`, `nl-NL`;
  - a pack file of your own, which may extend one: `vocabulary { locale fr }` or
    `vocabulary { pack "vocab/fr-ch.json" }`.
  A row's name, email, address, postcode and phone come from one person in one place of the pack.
  The en-US and en-GB phones are in the ranges reserved for fiction (555-01xx, Ofcom's drama
  numbers); emails use `example.com/.org/.net`.
- **Word lists** for single text fields: `Product.name words "vocab/wines.txt"` (one value per
  line, or a JSON list) or `words [ … ]`. Values are checked against the field's length, pattern
  and uniqueness (`SYN-E024`). The CLI and the MCP server read pack and word-list files next to
  the scenario.
- **Distribution hints**:
  - `uniform`, `lognormal median m sigma s` and `zipf e` on numbers, enums, word-listed text and
    references (`OrderLine.productId zipf 1.1` for best sellers, `Order.customer zipf 0.8` for
    regulars, ranked oldest first);
  - on a column an outcome sums, the shape decides how each exact sum is split;
  - a shape the field cannot take is `SYN-E025`; one an outcome overrides is `SYN-W013`.
- **Plausibility section.** `certificate.json` gains a third tier, `plausibility`, next to `hard`
  and `advisory`. Its questions carry an expected value and a `tolerance` and never gate:
  - referenced rows created before the rows that name them;
  - an even spread of transitions before as-of;
  - each distribution hint against the data.
  The CLI prints its notes, the MCP server returns them, dbt exports them as `warn` tests that
  honour the tolerance, EDN carries `:allowed`, and the Specy app shows them.
- **Birth dates** are adults': 18 to 85 years before as-of.
- **`since`** on a count population (`Customer count 300 since 2023-01-01`): its clocks fall from
  that date to the horizon's end, so a customer base exists before the period. It must come before
  the horizon's end and cannot apply to a clock an outcome places in periods (`SYN-E010`).
- **Acceptance run** (a fresh agent with `synth-design` only, a French wine shop's catalogue export):
  certified, every plausibility check passed, and the catalogue file unchanged. Its findings are
  fixed below and in the skill.
- **Language** (specy-skill, `specy-synth` 1.5.0): given columns, `vocabulary` and `distributions`
  blocks in the grammar, the EBNF, tree-sitter, the JSON Schema, the metamodel (sections Given,
  Vocabulary, Distributions, Plausibility). The editor raises `SYN-E023` (given columns),
  `SYN-E024`, `SYN-E025` and `SYN-W013` as the planner does. The printer and the canonical
  writers round-trip them.
- **Example** `examples/orders/catalogue.synth` with `catalogue.csv`: 42 real-looking products
  through unchanged, French customers, best sellers and regulars. It is certified with every
  plausibility check passing.
- **Skills** (specy-skill): `synth-design` has a vocabulary step (word lists of single values,
  never rows), givens with mapped columns, phrasebook entries for locales and shapes, and reads the
  plausibility section; `domain-build-fixtures` knows the third tier and commits the files a
  scenario reads.

### Changed
- **References follow creation order.** A row picks, among the target rows, one that exists at its
  start. When none does, a free target clock moves back, or the row's own free clock moves forward.
  An optional reference whose target points back (a loan's escalation) picks a later row. On the
  bad quarter, orders placed before their customer went from 267 of 500 to 0.
- **Nothing crowded before as-of.** A constrained walk uses an ending that needs an effect still in
  flight at the snapshot only when the mix cannot be met without it. On the bad quarter, payment
  failures in the last minute before as-of went from 6 to 0.
- **Every text value forks its stream.** A pack swap changes text columns only, and the data of
  every scenario changes once with this release: same seed, new text, new references.
- **Given cells.**
  - Yes/no columns read `oui`/`non`, `ja`/`nein`, `sí`/`no` and similar.
  - A problem that runs through a whole column is one conflict ("and so do 19 more rows").
  - `SYN-E023` carries a remedy, and `SYN-W014` no longer asks to edit the user's file.
- **Given rows** take a field's declared `default` when the file leaves it out. Under a Zipf hint,
  they rank in the file's order, so the first rows sell most.
- **`SYN-W013`** now also reports a hint on a column an invariant computes (a line price that
  `total = price × quantity` solves from a summed total), and `since` on an entity without a clock.
- **Future dates** (`future`, `futureOrPresent`) fall within one horizon length after as-of, at
  least 30 days, instead of a year.
- **`SYN-W003`** is raised only when a period's figure could put a row above the alert bound.
- **Table columns** move to `src/engine/columns.ts`; the scenario loader refuses a distribution
  parameter its shape does not take and drops an empty `vocabulary`.
- 244 tests (42 new) in 24 files; the benchmark runs in about 8.4 s (7.4 s in 0.6).

## 0.6.0 — 2026-10-27 · M6, skills and the agent surface

### Added
- **MCP server.** `synthy mcp` serves the engine to an agent over the Model Context Protocol's
  stdio transport (versions 2024-11-05 to 2025-11-25), without an SDK.
  - Tools: `check`, `generate`, `certify`, `explain_conflict`, `starter`, `convert`, `trace`,
    `export`, each answering with structured content and a text summary.
  - `generate` and `certify` answer with the failed questions only; the full certificate stays on
    disk.
  - A `.synth` the parser refuses comes back from `check` as `{ ok: false, diagnostics }`, like a
    conflict.
  - Resources: the scenario JSON Schema and the code catalogue. The instructions tell the client to
    write scenarios and never rows.
  - `test/mcp.test.ts` drives the server with the official client.
- **Code catalogue.** `synthy explain <code>…` (and `--all`), `explain_conflict`, and `explain()`
  in the library give every SYN code its rule, usual causes, what to change and a before/after.
  `test/codes.test.ts` keeps the catalogue equal to the codes the planner raises and to the
  metamodel's Conflicts section. It also runs each example through the parser and the planner
  against the orders model: the "wrong" fragment raises its code, and the "right" one is sound.
- **Fixtures for projects.** `synthy export <out-dir> --to files|dbt|edn --dest DIR`
  re-certifies a folder, refuses it when the certificate fails (`--force` overrides), and writes:
  - `dbt`: seeds with their column types, and one singular test per question (hard ones fail the
    run, advisory ones warn);
  - `files`: the tables (CSV or JSON) with `load.sql`, the questions, the certificate and the map;
  - `edn`: the same, plus Clojure data (`#uuid`, `#inst`, BigDecimal) and `questions.edn`.
- **`load.sql`** in every output folder: DuckDB statements loading each table with its exact types,
  one per line, relative paths. Any DuckDB client re-runs the questions with it.
- **Requirement traceability.**
  - Facts carry the `satisfies` ids of the domain elements they check: the operation and the
    precondition clause (precondition and rejection questions), invariants, reactions, temporal
    events.
  - `traceability.json` (written by `generate`, refreshed by `verify`, `export` and `trace`) maps
    each requirement to its declarations, fixture files, questions and verdicts.
  - `requirements-source` is read for titles. Requirements no question covers are listed as
    uncovered, and ids the `.sysreq` does not declare as unknown.
  - `synthy trace <out-dir>` prints the map.
- **`specy-synthy/node`**: `verifyDirectory`, `exportFixtures`, `runGenerate`, `loadInputs` and the
  rest of the file-level pipeline, for programs and test suites. `src/node/` now holds what the CLI
  and the MCP server share.
- **Manifest columns** describe themselves: `nullable`, `role` (`identity`, `fk`, `state`, `clock`,
  `field`), `path` inside the entity for flattened value types, `target` for foreign keys.
- **Skills** (in specy-skill): `specy:synth-design` writes a scenario from prose and runs the check
  loop; `specy:domain-build-fixtures` places certified data in dbt, Java/Spring,
  TypeScript/NestJS or Clojure projects, with a certificate harness per stack verified against
  synthy's output.
- **A curve's `over n rows` counts are certified**: one hard question per period. They were met in
  the data but no question checked them.
- **`synthy_rejections.in_source_state`** says whether the row stood where the operation applies,
  and a hard question certifies the flag.
- `examples/orders/bad-quarter.synth`: "give me a bad quarter", as the `synth-design` skill wrote
  it in the M6 acceptance run.

### Changed
- A `.synth` that does not parse is reported with structured diagnostics: `--json` failure documents
  carry the first error's code and one located problem per diagnostic.
- The language server gives unresolved names their codes: `SYN-E001` (entity), `SYN-E005` (path
  segment), `SYN-E006` (clock), `SYN-E007` (share member), `SYN-E008` (machine or state),
  `SYN-E009` (rate member).
- **Rejected commands are sent only where they test their precondition.**
  - A precondition that reads another row, the arguments or a pinned field is probed from the
    operation's source states only. Before, when it always held there, it was sent from another
    state, where the state machine refuses the command for a different reason than the one
    recorded. The orders example's three `ShipOrder` rejections from `draft` are gone.
  - A precondition that only restates the row's state is still sent from other states, flagged
    `in_source_state = false`.
- **`synthy export`** removes the files an earlier export wrote and this one does not (a table or a
  question that no longer exists), and carries `scenario.json`.
- `npm test` builds the browser bundle first, so the Chromium test never runs a stale bundle.
- `count(x)` on a single value counts 0 or 1, in SQL and in memory. It used to compare the value
  itself, so the driver-management advisory question `singleVehicleSelected` raised a SQL error;
  it now answers, and passes. `size(x)` of a text is still its length.

## 0.5.0 — 2026-10-27 · M5, the invertible subset

### Added
- **Joint walks.** A transition fires only when its preconditions hold.
  - **Classification.** Each precondition of a walked transition is read once and classified by
    what it reads:
    - the row's own state, or fields its walk sets: paths that break it are never walked;
    - fields generated after the walk: rows that take the transition get values that satisfy it;
    - the `per` parent: the child's steps are placed where the parent's history allows them;
    - the `per` children: every child is in the required state when the parent's step fires;
    - a row behind a plain reference: only rows that satisfy it then are referenced;
    - the command's arguments: not represented.
  - **Placement.** A child is walked against its parent's fixed history. Its path and the
    interleaving of its steps with the parent's are chosen among those every condition allows,
    listed once at plan time; its instants come from a small temporal network
    (`src/engine/stn.ts`).
  - **Parent side.** A parent only walks paths a child can follow, and keeps a few seconds
    between steps for the child's.
  - **Child mixes.** A child's declared mix is met exactly by a max flow over what each parent's
    history allows (`assignWithin`).
- **Reactions as causal chains.**
  - When a walked transition emits an event, every reaction listening to it issues its command
    within the reaction latency.
  - A transition the target can take is taken then, on the same row, its `per` parent or its
    `per` children. An operation outside the machine is logged with the events it emits,
    through chains of reactions.
  - An error or external event no walk emits is recorded as the cause of the transition its
    reaction drives (a payment failure records `PaymentFailed`, whose other reaction cancels
    the order).
  - A transition a reaction can issue is attributed to the trigger that preceded it.
  - A parent prefers paths whose reaction-driven steps a child can cause.
- **Temporal events.**
  - A fixed offset after an event, or an instant a walk sets, is a deadline on the row. The row
    takes the reaction's transition when the deadline passes, and any other exit comes before it.
  - Recurring events are logged on their five-field cron schedule with the commands their
    reactions issue.
- **Logs.** `synthy_events` gains `caused_by` (the command that emitted it, or the event its
  deadline counts from); `synthy_commands` gains `caused_by` (the event a reaction answered).
- **Negative fixtures: `synthy_rejections`.**
  - Each readable precondition of a walked transition gets commands sent to a row at an instant
    where the condition is false: in a source state of the transition when possible, elsewhere
    when the condition always holds there.
  - Each command names the reason the domain declares, the error event its command fails with,
    the row's state, and, for a condition on arguments, a payload that breaks it.
  - The certificate checks that each one breaks its condition, from the tables alone.
  - `options.rejections` (`rejections` in `.synth`) sets how many per condition (default 3).
- **Invariants.**
  - **Repaired:** row invariants over the row's own fields and the rows it references (`if`,
    `or`, `and`, `not`, comparisons, `now()`). After generation, fields nothing else pinned take
    values that make them true: the consequence first, the condition otherwise.
  - **State invariants** are repaired on the rows that end in that state.
  - **`every x in children { body }`** is repaired on each child and checked on the parent.
  - **Checked (advisory):** `exists`, aggregates over children (`sum(lines.debit) = sum(lines.credit)`),
    alert-level invariants and agreements, each as a SQL question over the participants.
  - **Semantics:** a null comparison does not break an invariant, as in a SQL CHECK; a
    precondition must positively hold.
- **Certificate questions** for every enforced precondition (held at every transition it guards),
  every forced transition, every deadline (fires on time, whenever due), every reaction-issued
  command, `caused_by` integrity, repaired and per-child invariants.
- **Outcomes.**
  - Rates over compound predicates: `and`, `or`, `not`, `!=`, parentheses, over enum and boolean
    columns of one entity. A state column is read, never set. The rate is split exactly over the
    combinations each row's fixed values allow.
  - Shares `given` another column of the row (the state, or a column another share sets): one
    split per value, `values` a map of splits.
  - Curves and per-period rates on a `per` population keyed by the parent's clock.
  - Several time axes per entity: the first is the clock, the others are date fields the walk
    does not set, placed in their declared periods.
- **Options:** `reactionLatency` (`reaction-latency` in `.synth`, default 1 minute) and
  `rejections`. `src/scenario/predicate.ts` reads and writes rate predicates in one spelling,
  shared with `specy-synth`.
- **Codes:**
  - `SYN-E017`: a declared state no walk can reach once preconditions and reactions are read, a
    child mix its parents' histories cannot carry, or an outcome and a precondition setting the
    same column.
  - `SYN-W011`: a reaction or a temporal event synthy does not carry out.
  - `SYN-W012`: a rejection-level invariant checked but not enforced.
- **Tests:**
  - `coupling.test.ts`: the temporal network, interleavings, cron, the orders truth table,
    reference eligibility, the failure chain, tampered data failing its question, conflicts,
    deadlines, pins.
  - `rejections.test.ts`, `invariants.test.ts`.
  - `outcomes.test.ts`, on a hand-built billing domain.
  - Property-generated documents now include compound predicates, `given` shares and the new
    options.

### Changed
- **Warning codes.**
  - `SYN-W007` now lists only the preconditions the walk cannot decide; the orders example
    raises none.
  - `SYN-W001` now means an invariant or agreement synthy cannot read: neither enforced nor
    checked. Before, an unresolvable invariant could pass without any warning.
- **Example warnings.** Example domains raise new, honest warnings: `SYN-W001` for orders'
  `productMustBeAvailable` (an OrderLine has no `available`), `SYN-W011` for reactions crossing
  rows not generated per each other, `SYN-W012` for checked-only rules.
- **A rollup claims its child column:** a curve on it is `SYN-E012`.
- **Validation, with the same codes in the editor:**
  - A single-atom rate on a state column is refused even without a mix (`SYN-E009`).
  - "One time axis per entity" is replaced by "outcomes on one axis agree on its period"
    (`SYN-E012`) and "a second axis is a field the walk does not set" (`SYN-E006`).
- **Generated data changes for machines with couplings, reactions or deadlines.** Walks, logs
  and identifiers differ from 0.4 for the same seed. Entities without them keep their bytes.
- **CLI:** exits only once stdout is flushed, so a large `--json` document is never cut on macOS.
- **Fixtures** regenerated with `specy-synth` 1.4.0.
- **Performance:** 100 000 orders now give 1.92 million rows in about 7.6 s (1.76 million in
  5.6 s before). The browser bundle is about 550 kB.

## 0.4.0 — 2026-10-27 · M4, JSON and YAML scenarios

### Added
- JSON and YAML are first-class encodings of the scenario document, next to `.synth`:
  one document, three encodings, converted between them without loss. `readScenario(text)`
  reads JSON or YAML (validated, `"72%"` read as 0.72), `writeScenario(s, 'synth' | 'json' | 'yaml')`
  writes canonically (`$schema` first, the parser's key order, two spaces, no empty blocks,
  no `parser` header), `detectFormat(text, fileName?)` tells the three apart. synthy and
  `specy-synth parse` write the same bytes for the same scenario.
- YAML is read with the 1.2 core schema (`2025-01-01`, `yes` stay strings) and refuses
  duplicate keys, several documents, tags outside the core schema (`!!timestamp`, custom
  tags) and merge keys (`<<`). Writers quote every scalar a YAML 1.1 reader would retype.
- The document's JSON Schema, `schema/synth-scenario.schema.json`, owned by specy-skill
  (`src/schemas/`, copied by `npm run sync:fixtures`) and shipped as `specy-synthy/schema`.
  Its `$id` is `https://specy.ai/schemas/synth-scenario/1.json`; a `$schema` naming another
  major version is a warning (`SYN-W010`).
- CLI: `synthy convert <scenario> --to synth|json|yaml [--out FILE]`; `check` and `generate`
  take a JSON or YAML scenario alone, like a `.synth`, through its `domain` key; a missing
  `.domain`, or one no parser can read here, falls back to the parsed model next to it
  (`orders.domain.json`); the model may be YAML (`specy-domain parse -f yaml`);
  `starter --format yaml`; `--schema <uri>`, `--no-schema` and `--modeline <path>` on
  `convert` and `starter`. Under `--json` a failure is a document,
  `{ ok: false, error: { code, message, problems } }`.
- A malformed scenario document is `SYN-E022` (`ScenarioFormatError.code`), with every
  problem named and an unknown key answered with the closest known one
  (`unknown key "cout". Did you mean "count"?`).
- `examples/orders/orders.synth.yaml`, with a `yaml-language-server` modeline pointing at the
  schema, so the file validates offline in an editor.
- The Specy app's Synthetic data tab reads JSON and YAML in the editor (with a `Convert to
  .synth` button), imports a `.synth`, `.synth.json` or `.synth.yaml` file as a new scenario
  (JSON and YAML arrive as `.synth`) and downloads the scenario in the three encodings.
- Tests: `format.test.ts` (detection, the YAML gotchas, byte equality with the parser, round
  trips, a fast-check property read(write(s)) = s in JSON and YAML), `schema.test.ts` (the
  vendored copy equals the source, every fixture and starter conforms, and an agreement
  corpus: what synthy accepts the schema accepts, what the loader refuses the schema refuses
  except three rules a JSON Schema cannot state, what the schema refuses beyond the loader
  `check` refuses with its code), CLI and app cases.

### Changed
- The scenario document is exactly what `.synth` can write, so conversion is lossless:
  unknown keys are refused (they were ignored); `per` needs `exactly`, or `min` and `max`
  (a bare `per` defaulted to 1..3); scenario and outcome names are identifiers and
  `satisfies` ids `REQ-…` identifiers; dwell keys join two state names (`draft->confirmed`;
  the undocumented `Order.draft->confirmed` form is refused); dates are ISO dates or
  date-times; descriptions, paths and file names are strings; row counts are integers.
- A date-time without an offset is UTC, as in the `.synth` editor (it was the machine's zone).
- The planner applies the editor's option rules to every encoding: `alpha` positive
  (`SYN-E011` on an outcome, `SYN-E015` in options), `decimals` an integer from 0 to 9 and
  `nullRate` in [0, 1] (`SYN-E015`), share and mix fractions in [0, 1] (`SYN-E007`, `SYN-E008`).
- `parseDuration` refuses an ISO duration without a component (`P`, `PT`).
- `scenario.json` in a generated bundle is written canonically, with `$schema`.
- `starter` names its model (`domain`) in every format, so its output checks on its own.
- `printScenario` keeps a non-integer numeric seed a number.
- Fixtures regenerated with `specy-domain` 1.3.0, whose scenario JSON opens with `$schema`.
- Dependency: `yaml` (the browser bundle grows to about 433 kB). Dev dependency: `ajv`.

## 0.3.0 — 2026-10-26 · M2, the `.synth` language

### Added
- Scenarios are written in `.synth`, a Specy-style language defined in specy-skill
  (`src/metamodels/SYNTH-METAMODEL.md`, `src/grammars/synth.ebnf`, Langium language
  `specy-synth` next to `specy-domain`, tree-sitter grammar for highlighting). A scenario
  names its model with `domain-source`; every entity, field, state machine, state and enum
  member is a reference resolved against that `.domain` in the editor, with the planner's
  conflict codes (`SYN-E006`, …) raised at edit time. `specy-synth parse` emits the JSON
  this engine consumes; the engine itself does not change.
- The CLI reads `.synth` scenarios through `specy-synth` (found next to the domain parser):
  `synthy check orders.synth` needs no domain argument, `synthy check <domain> <scenario.synth>`
  still works, and `synthy starter <domain> --format synth` prints the language.
- `printScenario(scenario)`: the `.synth` text of a scenario object (the inverse of the
  parser, round-trip tested). The Specy app's Synthetic data tab now edits `.synth` text,
  parsed in the page against the organization's `.domain` by the Langium bundle; JSON
  scenarios saved earlier still load.
- Scenario fields `domain`, `requirementsSource` and `satisfies`; outcomes may carry
  `satisfies` requirement ids, which travel onto their facts and into the certificate's
  questions (`satisfies` on each question).
- `examples/orders/orders.synth` (copied from specy-skill by `npm run sync:fixtures`, which
  also regenerates `orders.synth.json` from it) and `examples/orders/orders.domain`.

### Changed
- Fixtures regenerated with `specy-domain` 1.2.0 (same JSON shape; the header version changes).
- The orders scenario is named `OrdersH1_2025` and its curve `monthlyRevenue`.

## 0.2.0 — 2026-10-26 · M1, harden and package

### Added
- `synthy starter <domain>` writes a feasible first scenario derived from the model
  (one population per entity, children per parent, six-month horizon).
- `--json` on `check`, `generate` and `verify`: one JSON document on stdout, logs on stderr.
- `generate --dry-run` (check with the plan, writes nothing) and `--format csv|json`
  (`<Table>.json` rows instead of CSV; `verify` reads either, the manifest records the format).
- Stable exit codes: 0 done, 1 the declarations cannot all hold (conflict, infeasible
  generation, failed certificate), 2 usage or input problem, 3 unexpected error.
- Parser pin: the domain JSON must come from `specy-domain` 1.1.0 or newer, which stamps
  `parser: { name, version }` on its output. Older or unknown output is refused (SYN-E021).
- Reference cycles through an optional reference (`Loan.schedule 0..1` while `Schedule.loanId`
  points back) are broken by deferring the optional side; the column is filled once both
  tables exist, from the inverse reference when one exists (SYN-W008). Cycles made only of
  mandatory references are still refused (SYN-E016).
- A machine's states match an enum field by name or by case (`Submitted` for `submitted`),
  and the column stores the enum literal. A machine with no covering enum field gets a
  synthetic `_state` column in every case, not only under a `mix` (SYN-W006).
- SYN-W009 when the scenario declares no population (a model of value types and enums only).
- Property tests for the apportionment core with fast-check; an examples test that runs
  check, generate and certify on all eleven specy-skill example domains; a CLI test;
  `scripts/bench.mjs`; `scripts/sync-fixtures.mjs`; GitHub Actions CI.

### Changed
- Performance: memoised type and constraint lookups, cached expression parsing, cheaper
  uuid formatting and log materialisation. 100 000 orders with lines, payments and logs
  (1.76 M rows) generate in about 5.6 s on an M-series laptop, down from 8.4 s.
- The scenario loader accepts an empty `populations` list; `check` warns instead.

### Fixed
- Question building crashed (`Cannot read properties of undefined (reading 'replace')`) on
  any machine whose state field could not be matched to an enum field.

## 0.1.0 — 2026-10-23 · M0 vertical slice, 2026-10-24 · M3 browser

- TypeScript engine, JSON scenario, DuckDB-wasm verification, CLI `check` / `generate` / `verify`.
- Exact curves in integer units, shares, mixes, rates, roll-ups, derived equalities,
  product invariants, state-machine walks with ordered timestamps, anchored randomness.
- Browser bundle (`window.Synthy`), `createBrowserEngine`, zip of the output folder,
  starter scenario, 50 000-row cap (SYN-E020); the Specy app's **Synthetic data** tab.

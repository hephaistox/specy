# Changelog

## Unreleased

### Changed (2026-12-22)
- **`synthesis codegen`** emits tests that await `fc.assert`, which fast-check 5 always makes a promise; they
  run under fast-check 4 as well. A test of a project that calls `fc.assert` or `fc.sample` itself has to await
  them too when it moves to fast-check 5.

### Added (M14, the twin: a model served as its API, 2026-12-02)
- **`specy-synthy/twin`**: `createTwin(model, { twin, openapi })` answers the routes of an OpenAPI description
  with the interpreter, through `fetch(request): Promise<Response>` on the Fetch API's types: a `POST` applies a
  command, a `GET` reads the state, a refusal is the model's own with the status and the code the application
  gives it. Beside `fetch`: `command`, `read`, `list`, `advance`, `fork`, `snapshot`, `reset`, `session(name)`.
  No language model, no generated server.
- **The twin document** (`schema/twin.schema.json`, JSON or YAML): each `operationId` bound to a command, a read,
  a list, an evaluation, or listed `unbound` with the reason; resources where the wire's shape is not the
  model's; how a refusal is answered (the code read in the model's reason, a status by kind or by code, a
  refusal an application treats as nothing to do).
- **`checkTwin(model, openapi, twin)`** (`TWIN-E000`…`E009`, `TWIN-W001`…`W003`) and **`bindTwin(model,
  openapi)`**, which writes a first document from the names; `synthesis twin bind`, `synthesis twin check`,
  `synthesis twin <domain> --twin FILE --port 4010`.
- **Sessions** by header (`x-twin-session`), forks of the seeded world; **the clock** `manual` (default) or
  `wall`; control routes under an opt-in prefix (`clock`, `reset`, `snapshot`, `log`, `due`); **the store**
  `{ load, save }`, a folder with `fileStore(dir)` from `specy-synthy/node`, which also has `serveTwin`.
- The same seed and the same requests give the same generation byte for byte, and `reexecute` gives it back;
  the browser test runs the same requests in a page.
- `npm run bench:twin`: requests per second against the length of the log. On the roster fixture, accepted
  commands: 2 800 at 1 000 steps, 2 900 at 10 000, 130 at 100 000 (reads 16 000 to 37 000; memory 19, 44 and
  311 MB). What is left at 100 000 is three copies per step of arrays as long as the log (the log, the roots,
  the individuals): a generation is a plain document, in and out.
- `docs/OPERATION_SEMANTICS.md`, R11.5: a twin runs the stubs its host gave it and no others; the confinement
  is against mistakes, not adversaries.

### Added (M15, inferred fields, 2026-12-02)
- **`vocabulary.infers`** (JSON and YAML): `{ field, prompt, shape: pool | row, count, limit }`. A text field a
  language model writes from the row's other values; `{path}` in the prompt reads a field of the row, of its
  `per` parent, or of the row one declared reference reaches.
- **`generate()` is unchanged**: synchronous, pure, and every inferred field holds its fallback, so a dataset is
  whole without a model and a scenario without `infer` writes the bytes it wrote.
- **`enrich(dataset, { inferrer, policy, lock, model })`**, the one asynchronous function (`specy-synthy/infer`):
  `off` (default), `pinned` (the lock alone; a key it lacks takes the fallback and is reported), `live` (asks
  the host's `Inferrer` for the keys the lock lacks). A **pool** writes `count` texts for each combination of
  the values the prompt carries, and each row draws one from its own stream; **per row**, a text of its own
  for each row (its key carries the row's identity), up to `limit`. `enrichPinned` is the same without waiting; `inferenceEstimate` states the
  texts a run would ask for before any call.
- **The lock** (`InferenceLock`, `<scenario>.inferences.jsonl`): one line per text, keyed by the SHA-256 of the
  model's name, the field, the prompt and the values it carried. `live` then `pinned` write the same dataset
  and the same generation; adding a column to the scenario changes no key and makes no call.
- **Bounds held**: a text that breaks the field's length or pattern is asked again once, then the fallback
  stands; the lock records the refusal; the manifest marks the column (`inferred: { shape, rows, fallback,
  retried }`, `schema/synthy-manifest.schema.json`; input role `inferences`).
- **`check` refuses a field a model cannot write (`SYN-E030`)**: not a text field of the entity itself, an
  identity, unique, read by a rule of the model or by a declaration of the scenario, or a prompt that reads
  what the row does not reach. A rule may ask whether the field is defined, never what it says. `check` states
  what each prompt sends and the given file a value comes from (`CheckReport.inferences`).
- **In a generation**, the creation of an inferred slot records `by: "inferred"`, and the recipe names the lock
  (`recipe.options.inferences`): `canProduceAgain` says when it is missing, `produceAgain(generation, model,
  { inferences })` gives the generation again from it.
- `synthesis generate --inferences pinned` reads the lock beside the scenario; the command line asks no model.
- The package ships no inferrer and holds no key.

### Added (M16, inference inside the twin, 2026-12-02)
- **Texts read when read.** `createTwin(model, { scenario, inferences: { policy, inferrer, lock, model } })`:
  under `live`, the first read of one instance asks the host's model for the per-row texts the lock lacks, in
  one call; a list asks nothing. The lock is the memo: a read appends no step and changes no slot.
  `twin.inferences()` gives the lock and the calls made; `pinned` answers the same reads with no model.
  `inferenceCells` and `askInferences` are what the twin shares with `enrich`: one lock for both.
- **Inferred stubs.** A service operation without a body may be answered by a prompt,
  `<model>.stubs/<Owner>.<operation>.prompt.md`, when it returns a text, an enum, a value of one of those, or
  nothing. The interpreter stays synchronous: a call without an answer suspends the action (`StubSuspend`), the
  host asks its model and runs the action again. `interpreter.applyCommandInferring` and `runUntilInferring`
  do so with an `Inferrer`; `applyCommandAnswered` with answers at hand. The answer is the call's `result`,
  the generation lists the stub with the author `inferred`, and `replay` and `reexecute` take it from the
  record: no model, no prompt, no host. Without a model the default stub answers.
- **`docs/OPERATION_SEMANTICS.md`**: R11.1 (the inferred stub, what it may answer), R11.5 (its determinism is
  that of its recorded answer), R11.7 (the author `inferred`), R11.9 (the file's name), R11.10.
- **Conformance**: five cases with recorded answers (11.26 to 11.30) and a model, `reviewing`; an action
  `invoke` takes `answers`, the texts the case records in place of a model; `then.absentReport`. 187 cases.
- `createTwin` takes `history: 'planned'`, and the scenario already parsed (`parsed`); `synthesis twin` takes
  `--history planned` and `--inferences pinned`. A twin reads the stubs once while its clock stands.
- **Not done here**: the generation schema's `stubs.author` (owned by metamodels) does not name `inferred`
  yet; a generation that lists an inferred stub does not pass that schema.

### Fixed (found while writing the trainings scenario, 2026-12-06)
- **A curve or a rate by a date inside a value type** (`by Session.schedule.startDate`) was accepted by `check`,
  then generated rows that ignored it: the path became the entity's clock, which is a field of the row itself, so
  the date was never placed in its periods and two questions of the certificate named the path where a column was
  expected. Such a date is now placed in its periods as any other time axis, and the clock stays the field the
  walk starts on (or the synthetic `_at`).
- **A copy whose source is an identity held as a value type** (`Session.programSlug from Session.program.slug`,
  both a `Slug`) left the column empty: a row keeps its identity as one value, which was written where the value
  type was expected. The value's single member now takes it, and the plausibility question reads the identity's
  column (`r."slug"`, not `r."slug_value"`). An identity whose value type has several members is refused
  (`SYN-E025`).

### Fixed (found while building the twin, 2026-12-02)
- **A command's argument keeps the constraints of its value type** (R2.4): a `Code` whose text breaks the pattern
  of `Code.value` is `malformed`; it was accepted.
- **An instance is named by its identity's text wherever instances are keyed**: the timeline, the hand edits,
  the re-execution. Under `String(id)` every instance identified by a value (`{ "value": "…" }`) had one key,
  and `reexecute` refused the second creation of a log it had just written.
- **A repository's `findBy<Field>` looks the instances up by the slot** (an index kept from one state to the
  next), where it read and serialised every instance of the entity at every step.
- **The state's index no longer keeps every earlier array of individuals alive** (a `WeakMap` value held the
  array it was derived from): memory grew with the square of the log. Its layers are merged where they are of
  a size, at a bounded cost per change, where every eighth step copied what the log had changed since its
  start.

### Fixed (models whose identities are value types; found on the trainings model, 2026-12-02)
- **`resolves X from e`** binds the instance when `e` is an identity value typed by a value type
  (`slug : Slug`, `id : Ulid`), as R2.7 says of any identity value; it answered `not-found`.
- **A finder `findBy<Field>`** compares two values by what they hold: two instances whose field held two
  different values of a value type both matched (their identities compared as `undefined`).
- **An optional argument the reader leaves out reads as null**, not as a value not held: `command.x is not
  defined` is decided, and `command.x ?: Entity.x` falls back. The pinned log of `starter:trainings` moves on
  16 of its 659 steps, each in the `unknown` flag of a secondary refusal alone; no outcome changes.
- **A rule calls a stub through its port** (`IdGenerator.ulid()`, an SPI interface's operation): the report
  already counted it `with a stub`, the run evaluated it to nothing, and a creation named by it took the
  command's identity instead.
- **An instance an operation creates besides its own** (a service's creation, one a turn of a `foreach`) enters
  its machines by the start transition that names the operation (R3.5, R4.3); it stayed outside them.
- **The state of a machine without a state field** is kept under the identity's text: under `String(id)` every
  instance identified by a value shared one state, and the slot restored before a step shadowed the transition
  the step took.
- **An operation stub that returns an aggregate's children** keeps those and takes the others out of that
  aggregate (`State.removeChild`): the children became references, and what they held was lost.
- **A command step records what it removed** (`removed`), as a refresh does: a repository's `remove` left no
  trace in the log.
- **The generator names an instance by a text its identity's pattern accepts**, when the identity is a value of
  one member that states one (`id : Ulid`, `slug : Slug`): the label it drew (`S-000012`) made every command of
  the planned history malformed. A text argument drawn for a field with a pattern is drawn from the pattern too,
  and a field typed as an identity is reads the identity's text as its value whether or not it designates.
- **`synthesis generation` runs the planned history with the model's written stubs** (`<model>.stubs/`, or
  `--stubs`), as `synthesis run` does (`exactOption(model, scenario, env)`).
- Tests: `test/roster.test.ts` on `test/fixtures/roster/roster.domain`.

### Changed (public repository)
- MIT `LICENSE`, copyright Defsquare; `package.json` names Defsquare as the author.
- The operation semantics and their conformance suite live here, in `docs/OPERATION_SEMANTICS.md` and
  `conformance/`, owned by their author. `test/conformance.test.ts` runs the suite in place; `npm run sync:fixtures`
  no longer copies it from a sibling checkout. It bundles metamodels' acceptance exporter and generation validator
  under `test/fixtures/metamodels/`, so no test needs a sibling checkout.
- The Specy app's end-to-end test of its Synthetic data tab moved out of this repository.

### Changed (after phase 9: the tables follow the individuals)
- **One dataset** (the lead's decision of 2026-11-23). `synthesis generate` writes the tables of the exact history
  (`interpreter.exactDataset`): what a system running the model holds after the planned history, rendered as the
  dataset's tables with the dataset's columns (`tablesOf`). `--history planned` writes the generator's rows as
  before.
  - Each entity table has a row per instance, read from its slots: a value's members, a reference's identity, a
    child's owner and place, a log-kept machine's state.
  - The log tables come from the exact log: accepted commands, refusals (probes and the model's own, a reaction it
    refuses included), transitions, events.
  - The manifest counts their rows.
  - The certificate checks the scenario's promises on those tables, and fails where the model does not keep one:
    a population it never creates, a refusal planned that it does not make. `test/tables.test.ts` reads the
    tables back and finds every slot of every instance.
- A reaction's command at its trigger's instant counts as within the latency (`e.at <= c.at`): the interpreter
  runs a reaction at its trigger's instant unless the run says otherwise.
- The pinned tables of every example change but geolocation-routing and shared.

### Changed (phase 9: exact histories)
- **A generation holds what the model computes.** The history the generator plans is run through the interpreter
  (`interpreter.exactHistory`, the emitter's `exact` option; `synthesis generation`, `interpreter.generate`): from
  the instances before step 1, each step it planned at its instant, with its command's arguments, the agenda making
  the reactions, deadlines, ticks and refreshes in between. The generation keeps the interpreter's individuals and
  exact log: every command step carries its arguments, no step says `exact: false`, and re-executing the log gives
  it back (R12.9). A slot no operation sets is what its creation gives it (a required one, the generator's drawn
  value labelled a default; an optional one null, unless the scenario names it); a computed slot is what the model
  computes (`stockQuantity + quantity`, `computeTotal`). `--history planned` writes the plan instead.
  - The arguments are read back from what each step did (`deriveArguments`): the fields that designate the target
    or an instance it references, the fields assignments, `resolves` and emitted payloads read, the lists a
    `foreach` creates from, a created instance's identity; and drawn where nothing shows them, aiming at what a
    precondition compares them with (`drawnArguments`).
  - SYN-W023 names, per entity and slot, each slot no operation sets: a finding for the model's owner.
  - Where the interpreter refuses what the generator planned, the history says so (a rejected step, a probe the
    interpreter accepts left out), and `exactHistory` returns the divergences with their cause.
  - The pinned outputs change: on the orders example the same 8 603 steps and 2 660 instances, its drawn optional
    slots null and its stocks and totals computed; on the starter examples, the steps their own models refuse.
- **`interpreter.reexecute(model, g)`** (R12.9): an exact log run again, drawing nothing (identities, event
  identifiers, filled command identities, defaults and default stubs' results taken from the log); the first
  difference is OPS-R04, naming the step and the member, or the instance and slot. A replay (R12.8) draws nothing
  either.
- The agenda's sweep is carried on over the steps a run appends, so a long run costs its length, not its square.
- **`reads` on every exact step** (R12.10; GENERATION-METAMODEL.md, rule 17). Each exact step lists, in the order
  it read them, the instances it read and the classes it read whole (`{ "all": "Payment" }`). An instance comes
  in as the target, through a `resolves`, through a path, or through a rule: a precondition, or an invariant
  evaluated after the effects. A class read whole is a quantifier, a count, a population, a repository finder, or
  the search for the instances whose invariant reads a changed one. A stub's reads through its state view count
  too. A path that reads a reference's identity (`Order.customer.id`) does not follow the reference. The pinned
  logs change by their read sets alone.
- **`interpreter.runAcceptance(model, document, env)`** (R12.10): a document of acceptance tests
  (`acceptance/1.json`) run from each test's given. The given's `answers` answer the ports by target and arguments.
  Each then is matched closed, with `$bind`, `$now`, `$today` and `$any`. `causes` are matched when the when ran
  the agenda (`runUntilQuiet`, `runUntil`), refresh steps left out. Each result is `{ test, passed }`, or the step
  and member that differ, with what was expected and what ran.
- A fork's `notKnown` (R12.7) also holds what a later inexact step may have set. That is what its operation, and
  each operation or service it calls, assigns: their `sets`, and the state fields of their transitions. It covers
  the step's own instance, and every instance of a class those operations act on when the log does not say which.
  A change listed with its `from` stays known.
- An exact generation lists the stubs that acted in its history, a default one too (GENERATION-METAMODEL.md, rule 13).
  No step of it carries a reader's origin: an external event the recipe raises is the recipe's, not an `injection`
  (rule 14). `test/reexecute.test.ts` checks every example's generation with metamodels' validator, bundled in one
  file by `npm run sync:fixtures` (`test/fixtures/metamodels/generation-document.js`). The pinned logs of the
  examples with external events (the orders ones, all-constructs, payment, url-shortener) change by that origin
  alone.
- **Arguments.** A command field is read back only from a slot that holds what it takes: a field of the same type,
  or a reference whose field is its entity or its identity's type. A same-named owned collection, or a value of
  another type, is no longer read back; the field is drawn instead. A drawn field fits the constraints of the slots
  the operation assigns it to, as well as its own: `past` and `future` for a date or an instant, `min` and `max`,
  `minLength` and `maxLength`. The business-loan example's pinned log changes: 52 refused steps now draw a
  currency of three letters.
- A step refused only because of the generator's values is decided again without them, on what its record keeps
  (identities, events' identifiers), as a re-execution decides it. A refused step keeps no change, so those values
  would leave no trace in the log.
- A `$context` one side leaves out is no longer a divergence between the plan and the exact history.
- **A stub's versions** (R11.7, 11.24). `stubs` lists one entry per version that acted: an operation's default
  stub at most once, and each written digest once, so a written stub that acts after the default answered is
  listed beside it. Each call a written stub answered names that version by `stubSha256`.
- On replay and re-execution, a call the default stub answered keeps its recorded result, whatever written stub
  the folder holds now (R11.7, 11.25). A written stub answers in the default's stead only in the steps appended
  after it.
- A read-back argument that breaks what its field or slot allows at the step is drawn again within it: a
  person's birth date read from the plan, which the generator drew against the horizon, is past at the step
  that creates the person.
- A child that an operation taking a transition of its owner creates (a poster by "Publish a show") is created by
  the step the generator planned for that transition, the k-th child by the k-th step, not by a step of its own
  placed after the owner's first one.
- A planned command the agenda already ran, a deadline's reaction having taken the same operation on the same
  instance before it, is left out of the exact history with the divergence cause `agenda`.
- A `foreach` over a collection slot that an instance the state holds simply lacks runs over nothing (R3.7): a box
  the interpreter opened has no label yet, and sealing it no longer looks a label up by the box's own identity. Any
  other unknown collection is as before (`test/values.test.ts`, a fictional box repro).
- An owned collection of values (`references { lines : OrderLine 1..N }`, OrderLine a value type) assigned from
  a command holds the command's values, plain objects, not null references.
- A later inexact step's logged transition says its state field's value before it: the field stays known before
  that step (R12.7), as an app's log rule reads it.
- A creation step lists only the children its operation creates. A child another operation creates, and that
  takes a transition of its owner, is created by the planned steps of the operations that create it, in time. The
  children beyond those get a step of their own, but only while the owner stands in a state that a creating
  operation loops on (a published show's "Print a poster"), so the owner's planned walk is unchanged. A child no
  such step can create is created by none.
- A planned refresh of a projection the interpreter does not run is kept in the exact history as logged, its rows
  copied from the history: a projection sourced from a context, its rows a feed's. The shop's ListedProduct and
  the bakery's PaidOrder come back, and those examples' pinned tables and logs change with them.
- An exact generation can be stored in recipe form and produced again (`canProduceAgain`, `toRecipeForm`,
  `produceAgain`). The default stubs it lists answer as the seed draws, so they no longer refuse it; a written
  stub still does. Its recipe says `options.history: "exact"`, and producing it again runs the exact history
  again (`test/recipe.test.ts`).
- R3.5 and R3.7 as ruled: an instance a run creates holds its collections, empty (its fields of a collection type,
  its references to several, an aggregate's unnamed child collections). A `foreach` over a collection not held,
  which a generation read rather than built leaves out, refuses the step: `not-found`, unknown, the path in
  `notHeld`. The exact logs of the examples whose creations have collections change by those empty collections;
  the bakery story's orders, created without lines, now break the rule that wants one, which its checks say.
- **Children created by an operation** (the lead's decision of 2026-11-23). An instance that an operation creates
  outside its owner's creation is now created by a planned step of that operation, so the history no longer
  starts with it: a show's category through "Define a category" (`test/children.test.ts`, a fictional fair whose
  shows are published only with a category), or an entity its own operation creates. The step comes after the
  first step of the instance it goes after and before that instance's next. The business-loan example's log gains
  300 such steps, all accepted: collaterals, escalations, reviews and schedules. Its instances are unchanged.
- Cost: the agenda keeps its open items apart, and leaves out the deadlines no clock can bring due. It reads each
  schedule's next occurrence once, and the last tick by halving. A run asks only for what is due by its instant, and
  doesn't re-run items that appended nothing. Deep state layers collapse at the cost of their changes. A guard is
  compiled once, and the states the log keeps are carried on over appended steps. On a large model's starter
  (8 548 planned steps, 12 696 exact), the exact history went from 14.6 s to 8.0 s and the re-execution from
  12.9 s to 5.1 s in node.
- The conformance copy (`test/fixtures/operation-semantics/`) carries metamodels' exporter of acceptance tests,
  bundled in one file by `npm run sync:fixtures`, so that CI runs the export cases with no sibling checkout.

### Added (phase 8: stubs)
- **`<model>.stub-types.ts`** (docs/OPERATION_SEMANTICS.md §11, R11.2), generated from the model and edited by nobody:
  `synthesis stub-types <domain> [--out FILE] [--model-file P]`, `interpreter.stubTypes(model)`. Model types map as
  R11.2 says (enums as unions of their literals, value types and entities as interfaces of read-only members, a
  reference as `Ref<'Entity'>`, an optional slot as `T | null`), then the context a stub receives (`StubContext`,
  `StateView`, `Random`, `ErrorEventName`) and, per kind, each stub's function type: `Service_operation` for a
  service operation without a body, `Function_name` for a call to a function the model does not declare,
  `Owner_Command` for an operation's effects, `Entity_projection` for a projection. A name two contexts declare is
  qualified by its context. It type-checks with `tsc --noEmit --strict` on every example, with R11.8's stub.
- **Stubs from `<model>.stubs/`** (R11.9), one file per stub, named for what it stands for: `Owner.operation.ts` a
  service operation without a body, `function.ts` a function the model calls and does not declare,
  `Owner.Command.ts` (or `Owner.operation.ts`, internal) the effect clauses of an operation, `Entity.projection.ts`
  the copy a refresh makes; a context in front when two contexts declare the name. `run`, `report` and the API
  read them next to the generation, else next to the model (the stem of the generation's `model.file`, else
  `model.id`); a file the generation does not list is a person's unless its first line says an agent wrote it.
  Erasable TypeScript, its types stripped and run without a compiler; what is not erasable is a `stub-error`.
  - a function stub receives the call's arguments in order and answers inside expressions and as a clause;
  - an operation stub receives `{ command, target, bindings }` and returns `{ creates, sets, emits }`, applied
    in place of the effect clauses (the target, bindings and preconditions before it; transitions, rules,
    postconditions and events after it); a slot its entity does not have, a value of another type, an event its
    operation or transitions do not declare is a `stub-error`;
  - a projection stub receives the source instance and returns the copy's slots, or null for not projected; each
    call is recorded in the refresh step's `calls`; one that fails rejects the refresh;
  - a stub's state view reads the whole state, every context's (`Context.Entity` for a name two declare).
- **The report with the stubs in place**: a stub file that stands for nothing, for an operation that needs no stub,
  or for one `stubs` lists with another file is an element `stub file ‹path›` with OPS-W15; an operation whose
  undeclared functions, or whose effects, a written stub answers is `with a stub` (OPS-S05 beside the code of the
  gap); each entry carries `missing`, what is missing for a plausible default, by code (§10.3, R11.6).
- **The generation lists every stub that acted** (R11.7): file, sha256 and author for a written one, `default` for
  a default one; the same seed and the same stubs give the same log.
- **One stripper for every host**: `stripTypes(source)` (exported by the bundle, used by the Node host too) removes
  the types with sucrase's TypeScript transform, pure JavaScript, and refuses what a compiler would turn into code
  (an enum, a namespace that holds code, a parameter property, a decorator, an import alias, `export =`) with "it
  uses ‹what›, which is not erasable TypeScript": the stub is then a `stub-error`, "the stub of ‹X› cannot run: …".
  It replaces Node's `stripTypeScriptTypes`.
- **Stubs a host runs** (the browser's Web Worker): `env.stubs` is the host, which answers `call` by R11.9's names
  and may suspend a call by throwing a value of its own (or `StubSuspend`): no catch on the interpreter's path takes
  a throw it does not own, so the action is left untouched and runs again once the host has the answer.
  `env.stubSources` (or the host's `written`) gives the files, with the `sha256` a browser computes: sorted by R11.9,
  listed in the generation's `stubs` when they act, and reported OPS-W15 when unused; a card's menu
  (`operationsOn`) tries its operations with the same stubs.
- **The report names each stub**: an entry's `stubs` lists, by stub name, the stubs that answer it (`kind`,
  `author`, `file`, or `author: "default"`); an operation a stub stands in for (OPS-S01) lists its `callers`.
- **`run --stubs DIR`**, as `report --stubs DIR`: the folder that holds `<model>.stubs/`, or that folder itself; a
  note on stderr when it holds neither. DIR says only where that folder is: a stub's `file` is read and recorded
  relative to the generation's folder (R11.7), so that the next run finds it without `--stubs`; a file the
  generation lists that is not there is said on stderr.
- `ctx.random.next()` at run time, as the generated types say; a projection stub's `ctx.command` is null.
- The generated `<model>.stub-types.ts` names no private document: it points to the `specy:domain-stubs` skill.

### Changed
- **Replay is about five times faster** (the orders example's 8 594 steps: from about 25 s to about 4 s). The state
  before a step and the log's state after it were indexed again from their whole arrays at every step; now the log's
  states are read on indexes advanced by what each step touched (`BaseSweep`), and a state made from the array the
  previous step gave is indexed from that step's index plus what it changed, as layers over it, flattened every
  eight. The order of instances a population reads is the one a copied index gave.

### Fixed
- The report read an operation in the whole model: where two contexts declare one name, the other context's could
  stand for the operation's owner. It now reads each operation in its own context, as the interpreter does. In every
  element, a name two contexts declare is prefixed by its context (`Planning.Board."Add a column"`, `projection
  Core.Device`, §10.1); the invariants and machines of both contexts' entities are reported, where one was before.
- The rule evaluator (`evaluateChecks`) read an instance by its entity's name alone: where two contexts declare one
  name, an instance could be checked against the other context's class. It now checks each instance in its own
  context: its class, the names its rules read, its populations and its references without a context (R8.1, R5.2);
  an agreement is read in the context that declares it, a value type's invariants in the value type's; an
  agreement's check is about each instance of its participants as that context names them (R9.2), not about an
  instance of another context's class of the same name.

### Added (phase 7: interactive)
- **What a card lists** (docs/OPERATION_SEMANTICS.md R2.17), `interpreter.operationsOn(model, generation, ref, env)`: an
  instance's own operations from its card, the operations whose command designates it, its safe evaluations with
  their value, its class's "new" actions (a class lists those alone); each tried without being applied (a trial:
  the fields the reader has not given are undecided, the rules that read them listed), with its outcome, effect,
  rejection and offers, its report class and codes, `handlers`, `issuedBy`, and the command's fields described for a
  form (filled by the card, generated, by default; `designates`; `suggested`). About 0.5 ms a card on a large
  story of 2 308 individuals. `interpreter.tryCommand` (R2.18): the step a command would append and the agenda items
  it would add, changing nothing. Offers come as actions (R2.19): the instance an offered operation acts on, the
  arguments filled, the fields missing. A command's identity that designates no entity is drawn when not given and
  recorded in the step (R2.20).
- **Who added a step** (GENERATION-METAMODEL.md): every step a reader's action appends carries its `origin`
  (`invocation`, `agenda`, `injection`, `edit`); the generator's are left unmarked (`recipe`). Whether a generation
  can be produced again from its recipe is read from them (`canProduceAgain`).
- **SYN-W021, a walk breaks a state invariant**: a transition whose operation sets, for certain, what the state it
  enters forbids by a rejection-level invariant is announced in the check and the generation's warnings (the model
  refuses that step; the rows the walk takes through it break the invariant). all-constructs' "Place the order",
  which sets `placedAt` on entering `draft`, is the one example.
- **The generator's alignments with the interpreter** (docs/OPERATION_SEMANTICS.md §13.3):
  - a relative deadline in months, years or business days is placed on the calendar, by the core's one calendar
    addition (`addCalendar`), which the interpreter's agenda uses too; the certificate checks it there (DuckDB's
    month interval; a business day by the weekday its countdown starts on). A calendar deadline that would drive a
    transition is placed but does not force it (the planner bounds differences of fixed length): SYN-W011 says so;
  - steps due at one instant are logged in the agenda's order (R6.8): a step's reactions in the order the reactions
    are declared, then events, commands and operations in declaration order, their instances in creation order;
  - a recurring event about an entity reads its guard on each instance as it stands at the tick, not as it ends;
  - every probe of every example is refused by the interpreter too (checked by the replay test);
  - **every machine of an entity** (R4.8): the walk of the first carries the others along. A step whose operation
    takes part in another machine takes its transition there too, one log step holding both (`transitions`), both
    state fields written and in its `changes`; a command a reaction issues moves a machine its operation takes part
    in the same way; a path another machine refuses is no walk, and a state it leaves unreachable says why
    (SYN-E017). **SYN-W022** says which operations of another machine only are not walked (no reaction issues
    them), and when a reaction's command finds another machine with no transition for it. The certificate's state
    questions read the walked machine's transitions. Its own operations are walked too, when no reaction issues them
    and they have no precondition: those a shared step needs go before it (a path that needs them is no longer
    refused), and a few go after the row's last step, so the states they alone reach appear; SYN-W022 names the
    others, each with why (no such operation, or a precondition the walk cannot check).
  - a row's steps at one instant (a pinned history that reaches two states at once) are logged in its walk's order,
    whatever caused them or the order their commands are declared in; a command is logged once, with its
    transition, where two transitions of its row share its instant (it was logged twice: once without its command,
    once without its transition).
- **The agenda is fast where a timeline stands.** On a large dataset (6 779 individuals, 8 548 steps) the
  agenda at step 7948 took 34.6 s: every step's state was indexed from scratch (and a refresh's check reindexed the
  whole state per removed copy). One sweep of the log now carries a single index forward, re-indexing only the slots
  the steps touched (`BaseSweep`, the timeline's `slotsAt` and `slotsTouched`), builds a step's state only when the
  step needs it, and finds what a later step executed through an index by cause: 0.6 s for the same agenda, its cost
  following the log's size. The sweep is kept with the generation, so `agenda(model, g, { cursor })` (the agenda of
  the fork at that step, item for item) and the new `dueNow(model, g, { cursor, limit })` (how many items are due at
  the clock, the first of them, the next one after) cost about 10 ms a step once it is made. `State.remove` no longer
  reindexes the state; the handlers of a command, the reactions to an event and an event's declarations are found
  once per model.
- **Items a generator left undone** (docs/OPERATION_SEMANTICS.md R1.6, §14 D26): an item armed by a step the recipe produced
  and due at or before the recipe's as-of is not due for a reader (the generator's history is complete up to its
  as-of by its own account); `interpreter.leftUndone(model, g, { cursor })` lists them apart, each with the warning
  that announces it (SYN-W011), `interpreter.runLeftUndone(model, g, { item })` runs one by the reader's choice at the
  clock, and `dueNow` counts them. Opened at its as-of, a generated history has nothing due.
- **`interpreter.generate(model, { scenario, seed })`**: the generator's history as a generation document, for the
  suite's generate-then-replay cases (A.2, item 6); the scenario in its JSON form.
- **A target through a `resolves` chain** (R2.5 item 2): the clauses up to the one that binds the owner are evaluated
  in their order, so `resolves Policy from …` then `resolves Holder from Policy` acts on the policy's holder; a
  refusal names the first binding of the chain that found nothing; a card naming another instance than the chain's is
  `malformed`; a clause reading a binding only a later clause makes is OPS-D09 in the report, not OPS-N03.
- **Which fields designate an entity** (R2.5, revised 2026-11-23): of the identity's type and in the command's own
  context, a field named `eId` or `e` with the identity's name (`venueCode` for a `Venue` identified by `code`); named
  as the identity, not `id`, only when the identity is typed by a value no other entity of the context is identified
  by under that name (`name : string` never designates); or the field an operation's `resolves E from command.f`
  reads. From a card the card fills those fields into the recorded arguments. A try whose target is the reader's to
  name and not named yet is listed `undecided`, the field in `undecided` (R2.17).
- **A fork from an inexact step says what it cannot hold** (R12.7, suite case 12.08): `fork(...)` returns `notKnown`,
  `[{ target, path }]`, the slots that show their final value as of the step (a later step may have set them without
  recording it); they keep that value (decision 17), and `evaluateChecks(..., { notKnown })` takes the list as is,
  so that a rule reading one is not decided (`inexact-at-step`). An exact log, or a fork from the last step, names none.
- **A not-in-state refusal names its machine and the states the operation leaves from** (`rejection.machine`,
  `rejection.from`, GENERATION-METAMODEL rule 11): a reader words the refusal from them, not from the `reason`.
- **A read-only entity synced by synchronous query is read through its source in a step** (R8.5, R2.7; suite case
  8.11): the state answers a reference to one, a path through it (`product.status`) and `resolves X from <identity>`
  with the source's instance as it stands, the step's own writes included, its slots through the source map. A
  precondition that read it was `unknown` (`notHeld: ["product.status"]`, `unresolved: ["ProductView"]`); it is now
  decided before and after the source changes, as `readView` already read it.
- **A precondition on the children's drawn fields is enforced** (`childPin`): `every c in children { P(c) }`,
  `exists c in children where P(c)`, and a precondition on the child a `resolves` binds (the latest, D7), when the
  children are generated per the row and walk no machine of their own: the children of a row that walks the
  transition get values that satisfy it (every child, or one for `exists`, and one at least), a certificate question
  checks it, and SYN-W007 no longer reports it. Its probes are sent where the children break it (a child that fails
  it, none that holds it, or the latest that fails it for a `resolves`, which the interpreter reads, D7). On a large story this removes 18 of its 30 replay
  differences; the suite's claims model settles on approved assessments.
- **A precondition on the targets of a list of references is enforced** (`links`): `every o in officials { P(o) }`,
  `exists o in officials where P(o)`, when the targets walk no machine of their own: a row that walks the transition
  links only targets that satisfy it (or one at least for `exists`), the others draw their links as before; a
  certificate question checks it, and too few satisfying targets is said in SYN-W007 for the rows concerned.
- **A field a step increments starts from its declared default** in the walk (`version = version + 1`,
  `version : int default(1)`): the step's change reads 1 → 2 and the row ends at 2, as the interpreter has it.
- **A reaction whose command can name no instance is not logged as run**: a reaction to an event about no instance
  (a recurring event, an external event that carries no identity of the owner), whose operation acts on an existing
  instance, is said in SYN-W011 (the interpreter refuses its command, `no-target`) and left out of the log; under
  D26 a reader finds it left undone. url-shortener's log replays with no difference (it had 724).
- **Steps due together at one instant are logged in R6.8's order** for different causes too: by the order their
  causes armed them, and one cause's by its events in order (two notices of one decision were in identifier order).
- **A command field names an instance as the contract says**: a field designates an entity of the command's own
  context only (`nom : string` no longer names another context's entity identified by `nom`); an identity typed by a
  value of one member is one identity with its compact text (GENERATION-METAMODEL.md, Individual): the card fills
  the value (`{ code: "284613" }`), a reader may type the text, and either finds the instance.
- **A run never goes back in time**: an overdue item (one a generator's log left pending, a fork's past) runs at the
  run's clock and its step is stamped there, not at the instant it fell due.
- **The replay checks the log against the agenda** (R12.8): a temporal event step stands where its deadline falls due
  (calendar offsets included), a tick on an occurrence of its schedule, a delivery at its due instant; and items the
  log runs at one instant while both pending follow R6.8's order. Ties alone: a generator's latency spreads reactions.
- **The replay checks that a log's steps follow on**: a transition that does not start where the log's step before
  on the instance left it is said (OPS-R04), steps without a command included. Rebuilding each step's state from
  the log's own `from`s, the replay did not see a step logged before the one it follows.

### Added (phase 6, steps 2 to 6: the interpreter)
- **The interpreter of docs/OPERATION_SEMANTICS.md 1.0**, `src/interpreter/`, pure and browser-safe, generation in and
  generation out, exported as `interpreter` (and in the browser bundle, `Synthy.interpreter`): `applyCommand` (one
  command at the clock, the twelve stages of R2.2: arguments, target, bindings, machines, preconditions, effects,
  transitions, constraints and invariants, postconditions, events; a refused command is a step with its rejection's
  kind, and what each failing precondition offers, R2.15), `next`, `runUntilQuiet`, `runUntil`, `runUntilNothingDue`
  (the agenda and the clock: reactions, commands issued by calls, compensations, relative and absolute deadlines,
  recurring ticks, deliveries between bounded contexts, projection refreshes, injections, in the order of R6.8,
  bounded by the step budget and the causal depth), `inject`, `applyEdit`, `undo`, `fork`, `replay`, `checkProbes`,
  `evaluate` (a safe operation's `returns`), `agenda`, `offers` (a broken agreement's compensations), `readView` (a
  synchronous query's view). The agenda is derived from the log, never stored.
- **Bounded contexts**: the interpreter keys instances by context, entity and identity, and runs each step in the view
  its operation's context has of the model (`DomainIndex.view`, `declared`, `contextOf`, `inContext`): Ordering's
  `Product` and Storefront's read-only `Product` are two classes.
- **Stubs** (§11): a call to an operation without a body of an infrastructure service is answered by its written stub
  (`<model>.stubs/<Operation>.ts`, listed in `stubs`, run by Node in a fresh `vm` context holding the ECMAScript
  globals only, without `Date` nor `Math.random`, within the stub time budget; `ctx.fail` rejects the step with kind
  `service-failure`, a broken contract with `stub-error`), else by its default one (R11.6). A browser host passes its
  own (`env.stubs`).
- **`synthesis run <domain> <generation.json> --out F (--command J | --steps N | --until-idle) [--at I]`**, the call
  `specy run` delegates to, and **`synthesis report <domain> [--stubs DIR] [--all] [--json]`**, the executability
  report of §10 (`executabilityReport`): each operation, reaction, event, projection, invariant and machine,
  executable, with a stub or not, with the codes OPS-N01 to N10, S01 to S05, W01 to W14, D01 to D09.
- **The conformance suite** of the operation semantics, a copy synced from the app with its models in parsed form
  and its runner (`test/fixtures/operation-semantics/`, `npm run sync:fixtures`), run by `test/conformance.test.ts`:
  every case passes or does not apply to this build (108 pass; the two cases of the reading before D3 do not apply).
- **The language changes of parser 2.1.0, read** (`BUILT_CHANGES`: D3, D4, D10, D14, D24): a refusal raises the
  error event its failing precondition names (`rejects "…" raising E`) and no other; a reaction's command takes the
  fields its mapping gives (`effects C { f = … }`); a read-only entity's `sourced-from Context.Entity { slot = field }`
  and its refresh clause (`every "…"`, `on change`) say what its refreshes copy and when; a transition's `emits`
  raises its events after the operation's; a decimal's `scale(n)` rounds what is assigned to it.
- **Copies that leave to the model what it says** (SYNTH-METAMODEL.md, Copy): a projection whose read-only entity
  names its source entity takes its source, its fields (the map, else the fields of the same name, its identity
  the source's) and its schedule from the model; a field the model maps may be written with its drift alone
  (`title retyped 10%`), and a projection's field may drift; SYN-E029 refuses a `from` other than the model's
  source, none when it names none, a path other than its map, a drift alone the model does not map, a schedule when
  the model declares its refresh; no SYN-W019 when the model declares one. The loader takes a copy without `source`
  or `fields`.
- **One spelling of a derived collection name**, `derivedCollectionNames` (src/edits/slots.ts), the rule metamodels'
  validator applies: the child's name with a lower-case initial or not, and their plurals (`s`, `es`, `y` → `ies`
  after any letter). The core reads a child collection under any of them, from the slot the generation holds it
  in; the report and the replay use the same function.
- **Replay of the generator's logs** (R12.8, `test/replay.test.ts`): a step without arguments is replayed on its
  `about` instance; on an inexact log (R12.7) only the rules over the slots it holds exactly are decided, and only
  the outcome, the transitions and the slots the interpreter computes are compared.
- **Checks**: a temporal constraint is checked against the instant the log says the value was assigned (R5.4, D19);
  duplicate detection is a failing check with no enforcement (R5.9); an `every` rule of an owner is about the owner,
  narrowed to the element it reads.
- **A bare enum member** assigned or passed to a field or parameter of that enum reads as a member of it (R3.1 item 8),
  in the interpreter and in the report; a derived child-collection name is read in a body as in a rule (W13).
- **The generator's walks, aligned on the interpreter** (so that its logs replay): every right-hand side of a step is
  read on the state before the step, its state field included (R3.2); a list of plain values starts empty and a
  list the core computes is kept (`append(stateHistory, status)`); a field the lifecycle owns, on a row no walk
  reached, is repaired like any other (parser 2.1.0 writes `null` as a literal, which made `x = null` an owned
  assignment and geolocation-routing infeasible).

### Changed (phase 6, step 1: one semantic core)
- **One evaluator of the model's expressions**, `src/core/expr.ts` (the rule evaluator, moved; `src/rules/evaluate.ts`
  re-exports it). The generator reads its rows through it (`src/engine/world.ts`: a row seen as an individual, its
  references followed, its children as its collections): what it derives from an invariant, its category rules, the
  payloads of the events its walks and reactions raise, the guards of reactions and of recurring events, what a
  walk's assignment stores beyond a literal or `now()`, a given's invariants. The engine's own evaluator
  (`engine/eval.ts` `evaluate`, `rowScope`) is gone; `eval.ts` keeps the path helpers and the planner's nominal
  durations.
- **The core, as docs/OPERATION_SEMANTICS.md says** (Appendix A.4): `x = null` and `x != null` are null tests (Q18), in the
  core, the walk planner's conjunct reader and the certificate's SQL; a number never equals a text, nor a boolean a
  text (Q21; an instance or a reference still equals its identity value); a bare name never a text, and a quoted text
  the parsed form writes as a path read as a text only by its shape (R1.2, until the parsed form marks texts);
  commands and events as typed records (`event.x`, `command.x`); a rule's parameters bound as R5.3 says
  (`compileRule`). Already so: calendar durations, `count` without nulls, `exists … where` as SQL.
- **A recurring event declared `about E`** is raised once for each instance of E whose guard holds, at each tick, in
  creation order; one without `about` once, when its guard holds (R7.4, Q11).
- **The generator's rejected commands are probes** (GENERATION-METAMODEL.md, Probes): rejected steps marked
  `probe: true`, `rejection.kind: precondition`, no error event named or raised, nothing caused by them. The vendored
  `schema/generation.schema.json` is metamodels' working copy, which has them.
- **What moved, per example** (the pins, `test/outputs.test.ts`, `test/fixtures/outputs.pinned.json`,
  `scripts/output-digests.mjs`): the orders examples' `OrderCancelled.lines` and `PaymentRefunded.orderId`, which the
  old evaluator could not read through `Order.lines` and `Payment.order`, now hold the order's lines and its identity;
  every example with rejected commands (orders, driver-, ride- and rider-management, payment, url-shortener,
  operation-labels) writes them as probes. No table moved otherwise.
- **Not yet** (said so the gaps are known): the walk planner still places deadlines with nominal offsets (a month 30
  days, a business day one) and walks the first machine of an entity (no example has two); its conjunct reader
  (`engine/joint.ts`) is aligned with the core on the points above but not yet folded into it.

### Added (the page's rulings of 2026-11-10)
- **A note can be broken** (`note … broken`, JSON `holds: false`): the generation writes the author's verdict.
- **The rules on a story's pins**: a generation with pins writes the model's rules evaluated on its pins and what they
  own, with their enforcement, by default (the rest as the checks mode says): an invariant or an agreement whether
  it holds or not, a field constraint only when it is broken (they hold by construction; `--checks rules` writes
  them all); a note and a rule on the same slot's value are both kept, with SYN-W020.
- **A same value may name an identity** (GENERATION-METAMODEL.md, Same value): by the field the model declares as
  the identity, its value the `$id`. A taken value may read another pin's identity (`badge = member.badge`),
  or give a pin its own identity from what another pin states, before any row is drawn: its `id` for its identity,
  the value it states for a slot otherwise (SYN-E027 when it states none, when the pin's own `id` differs, or along
  a chain, as the metamodels validator says); a copy that
  maps an identity into a field, or a field into the target's identity, writes that pair too (the shop's
  `sku ← id`, the bakery's `orderId ← Order.id`).
- **No made-up rejected attempt on a pin** (the lead's ruling): the rejected commands synthy sends as probes go to
  drawn rows only; a pin's history is what its author states, whatever the rejection rate.
- **`synthesis generation --view <file.json>`**: a view file (`timeZone`, `formats`, `locale`, the contexts' titles,
  `hide`, the layouts…) laid over the view synthy writes, member by member; `lens` the file's when it gives one;
  `contexts` the file's in its order, each laid over synthy's entry for the same context, then those synthy lists
  and the file does not name. The recipe records nothing of it. `mergeView` in the library.
- **Same-value labels**: a value taken from another pin may carry a description (`{ $pin, description }`,
  `:: "…"`), a copy's description labels the same values it writes.
- **`options.recurringEvents`**: `all` (default) or `with-effects`, the occurrences of a recurring temporal event
  that cause a step the document holds.
- **A pin's unstated slots**: the model's default, else empty when optional (no null rate), else drawn; the members
  of a value it states in part alike. A slot a pin states `none` stays empty (it was drawn again).
- **What would be refused now** (the page: a check is about the final state, never an earlier one): for each pin,
  the operations whose transition leaves the state it stands in, each precondition evaluated on the final state
  (`evaluateNextPreconditions`): `source.kind: precondition`, `name: <Class>.<operation>.<precondition>`,
  enforcement `rejection`, holding or not. The preconditions of the steps a pin took are not written (the step was
  accepted); the timeline gives a step's preconditions at the step before it (`checksAt(k)`, the step k + 1, on the
  state on screen). A precondition that reads a value of the command is not decided: cause `command-value`.
- **SYN-W020** only for a note and a rule on the same slot path, not the slot's `required`, kind or reference checks.
- Tests on the shop (`test/pins.test.ts`), with recurring events added to its stock room; the bakery story's new
  forms (`test/bakery.test.ts`).

### Fixed
- **A rule that quantifies is labelled by its name**: its reading on a card was its head alone (`every x in items`),
  which says nothing; the condition stays in `detail`.
- **A total or a curve on an integer measure** is split in whole units (it was split in the scenario's decimals,
  and the certificate's sum failed on the integer column); an integer measure takes an integer value (SYN-E011).
- **`x in { a, b }` read its members as `[object Object]`**: the parser writes a set's members as `{ path }` (a bare
  name, an enum value) or a tagged literal, and the generator compared the slot with their text, so every such
  precondition failed (commands sent against it, a rejection in a pin's history) and every such rule broke. Both
  are read as the parser writes them (`test/evaluate-checks.test.ts`).
- **A rule over an owned collection the model names no reference for** reads it by the name the generation gives
  it (`ownedCollectionName`, the one the owner's rules use: `certificatsMedicaux`), not only by a plain plural of
  the child's (`test/pins.test.ts`, the shop's bundles).

### Changed
- **The command is `synthesis`** (was `synthy`): the `bin` entry, `npm run synthesis`, the usage text, the messages
  and remedies that name a command, the generated dbt headers and fast-check banner, the MCP `check` tool's
  description, README and the unshipped ROADMAP items. Not renamed: the package (`specy-synthy`), the MCP server's
  name (`synthy`), the browser bundle (`dist/bundle/synthy.js`, `window.Synthy`), the files and tables it writes
  (`synthy-out/`, `synthy_transitions`, `synthy-manifest`), the `SYNTHY_*` variables, the dbt tags, and the released
  entries below. The package was never published, so there is no `synthy` alias.
- **`exists … where` reads as SQL** (ruling 2026-11-10): an element on which the condition is unknown is not
  selected, so `exists` over none selected is false, not unknown; `every` unchanged; a slot not held still decides
  nothing. On the examples, url-shortener's AnalyticsClickConsistency, BookmarkLinkConsistency and
  LinkSafetyConsistency now break on the starter (its ShortLinkId references are null), as the certificate said;
  the advisory rules each starter breaks are pinned in `test/evaluate-checks.test.ts`.
- **Refresh steps** name the projecting service in `projection.by` and carry no `operation`.

### Added
- **Why a rule is not decided, for a program**: each `unreadable` entry has a `cause` (`unreadable-rule`,
  `inexact-at-step`, `not-held`, `partial`, `beyond`), the `slot` and the instances it is `about`; the timeline passes
  the slots not known at a step (`checksAt`), and an instance known only by identity is no subject of a rule.
  `test/fixtures/inexact` (orders where shipping sets shippedAt from its command; `scripts/inexact-fixture.mjs`).
- **A story's view**: a generation with pins writes `view.lens` (the pins of their own, in the scenario's order,
  depth 0) and `view.contexts` (the contexts they span).
- **What a large journey needed of pins and copies** (each on the shop, `test/pins.test.ts`): two history states at
  one instant; a pin's history on a class whose walks follow a parent or reactions; a pin of a `per` row source
  placed by its link to a parent that holds no collection of it; a path a copy takes as its target's identity drawn
  unique on the source; a date copied from an instant kept typed (the certificate's question about a projection
  with a date failed on it); a pin's stated values kept against its steps and the preconditions the walk satisfies
  by drawing; a list of values a pin states written as stated; values taken from a value taken in turn.
- **References to an asynchronous projection point at the copy** (the lead's note of 2026-11-10): no longer drawn
  at the source; each copy begins at the run that created it, and a referencing row begins only once its copy exists
  (a drawn row picks among the copies created before it, or begins after the one it picks; a pin beginning earlier is
  refused). Pins link a projection's pin (`copy of`). `test/copies.test.ts`: the shop's shelf cards.
- **Associations and their links** (references that take several targets generated on their own,
  `seasons : Season 0..n`): no longer refused (SYN-E003 stays for a target generated in the row's own
  aggregate); a link table `<table>__<reference>` (owner, target, position) with its certificate facts (two foreign
  keys, the cardinality per owner); drawn rows draw a few distinct targets, a pin states its list (`-> [ a, b ]`).
  `test/pins.test.ts`: the shop's promotions.
- **Pins of a copy's target** (`copy of <key>`, JSON `copyOf`; SYNTH-METAMODEL.md, Pin): the copy of a pinned
  source row. On a re-entry its stated values replace the copy's (drift included), its other copied fields are
  copied as they are, its delay drawn no later than as-of; on a projection a label, a description and notes only,
  and the last run before as-of must select its source (SYN-E028 at check time when the source pin's history
  decides it). A history may begin before the horizon and never after as-of (SYN-E027); `Machine.state` names the
  machine (synthy walks the first). `.synth` printing of pins and copies (as metamodels' printer). The conformance
  pair `bakery.domain` / `bakery-story.synth` is synced; `test/bakery.test.ts`: synthy and the metamodels validator
  refuse 18 mutations of it with the same code, the story generates and validates, pins and copies round-trip
  through `.synth`.
- **Rules at a past step** (`checksAt(k)`, `generationAt(k)`): a slot whose value at k is not known (`inexactAt`)
  is not held then, so a rule that reads it is not decided at k, never judged on the final value.
- **Same values at a past step** (`sameValuesAt(k)`): a projection's copies that exist at k though a later run
  removes them keep their `copied by` pairs, derived from the copy's fields and the identity it keeps.
- **Re-entries and drift** (`copies` with `after`; SYNTH-METAMODEL.md, Copy, Re-entry and Drift): a writable
  entity's rows typed again by hand from another context's, one per source row its `where` selects, a delay drawn
  in `[min, max]` after the row is selected; values copied as they stand then, the other fields drawn, the clock at
  the copy's instant; `retyped` (a text written again with a small difference, a number rounded one place
  coarser), `mistyped` (one character or digit changed), `omitted` (null), on every row or on a rate's share, from
  streams of their own. Same values only where a copy and its source still agree (`typed again from <source>`). In
  the log, the copy is created by its machine's start transition at its instant, `causedBy` the source's step that
  selected it (with that step's event); without a machine, no step. SYN-E029 for drift a field cannot take, a
  population on the target; SYN-E028 for a pin on it.
  `test/reentries.test.ts` (10) on the fictional shop (`tags.synth.json`: price tags and stock cards): delays,
  drift, the shop's agreement `TagsMatchTheCatalogue` broken by exactly the drifted tags, same values, causes,
  determinism, refusals, the metamodels validator.
- **Pins** (`pins` in a scenario, JSON and YAML; SYNTH-METAMODEL.md, Pin): the individuals a story is about, among
  the drawn rows: identity (optional), values and links fixed, read and checked as given rows (`planGiven` reads
  them partially, and reports what breaks a rule instead of refusing it); a history walked at its instants; a state
  stated without a history ends the drawn walk; `in` a pinned owner, as its first parts within the `per` range;
  values taken from another pin as same values; label, description, notes. SYN-E027, SYN-E028, SYN-W018.
  `test/pins.test.ts` (12) on the fictional shop's story: values, links, identities, populations, history, owned
  parts, same values, notes, refusals, a rule broken on purpose, the timeline, the certificate, the validator.
- **Projections** (`copies` in a scenario, JSON and YAML; SYNTH-METAMODEL.md, Copy): a read-only entity
  `synced-via asynchronous-projection` is made from its source's rows at each run of a schedule (`refresh: { every,
  at }`): the source rows its `where` selects then, the mapped fields copied, the others drawn as for a given row.
  It lags its source between runs; the generation's log has one exact `refresh` step per run that changed it
  (`projection` with the `projected-by` adapter as `by`, no `operation`, created, removed, changes), and the folder's table holds
  it after its last run. A read-only entity read by synchronous query keeps no rows: references to it point at its
  source. Each copied field a copy and its source still hold the same is a same value of the generation (`copied
  by <adapter>`). SYN-E029 (a copy that does not resolve or does not hold), SYN-W019 (no schedule: copied at each
  change).
  `test/copies.test.ts` (9) on a fictional shop (`test/fixtures/shop`): copies and their lag, the timeline showing a
  copy absent until its run, synchronous queries, refusals, the certificate, the metamodels validator.
- **The timeline** (`src/edits/timeline.ts`, exported, `Synthy.timeline`): `timeline(generation, domain, { every })`
  → `at(k)`, the individuals as of step k; `asAtEnd(k, ref)`, the slots that show their final value at k
  (decision 17: those a later inexact step sets from what synthy cannot know); `checksAt(k, { about })`, the
  rules on the state at k with `now` the step's instant (the document's own checks only at the last step);
  `sameValuesAt(k)`; `describe(k)` (and `describeStep`): the instance, operation, command, outcome and rejection,
  transition, changes with before and after, created, removed, events, cause and effects, exactness, the patch
  of an edit, the instances it touched, what an inexact step may have set unrecorded; `inexactAt(k)`;
  `absentAt(k)` (instances not yet there, or no longer); `generationAt(k)` (one document, the whole log, the
  cursor at k). Checkpoints every 32 steps from one sweep; a jump undoes at most 32 steps, a step back one. A large model's
  starter, by a probe: sweep 70 ms, jump 0.3 ms. `test/timeline.test.ts` (19): on every example, stepping back, stepping
  forward and jumping give the same state at every step (a dense sample on the long logs), equal to `undoStep`
  from the end; the last step is the document, step 0 holds nothing a step created; an edited generation steps
  the same way; exactness, checks, same values, descriptions; `test/browser.test.ts`: the bundle gives Node's.
- **Hand edits** (`src/edits/`, exported, in the browser bundle), on the generation document's patches
  (`GENERATION-METAMODEL.md`, Patch): `applyPatch(generation, domain, patch, { at, evaluate })` →
  `{ ok, generation, step, touched, dangling }` or `{ ok: false, reason }`, pure (the input is never changed);
  a patch that does not fit the structure is refused with its reason and makes no patch, a rule it breaks is
  not refused (the check fails). It does what an edit leaves behind: the patch appended, its `edit` step at the
  generation's clock with what undoes it (`changes` with `from`, `created`, `removed`), the `$text` entries
  and same values made untrue removed, `$count` kept, the checks about the touched instances, their owners, the
  instances that refer to them and an agreement's other participants evaluated again (`evaluateChecks`),
  the notes about a changed slot removed, the cursor moved; after a deletion, the references left dangling.
  `describeSlots(domain, class)`, `describePath`, `fits`: what an editor offers and must refuse for each slot
  (kind, enum members by name, value members, accepted classes and one-or-several, owned collections, lists
  and sets, identity, the operations that reach it, the rules shown while typing); `applyPatch` refuses
  exactly what `fits` and `edit` say. `undoLastPatch`, `removePatch` (a skipped patch anywhere), `undoStep`
  (the state before any step: the primitive a timeline uses). `produceAgain(generation, domain, { scenario,
  createdAt, model, checks })`: the recipe run again with the model given, the patches replayed in order, those
  that no longer fit kept with the reason in `skipped`, the later ones tried all the same; `toRecipeForm`,
  `canProduceAgain` (a fork, stubs, another tool, an operation invoked by hand cannot be produced again);
  `duplicatePatch`. `synthesis generation --from <file.generation.json> [<domain>]`: produced again from a
  generation file, the model given or the one `model.file` names, `--individuals none` for the recipe form; a
  generation that cannot be produced again is an input error (exit 2). `test/edits.test.ts` (115 tests): each
  operation applies and is refused for each structural reason; the descriptions and `applyPatch` agree on
  every slot and on a pool of values of every kind; an edit breaking a rule of each kind fails its check with
  its enforcement; apply then undo gives the same individuals, log and patches; replay on the same model gives
  the edited generation again, on a changed model (a slot removed, an enum member removed, a reference to
  another class) skips exactly the patches that no longer fit; the recipe form round-trips; the CLI; every
  document written passes the metamodels validator (`specy validate`, GEN-*) when it is built.
  `test/browser.test.ts`: the bundle edits, undoes and replays as Node does.
- **`proposeIndividual(generation, domain, class, { owner, context, seed })`**: a plausible new individual for an
  editor's "add an instance", and the `add` that brings it: a fresh identity, its required slots drawn as the
  generator draws them, the initial state of its machine, optional slots null, the owned elements the model
  requires, the scenario's rollups and the equalities through its references, only the references the model
  requires (to an instance the generation holds); redrawn while it breaks a rule (agreements aside), up to
  twelve times. It holds every slot its class declares, a value or null, as the contract asks of an add.
  Tested on every class of the orders model and of a large story.
- **`recipe.options.checks`** (`facts`, `rules`, `none`): the checks a generation was written with; `produceAgain`
  and `synthesis generation --from` write the same ones again unless told otherwise.
- **What a valid document holds, the edit functions take.** A reference to a read-only entity also accepts every
  class of the bounded context it is sourced from (`reference.sourcedFrom`, `acceptsOf`); `describeSlots` and
  `describePath` take the individual, and recognise a collection of child entities a story names its own way by
  what it holds (`childCollections`, an empty one by the child no other slot holds, else the child its name
  starts with), as `applyPatch` does; a position into a list of references (`seasons[1]`) and an owned
  individual are described, with `editedBy` (a `relink` of the whole list; the element as a target of its own).
  `produceAgain` refused because the recipe no longer fits the model gives the generator's `conflicts` (or
  `details`); `synthesis generation --from` prints them. `test/edits.test.ts`: every slot path of every starter
  generation and of a large story is described, every reference fits.
- **Checks carry their enforcement**: `rejection` for a constraint or a precondition, an invariant's declared
  level (`rejection` when it declares none), none on an agreement or a derivation; a scenario rollup's check is
  a `derivation` (it was a `note`).
- **The model's rules evaluated on a generation** (`src/rules/`, exported, in the browser bundle as
  `Synthy.evaluateChecks`): `evaluateChecks(generation, domain, { about, now, scenario })` →
  `{ checks, unreadable }`, without a dataset, for the instance page's ✓ and ✗ after a hand edit. Checks in the
  generation's shape (`about`, `path` for a slot or an owned element, a label of at most 26 characters, `holds`,
  `detail`, `source`): field constraints (required, bounds, lengths, pattern, enum membership, `unique` within the
  generation, on value members and owned value elements too, the cardinality of references and that each names
  an instance), invariants (the entity's, those declared `on` it, its current state's from its state field or
  the log, its value types', `every` bodies on each element, at both enforcement levels), agreements (advisory),
  the scenario's rollups when the scenario is known. Each rule is compiled once against the model; a rule that
  cannot be read, or that an instance cannot decide (a slot the generation leaves out, an instance beyond it),
  yields no check and an `unreadable` entry with its reason. The reading of the language follows
  `docs/OPERATION_SEMANTICS.md` draft 1, §3 and §5: three-valued logic, an unknown invariant holds, measures in
  arithmetic, comparisons and sums. `about` evaluates some instances only (a large model, 6 779 individuals: 45 958
  checks in ~200 ms; five instances in under 20 ms). `toGeneration(…, { checks: 'rules' })` and
  `synthesis generation --checks facts|rules|none` write them into the generation; the default is unchanged.
  `test/evaluate-checks.test.ts` (32 tests): every example domain's starter, with the hard rules it breaks pinned
  to the generator gap behind each and what it leaves unreadable; a hand edit of each kind breaks exactly its
  rule; `about` gives the full run's checks; `test/browser.test.ts`: the bundle gives Node's result.
- **Generations** (`src/emit/generation.ts`, exported, in the browser bundle as `Synthy.toGeneration`): a
  dataset written as the generation document of the metamodels repo (`GENERATION-METAMODEL.md`,
  `https://specy.ai/schemas/generation/1.json`), the one document the Specy tools that deal with instances
  read and write. `toGeneration(dataset, domain, { name, createdAt, model, scenario, individuals, checks })`
  gives `model` (its digest, the SHA-256 of the model's canonical JSON as every Specy tool computes it,
  `modelDigest`; the parser; the file and SHA-256 the caller names), `recipe`
  (tool, version, seed, the scenario as a file with its digests or inline, as-of, horizon), `warnings`;
  `individuals`, every entity row once under the model's names (value types nested, instants in ISO 8601
  with their offset, references as `{ $ref, id }`, owned collections inside their owner: an order's `lines`
  as plain objects, an aggregate's child entities as individuals, under the declaring reference's name, else
  the name the aggregate's expressions use, else the child's name with a lower-case initial; `$context` when two contexts declare a
  name; synthy's own keys are not slots); `log`, one step per operation run (the operation, its command when
  the model declares one, its transition, the instance a start transition creates, the changes the model
  lets synthy know, the events it emitted, the step whose event caused it), per rejected command
  (precondition, condition, the state the instance stood in, reason, error event) and per event no command
  raised, numbered from 1, in time, causes before effects, every accepted step `exact: false`; `checks`,
  the rollups, products and equalities through a reference of the facts on each instance (an element of an
  owned value collection through the owner and its `path`, `lines[2]`), the equalities
  that hold also as `sameValues`. `individuals: 'none'` keeps the recipe alone. The same dataset and options
  give the same bytes. `allIndividuals`, `findIndividuals`, `historyOf` and `checksOf` read one back.
- **`synthesis generation [<domain>] [<scenario>]`**: writes one (`--out FILE`, or stdout), from a scenario or
  from the model's starter scenario (`--count`, `--reference-count`, `--months`; kept inline in the recipe),
  with `--name`, `--seed`, `--individuals all|none`, `--created-at`, and `--model-id`, `--model-file`,
  `--model-sha256`, `--scenario-file` to record the files the caller was given (`specy instances` in
  metamodels converts a model in any encoding and delegates here). Exit codes as the other commands; with
  `--json` and `--out`, a status document on stdout.
- **`synthesis show <generation.json> <Entity> <id>`** (`--context`, `--json`): one individual of a written
  generation, found by its identity or the start of it, nested ones included, with its checks and its
  history from the log.
- **`schema/generation.schema.json`**, a copy of the metamodels repo's, synced by `npm run sync:fixtures`.
  `test/generation.test.ts` (35 tests): the documents of the orders example, the teaching example and every
  example domain validate with metamodels' Ajv options; every individual once, every reference resolved,
  steps numbered and in order, causes earlier, the last change of a slot equal to the individual's value;
  determinism; the model's digest whatever the key order, the same from `orders.domain` and from a key-sorted
  copy of its parsed JSON; a starter generation made again from its recorded inline scenario and seed, with
  the same individuals and the same log; `individuals: none`; the command line's exit codes; `show`. `test/browser.test.ts`: the
  bundle writes the teaching example's generation byte for byte as Node does.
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

### Fixed
- **The rule evaluator** (from the semantics review, `docs/OPERATION_SEMANTICS.md` 1.1 §15): a reference pointing
  beyond the generation is not decided (no check, an `unreadable` entry counted by instance; it used to fail
  "names an instance", on every outbound reference of a story and on every instance referring to a deleted one);
  `number - measure`, `number + measure`, `number × measure` are measures and `measure ÷ measure` a ratio in the
  static types as in the values, and a comparison reads a measure on either side (`100000 - total > 0`,
  `0 < total` came out unknown and held silently); `count` leaves the nulls of a list out, in the evaluator and
  in the generator's own evaluation, as the certificate's SQL does (no pinned result changed); decimals compare as
  written, within half a millionth (it was 1e-9; the generator no longer moves a quotient to one that ends within
  six decimals); a collection a story holds only part of (`$count`) counts `$count` elements, in `count()`,
  `isEmpty()` and the reference's cardinality, and a rule that reads its elements is not decided.
- **One rule for which individual a reference names** (`src/emit/instances.ts`, GENERATION-METAMODEL.md,
  Individual, `$context`): entity and identity equal, `$context` equal or left out on either side. The evaluator
  followed a reference without `$context` to an individual with one as pointing beyond the generation; a
  deletion reported no dangling reference that left the `$context` out (a story's deletions announced
  nothing). Targets, identities an add brings, dangling references (in lists of references, owned individuals
  and values), checks, same values, duplicates, undo and `synthesis show` now follow it.
- **A bare name that resolves to nothing is never a text** (in the evaluator): only a quoted text is one. Such a
  rule is unreadable ("names nothing the model declares"), listed and not checked. It used to read the name as
  a text: a model's `count(…)` of a bare name and url-shortener's `AggregateAnalyticsNoPii`,
  `NoPiiInAnalytics` (`not contains PII`) and `AnalyticsRetention` (`retentionPeriod >= 24 months`, which held
  silently) are now unreadable; no other example rule relied on it. The generator already read such names as
  unresolved.
- **An edit removes a check only when it may have changed what the check says** (What an edit leaves behind,
  Checks). A check of a rule `evaluateChecks` reads is replaced by its new verdict, matched by `about`,
  `source.kind`, `source.name` whatever its label or `path` (a story's hand-labelled check is replaced, not
  doubled). One it cannot evaluate (a note, a precondition, a rule it cannot read) stays unless the edit changed
  its instance, and then only when its `path` names a slot the edit left alone; without a `path` it goes. The
  edit of a booking's `endDate` no longer takes away the story's agreement, precondition and invariant checks
  that do not read it. Undo follows the same rule.
- **One comparison for same values** (`sameValue`, Same value): equal as JSON values, decimals at their written
  precision, and two scalars of different kinds written the same (`214` and `"214"`). An edit no longer drops a
  pair a copy across systems keeps as text; the writer writes a pair only when its two values are so.
- **`$count` after an edit**: it goes when a whole list is set or relinked (the list is complete), and the edit
  step records every change of it (`$count.<slot>`, from and to), so undo puts it back exactly.
- **A duplicate loses the original's `$label`** (it keeps its `$text`): naming the copy is its caller's to do.
- **A collection the model leaves unnamed is named as its expressions name it, preconditions included.** The
  generator matched only `<child>s`; it now takes the collection an `exists`, `every` or `forall` of the owner
  quantifies over, when the members it reads are the child's or when it says the child's name in the plural
  (French plurals included). On a large model, three such collections now take the names its rules use
  (they took the child's name); no
  example or fixture of synthy has such a collection, so no other generation changes.
- **A state invariant on a field the lifecycle owns is repaired.** A field only an operation sets
  (`paidAt = now()` on a payment operation) that a row's walk never set was left undefined until the row was
  written, and the repair read undefined as "not known yet": `paidAt is defined or amount = 0` held on every
  validated registration of a large model, 33 of which broke it as written. The field is now null from
  the start, the repair sees the invariant false and sets what it may change (`amount = 0`). That model's starter
  has no rejection-level invariant failing but one (`SYN-W012`).
- **Invariants of a value type held as a field are made to hold.** `if totalRatings > 0 { value = ratingSum /
  totalRatings }` is derived when its condition holds, the quotient moved into the bounds of the field it sets
  (`value` in 1..5, the numerator wrapped into the range) and kept whole (written with six decimals, it equals
  what it was computed from, as the evaluator now compares decimals); `startDate <= endDate`, `expiresAt >
  inspectedAt` swap the two members, or mirror the free one across the other; conjunctions are solved part by
  part. A value that still breaks one after six draws keeps its last, repaired draw (it used to be redrawn once
  more, unchecked) and the generation warns: `SYN-W012` "Invariants of value types the generator could not make
  hold on every value", with the number of values and the fields that hold them (alert-level ones are the
  data's to break: no warning). driver-management (82 averages, 1 inspection) and retail-media (2 flights) no
  longer break them.
- **A required value whose members are all null is an object of nulls, not null.** The generation writer folded
  every all-null value to `null`, which made a required value type field whose members are all optional
  (url-shortener's `Bookmark.metadata : PageMetadata`) look absent; it now does so only where the field holding the
  value is optional. Generations of url-shortener (2 bookmarks) and payment (`Receipt.fareBreakdown`, whose members
  are typed by a type declared elsewhere) change; the output folder does not.
- **A field a transition sets keeps its declared default until it is set.** A field the lifecycle owns (an
  operation on a transition sets it to a literal, `now()` or `today()`) was null on every row whose walk never
  reached that transition, default or not: `checkedIn : boolean required default(false)` set to `true` by a
  later operation came out null on the rows that had not checked in, which broke `required` (and the
  certificate's not-null question when the field is `required`). It now holds its default from the row's
  creation until a step sets it, and stays null only when it declares none. The same holds wherever synthy
  reads a row as it stood at an instant: the snapshots preconditions, reaction guards, deadlines and rejected
  commands are decided on (`rowSnaps`, and `pathSnaps` when the planner decides which paths a precondition
  allows), and the certificate's SQL for a walk-set field at an instant (`COALESCE` with the default). The
  generation's log starts that field's first change from the default (`from: false, to: true`).
  `DomainIndex.defaultOf(field)` gives a field's default as a value of its type (shared with the generator).
  `test/managed-defaults.test.ts` (4 tests, on a fictional variant of the orders model).
- **Values change, not the format.** Columns of such fields on rows that never took the setting transition
  now hold the default instead of null, and so do the event payloads that carry them. Among the example
  domains, with their starter scenarios: business-loan (`Loan.contractVersion` 1 and `Loan.daysPastDue` 0
  instead of null on every loan; `synthy_events` payloads that carry them) and payment
  (`Payment.debtRecorded` false instead of null on the 80 payments of 100 that recorded no debt). Every other
  example domain and every orders scenario (orders, teaching, rules, links, bad-quarter, catalogue) gives the
  same bytes; rejected commands did not move anywhere. driver-management's `Driver.availability`
  (`default(offline)`) was already set by "Register driver" on every row. `test/invariants.test.ts` relied on
  business-loan's null `daysPastDue` to show a rule reading a missing value as unknown; it now blanks the value
  on purpose.
- **A field a step assigns from what synthy cannot evaluate is drawn, not left null.** A field one transition
  sets to a literal (so the lifecycle owns it) and another assigns from a command argument
  (`creates T { amount = command.amount }` on the start transition, `sets T { amount = 0 }` later) was null on
  the rows that never took the literal step, `required` or not. The walk now records, per row, the fields whose
  last assignment along its path is one it cannot evaluate; the generator draws them as ordinary fields of their
  type and constraints (and the repair pass may change them, as any drawn field), and a later step that sets a
  literal overrides the value as before. The walk also computes what it can from what it knows by then:
  arithmetic over literals, declared defaults and the fields it set earlier (`contractVersion = contractVersion
  + 1`). Snapshots read such a field as the row's own value after its last assignment, and as unknown between an
  opaque assignment and a later one; the certificate asks no SQL question that reads such a field at an instant
  (none of the examples did). In the generation, a change whose earlier value is not known (drawn at creation,
  then overridden) has no `from`; a drawn value that stays reads `from: null, to: <the value>` on the creating
  step. `test/managed-defaults.test.ts` grows to 6 tests on the fictional model (`depositAmount : decimal
  required min(0)` from the command, 0 on either cancellation; `revision : int default(1)`, `revision + 1` on
  shipping).
- **A guard over every example.** `test/managed-defaults.test.ts` also generates every example domain's starter
  and the orders scenarios (orders, teaching, rules, links, and bad-quarter and catalogue when the `.synth`
  parser is here) and asks that no column of a field declared `required` holds a null (17 tests).
- **Values that moved with this one**: business-loan only. `Loan.contractVersion` is 2 on the 40 loans that were
  restructured (1 before), and so is it in the event payloads that carry it. `Loan.daysPastDue`, whose last
  assignment on delinquent and defaulted loans is `computedDaysPastDue` (not evaluable), is drawn there, and an
  `int` field's ordinary draw with `default(0)` is 0: its values did not move. Every other example gives the
  same bytes.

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

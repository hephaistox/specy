# Operation semantics

Version 1.0, 2026-11-22. Normative. The interpreter's behaviour is the meaning of the language: a model means what
running its operations does, and this document says what that is. Its conformance suite,
`conformance/operation-semantics.conformance.json`, is normative with it: an interpreter conforms when it passes every case
of the suite that applies to it, and where the document and the suite disagree, the disagreement is a defect of
both, to be fixed in both (§13).

The questions this document once left open were decided on 2026-11-22: §14 lists the decisions (D26 to D29 added on
2026-11-23), and
Appendix C the alternatives not taken. Some decisions call for a language change; parser 2.1.0
has them all. A rule that depends on one says what the interpreter does "until the grammar has" it: that reading
applies to a model parsed without the construct (by a parser before 2.1.0), and the rule itself to a parse that
carries it. Appendix A says what
implementations still lack. The interpreter, its semantic core and its expression evaluator are synthesis'
(`src/interpreter`, `src/engine`): the metamodels repository's `specy run` delegates to `synthesis run`, as
`specy instances` delegates to synthesis' generator, and synthesis' browser bundle runs the same interpreter in a
page. The metamodels it reads, `DOMAIN-METAMODEL.md`, `GENERATION-METAMODEL.md` and `ACCEPTANCE-METAMODEL.md`, are
the metamodels repository's.

It says what happens to a set of instances when a command is applied, when time passes, when an event crosses
a context and when a reader edits an instance; what cannot run, and what stands in for it. It does not cover
queries beyond what an operation reads, the API surface, deployment, or the user interface, except where a
reader's interface is behaviour: what a card lists, tries and offers (R2.17 to R2.19).

## 0. Conventions

- **Interpreter**: synthesis' implementation of this document (`synthesis run`, its browser bundle, `specy run`).
- **Reader**: whoever drives the interpreter: a person on an instance page, an agent, a CLI caller.
- **Instance**: an individual of the generation format (`GENERATION-METAMODEL.md`, Individual). **Step**: one
  entry of a generation's log. **Run**: the steps one interpreter session appends to one generation.
- **Target**: the instance an operation acts on. **Binding**: a name an operation body gives to an instance
  (through `resolves`, `creates`, or the target itself).
- **Unknown**: the third truth value of expressions; **not held**, the value of what a document does not hold
  (R3.4).
- Rules are numbered R*section*.*n*. A number, once given, keeps its meaning. Each rule ends with where it
  comes from:

| Tag | Meaning |
|---|---|
| `[MM X]` | `DOMAIN-METAMODEL.md` states it, under heading X |
| `[G x]` | `domain.ebnf` states it, in production x or semantic rule x |
| `[GEN X]` | `GENERATION-METAMODEL.md`, heading X |
| `[ACC X]` | `ACCEPTANCE-METAMODEL.md`, heading X |
| `[§14 Dn]` | decision n of this document, taken on 2026-11-22 among alternatives (Appendix C) |
| `[Here]` | the language is silent; this document decides |
| `[synthesis f]` | synthesis' generator already behaves this way, in `src/engine/f` unless another path is given |

- The examples come from the orders model after the model changes M1 to M3 (§10.8), written out in
  `conformance/operation-semantics.orders.domain`, the module of the metamodels repository's
  `examples/ecommerce/v2/orders.domain`; where a rule needs a construct
  that model lacks (a temporal or external event, a projection, an agreement, a compensation), they come from
  **orders+**, `conformance/operation-semantics.shop.domain`: the same module inside a context `Ordering`, with the
  additions of Appendix B and a context `Storefront`. Both validate with `specy validate`.

## 1. State

**R1.1 The model.** A run interprets one model: every file of one organization, read in the parsed form that
`specy-domain parse` writes. The four encodings of a model reach that form through the same parser, so they
have one meaning [MODEL-FORMATS.md]. Since parser 2.1.0, `specy-domain parse` given the files of one
organization writes one model of them. Given the files parsed one by one, by an earlier parser, the interpreter
merges them, contexts and modules matched by name, before it resolves any name [Here]. The model does not change during a run. A generation records the
model's digest; when the model on disk has another digest the generation is stale, and the interpreter appends
nothing to it: the reader regenerates it, which replays its log on the new model (R12.8) [GEN Provenance].

**R1.2 Texts and names.** A text is what the model writes between quotes. A bare name is never a text: a
one-segment name that resolves to nothing in scope (R3.1, R5.10) makes its clause unreadable, so that the
operation is not executable (OPS-N03) and the rule is not checked (OPS-W05) [Here]. A named argument is
`n = e` in an argument list where the language allows one [G argList].

The parsed form keeps both apart since parser 2.0.0: a quoted text is `{ "kind": "string", "value": … }`, a
named argument `{ "kind": "named", "name": …, "value": … }`, and a call's arguments are all named or all
positional [MM Texts, names, arguments and durations; MODEL-FORMATS.md]. Since parser 2.1.0, `true`, `false`
and `null` are literals too, no longer paths. A model parsed by an earlier parser is parsed again before it is
interpreted, since that form wrote a text like a name and a named argument like a comparison [Here].

**R1.3 Instances.** The interpreter holds instances keyed by bounded context, entity and identity, in the shape
of the generation format [GEN Individual]: entities, aggregate roots with their owned children inside them, and
the local copies of asynchronous projections (R8.6). It holds no instance of a read-only entity synced by
synchronous query: those are views of their source (R8.5) [MM Read-only Entity (Master Data)]. A value of a
value type is immutable and equals another when all their members are equal [MM Value Type]. Two references
are equal when they name the same entity and identity; a reference equals the instance it names [Here]. When a
generation is read rather than built by a run, some values are *not held*: a slot the document leaves out, an
instance it names but does not hold, the slots of a `$partial` instance (R3.4) [GEN Individual; §14 D16].

**R1.4 Where a machine's state lives.** For each state machine of an entity, the **state field** is the first
field, in declaration order, whose type is an enum holding every state of the machine, matched by name or by
name ignoring case [synthesis `domain/index.ts` `stateBinding`; Here]. When no field qualifies, the interpreter
keeps the state in a slot of its own, `$state.<Machine>` [Here; synthesis writes a `_state` column, SYN-W006]. The
current state of an instance in a machine is the value of its state field. An instance that does not exist yet
is in `[*]`. An instance whose state field holds no state of the machine (null, or a value that is not a state)
is outside the machine (R4.7).

**R1.5 The clock.** A run has one simulated clock for the whole organization: an instant in UTC with
millisecond precision. It starts at the `at` of the generation's last step, else at the recipe's `asOf`, else
where the reader sets it. It never goes back [GEN Rules of the document, 3]. It moves forward only when an
agenda item due later is executed (R7.6) or when the reader advances it [Here]. Within one step every
evaluation of `now()` returns the step's `at`, and `today()` its date in UTC [synthesis eval.ts; Here for
UTC].

**R1.6 The agenda.** The agenda is what is due to happen [Here]. Each item has a due instant, a
sequence number taken from a counter of the run when the item is inserted, the step and event that caused it,
in a model with several bounded contexts the context it runs in (for a delivery, the consuming one), and one of
these kinds:

| Kind | Put there by | Executed as |
|---|---|---|
| `command` | a reaction (R6.5), an invariant's compensation (R5.6), a call to a command (R3.11) | a command step |
| `deadline` | a relative or absolute temporal event armed (R7.2, R7.3) | an event step, if its guard holds |
| `tick` | a recurring temporal event (R7.4) | event steps, one per instance whose guard holds |
| `delivery` | an event raised in one context and consumed as an external event in another (R8.2) | an event step in the consuming context |
| `refresh` | a change to the source of an asynchronous projection (R8.6) | a refresh step |
| `injection` | the reader, scheduling an external event (R8.3) | an event step |

The agenda is not stored. The agenda after step *k* is a function of the model, the state before step 1, the
run options and steps 1 to *k*; the one exception is a scheduled injection, which is the reader's input and is
stored with the run options (R1.8) [Here].

**Items a generator left undone.** An item armed by a step the recipe produced (`origin` left out or `recipe` [GEN
Log]) and due at or before the recipe's as-of (`recipe.asOf`, else the instant of the recipe's last step) is not
due for a reader [§14 D26]. The generator's history is complete up to its as-of by its own
account, and what it did not carry out it announces in its `warnings` (SYN-W011 for a reaction it does not carry
out); run at the reader's clock, such items would add steps the generator never meant. They are listed apart, on
request, as left undone by the generator, each with the warning that announces it, and the reader may run one by
choice (R7.6): a reader's step at the current clock, `origin: agenda`, caused by the step that armed the item. An
item a recipe step armed that is due after the as-of, and every item a reader's step arms, is due as R6.8 says.
What is due, what the run commands execute (R7.6), and the checking of probes (R2.16) read the agenda the same way.

**R1.7 The log.** The log is the generation's log [GEN Log]. The interpreter appends to it and never rewrites
a step; every step it appends is exact [GEN Log, Exactness].

**R1.8 The random source and the run options.** Identities, correlation identifiers, default values and
default stubs draw from a pseudo-random source. The stream of step *k* is derived from the recipe's seed and *k*
alone, so what a step draws does not depend on what earlier steps drew [Here; synthesis applies the same principle
with its anchored streams]. A run also has options, recorded in the generation's `run` (Appendix A.1) so that a
replay gives the same log [Here]:

| Option | Default | Effect |
|---|---|---|
| reaction latency | 0 s [§14 D12] | a reaction's command is due this long after the event (R6.5) |
| delivery latency | 0 s | an event reaches another context this long after it was raised (R8.2) |
| refresh policy, per projection | on change, lag 0 s, until the model declares one (R8.6) | when a projection's copy is refreshed |
| horizon | the recipe's `horizon.to` | no tick and no deadline beyond it is executed |
| step budget | 1 000 steps per run command | R6.9 |
| causal depth | 64 | R6.9 |
| inline call depth | 32 | R3.9 |
| stub time budget | 100 ms per call | R11.5 |
| disabled recurring events | none | R7.4 |
| scheduled injections | none | R8.3 |

**R1.9 Determinism.** Given the model, the instances before step 1, the run options, the seed, the stubs by
digest, and the reader's inputs (the commands invoked with their arguments, the edits, the clock moves, the
injections), the interpreter appends the same log every time, equal as canonical JSON [Here].
The pseudo-random algorithm is the interpreter's; the conformance suite therefore names drawn values by
variables (§13.1).

**R1.10 State as of a step.** The state after step *k* is the state before step 1 with steps 1 to *k* applied.
The generation format computes it backward from the last step [GEN Log, State as of a step]; for exact steps
the two computations give the same instances.

## 2. One command, step by step

**R2.1 Where commands come from.**

| Origin | Arguments | `causedBy` |
|---|---|---|
| The reader: the operation menu of an instance card, a "new" action on a class (R2.17), an offered action (R2.19), `specy run --command` | given by the reader; a field that designates the card's entity (R2.5) is filled with its identity | none |
| A reaction (R6.5) | from the event (R6.6) | the step and the event |
| A compensation (R5.6) | from the instance that broke the invariant (R5.6) | the step |
| A call to a command (R3.11) | the call's arguments | the step |

The reader may invoke any command, including one that no API interface exposes and that the message surface
therefore leaves to reactions [MM Software System's Message Surface]; the step then has no `causedBy`, which
marks it as the reader's [Here].

**R2.2 The order of a step.** Applying one command does the following, in this order. A rejection at any point
stops it and produces the rejected step of R2.10.

1. **Handler**: the operation that handles the command (R2.3).
2. **Arguments**: the command's fields are checked (R2.4).
3. **Target**: the instance the operation acts on, or the decision that it creates one (R2.5, R2.6). When the
   target is the instance a `resolves <Owner>` clause binds (R2.5, item 2), it is left to stage 4.
4. **Bindings**: the `resolves` clauses, in textual order (R2.7); the clause that resolves the owner gives the
   target left to this stage, and may read what the clauses before it bound.
5. **Admission by the machines**: for each machine the operation takes part in, the transitions it may take
   from the target's current state (R4.2).
6. **Preconditions**: those of the operation, then those of the candidate transitions, which select the
   transition (R2.8, R4.2).
7. **Effects**: `creates`, `sets`, calls and `foreach`, in textual order (§3).
8. **Transitions**: the state fields take the targets of the transitions selected (R4.4).
9. **Constraints and invariants** of what the step changed (§5).
10. **Postconditions** (R2.13).
11. **Events**: the payloads of the `emits` clauses, then `returns` (R6.1, R3.13).
12. **Commit**: the step is appended, then its consequences enter the agenda (R6.8).

The transition is *selected* before the effects, because a transition's own preconditions decide which
transition applies, and *applied* after them, so that it overrides what the effects wrote to the state field
[Here]. A step records each slot it changed once, from its value before the step to its value after,
whatever happened to it in between; a slot of an instance the step created is recorded with no `from` [Here].

**R2.3 Handler.** The handler is the operation that names the command with `"Label" on Command` [MM Command;
G operationDef]. When no operation names it, the command cannot run (OPS-N01). When several do, which the
language forbids [G semantic rule 4], it cannot run either (OPS-N02). Invoked, such a command is refused before
any step is appended, with the code, since there is no operation to record [Here].

**R2.4 Arguments.** The arguments are the command's identity and fields [G commandDef]. A field not declared
`optional` must have a value; every value must be of the field's type and satisfy its constraints, and every
value of a value type its invariants [MM Value Type; Here for commands]. Otherwise the command is rejected with
kind `malformed`, or `invariant` when a value type's invariant fails, before anything else is read. A
`PlaceOrder` whose line has `total` 150.00 for 2 × 100.00 is rejected by `LineRequest.lineTotalConsistency`.
The command's identity field, when it designates no entity (R2.5) and the reader leaves it empty, is drawn (R2.20).

**R2.5 Target.** A field of a command or of an event **designates** an entity `E` of its bounded context when
its type is the type of `E`'s identity and [Here; revised 2026-11-23]:

- its name is `E`'s name with a lower-case initial followed by `Id`, or by the identity's name with an
  upper-case initial: `orderId` for `Order`, `venueCode` for a `Venue` whose identity is `code`; or
- its name is the identity's own name, not `id`, the identity's type is a value type, and no other entity of the
  context has an identity of that name and type: `code : StructureCode`. A field of a plain type never
  designates by that name alone: `name : string` does not designate an entity whose identity is `name : string`;
- or, for one operation, it is the field its clause `resolves E from <command>.<field>` reads: the model says
  that the field identifies `E`. A name the rules above do not recognise (`slotId` for `Booking`) designates
  nothing otherwise; the model's owner renames it, and an operation left without a target is reported (OPS-W03).

A field that names an entity of another bounded context designates nothing: a context reaches another's state
through a read-only copy of its own (R8.4), and the field then designates that copy's entity. For an event
declared `about E`, a field named as `E`'s identity, of its type, designates `E` whatever that type, since the
declaration says which entity is meant: `Incremented { number : int }` about `Counter` names the counter (R6.2,
item 1).

Unless the operation creates its owner (R2.6), its target is the first of these that applies [Here]:

1. the instance the reader invoked it from (R2.1); a field of the command that designates the owner, or the
   clause that resolves the owner (item 2), naming another instance makes the command `malformed`;
2. the instance bound by the first clause `resolves <Owner> from …` of the body, evaluated in its place among
   the `resolves` clauses (R2.2, stage 4; R2.7), so that it reads the bindings the clauses before it made. In
   `resolves Policy from notifyPolicyHolder.policyId` then `resolves Holder from Policy`, an operation of
   `Holder` acts on the policy's holder;
3. the instance whose identity a field of the command designating the owner holds. If several fields do, the
   command's identity field if it is one of them, else the first declared.

When none applies, the command is rejected with kind `no-target`, and the operation can only run from an
instance card (OPS-W03). When one applies but no instance has that identity, it is rejected with kind
`not-found`; through a chain of `resolves` clauses, the reason names the first binding of the chain that found
nothing ("No Policy with identity ‹v›"), never an identity the chain did not reach. Such an operation is
executable, with no code; a clause of the chain that reads a binding only a later clause makes is reported
(OPS-D09) and finds nothing. An operation of a domain or application service has no target; its step is about the first
instance a `resolves` binds, else the first instance the step changes [Here].

`"Confirm an order after payment"` takes its target from `resolves Order from confirmOrder.orderId`; so do all
the orders model's command operations except the two that create.

**R2.6 Creation.** An operation creates an instance of its owner when its body has a `creates <Owner>` clause
outside any `foreach`, or when it names a start transition `[*] --> s` of one of the owner's machines and the
invocation designates no instance under R2.5 [Here; MM State machine, "One start state"; §14 D2]. A creation
has no target before the effects; the instance it creates is the target from then on. An operation with
`creates <Owner>` is never applied to an existing instance: invoked from an instance card, it creates another
one, and if it also names a transition from a non-start state that transition is never taken (OPS-D03).
`"Place a new order"` creates an `Order`; `"Process payment for an order"` creates a `Payment`.

**R2.7 Bindings.** A clause `resolves X from e` binds the name `X` [G resolvesClause]. The clauses are
evaluated in textual order, each against the state before the step and the bindings made before it [Here]. The
target is in scope by its owner's name from the start when the card or a command field gives it, else from the
clause that binds it (R2.5, item 2). The value of `e` decides how [Here]:

- an instance of `X`, or a reference to one: that instance;
- an identity value: the instance of `X` with that identity, as the repository's `getById` would return it
  [MM Repository]; for a read-only entity synced by query, the source's instance (R8.5);
- an instance or a reference of another entity `E`: if `E` has exactly one single-valued reference to `X`, the
  instance it points at; otherwise, if `X` has exactly one single-valued reference to `E`, the instances of `X`
  that point at this one, and when there are several, the one created last (OPS-W04) [§14 D7]; in any other
  case the operation cannot run (OPS-N05);
- a list: each element resolved as above, and `X` is bound to the list;
- null or unknown: nothing.

When nothing is found, `X` is bound to null and marked unresolved. Preconditions that read it are unknown
(R2.8); an effect that needs it rejects the step with kind `not-found`. `"Confirm an order after payment"`
binds `Payment` through `Payment.order : Order 1..1`: the payment of the order, or the latest of its payments.
`StockService.restock` binds each line's `Product` from `line.product`, a reference.

**R2.8 Preconditions.** Every precondition of the operation, in textual order, then those of its candidate
transitions (R4.2), is evaluated against the state before the step, with the command, the target and the
bindings in scope [MM Precondition and postcondition; G preconditionClause]. A precondition holds only when it
evaluates to true. False or unknown rejects the command with kind `precondition` (or `transition-precondition`),
the precondition's name, its condition as written and its `rejects` reason [MM Precondition, "Enforcement is
always rejection"; §14 D5]. When the value is unknown, the rejection says so (`unknown: true`) and names the
bindings that were unresolved (`unresolved`) and the paths not held, as the condition writes them (`notHeld`),
because the model's reason may not describe that case: a `PlaceOrder` for a customer identity no customer has is
refused with "A suspended or closed customer may not place an order", marked unknown, `Customer` unresolved. All preconditions are evaluated; the first that fails,
in textual order, is the rejection, and the others that fail are listed with it (`rejection.also`). A
precondition that cannot be evaluated at all, because it names nothing or calls an undefined function, is never
skipped: the operation is not executable (OPS-N03, OPS-N04).

**R2.9 Rejection kinds.**

| Kind | When | Reason given, and the rule named |
|---|---|---|
| `malformed` | an argument is missing, of the wrong type, or breaks a constraint; a field names another instance than the card's (R2.4, R2.5) | the field and the constraint, also in `field` and `constraint`, the constraint as the model spells it (`maxLength(500)`, `required`) |
| `no-target` | no target can be found (R2.5) | "‹Command› designates no ‹Owner›" |
| `not-found` | the target, or an instance an effect needs, does not exist (R2.5, R2.7), or a collection a `foreach` iterates is not held (R3.7) | "No ‹Entity› with identity ‹v›", or "No ‹Entity› from ‹e›" for one resolved from an instance that has none, or "‹path› is not held" |
| `not-in-state` | no transition of a machine leaves the current state on this operation (R4.2) | "‹Label› is not possible from ‹state›; it is from ‹states›" |
| `precondition` | a precondition of the operation is false or unknown (R2.8) | its `rejects` text |
| `transition-precondition` | every candidate transition has a failing precondition (R4.2) | the first one's `rejects` text |
| `invariant` | a rejection-level invariant does not hold (R5.6), or a value type's invariant (R2.4, R3.4) | the invariant's description, else its name; its name in `invariant` |
| `constraint` | a value assigned breaks a field constraint (R5.4) | the field and the constraint, also in `field` and `constraint` |
| `callee` | an operation called inline was rejected (R3.8, R3.9) | the callee's rejection, nested |
| `service-failure` | a stub declared that the external capability failed (R11.4) | the stub's text |
| `stub-error` | a stub broke its contract: it threw, overran its time budget, returned a value of the wrong type (R11.5) | the error |

Only `precondition` and `transition-precondition` carry a reason written by the modeller [G
preconditionClause]; the interpreter writes the others.

**R2.10 What a rejection leaves.** A rejected command leaves the state as it was: no instance created, no slot
changed, no transition taken, no event other than its error event (R2.11), and no stub effect, since stubs have
none (§11) [MM Precondition, "no state change occurs"]. It is appended as a step of kind `command` with
`outcome: rejected`, the command and its arguments, and the rejection [GEN Log]. Nothing later steps depend on
is consumed: the next step's random stream does not depend on it (R1.8).

**R2.11 The error event of a rejection.** A precondition may name the error event its failure raises:
`precondition p { … } rejects "…" raising E`, where `E` is an error event of the model [§14 D3]. When a command
is refused by such a precondition, the refused step raises `E`: it is listed in the step's `events` and named in
`rejection.errorEvent`. A refusal for any other reason (another precondition, the machine, an invariant, a
missing instance) raises no event, except a stub's failure that names one (R11.4). Its payload is completed as
in R6.2, and reactions to it run as reactions to any event (R6.5) [MM Command, "Failure produces an error
event"; MM Precondition, "returned (as an error event when the behavior was triggered by a command)"; MM Error
Event].

Until the grammar has `raising` (Appendix A.1): when a command `C` is refused, whatever the kind, and the model
declares an error event `caused-by C`, the refused step raises it;
when several are declared, the first in declaration order [synthesis rejections.ts]. In the orders model no error
event is declared since M1: `PaymentFailed` is an external event from the payment provider, and a refused
`ProcessPayment` raises nothing.

**R2.12 Atomicity.** A command step is all or nothing [Here; MM Aggregate; MM Bounded Context]. Its scope is
everything the handler does within its bounded context, including the operations it calls inline on other
instances and other aggregates (R3.9): a domain service may change several aggregates [MM Domain Service]. It
never spans contexts: a call to a command of another context becomes a later step (R3.11), because a
transaction cannot cross a context boundary [MM Bounded Context].

**R2.13 Postconditions.** After the invariants, each postcondition of the operation and of the transitions
taken is evaluated; `state_before.<path>` and `state_after.<path>` name the two states, and a bare path reads
the state after [MM Postcondition; G postconditionClause; Here for the bare path]. A false postcondition does
not reject: the step is accepted and carries defect OPS-D10, because a failing postcondition means the model or
its implementation is wrong [MM Postcondition, "detected and reported, never rejected"]. Unknown records
nothing.

**R2.14 `safe`, `unsafe`, `idempotent`** [MM Operation; G safetyDecl].

- A command is always a step, whatever its handler declares. Evaluating a `safe` operation that handles no
  command from an instance card (`PricingCalculator.computeTotal`) shows its `returns` and appends nothing
  [Here].
- A `safe` operation whose body has `creates`, `sets` or `emits` is a defect (OPS-D04); its effects are
  applied when it runs inside a step, because the body says what it does, and evaluating it alone from a card
  is refused, since that would change state without a step [Here]. The grammar already forbids such clauses on
  read-only entities [G safeOperationsBlock].
- `idempotent` is a claim the interpreter checks, not a delivery guarantee. When a step applies an idempotent
  operation to an instance with the same arguments as the last accepted step that applied it there, and
  changes a slot, the step carries defect OPS-D11. Commands are not deduplicated by their identity [Here].

**R2.15 What a rejection offers.** For each failing precondition, the interpreter lists the operations that
could make it hold, from the model alone, each with its executability (§10) [Here]. For
an atom `X.f = v`, `X.f in {…}` or `X.f is defined`: when `X` was unresolved, the operations that create an `X`;
otherwise the operations that take `X` to state `v` by a transition (when `f` is a state field) or that assign
`f` such a value in a `creates X` or `sets X`. Operations that can be invoked on the same instance come first,
then declaration order. An atom over the command's own fields has no such operation: the reader changes the
arguments. The list is advice; it never runs anything.

Refused on `Payment.status = captured` with no payment, `"Confirm an order after payment"` offers `"Process
payment for an order"`, which creates a pending `Payment`. Refused again on that pending payment, it offers
`"Capture a payment"`, which takes it to `captured`; the confirmation then succeeds. This is the confirmation
scenario, case 2.21 of the suite.

**R2.16 Probes.** A generator's rejected commands, sent where a precondition is false so that an implementation
under test must refuse them, are written into the log as refused steps marked `probe: true` [Here]. A probe
has no consequences: it raises no error event, no reaction runs, nothing enters the agenda, and it records
nothing a replay would apply [GEN Probes]. A replay passes over a probe (R12.8). **Checking the probes** of a
generation is a run action of its own: each probe's command is applied to the state as of the probe, without
being recorded, and a probe the interpreter would accept, or refuse for another kind or another precondition,
is reported (OPS-R04) [Here]. The interpreter writes no probe of its own.

**R2.17 What a card lists.** The operations a reader can invoke are listed where they are invoked from [Here]. **An instance's card** lists, in this order:

1. the command operations of the instance's entity that act on an existing instance, the card's (R2.5, item 1),
   in declaration order;
2. the command operations of other entities and of services whose command has a field that designates the
   card's entity in the command's own bounded context (R2.5), that field filled with the instance's identity, in
   declaration order;
3. the entity's `safe` operations that handle no command and have no effects, to evaluate (R2.14);
4. the creating command operations of its entity (R2.6), the class's "new" actions.

**A class** lists its "new" actions alone, so that a class with no instance has them too. Not listed: an operation
that handles no command, unless it is a safe one without effects (`Product.increase`, `StockService.restock` and
`freezeNow` run only when called): it is internal by design, not a defect. A command with several handlers is
listed, not hidden: each handler in its place, as not executable, with OPS-N02 and the command's handlers named,
so that a reader who looks for it can tell a model defect from a missing feature. An operation the
model also issues itself, by a reaction, a compensation or a call, is listed, since the reader may invoke it
(R2.1), and the entry says what issues it. A read-only entity's card lists what designates it, never an operation
that writes it (OPS-N07).

Each entry gives the operation, its owner and its command, absent for an evaluation; whether it acts on the
card's instance, on another (item 2) or creates one (`new`); the command's fields, each required or not, and
filled by the card (the field that designates the instance), generated (an identity that designates no entity,
R2.4) or by the model's default, the entity whose instance the reader picks for a field designating another, and
the instance's slot of the same name as a suggestion; its class and codes in the report (§10); what else issues
it; and the outcome of trying it with what the card fills (R2.18): accepted, with the effect it would have;
refused, with its rejection and its offers; not executable; or undecided, when its target is the instance a
field the reader has not given yet designates (an operation of another owner, item 2, whose own target the card
does not fill): nothing can be tried without a target, and the entry names that field among the undecided, a
refusal `no-target` being for an operation that no field could give a target to (R2.5). Tried so, a command is not `malformed` for a
required field the reader has not given: a precondition or a transition's precondition that reads one is not
evaluated; a binding resolved from one is pending, and what reads it is not evaluated either; an assignment
from one is not made, and the constraints and invariants over the slots it would set are not decided. These
rules are listed as undecided, by name; the outcome is the others'. A precondition that is unknown for another
reason, a value not held or a binding unresolved although its fields are given, refuses as it would when
invoked (R2.8): filling the form cannot change it. An evaluation gives its value when it takes no parameter.

On a draft order whose payment is pending, the Order card lists "Confirm an order after payment", refused on
`paymentMustBeCaptured`; "Cancel an order"; "Ship a confirmed order" and "Deliver a shipped order", refused as not
in state; "Cancel an order on payment failure" and the two notifying operations, each issued by its reaction;
then "Process payment for an order", whose `ProcessPayment.orderId` designates the order, its `method` to give;
then "Place a new order", the class's "new" action. The Customer card lists "Place a new order", its `customerId`
filled; a Product card lists nothing.

**R2.18 Trying a command.** Trying a command, as a card does before the reader confirms, runs R2.2 on the state
as of the cursor and returns what applying it would do: the step it would append, numbered; the agenda items
its commit would add (R6.8); and, when it is refused, its offers (R2.19) [Here]. It changes nothing:
the generation, its log and its state stay as they were, the clock does not move, nothing enters the agenda,
no fork is made when the cursor is in the past, and no stub keeps anything, stubs being pure (R11.5). Its draws
are those applying would make (R1.8): applying the same command next gives the same step, identities included.
A command refused before any step (OPS-N01, OPS-N02) is refused by trying in the same way.

**R2.19 Offers as card actions.** Each operation a refusal offers (R2.15), and each compensation of an
agreement that does not hold (R9.3), comes as an action the reader can invoke: the operation and its command;
the instance it acts on, absent for a creation; the arguments already filled; and the required fields still
missing [Here]. A field of the offered command that designates an entity is filled with the instance
of that entity in the refusal's scope: the subject of the failing atom when it is resolved, else the refused
step's target, else its bindings in textual order; for an agreement, the instance the failing check is about,
one action per failing instance. A field with the same name in the refused command is carried over. The other
required fields are missing; an identity that designates no entity is drawn (R2.4).

Refused on `Payment.status = captured` with no payment, "Confirm an order after payment" offers "Process
payment for an order", its `orderId` filled from the order and its `method` missing. Refused again on the
pending payment, it offers "Capture a payment" on that payment, its `paymentId` filled, nothing missing.

**R2.20 A command's identity on an invocation.** A command's identity field that designates no entity
(R2.5), such as `commandId`, is the command's idempotence key, not something a reader types [Here]. When an
invocation does not give it, it is drawn: a fresh value from the stream of the step that applies the command
(R1.8), the same on every run of the same history, and recorded in the step's `command.arguments` under the
field's name, so that a replay, which applies the recorded arguments (R12.8), gives it again. A command that a
reaction, a temporal event's reaction, a compensation or a call issues has its identity drawn from the stream of
the step whose commit puts it on the agenda, so that the agenda shows it (R6.6, item 3; R5.6; R3.11). A card's
listing marks the field as filled by the model (`generated`, R2.17), never as missing, and a trial draws what
applying would (R2.18). Given by the reader, the identity is used as given. OPS-D11 compares it with the other
arguments as R2.14 says: two invocations with the same given identity and the same arguments are read as a
repetition, two whose identities were drawn are two commands. An identity field that designates an entity
(`orderId` on `ConfirmOrder`) is never drawn: it names the target, which the card fills (R2.5). An injected event
gets its identifier as every event does (R6.3); its payload fields are the reader's.

## 3. Effects

**R3.1 Names in an operation body.** A name is looked up in this order, the first match winning [Here, except
where marked]:

1. a variable of an enclosing `foreach` or quantifier, innermost first [G foreachClause, everyExpr,
   quantifierExpr];
2. a parameter of the operation [G internalOp];
3. in a postcondition, `state_before` and `state_after` [G postconditionClause];
4. the command, by its type name with a lower-case initial (`confirmOrder`) or by `command` [the corpus uses
   both; synthesis `conditions.ts` reads the first];
5. a binding made by `resolves` or `creates`, by its type name or that name with a lower-case initial;
6. the target, by its owner's type name or that name with a lower-case initial;
7. a field or reference of the target, or, in a value type's operation, a member of the value; an aggregate's
   child collection, named as a rule names it (R5.10, item 5): by its reference, else under the child's derived
   name, which is reported (OPS-W13) [§14 D23; Here for the body];
8. an enum member, qualified (`OrderStatus.draft`) or bare. A bare member is read when the comparison it appears
   in is with a field of that enum; when it is assigned or passed to a field or parameter of that enum (in
   `creates`, `sets`, an `emits` payload, a reaction's mapping, a call's argument); or when the member's name
   belongs to one enum only [synthesis conditions.ts; Here for assignments];
9. in a call position only: a service, an entity, a value type, a repository, an interface, a module, a context
   or a command of the model, or a built-in function (R3.4, R3.9).

A name found nowhere is unresolved, and the operation is not executable (OPS-N03); it is never read as a text
(R1.2).

**R3.2 Order of the clauses.** Effect clauses run in textual order; each sees the state left by the previous
ones. Within one `creates` or `sets` block every right-hand side is evaluated before any slot is written, so the
assignments of a block do not see each other [Here]. `resolves` and the preconditions run before (R2.2);
`emits` and `returns` are evaluated after the transitions (R6.1, R3.13), whatever their textual position: the
`NotificationService.notifyCustomer(…)` call written after `emits OrderCancelled` in `"Cancel an order on
payment failure"` runs before the payload is evaluated.

**R3.3 What each part of a step reads.**

| Part | Reads |
|---|---|
| `resolves`, preconditions, transition selection | the state before the step |
| right-hand sides of `creates` and `sets`, call arguments | the state left by the previous clauses of the step |
| constraints, invariants | the state after the transitions |
| postconditions | both states (R2.13) |
| `emits` payloads, `returns` | the state after the transitions |
| a stub | the state at the point of the call (R11.3) |
| reaction guards | the state after the step that raised the event (R6.5) |
| temporal guards | the state when the deadline or tick comes due (R7.5) |
| `now()`, `today()` | the step's `at` (R1.5) |

**R3.4 Expressions.** Expressions have three truth values; unknown stands for "a value the expression needs is
null" [synthesis eval.ts]. The grammar fixes their syntax and precedence, and states the meaning of `if`, `?:`,
`?.` and subscripts [G Expressions]; the rest is decided here.

- A path follows fields, value members and references, reading referenced instances in the current state.
  Through a collection it maps: `lines.total` is the list of the lines' totals. A null along the way makes the
  path null; `?.` says so explicitly [G dotPath]. `x[i]` subscripts a list from 0.
- **Not held** is a fourth value, distinct from null: a value the document does not hold (R1.3), or the state
  of an instance that neither its state field nor the log gives [§14 D16]. It propagates through paths,
  arithmetic, comparisons and functions, `is defined` included. `and`, `or` and quantifiers let a decided
  operand win (`false and` a value not held is false, `true or` it is true); otherwise not held wins over
  unknown. A rule whose value is not held is not decided (R5.5); a precondition or a guard counts it as unknown
  and names the paths not held (R2.8, R6.5); an assignment that copies it leaves its target slot not held, and
  the step records the change as `to` absent [GEN Individual; Here].
- **Decimals.** A decimal field has a scale: the number of decimals its `scale(n)` constraint declares, six when
  it declares none [§14 D24]. A value assigned to the field is rounded to its scale, half away from zero;
  arithmetic inside one expression keeps full precision; two decimals are equal when they differ by less than
  half a unit of the last decimal of the larger scale of the slots the comparison reads, six when it reads
  none. With the default scale this is the generation contract's rule: two numbers that differ by less than
  half a millionth are equal, so that a quotient that does not end (43 / 15, written 2.866667) still equals what
  it was computed from [GEN Check]. Integers compare exactly. Until the grammar has `scale(n)` (Appendix A.1),
  every decimal has scale six.
- `=` and `!=` compare values structurally, references by identity (R1.3), numbers as the item above says, and
  a date with an instant as midnight UTC of that date. An instance or a reference also equals a single value
  equal to its identity: `p.order = o.id`; a number compared with a text, or a boolean with a text, is unknown
  [§14 D21]. A comparison with a null operand is unknown; `is null`, `is defined` and their negations are never
  unknown [synthesis eval.ts]. A comparison with the literal `null` (`x = null`, `x != null`) means `x is null`,
  `x is not null`, and is reported (OPS-W14) [§14 D18]. A rule's `=` differs on purpose from the contract's
  *same value* of same-value links, under which `214` and `"214"` are the same [GEN Same value]: a link joins
  copies across applications, a rule compares values of one typed model.
- `and`, `or` and `not` follow three-valued logic: `false and unknown` is false and `true or unknown` is true.
- `if A { B }` is `not A or B` [G ifExpr]. `if A then B else C` and `A ? B : C` choose. `a ?: b` is `b` when `a`
  is null [G coalesceExpr].
- `x in {…}`, `matches`, `contains` and `does not contain` read the current values.
- **Quantifiers** select their elements as SQL does: an element is selected only when its condition is true,
  never when the condition is unknown because a value is null [§14 D25]. Hence:
  - `exists x in C where P` is true when some element makes `P` true, and false otherwise, including when `P` is
    unknown on every element: an identifier left empty in every copy does not satisfy "there is one that
    carries it". `exists x in C`, without `where`, is true when `C` is not empty.
  - `every x in C { Q }`, and `forall x in C where Q`, whose `where` is what every element must satisfy (the
    grammar gives `forall` no other body), are false when some element makes `Q` false; otherwise unknown when
    `Q` is unknown on some element, which is not a counterexample and holds as an invariant (R5.5); otherwise
    true.
  - The grammar has no `every x in C where P { Q }` [G everyExpr]: it is written `every x in C { if P { Q } }`,
    which means what selection would. `Q` is examined on the elements where `P` is true; where `P` is false the
    implication holds; where `P` is unknown, the element is not a counterexample.
  - Over an empty collection, `every` and `forall` hold and `exists` does not; over a null collection all three
    are unknown.
  - A collection not held, or a condition not held on an element, makes the rule not decided, unless another
    element decides it: one where `P` is true for `exists`, one where `Q` is false for `every`.
- Arithmetic is on decimals. An instant plus or minus a duration is an instant; an instant minus an instant is
  a duration; a date plus or minus a duration is a date. `seconds` to `weeks` are exact; `months` and `years`
  are calendar months and years, a day past the month's end clamped to its last day; `businessDays` count
  Monday to Friday without a holiday calendar [§14 D13].
- A **measure** is a value type with exactly one numeric member (`Money`). Arithmetic, comparison and the
  aggregates `sum`, `min`, `max`, `avg` apply to measures on that member when every other member is equal
  across the operands, and the result carries those members; when they differ, the result is unknown. The sum
  of an empty list of measures has the numeric member 0 and the others at their `default`, else null. Next to a
  plain number a measure uses its numeric member: `total > 0` and `total = 0` compare it; `total * 2`,
  `total / 2`, `2 + total` give a measure; a number divided by a measure is unknown; a measure divided by a
  measure with equal other members is a plain number, their ratio [§14 D8; synthesis' rollups sum the numeric
  column].
- Built-in functions, named by the grammar without a meaning [G callExpr]: `count(c)` is the number of items
  that are not null (0 or 1 for a single value), so that `count(Ride.rideRequestId)` counts the rides that name
  a request [§14 D22]; `size` is the number of items of a list or the length of a text, the language having no
  `.length`; `sum`, `min`, `max`, `avg` over numbers or measures ignore nulls, are unknown on an empty list,
  except `sum`, which is 0; `abs`; `isEmpty`, `isNotEmpty`, an empty text being empty; `append(list, x)` is a
  new list ending with `x`; `now()`, `today()` (R1.5).
- `T(m = e, …)`, where `T` is a value type, builds a value: members not named take their `default`, else null;
  the value's constraints and invariants must hold, else the step is rejected with kind `constraint` or
  `invariant` [MM Value Type, "transactional constructor"; the corpus writes `Money(value = …, currency = …)`].
- Any other call is resolved by R3.9.

**R3.5 `creates T { … }`** makes a new instance of `T` in the target's context [G createsClause]:

- **Identity**: the value the block assigns to the identity field; else a command field with the identity's
  name and type; else, for `uuid`, a value from the random source, and for `int` or `long`, one more than the
  largest identity of that entity held, 1 for the first; else a default value of the identity's type (OPS-S04)
  [Here].
- **Slots**: the values the block assigns. A slot it does not assign takes its `default(…)` [G constraint];
  else null when `optional`; else, when it is the state field of a machine whose start transition the step
  takes, the transition's target (R4.4); else, being required, a default value labelled as such in the step
  (`changes[].by: "default"`): the step's instant for a `datetime`, its date for a `date`, otherwise a value
  drawn by synthesis' typed generators within the field's constraints; the report proposes the assignment
  (OPS-S03) [§14 D6].
- **References and collections**: assigning an instance, a reference or an identity value to a reference slot
  stores a reference [Here]. A collection the block does not assign is an empty list: an instance a run creates
  holds every slot its class declares, as an editor's does [GEN add; Here, 2026-11-23]. A reference to an identity no instance has is kept, and drawn as lying beyond the
  generation [GEN Rules of the document, 2]. Assigning a list of values to an owned collection copies them.
- **Children of an aggregate**: a non-root child entity (listed in `entities { … }`) is created inside the
  instance of the aggregate bound in the body, in its one collection reference to the child's type; when the
  aggregate has several such references, the operation cannot run (OPS-N06) [Here; MM Aggregate]. `"Place a
  new order"` creates one `OrderLine` inside the new order for each requested line.
- **The name**: after the clause, `T` names the new instance, hiding any earlier binding of that name:
  `emits OrderPlaced { orderId = Order.id }` reads the order just created [Here].
- **The machines**: the new instance enters its machines by the start transitions the operation names (R4.3).
- **Ownership**: creating an instance of another context, or of a read-only entity, cannot run (OPS-N07): its
  state is owned elsewhere [MM Bounded Context; MM Read-only Entity (Master Data)].

**R3.6 `sets T { … }`** writes slots of the instance bound to `T`: the target when `T` is its owner's type,
otherwise a binding [G setsClause]. When `T` is bound to null, the step is rejected with kind `not-found`.
Writing an `immutable` field of an existing instance rejects the step with kind `constraint` [G constraint;
Here]. An assignment to a state field follows R4.4. A `sets` on another instance takes none of that instance's
transitions: only an operation applied to an instance does [MM State machine, "Entity operations trigger
transitions"]. Writing an instance of another context, or of a read-only entity, cannot run (OPS-N07).

**R3.7 `foreach c as x { … }`** evaluates `c` once, then runs its clauses for each item in order, with `x`
bound to the item [G foreachClause]. An empty or null collection runs no clause. A collection not held (R1.3), which
a generation read rather than built leaves out, cannot be iterated: the step is rejected with kind `not-found`,
marked unknown, the path in `notHeld`, as an effect that needs what the state does not hold [Here, 2026-11-23]. An
instance a run created always holds its collections (R3.5), so a `foreach` over one never meets a slot it lacks.

**R3.8 Value operations** (`add(other: Money) : Money` in the conformance example of the metamodels repository)
are pure: they evaluate their preconditions on the value and the arguments, then their `returns`. A failing
precondition rejects the calling step with kind `callee` [MM Value Type; Here].

**R3.9 Calls.** A call `X.y(args)`, as a clause or inside an expression, is resolved as follows
[G serviceCallClause, callExpr; Here]:

| `X.y` resolves to | What happens |
|---|---|
| an operation of the entity or aggregate bound to `X` (or of the target, when `X` is its type) | it runs inline on that instance, in the same step: its preconditions (a failure rejects the step with kind `callee`), its effects, its transitions on that instance (R4.8), its events, which become events of the step |
| an operation with a body of a domain service or an application service | it runs inline, without a target |
| an operation of a value type, on a value | R3.8 |
| a repository operation | derived, not stubbed: `getById`; `findBy<Field>`, the instances whose field equals the argument; `search`, every instance, labelled as a default; `store` does nothing, the state being the store; `remove` deletes the instance and what it owns [MM Repository] |
| an operation without a body of an infrastructure service or an SPI interface, or a repository operation the row above does not cover | a stub (§11): the SPI's preconditions on the arguments first [MM Precondition], then the written stub, else the default one |
| a command of the model (`Context.Command`, `Module.Command`) | nothing now: after the commit, a `command` item on the agenda (R3.11) |
| an operation of another bounded context that handles no command | the operation cannot run (OPS-N08) |
| a name the model does not declare | the default stub: nothing happens, and the call and its arguments are recorded in the step (OPS-S02) |
| a function that is neither built-in nor declared | the operation cannot run until a function stub exists (OPS-N04) |

Inline calls nest; beyond the inline call depth (R1.8) the step is rejected with kind `callee` [Here]. A call
written as a clause discards its result. Every stub call and every call to an undeclared name is recorded in the
step's `calls`, with its arguments, its result and the stub that answered (R11.7).

**R3.10 Calls in the orders model.** `"Cancel an order"` calls `StockService.restock(Order.lines)`, which for
each line binds its `Product` from `line.product` and calls `Product.increase(line.quantity)`: three operations,
one step. `PricingCalculator.computeTotal(placeOrder.lines)` is evaluated inside the assignment of
`totalAmount` and returns `sum(lines.total)`, a sum of measures. `NotificationService.notifyCustomer` has no
body: a stub. `Shipping.PrepareShipment(orderId = Order.id)` names `Shipping`, a module the orders module
depends on but that the loaded model does not contain: the call is recorded and nothing happens.

**R3.11 Calls that issue a command.** A call that resolves to a command of the model puts a `command` item on
the agenda when the step commits, with the call's arguments, due at the step's instant, plus the delivery
latency when the command belongs to another context, caused by the step [Here]. A command identity the call does
not give, and that designates no entity, is a fresh value from the random source, as a reaction's is (R6.6). Like a reaction's command it is
a later step, because a call cannot extend the transaction (R2.12).

**R3.12 What an inline callee does, and when.** A callee's effects run at the position of the call; its
transitions apply when it returns; its events take their place in the step's list in the textual order of the
clauses that raised them, a callee's at the position of its call [Here].

**R3.13 `returns e`** is evaluated after the operation's own effects and, for the handler, after its
transitions [Here]. For an inline call it is the call's value. For a command it is recorded on the step
(`step.returned`) and shown to the reader.

## 4. State machines

**R4.1 Which operation a transition names.** The `on` of a transition names an operation by its label, for a
command-triggered operation, or by its name, for an internal one; or it names a command, and then means the
operation that command triggers, its handler (R2.3) [G transitionDef, operationRef; synthesis `domain/index.ts`
`operationByLabel`]. The parsed form writes all three as one string, read as a label, then as an internal
operation's name, then as a command's name. When the command has no handler or several (OPS-N01, OPS-N02),
the transition names no one operation: it is never taken, and it is reported (OPS-W11) [Here]. An operation **takes part in** a machine when a
transition of that machine names it.

**R4.2 Candidate transitions.** For each machine the operation takes part in, the candidates are the
transitions that leave the instance's current state and name the operation. Then [Here, except where marked]:

- no candidate: the command is rejected with kind `not-in-state`; the reason lists the states the operation
  leaves from;
- the operation's own preconditions are evaluated (R2.8), then the candidates' own preconditions select among
  them [MM Condition (precondition and postcondition), "a transition-scoped one applies to exactly one";
  G transitionDef];
- one candidate whose preconditions hold: it is taken;
- candidates, but none whose preconditions hold: the command is rejected with kind
  `transition-precondition`, with the first failing precondition in declaration order;
- several whose preconditions hold: the one whose target the operation assigns to the state field as a
  literal, if exactly one; else the first in declaration order, and the step carries defect OPS-D07.

When a precondition and the machine both refuse, the rejection is `not-in-state`: the machine is checked first
(R2.2, step 5). `ShipOrder` on a draft order is refused because a draft is not confirmed, not because its
payment is not captured. synthesis' rejected commands read it the same way: it sends one only where the row could
take the transition [synthesis rejections.ts].

**R4.3 Creation.** A creation starts from `[*]`: the candidates are the start transitions that name the
operation. When a creating operation names no start transition of a machine, the new instance is in whatever
state its state field gets from the `creates` block or from the field's `default`; if that is no state of the
machine, the instance is outside it (R4.7). Both cases are reported (OPS-D05) [Here].

**R4.4 The state field after the step.** The state field of a machine takes the target of the transition
taken, whether or not the operation assigns it [MM State machine, "the transition is the effect of the
operation"; §14 D1]. When the step's effects assign the state field:

- the same value as the transition's target: nothing more;
- another value: the assignment is not applied, the transition's target stands, and the step carries defect
  OPS-D01;
- and no transition of that machine is taken on that instance in this step, because the operation takes no
  part in the machine or because the assignment is a `sets` on another instance: the assignment is not applied,
  and the step carries defect OPS-D02 [Here].

A state field therefore changes only by a transition or by a manual edit (R12.2). An operation that creates an
instance with `status = captured` while its start transition goes to `pending`, as the orders example did before
M1, leaves it `pending`, with OPS-D01.

**R4.5 Operations outside a machine.** An operation that takes no part in a machine runs in every state of it,
final states included, and leaves it unchanged [Here]. `"Notify customer of delivery"` runs on a delivered
order; it has to, since a reaction issues it after `OrderDelivered`.

**R4.6 Final states.** No transition leaves a final state [MM State machine]. A machine that declares one that
does is reported (OPS-D06), and its transitions are taken nonetheless, the declared transition being the more
specific statement [Here]. Operations outside the machine still run (R4.5).

**R4.7 Instances outside a machine.** On an instance outside a machine (R1.4), an operation that takes part in
the machine is rejected with kind `not-in-state`; operations outside it run [Here].

**R4.8 Several machines, several instances.** An operation that takes part in several machines of one entity
needs a candidate in each, else the step is rejected; it takes them all together [MM Entity, "Multiple state
machines must govern disjoint aspects"]. Operations called inline on other instances take their transitions on
those instances by the same rules. A step may therefore take several transitions: it records `transition`, or
`transitions` when it took more than one, each naming its instance when it is not the step's [GEN Log, Exact
steps].

## 5. Invariants and constraints

**R5.1 When, and on what.** At the end of every accepted command step, after the transitions, the interpreter
evaluates the invariants of the **affected** instances: those the step created or changed (a slot or a state),
their aggregate roots, and every instance with an invariant that reads, through a reference, an instance the
step changed [MM Invariant, "enforced depending on its scope whenever a state mutation occurs"; Here for the
reference rule]. `Payment.bankTransferMinimum` reads `payment.order.totalAmount`, so a step that changes an
order's total evaluates it again on the order's payments. Refresh and edit steps evaluate invariants too, as
checks that never reject (R8.7, R12.2).

**R5.2 Which invariants.** On an instance: the invariants of its entity, scoped in its `invariants` block or
declared `invariant … on E`; those of its aggregate; those of the state it is in after the step, in each of its
machines, declared in the state's block or `on E.state`, conjoined with the others [MM Invariant; G
invariantDef, stateDef]; and the invariants of every value of a value type that the step carried in its
arguments or assigned [MM Value Type].

Each rule is read in the bounded context that declares it (R8.1) [Here, 2026-11-23]: an entity's invariants in the
entity's context; a value type's in the value type's; an agreement in the context that declares it, whichever
participant's instance it is checked on. A name the rule reads, a population it reads by entity name (that
context's instances), and a reference that names no context (that context's instance first) are resolved in the
same context, so that two contexts declaring one name each check their own instances by their own rules.

**R5.3 Parameters of an invariant.** A scoped invariant may declare parameters [G scopedInvariantDef]. A
parameter typed as the scope's entity is the instance; one typed as an entity the instance references through
exactly one single-valued reference is the referenced instance; one typed `list<T>` or `set<T>` is the
collection reference to `T`, or the one with the parameter's name. Any other parameter makes the invariant
unreadable (OPS-W05) [synthesis invariants.ts `rebind`; Here]. In `bankTransferMinimum(order: Order, payment:
Payment)` on `Payment`, `payment` is the payment and `order` its `order`.

**R5.4 Constraints.** The field constraints (`min`, `max`, `range`, `minLength`, `maxLength`, `pattern`,
`past`, `future`, `pastOrPresent`, `futureOrPresent`, `unique`, `immutable`, `scale`, and "required", the absence
of `optional`) and the minimum of a reference's cardinality are checked, at step 9 of R2.2, on each value the
step assigns: the temporal ones against the step's clock, `unique` among the entity's instances in its context.
A violation rejects the step with kind `constraint` [G constraint; MM Value Type, "transactional constructor",
extended to entity fields; §14 D9]. A constraint is not checked again later: a `future` date that the passage of
time makes past breaks nothing. In a run, where every instance is held, a reference to an identity no instance
has is a failing check, not a rejection (R3.5). A value outside its field's enum fails a check too (the field's
type, R2.4).

On a generation read rather than built by a run:

- "required" is still the absence of `optional`, whatever the field's type. A field typed by a name the loaded
  model does not declare is therefore required, and a rule that reads its members cannot be read (R5.10).
- A temporal constraint is checked against the instant the log says the value was assigned (the step's `at`,
  an edit's included); when the log does not say, it is not checked [§14 D19].
- A reference whose target the document does not hold (it points beyond the generation, or at a `$partial`
  individual) is not decided, whatever the kind of generation: whether it names an instance gets no check,
  neither holding nor broken, and neither does a rule that follows it [GEN Check; GEN Rules of the document, 2;
  §14 D17]. Its cardinality does not follow it and is decided: the slot holds a reference or it does not. A generation's
  `kind` does not say whether the document is complete; a generator shows that a full dataset has no dangling
  reference by pinning, in its own tests, the number of rules not decided at zero.
- `unique` compares the instances of the generation in the same context.

**R5.5 Evaluating an invariant.** An invariant holds unless it evaluates to false: unknown holds, as in a SQL
`CHECK` [synthesis README, "SQL CHECK semantics"; Here]. This differs from preconditions (R2.8) on purpose: a
precondition is what the caller must establish; an invariant is what must never be false. `deliveryOnTime`
holds on an order whose `estimatedDelivery` is null, and its check says it holds because a value is null. A
rule whose value is not held (R3.4) is not decided: no check is recorded for that instance, neither holding
nor broken, and the rule is reported as not decided, with the reason and the number of instances [GEN Check,
"A check is written only for a rule the document can decide"; §14 D16].

**R5.6 Enforcement.** Each invariant declares one [MM Invariant; G enforcementStrategy]. The grammar requires
it; until the domain-model schema requires it too (Appendix A.1), an invariant of a JSON or YAML model that
declares none is read as `rejection`, the strictest [Here]:

| Enforcement | Effect |
|---|---|
| `rejection` | the step is rejected with kind `invariant`; the reason is the invariant's description, else its name |
| `alert` | the step is accepted; the invariant is listed among the step's alerts and recorded as a failing check about the instance [GEN Check] |
| `compensation C` | the step is accepted; command `C` is put on the agenda, due at the step's instant and caused by the step, its fields filled as a reaction's are (R6.6), the instance standing for the event's about instance |

**R5.7 Invariants that cannot be read** (a path that names nothing, a parameter that binds to nothing, a
function that is not defined, a member of a text such as `value.length`) are listed in the report (OPS-W05) and
are neither enforced nor checked [synthesis SYN-W001].

**R5.8 Checks on a card.** A card shows the invariants and agreements of its instance as of the cursor,
evaluated on that state with `now()` at the cursor step's instant, or at the recipe's `asOf` when the
generation has no log [GEN Check]. A check records the enforcement of the rule it comes from: the
strategy an invariant declares (`rejection`, `compensation`, `alert`), `rejection` for a precondition and a
field constraint, nothing for an agreement, a derivation or a note, so that a reader can tell a broken rule the
model refuses from one it only reports [GEN Check]. A rule that cannot be read yields no check; it is listed
once with its reason (OPS-W05). The checks a generation holds depend on how it was written (only the
generator's own facts, or every rule of the model evaluated); that choice is recorded in `recipe.options`, so
that the same recipe gives the same checks [GEN Provenance].

**R5.9 Duplicate detection.** An entity's `duplicate detection` predicate is evaluated when an instance is
created, against each existing instance of the entity, the two sides of each comparison read one on the new
instance and one on the existing one. A match is recorded as a failing check about the new instance, with
source `constraint` named `duplicate detection` and no enforcement, and does not reject [MM Entity; G
duplicateDetectionBlock; GEN Check; §14 D15].

**R5.10 Names in a rule.** An invariant, a field constraint or an agreement has no command, no target and no
binding: it is read on one instance (or, for an agreement, on the participants' populations). Its names are
looked up in this order, the first match winning [Here]:

1. a variable of an enclosing quantifier, innermost first;
2. a parameter of the invariant (R5.3);
3. the instance itself, by its class's name or that name with a lower-case initial, unless the name, written
   alone, is also one of the instance's slots;
4. in an agreement, a participant's name: all instances of the participant; another spelling of it is read
   and reported (R9.2, OPS-W13);
5. a slot of the instance: its identity, a field, a reference. An aggregate's child collection is named by a
   reference to the child [§14 D23]; a child entity it lists in `entities { … }` without one is reached under
   the child's name, with a lower-case initial or not, or its plural (`s`, `es`, `y` → `ies`), and the rule is
   reported (OPS-W13);
6. the name of an entity the instance references through exactly one single-valued reference or entity-typed
   field: that reference, as R5.3 binds a parameter; in a `Payment` invariant, `Order.totalAmount` reads
   `order.totalAmount` [synthesis `conditions.ts` reads a precondition the same way]; an entity reached through
   several references, or none, makes the rule unreadable;
7. an enum member, qualified, or bare when the other side of the comparison is of that enum or the member's
   name belongs to one enum only; `true`, `false`, `null`;
8. any other name or path makes the rule unreadable: it names nothing the model declares. A one-segment name
   is never read as a text (R1.2).

A rule is typed once against the model, before any instance is read. It cannot be read, for every instance
alike (OPS-W05), when a path names nothing the model declares, crosses a type the loaded model does not
declare, or reads a member of a text or a number (`value.length`: the language counts with `size`); when a
quantifier ranges over a name that is neither a collection nor a participant; when it compares a list with a
single value, uses `in` on a list or does arithmetic on one; when it calls anything but a built-in function. A
rule never runs an operation, even a safe one [Here].

## 6. Events and reactions

**R6.1 Emission.** An accepted step raises one event per `emits` clause it executes, a clause inside a
`foreach` once per item, in textual order, and the events of inline callees in call order [G emitsClause]. A
transition may declare the events it raises, `from --> to on op { emits E { … } }`: when the step takes it, its
events follow the operation's own, in the order of the transitions taken [§14 D14]. Payload expressions are
evaluated on the state after the transitions [Here]: `"Confirm an order after payment"` emits
`OrderConfirmed { confirmedAt = Order.confirmedAt }` with the value it has just set. Until the grammar has
`emits` on transitions (Appendix A.1), an operation that must raise different events in different cases needs
an operation stub (§11).

**R6.2 Completing a payload.** A field of the event that the payload does not assign is filled, in this order,
from [Here; synthesis fills the payloads of error and temporal events the same way]:

1. the identity of the instance the event is about (R6.3), into a field named `<about>Id` (`orderId`) or named
   as that entity's identity;
2. a field of the command with the same name;
3. a slot of the about instance with the same name, after the step (before it, for a rejected one);
4. for an event no `emits` clause describes (the error event of a rejection, a temporal event), a `string`
   field named `reason` takes the rejection's reason, and a `datetime` field the event's instant;
5. otherwise nothing: the field is null, and a required field left null is reported (OPS-W02).

orders+'s `PaymentWindowElapsed` gets its `orderId` from the identity of the order it is about.

**R6.3 What an event is about.** An event declared `about E` is about the instance bound to `E` in the step
(the target, a `resolves`, a `creates`), else the instance whose identity fills the field of R6.2, item 1
[G aboutClause; Here]. Each event gets an identifier from the step's random stream; `causedBy.event` names it
[GEN Log].

**R6.4 Which reactions an event triggers.** A reaction is triggered only by events of its own bounded context:
its internal, error and temporal events, and the external events it declares. An event raised in another
context reaches it only as a delivered external event (R8.2) [MM External Event; MM Bounded Context; Here for
the name lookup].

**R6.5 Firing.** When a step commits, accepted or rejected, then for each of its events in order, each reaction
triggered by it, in declaration order, evaluates its guard against the state after the step and the event
[MM Reaction, "evaluated when the event arrives"]. In a guard, `event.f` and a bare name that is a field of the
event read the payload; then the about entity's name, or a bare field of it, reads the about instance; then
another entity's type name reads the instance whose identity a payload field holds under R6.2's naming; enum
members as in R3.1 [Here; the corpus uses each form]. The reaction fires when its guard is true or absent; an
unknown or not-held guard does not fire [Here]. A firing puts a `command` item on the agenda, due at the step's
instant plus the reaction latency, caused by the step and the event [MM Reaction]. A probe raises no
event, so no reaction fires on it (R2.16).

**R6.6 A reaction's command arguments.** A reaction may map its command's fields from the event:
`effects C { field = expression }`, the expression reading the payload (`event.f`) and the about instance as a
guard does [§14 D4]. A mapped field takes its expression's value; every other field of the command, identity
included, is filled from the first of these that gives a value [Here]:

1. the event's payload field with the same name;
2. when the field designates (R2.5) the entity of the instance the event is about, that instance's identity;
3. when the field is the command's identity and designates no entity, a fresh value from the random source (a
   correlation identifier);
4. the about instance's slot with the same name.

Until the grammar has the mapping (Appendix A.1), every field is filled so. A required field left without a
value makes the command `malformed` when it runs; the report names the reaction and the field (OPS-N10).
`NotifyCustomerOnOrderConfirmed` issues `NotifyOrderConfirmation` with `orderId` from `OrderConfirmed.orderId`.

**R6.7 The reaction's command is a later step**, never part of the step that raised the event [Here]. Its
preconditions are evaluated when it runs, against the state then, which may differ from the state its guard
saw.

**R6.8 The order of the agenda.** Items are executed by due instant, then by sequence number (R1.6) [Here]. A
step's consequences enter the agenda when it commits, in this order:

1. a refresh of each asynchronous projection whose source instances the step created, changed or removed, in
   the declaration order of the read-only entities (R8.6);
2. the reactions' commands: events in order, reactions in declaration order (R6.5);
3. deliveries to other contexts: events in order, consuming contexts in declaration order (R8.2);
4. compensations: invariants in declaration order (R5.6);
5. commands issued by calls, in call order (R3.11);
6. deadlines armed or replaced (R7.2, R7.3).

Declaration order is the order of the parsed model: files in the order they were loaded, then textual order. A
command the reader invokes runs at once, at the current clock, and executes no agenda item. Event, refresh and
edit steps add what applies to them from the same list.

An injected `PaymentFailed` thus puts `CancelAfterPaymentFailure` (from `CancelOrderOnPaymentFailed`) before
`HandlePaymentFailure` (from `HandleFailureOnPaymentFailed`), the order in which the two reactions are
declared.

**R6.9 Cycles and bounds.** The cause chain of a step is the sequence of `causedBy` links from it back to a step
that has none. A run command stops when the cause chain of the next item would exceed the causal depth, or when
it has appended the step budget, and reports OPS-R02 or OPS-R01; the remaining items stay on the agenda [Here].
Cycles in the graph event → reaction → command → operation → event are found statically and reported
(OPS-W06).

## 7. Time

**R7.1 The clock** is R1.5. A temporal event is not raised by an operation: it falls due on the clock, and its
step is of kind `event` [MM Temporal Event; GEN Log].

**R7.2 Relative temporal events** (`reference E offset d`) [MM Relative temporal event; G
relativeTemporalEvent]. Each time `E` is raised, by any step, the temporal event is armed. It is about the
instance `E` is about when the types agree, else the instance whose identity a payload field holds (R6.2,
item 1). Its offset is evaluated against the state after the step that raised `E`: when it is a duration, the
deadline is that step's instant plus the duration; when it is an instant, it is that instant [Here]. Arming
again for the same temporal event and the same instance replaces the earlier deadline [MM Recomputation
heuristic, "re-arms"; Here].

**R7.3 Absolute temporal events** (`instant E.f`) [MM Absolute temporal event; G absoluteTemporalEvent].
Whenever a step (a command, a refresh or an edit) leaves the field `f` of an instance of `E` with another value
than before, the instance's deadline is set to that value, a date being read as midnight UTC, and replaces any
earlier one; a null value removes it. A value that is not after the step's instant falls due at the step's
instant, after the step. When a run starts from instances without the history that armed them, deadlines are
armed for the values that are after the clock [Here].

**R7.4 Recurring temporal events** (`schedule "…"`) [MM Recurring temporal event; G
recurringTemporalEvent]. The schedule is a cron expression of five fields, or six with the seconds first, in
UTC [Here; synthesis cron.ts]. When the run starts, a tick is armed for the first occurrence after the clock, and
each executed tick arms the next one, never beyond the horizon. At a tick, an event declared `about E` is raised
once for each instance of `E` whose guard holds, in creation order; an event without `about` is raised once
[§14 D11]. The reader may disable a recurring event for a run.

**R7.5 Firing.** When a deadline or a tick comes due, the guard is evaluated against the state at that moment.
False, unknown or not held: nothing is recorded, no step is appended, no reaction runs [MM Guard expression,
"silently suppressed"]. True: an event step with the payload of R6.2, caused by the step that armed the deadline
(for a relative event, together with the reference event; for an absolute one, the step that last set the
field; a tick has no cause) [GEN Log]. Its reactions then evaluate their own guards (R6.5): the guard is
evaluated twice over [MM Differentiators with other event types].

**R7.6 Moving forward.** A run executes agenda items. When an item falls due after the clock, the clock moves
to its due instant first [Here].

| Reader action | Meaning |
|---|---|
| **invoke** | apply one command at the current clock (R2.2); no agenda item runs |
| **next** | execute the first item of the agenda; nothing when it is empty |
| **run until quiet** | execute the items due at or before the clock, including those they add, until none is left |
| **run until T**, **advance by d** | execute the items due up to T, in order, then set the clock to T |
| **run until nothing is due** | run until the horizon; refused with OPS-R03 when a recurring event is enabled and the run has no horizon |
| **run an item left undone** | execute one item the generator left undone (R1.6), chosen by the reader, at the current clock |

Each run command is bounded by R6.9. Moving the cursor over steps already in the log is navigation, not
execution (R12.5).

## 8. Across contexts

**R8.1 One world.** The bounded contexts of the organization share one clock, one agenda and one log; each
instance and each step belongs to one context [Here]. A step changes instances of its own context only (R2.12).

**R8.2 Delivery of events between contexts.** Let context B declare an external event `from S`, where `S` names
another context of the organization or a module of one. Each time `S` raises an event of the same name, as an
internal, error or temporal event (not an external event `S` itself received), a `delivery` item is put on the
agenda, due at that step's instant plus the delivery latency. Executed, it is an event step in B whose payload
copies the fields of the same name, caused by the step that raised the original [MM External Event; Here].
B's reactions to it then run (R6.5). An external event that no event of `S` matches, or whose `S` is an
external system or a context not loaded, is delivered by nothing (OPS-W09).

**R8.3 Injection.** The reader may raise an external event now, or schedule it at a later instant (an
`injection` item), with a payload entered in a form built from its fields [Here]. Internal, error and temporal
events are never injected: they come from operations, rejections and the clock. The orders model's
`PaymentFailed`, from the payment provider, arrives this way.

**R8.4 The source of a read-only entity.** A read-only entity names its source entity and maps its slots:
`sourced-from Context.Entity { slot = sourceField, … }`; a slot the map leaves out maps to the source's field of
the same name [§14 D10]. The source of a copy is the source instance with the same identity. A slot without a
counterpart keeps what it holds (OPS-W08). When the source is an external system or a context not loaded, the
read-only entity's instances are held data: they come from the generation and change only by edits (OPS-W07).
Until the grammar has the entity and the map (Appendix A.1), `sourced-from S` names a context or an external
system [MM Read-only Entity (Master Data); G sourcedFromClause], and the source entity is the entity or aggregate
of `S` with the same name, else the only one whose identity has the same name and type, else none (OPS-W07);
slots map to the source's fields of the same name and a compatible type [Here].

**R8.5 Synchronous query** (`synced-via synchronous-query`): there is no local copy. Reading an instance reads
its source instance in the current state, through the slot mapping, within the same step [MM Read-only Entity
(Master Data), "No local copy"]. A generation holds no individual for it [Here].

**R8.6 Asynchronous projection** (`synced-via asynchronous-projection`): a local copy for each source instance,
changed only by `refresh` steps [MM Read-only Entity (Master Data)]. Until its refresh, a copy shows
what it had. A refresh falls due according to the projection's refresh clause, `synced-via
asynchronous-projection on change` or `… every "‹cron›"` [§14 D10]:

- **on change** (the default): after each step that creates, changes or removes a source instance, a refresh,
  due after the lag;
- **every** `"…"` (a cron expression): a refresh at each tick.

Until the grammar has the clause (Appendix A.1), the run's refresh policy says which (R1.8, `run.options.refresh`).
A refresh is of a whole projection [GEN Log]: on change, one item per projection whose source instances a step
created, changed or removed; on schedule, one item per tick. Executed, it brings every copy up to date from its
source instance: it copies the mapped slots, creates the copy of a source instance that has none, removes the
copy of one that is gone, and is appended as a step of kind `refresh` naming the read-only entity in
`projection` (with its `source` and, in `by`, the service named by `projected-by`), with no `about`, its copies
in `created`, `removed` and `changes`, caused by the step that changed the source. A refresh that would change
nothing is not appended. The adapter named by `projected-by` is
not called: the interpreter is the adapter. A projection that is more than a copy (one that keeps only some
instances, or computes slots) needs a projection stub (§11), since the language cannot say it.

**R8.7 What a refresh does not do.** A refresh raises no event, and no reaction runs [MM Read-only Entity
(Master Data), "The domain declares no reaction, no command and no operation for projection maintenance"].
Invariants of the copies, and agreements that read them, are evaluated as checks; no rule of the copies rejects a
refresh, the source having decided [Here]. A projection stub that fails or breaks its contract (R11.4, R11.5)
rejects it as a whole: the refresh step records `outcome: rejected`, its rejection and its calls, and no change,
every copy keeping what it had; the next change of a source makes another refresh due [Here, 2026-11-23]. A read-only entity is never written by an operation (OPS-N07); the grammar
already keeps its own operations safe [G readOnlyEntityDef].

## 9. Agreements and reconciliations

**R9.1 An agreement is a check, never an effect** [MM Agreement, "maintaining the agreement
through coordination rather than enforcement"].

**R9.2 Evaluation.** In an agreement's predicate, a participant's name stands for all instances of that type in
the current state; quantifiers and aggregates range over them [synthesis invfacts.ts `agreementSql`; Here]. The
predicate is evaluated after every step, of any kind, that creates, changes or removes an instance of a
participant, and is recorded as a check, with source `agreement`, about each such instance [GEN Check; Here].
Unknown holds (R5.5). A predicate `every x in P { … }`, where `P` names a participant, is recorded about each
instance of `P`, with the body's value on that instance; any other predicate has one value, recorded about each
participant instance.

A population is named by its participant's name [§14 D20]. The spellings the corpus also uses, the name with
`s`, `es` or `y` → `ies` appended, with `All` before it, or with a lower-case initial (`ShortLinks`,
`AllLinkAnalytics`, `orders`), are read as the participant and reported (OPS-W13). A path over a population, or
over any list of instances, whose last segment is a state of their machine and not one of their slots stands for
the instances in that state: `count(RideRequest.matched)` is the number of matched requests, as synthesis'
agreement questions already read it [synthesis invfacts.ts; §14 D20]. An instance's state is its state field, else
the last transition the log records for it; when neither says, it is not held (R3.4).

**R9.3 Reconciliation.** A reconciliation's trigger, detection, compensation and escalation chain are not
executed [Here]. When the agreement does not hold, the reconciliation's compensating commands are offered to
the reader as the operations of R2.15 are, each as an action of R2.19 on the instance the failing check is
about; invoked, each is an ordinary command.

**R9.4** A predicate that cannot be read is reported (OPS-W05) and not evaluated [synthesis SYN-W001].

## 10. What cannot run

### 10.1 Classes

The executability report classifies each operation, and also each reaction, temporal event and projection,
from the model alone, without running anything [Here]. It reads each operation in its own bounded context, as
the interpreter does (R8.1), and names it as calls do, `Owner."Label"` or `Owner.name`. In every element, an
operation, a reaction, an event, a projection, an invariant or a machine, a name two contexts declare is prefixed
by its context: `Planning.Board."Add a column"`, `projection Core.Device` [Here, 2026-11-23]:

- **executable**: it runs as the model states it;
- **executable with a stub**: it runs, and somewhere a stub stands in, either a default one derived from the
  model or one written by an agent or a person (§11);
- **not executable**: a reason of §10.3 stops it, and no stub is in place.

Each reason has a code, a message, a first move and what is missing for a plausible default; an entry of the
report carries, for each of its codes that has one, what is missing (`missing`, entries `{ code, what }`), so that whoever writes the stub,
an agent or a person, knows what to supply (R11.6). Advisories (W) and
defects (D) do not change the class, and the class hides none of them: an element carries every code that
applies to it. An operation that cannot run and only emits events carries its OPS-N code and OPS-W01 [Here]. A
defect means the model contradicts itself; the operation runs under the rule this document states for the case.

### 10.2 The order of moves

For each gap, in this order [Here]:

1. If the language can express what is missing, the report proposes a model change, as a diff on the model.
2. If it cannot, a stub: a default one when one can be derived (§11.6), else one an agent writes.
3. Otherwise the gap is listed, with what is missing for a plausible default.

### 10.3 Not executable

| Code | Message | First move | Missing for a plausible default |
|---|---|---|---|
| OPS-N01 | No operation handles ‹Command› | model: add `"…" on ‹Command›` to the artefact the command targets | which artefact owns the operation, and what it changes |
| OPS-N02 | ‹Command› is handled by ‹operations›; one only is allowed | model: keep one | — |
| OPS-N03 | ‹clause› of ‹operation› reads ‹path›, which names nothing in scope | model: correct the path, or add the field or reference; quote it if it is a text | the value the path was meant to read |
| OPS-N04 | ‹operation› calls ‹f›(), neither built-in nor declared | model: a domain service operation with a body, if the model can compute it; else a function stub | the result type, when its use does not tell, and the rule |
| OPS-N05 | `resolves ‹X› from ‹e›`: ‹type of e› carries no identity of ‹X› and has no single reference to or from ‹X› | model: a reference, or an identity field | which instance is meant |
| OPS-N06 | ‹Aggregate› has several references to ‹Child›; `creates ‹Child›` does not say which | model: one reference | — |
| OPS-N07 | ‹operation› writes ‹X›, owned by ‹context or source› | model: issue the owning context's command (R3.11), or make ‹X› an entity of this context | — |
| OPS-N08 | ‹operation› calls ‹X.y›, an operation of context ‹C› that handles no command | model: give it a command, or raise an event ‹C› reacts to | — |
| OPS-N09 | ‹operation› uses the result of ‹X.y›, which declares no return type | model: declare the return type, which allows a default stub | the type |
| OPS-N10 | ‹reaction› issues ‹Command› but cannot fill ‹field› from ‹event› | model: map the field in `effects` (R6.6), or add it to the event under the command's field name | where the value comes from |

### 10.4 Executable with a stub

| Code | Message | First move | Default |
|---|---|---|---|
| OPS-S01 | ‹X.y› has no body; a stub stands in | none in the model: an SPI is what the domain does not implement | void: nothing happens and the call is recorded; typed: a value of the type (§11.6) |
| OPS-S02 | ‹X.y› names ‹X›, which the loaded model does not declare | load the model that declares ‹X›, or declare it | nothing happens; the call is recorded |
| OPS-S03 | ‹operation› creates ‹T› without its required field ‹f› | model: assign ‹f› in `creates`, or declare `default(…)` | the step's instant or date for a `datetime` or `date`; else a value drawn within the constraints |
| OPS-S04 | ‹operation› creates ‹T› without an identity it can generate | model: assign it from a command field | a value of the identity's type |
| OPS-S05 | a stub written by ‹author› stands in for ‹what› | as for the gap it fills | — |

A written stub does not remove the code of the gap it fills: the element it stands in for carries both, and so
does every operation that calls it, as an operation that calls a default stub carries OPS-S01. OPS-W10 is for
default stubs only. What a written stub covers, making an operation `with a stub` rather than not executable: a
function stub, the OPS-N04 of its call; a service stub, the OPS-N09 of a result used with no return type declared;
an operation stub, the codes found in the effect clauses it replaces (`creates`, `sets`, `emits`, `foreach`, calls),
not those of its `resolves` or preconditions, which still run (R11.1).

### 10.5 Advisories

| Code | Message | First move |
|---|---|---|
| OPS-W01 | ‹operation› changes nothing: an `unsafe` operation with a body that declares no `creates` and no `sets`, takes part in no machine, and calls inline no operation that changes state; it only emits ‹events› or calls ‹stubs, commands› (or does nothing at all) | model: if its description implies a change, the `sets` that makes it |
| OPS-W02 | ‹event›.‹field› is required; ‹operation› neither assigns it nor can fill it (R6.2) | model: assign it in `emits` |
| OPS-W03 | ‹Command› designates no ‹Owner›: ‹operation› runs only from an instance card | model: a field `‹owner›Id`, or a `resolves` |
| OPS-W04 | `resolves ‹X› from ‹Y›` may find several ‹X›; the one created last is taken | model: a reference from ‹Y› to the current ‹X›, or a precondition that says which |
| OPS-W05 | ‹invariant or agreement› reads ‹path›, which ‹why›: neither enforced nor checked | model: rewrite it over fields and references |
| OPS-W06 | reactions ‹r1 → … → rn› can issue each other's commands without end | model: a guard that breaks the cycle |
| OPS-W07 | read-only ‹E› is sourced from ‹S›, where no source entity is found: its instances are held data | model: `sourced-from Context.Entity` (R8.4) |
| OPS-W08 | ‹E›.‹f› has no counterpart in ‹source›; a refresh leaves it as it is | model: map it (R8.4), or a projection stub |
| OPS-W09 | external event ‹E› from ‹S› is raised by nothing loaded: it arrives only when injected | load ‹S›, or align the event names |
| OPS-W10 | the default stub of ‹X.y› decides ‹condition›: the outcome is drawn, not modelled | a written stub |
| OPS-W11 | a transition names ‹Command›, which no operation handles, or several (OPS-N01, OPS-N02): it names no one operation and is never taken | model: the label of the operation meant |
| OPS-W12 | retired with parser 2.0.0, which marks named arguments (R1.2); the code is not reused | — |
| OPS-W13 | ‹rule or operation› names a population by a spelling other than its participant's name (R9.2), or a child collection by a derived name (R3.1, R5.10) | model: the participant's name; a reference to the child |
| OPS-W14 | ‹rule› compares ‹x› with the literal `null`, read as `is null` (R3.4) | model: `is null`, `is defined` |
| OPS-W15 | stub file ‹path› is not used: it names nothing the model declares, it stands for ‹X›, which needs no stub, or `stubs` lists another file for ‹X› (R11.9) | remove or rename the file; list the one meant |

### 10.6 Defects

| Code | Message | Rule applied |
|---|---|---|
| OPS-D01 | ‹operation› assigns ‹f› = ‹v›, but its transition takes ‹E› from ‹s› to ‹t› | ‹t› stands (R4.4) |
| OPS-D02 | ‹operation› assigns ‹f›, the state field of ‹M›, without taking a transition of ‹M› | not applied (R4.4) |
| OPS-D03 | ‹operation› creates ‹E› and names the transition ‹s› --> ‹t›, which would act on an existing ‹E› | never taken (R2.6) |
| OPS-D04 | ‹operation› is declared `safe` but creates, sets or emits | the effects are applied (R2.14) |
| OPS-D05 | ‹operation› creates ‹E› but names no start transition of ‹M› | the instance starts in what its state field holds (R4.3) |
| OPS-D06 | final state ‹s› of ‹M› has transitions leaving it | they are taken (R4.6) |
| OPS-D07 | from ‹s›, ‹operation› has several transitions whose conditions can hold together | the first declared (R4.2) |
| OPS-D08 | error event ‹F› is about ‹E› and raised by a refusal of ‹C›, whose operation creates ‹E›: when ‹C› is refused no ‹E› exists | ‹F›'s identity field is null, and a reaction's command that needs it is `malformed` |
| OPS-D09 | precondition ‹p›, or a `resolves` clause, reads ‹X›, which only a later clause binds | evaluated in place: ‹X› is unresolved there (R2.7) |
| OPS-D10 | postcondition ‹p› of ‹operation› is false (at run time) | the step is accepted (R2.13) |
| OPS-D11 | ‹operation› is declared idempotent but changed ‹slot› when applied again (at run time) | the step is accepted (R2.14) |

### 10.7 Run messages

| Code | Message |
|---|---|
| OPS-R01 | The run stopped after ‹n› steps (the step budget); ‹m› items are still due |
| OPS-R02 | A chain of ‹n› causes from step ‹k›: a probable cycle through ‹reactions› |
| OPS-R03 | Recurring events are due without end; give the run a horizon |
| OPS-R04 | Replaying step ‹k›: the log says ‹x›, the interpreter gives ‹y› |

### 10.8 The orders model's report

The orders example carries the model changes M1 to M3, decided on 2026-11-22 and written out in
`operation-semantics.orders.domain`:

- **M1** separates the payment attempt from its outcome. `"Process payment for an order"` creates the payment,
  which its start transition leaves `pending`; `"Capture a payment"` (command `CapturePayment`, event
  `PaymentCaptured`) takes it to `captured`; `PaymentFailed` is an external event from the payment provider,
  about a payment that exists, and its two reactions cancel the order and fail the payment.
- **M2** assigns `createdAt = now()` in both creating operations.
- **M3** makes `OrderLine` a child entity of the `Order` aggregate with `product : Product 1..1`;
  `PlaceOrder` carries `LineRequest` values, from which `"Place a new order"` creates the lines; and
  `productMustBeAvailable` reads `every line in lines { line.product.available = true }`.

Its report:

| Operation (owner) | Class | Codes |
|---|---|---|
| "Place a new order" (Order) | executable | — |
| "Confirm an order after payment" (Order) | executable | W04 (`Payment` from `Order`) |
| "Cancel an order" (Order) | executable | — |
| "Ship a confirmed order" (Order) | executable | W04 |
| "Deliver a shipped order" (Order) | executable | — |
| "Cancel an order on payment failure" (Order) | with a stub | S01 (`notifyCustomer`) |
| "Notify customer when order is confirmed" (Order) | with a stub | S01, S02 (`Shipping.PrepareShipment`), W01 |
| "Notify customer of delivery" (Order) | with a stub | S01, W01 |
| "Process payment for an order" (Payment) | executable | — |
| "Capture a payment" (Payment) | executable | — |
| "Refund a captured payment" (Payment) | executable | — |
| "Handle payment failure" (Payment) | with a stub | S01 |
| "Notify customer of refund" (Payment) | with a stub | S01, W01 |
| `increase` (Product) | executable | — |
| `computeTotal` (PricingCalculator) | executable | — (a sum of measures, R3.4) |
| `restock` (StockService) | executable | — |
| `notifyCustomer` (NotificationService) | with a stub | S01 |

The five reactions are executable. `PaymentFailed` carries W09: it arrives only when injected. Every invariant
is readable. Nothing is not executable.

### 10.9 Kinds of gaps in a large model

A large model written before anything ran it meets mostly these:

- command operations without `resolves`, designating their target by a command field named after the entity or
  its identity; R2.5 finds them;
- operations that declare only events (OPS-W01);
- preconditions that read `command.<field>`, or call `today()` or `count(…)`; all are evaluable (R3.1, R3.4);
- read-only entities named differently from their source entity (OPS-W07 until `sourced-from Context.Entity`),
  and descriptions that imply a projection keeping only some instances (a projection stub);
- an operation that emits a success event and an error event together where its description says one or the
  other (`emits` on transitions, §14 D14);
- a recurring event every few seconds, per instance (bounded by the horizon, R7.4);
- an invariant that reads a name declared nowhere (OPS-W05), and repository parameters named like duration units,
  which parse since parser 2.0.0.

## 11. The stub contract

**R11.1 What a stub is.** A stub is code standing in for what the model does not express, labelled as such
wherever it acts [Here]. There are four kinds:

| Kind | Stands in for | Receives | Returns |
|---|---|---|---|
| service | an operation without a body: of an infrastructure service, an SPI interface, a repository (R3.9) | the call's arguments | a value of the declared return type, or nothing |
| function | a call to a function the model does not declare (OPS-N04) | the call's arguments, in order | the result |
| operation | the effect clauses of one operation, when the language cannot state them (a computed collection; a conditional emission until `emits` on transitions lands) | the command, the target and the bindings | the effects, as data |
| projection | the copy of a source instance, when it is more than a copy (R8.6) | the source instance | the copy's slots, or null for "not projected" |

An operation stub replaces the effect clauses only: the interpreter still finds the target, evaluates the
bindings and the preconditions before it, and applies the effects it returns, the transitions, the invariants,
the postconditions and the events after it, as for any operation (R2.2).

A service stub may be a prompt instead of code: an **inferred stub**, whose author is the language model that
answers it (`inferred`, R11.7) [Here, 2026-12-02]. Its file is `<Owner>.<operation>.prompt.md` (R11.9): a text
in which `{name}` stands for an argument of the call, `{name.member}` for a member of one. It answers with a
text, and so stands only for an operation that returns:

| Return type | The answer | The call's result |
|---|---|---|
| `string` | a text, not empty | the text |
| an enum | one of its values, as the model writes it | the value |
| a value type of one member, a `string` or an enum | as for that member | the value, the answer under its member |
| none, `void` | a text: what the service said (the wording of a notification) | the text; the action reads nothing of it |

A prompt for an operation of any other return type, or for anything but a service operation, is not used
(OPS-W15). An inferred stub acts where the run has a model, and only there: a run without one answers the call
with the default stub (R11.6), which is then the one listed. So a history is whole without a model, and a model
decides only what a prompt was written for.

**R11.2 Generated types.** From a model `orders.domain` the interpreter generates `orders.stub-types.ts`, which
nobody edits, and expects stubs in `orders.stubs/`, one file per stub, next to the model [Here]. The
code is erasable TypeScript: types, interfaces and plain functions only, so that it runs once its types are
stripped [Here], by one stripper both hosts use, so that a stub is accepted or refused alike in Node and
in the browser [Here, 2026-11-23]. Model types map as follows [Here]:

| Model | TypeScript |
|---|---|
| `string` | `string` |
| `int`, `integer`, `long`, `decimal` | `number` (`long` beyond 2^53 is refused) |
| `boolean` | `boolean` |
| `uuid` | `Uuid`, a string |
| `date` | `LocalDate`, `YYYY-MM-DD` |
| `datetime` | `Instant`, ISO 8601 with its offset |
| `time` | `LocalTime`, `HH:MM:SS` |
| `duration` | `Duration`, ISO 8601 (`PT30M`) |
| an enum | the union of its literals |
| a value type | an interface of read-only members |
| an entity, as a reference | `Ref<'Entity'>`, `{ $ref, id }` as in the generation format |
| an entity, as a parameter or a result | the entity's interface: `$entity`, `$id` and read-only slots |
| `list<T>`, `set<T>` | `readonly T[]` |
| `map<K, V>` | `Readonly<Record<string, V>>` |
| `optional` | the type, or `null` |
| `void` | `void` |

**R11.3 What a stub receives.** Its arguments, validated against their declared types and frozen, and a
context [Here]:

```ts
export interface StubContext {
  readonly now: Instant;          // the step's instant (R1.5)
  readonly today: LocalDate;
  readonly step: number;          // the step being built
  readonly command: { readonly name: string; readonly arguments: Readonly<Record<string, unknown>> };
  readonly random: Random;        // seeded by the recipe's seed, the step and the call's rank in the step
  readonly state: StateView;      // read-only: the state at the point of the call (R3.3)
  fail(reason: string, errorEvent?: ErrorEventName): never;
}
```

A projection stub, which no command calls, receives `command: null`. `StateView` reads instances by entity and
identity, lists an entity's instances, and follows a reference. The view is of the whole state, every bounded context's, as of the call [Here, 2026-11-23]: a stub stands in for
something outside the model, often a system another context models, and reading that system is how it simulates
it faithfully; it never writes (R11.5), so no context's ownership is broken. An entity two contexts declare is
named `Context.Entity`; the generated types list every context's entities accordingly.
`Random` gives a number in [0, 1), an integer in a range, a uuid, an item of a list.

**R11.4 Failing on purpose.** A service, function or operation stub that stands for an external capability may
declare that it failed: `ctx.fail(reason)` rejects the whole step with kind `service-failure` and that reason,
and raises no event; `ctx.fail(reason, E)` also raises the error event `E`, which must be an error event of the
model [Here; §14 D3].

**R11.5 Purity, determinism, confinement** [Here]. A stub:

- reads only its arguments and its context, and returns a value; it changes nothing, its arguments and state
  view being frozen;
- draws randomness only from `ctx.random` and time only from `ctx.now` and `ctx.today`: the same arguments,
  state, instant and seed give the same result;
- uses no `Date`, no `Math.random`, no timer, no network, no storage, no import other than type imports; keeps
  nothing between calls, the runner being free to reload it before any call; calls no other stub;
- terminates within the stub time budget (R1.8);
- returns a value of its declared type; an operation stub emits only events its operation (or one of its
  transitions) declares, and the error events its preconditions name.

A stub that breaks any of these is a `stub-error`, and the step is rejected, the call recorded in `calls` with its
stub (R11.7). The reason names the stub and what it broke [Here, 2026-11-23]:

| The stub | Reason |
|---|---|
| throws | "the stub of ‹X› failed: ‹its message›" |
| runs longer than the stub time budget | "the stub of ‹X› took longer than ‹n›ms" |
| reads `Date` | "the stub of ‹X› breaks its contract: it reads Date: time comes from ctx.now and ctx.today only" |
| calls `Math.random` | "the stub of ‹X› breaks its contract: it calls Math.random: randomness comes from ctx.random only" |
| returns a promise | "the stub of ‹X› breaks its contract: it returns a promise: a stub is synchronous" |
| exports no default function | "the stub of ‹X› breaks its contract: it exports no default function" |
| imports more than types | "the stub of ‹X› cannot run: it imports something other than types" |
| is not erasable TypeScript: an enum (a `declare enum` is a type), a namespace holding code, a parameter property, a decorator, an import alias (`import … = …`), `export =` | "the stub of ‹X› cannot run: it uses ‹what›, which is not erasable TypeScript" |
| does not parse | "the stub of ‹X› cannot run: it does not parse: ‹the stripper's message›" |
| reaches a timer, the network, storage or the DOM | none is there: "the stub of ‹X› failed: ‹name› is not defined" |
| returns a value of another type than its declared one, or a value when it declares none | "the stub of ‹X› returns ‹what›, not a ‹type›" |

Nothing survives between calls, even if a stub tries: a module-level variable starts again at each call, in every
host [Here]. This is a requirement, not a mechanism: a host may run each call in a fresh realm, or reuse one (a
Worker kept for the run) provided that it evaluates the stub's module again for each call, with frozen globals, and
that nothing a call writes outside its own scope survives it. A host that cannot answer `ctx.random` or `ctx.state`
synchronously, as a Worker cannot from the page, may run the stub again from the start each time it asks something
new, with the earlier answers given in order, until it finishes: each run is a whole call, the answers are the same,
so the outcome is the one a single run gives. The stub time budget is per call, in one run: it applies to each run,
the last of which is the whole call, and is not summed over the runs. In a page, stubs run in a Web Worker built from their
source, with no network and no DOM, a Worker that overruns its budget being terminated; in the CLI, in a context
that holds only the ECMAScript globals; never on a hosting server [Here].

An inferred stub (R11.1) is the one exception to determinism: the same arguments, state, instant and seed need not
give the same text twice. Its determinism is that of its recorded answer [Here, 2026-12-02]. The interpreter stays
synchronous and asks no model itself: a call that has no answer yet suspends the action, as a Worker's does; the
host asks its model and runs the action again from the same state with the answer, which the call records as its
result (R11.7). A replay and a re-execution (R12.8, R12.9) take the result of a call an inferred stub answered
from its record, as they take a default stub's: they ask no model, and need neither the prompt nor a host. The
rest of the contract holds for the answer: it is of the declared type, an enum's answer being one of its values;
an answer that is not is asked again once, and a second one is a `stub-error`, reason "the model that answers ‹X›
wrote ‹what›". A prompt reads the call's arguments only: no state, no clock, no random source.

A twin (a model served as its API, to callers who are not its author) runs the stubs its host gave it when it was
created, and no others: no request carries a stub, names one, or changes which file stands for an operation, and a
session forked for a caller runs the host's stubs as every other session does [Here, 2026-12-02]. The confinement
above is against mistakes, not against adversaries: a context that holds only the ECMAScript globals keeps a stub
from reading a clock or a network by accident, and is no security boundary. A host that serves a twin to callers it
does not trust therefore runs stubs it has read, as it runs its own code; a stub received from such a caller is not
run on the host, whatever the realm.

**R11.6 Default stubs.** A service operation with no written stub gets a default one, derived from its declared
return type [Here]:

| Return type | Default |
|---|---|
| none, `void` | nothing happens; the call is recorded with its arguments |
| `uuid` | a value from the random source |
| `boolean`, a number, `string`, an enum | a value drawn by synthesis' typed generators, the name of the operation and its parameters choosing the kind of value |
| `date`, `datetime` | `today()`, `now()` |
| `time`, `duration` | midnight, zero |
| a value type | each member drawn within its constraints, redrawn until the value's invariants hold, at most 8 times, then `stub-error` |
| an entity | the instance whose identity equals an argument of the identity's type, else null |
| `list`, `set`, `map` | empty |

A default stub whose result decides a precondition or a guard is reported (OPS-W10): its outcome is drawn, not
modelled. A function, operation or projection stub has no default.

A default is plausible when the operation declares the type its use needs and the table gives one. It is not,
and the report names what is missing for one (§10.1), when the call's result is used and no return type is declared
(OPS-N09: the type); for a function the model does not declare (OPS-N04: the result type and the rule); for an
operation or a projection stub (the effects, the copy); and for an entity result with no argument of its
identity's type, whose default is always null (OPS-S01: an argument of ‹E›'s identity type, or a written stub).
A run lists every default stub that acted in `stubs` with `author: "default"` and no file (R11.7).

**R11.7 How a generation records stubs.** Every stub that acted in at least one step is listed in the
generation's `stubs`: the operation or call it stands for, as the model names it, its file, its digest and its
author (`agent`, `human`, `inferred` for a prompt a language model answered, or `default` for a default stub,
which has no file) [GEN Generation]. A call an inferred stub answered records the answer as its `result`, an
operation that returns nothing included.
It is listed once per version that acted: for one operation, its default stub at most once, and each written
version once, two digests of one file being two entries. A call, a step's `stub` and a change's `by` name the
stub that answered by its operation and, whenever a written stub answered, by `stubSha256`, the digest of that
version; without it, the operation's default stub answered. The digest is written even while one version is
listed: a history grows (a reader's run, a fork), and a call recorded before another version acted must keep
naming its own. A generation written before the member names, for an operation without a default entry, its
only entry [Here, 2026-11-23].
Each step lists, in `calls`, the stub calls and the calls to undeclared names it made, with their arguments,
results and stubs. By kind: a service or function stub's call as written, its arguments and its result; an
operation stub's with the command's arguments (an internal operation's: its parameters), not the target and
bindings it also receives, and as result the effects it returned; a projection stub's once per source instance it
is asked for, in the refresh step, its argument the source's reference and its result the copy's slots, or null
for "not projected". On replay, a call whose stub's file now has another digest than the one the call records is
run again, and the first step whose result differs is reported (OPS-R04). A call the default stub answered keeps
it: on replay and on re-execution its recorded result stands, as a drawn value does (R12.9), whatever written stub
the folder now holds, and the call still names the default. A written stub answers in the default's stead only in
the steps appended once it is there [Here, 2026-11-23].

**R11.8 Worked example on the orders model.** The generated types, in part:

```ts
// orders.stub-types.ts — generated from orders.domain; do not edit.
export type Uuid = string;
export type Instant = string;     // 2026-03-02T09:00:00Z
export type LocalDate = string;   // 2026-03-02
export type Ref<E extends string> = { readonly $ref: E; readonly id: string };

export type CustomerStatus = 'active' | 'suspended' | 'closed';
export type PaymentMethod = 'creditCard' | 'bankTransfer' | 'paypal';
export type PaymentStatus = 'pending' | 'captured' | 'failed' | 'refunded';

export interface Money { readonly amount: number; readonly currency: string }
export interface EmailAddress { readonly value: string }

export interface Customer {
  readonly $entity: 'Customer'; readonly $id: Uuid;
  readonly name: string; readonly email: EmailAddress; readonly status: CustomerStatus;
  readonly birthDate: LocalDate | null; readonly shippingAddress: Address | null; readonly createdAt: Instant;
}
export interface Payment {
  readonly $entity: 'Payment'; readonly $id: Uuid;
  readonly amount: Money; readonly method: PaymentMethod; readonly status: PaymentStatus;
  readonly processedAt: Instant | null; readonly failureReason: string | null; readonly createdAt: Instant;
  readonly order: Ref<'Order'>;
}
// … Address, LineRequest, OrderLine, Product, Order, the events' payloads

export interface Entities { Customer: Customer; Product: Product; OrderLine: OrderLine; Order: Order; Payment: Payment }
export type ErrorEventName = never;   // the orders model declares no error event since M1

export interface StateView {
  get<E extends keyof Entities>(entity: E, id: string): Entities[E] | null;
  all<E extends keyof Entities>(entity: E): readonly Entities[E][];
  deref<E extends keyof Entities>(ref: Ref<E>): Entities[E] | null;
}
export interface Random {
  next(): number;
  int(min: number, max: number): number;
  uuid(): Uuid;
  pick<T>(items: readonly T[]): T;
}
// StubContext as in R11.3

// A service: NotificationService.notifyCustomer(customerId: uuid, message: string), described by NotificationPort.
export interface NotificationService_notifyCustomer_Args { readonly customerId: Uuid; readonly message: string }
export type NotificationService_notifyCustomer =
  (args: NotificationService_notifyCustomer_Args, ctx: StubContext) => void;

// An operation: Payment, "Process payment for an order", on ProcessPayment.
export interface ProcessPayment { readonly orderId: Uuid; readonly method: PaymentMethod }
export interface Payment_ProcessPayment_Input {
  readonly command: ProcessPayment;
  readonly target: null;                                  // it creates its Payment (R2.6)
  readonly bindings: { readonly Order: Order | null };    // resolves Order from processPayment.orderId
}
export interface Payment_ProcessPayment_Effects {
  readonly creates?: readonly { readonly entity: 'Payment'; readonly slots: Partial<Omit<Payment, '$entity' | '$id'>> }[];
  readonly sets?: readonly { readonly target: Ref<keyof Entities>; readonly slots: Readonly<Record<string, unknown>> }[];
  readonly emits?: readonly { readonly event: 'PaymentProcessed'; readonly payload: Partial<PaymentProcessed> }[];
}
export type Payment_ProcessPayment =
  (input: Payment_ProcessPayment_Input, ctx: StubContext) => Payment_ProcessPayment_Effects;
```

`notifyCustomer` returns `void`: its default stub does nothing, and every call is recorded with its arguments.
The report classes the four notifying operations as executable with a stub (§10.8). An agent asked for a
plausible implementation might write:

```ts
// orders.stubs/NotificationService.notifyCustomer.ts — written by an agent.
import type { NotificationService_notifyCustomer } from '../orders.stub-types.ts';

const notifyCustomer: NotificationService_notifyCustomer = (args, ctx) => {
  const customer = ctx.state.get('Customer', args.customerId);
  if (customer === null || customer.status === 'closed') {
    ctx.fail('The customer cannot be reached');
  }
};
export default notifyCustomer;
```

With it, "Handle payment failure" on a payment whose customer is closed is rejected with kind
`service-failure`, and the payment stays `pending`: whether an unreachable customer should undo the step is
exactly what this stub decides on the model's behalf, which is why it is labelled wherever it acts. The step and
the generation record it:

```json
{ "step": 4, "at": "2026-03-02T09:00:00Z", "kind": "command", "outcome": "rejected",
  "about": { "$ref": "Payment", "id": "5b0c4e8a-…" },
  "command": { "id": "5b0c4e8a-…", "name": "HandlePaymentFailure", "operation": "Handle payment failure",
               "arguments": { "paymentId": "5b0c4e8a-…" } },
  "rejection": { "kind": "service-failure", "reason": "The customer cannot be reached" },
  "calls": [ { "target": "NotificationService.notifyCustomer",
               "arguments": { "customerId": "00000000-…c3", "message": "Your payment has failed" },
               "stub": "NotificationService.notifyCustomer" } ] }
```

```json
"stubs": [ { "operation": "NotificationService.notifyCustomer",
             "file": "orders.stubs/NotificationService.notifyCustomer.ts",
             "sha256": "9c1e…", "author": "agent" } ]
```

The operation type above shows what an operation stub would receive and return. The orders model needs none.

**R11.9 Stubs in a folder.** A model's stubs are files of `<model>.stubs/` next to it, where `<model>` is the stem of
the model's file (the generation's `model.file`, else its `model.id`), one file per stub, named for what it stands
for [Here, 2026-11-23]:

| Kind | File | Name recorded | Generated type |
|---|---|---|---|
| service | `<Owner>.<operation>.ts`, the operation as calls name it: `NotificationService.notifyCustomer.ts` | `NotificationService.notifyCustomer` | `NotificationService_notifyCustomer` |
| service, inferred (R11.1) | `<Owner>.<operation>.prompt.md`: `NotificationService.notifyCustomer.prompt.md` | `NotificationService.notifyCustomer` | none: a prompt is a text |
| function | `<function>.ts`, the call as written: `distanceBetween.ts` | `distanceBetween` | `Function_distanceBetween` |
| operation | `<Owner>.<Command>.ts`, or `<Owner>.<operation>.ts` for an internal one: `Payment.ProcessPayment.ts` | `Payment.ProcessPayment` | `Payment_ProcessPayment` |
| projection | `<Entity>.projection.ts`: `ProductView.projection.ts` | `ProductView.projection` | `ProductView_projection` |

The file's name without `.ts` (`.prompt.md` for a prompt, whose author is `inferred` whatever its first line) is the
stub's name, which `stubs[].operation` and `calls[].stub` record (R11.7). An
operation is named by its owner and command, not by its label, whose spaces and accents a file name handles badly;
the report names the operation by its label and says which file answers it. A name is prefixed by its context
(`Storefront.ProductView.projection.ts`, type `Storefront_ProductView_projection`) when two contexts declare it. A run uses
the files the generation's `stubs` lists, and the files of the folder it does not list, which it adds to `stubs`
with the author their first line declares: a line that says the file was written by an agent, as the skill writes
it (`// written by an agent (specy:domain-stubs)`), gives `author: "agent"`, the tool it names being recorded once
the contract has a member for it (Appendix A.1); any other first line gives `author: "human"`. A file is not used, and is reported (OPS-W15), when its name stands for nothing the model declares, or for
something that takes no stub: an operation with a body (`PricingCalculator.computeTotal.ts`); a repository
operation the repository derives (`getById`, `findBy<Field>`, `search`, `store`, `remove`, R3.9), a repository
operation it does not derive (`findActive()`) taking a service stub, whose default is its type's, the empty list
for a list; a projection of a read-only entity synced by query, which reads its source and holds no copy (R8.5); and when `stubs` lists
another file for the same operation, the listed one being used. A stub is used only where R3.9 calls one.

**R11.10 Determinism with stubs.** A run with stubs gives the same log for the same model, history, run options,
seed and stub sources (R1.9) [Here]. Hence what a stub may not do: read the clock or a random source other than
`ctx.now`, `ctx.today` and `ctx.random`, which is seeded by the recipe's seed, the step and the call's rank in it;
keep anything between calls (R11.5); read anything but its arguments and
`ctx.state`; or depend on timing, the time budget being a limit, not a clock. A stub's digest is recorded (R11.7),
so that a replay with a changed stub is known for what it is. An inferred stub (R11.1) is outside this rule
while it answers and inside it afterwards: what a model writes is not the run's to give again, and the log that
records it is replayed and re-executed like any other (R11.5).

## 12. Manual edits, forks and replay

**R12.1 An edit is a step.** A hand edit (`set`, `add`, `remove`, `relink`) is recorded as a patch and
appended as a step of kind `edit`, at the current clock, naming the patch [GEN Patch; GEN Log].

**R12.2 An edit bypasses operations.** It evaluates no precondition, takes no transition, raises no event and
runs no reaction. Invariants and agreements of what it changed are evaluated again as checks and never reject
[GEN Patch, "An edit breaks no rule by itself"]. An edit may set a state field to any value; the
timeline then shows a state change without a transition. Because a deadline follows its field (R7.3) and a copy
follows its source (R8.6), an edit can arm or remove an absolute deadline and make a refresh due [Here].

**R12.3 What can be edited.** Any slot of any instance the generation holds, including the copy of an
asynchronous projection, which the next refresh overwrites. A synchronous view holds nothing: editing it means
editing its source, and the interface leads there [Here].

**R12.4 Forks.** Invoking a command, editing, injecting an event or running while the cursor is at a step *k*
before the last creates a new generation [Here]: its `parent` names the generation and *k*; its log is
steps 1 to *k* of the parent followed by the new steps; its instances are the state after *k* with the new steps
applied; its agenda is recomputed from steps 1 to *k* (R1.6). The parent is not changed. Each fork has its own
name; its lineage is the chain of parents [GEN Generation].

**R12.5 Navigation is not execution.** Moving the cursor back and forward over the log changes no data and
never forks [GEN Log, Cursor].

**R12.6 Undo.** Undo removes the last step of the generation, with its patch for an edit; the agenda is
recomputed. Only the last step can be undone; a step in the middle is changed by forking before it [Here].

**R12.7 Forking from an inexact step.** A generator's log may be inexact: its steps do not list every slot they
set, and at earlier steps such slots show their final values [GEN Log, Exactness]. A fork from such a
step starts from that state, state fields and the fields transitions set being exact and the others final; its
copied steps keep `exact: false`, and the steps it appends are exact [Here]. The fork names the slots it cannot hold
exactly as of that step (`notKnown`, each a target and a path): those the exact map leaves out, because a later
step of the parent changes them or because nothing the log records sets them. An inexact later step changes what
it may have set: what its operation, and each operation or service it calls, assigns in the model (its `sets`, the
state fields of its transitions), on every instance of the class they act on when its log does not say which,
except a change it lists with its value before. A transition it logs is such a change: its `from` and `to` are the
state field's values before and after on its instance, which stays known, whether or not `changes` repeats it
[Here, 2026-11-23]. They keep their final values (§14
D17), so that the rules read a value rather than turn unknown; the reader sees them marked as not known as of
the step, and a check that reads one is not decided there [GEN Check]. A step the fork appends that sets such a
slot makes it known. A fork from an exact log, or from its last step, names none [Here, 2026-11-23].

**R12.8 Replay.** Replaying a log applies its steps again, in order, on the instances before step 1, at their
recorded instants and with their recorded arguments, stub results (when the stub's digest is unchanged), edits
and injections. Each step must give the outcome, transitions, created instances and changes the log records,
else OPS-R04 names the first difference [Here]. A step replayed with its arguments creates its
instances with the identities its `created` records, in order, and raises its events with their recorded
identifiers: a replay, like a re-execution (R12.9), draws nothing. Three more things are compared, so that a log a
generator planned is held to what the interpreter would run [Here]: an event step of a temporal event must find
its deadline or its tick due at its recorded instant, as R7.2 to R7.4 compute it from the log, calendar offsets
included, and a delivered event its delivery (R8.2); when the log places a step at the instant at which several
agenda items fall due, a step that one of them causes must be the item R6.8 puts first; and a step's transitions
must leave from the states the steps before it left, so that a log whose steps of one instance are out of order
is reported, steps without a command included. A replay passes
over a probe (R2.16). A command step
without arguments, as a generator writes them today, is replayed on its `about` instance: preconditions that read
the command are not evaluated, assignments from the command are not made, and only the outcome, the transitions
and the slots the interpreter can compute are compared. Replaying a generated history of the orders example
reproduces the state fields of its instances and the fields their transitions set.

**R12.9 Re-executing an exact log.** A log is exact when each of its steps is (`exact` left out or true) [GEN Log,
Exactness]. An exact log carries what running it again needs: each command step's instant and its command's full
arguments, the identities the model filled included (R2.20); each event step that no step caused (an injection,
R8.3), its payload; each edit step, its patch; and in the generation, the run options (R1.8), the seed and the
stubs that acted, with their digests (R11.7) [Here, 2026-11-23].

Re-executing it starts from the instances before step 1, which an exact log gives exactly (R1.10). It applies, in
log order, each step that no other step caused: a command at its recorded instant with its recorded arguments, an
injection, an edit, each after running the agenda up to that instant (R7.6). A refresh whose rows come from
outside the model (a projection sourced from a context, with no source entity the interpreter holds) is applied as
the log records it, as an injection is: nothing the interpreter holds could compute it [Here, 2026-11-23]. It ends by running the agenda up to
the last step's instant, items a generator left undone staying undone (R1.6); probes are not re-executed (R2.16).
It draws nothing: every value the log records as drawn is taken from the log, in the order the step drew it. That
is a created instance's identity, an event's identifier, a command identity the model filled, a default value
(`changes[].by: "default"`) and a default stub's result, so that a generator's history, drawn by streams of its
own, can be re-executed by the interpreter. A written stub runs again, under its recorded digest. Everything else is
recomputed.

The result must be the same log and the same individuals. Each step is compared, in order, on its kind, instant,
operation, command and arguments, outcome and rejection (its kind and the rule it names, not the interpreter's
words), transitions, created, removed, changes, events with their identifiers and payloads, calls with their
arguments, results and stubs, returned value, cause, and the codes of its defects and alerts. The individuals are
compared slot for slot, an aggregate's children included, a collection in the order the generation holds it, and
members that are not slots (`$label`, `$text`) left out. The first difference stops the re-execution with OPS-R04, naming the step and the member
that differs (`member`: `at`, `changes`, `events`, …) with the recorded and the re-executed values, or, when every
step agrees, the instance and slot that do not.

**R12.10 An acceptance test exported from a run.** A run's exact steps can be exported as acceptance tests, in a
document `<name>.acceptance.json` whose format the metamodels give [ACC Test; Here, 2026-11-23]. A test says: given
this state, when this happens, then the model decides this. The steps exported are a range of the log, by default
those after a fork's point, else from the first step a reader added, to the last [ACC Export]. Each command or
event step of it is a test of its own; a sequence is one test whose steps follow on. In a sequence, what time
passing does is not a when: the agenda steps that run at a later instant than the step before them (a reaction
after its latency, a deadline, a tick, a delivery) are one when `{ "runUntil": ‹instant› }`, the instant of the
last of them, with no step of its own, whose then holds only `causes`: the steps the agenda ran up to that instant,
in order, closed. Written as whens of their own, at their instants, they would run twice, since a when at a later
instant first runs what falls due before it (R7.6). An agenda step that a step before the sequence armed cannot
fall due in it, the given holding no agenda, and stays a when of its own. An edit is not a test: its
patch is part of the state the later steps start from. A refresh is neither a test nor a cause (below): it copies
what its source step decided, which that step's then asserts. A step that cannot be run again, one that is not exact
or a command step without its arguments, is not exported, and a warning names it; the exact steps after it are,
their given computed back from the individuals through the steps that follow them (R1.10), and the slots an
inexact step after them may have set listed as not known, the same slots a fork at that point names (R12.7).

- **given** [ACC Given] holds the clock (`at`, the step's instant), the run options (`run`), and the instances the
  step and its causes read, in the generation's individuals shape: their read sets (below), each instance with its
  owner, or the whole state, `complete` saying which. An instance that a value of the step only names (an argument,
  a payload, a call's argument) is not in a read set's given: the then asserts the value as written, and nothing
  reads the instance. It
  lists the slots whose value before the step is not known (`notKnown`, R12.7); a given with such slots is not
  complete. It gives the result of each call the step makes to a stub that returns one, written or default
  (`answers`: target, arguments, result), so that a test of the code can answer its ports with a mock: a stub's result is the
  stub's, not the model's, so the then does not assert it, and what the model makes of it is literal. It holds no
  log.
- **when** [ACC When] is one command, as the reader would give it, its identity left out when the model fills it
  (R2.20), or one event, injected or a temporal event falling due, or in a sequence `runUntil` (above). With
  `runUntilQuiet`, what the step made due runs
  until nothing is due at its instant (R7.6), and the then's `causes` are what ran: with no `causes`, nothing ran.
  Without it, a test says nothing of what the step made due. The export writes it when the step has causes, since a
  log does not tell a step that made nothing due from one whose items were left for later.
- **then** [ACC Then] asserts what the model decides, all of it: the outcome; a refusal's kind and the rule its contract fields
  name (the precondition and its `rejects` text, which the model wrote; the invariant; the field and constraint; the
  machine, the state and the states the operation leaves from; `unknown` and `also`); the transitions, changes, created and removed instances, events with
  their payloads, calls by target and arguments, the returned value, the codes of the defects, and the alerts; and
  `causes`, the steps the agenda ran because of it at its instant, its reactions and theirs, in order, each with a
  when (the command the agenda issued, or the event delivered) and a then of its own; a step it made due later (a
  reaction's latency, a deadline) is not a cause, and is a test of its own. Every list is closed: these and nothing
  else, a list left out being empty. A refusal asserts neither the bindings a precondition could not resolve nor
  the paths the state did not hold: they describe the state, not the rule. Checks are not asserted.
- **then never asserts** [ACC Placeholders] an identity the run drew (a created instance's, a command identity the model filled),
  written `{ "$bind": name }`, bound where it first appears and the same wherever the test names it again; an
  instant or a date except relative to the step's clock, `{ "$now": "+2d" }` or `{ "$today": "+0d" }` (offsets
  compare by their length: `+0s` and `+0d` are one). The step's instant is always `{ "$now": "+0s" }` and its date
  `{ "$today": "+0d" }`; another instant or date that the given, the when or an answer holds stays literal; any other
  is relative to the clock. Whether the model copied a value or read the clock, at the given clock both writings
  read alike: the rule fixes one; a default value
  the run drew (`changes[].by: "default"`, R3.5), written `{ "$any": true }`; an event's identifier; or any words
  but the model's (an interpreter's reason for a refusal other than a precondition's, a defect's message).
- A test **passes** when an interpreter that starts from given, at its clock and with its run options, and applies
  when appends a step, and with `runUntilQuiet` the steps it causes, that the then matches, every list closed. It
  answers each call to a stub from `answers`, by target and arguments, and runs no stub; a call that wants a result
  `answers` does not hold fails the test. A failing test names its step and the member of the then that differs, with the expected and the
  actual values, as a re-execution does (R12.9).

**The read set** of an exact step (`reads`) is every instance the step read: its target, each instance a `resolves`,
a path, a precondition, a guard, a stub's state view or an invariant that R5.1 evaluates after the effects reached,
whatever the invariant's enforcement (a refusal decides the outcome, an alert and a compensation are in the then), a
path reaching each instance whose reference it follows to read one of its slots, though not to read the identity
alone, which the reference holds (D21: `Order.customer.id` reads the order, not the customer); a parameter of an
invariant reaching the instance it binds (R5.3); and `{ "all": "‹Entity›" }` for a class the step ranged over whole:
a quantifier, a count, a population, a repository operation other than `getById`, a `resolves` that looks for the
instances pointing at one (R2.7), even when it finds none, or the search R5.1 makes for the instances whose
invariant reads a changed one through a reference. A check that a card or the report evaluates on a state (R5.8) is
not part of a step, and adds nothing to its read set. An instance of a class the step read whole is not listed
apart, so that a read set has one writing. The interpreter records it on every exact step it appends; a given that
holds it, instances and whole classes, is complete. A test exported before it is recorded gives the whole state
(`complete: true`) or the instances around the step (`complete: false`).

## 13. Conformance

### 13.1 The suite

`conformance/operation-semantics.conformance.json` is the acceptance test of the interpreter, normative with this
document.
Its `conventions` say how a case is read; in short:

- A case names the rules it tests, a model (`orders`, `shop`, or a small model written inline in the DSL,
  fictional), the state before it in the generation's individuals shape (a fixture and the individuals added,
  with a log, patches and stubs when it starts from a history), the run options, and a sequence of reader
  actions: `invoke` (the command, its operation, the card
  it is invoked from, its arguments, its instant), `next`, `runUntilQuiet`, `runUntil`, `runUntilNothingDue`,
  `inject`, `edit`, `evaluate` (a safe operation), `list` (what a card or a class lists), `try` (a command tried, not
  applied), `checks`, `report`, `replay`, `reexecute` (an exact log run again, R12.9), `checkProbes`, `undo`,
  `exportTests` and `runTests` (acceptance tests exported from the log and run, R12.10), `cursor` (which makes the
  next action fork), and `expect` (an assertion between actions).
- The suite is written by `conformance/build-operation-semantics-suite.mjs`, which also checks that every model in
  it parses and that every rule and code is covered, and writes each model with its parsed form; edit the script,
  not the JSON. `conformance/run-operation-semantics-suite.mjs` runs it against a build of synthesis, every action
  of a case calling one function of the interpreter's API.
- What must come out: the steps appended, in order, each with its kind and outcome, the rejection with its kind
  and reason, the transitions, the instances created, the changes with their values before and after, the events
  with their payloads, the calls, the defects and alerts, and the operations a refusal offers; the state after;
  the agenda's next due items, in order; the checks; the report's classes and codes; a step's read set; the
  acceptance tests exported, and which of them pass.
- A value written `?name` is a variable: drawn by the interpreter (an identity, an event identifier), bound
  where it first appears and equal wherever it appears again (R1.9). An expectation lists what it checks;
  properties it leaves out are not checked, except the lists the conventions name as exact.
- A case or an expectation marked `until` holds until the change it names is built, and one marked `after`
  holds from then on: the suite moves with Appendix A, without being rewritten.
- Every case is run twice, and the two logs must be equal (R1.9).

### 13.2 Coverage

Every rule of §2 to §8 is named by at least one case, every code of §10 is produced by at least one case, every
operation of the orders model runs end to end, accepted, in at least one case, and one case plays the
confirmation scenario of R2.15: confirming an unpaid order is refused, the payment is processed, confirming is refused again
and offers the capture, the payment is captured, and the confirmation succeeds. The suite's `coverage` section
counts its cases by section and lists, for each rule and code, the cases that test it. Besides coverage, the
builder checks that every model parses, except one written with a language change not yet in the parser; that
every given state, wrapped in a generation, passes the contract's validator; that every command operation of
the orders model is expected accepted in some case; and that orders+ carries the orders module verbatim.

On 2026-11-23 the suite has 177 cases on 29 models, four of them generated histories replayed (§12): the orders example and orders+; twenty-two small models
written for it, four of them for the generator's alignments (§13.3), two of them with a language change; and five variants of those, three of them written with one.

| Section | Cases | Of which, until or after a change of Appendix A |
|---|---|---|
| §2 One command (with the confirmation scenario, the orders operations end to end, and the card's actions) | 38 | 3 (D3) |
| §3 Effects | 19 | 1 (D24) |
| §4 State machines | 16 | — |
| §5 Invariants and constraints | 11 | — |
| §6 Events and reactions | 9 | 2 (D14, D4) |
| §7 Time | 12 | — |
| §8 Across contexts | 11 | 1 (D10) |
| §9 Agreements | 2 | — |
| §10 The executability report | 13 | — |
| §11 Stubs | 23 | — |
| §12 Edits, forks, undo, generated histories replayed, exact logs re-executed, and acceptance tests | 23 | — |

### 13.3 This document and synthesis' generator

synthesis' generator plans histories backward from declared outcomes; the interpreter runs forward. Where both
produce a fact, it must be the same fact, or the difference must be known. Each difference below is open work for
the generator (Appendix A.2) unless it is marked as accepted.

| Topic | This document | synthesis' generator, 2026-11-22 | Relation |
|---|---|---|---|
| Which field holds a machine's state | R1.4 | the same rule | agree |
| A transition sets the state without `sets` | R4.4 | the walk marks the state | agree |
| `sets` disagrees with the transition | the transition wins, OPS-D01 | the state follows the walk; no report | agree on the state |
| A creating operation on a later transition | never taken (OPS-D03) | each transition is a command on the row | disagree; no longer met in the orders example since M1 |
| Machines per entity | all of them | the first walked, the others carried along: a shared operation takes a transition in each, and an operation of a second machine alone is walked where a step needs it and after the row's last step; one with a precondition the walk cannot check is not (SYN-W022), and its steps log no events | agree; synthesis narrower on those two |
| Preconditions on the row, the `per` parent, children, references | evaluated | enforced where readable, SYN-W007 otherwise | agree where synthesis reads them |
| Preconditions on the command's arguments | evaluated | not represented | synthesis narrower |
| Preconditions with `now()` or functions | evaluated | SYN-W007 | synthesis narrower |
| `resolves X from Y` when several `X` point at `Y` | the one created last | a precondition on children holds for every child, so on the latest too; a probe breaks the latest | agree: the interpreter refuses every generated probe |
| A generator's rejected commands | probes: refused steps with no consequences (R2.16) | probes in the log | agree |
| An external event no walk emits (`PaymentFailed`) | injected (R8.3) | recorded as the cause of a reaction-driven transition | agree: a generated cause reads as an injection |
| A reaction the generator does not carry out | left undone: not due, listed apart, run by the reader's choice (R1.6) | announced in `warnings` (SYN-W011) | agree |
| Reaction latency | a run option, 0 s by default | a scenario option, 60 s by default, commands placed within it | accepted: instants differ, a replay reads the log's |
| Items due at the same instant | R6.8's order of consequences, then insertion | the reactions' declaration order (R6.8), then declaration and creation order | agree |
| Reaction guards | evaluated after the emitting step | decided on the walk; SYN-W011 when it cannot | agree where synthesis decides |
| Reactions across a plain reference | run | SYN-W011 | synthesis narrower |
| Payload completion | by name (R6.2) | by name | agree |
| Relative deadline with a fixed offset | R7.2 | a deadline on the row | agree |
| Offset computed from a field | evaluated | SYN-W011 | synthesis narrower |
| Absolute deadline | armed by any change, edits included | armed by a transition that sets the field with `now()` | synthesis narrower |
| Recurring event with `about` | once per instance whose guard holds | once per instance whose guard holds, read as of the tick (R7.5) | agree |
| `months`, `years`, `businessDays` | calendar | calendar, by the same function as the interpreter; a calendar deadline that drives a transition is placed, not forced (SYN-W011) | agree |
| Rejection-level invariant | the step is rejected | rows repaired until it holds | agree on what holds |
| Alert-level invariant, unknown invariant | recorded; unknown holds | advisory; SQL `CHECK` | agree |
| Invariant parameters | R5.3 | the same rule | agree |
| Assignments from command data or calls | evaluated | the generator draws the values | synthesis narrower; values differ |
| A required field `creates` does not assign | a labelled default | a generated value | agree in kind |
| Services, postconditions | stubs; defects | not run; ignored | synthesis narrower |
| Read-only entities | refreshed from their source | generated apart from their source | disagree |
| Agreements | a check over the participants' instances | an advisory question over the tables | agree |
| Sums of `Money` | measures (R3.4) | rollups on the numeric column | agree |
| A one-segment name that resolves to nothing | unresolved (R1.2) | read as a text | disagree |
| `count` over a path that holds nulls | nulls not counted | not counted by the agreement questions | agree |
| `exists x in C where P`, `P` unknown on every element | false (R3.4) | false in the certificate's SQL; unknown in the expression evaluator | disagree in the evaluator |

## 14. Decisions

Taken on 2026-11-22. The alternatives not taken are in Appendix C.

| # | Decision | Why | Rules |
|---|---|---|---|
| D1 | The transition decides the state field; an assignment that disagrees is not applied and is a defect | the machine is the model's statement of the lifecycle, and one transition per machine per step keeps the timeline readable | R4.4 |
| D2 | An operation that creates its owner never acts on an existing instance | `creates` says an instance comes into being; reading it otherwise would depend on how the command was sent | R2.6 |
| D3 | A refusal raises the error event its failing precondition names (`rejects "…" raising E`), and nothing otherwise; until the grammar has it, the error event `caused-by` the command | a precondition knows what failed; a command-wide error event makes every refusal the same failure | R2.11, R11.4 |
| D4 | A reaction maps its command's fields from the event (`effects C { f = … }`), the others filled by name; until the grammar has it, by name | names coincide by accident; a mapping says it | R6.6 |
| D5 | An unknown precondition refuses, saying it was unknown and what was unresolved | a precondition is what the caller must establish | R2.8 |
| D6 | A required field `creates` leaves unassigned gets a labelled default, and the report proposes the assignment | the run goes on and the gap stays visible | R3.5 |
| D7 | `resolves X from Y` binds the `X` created last when several point at `Y` | "the payment of the order" means the current one in the models met | R2.7 |
| D8 | Arithmetic, comparison and aggregates apply to measures on their one numeric member | totals of money are everywhere, and the language has no other way to write them | R3.4 |
| D9 | Field constraints reject when a value is assigned | they state what a valid value is, as a value type's constructor does | R5.4 |
| D10 | `sourced-from Context.Entity { … }` with a field map, and a refresh clause on `asynchronous-projection`; until the grammar has them, matching by name or identity and the run's refresh policy | the source entity and the cadence of a projection are facts of the model | R8.4, R8.6 |
| D11 | A recurring event declared `about E` is raised once per instance whose guard holds | its guard reads an instance | R7.4 |
| D12 | The reaction latency is 0 s by default, recorded with the run | a reader sees cause and effect together | R1.8 |
| D13 | Calendar months and years; business days Monday to Friday | a deadline "in one month" falls on the date people expect | R3.4 |
| D14 | A transition may declare the events it raises; until the grammar has it, an operation stub | the metamodel already says an operation raises different events by source state | R6.1 |
| D15 | Duplicate detection records a failing check and does not reject | the language declares no enforcement for it | R5.9 |
| D16 | A value the document does not hold is *not held*, distinct from null: no check, a refusing precondition, a guard that does not fire, a target left not held | a missing slot says nothing; a null says there is no value | R1.3, R3.4, R5.5 |
| D17 | A rule that reads what the document does not hold gets no check, whatever the kind of generation | a generation's kind does not say it is complete [GEN Check] | R5.4 |
| D18 | `x = null` means `x is null`, and is reported | it is the only meaning a modeller can intend | R3.4 |
| D19 | A temporal constraint of a stored generation is checked against the instant the log gives for the assignment, and not at all otherwise | `future` speaks of the moment of assignment | R5.4 |
| D20 | A rule names a population by its participant's name; other spellings are read and reported; `P.state` is the instances in a state | one name per thing, and plurals can be guessed in English only | R9.2, R5.10 |
| D21 | An instance or a reference equals its identity value; a number or a boolean never equals a text | models carry identifiers next to references; a number compared with a text is a model error | R3.4 |
| D22 | `count` leaves nulls out; `size` counts items | as the other aggregates and SQL do | R3.4 |
| D23 | An aggregate's child collection is named by a reference; derived names are read and reported | the generation writer and the rules must use one name | R5.10 |
| D24 | A decimal field has a scale, `scale(n)`, six by default; a value is rounded to it when assigned, and two decimals are equal when they differ by less than half a unit of their last decimal; until the grammar has it, scale six | what a real system has, and it makes `total = price × quantity` hold at two decimals | R3.4 |
| D25 | A quantifier selects as SQL does: `exists … where P` is false when no element makes `P` true; `every` is unchanged | what the sentence means to a domain expert, and what the certificate's SQL does | R3.4 |
| D26 | An agenda item a recipe step armed and due at or before the recipe's as-of is not due for a reader: listed apart as left undone by the generator, with the warning that announces it, and run one by one by the reader's choice (decided on 2026-11-23) | the generator's history is complete up to its as-of by its own account; run at the reader's clock, its announced gaps would add thousands of steps it never meant | R1.6, R7.6 |
| D27 | An acceptance test's then is closed for an exact step: the lists it gives are what the step does and nothing else; checks are not asserted (decided on 2026-11-23) | an exact step lists every effect, so an open then would let a wrong implementation pass; checks are of a state, not of a decision | R12.10 |
| D28 | An exact step records its read set, `reads`: the instances it read and the classes it ranged over whole; a given that holds it is complete (decided on 2026-11-23) | only the interpreter knows what a quantifier, a count or a reverse `resolves` read; a neighbourhood guessed afterwards misses them | R12.10 |
| D29 | A reaction is both a cause and a test: the triggering step's then lists it in `causes`, and the agenda step is a test of its own whose when is the command the agenda issued; a stub's result is given as an answer and not asserted (decided on 2026-11-23) | a reader sees the reaction follow from the command, and a code generator tests each handler alone; a stub's result is the stub's, not the model's | R12.10 |

## Appendix A. Implementations and open work

What the implementations of this document have built, and what they still lack, per repository. A rule that says
"until …" points here; a case of the suite that holds until a change, or after it, names the change.

### A.1 The metamodels repository

**Built.**

- **The parsed form**, parser 2.1.0 (its breaking part in 2.0.0): texts as `{ "kind": "string" }` and named
  arguments as `{ "kind": "named" }` (R1.2); `true`, `false` and `null` as literals; the compact duration as one
  token, so that `d`, `h`, `s`, `w`, `y` and `ms` are names; the version bump, which changes every model digest
  and makes every stored generation stale (R1.1). The files of one organization parsed into one model
  (`specy-domain parse <files…>`, R1.1), which `specy instances` and `specy run` pass to synthesis, and `specy
  validate` reading a file with its organization's other files.
- **The language changes** D3 (`raising`, R2.11), D4 (`effects C { field = expression }`, R6.6), D10
  (`sourced-from Context.Entity { slot = field }`, `synced-via asynchronous-projection on change | every "‹cron›"`,
  R8.4, R8.6), D14 (`emits` in a transition's body, R6.1) and D24 (`scale(n)`, R3.4), in the EBNF, both parsers,
  the schema and the codecs, with the conformance example `examples/conformance/lending.domain`. Their parsed form:
  a reaction's `arguments: [{ field, value }]`; a read-only entity's `sourceEntity`, `sourceMap: [{ slot, field }]`
  and `refresh: { mode, schedule? }`; `scale(n)` among a field's constraints. D20 is stated under Agreement in
  `DOMAIN-METAMODEL.md`: a participant's name stands for its instances, `P.state` for those in that state (R9.2).
  A transition's `on` may name a command (R4.1, OPS-W11).
- **The validator's advisories**: a one-segment name that names nothing, and a type name no file declares, once
  per name. The domain-model schema requires an invariant's `enforcement` (R5.6).
- **The metamodel's prose** (`DOMAIN-METAMODEL.md`): Command, State machine (the events of a transition), Relative
  temporal event (an offset is a duration or an instant), Recomputation heuristic, Read-only entity (the source
  entity and its map), Reaction (the mapping of its command's fields), and `scale` under Value Type.
- **The generation contract**: every step field the interpreter writes (`operation`, `transitions`, the
  rejection's `kind`, `state`, `unknown`, `unresolved`, `notHeld`, `also`, `errorEvent`, `invariant`, `field` and
  `constraint`; `defects`, `alerts`, `calls`, `returned`, `changes[].by`, `probe`, `projection`, `reads`), the
  stubs one entry per version with `stubSha256` on every written answer (R11.7), the top-level `run`, and the
  document rules GEN-UNKNOWN, GEN-REJECTION and GEN-STUB.
- **The orders example**: `examples/ecommerce/v2/orders.domain` is the module of
  `conformance/operation-semantics.orders.domain` (M1 to M3, §10.8).
- **`specy run`**, delegating to `synthesis run` with the generation, the model, `--command`, `--steps` or
  `--until-idle` (until nothing is due, as far as `run.options.horizon` allows) and `--at`; the run options travel
  in the generation's `run` (R1.8). An injection (R8.3) is not in the command line's call: a reader injects
  through synthesis' API.
- **Acceptance tests** (R12.10): the format (`acceptance/1.json`, `ACCEPTANCE-METAMODEL.md`) with `given.answers`
  and a sequence's `runUntil`; `specy tests`, behind `acceptanceTests` (`formats/acceptance/export.ts`), which the
  suite's runner calls; a read-set given, causes stopped at the step's instant, `notKnown` read from what an
  inexact step's operation may set (R12.7).

**Open.**

1. The generation contract: a member of `stubs[]` naming the tool or skill that wrote an agent's stub, read from
   the stub's first line (R11.9).
2. The generation contract: `outcome` on a step of kind `refresh`, `rejected` when a projection stub fails or breaks
   its contract, with its rejection and calls (R8.7).
3. Findings in the examples, not decided: url-shortener's agreement `GdprRightToErasure` quantifies over
   `PublisherDeletionRequests`, which is neither a participant nor declared (make the request an entity and a
   participant); url-shortener's `Slug.slugMaxLength` writes `value.length <= 30` (`maxLength(30)` on the field);
   the conformance example's agreement `StockMatchesOrders` compares a sum with every product's price (quantify,
   `every p in Product { … }`); the names the advisories find: in business-loan, 21 one-segment names that name
   nothing (`updatedRatios` among them); in url-shortener, 16 undeclared types (`PublisherId`, `ShortLinkId`,
   `WorkspaceId`, `CommandId` among them) and `retentionPeriod`.

### A.2 synthesis

**Built.**

- **One semantic core and one expression evaluator**, implementing R3.4 whole: three-valued `and` and `or`; not
  held; decimals at scale with the tolerance of their last decimal; `=` with identity values, unknown between a
  number and a text, `x = null` as a null test; `count` without nulls; quantifiers selecting as SQL does; calendar
  durations; measures; the built-ins; texts and named arguments read from parser 2.0.0's nodes.
- **The interpreter** of §2 to §9 on that core, the constructs of D3, D4, D10, D14 and D24 read from parser 2.1.0's
  nodes; a build tells the suite's runner which it reads by exporting `BUILT_CHANGES`.
- **The executability report** of §10; **stubs** in a confined host (§11), listed per version (R11.7).
- **`synthesis run`**: a generation in, steps appended out, the run options recorded in `run`; the CLI behind
  `specy run`, and the same interpreter in the browser bundle.
- **Probes** (R2.16) and **the generator's alignments** (§13.3), its histories replayed through the interpreter
  (cases 12.04 to 12.09).
- **A reader's operations**: `operationsOn`, `tryCommand` and the actions of offers and compensations (R2.17 to
  R2.19).
- **Exact logs and acceptance tests**: `reexecute` (R12.9), `reads` on every exact step, a fork naming what an
  inexact step after it may have set (R12.7), and `runAcceptance`, which runs a test from its given (R12.10).
- **The conformance suite**, `conformance/`, run in CI against every build.

**Open.**

1. Temporal constraints on a generation read, checked against the instant the log says the value was assigned
   (R5.4, §14 D19).
2. The generator: an own operation with a precondition the walk cannot check (SYN-W022), and the events of an own
   operation's step, which the generator does not log, so that a reaction to one is not carried out.
3. A creation gives a collection it does not assign an empty list, and a `foreach` over a collection not held is
   refused (R3.5, R3.7; cases 3.18 and 3.19).

### A.3 A reader's interface

What an interface that drives the interpreter for a person needs, so that what it shows is what this document says:

1. **The step fields**: the rejection's kind, `unknown`, `unresolved`, `notHeld` and `also`; several transitions
   in one step; defects and alerts; calls, with what answered them (a default stub, a written stub, nothing for an
   undeclared name); `returned`; values labelled as defaults (`changes[].by`); probes, drawn as refusals that had
   no consequence; refresh, delivery, injection and edit steps, each told apart.
2. **Checks with their enforcement**: a broken rule the model refuses apart from one it only reports (R5.8);
   rules not decided apart from rules that hold.
3. **What a refusal offers** (R2.15) and the compensations of a broken agreement (R9.3), invocable as the actions
   of R2.19, the missing fields asked for before the action is tried.
4. **A card's menu** from `operationsOn` (R2.17): the instance's operations, then those that designate it, then its
   evaluations, each greyed when not in state or not executable; the class's "new" actions; and every operation
   tried (R2.18) before it is applied, the step it would append shown first.
5. **The run's controls**: invoke, next, run until quiet or until an instant, the horizon; forks, undo; the
   injection form (R8.3); the run options.
6. **A stub host** without network or storage, with the clock, the random source and the state view injected
   (R11.5).
7. **The executability report** (§10), next to the model.

## Appendix B. The orders+ additions

orders+ is the orders module inside a context `Ordering` of an organization `Shop`, with a second context
`Storefront`; `operation-semantics.shop.domain` is built from `operation-semantics.orders.domain` with them.

In module `Orders`:

```
temporal event PaymentWindowElapsed :: "No payment 30 minutes after the order was placed" {
    about Order
    reference OrderPlaced
    offset 30 minutes
    guard { Order.status = draft }
    fields { orderId : uuid }
}

reaction CancelUnpaidOrder :: "Cancel an order left unpaid" {
    triggered-by PaymentWindowElapsed
    guard { Order.status = draft }
    effects CancelOrder
}

temporal event DeliveryDateReached :: "The date the customer asked for has come" {
    about Order
    instant Order.requiredDeliveryBy
    guard { Order.status = shipped }
    fields { orderId : uuid }
}

temporal event DailyReview :: "Every morning at six" {
    schedule "0 6 * * *"
    fields { reviewedAt : datetime }
}

external event ParcelDelivered :: "The carrier reports the parcel delivered" {
    from Carrier
    about Order
    fields {
        orderId : uuid
        deliveredAt : datetime
    }
}

reaction DeliverOnParcelDelivered :: "Deliver an order the carrier delivered" {
    triggered-by ParcelDelivered
    guard { Order.status = shipped }
    effects DeliverOrder
}

invariant StockWithinShelf :: "Stock above 500 units goes back to the warehouse" {
    on Product
    must { stockQuantity <= 500 }
    enforcement compensation ReturnSurplusStock
}

domain service ShelfService :: "Keeps shelves within capacity" {
    operations {
        "Return surplus stock" on ReturnSurplusStock {
            unsafe
            resolves Product from returnSurplusStock.productId
            sets Product {
                stockQuantity = 500
            }
            emits SurplusReturned {
                productId = Product.id
            }
        }
    }
}

command ReturnSurplusStock {
    identity productId : uuid
    fields { }
}

event SurplusReturned {
    about Product
    caused-by ReturnSurplusStock
    fields {
        productId : uuid
    }
}

agreement ConfirmedOrdersArePaid :: "Every confirmed order has a captured payment" {
    participants { Order, Payment }
    predicate {
        every o in Order { if o.status = confirmed { exists p in Payment where p.order = o and p.status = captured } }
    }
    reconciliation PaymentChase {
        trigger event OrderConfirmed
        detection query
        compensation { ProcessPayment }
    }
}
```

Context `Storefront` (`map { downstream Ordering : Conformist }`, and `upstream Storefront : OHS` in
`Ordering`), module `Catalog`:

```
read-only entity Product :: "A product as the storefront shows it" {
    sourced-from Ordering
    synced-via asynchronous-projection
    projected-by ProductFeed
    identity id : uuid
    fields {
        name : string
        available : boolean
        stockQuantity : int
    }
}

read-only entity Customer :: "A customer as the storefront greets them" {
    sourced-from Ordering
    synced-via synchronous-query
    identity id : uuid
    fields {
        name : string
    }
}

infrastructure service ProductFeed :: "Copies products from Ordering" {
    operations {
        refresh(id: uuid)
    }
}

entity ShopperNotice :: "A message shown to a shopper" {
    identity id : uuid
    fields {
        orderId : uuid
        text : string
        postedAt : datetime
    }
    operations {
        "Post a confirmation notice" on PostConfirmationNotice {
            unsafe
            creates ShopperNotice {
                orderId = postConfirmationNotice.orderId
                text = "Thank you, your order is confirmed"
                postedAt = now()
            }
            emits NoticePosted {
                noticeId = ShopperNotice.id
            }
        }
    }
}

command PostConfirmationNotice {
    identity commandId : uuid
    fields {
        orderId : uuid
    }
}

event NoticePosted {
    about ShopperNotice
    caused-by PostConfirmationNotice
    fields {
        noticeId : uuid
    }
}

external event OrderConfirmed :: "An order was confirmed in Ordering" {
    from Ordering
    fields {
        orderId : uuid
        confirmedAt : datetime
    }
}

reaction PostNoticeOnOrderConfirmed :: "Thank the shopper" {
    triggered-by OrderConfirmed
    effects PostConfirmationNotice
}
```

## Appendix C. Alternatives not taken

| # | Alternatives |
|---|---|
| D1 | the assignment wins, choosing the transition that reaches it (for the old orders payment none did, so the command would be refused); chaining the transitions an operation names until the assigned state |
| D2 | each transition read as a command sent to the existing row, as synthesis' walk does |
| D3 | the error event `caused-by` the command for every refusal, kept only until the grammar change; the error event for precondition refusals only; never on refusal, error events coming only from `emits` |
| D4 | name matching only, with no language change |
| D5 | skipping a precondition that is unknown |
| D6 | null with a failing check; refusing the command |
| D7 | refusing as ambiguous; requiring the condition of every instance, as synthesis reads a precondition on children |
| D8 | no arithmetic on value types: models write `Money(amount = sum(lines.total.amount), currency = …)` |
| D9 | field constraints as alerts |
| D10 | matching by name or identity as the permanent rule, with the refresh cadence a run option only |
| D11 | once per tick, as synthesis logs it |
| D12 | synthesis' 60 s |
| D13 | 30-day months and 365-day years, business days counted as days, as synthesis does |
| D14 | operation stubs as the permanent answer |
| D15 | a rejection; an enforcement clause on `duplicate detection` |
| D16 | a missing slot read as null; refusing to interpret a generation that leaves slots out |
| D17 | broken in a `dataset` and not decided in a `story`; always broken |
| D18 | unknown, as SQL reads it, with an advisory only |
| D19 | against the recipe's `asOf`; never |
| D20 | every spelling the models use accepted without a report |
| D21 | comparing written forms, so that `1 = "1"` holds (the contract's same-value rule) |
| D22 | counting nulls, as the first rule evaluator did |
| D23 | the derived name made part of the language |
| D24 | the written-precision tolerance alone; decimals written whole with a floating-point tolerance |
| D25 | pure three-valued logic, a model meaning "there is one that carries it" writing `x.ref is defined and …` |
| D26 | every item due as armed, the generator's gaps run at the reader's clock; the generator carrying out every reaction itself |
| D27 | an open then, asserting what it lists and nothing about the rest; the checks after the step asserted too |
| D28 | the neighbourhood of what the step touched (one hop of references, whole aggregates); the whole state always |
| D29 | a reaction only in its trigger's then; only as a test of its own; a stub's result asserted in the then, or neither given nor asserted |

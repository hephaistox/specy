---
title: "Beyond Code: The Foundations of Structured Specification"
description: "Why structured description is necessary for designing complex software systems with built-in verification mechanisms"
date: 2026-04-26
author: "Jérémie GRODZISKI"
avatar: "/img/authors/JGR-2.png"
tags: ["AI", "specifications", "DDD", "rationale"]
---

## 1. Position

Code has become a by-product of the specification. Previously, code served as the source of truth because it was executable: what couldn't fit in the code didn't exist. This made sense as long as writing code was the slow, deliberate step — a step that forced, through its duration, the clarification of underlying intent. With AI agents, this step becomes the fastest. The slow part is now deciding what you want, agreeing on it, and proving that the running system fulfills the intent after the automatic generation step. The specification takes the place of primary source; code becomes a by-product.

This shift from code to specification is only viable under one condition: the specification must be structured to be manipulated by an AI agent and read by a human. Thousands of lines of textual content suit neither the human nor the agent. An undocumented formal-language file doesn't suit the human. A stream of Jira tickets doesn't suit the agent. Our answer to this double constraint: a set of text files structured according to an explicit metamodel and linked together by a chain of file-level resolvable references.

> **In RideNow.** The product decision *"the passenger can cancel free of charge before a driver is assigned"* exists simultaneously as a feature in a `.prd` file, as an EARS obligation in a `.sysreq` file, and as a command, event, and invariant in a `.domain` file. Three files that any agent can traverse, any human can read.

## 2. Three Layers for Clean Separation of Abstraction Levels

We structure the specification in three layers: a *Product Requirements Document*, a set of *System Requirements*, and a *Domain Model*. Each answers a distinct question, speaks a specific vocabulary, addresses a defined audience, and remains agnostic of decisions made in the downstream layer.

The **PRD** carries the *why and for whom*. It describes personas, jobs-to-be-done, features, success metrics, hypotheses, risks. It speaks the product language and reads as a document meant for stakeholders. It does not say how the system will behave — it says why the system must exist, for whom, and the criteria for evaluating its success.

**System Requirements** carry *what the system must do*. They translate product intent into testable requirements, written in EARS syntax — *"[While …,] [When|If|Where …,] the system shall *response*."* Each requirement is short, scoped to a single *bounded context*, carries an identifier, a justification, a MoSCoW priority (Must, Should, Could, Won't), and a `source` line that points to the PRD feature that originated it. There is no room for product justification or implementation choice in a requirement; if you want either, you're in the wrong layer.

The **Domain Model** carries the *concepts that will be implemented to fulfill the requirement*. DDD concepts are present but with a high level of formalization: bounded contexts, aggregates, entities, value types, commands, events, invariants, agreements, reactions. It is independent of the technical stack — the same domain model can be realized with different architectural styles or technical stacks since those are implementation concerns. It nonetheless adheres to a precise structural model: design decisions are made there that the upstream layer (system) did not need to make.

These three layers cleanly separate responsibilities and provide the appropriate abstractions for each layer to fulfill its role. A single document that simultaneously contains personas, EARS requirements, and domain entities is bound to fail: it is too vague for engineers because product prose dilutes precision, and too concrete for the product because implementation detail obscures the original intent.

And each layer evolves at its own pace. Product strategy turns on quarters; system requirements turn on feature cycles; domain models turn on architecture decisions.

> **In RideNow.** The product feature *"Cancellations with fair fees and penalties"* remained a paragraph in the PRD. It generates eight EARS requirements in the Ride Management context (`REQ-RIDE-060` to `REQ-RIDE-067`), three more in Payment (pre-auth release, post-assignment fee calculation) and Driver Management (driver suspension for excessive cancellations). These obligations were never going to fit in the same paragraph as the feature. The domain, for its part, implements them through a `CancelRequestByRider` command, a `RideRequestCancelledByRider` event, a `noFeeBeforeAssignment` invariant on the `RideRequest` aggregate, and a reaction that triggers the refund on the Payment side. The same intent, at three different granularities, in three vocabularies, without any loss of information.

## 3. The Domain Metamodel

A domain model is only exhaustive if it has three dimensions: **structure**, **behavior**, and **properties**. The first two are familiar in DDD; the third is what makes the model verifiable by construction, and it is in this dimension that most of the value of a metamodel designed to be read and written by AI agents resides.

**Structure** describes what exists: entities with their identity, value types with their constraints, aggregates with their root and their transactional invariants, bounded contexts with their boundaries and their context-map patterns. This is the static dimension of the model.

**Behavior** describes what happens in response to a stimulus (external, internal, or temporal):
- operations on entities,
- state machines that constrain lifecycle transitions,
- domain services that orchestrate operations beyond the scope of a single aggregate,
- commands (explicit modification intents),
- queries (reading of current state),
- internal events (past facts within a context),
- external events (past facts observed from another context),
- temporal events (past facts produced by the passage of time),
- reactions (automated rules that trigger effects in response to events). This is the dynamic dimension of the model.

**Properties** describe what must be logically evaluable: invariants (synchronous state predicates within an aggregate), agreements (cross-aggregate predicates with an inconsistency window and reconciliation), preconditions and postconditions of operations (the contract of each operation), lifecycle constraints (transition guards, invariants scoped to a particular state), escalation chains (ordered sequences of compensations upon failure). This is the contractual dimension of the model — the one that answers the question *"what must be true at any given moment?"*.

These details, which were left implicit in the pre-AI era, can now be addressed from the start, because AI agents can handle them with the same precision as structure or behavior. This enables fully integrated verifiability from the outset. These properties are first-class citizens of the metamodel, with their predicate, their scope, and their enforcement strategy.

The model thus enriched introduces a semantic dimension in the strong sense. Within a *bounded context*, every word has one and only one agreed meaning; every entity, command, event, and invariant carries a canonical name; every operation carries a contract.

> **In RideNow.** On the `RideRequest` aggregate of the Ride Management context, all three dimensions coexist: **structure** declares the `RideRequest` entity, its fields, its aggregate root; **behavior** declares the `CancelRequestByRider` command and the state machine with the `unassigned → cancelled` and `assigned → cancelledAfterAssignment` transitions, as well as the `RideRequestCancelledByRider` and `RideRequestCancelledAfterAssignment` events, and the reaction that triggers the refund on the Payment side; **properties** declare the `noFeeBeforeAssignment` invariant (with enforcement strategy by rejection), the `cancellationAllowedFromCurrentState` precondition on the command, and the postcondition that constrains the resulting fee based on the prior state.

## 4. Verifiability by Construction

By *verifiability by construction*, we mean: every property declared in the model (invariant, agreement, precondition, postcondition, state constraint) carries an explicit predicate and an explicit scope, and can therefore be automatically verified by a generator without a human having to translate the business rule into test code. Property-based testing becomes an automatic reading of the model, not a parallel discipline.

An invariant *"the order total equals the sum of its lines"* declared on the `Order` aggregate is executable by a generator that produces arbitrary sequences of commands (`AddLine`, `RemoveLine`, `UpdateLine`), executes each, and verifies the predicate after each commit. A precondition *"the surge multiplier does not exceed 5.0x"* is executable by a generator that produces arguments at the boundary and beyond, and verifies that the operation rejects beyond the threshold with the declared reason. No human translation is needed — the predicate *is* the test.

Value types play their own role as generators. A DDD value type like `SurgeMultiplier { value: decimal min(1.0) max(5.0) }` is not only an invariant guarantee at construction — it is also a ready-to-use PBT generator. The test suite can produce a thousand valid multipliers from the declaration alone, run each operation that consumes them, and verify the postcondition. No fixture to write; the type already has everything needed.

A *computational guide* is a verification that executes deterministically: a unit test, an assertion, a static check, a PBT test. The machine can say yes or no unambiguously. In our context, every property declared in the model is a candidate for computational verification: the precondition, the postcondition, the invariant, the agreement predicate, the transition guard. All these assertions can be executed against the observable state of the system, in test or at runtime, without human intervention.

But not every verification is deterministic. Some judgments require an agent acting as reviewer — for example, judging that a feature name in the PRD respects the ubiquitous language used in the domain, or deciding that an invariant description is clear enough for a maintainer. These verifications are *inferential guides*: an LLM reads the relevant fragments, applies a rubric, returns an argued verdict. Specy does not eliminate the need for contextual judgment; it makes the application of these *inferential guides* tractable, because the structured layers are precisely what gives the LLM the rubric to apply. Without structure, the LLM must infer everything; with structure, it has the fragments to compare and the rules to verify.

The combination of both types of *guides* covers the verification space: deterministic for what can be expressed as a predicate, LLM for what requires contextual judgment. It is this combination that makes the AI agent useful in the role of verifier — a subject we return to in §6.

The same declarations feed runtime observability. Invariants and agreements can be continuously evaluated against production event streams; drift between the model and production becomes observable. The model is no longer just a description; it is an executable contract, both in test and in operation.

> **In RideNow.** The agreement *"weeklyPayoutBalancesCaptures"* declared in the Payment context states that the sum of captures for a given week must equal the sum of payments to drivers for that same week, with an explicit inconsistency window of six hours after Sunday 11:59 PM UTC. *Eventually consistent* is an auditable assertion, with a predicate (`sum(captures) == sum(payouts)`), a scope (the week), and a named time window. The reconciliation that maintains the agreement is declared alongside it; if it fails, the escalation chain takes over, with retry, alternative compensation, alert, suspension, manual intervention. The chain must terminate; the metamodel enforces this. None of the preceding assertions is prose — all are predicates the machine can execute.

## 5. Traceability and Ubiquitous Language

Three layers linked by a file-level resolvable provenance chain, and a ubiquitous language whose consistency becomes automatically auditable by an agent. This is what transforms three separate areas of responsibility into a single coherent specification.

The provenance chain materializes through three simple markers, present in the files themselves:

- Each set of requirements declares `prd-source "ride-now.prd"` — a resolvable pointer to the upstream PRD.
- Each EARS requirement carries a `source "Feature: <name> — AC: <text>"` line — a grep-able reference to the exact PRD acceptance criterion it formalizes.
- Each domain element that implements a requirement declares `satisfies [REQ-…]` — a back-link, from implementation to obligation.

This chain is part of the file content, and an agent or human with filesystem access can traverse it easily. Two capabilities are enabled by this provenance chain:
- **Coverage**: *which `must` requirements have no domain element declaring `satisfies`?* — these are gaps, and the query is a single `grep` on the domain files.
- **Impact analysis**: *if a PRD feature changes, which requirements name it in their `source`, and which domain elements satisfy those requirements?* — the candidates for review are deterministic.

The auditability of the *ubiquitous language* is also a consequence of this structuring. This *ubiquitous language* is traditionally maintained by human discipline and collective work — an effort that teams struggle to sustain as scope expands. With a structured metamodel and three layers that share a vocabulary, this discipline becomes automatable: an agent can traverse the `.prd`, `.sysreq`, and `.domain` files, list names that appear in only one layer, and alert when the PRD talks about *"passenger"* while the domain only knows a *"Customer"*. The *ubiquitous language* becomes a verifiable deliverable.

Traceability and *ubiquitous language* produce another benefit, more structural: the decoupling of change cadences, and the traceability of modifications by level. An upstream layer, by definition, remains agnostic of modifications that occur in the downstream layer — an architecture decision in the domain does not rewrite the PRD. Conversely, a change in an upstream layer explicitly propagates down the chain and identifies the downstream elements to reconsider. The coupling is unidirectional and auditable, which is exactly the property a team wants to allow each layer to evolve at its own pace.

> **In RideNow.** When we touched the cancellation policy during construction, we traversed the chain in seconds. *Cancellations with fair fees and penalties* &rarr; eight requirements in Ride Management &rarr; approximately fifteen domain elements spread across `RideRequest`, `Ride`, and the cancellation reactions &rarr; cross-context obligations on Payment (refund) and Driver Management (suspension threshold). No tool to install — the references were in the files. A ubiquitous language variation surfaced at the same time: the PRD spoke of *"cancellation fee"*, the domain of *"cancellationCharge"*. Two names for one thing. An alert that an agent could have raised during authoring.

## 6. Consequence: The AI Agent in Both Directions

The AI agent becomes useful in both directions of the chain. Downstream, it produces the artifact from structured intent; upstream, it verifies the artifact against the intent. This is the dual directionality that structured models — readable by the agent (structured text) and carrying verifiable predicates (the properties) — make possible.

**Downstream** (production), the agent reads the specification, identifies the requirements to satisfy, generates the code that implements the relevant domain elements, declares the corresponding `satisfies`, respects the ubiquitous language, and honors the invariants. The structure gives it a framework in which it cannot drift without leaving a trace: every produced artifact is inscribed in the chain, and every omission becomes detectable by coverage queries.

**Upstream** (verification), the agent reads the produced artifact (whether it produced it itself or another agent did), traverses the `satisfies` lists to verify coverage, executes the *computational guides* (PBT from preconditions and postconditions, validation of invariants against generated sequences, verification of agreements against event traces), applies the *inferential guides* (judgment on respect of ubiquitous language, clarity of descriptions, consistency of modeling choices). The structure gives it what it needs to produce a verdict, not just a comment.

This dual directionality is the practical consequence of everything that precedes. The separation into three layers gives the agent a clear working framework for each type of task. The metamodels of each layer (PRD, System Requirements, Domain Model) give it precise targets for producing and verifying. Verifiability by construction provides the *computational guides*. The shared structure across layers provides the rubric for the *inferential guides*. The traceability chain gives it an impact map. The *ubiquitous language* gives it the names to respect and audit.

AI amplifies in the direction you point it. Point it at code alone and you get fast code, more, sooner — without help knowing whether it's the right code. Point it at structured intent — captured in three layers, traced end-to-end, verifiable by construction, readable in a single shared vocabulary — and the amplification compounds: every action produced or verified is inscribed in an auditable chain, and every drift becomes detectable before it becomes an incident.

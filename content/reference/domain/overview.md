---
title: "Domain Model Overview"
description: "Every concept in the Specy domain metamodel at a glance, with links to the detailed reference."
---

**The Specy domain metamodel** defines the vocabulary you use to describe *how* a system realizes its obligations. The diagram below maps every concept and its relationships in one place; each entry in the list underneath gives a one-sentence definition and a link to the detailed page.

{{< diagram name="domain-metamodel-overview" height="560px" >}}

<nav class="concept-toc" aria-label="On this page">
  <p class="concept-toc__label">Concepts</p>
  <ol class="concept-toc__list">
    <li><a href="#structural"><span class="concept-toc__num">01</span>Structural boundaries</a></li>
    <li><a href="#concepts"><span class="concept-toc__num">02</span>Concepts with identity &amp; value</a></li>
    <li><a href="#messages"><span class="concept-toc__num">03</span>Messages — commands, queries, events</a></li>
    <li><a href="#events"><span class="concept-toc__num">04</span>Event flavors</a></li>
    <li><a href="#lifecycle"><span class="concept-toc__num">05</span>Lifecycle — state machines</a></li>
    <li><a href="#services"><span class="concept-toc__num">06</span>Services</a></li>
    <li><a href="#properties"><span class="concept-toc__num">07</span>Properties — rules and coordination</a></li>
  </ol>
</nav>

## Structural boundaries {#structural}

**Organization** — the top-level container that groups bounded contexts. See [Organization &amp; Contexts](/reference/domain/organization-and-contexts/#organization).

**Bounded Context** — a boundary within which model and language are internally consistent; interactions across contexts are asynchronous, transactions cannot span them. See [Organization &amp; Contexts](/reference/domain/organization-and-contexts/#bounded-context).

**Module** — a unit of decomposition that groups related domain concepts behind a controlled interface; prefer modules over new bounded contexts for pure decomposition. See [Modules, Interfaces &amp; Operations](/reference/domain/modules-and-interfaces/#module).

**Interface** — a named surface that exposes a curated subset of operations from entities or domain services. See [Modules, Interfaces &amp; Operations](/reference/domain/modules-and-interfaces/#interface).

## Concepts with identity & value {#concepts}

**Entity** — a domain concept with a stable identity and a lifecycle; two entities are equal only if their identities are equal. See [Entities, Aggregates &amp; Values](/reference/domain/entities-and-values/#entity).

**Aggregate** — a cluster of entities behind a single root that enforces integrity; all mutations pass through the root and all invariants are evaluated there. See [Entities, Aggregates &amp; Values](/reference/domain/entities-and-values/#aggregate).

**Value Type** — an immutable concept defined entirely by its attributes; two values are equal if their attributes are equal. Values compose and may be embedded in entities. See [Entities, Aggregates &amp; Values](/reference/domain/entities-and-values/#value-type).

**Field**, **Identifier**, **Relationship** — the building blocks of entity structure: typed fields, the identity attribute, and links to other entities. See [Entities, Aggregates &amp; Values](/reference/domain/entities-and-values/#entity).

## Messages — commands, queries, events {#messages}

**Operation** — a named unit of behavior owned by an entity or a domain service; safe or unsafe, idempotent or not, with typed arguments, a return type, preconditions, postconditions, and zero or more emitted events. See [Modules, Interfaces &amp; Operations](/reference/domain/modules-and-interfaces/#operation).

**Command** — an inbound message expressing the intention to change state; triggers an entity operation and produces at least one success or error event. See [Commands, Queries &amp; Events](/reference/domain/commands-queries-events/#command).

**Query** — a safe, idempotent inbound message that reads current state without side effects. See [Commands, Queries &amp; Events](/reference/domain/commands-queries-events/#query).

**Event** — an append-only recorded fact about something that happened; carries the correlation id of its cause. See [Commands, Queries &amp; Events](/reference/domain/commands-queries-events/#event).

## Event flavors {#events}

**Internal Event** — raised synchronously inside the bounded context from an entity state transition; can trigger reactions. See [Commands, Queries &amp; Events](/reference/domain/commands-queries-events/#internal-event).

**External Event** — consumed asynchronously from an upstream bounded context; triggers commands in the local context. See [Commands, Queries &amp; Events](/reference/domain/commands-queries-events/#external-event).

**Error Event** — a failure raised by an operation; a special-case event that reactions can observe. See [Commands, Queries &amp; Events](/reference/domain/commands-queries-events/#error-event).

**Temporal Event** — a fact caused by the passage of time, anchored to a domain reference (relative, absolute, or recurring); suppressible via a guard evaluated at firing time. See [Commands, Queries &amp; Events](/reference/domain/commands-queries-events/#temporal-event).

## Lifecycle — state machines {#lifecycle}

**State Machine** — structures an entity's lifecycle through an explicit set of states and transitions, with one start state and zero or more final states. See [Entities, Aggregates &amp; Values](/reference/domain/entities-and-values/#state-machine).

**State** — a discrete lifecycle position of an entity; carries its own state-scoped invariants that must hold while the entity occupies it. See [Entities, Aggregates &amp; Values](/reference/domain/entities-and-values/#state-machine).

**Transition** — the movement between two states; triggered by an entity operation, guarded by a precondition, and validated by a postcondition. See [Entities, Aggregates &amp; Values](/reference/domain/entities-and-values/#state-machine).

## Services {#services}

**Domain Service** — a stateless operation holder that spans multiple entities or aggregates when ownership by any single one would be arbitrary. See [Services](/reference/domain/services/#domain-service).

**Application Service** — an orchestrator that interprets presentation-layer requests and delegates to the domain; holds use-case state but no domain logic. See [Services](/reference/domain/services/#application-service).

**Infrastructure Service** — an adapter that exposes an external system's capabilities through the ubiquitous language; called by domain objects, never the reverse. The Anti-Corruption Layer is an infrastructure service. See [Services](/reference/domain/services/#infrastructure-service).

## Properties — rules and coordination {#properties}

**Invariant** — a safety property: a boolean predicate over state that must hold at every observable point within an aggregate or state. Enforcement is rejection, compensation, or alert. See [Invariants, Policies &amp; Agreements](/reference/domain/properties/#invariant).

**Reaction** — a reactive rule triggered by one or more internal (or error) events; evaluates a guard and issues a command. Asynchronous and cross-aggregate, by contrast with invariants. See [Invariants, Policies &amp; Agreements](/reference/domain/properties/#reaction).

**Agreement** — a cross-aggregate truth that no single transaction can verify; bilateral or multilateral; accepts a documented inconsistency window. See [Invariants, Policies &amp; Agreements](/reference/domain/properties/#agreement).

**Reconciliation** — the mechanism that detects agreement violations (via query or event-sourced strategy) and issues compensating commands (choreographed or orchestrated). See [Invariants, Policies &amp; Agreements](/reference/domain/properties/#reconciliation).

**Escalation Chain** — the ordered fallback sequence when reconciliation compensation fails; terminates in alert, suspend, or manual intervention — never in an infinite retry. See [Invariants, Policies &amp; Agreements](/reference/domain/properties/#escalation-chain).

Every domain element additionally carries a `satisfies [REQ-…]` list linking it back to the system requirements it realizes. See [Requirement Traceability](/reference/domain/requirement-traceability/).

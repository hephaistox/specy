---
title: "Organization & Bounded Contexts"
description: "How an organization groups bounded contexts, and the eight patterns that govern context-to-context integration."
---

**Organization and Bounded Context** sit at the top of the domain metamodel. An organization is a pure container — its job is to hold a set of bounded contexts and to anchor cross-cutting concerns like requirement provenance. A bounded context is where meaning becomes precise: inside its walls, every word, type, and rule has a single, agreed interpretation. The patterns at the boundary — who owns the contract, who translates, who absorbs change — are the true design decisions. This page covers both.

<nav class="concept-toc" aria-label="On this page">
  <p class="concept-toc__label">Table of Content</p>
  <ol class="concept-toc__list">
    <li><a href="#organization"><span class="concept-toc__num">01</span>Organization</a></li>
    <li><a href="#bounded-context"><span class="concept-toc__num">02</span>Bounded Context</a></li>
    <li><a href="#context-map-patterns"><span class="concept-toc__num">03</span>Context Map Patterns</a></li>
    <li><a href="#open-host-service"><span class="concept-toc__num">04</span>Open Host Service (upstream)</a></li>
    <li><a href="#customer-supplier"><span class="concept-toc__num">05</span>Customer / Supplier (downstream)</a></li>
    <li><a href="#conformist"><span class="concept-toc__num">06</span>Conformist (downstream)</a></li>
    <li><a href="#anti-corruption-layer"><span class="concept-toc__num">07</span>Anti-Corruption Layer (downstream)</a></li>
    <li><a href="#shared-kernel"><span class="concept-toc__num">08</span>Shared Kernel (symmetric)</a></li>
    <li><a href="#published-language"><span class="concept-toc__num">09</span>Published Language (symmetric)</a></li>
    <li><a href="#partnership"><span class="concept-toc__num">10</span>Partnership (symmetric)</a></li>
    <li><a href="#separate-ways"><span class="concept-toc__num">11</span>Separate Ways (symmetric)</a></li>
  </ol>
</nav>

## Organization {#organization}

An **Organization** is the top-level container of a domain model. It groups one or more bounded contexts that, together, describe a business. The organization carries no behavior of its own — it is a namespace. Its most important structural role is to anchor requirement provenance: when system requirements come from a file, the `requirements-source` attribute can be declared on the organization (or on any of its bounded contexts) so that every `satisfies` identifier downstream has a resolvable origin.

**Example:**

```domain
organization Acme {
  requirements-source "specs/acme-requirements.sysreq"

  context OrderContext { ... }
  context PaymentContext { ... }
  context ShippingContext { ... }
}
```

## Bounded Context {#bounded-context}

A **Bounded Context** is a boundary within which a model is well-defined and its language is consistent. Inside the boundary, a word such as *order* or *rider* has one meaning. A bounded context carries a **shortname** used throughout the model (and in generated code), it contains zero or more modules, and it belongs to exactly one organization.

Three rules are non-negotiable:

1. **Do not use a bounded context for decomposition.** Splitting a single consistent language into two contexts because "the code is getting big" is a mistake. When in doubt, use a [module](/reference/domain/modules-and-interfaces/) — modules decompose a context without breaking the language.
2. **Interactions between bounded contexts should be asynchronous.** Synchronous cross-context calls couple release cycles, hide failure modes, and defeat the purpose of having a boundary.
3. **Transactions cannot span bounded contexts.** There is a *rupture of transactional consistency* at every context boundary. Cross-context invariants must be expressed as [agreements](/reference/domain/properties/) maintained by reconciliation, not as ACID transactions.

**Example:**

```domain
context OrderContext {
  shortname "ord"
  satisfies [REQ-ORG-001]

  module placement { ... }
  module fulfillment { ... }
}
```

## Context Map Patterns {#context-map-patterns}

A **context map pattern** defines the behavioral constraints that govern how two bounded contexts interact. The pattern says who controls the shared model, how translation happens, and what coupling is accepted. Patterns are grouped by the position of the context in the relationship:

- **Upstream** — the context that provides: *Open Host Service*.
- **Downstream** — the context that consumes: *Customer/Supplier*, *Conformist*, *Anti-Corruption Layer*.
- **Symmetric** — shared responsibility: *Shared Kernel*, *Published Language*, *Partnership*, *Separate Ways*.

Picking a pattern is a design commitment. It dictates who negotiates, who translates, and who absorbs upstream breakage. The rest of this page enumerates the eight patterns, each with its constraints and typical use.

## Open Host Service (upstream) {#open-host-service}

The upstream context exposes a well-defined, stable protocol for all its consumers. The protocol is designed for general use, not tailored to any single downstream.

**Constraints:**
- Publish a versioned interface (API, message schema, or event contract) that serves as the single integration point for all consumers.
- Do not break existing consumers without a versioning and deprecation strategy.
- Do not accommodate any single downstream's model — the interface reflects the upstream model only.
- Downstreams are responsible for translating the protocol into their own model.

**Typical use:** a bounded context that serves multiple consumers and needs a stable, public-facing contract.

## Customer / Supplier (downstream) {#customer-supplier}

The downstream (customer) has influence over the upstream (supplier). The supplier accommodates reasonable requests about the shared interface.

**Constraints:**
- The supplier accepts feature requests and prioritization input from the customer.
- Interface changes are negotiated before deployment.
- The customer communicates needs explicitly — formats, required data, timing.
- Both sides agree on acceptance criteria, ideally as contract tests both run independently.
- The customer may still need a translation layer, but has leverage to reduce translation burden.

**Typical use:** two teams in the same organization where the downstream team's delivery depends on the upstream team's output and has enough standing to negotiate.

## Conformist (downstream) {#conformist}

The downstream adopts the upstream model as-is. No translation.

**Constraints:**
- The downstream uses the upstream model's types, naming, and structure directly in its own domain layer.
- Upstream changes propagate directly — no buffering, no adaptation.
- The downstream does not request changes (no negotiating power, or chooses not to use it).
- Full coupling to upstream evolution is accepted — a breaking change upstream is a breaking change downstream.

**Typical use:** integrating with a dominant external system (a regulatory body's data model, a platform API) where the cost of translation outweighs the cost of coupling, or where the upstream is unwilling to negotiate.

## Anti-Corruption Layer (downstream) {#anti-corruption-layer}

The downstream builds an explicit translation layer that isolates its own model from the upstream. The upstream model never leaks into the downstream domain.

**Constraints:**
- Implement a translation component (the ACL) that converts upstream messages, types, and concepts into the downstream ubiquitous language *before* they enter the domain layer.
- The downstream domain layer never references upstream types directly.
- The ACL is the sole point of contact between the two contexts — no domain object, domain service, or application service bypasses it.
- When the upstream changes, only the ACL needs modification; the downstream domain stays stable.
- The ACL is an [infrastructure service](/reference/domain/services/) in the downstream's hexagonal architecture.

**Typical use:** integrating with a legacy system, an external API with a conflicting model, or any upstream where model leakage would corrupt the downstream ubiquitous language.

## Shared Kernel (symmetric) {#shared-kernel}

Both contexts share a common subset of the model — types, events, interfaces — that they co-own and co-evolve.

**Constraints:**
- Both sides agree on the exact boundary of the shared kernel: what is shared, what remains private.
- Neither side modifies the kernel unilaterally — all changes require joint agreement.
- Both run shared tests (contract or integration) against the kernel after every change.
- Keep the kernel as small as possible. Anything that can be owned by a single context should not be in the kernel.
- Tight coupling of release cycles is accepted; coordinated deployments are required when the kernel changes.

**Typical use:** two closely collaborating teams working on overlapping domain concepts where translation cost would exceed coordination cost.

## Published Language (symmetric) {#published-language}

Both contexts communicate through a well-documented, shared language (schema, standard, protocol) that is not owned by either context.

**Constraints:**
- Both contexts translate their internal models to and from the published language at their boundaries — neither uses it as its internal model.
- The language is documented independently of both contexts (schema, specification, or industry standard).
- Changes follow a governed process (versioning, review) that neither context controls unilaterally.
- Inbound messages are validated against the schema before translation.

**Typical use:** integration via industry standards (HL7, FIX, EDI), shared event schemas in an event-driven architecture, or any situation where a neutral interchange format reduces bilateral coupling.

## Partnership (symmetric) {#partnership}

Both contexts are developed by teams that coordinate closely and succeed or fail together. Neither dominates.

**Constraints:**
- Both teams plan and prioritize integration work jointly — neither can unilaterally deprioritize the shared interface.
- Both contexts adapt their interfaces through mutual negotiation when needs change.
- Integration failures are shared problems — no "other side" blame.
- Both teams maintain joint integration tests.
- Synchronized development cadence is implied; if one team accelerates or slows, the integration surface is at risk.

**Typical use:** two teams building complementary parts of a core business flow where the boundary is somewhat arbitrary and could shift.

## Separate Ways (symmetric) {#separate-ways}

Both contexts decide *not* to integrate. Each solves its own problems independently, even if that means duplicating concepts.

**Constraints:**
- Neither context depends on the other's model, messages, events, or interfaces in any way.
- If both need similar functionality, each implements its own version.
- No translation layer, shared kernel, or published language exists between the two.
- The decision is explicit and documented, including the rationale (integration cost > benefit, domains are independent, team autonomy prioritized).
- The decision is revisited periodically — *separate ways* is often a temporary choice that becomes permanent by inertia.

**Typical use:** contexts operating in genuinely distinct domains with no meaningful overlap, or where the organizational cost of coordination exceeds the technical cost of duplication.

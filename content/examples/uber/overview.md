---
title: "RideNow — a worked Specy example"
description: "A ride-hailing platform specified across the three Specy layers — PRD, System Requirements, and Domain Model — decomposed into five bounded contexts."
layout: "single"
type: "examples"
---

**RideNow** is a worked example that applies the full Specy three-layer discipline to a realistic Uber-like ride-hailing platform. The product is specified with the three different abstraction layer: a **Product Requirements Document** that names personas, jobs, features, and goals; then a set of **System Requirements** in EARS that name testable obligations; and a **Domain Model** that names the entities, operations, events, invariants, and agreements the system realizes. The whole system is decomposed into five bounded contexts — Rider Management, Driver Management, Ride Management, Geolocation &amp; Routing, and Payment — each with its own ubiquitous language, its own systems, and its own slice of the three layers.

<nav class="concept-toc" aria-label="On this page">
  <p class="concept-toc__label">Sections</p>
  <ol class="concept-toc__list">
    <li><a href="#contexts"><span class="concept-toc__num">01</span>The five bounded contexts</a></li>
    <li><a href="#dependencies"><span class="concept-toc__num">02</span>Cross-context dependencies</a></li>
    <li><a href="#how-to-read"><span class="concept-toc__num">03</span>How to read this example</a></li>
    <li><a href="#illustrates"><span class="concept-toc__num">04</span>What this example illustrates</a></li>
  </ol>
</nav>

## The five bounded contexts {#contexts}

RideNow decomposes into five bounded contexts, each with a short identifier used as the requirement-ID prefix and in the domain DSL.

| Context | Shortname | Responsibility |
|---|---|---|
| **Rider Management** (`RDR`) | RDR | Rider registration, profile, saved payment method references, ratings received, bans and appeals. |
| **Driver Management** (`DRV`) | DRV | Driver onboarding, identity and document verification, vehicle registration, availability state, ratings, suspension and appeals. |
| **Ride Management** (`RIDE`) | RIDE | Ride lifecycle from request to completion — matching, dispatch, tracking, cancellation, completion, safety reporting. |
| **Geolocation &amp; Routing** (`GEO`) | GEO | Real-time driver positioning, ETA computation, route calculation, surge-zone detection and pricing multipliers. |
| **Payment** (`PAY`) | PAY | Fare calculation, payment authorization and capture, refunds, driver payouts, promotional credits, receipts and invoicing. |

Each context has its own three pages in the nav: a **PRD** (who it serves, what problem it solves, what features it offers), a **System Requirements** page (testable EARS obligations), and a **Domain Model** page (entities, commands, events, invariants, plus the concrete `.domain` DSL).

Totals across all five contexts: **76 system requirements** — 56 `must`, 17 `should`, 3 `could`.

## Cross-context dependencies {#dependencies}

The five contexts do not live in isolation — a ride produced by Ride Management needs Geolocation to find a nearby driver and Payment to capture the fare. These are asynchronous collaborations across context boundaries, expressed at runtime as events and commands crossing the line, and at the model level as [context-map patterns](/reference/domain/bounded-contexts-and-modules/#context-map-patterns).

| Requirement | Depends on | Nature of the dependency |
|---|---|---|
| `REQ-RIDE-003` (Fare estimate at request) | Payment | Ride &rarr; Payment: compute upfront estimate |
| `REQ-RIDE-004` (Driver matching) | Geolocation | Ride &rarr; Geo: query for nearby drivers |
| `REQ-RIDE-013` (Ride tracking) | Geolocation | Ride &rarr; Geo: consume live location stream |
| `REQ-RIDE-015` (Fare finalization) | Payment | Ride &rarr; Payment: compute final fare |
| `REQ-RIDE-016` (Auto payment capture) | Payment | Ride &rarr; Payment: capture authorized amount |
| `REQ-RDR-005` (Saved payment method) | Payment | Rider &rarr; Payment: validate method reference |
| `REQ-GEO-023` (Surge transparency) | Ride | Geo &rarr; Ride: surface surge multiplier |
| `REQ-PAY-011` (Pre-authorization) | Ride | Payment &rarr; Ride: hold funds at request time |
| `REQ-PAY-020` (Driver earnings) | Ride | Payment &rarr; Ride: credit on completion |
| `REQ-PAY-031` (System-cancel refund) | Ride | Payment &rarr; Ride: refund on system-caused cancel |
| `REQ-PAY-033` (Driver-fault refund) | Driver | Payment &rarr; Driver: deduct from driver balance |

These pairs are good places to look at the **Domain Model** pages for each context — the context-map pattern (Open Host Service, Anti-Corruption Layer, Customer/Supplier) is declared on the consuming side.

## How to read this example {#how-to-read}

Two reading paths work, depending on what you want to learn:

- **Follow a context end-to-end.** Pick one context (Payment is the most intricate) and read its three pages in order: PRD &rarr; System Requirements &rarr; Domain Model. You'll see the same concepts — `Payment`, `FareBreakdown`, `CapturePayment` — surfaced with different grain at each layer, using the same vocabulary at every step.
- **Follow a layer across contexts.** Pick one layer (the PRD group is the most approachable) and read across all five contexts. You'll see how bounded contexts carve the product into manageable pieces without breaking the ubiquitous language.

For a first pass, the best sequence is: **this overview &rarr; one PRD &rarr; the matching SysReq &rarr; the matching Domain Model**. Start with Rider Management if you want the simplest context; start with Payment if you want the deepest one.

## What this example illustrates {#illustrates}

- **`scoped-to` discipline.** Every system requirement is `scoped-to` exactly one bounded context. A single product feature — e.g. *"Free cancellation before driver assignment"* — typically produces multiple requirements, one per context involved. See how `REQ-RIDE-017` (ride cancellation) and `REQ-PAY-031` (system-cancel refund) realize one PRD feature across two contexts.
- **`satisfies` traceability.** Every domain element that realizes a requirement declares `satisfies [REQ-…]`. Coverage queries traverse these lists; orphans (empty `satisfies`) are flagged for review.
- **Ubiquitous language sharing.** The same noun means the same thing across all three layers within a context. `RideRequest` appears in the Ride Management PRD (as a user-visible action), in the SysReq (as the subject of the obligation), and in the Domain Model (as an entity). No translation table is needed to follow a concept across layers.
- **Context-map patterns in practice.** Ride Management consumes surge data from Geolocation through a read-only projection (Open Host Service). Payment pre-authorizes funds on behalf of Ride Management through a bilateral agreement (Customer/Supplier). Each pattern is visible in the Domain Model pages where cross-context references land.
- **Verifiable properties.** Every aggregate carries invariants, every operation carries pre- and postconditions, every state machine carries transition guards. Together they define the property-based test surface — the obligations a generator can drive into the system to falsify.

Pick a context from the nav on the left to begin.

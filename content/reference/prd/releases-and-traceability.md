---
title: "Releases & Traceability to System Requirements"
description: "How the PRD structures the roadmap into shippable milestones, and how product decisions trace forward into system requirements and the domain model."
---

**Releases and Traceability** close the loop between the PRD and what actually ships. A Release is a delivery milestone that groups features into a shippable unit — the roadmap's unit of commitment. Traceability is the chain that connects product decisions (features, stories, constraints, goals) to system requirements (EARS) and, through them, to the domain model and code that realise them. Without releases, the PRD is a wishlist. Without traceability, the PRD disconnects from what the team actually builds.

<nav class="concept-toc" aria-label="On this page">
  <p class="concept-toc__label">Table of Content</p>
  <ol class="concept-toc__list">
    <li><a href="#release"><span class="concept-toc__num">01</span>Release</a></li>
    <li><a href="#traceability"><span class="concept-toc__num">02</span>Traceability to System Requirements</a></li>
    <li><a href="#coverage"><span class="concept-toc__num">03</span>Feature-to-Requirement Coverage</a></li>
    <li><a href="#impact-analysis"><span class="concept-toc__num">04</span>Impact Analysis</a></li>
    <li><a href="#source-bridge"><span class="concept-toc__num">05</span>The `source` Field Bridge</a></li>
  </ol>
</nav>

## Release {#release}

A **Release** is a planned delivery milestone that groups features into a shippable unit. Releases structure the roadmap — they answer "what ships when" and "what comes first." A release is the PRD's unit of commitment: once a feature is included in a release, the team is on the hook to deliver it by the target date, or to move it explicitly (not silently) if it slips.

A release carries six attributes:

- **target date** — when the release is planned to ship. Absolute (2026-06-30) or relative ("Q2 2026", "3 months after beta launch").
- **theme** — a one-sentence label capturing the strategic intent: *"Core ride loop"*, *"Driver retention"*, *"Enterprise expansion"*.
- **status** — `planned`, `in-progress`, `shipped`, `cancelled`.
- **entry criteria** — what must be true before the release starts.
- **exit criteria** — what must be true before it ships.
- **depends-on** — other releases that must ship first (sequencing).

The theme is the part teams most often under-invest in. A release without a theme tends to become a grab-bag of whatever the team felt ready to ship. A release with a clear theme ("Core ride loop") gives product managers a default answer when someone proposes adding something unrelated: *"it is a good idea, but it does not serve this release's theme."*

**Example:**

```prd
release "R1 — Core ride loop" {
  target-date "Q2 2026"
  theme "Minimum viable ride-hailing: request, match, ride, pay"
  status planned
  includes {
    "Ride request and fare estimate"
    "Free cancellation before driver assignment"
    "Driver weekly payout"
  }
  exit-criteria {
    "All must features pass acceptance"
    "No P0 bugs open"
    "Pilot market onboarded with 100+ drivers"
  }
}

release "R2 — Driver retention" {
  target-date "Q3 2026"
  theme "Features that keep drivers engaged and earning"
  status planned
  depends-on "R1 — Core ride loop"
  includes {
    "Instant payout"
  }
}
```

Each release groups a small number of [features](/reference/prd/features-stories-journeys/#feature) under a theme. Exit criteria are concrete enough to be verifiable: *"All must features pass acceptance"* is checkable; *"product is good enough"* is not. R2 declares `depends-on "R1 — Core ride loop"` — a sequencing contract that prevents the team from reversing the order under schedule pressure without an explicit decision.

## Traceability to System Requirements {#traceability}

The PRD is the upstream source for system requirements. The traceability bridge works through the `source` field defined in the [system requirements metamodel](/reference/sysreq/requirements/): each EARS requirement optionally declares where it came from — a feature, a user story, an acceptance criterion, a constraint, or a goal in the PRD.

The full chain:

```prd
PRD Feature: "Free cancellation before driver assignment"
  └── User Story: "As a rider, I want to cancel without penalty before a driver accepts,
       so that I don't feel locked in."
       └── Acceptance criterion: "Cancellation before driver assignment incurs no fee"
            ↓ source
       EARS Requirement: REQ-RIDE-020 "Rider cancellation before assignment"
         source "Feature: Free cancellation — Story: Rider cancel without penalty — AC: No fee before assignment"
            ↓ satisfied-by
       Domain: CancelRequestByRider command, RideRequestCancelledByRider event
```

Each layer speaks its own language. The PRD says *"riders should be able to cancel for free before a driver is assigned"*. The system requirement formalizes it into a testable EARS statement. The domain model implements it as a state guard, a command, and an event. The PRD never mentions state machines; the domain model never mentions user frustration. The chain links them without collapsing them.

This chain is not enforced mechanically — the `source` field is a free-text reference. But the structure is consistent enough to enable two high-value analyses: coverage and impact. Both are discussed below, and the symmetric domain-side view is covered in [Requirement Traceability](/reference/domain/requirement-traceability/).

## Feature-to-Requirement Coverage {#coverage}

The **coverage** question is: *which features have no system requirements referencing them?*

A feature with zero `sourced by` links to system requirements is one of three things:

1. **Not yet formalized.** The EARS requirements have not been written. The team needs to close the gap before the feature can be built.
2. **Purely experiential.** A visual or copy change that has no distinct system behavior — for example, a colour-scheme refresh. No system requirement is needed, but that should be called out explicitly.
3. **Lost.** The feature was accepted, then quietly forgotten. No requirements were written because no one wrote them. This is the most dangerous case and the one coverage analysis exists to catch.

Running coverage on a PRD before a release gate is a cheap, high-value check. Every `must` feature without downstream requirements is a red flag that either the requirements work is missing or the feature should not have been marked `must`.

## Impact Analysis {#impact-analysis}

The **impact** question is: *if a feature changes, which system requirements are affected?*

Follow the `source` references: every EARS requirement whose `source` field mentions this feature is a candidate for revision. From there, follow satisfaction links to identify affected domain-model elements. The full change propagation chain looks like this:

```prd
Product decision changes
  → Which features are affected?
    → Which system requirements reference those features?
      → Which domain model elements satisfy those requirements?
        → Which code realizes those elements?
```

Impact analysis is what makes PRD edits safe. When a product manager changes the fare-estimate feature, the team can grep `source` fields for *"Feature: Ride request and fare estimate"* and find every EARS requirement that quoted it. Then the satisfaction links on those requirements name every domain element affected. Without this chain, the same edit is a guessing game and the regression surface is whatever the team happens to remember.

## The `source` Field Bridge {#source-bridge}

The bridge between the PRD and system requirements is a single free-text field — the `source` field — on each EARS requirement. The PRD itself holds no requirement IDs; the bridge runs from the downstream side.

By convention the `source` value follows these patterns:

```prd
source "Feature: <feature name>"
source "Feature: <feature name> — Story: <story summary>"
source "Feature: <feature name> — AC: <acceptance criterion>"
source "Job: <job name>"
source "Job: <job name> — Outcome: <desired outcome statement>"
source "Constraint: <constraint name>"
source "Goal: <goal name>"
```

This convention enables grep-level traceability without requiring a formal ID system in the PRD itself. If formal IDs are desired — for a regulated product, say — features, stories, and constraints can carry optional IDs (`FEAT-001`, `STORY-001`, `CONS-001`) and the `source` value references the ID.

**Example:**

```prd
// In a .sysreq file (SYSTEM-REQ-METAMODEL instance):
REQ-RIDE-020 "Rider cancellation before assignment" : complex
  source "Feature: Free cancellation before driver assignment — AC: No cancellation fee"
  ...
```

The source string is verbose on purpose. It names the feature, the acceptance criterion, and — implicitly — the user story. Anyone reading the system requirement can follow the breadcrumbs back to the exact PRD element that justifies it. And anyone reading the PRD can search downstream for all requirements carrying that feature name to audit coverage.

This is a deliberately lightweight design: no enforced ID scheme, no central mapping table, no build-time traceability tool. The `source` field is a convention, and the convention holds as long as the team writes it. The trade-off favours low friction over mechanical guarantees — in practice, teams that adopt the convention find that grep is enough, and teams that do not adopt it find that no traceability tool would have saved them anyway.

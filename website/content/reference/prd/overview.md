---
title: "PRD Overview"
description: "Every concept in the Specy product-requirement metamodel at a glance — from the product container down through demand, intent, solution, uncertainty, and the roadmap that traces forward into system requirements."
---

**The Specy PRD metamodel** defines the vocabulary you use to describe *why* a product exists and *what* it should deliver — the layer upstream of system requirements and the domain model. It is organized in six layers: a **Product & Problem** layer that roots the document and states the pain it answers, a **Demand** layer that models who the users are and what they are trying to accomplish, an **Intent** layer that makes the business bet measurable, a **Solution** layer that describes what actually ships, an **Uncertainty & Boundaries** layer that names what the team does not know and cannot choose, and a **Roadmap & Traceability** layer that sequences delivery and links product decisions forward into `.sysreq` requirements.

Each layer below gives a one-sentence definition of every concept and a link to its detailed page. The PRD is the top of the provenance chain — *Product → System Requirement → Domain → Code* — so every concept here is eventually answerable by a testable EARS statement downstream.

The full, authoritative specification is the [PRD metamodel](/reference/prd/metamodel/), served verbatim from [`PRODUCT-REQ-METAMODEL.md`](https://github.com/specy-ai/specy/blob/main/metamodels/src/metamodels/PRODUCT-REQ-METAMODEL.md) in the [specy-ai/specy](https://github.com/specy-ai/specy/tree/main/metamodels) repository. The diagram below maps every concept and its relations in one place; each node jumps to its definition in the specification.

{{< metamodel-diagram layer="prd" >}}

<nav class="concept-toc" aria-label="On this page">
  <p class="concept-toc__label">Sections</p>
  <ol class="concept-toc__list">
    <li><a href="#product-problem"><span class="concept-toc__num">01</span>Product &amp; Problem</a></li>
    <li><a href="#demand"><span class="concept-toc__num">02</span>Demand</a></li>
    <li><a href="#intent"><span class="concept-toc__num">03</span>Intent</a></li>
    <li><a href="#solution"><span class="concept-toc__num">04</span>Solution</a></li>
    <li><a href="#uncertainty"><span class="concept-toc__num">05</span>Uncertainty &amp; Boundaries</a></li>
    <li><a href="#roadmap"><span class="concept-toc__num">06</span>Roadmap &amp; Traceability</a></li>
  </ol>
</nav>

## Product & Problem {#product-problem}

This layer roots the document and grounds it in a real pain: the strategic container, the problem it exists to solve, the evidence that the problem is real, and the boundaries that keep it from sprawling.

**Product** — the top-level container that groups everything the PRD describes: its vision, its scope, and every persona, goal, feature, and release beneath it. See [Product &amp; Problem](/reference/prd/product-and-problem/#product).

**Problem Statement (SCQ)** — the pain the product exists to solve, framed as Situation → Complication → Question without prescribing a solution; the *why* behind every feature. See [Product &amp; Problem](/reference/prd/product-and-problem/#problem-statement).

**Supporting Evidence** — data, research, or analysis that grounds the problem and product decisions in fact rather than opinion, each item carrying a type, source, date, and confidence level. See [Product &amp; Problem](/reference/prd/product-and-problem/#supporting-evidence).

**Non-Goals** — explicit declarations of what the product deliberately does not aim to do, by design rather than deferral — permanent strategic boundaries that prevent scope creep. See [Product &amp; Problem](/reference/prd/product-and-problem/#non-goals).

## Demand {#demand}

This layer models the demand side — the people the product serves and what they are trying to get done — independently of any solution.

**Persona** — a research-grounded behavioral archetype of a target user: their goals, frustrations, context, and weight (`primary`, `secondary`, or `excluded`). See [Personas &amp; Jobs](/reference/prd/personas-and-jobs/#persona).

**Job** — a situation-triggered task a persona is trying to accomplish, stated solution-independently in the form *When [situation], I want to [motivation], so I can [outcome]*; stable across product and technology pivots. See [Personas &amp; Jobs](/reference/prd/personas-and-jobs/#job).

**Desired Outcome** — a measurable criterion from the persona's perspective for how well a job is getting done; the customer's yardstick, distinct from business success metrics. High importance plus low satisfaction marks an underserved outcome. See [Personas &amp; Jobs](/reference/prd/personas-and-jobs/#desired-outcome).

## Intent {#intent}

This layer makes the business bet explicit: the outcomes the product pursues, the numbers that decide whether it works, and the causal claims that connect features to those numbers.

**Goal** — a measurable business objective the product pursues, stated as an outcome rather than a feature, with a horizon and an accountable owner. See [Goals &amp; Hypotheses](/reference/prd/goals-and-hypotheses/#goal).

**Success Metric** — a quantitative decision criterion that determines whether a goal is met, with an indicator, a target, a baseline, and a measurement method. See [Goals &amp; Hypotheses](/reference/prd/goals-and-hypotheses/#success-metric).

**Hypothesis** — a testable causal claim linking a feature to a goal — *if intervention, then outcome, because mechanism* — with a validation method and a status (`proposed` … `validated`/`invalidated`). See [Goals &amp; Hypotheses](/reference/prd/goals-and-hypotheses/#hypothesis).

## Solution {#solution}

This layer describes what the product actually offers: the capabilities, the persona-specific narratives that justify them, and the end-to-end flows that span them.

**Feature** — the primary unit of product planning: a named capability described in user terms, prioritized with MoSCoW, carrying a status, value proposition, feature-level non-goals, and design references. See [Features, Stories &amp; Journeys](/reference/prd/features-stories-journeys/#feature).

**User Story** — a persona-specific narrative of one way a feature delivers value, in the form *As a [persona], I want [action], so that [outcome]*, whose acceptance criteria are the primary candidates for EARS formalization. See [Features, Stories &amp; Journeys](/reference/prd/features-stories-journeys/#user-story).

**User Journey** — a sequence of steps a persona takes to accomplish a goal across one or more features, broader than a story and including moments the product does not control. See [Features, Stories &amp; Journeys](/reference/prd/features-stories-journeys/#user-journey).

**Journey Step** — a single interaction within a journey, capturing the persona's action, the system response, the channel, an optional emotional tone, and its order. See [Features, Stories &amp; Journeys](/reference/prd/features-stories-journeys/#journey-step).

## Uncertainty & Boundaries {#uncertainty}

This layer makes the unknown and the non-negotiable explicit — the four distinct ways a PRD acknowledges what it does not know, what could go wrong, and what it cannot choose.

**Assumption** — something believed true but not yet validated, carrying its impact-if-wrong, a validation plan, and a status; the hidden load-bearing walls of product decisions. See [Risks, Assumptions &amp; Constraints](/reference/prd/risks-assumptions-constraints/#assumption).

**Risk** — something that could go wrong and damage the product, users, or business, scored by likelihood and impact with a mitigation strategy and an owner. See [Risks, Assumptions &amp; Constraints](/reference/prd/risks-assumptions-constraints/#risk).

**Constraint** — a non-negotiable boundary that limits product decisions — a fact, not a choice — sourced from regulation, contract, technology, or organization, and often generating system requirements directly. See [Risks, Assumptions &amp; Constraints](/reference/prd/risks-assumptions-constraints/#constraint).

**Open Question** — an acknowledged unknown the team must resolve before a decision can be made, naming the gap rather than hiding it, with an owner, a deadline, and a status. See [Risks, Assumptions &amp; Constraints](/reference/prd/risks-assumptions-constraints/#open-question).

## Roadmap & Traceability {#roadmap}

This layer sequences delivery and connects product decisions forward into the rest of the Specy chain.

**Release** — a planned delivery milestone that groups features into a shippable unit, with a theme, a target date, entry and exit criteria, and dependencies on other releases. See [Releases &amp; Traceability](/reference/prd/releases-and-traceability/#release).

**Traceability to System Requirements** — the forward bridge from PRD to `.sysreq`: each EARS requirement's `source` field references the feature, story, acceptance criterion, constraint, or goal it came from, enabling feature-to-requirement coverage and change-impact analysis along the full *Product → Requirement → Domain → Code* chain. See [Releases &amp; Traceability](/reference/prd/releases-and-traceability/#traceability).

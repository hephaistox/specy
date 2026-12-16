---
title: "Personas, Jobs & Desired Outcomes"
description: "How the PRD models the demand side: who the user is, what they are trying to accomplish in context, and how they judge whether the job was done well."
---

**Personas, Jobs, and Desired Outcomes** are the demand-side of the PRD. The Persona is an archetype of a target user — a behavioural model, not a demographic. A Job is a situation-triggered task the persona is trying to accomplish, stated independently of any solution. Desired Outcomes are the persona's own yardstick for whether the job was done well. Together, these three concepts describe what the product must respond to before it decides how.

<nav class="concept-toc" aria-label="On this page">
  <p class="concept-toc__label">Table of Content</p>
  <ol class="concept-toc__list">
    <li><a href="#persona"><span class="concept-toc__num">01</span>Persona</a></li>
    <li><a href="#job"><span class="concept-toc__num">02</span>Job</a></li>
    <li><a href="#desired-outcome"><span class="concept-toc__num">03</span>Desired Outcome</a></li>
    <li><a href="#job-vs-other"><span class="concept-toc__num">04</span>Job and Other PRD Concepts</a></li>
  </ol>
</nav>

## Persona {#persona}

<p class="spec-ref">Specification: <a href="/reference/prd/metamodel/#persona">Persona</a></p>

A **Persona** is an archetype of a target user grounded in research or domain expertise. A persona is not a marketing profile. It is a behavioural model that tells the team what the user is trying to accomplish, what frustrates them today, and what context shapes their decisions.

A persona carries five attributes:

- **role** — a short label from the ubiquitous language: "Daily commuter rider", "Part-time driver", "Fleet operations manager".
- **goals** — outcomes, not features. "Get to work reliably within 30 minutes," not "Request a ride".
- **frustrations** — what blocks or degrades the persona's experience today.
- **context** — device, time pressure, technical literacy, frequency of use — the environment that shapes how the persona interacts.
- **weight** — how important this persona is to the product's success: `primary` (the product is built for them), `secondary` (the product serves them but is not optimized for them), or `excluded` (explicitly not served — documented to prevent scope creep).

The `excluded` weight is unusual but valuable. Writing down "we do not serve rural-only drivers" prevents a year of debate about features that would only matter to riders the product has deliberately declined to court.

**Example:**

```prd
persona "Daily commuter rider" {
  role "A working professional who commutes to the office 5 days a week"
  goals {
    "Get to work reliably within 30 minutes"
    "Know the fare before committing"
    "Avoid cash transactions"
  }
  frustrations {
    "Unpredictable wait times"
    "Surge pricing during peak hours"
    "No recourse when driver cancels"
  }
  context "Uses smartphone, rides during morning and evening rush, price-sensitive"
  weight primary
}
```

A PRD typically carries 2–5 named personas. More than that is usually a sign that the team is describing segments rather than archetypes, or that it is modelling the whole market rather than the product's actual target.

## Job {#job}

<p class="spec-ref">Specification: <a href="/reference/prd/metamodel/#job">Job</a></p>

A **Job** is a situation-triggered task a persona is trying to accomplish, stated independently of any solution. The distinction matters: people have been "trying to get financing quickly to seize a time-sensitive opportunity" for centuries. Only the solutions change. Jobs are stable — they survive product pivots and technology changes.

A job captures *why* a persona acts, rooted in a specific circumstance rather than in identity. The same rider has very different jobs when commuting at 8 AM, heading to the airport at 4 AM with luggage, or leaving a bar at midnight.

A job follows the canonical form:

```prd
When [situation], I want to [motivation], so I can [expected outcome].
```

A job carries four structured attributes:

- **statement** — the job in canonical form.
- **type** — `functional` (a practical task), `emotional` (how the persona wants to feel or avoid feeling), or `social` (how the persona wants to be perceived).
- **importance** — `critical` (the persona actively seeks a solution), `important` (the persona cares but tolerates imperfection), or `nice-to-have` (noticed but not acted upon).
- **satisfaction** — how well current solutions (competitors, workarounds, manual processes) serve this job: `unserved` (no solution exists), `underserved` (solutions exist but fall short), `adequately-served`, or `overserved` (current solutions exceed needs — opportunity to simplify or reduce cost).

The combination of **high importance + low satisfaction** identifies **underserved jobs** — the primary opportunities for the product to create value. Overserved jobs signal opportunities to simplify or offer a cheaper alternative.

**Example:**

```prd
job "Know total cost before committing to a ride" {
  persona "Daily commuter rider"
  statement "When I need a ride but have a limited budget,
             I want to know the exact fare before I commit,
             so I can decide whether to ride or take a cheaper alternative."
  type functional
  importance critical
  satisfaction underserved
}
```

The statement is anchored in a situation ("when I need a ride but have a limited budget") and a motivation ("know the exact fare before I commit"), not in a product action. A [Feature](/reference/prd/features-stories-journeys/#feature) later *addresses* this job — but the job would still exist if the product were never built.

Jobs are optional in the PRD. A product team may choose to work with personas and goals alone. But when jobs are present, they provide a stable demand-side architecture that survives product pivots and technology changes.

## Desired Outcome {#desired-outcome}

<p class="spec-ref">Specification: <a href="/reference/prd/metamodel/#desired-outcome">Desired Outcome</a></p>

A **Desired Outcome** is a measurable criterion — from the persona's perspective — for how well a job is getting done. Unlike [success metrics](/reference/prd/goals-and-hypotheses/#success-metric) (which measure business objectives), desired outcomes measure *customer satisfaction* with job execution. They are the persona's yardstick for whether a solution is worth hiring.

A desired outcome follows the canonical form:

```prd
[Direction] + [metric] + [object of control] + [contextual clarifier]
```

For example: *"Minimize the time it takes to know whether my financing request will be approved"*, or *"Minimize the likelihood of being surprised by hidden fees after committing to a ride"*.

A desired outcome carries:

- **statement** — the outcome in canonical form.
- **importance** — how much the persona cares: `high`, `medium`, `low`.
- **current-satisfaction** — how well current solutions deliver: `low` (big gap — opportunity), `medium` (adequate but improvable), or `high` (already well-served).

**High importance + low current-satisfaction** identifies an **underserved outcome** — the most promising target for product investment. This is the core of Outcome-Driven Innovation (Ulwick): prioritise features that address underserved outcomes on important jobs.

**Example:**

```prd
desired-outcomes {
  "Minimize the difference between estimated fare and actual fare" {
    importance high
    current-satisfaction low
  }
  "Minimize the likelihood of being surprised by surge pricing" {
    importance high
    current-satisfaction low
  }
}
```

Both outcomes measure the same job ("know total cost before committing") from the rider's perspective. They are the evaluation criteria a feature must move to be considered successful — and they become natural inputs to the [success metrics](/reference/prd/goals-and-hypotheses/#success-metric) the business tracks.

## Job and Other PRD Concepts {#job-vs-other}

<p class="spec-ref">Specification: <a href="/reference/prd/metamodel/#job-and-other-prd-concepts">Job and other PRD concepts</a></p>

Jobs complement — they do not replace — other PRD concepts. Each serves a different purpose:

| Concept | Lens | Answers |
|---|---|---|
| **Problem statement** | Pain | Why is the status quo unacceptable? |
| **Persona** | Actor | Who is trying to act, and what shapes their behavior? |
| **Job** | Demand | What is the persona trying to accomplish, in what situation? |
| **Goal** | Business outcome | What measurable result does the product pursue? |
| **Feature** | Supply | What capability does the product offer? |
| **User story** | Interaction | How does the persona use a specific feature? |

Jobs sit between personas and goals: a persona *has* jobs; the product *pursues* [goals](/reference/prd/goals-and-hypotheses/#goal) that address those jobs; [features](/reference/prd/features-stories-journeys/#feature) *address* jobs by delivering capabilities. Jobs are demand-side (what the customer wants); goals are supply-side (what the business measures). A well-formed PRD connects both sides: every goal should trace to one or more jobs, and every job should be addressable by one or more features.

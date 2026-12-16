# Domain Concept?

## Name

Use a term domain experts already say out loud.

Keep it concise, evocative, and free of tech jargon that does not belong to the model.

## Definition & Purpose

Explain what the concept is and why it matters from an outside perspective (user, customer, business).

State impacts, objectives, and constraints succinctly.

## Identity

Describe the identifier that must remain stable as the instance changes state.

Call out the uniqueness strategy (domain, surrogate, or composite key) and consistency rules.

## Key Attributes

List only the attributes that justify the concept's existence in the domain.

Prefer attributes tied to business rules (reservation date, room, customer) over incidental UI data.

## Behavior & Lifecycle

**How the concept instance gets created?**

Document how the instance is created, which commands mutate it, and when it is considered complete.

If no lifecycle exists, treat the concept as a value object instead.

## Scenarios & Examples

Walk through real domain scenarios that exercise the concept.

Call out triggers, events raised, and interactions with surrounding concepts.

## Invariants & Rules

List the constraints that must always hold true.

For example, a reservation cannot be confirmed if the resource is already booked during that time window.

## Relationships

Explain how this concept interacts with the rest of the model.

Note aggregations, dependencies, and whether other concepts own or reference it.

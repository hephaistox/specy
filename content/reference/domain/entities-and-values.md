---
title: "Entities, Aggregates, Values & State Machines"
description: "How entities carry identity and lifecycle, how aggregates enforce integrity, how value types stay immutable, and how state machines structure transitions."
---

**Entities, Aggregates, Value Types, and State Machines** are the structural core of the domain model. An entity is a thing with identity and a lifecycle. An aggregate is a consistency cluster with a root that controls access. A value type is an immutable, attribute-defined concept embedded inside entities. A state machine structures how an entity moves through its lifecycle one transition at a time. Together they give the model a shape that can carry behavior, invariants, and traceability back to requirements.

<nav class="concept-toc" aria-label="On this page">
  <p class="concept-toc__label">Table of Content</p>
  <ol class="concept-toc__list">
    <li><a href="#entity"><span class="concept-toc__num">01</span>Entity</a></li>
    <li><a href="#aggregate"><span class="concept-toc__num">02</span>Aggregate</a></li>
    <li><a href="#value-type"><span class="concept-toc__num">03</span>Value Type</a></li>
    <li><a href="#state-machine"><span class="concept-toc__num">04</span>State Machine</a></li>
  </ol>
</nav>

## Entity {#entity}

An **Entity** is a domain concept with a fixed identity and a lifecycle. The entity changes through time; its identity stays the same. Two entities are equal if and only if their identities are equal — attribute equality does not count.

An entity has five facets the modeler must define:

**1. Structure — fields.** An entity holds fields. Each field is typed as a primitive (String, Integer, Boolean, Float, Date, DateTime), a [value type](#value-type), or a reference to another entity. A value type used as a field is *embedded*: it is owned by the entity instance, has no independent identity, and shares no storage with other entities. The entity's **state** — often named with a past participle (e.g., `placed`, `delivered`) — is the complete set of field values at a given point in the lifecycle.

**2. Behavior — operations.** An entity owns [operations](/reference/domain/modules-and-interfaces/), named with verbs. Each operation takes the entity as its first explicit argument and returns the entity in its next state. Operations may emit events.

**3. State machines.** An entity may have one or more [state machines](#state-machine) that structure how operations drive transitions. When an entity has multiple state machines, they must govern *disjoint* aspects of the entity's state — they cannot overlap.

**4. Duplicate detection.** An entity declares a **duplicate detection predicate** over candidate fields, evaluated through its repository. This says what counts as "the same entity already exists" for the domain — an idea that is strictly stronger than identity equality.

**5. Repository.** Each entity derives a **repository** with core operations (`store`, `getById`, `remove`, `search`) plus `findByField` operations deduced from use cases. If the entity belongs to an aggregate, only the aggregate root has a repository.

**Naming:** Entity types are named with a noun.

**Example:**

```domain
entity Order {
  satisfies [REQ-ORD-002]

  fields {
    id: OrderId
    customer: CustomerId
    lines: LineItem[]       // LineItem is a value type, embedded
    total: Money            // value type, embedded
    placedAt: DateTime
  }

  operations {
    place(order, customer, lines) -> Order
    addLine(order, line) -> Order
    cancel(order, reason) -> Order
  }

  duplicateDetection {
    sameCustomerAndLines(customer, lines)
  }

  stateMachine placement { ... }
}
```

The `Order` entity holds embedded `LineItem` and `Money` value types, owns `place`/`addLine`/`cancel` operations, declares a duplicate-detection predicate, and carries a `placement` state machine for its lifecycle.

## Aggregate {#aggregate}

An **Aggregate** is a group of entities with a designated root that enforces the integrity of the whole. All state changes pass through the root; every operation on any member of the cluster evaluates the aggregate's invariants before committing. An aggregate *is* an entity — all entity rules apply, plus:

- **Root.** Exactly one entity in the cluster is the root. External code interacts only with the root.
- **Contained entities.** The cluster is 1..n entities, including the root. Non-root members have no repository — they are reached only through the root.
- **Aggregate-level invariants.** Invariants may span the whole cluster (e.g., "the sum of line-item quantities equals the declared total"). These are checked on every state mutation that reaches the root.

**Example:**

```domain
aggregate Booking {
  satisfies [REQ-BKG-001]

  root Booking
  contains BookingSlot
  contains BookingGuest

  invariant noOverlappingSlots scope: aggregate
  invariant guestCountWithinCapacity scope: aggregate
}
```

A `Booking` aggregate containing `BookingSlot` and `BookingGuest` children. A client cannot load or modify a `BookingSlot` directly — they must go through the `Booking` root, which enforces `noOverlappingSlots` and `guestCountWithinCapacity` before any change is persisted.

## Value Type {#value-type}

A **Value Type** is an immutable domain concept defined entirely by its attributes. Two values are equal if and only if all their attributes are equal. Values measure, quantify, or describe a domain thing. Values may be ordered; values compose — a value can contain other values.

Three rules define a value type:

**Immutability.** A value's state never changes after construction. An operation on a value *returns a new value* rather than mutating the current one.

**Transactional constructor.** Construction is all-or-nothing: the value exists if all its fields are valid, otherwise creation is impossible. All creation-time constraints are enforced in the constructor. Once a value exists, it is guaranteed to be well-formed.

**Embedded in entities.** A value type can be embedded in one or more entities as a field type. When embedded, the value instance is owned by the entity — it has no independent identity or lifecycle. The same value type definition may appear as a field in many different entities: an `Address` value type can be embedded in both a `Customer` entity and a `Warehouse` entity, with no shared storage or identity.

**Example:**

```domain
value Money {
  satisfies [REQ-FIN-001]

  fields {
    amount: Decimal
    currency: CurrencyCode
  }

  constructor {
    precondition amount >= 0
    precondition currency in supportedCurrencies
  }

  operations {
    plus(other: Money) -> Money    // returns a new Money
    times(factor: Decimal) -> Money
  }
}
```

`Money` is immutable. `Money.plus` returns a new `Money` value; the original is never modified. `Money` can be embedded as the `total` field of `Order`, the `price` field of `Product`, the `creditLimit` field of `Customer`, and so on — one definition, many hosts.

## State Machine {#state-machine}

A **State Machine** structures the lifecycle of an entity through an explicit set of states and transitions.

- **One start state, zero or more final states.** The start is where every instance begins; final states have no outgoing transitions.
- **State-scoped invariants.** Each state carries its own [invariants](/reference/domain/properties/) — conditions that must hold while the entity occupies that state. State-scoped invariants are *implicitly conjoined* with entity-level invariants: both must hold simultaneously while the entity is in that state.
- **Transitions connect states.** Each transition has preconditions (guards — what must be true to take the transition) and postconditions (what must be true once taken).
- **Entity operations trigger transitions.** The transition is the *effect* of the operation. An operation may participate in transitions from multiple source states and therefore raise different events depending on where the entity was when the operation was invoked.
- **Finite and enumerable.** The set of valid transitions from each state is finite and listable.

**Example:**

```domain
stateMachine Ride.lifecycle {
  belongs to: Ride
  satisfies [REQ-RIDE-020]

  start state requested
  state driverEnRoute
  state driverArrived
  state inTransit
  final state completed
  final state cancelled

  invariant (driverEnRoute)  hasAssignedDriver
  invariant (inTransit)      hasPickedUpRider
  invariant (completed)      hasFareComputed

  transition requested -> driverEnRoute
    triggered by Ride.assignDriver
    precondition driverAvailable

  transition driverEnRoute -> driverArrived
    triggered by Ride.markArrived

  transition driverArrived -> inTransit
    triggered by Ride.startTrip
    precondition riderPresent

  transition inTransit -> completed
    triggered by Ride.completeTrip
    postcondition fareWasComputed(state_before, state_after)

  transition * -> cancelled
    triggered by Ride.cancel
}
```

The `Ride` entity moves through `requested → driverEnRoute → driverArrived → inTransit → completed`, with `cancelled` reachable from any state. Each state has its own invariants (e.g., `driverEnRoute` requires an assigned driver). The `Ride.cancel` operation triggers different transitions depending on the source state and may therefore emit different events (`RideCancelledBeforePickup`, `RideCancelledDuringTrip`) based on where cancellation happened — that's the multi-source pattern the metamodel calls out.

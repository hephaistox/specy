---
title: "Struct"
description: "The .struct file format — a DSL for defining structural domain models in Specy."
layout: "reference-mindmap"
---

A **`.struct` file** is Specy's dedicated DSL for the structure of a domain model. It captures what entities, value type, enums, commands, query and events exist, what data they carry, and what constraints govern that data — all in a concise, human-readable format that stays close to the language domain experts use.

## Bounded Context {#bounded-context}

**Definition**
A Bounded Context is an operational definition of where a particular model is well-defined and applicable. It represents a linguistic and conceptual boundary where words, people, and models are consistent and used to solve specific domain problems. Typically, it corresponds to a subsystem or the work owned by a particular team.

**Explanation:**
Every `.struct` file begins with an optional `bounded-context` declaration that scopes all definitions in the file to a specific bounded context. This makes it explicit which part of the business the model belongs to and prevents naming collisions when multiple contexts share similar concepts.

**Syntax:**

```
Bounded Context "OrderManagement"
```

The domain name is a string literal — typically the PascalCase name of the bounded context. A file may contain at most one bounded context declaration, and it should appear before any definitions.

**Example with Uber:**
Uber Example: Ride Management and Payment are two distinct Bounded Contexts. In the Ride Management context, a "Ride" means the active physical journey involving routing, ETAs, and a driver. In the Payment context, a "Ride" is simply a billable line item or invoice reference. The term means something different depending on the boundary you are in.

## Entity {#entity}

**Definition**
An Entity is a domain concept that changes through time, with a fixed and unique identity to refer to it unambiguously as an individual during its whole lifetime.

**Explanation**
Entities are the core building blocks of your domain — they own mutable state, enforce business rules through constraints, and can serve as aggregate roots that coordinate related objects.

**Syntax:**

```
entity Name {
    fieldName : fieldType constraints...
    
    operationName(arguments) : return
    
    state machine {

    }
    
    relations {

    }
}

```

**Uber Example: The `Ride` Entity**
* **Attributes**: `rideId` (its fixed identifier), `pickupLocation`, `dropoffLocation`, `startTime`.
* **Operations**: `createRide(Driver)`, `startRide()`, `completeRide()`. These verbs trigger transitions between different states and are linked to Command.
* **Relations**: `Driver`, `Rider` (other entities)
* **State Machine**: The `Ride` transitions through expected states: `Accepted` -> `Started` -> `InProgress` -> `Completed`.
* **Linked Command / Query / Event**:
* *Command*: `StartRide`, `CompleteRide`
* *Event*: `RideStarted`, `RideCompleted`. Event are raised once the entity lands to a state.
* *Query*: `GetRideStatus`.
* **Policies and Invariants**: Constraints that must always be true. For instance, a rule might dictate that a `Ride` cannot be transitioned to `Started` if a `Rider` is not in the vincinity of the Driver.

```
entity Ride {
    Id: UUID unique required immutable
    pickupLocation: Location 
    dropoffLocation: Location 
    acceptedAt: DateTime
    startedAt: DateTime 
    completeTime: DateTime
    state: RideState
    price: Money
    
    create(Driver, Rider, Route): Ride
    start() {
       set startTime to now 
       ensure riderInDriverRadius(50m)
    }
    complete() {
        set completeTime to now
        ensure riderNearDropoffLocation
    }
     
    
    state machine {
        [*] --> Accepted: Accept
        Accepted --> Started: Start
        Started --> Completed: Complete
    }
    
    relations {
        Driver 1..1
        Vehicle 1..1 
        Rider 1..n: multiple riders in case of a shared ride
    }

}
```

**Key points**
- The `RideId` field is the identity — marked `required`, `unique`, and `immutable` to guarantee its invariance.
- A `Ride` has a relation to a `Driver`, expressing the one-to-one relationship.
- `price` references a value type (`Money`), keeping monetary logic encapsulated (a positive quantity of a specific currency).
- `startedAt` uses the `past` temporal constraint to ensure the timestamp is never in the future.


## Value Type

**Definition**: A Value Type describes a thing in the domain that is meaningful by itself; it is intangible, immutable, and measures, quantifies, or describes a thing as a conceptual whole. It has no identity; equality is derived purely from all its attributes being equal.

**Explanation**: 
A value type is **immutable** and has **no identity** — it is defined entirely by its attributes. Two values with the same attribute values are considered equal and interchangeable. Value types are ideal for domain primitives (like money, addresses, or measurements) that encapsulate formatting, validation, and comparison logic without the overhead of lifecycle tracking.

**Syntax:**

```
value Name {
    attributeName : attributeType constraints...
    ...
    operation()
    ...
}
```

* 
**Uber Example**: 
`GeoLocation` (composed of a latitude and longitude degree) or `Money` (composed of an amount and a currency, like "10 Euros"). If two drop-off `GeoLocation` values have the exact same coordinates, they are considered equal regardless of when they were created. Since they are immutable, if a rider updates their destination, the system doesn't change the existing location; it replaces it with a completely new `GeoLocation` value.



## Command



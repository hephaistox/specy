---
title: "Struct Files"
description: "The .struct file format — a DSL for defining structural domain models in Specy."
layout: "reference-concept-struct"
---

A **`.struct` file** is Specy's dedicated DSL for expressing the structural side of a domain model. It captures what entities, value objects, enums, commands, and events exist, what data they carry, and what constraints govern that data — all in a concise, human-readable format that stays close to the language domain experts use.

## Domain Declaration {#domain}

**Explanation:**
Every `.struct` file begins with an optional `domain` declaration that scopes all definitions in the file to a specific bounded context. This makes it explicit which part of the business the model belongs to and prevents naming collisions when multiple contexts share similar concepts.

**Syntax:**

```
domain "OrderManagement"
```

The domain name is a string literal — typically the PascalCase name of the bounded context. A file may contain at most one domain declaration, and it should appear before any definitions.

**Example:**

```
domain "OrderManagement"

entity Order {
    orderId : uuid required
    status  : OrderStatus
}
```

Here, `Order` and every other definition in the file belong to the `OrderManagement` context.

## Entity {#entity}

**Explanation:**
An entity represents a domain object with a **unique identity** that persists throughout its lifecycle, regardless of how its attributes change. Entities are the core building blocks of your domain — they own mutable state, enforce business rules through constraints, and can serve as aggregate roots that coordinate related objects.

**Syntax:**

```
entity TypeName {
    fieldName : fieldType constraints...
}
```

**Example:**

```
entity Order {
    orderId    : uuid required unique immutable
    customerId : uuid required
    status     : OrderStatus
    items      : list<OrderItem> required
    total      : Money required
    placedAt   : datetime required past
    notes      : string optional maxLength(500)
}
```

Key points:

- The `orderId` field is the identity — marked `required`, `unique`, and `immutable` to guarantee stability.
- `items` references another type (`OrderItem`) as a collection, expressing the one-to-many composition.
- `total` references a value object (`Money`), keeping monetary logic encapsulated.
- `placedAt` uses the `past` temporal constraint to ensure the timestamp is never in the future.

## Value Object {#value}

**Explanation:**
A value object is **immutable** and has **no identity** — it is defined entirely by its attributes. Two value objects with the same field values are considered equal and interchangeable. Value objects are ideal for domain primitives (like money, addresses, or measurements) that encapsulate formatting, validation, and comparison logic without the overhead of lifecycle tracking.

**Syntax:**

```
value TypeName {
    fieldName : fieldType constraints...
}
```

**Example:**

```
value Money {
    amount   : decimal required min(0)
    currency : string required minLength(3) maxLength(3)
}

value Address {
    street  : string required maxLength(200)
    city    : string required
    zipCode : string required pattern("[0-9]{5}")
    country : string required minLength(2) maxLength(2)
}
```

Key points:

- `Money` constrains `amount` to non-negative values and `currency` to exactly 3 characters (ISO 4217).
- `Address` uses `pattern` to validate the zip code format.
- Neither type has an identity field — equality is determined by comparing all attributes.

## Enum {#enum}

**Explanation:**
An enum defines a **closed set of named values** representing fixed domain categories. Unlike entities or value objects, enums contain no fields — just a list of `camelCase` identifiers. They are used for statuses, types, priorities, and any domain concept where the set of possibilities is known and finite.

**Syntax:**

```
enum TypeName {
    value1
    value2
    value3
}
```

**Example:**

```
enum OrderStatus {
    pending
    confirmed
    shipped
    delivered
    cancelled
}

enum PaymentMethod {
    creditCard
    bankTransfer
    digitalWallet
}
```

Key points:

- Values use `camelCase` — `creditCard`, not `CreditCard` or `CREDIT_CARD`.
- Enum values are bare identifiers with no associated data; if a concept needs fields, use a value object or entity instead.

## Command {#command}

**Explanation:**
A command represents an **intent to change state** in the domain. It carries the data payload needed to execute a specific action. Commands follow a **verb-noun naming convention** (e.g., `PlaceOrder`, `CancelOrder`) and are named in the imperative mood because they express what the caller *wants* to happen — not what has already happened.

**Syntax:**

```
command TypeName {
    fieldName : fieldType constraints...
}
```

**Example:**

```
command CancelOrder {
    orderId : uuid required
    reason  : string required maxLength(1000)
}

command PlaceOrder {
    customerId : uuid required
    items      : list<OrderItem> required
    shipping   : Address required
}
```

Key points:

- `CancelOrder` carries just the order identifier and a reason — the minimum data needed to execute the cancellation.
- `PlaceOrder` references both a collection (`list<OrderItem>`) and a value object (`Address`), composing existing types.
- Commands do not include response data; the outcome is expressed as an event.

## Event {#event}

**Explanation:**
An event is a **past-tense record** of something that happened in the domain. Events are immutable facts — once raised, they cannot be changed. They signal state transitions to other parts of the system and are named using past-tense convention (e.g., `OrderPlaced`, `OrderCancelled`) because they describe what *did* happen.

**Syntax:**

```
event TypeName {
    fieldName : fieldType constraints...
}
```

**Example:**

```
event OrderCancelled {
    orderId     : uuid required
    cancelledAt : datetime required
    reason      : string required
}

event OrderPlaced {
    orderId    : uuid required
    customerId : uuid required
    total      : Money required
    placedAt   : datetime required
}
```

Key points:

- `OrderCancelled` captures the fact that a cancellation occurred, along with when and why.
- Events carry enough data for consumers to react without querying back to the source.
- Events complement commands: a `CancelOrder` command, when successful, produces an `OrderCancelled` event.

## Fields & Types {#fields}

**Explanation:**
Every entity, value object, command, and event is composed of **field declarations**. A field has a name, a type, and zero or more constraints. The type system is intentionally small — it covers the primitives most domain models need, collection wrappers for one-to-many relationships, and references to other user-defined types.

**Field syntax:**

```
fieldName : fieldType constraints...
```

**Primitive types:**

| Type | Description |
|------|-------------|
| `string` | Text values |
| `int` | Whole numbers |
| `decimal` | Decimal numbers (monetary, precision) |
| `boolean` | True / false |
| `date` | Calendar date (no time component) |
| `datetime` | Date with time |
| `uuid` | Universally unique identifier |

**Collection types:**

- `list<T>` — ordered collection (e.g., `list<OrderItem>`)
- `set<T>` — unordered, unique collection (e.g., `set<Tag>`)

**Type references:**
Any `PascalCase` name that is not a primitive or collection is treated as a reference to another definition in the model — an entity, value object, or enum.

**Example:**

```
entity Customer {
    id        : uuid required unique immutable
    name      : string required maxLength(100)
    email     : string required unique pattern("[^@]+@[^@]+")
    age       : int optional min(0) max(150)
    balance   : Money
    tags      : set<Tag>
    orders    : list<Order>
    active    : boolean default(true)
    createdAt : datetime required immutable past
}
```

## Constraints {#constraints}

**Explanation:**
Constraints are **declarative validation rules** appended directly to field declarations. They express domain invariants at the schema level — what must always be true about a field's value. Constraints are grouped into categories:

**Presence:**

- `required` — the field must have a value; null is not allowed.
- `optional` — the field may be absent (this is the default if no presence constraint is specified).

**Uniqueness & Mutability:**

- `unique` — no two instances may share the same value for this field.
- `immutable` — once set, the value cannot be changed.

**Numeric bounds:**

- `min(n)` — value must be greater than or equal to `n`.
- `max(n)` — value must be less than or equal to `n`.
- `range(low, high)` — shorthand for `min(low) max(high)`.

**String length:**

- `minLength(n)` — string must be at least `n` characters.
- `maxLength(n)` — string must be at most `n` characters.

**Pattern:**

- `pattern("regex")` — value must match the given regular expression.

**Temporal:**

- `past` — date/datetime must be in the past.
- `future` — date/datetime must be in the future.
- `pastOrPresent` — date/datetime must be now or earlier.
- `futureOrPresent` — date/datetime must be now or later.

**Default value:**

- `default(value)` — provides a fallback when no value is explicitly set. Accepts strings, numbers, `true`, or `false`.

**Example:**

```
entity Product {
    sku         : string required unique minLength(4) maxLength(20)
    name        : string required maxLength(200)
    price       : decimal required min(0)
    weight      : decimal optional range(0, 10000)
    releaseDate : date futureOrPresent
    active      : boolean default(true)
}
```

Here, `sku` combines four constraints — it must be present, globally unique, and between 4 and 20 characters. The `price` must be non-negative, `weight` accepts values in a specific range, and `releaseDate` ensures products are not back-dated.

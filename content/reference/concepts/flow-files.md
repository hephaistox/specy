---
title: "Flow Files"
description: "The .flow file format — a DSL for defining behavioral domain models in Specy."
layout: "reference-concept-flow"
---

A **`.flow` file** is Specy's DSL for expressing the behavioral side of a domain model. While `.struct` files define *what* exists, `.flow` files define *what happens* — how commands trigger interactions, how state mutates, what policies guard execution, and what invariants must always hold. It is the bridge between structural definitions and living domain logic.

## Domain & Uses {#domain}

**Explanation:**
Every `.flow` file starts with two declarations: `domain` scopes the file to a bounded context (just like in `.struct`), and `uses` links to the structural model that defines the types referenced throughout the flow. Together they establish what context you are in and what vocabulary is available.

**Syntax:**

```
domain "ContextName"
uses "context.struct"
```

**Example:**

```
domain "Orders"
uses "orders.struct"
```

All interactions, policies, and invariants in the file now operate on the entities, commands, events, and value objects defined in `orders.struct`. The `uses` declaration also enables cross-context references when combined with `triggers Context.Command`.

## Interaction {#interaction}

**Explanation:**
An interaction is the core behavioral unit of a `.flow` file. It describes **what happens when** a command is received or an event occurs. Each interaction has a human-readable label (a string literal) and an `on` clause that binds it to a trigger type defined in the `.struct` file.

There are two trigger modes:

- **Intentional** (command-triggered) — a 1:1 mapping where a command starts a single interaction.
- **Reactive** (event-triggered) — a 1:N mapping where an event can trigger multiple independent interactions.

**Syntax:**

```
interaction "Human-readable label" {
  on CommandOrEventName

  // clauses: resolves, creates, fails, sets, emits, then,
  // foreach, delegates, triggers notification, triggers Context.Command
}
```

**Example — intentional (command-triggered):**

```
interaction "Place a new order" {
  on PlaceOrder

  resolves Customer from PlaceOrder.customerId
  creates Order

  fails "Customer not found or inactive" when {
    Customer.status != active
  }

  sets Order.status to draft
  sets Order.placedAt to now()
  sets Order.totalAmount to sum(Order.lines.lineTotal)

  emits OrderPlaced
}
```

**Example — reactive (event-triggered):**

```
interaction "Handle order cancellation side effects" {
  on OrderCancelled

  resolves Order from OrderCancelled.orderId

  foreach Order.lines as line {
    sets line.product.stockQuantity to line.product.stockQuantity + line.quantity
      :: "Restore stock for each cancelled line"
  }

  triggers notification "Notify customer that order is cancelled"

  emits OrderStockRestored
}
```

The label `"Place a new order"` is not just documentation — policies reference it by name to attach preconditions.

## Resolves & Creates {#resolves}

**Explanation:**
Before an interaction can mutate state, it needs to **resolve** the entities it operates on. The `resolves` clause fetches existing entities; the `creates` clause introduces new ones. Resolution has three patterns that express how an entity is located in the domain.

**Direct resolution** — looks up an entity by a field from the triggering command:

```
resolves Order from CancelOrder.orderId
```

**Indirect forward resolution** — looks up an entity using a field from an already-resolved entity:

```
resolves Payment via Payment.order from Order
```

Here, `Payment.order` is a reference field on Payment pointing to Order. The system navigates from the resolved `Order` back to the `Payment` that references it.

**Resolution via repository** — uses a named repository operation:

```
resolves Order via OrderRepository.findById from PlaceOrder.orderId
```

**Creates** — introduces a new entity instance:

```
creates Order
creates Payment
```

**Example combining multiple patterns:**

```
interaction "Confirm an order after payment" {
  on ConfirmOrder

  resolves Order from ConfirmOrder.orderId
  resolves Payment via Payment.order from Order

  fails "Payment not yet captured" when {
    Payment.status != captured
  }

  sets Order.status to confirmed
  sets Order.confirmedAt to now()

  emits OrderConfirmed
}
```

The interaction first resolves `Order` directly from the command, then resolves `Payment` indirectly through the reverse relationship `Payment.order`.

## Policy {#policy}

**Explanation:**
A policy is a **precondition** that must hold true *before* one or more interactions can execute. It acts as a cross-cutting guard — a single policy can protect multiple interactions. Policies use the `on`/`must`/`message` structure: `on` lists the interactions it guards (by their string labels), `must` defines the boolean condition that must be satisfied, and `message` provides the business explanation when the condition fails.

**Syntax:**

```
policy TypeName {
  on "interaction label", "another interaction label"
  must {
    expression
  }
  message "Human-readable explanation of the violation"
}
```

**Example:**

```
policy MaxOrderAmount {
  on "Place a new order", "Confirm an order after payment"
  must {
    Order.totalAmount.amount <= 10000
  }
  message "Orders above 10000 require manual approval before confirmation"
}

policy ActiveCustomerRequired {
  on "Place a new order"
  must {
    Customer.status != suspended and Customer.status != closed
  }
  message "Suspended or closed customers cannot place new orders"
}

policy MaxOrderLines {
  on "Place a new order"
  must {
    count(Order.lines) <= 20
  }
  message "Orders with more than 20 lines require manual review"
}
```

Key points:

- The `on` clause takes one or more **string literals** matching interaction labels — this is what distinguishes a policy from an invariant.
- The condition in `must` is expressed positively: what *must* be true, not what would cause failure.
- A policy can guard multiple interactions at once (e.g., `MaxOrderAmount` guards both placing and confirming).

## Invariant {#invariant}

**Explanation:**
An invariant is a property that must **always be true** after any successful mutation of a given entity. While policies guard *before* execution, invariants verify *after*. They target an entity type (not interaction labels), ensuring structural consistency regardless of which interaction caused the change.

**Syntax:**

```
invariant TypeName {
  on EntityTypeName
  must {
    expression
  }
  message "Human-readable explanation of the violation"
}
```

**Example:**

```
invariant OrderMustHaveLines {
  on Order
  must {
    isNotEmpty(Order.lines)
  }
  message "An order must contain at least one line"
}

invariant OrderTotalMustBePositive {
  on Order
  must {
    Order.totalAmount.amount >= 0
  }
  message "Order total amount must not be negative"
}

invariant PaymentAmountMustMatchOrder {
  on Payment
  must {
    Payment.amount.amount = Payment.order.totalAmount.amount
  }
  message "Payment amount must equal the order total"
}
```

Key points:

- The `on` clause takes a **type name** (an entity), not a string literal — this is the symmetry with policy, which takes interaction labels.
- Invariants are checked after every mutation of the target entity, regardless of which interaction triggered it.
- The expression can traverse dot-paths across entity relationships (e.g., `Payment.order.totalAmount`).

## Service & Repository {#service}

**Explanation:**
Services and repositories are the infrastructure-facing constructs of the `.flow` grammar. A **service** encapsulates stateless domain logic as named operations that interactions can `delegates` to. A **repository** defines the data access contract for an entity, providing operations that the `resolves ... via` clause can reference.

**Service syntax:**

```
service TypeName {
  operation operationName {
    accepts paramName : paramType
    returns resultName : resultType
    // optional: fails, then, sets, emits
  }
}
```

**Repository syntax:**

```
repository TypeName {
  for EntityName
  operation operationName {
    accepts paramName : paramType
    returns resultName : resultType
  }
}
```

**Example:**

```
service PricingCalculator {
  operation computeTotal {
    accepts lines : list<OrderLine>
    returns total : Money
  }
}

repository OrderRepository {
  for Order
  operation findById {
    accepts orderId : uuid
    returns order : Order
  }
  operation findByCustomer {
    accepts customerId : uuid
    returns orders : list<Order>
  }
}
```

Interactions reference these through `delegates` and `resolves ... via`:

```
interaction "Place a new order" {
  on PlaceOrder
  resolves Order via OrderRepository.findById from PlaceOrder.orderId
  delegates PricingCalculator.computeTotal
  // ...
}
```

## Clauses & Effects {#clauses}

**Explanation:**
Inside an interaction, **clauses** describe what happens step by step. Each clause is a declarative statement — not imperative code — that expresses a domain-meaningful action.

**`sets`** — mutates a field on a resolved or created entity:

```
sets Order.status to confirmed
sets Order.confirmedAt to now()
sets Order.totalAmount to sum(Order.lines.lineTotal)
```

**`emits`** — declares that an event is produced when the interaction succeeds:

```
emits OrderPlaced
emits OrderConfirmed
```

**`fails`** — declares a guard condition that aborts the interaction:

```
fails "Order cannot be cancelled" when {
  Order.status not in {draft, confirmed}
}
```

**`then`** — a narrative clause for logic that cannot yet be expressed structurally:

```
then "Allow retry with a different payment method"
```

**`foreach`** — iterates over a collection with per-item clauses:

```
foreach Order.lines as line {
  sets line.product.stockQuantity to line.product.stockQuantity + line.quantity
    :: "Restore stock for each cancelled line"
}
```

**`triggers notification`** — an out-of-domain side effect (email, SMS, webhook):

```
triggers notification "Notify customer that order is confirmed"
```

**`triggers Context.Command`** — inter-bounded-context communication:

```
triggers Shipping.PrepareShipment
  :: "Shipment preparation starts automatically after confirmation"
```

**`::` (justification)** — attaches a business reason to any clause. Does not change semantics — it carries the *why*:

```
sets line.product.stockQuantity to line.product.stockQuantity + line.quantity
  :: "Restore stock for each cancelled line"
```

## Expressions {#expressions}

**Explanation:**
Expressions appear inside `must` blocks (policies and invariants), `fails ... when` guards, and `sets ... to` value assignments. The expression grammar supports boolean logic, comparisons, arithmetic, dot-path field references, and a small set of built-in functions.

**Boolean operators:**

- `and`, `or`, `not` — standard logical connectives.

**Comparison operators:**

- `=`, `!=`, `>`, `<`, `>=`, `<=`

**Arithmetic operators:**

- `+`, `-`, `*`, `/`

**Existence checks:**

- `Order.shippingAddress is defined`
- `Order.shippingAddress is not defined`

**Set membership:**

- `Order.status in {draft, confirmed}`
- `Order.status not in {shipped, delivered}`

**Dot-path references** — traverse entity relationships and fields:

- `Order.totalAmount.amount` — navigates from Order to its Money value object to the decimal amount.
- `Payment.order.status` — follows a reference from Payment to Order and reads its status.

**Built-in functions:**

| Function | Description |
|----------|-------------|
| `count(collection)` | Number of items in a collection |
| `sum(collection.field)` | Sum of a numeric field across a collection |
| `size(collection)` | Alias for count |
| `isEmpty(collection)` | True if collection has no items |
| `isNotEmpty(collection)` | True if collection has at least one item |
| `now()` | Current datetime |
| `today()` | Current date (no time component) |

**Example combining multiple expression features:**

```
policy DeliveryOnTime {
  on "Ship a confirmed order", "Deliver a shipped order"
  must {
    Order.estimatedDelivery > today()
  }
  message "Orders past their estimated delivery date require attention"
}

invariant OrderLineTotal {
  on OrderLine
  must {
    OrderLine.lineTotal.amount = OrderLine.unitPrice.amount * OrderLine.quantity
  }
  message "Line total must equal unit price multiplied by quantity"
}
```

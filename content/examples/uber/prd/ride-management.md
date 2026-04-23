---
title: "Ride Management — Product Requirements"
description: "Product requirements for the Ride Management bounded context of RideNow — the ride lifecycle from request through matching, dispatch, tracking, completion, cancellation, and safety."
layout: "single"
type: "examples"
---

**Ride Management** is the heart of RideNow — the context where a rider's intention to go somewhere becomes a real trip with a real driver. It orchestrates the full ride lifecycle from request to completion, coordinates with four other contexts (Rider, Driver, Geolocation &amp; Routing, Payment), and handles the three cancellation paths (rider-initiated, driver-initiated, system-initiated) that each have different fee and penalty semantics. The ubiquitous language — *Ride*, *RideRequest*, *RideOffer*, *SafetyReport*, *cancellation fee* — is shared across the [system requirements](/examples/uber/sysreq/ride-management/) and the [domain model](/examples/uber/domain/ride-management/).

<nav class="concept-toc" aria-label="On this page">
  <p class="concept-toc__label">Sections</p>
  <ol class="concept-toc__list">
    <li><a href="#product"><span class="concept-toc__num">01</span>Product statement</a></li>
    <li><a href="#problem"><span class="concept-toc__num">02</span>Problem statement (SCQ)</a></li>
    <li><a href="#personas"><span class="concept-toc__num">03</span>Personas &amp; jobs</a></li>
    <li><a href="#features"><span class="concept-toc__num">04</span>Features, stories &amp; acceptance criteria</a></li>
    <li><a href="#goals"><span class="concept-toc__num">05</span>Goals &amp; success metrics</a></li>
    <li><a href="#constraints"><span class="concept-toc__num">06</span>Constraints</a></li>
  </ol>
</nav>

## Product statement {#product}

**Vision.** A rider opens the app, taps a pickup and a dropoff, and in seconds a real driver is coming. If the ride falls through — driver unresponsive, no driver available, or the rider changes their mind — the platform's handling is predictable, transparent, and fair to both sides. Every ride is tracked; safety is surfaceable; every cancellation is classified.

**Scope.** Ride request, fare estimate surfacing, driver matching, offer/accept/reject, dispatch, pickup, in-progress tracking, completion, cancellation (all three kinds), safety reporting, emergency button, trip sharing.

**Non-goals.** Driver or rider identity management, fare computation (Payment), geolocation or routing (Geolocation &amp; Routing), driver payouts (Payment).

## Problem statement (SCQ) {#problem}

- **Situation.** Riders need transport now or scheduled; drivers want efficient matches; both sides expect the platform to do the work. The market is latency-sensitive — a 30-second matching delay costs rides.
- **Complication.** Matching is probabilistic (drivers decline, go offline, no-show); cancellations cut both ways (rider changes mind, driver cancels for better fare elsewhere, system exhausts candidates); safety incidents during ride are rare but high-stakes. Fees and penalties must be transparent but not predatory; abusive drivers must be penalized without harming good actors caught in edge cases.
- **Question.** How do we deliver a ride in seconds, absorb the full range of lifecycle exceptions (no driver available, driver no-show, rider no-show, mid-ride safety event), and apply fair fees and penalties that riders and drivers trust — while exposing the machinery cleanly to Payment and Driver Management?

## Personas &amp; jobs {#personas}

- **Rider.** The initiator of the transaction. Jobs: *"see the price and ETA before I commit", "find a driver in seconds", "know what my driver looks like", "cancel for free if I can", "feel safe during the ride", "share my trip with someone"*.
- **Driver.** The supplier. Jobs: *"get ride offers near me", "know the rider and destination before I accept", "avoid no-show riders", "cancel without being penalized for good reasons", "trigger emergency help"*.
- **Safety Ops.** Responds to emergency and post-ride safety events. Job: *"receive emergency signals in real time with full ride context"*.

## Features, stories &amp; acceptance criteria {#features}

### Feature: request a ride

*Problem addressed:* the rider wants transport, now, with price and ETA visible before commitment.

- **Story — Request a ride.** "As a rider, I want to enter a pickup and dropoff and see the ETA, driver estimate, and fare before confirming."
  - **AC:** When I submit a request with pickup and dropoff, the system creates a ride in `requested` status and initiates driver matching. *(`REQ-RIDE-001`)*
  - **AC:** The system rejects ride requests from riders who are not in `active` status. *(`REQ-RIDE-002`)*
  - **AC:** The system computes a fare estimate (via Payment) and displays it to me before I confirm. *(`REQ-RIDE-003`)*
- **Story — Schedule a ride.** "As a rider, I want to book a ride 30 minutes from now so I'm not stranded."
  - **AC:** Where scheduled rides are enabled, a future-time request creates a scheduled ride; matching starts 15 minutes before pickup. *(`REQ-RIDE-008`)*

### Feature: driver matching

*Problem addressed:* the platform's core competitive advantage is matching speed.

- **Story — Find the closest eligible driver.** *(platform-driven)*
  - **AC:** When a ride is in `requested` status, the system queries Geolocation for nearby available drivers and offers the ride to the closest. *(`REQ-RIDE-004`)*
  - **AC:** If a driver does not respond in 15 seconds, the offer is retracted and rolled to the next closest driver. *(`REQ-RIDE-005`)*
- **Story — No driver available.** "As a rider, I want to be told clearly when no one is coming, not left hanging."
  - **AC:** When all eligible drivers have been exhausted, the ride is cancelled with reason `no-driver-available` and I am notified. *(`REQ-RIDE-006`)*
- **Story — Driver accepts.** "As a rider, I want to see my driver's name, photo, vehicle, and plate as soon as they accept."
  - **AC:** When a driver accepts, the ride transitions to `driver-assigned`, I get driver and vehicle details, and a `RideAccepted` event is published. *(`REQ-RIDE-007`)*

### Feature: pickup to completion

*Problem addressed:* the ride itself — from arrival through drop-off — must be tracked and transparent.

- **Story — Driver arrival.** *(platform-driven)*
  - **AC:** When the driver signals arrival, the ride transitions to `driver-arrived` and I am notified. *(`REQ-RIDE-010`)*
- **Story — Rider no-show.** *(driver protection)*
  - **AC:** If I don't board within 5 minutes of driver-arrived, the ride is cancelled with reason `rider-no-show`, I am charged a cancellation fee, and the driver is freed. *(`REQ-RIDE-011`)*
- **Story — Start, track, complete.** "As a rider, I want to see the driver's position on the map during the trip."
  - **AC:** When the driver starts the ride, status becomes `in-progress`; location updates stream from Geolocation. *(`REQ-RIDE-012`, `REQ-RIDE-013`)*
  - **AC:** When the driver ends the ride, status becomes `completed`, final fare is computed via Payment, and payment capture is initiated automatically. *(`REQ-RIDE-014`, `REQ-RIDE-015`, `REQ-RIDE-016`)*

### Feature: cancellations with fair fees and penalties

*Problem addressed:* three cancellation paths each need different treatment; opaque cancellation policy erodes trust in both directions.

- **Story — Cancel before a driver is assigned (free).** "As a rider, I want to cancel for free while no one is committed."
  - **AC:** While the ride is in `requested`, a rider cancellation is free and publishes `RideCancelledByRider`. *(`REQ-RIDE-020`)*
- **Story — Cancel after a driver is assigned (fee).**
  - **AC:** While the ride is in `driver-assigned` or `driver-arrived`, a rider cancellation charges a cancellation fee, frees the driver, and publishes `RideCancelledByRider`. *(`REQ-RIDE-021`)*
- **Story — Driver cancels.** *(driver-driven — excessive driver cancellation is a quality problem)*
  - **AC:** A driver cancellation in `driver-assigned` frees the rider without charge, increments the driver's cancellation count, and re-matches. *(`REQ-RIDE-022`)*
  - **AC:** A driver who has cancelled more than 3 rides in 24h is temporarily suspended for 30 minutes on the next cancellation. *(`REQ-RIDE-023`)*
- **Story — Driver no-show.** *(rider protection)*
  - **AC:** If an en-route driver doesn't arrive within ETA + 5 minutes, the ride is cancelled, rematched for the rider, and the driver's no-show count increments. *(`REQ-RIDE-024`)*
  - **AC:** The rider is notified and shown an updated ETA when a new driver is found. *(`REQ-RIDE-025`)*
  - **AC:** More than 2 no-shows in 24h results in a 1-hour suspension. *(`REQ-RIDE-026`)*
  - **AC:** A `DriverNoShowRecorded` event is published so Driver Management can factor it into reliability. *(`REQ-RIDE-027`)*

### Feature: safety during and after the ride

*Problem addressed:* incidents are rare but high-stakes; the platform must make the right thing easy and fast.

- **Story — Emergency button.** "As a rider or driver, I want a single tap that signals help and shares my location."
  - **AC:** When the emergency button is pressed during a ride, the system records the event, shares real-time location with emergency services, and notifies the safety team. *(`REQ-RIDE-030`)*
- **Story — Trip sharing with a contact.** "As a rider, I want a friend to see where I am in real time."
  - **AC:** When I activate trip sharing, a real-time link is sent to my designated emergency contacts. *(`REQ-RIDE-031`)*
- **Story — Unusual-stop detection.** *(platform-driven — anomaly surface)*
  - **AC:** If the vehicle stops for more than 5 minutes off-route during an in-progress ride, a safety check notification is sent to the rider. *(`REQ-RIDE-032`)*
- **Story — Post-ride safety report.** "As a rider or driver, I want to report something that happened after the ride ends, not only during it."
  - **AC:** When I file a safety report post-ride, the system records it, flags the ride, and escalates to the safety team. *(`REQ-RIDE-033`)*

## Goals &amp; success metrics {#goals}

- **Time from ride request to driver assignment ≤ 60 seconds at p95.** Longer degrades rider NPS sharply.
- **Cancellation rate after driver assignment ≤ 8%.** Rider-initiated + driver-initiated combined. Above this the matching is producing bad pairings.
- **Driver no-show rate ≤ 1.5%.** Above this, the suspension thresholds need tightening.
- **Emergency event response — safety team notified within 30 seconds of the button press.** Non-negotiable.

## Constraints {#constraints}

- **Regulatory.** Emergency-event data sharing complies with local emergency-services data-sharing rules; no generic global rule works.
- **Cross-context.** Ride Management does not own fare computation, geolocation, or driver identity — it delegates to Payment, Geolocation &amp; Routing, and Driver Management respectively, through explicit context-map patterns (see domain model).
- **Data retention.** Ride records are retained for 7 years (accident investigation, tax); safety reports indefinitely pending resolution then 10 years.

---

**Traceability.** Every feature above references one or more `REQ-RIDE-…` identifiers formalized in the [System Requirements page](/examples/uber/sysreq/ride-management/). Those requirements become commands, events, state-machine transitions, and invariants in the [Domain Model page](/examples/uber/domain/ride-management/). The same nouns — `Ride`, `RideOffer`, `cancellation fee`, `SafetyReport` — appear at all three layers.

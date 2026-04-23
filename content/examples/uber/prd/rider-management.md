---
title: "Rider Management — Product Requirements"
description: "Product requirements for the Rider Management bounded context of RideNow — personas, jobs, features, stories, goals, constraints, and the traceability forward into System Requirements."
layout: "single"
type: "examples"
---

**Rider Management** is the rider-facing side of RideNow's identity surface. It answers *"who is the person asking for a ride, and are they in good standing to ride?"* The product spans from first-time signup through the lifetime of a rider's relationship with the platform — verifying their identity, holding their profile and saved addresses, connecting them to the Payment context for method validation, and protecting drivers from chronically abusive riders through a staged warning/ban workflow with a due-process appeal. The ubiquitous language shared with the [system requirements](/examples/uber/sysreq/rider-management/) and the [domain model](/examples/uber/domain/rider-management/) is kept narrow and specific: *Rider*, *VerificationCode*, *PaymentMethodRef*, *Rating*, *Appeal*.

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

**Vision.** Rider Management is the trusted front door of RideNow — a frictionless, safe, and fair entry point for every rider. A person who has a phone and a payment method should be able to request their first ride within minutes of opening the app, and every rider who stays on the platform should do so under clear, predictable rules that protect both them and the drivers they ride with.

**Scope.** Registration, phone verification, profile and saved addresses, payment-method association (through Payment), rating reception, bans, and ban appeals. Does **not** include: ride requesting (which lives in Ride Management), payment method storage (which lives in Payment), or driver-side identity.

**Non-goals.** Social graph features, messaging between riders, loyalty programs beyond what Payment handles through promotional credits.

## Problem statement (SCQ) {#problem}

- **Situation.** People who want to ride with RideNow need to be known to the platform before they can ride, and drivers need assurance that the person getting in the car is a real, identifiable human who is in good standing.
- **Complication.** A rigid verification flow creates signup abandonment. A lax one creates fraud, safety incidents, and driver churn. Chronically abusive riders harm driver retention but indiscriminate bans produce complaints and churn on the rider side.
- **Question.** How do we get a person from *"downloaded the app"* to *"ready to request a ride"* in under three minutes, while giving drivers the assurance that abusive riders will be removed — with a due-process appeal path that protects the platform from arbitrary bans?

## Personas &amp; jobs {#personas}

- **Rider.** The person requesting rides. Jobs: *"sign up fast", "add a payment method once and forget it", "save my home and work addresses", "dispute a ban I believe is unfair"*.
- **Driver** (indirect persona). A rider in this context is what a driver encounters at pickup. Their indirect job is *"know the rider I'm picking up is real and accountable"* — the warning/ban system is built for this job even though drivers never see this context directly.
- **Safety / Trust Ops.** Reviews ban appeals. Job: *"decide within 48 hours whether a ban stands, with enough rider context to make a fair call"*.

## Features, stories &amp; acceptance criteria {#features}

### Feature: frictionless signup and verification

*Problem addressed:* the *Situation* + *Complication* above — every extra verification step costs riders.

- **Story — Sign up with a phone number.** "As a new rider, I want to sign up with just my phone number, so I can complete signup in under a minute."
  - **AC:** Given a valid phone number, when I submit it, the system creates a rider profile in `unverified` status and sends me a verification code via SMS. *(formalized in `REQ-RDR-001`)*
- **Story — Verify my phone.** "As a new rider, I want to enter the verification code and be immediately active."
  - **AC:** Given a valid code, my rider profile transitions to `active`. *(`REQ-RDR-002`)*
  - **AC:** Given three incorrect codes in a row, further verification is locked for 15 minutes. *(`REQ-RDR-003`)*

### Feature: payment method setup before first ride

*Problem addressed:* a rider with no payment method is not ready to ride, but we should not turn signup into a payment flow.

- **Story — Add a payment method.** "As a rider, I want to add a payment method after signup and have it validated so I know I'm ready to ride."
  - **AC:** When I add a payment method, the system validates it with the Payment context before associating it with my profile. *(`REQ-RDR-005`)*
  - **AC:** I cannot request a ride until I have at least one verified phone and one active payment method. *(`REQ-RDR-006`)*

### Feature: saved addresses

*Problem addressed:* repeat riders reuse the same destinations.

- **Story — Save an address.** "As a rider, I want to save my home and work addresses with labels, so I don't retype them every ride."
  - **AC:** When I save an address with a label, the system stores it against my profile and returns it on subsequent ride requests. *(`REQ-RDR-004`)*

### Feature: rating-driven behavior management

*Problem addressed:* drivers abandon the platform when they repeatedly pick up abusive riders. The PRD's answer is a staged, transparent, appealable workflow — not an opaque ban hammer.

- **Story — Get warned before banned.** "As a rider with declining ratings, I want to know my behavior is a problem before I lose access."
  - **AC:** When my average rating drops below 4.0 *and* I have completed more than 10 rides, the system sends me a warning notification. *(`REQ-RDR-011`)*
- **Story — Be banned for chronic low ratings.** *(implicit — the rider is the subject, not the requester)*
  - **AC:** When my average rating drops below 3.5 *and* I have completed more than 10 rides, my account is banned and I am notified. *(`REQ-RDR-012`)*
- **Story — Appeal a ban.** "As a banned rider who believes the ban is unfair, I want to submit an appeal with context."
  - **AC:** When I submit an appeal with a written reason (10–2000 characters), the system records it and moves me to `appeal-in-review` status. *(`REQ-RDR-013`)*

## Goals &amp; success metrics {#goals}

- **Signup completion rate ≥ 90%** measured from "entered phone number" to "active rider with a payment method." Below this we are losing riders in the verification flow.
- **Ban appeal resolution within 48h ≥ 95%.** Slower resolutions damage trust; we commit to a turnaround and the Safety/Trust Ops persona is staffed around it.
- **False-ban rate ≤ 5%** (appeals upheld as "ban was unjustified"). Above this the ban thresholds are wrong; below 1% we may be under-banning and driver churn will tell us.

## Constraints {#constraints}

- **Regulatory.** Phone-number-based identity is the minimum KYC level RideNow accepts for non-premium markets; markets with stricter KYC (e.g. some EU jurisdictions) will require an upstream identity provider and an additional verification step *(out of scope for this example — listed as future work)*.
- **Cross-context.** Payment-method validation is owned by the Payment context; Rider Management holds only a reference to the method and delegates validation through an Anti-Corruption Layer (`PaymentValidationService`).
- **Data retention.** Banned riders' profiles are retained for 2 years for fraud-prevention cross-referencing, then hard-deleted.

---

**Traceability.** Every feature above names the `REQ-RDR-…` identifier that formalizes it. Those requirements live in the [System Requirements page](/examples/uber/sysreq/rider-management/); they become invariants, operations, and events in the [Domain Model page](/examples/uber/domain/rider-management/). The same nouns — `Rider`, `PaymentMethodRef`, `Rating`, `Appeal` — appear at all three layers.

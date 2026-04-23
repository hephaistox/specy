---
title: "Driver Management — Product Requirements"
description: "Product requirements for the Driver Management bounded context of RideNow — onboarding, vehicle registration, availability, ratings and suspension, appeal workflow."
layout: "single"
type: "examples"
---

**Driver Management** is the supply side of RideNow's marketplace. It answers *"who is qualified to drive for RideNow, is their vehicle safe, and are they in good standing to accept a ride right now?"* The product spans from a candidate's first application through ongoing verification, vehicle registration, availability toggles, ratings accumulated across completed rides, and the suspension/appeal lifecycle that removes unsafe drivers while giving them due process. The ubiquitous language — *Driver*, *IdentityDocument*, *Vehicle*, *AvailabilityState*, *Suspension*, *Appeal* — is shared with the [system requirements](/examples/uber/sysreq/driver-management/) and the [domain model](/examples/uber/domain/driver-management/).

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

**Vision.** Driver Management is the quality gate of RideNow's supply. Every driver on the road has cleared identity verification and a background check; every vehicle has passed inspection; every expired document or failing rating is caught fast. Drivers get a transparent path from applicant to active earner and a fair appeal when something goes wrong.

**Scope.** Application, identity verification, background checks, vehicle registration and inspection, going online/offline, rating reception, suspension, and appeal.

**Non-goals.** Driver earnings (Payment), ride offers and matching (Ride Management), real-time location (Geolocation &amp; Routing).

## Problem statement (SCQ) {#problem}

- **Situation.** Candidates want to start earning as drivers. Riders will only trust the platform if the drivers they meet are verified, their vehicles safe, and bad actors are removed quickly. The business needs driver supply to scale without compromising on these checks.
- **Complication.** Background checks and inspections add friction and latency to onboarding; drivers with marginal records push for leniency; already-active drivers occasionally become unsafe (expired documents, deteriorating ratings) and the platform must catch them without dramatic false-positive churn.
- **Question.** How do we keep the onboarding funnel fast for qualified candidates, catch disqualifying issues early, and apply continuous-verification signals (document expiry, rating trends) to keep active drivers accountable — with an appeal path that protects drivers from mistakes?

## Personas &amp; jobs {#personas}

- **Driver applicant.** Going through onboarding. Jobs: *"upload documents quickly", "know what stage of verification I'm in", "get back on the road if my application is rejected unfairly"*.
- **Active driver.** Earns on the platform. Jobs: *"go online when I want to drive", "keep my documents current", "recover fast if I'm briefly suspended or suspended by mistake"*.
- **Trust &amp; Safety Ops.** Reviews background-check outcomes and suspension appeals. Jobs: *"confirm clear/fail background decisions within 48h", "process appeals fairly and quickly"*.

## Features, stories &amp; acceptance criteria {#features}

### Feature: driver onboarding

*Problem addressed:* unchecked supply creates safety incidents; over-strict onboarding kills recruitment.

- **Story — Apply to drive.** "As a driver candidate, I want to submit a short application and have it immediately acknowledged with my next step."
  - **AC:** When a candidate submits an application, the system creates a driver profile in `pending-verification` status. *(`REQ-DRV-001`)*
- **Story — Upload identity documents.** "As a candidate, I want to photograph my licence and ID in-app and see confirmation that they were received."
  - **AC:** When I upload a document, the system stores it and initiates verification. *(`REQ-DRV-002`)*
- **Story — Background check outcome.** "As the platform, I want only cleared candidates to go active; rejected ones to be told clearly and promptly."
  - **AC:** When the background check returns `clear`, the driver transitions to `verified`. *(`REQ-DRV-003`)*
  - **AC:** When the background check returns `negative`, the application is rejected and the applicant is notified. *(`REQ-DRV-004`)*

### Feature: vehicle registration and inspection

*Problem addressed:* unsafe vehicles endanger riders and expose the platform to regulatory and insurance liability.

- **Story — Register a vehicle.** "As a driver, I want to register my vehicle in-app and associate it with my profile."
  - **AC:** When I register a vehicle, the system records the make, model, year, plate, and VIN, and links it to my profile. *(`REQ-DRV-005`)*
- **Story — Vehicle must pass inspection.** *(platform constraint, surfaced in the UX as a pre-activation checklist item)*
  - **AC:** The system refuses to activate a driver whose vehicle has not passed inspection. *(`REQ-DRV-006`)*

### Feature: document expiry monitoring

*Problem addressed:* active drivers with expired documents are a recurring liability source.

- **Story — Be suspended on document expiry.** *(implicit — platform-driven)*
  - **AC:** When an identity document or vehicle inspection expires, the driver is suspended and notified to renew. *(`REQ-DRV-007`)*

### Feature: go online / go offline

*Problem addressed:* drivers control their own working hours; the platform must know who is eligible at any moment.

- **Story — Go online.** "As a verified driver, I want to tap 'go online' and be immediately eligible for ride offers."
  - **AC:** A verified, non-suspended driver who signals availability transitions to `online` and a `DriverWentOnline` event is published. *(`REQ-DRV-010`)*
- **Story — Go offline.** "As an online driver, I want to tap 'go offline' and stop receiving ride offers."
  - **AC:** An online driver who signals unavailability transitions to `offline`. *(`REQ-DRV-011`)*
- **Story — Suspended drivers cannot drive.** *(safety-critical constraint)*
  - **AC:** A suspended driver's attempt to go online is rejected. *(`REQ-DRV-012`)*
- **Story — Idle drivers are taken offline.** *(platform-driven — ghost-online drivers corrupt matching)*
  - **AC:** An online driver with no location update for more than 5 minutes is transitioned to `offline` and a `DriverWentOffline` event is published. *(`REQ-DRV-013`)*

### Feature: rating-driven suspension with appeal

*Problem addressed:* riders suffer when low-quality drivers remain active; drivers deserve fair treatment and a path back.

- **Story — Be rated after every ride.** "As the platform, I want every completed ride to produce a driver rating."
  - **AC:** When a rider submits a rating for a completed ride, the driver's record updates and the average rating is recomputed. *(`REQ-DRV-020`)*
  - **AC:** Ratings outside 1–5 are rejected at the boundary. *(`REQ-DRV-021`)*
- **Story — Low-quality drivers are suspended.** *(platform-driven)*
  - **AC:** When a driver has more than 20 completed rides and their average rating drops below 4.2, they are suspended and notified of the reason. *(`REQ-DRV-022`)*
- **Story — Appeal a suspension.** "As a suspended driver, I want to submit an appeal so my suspension can be reviewed."
  - **AC:** When a suspended driver submits an appeal, the driver's status becomes `appeal-in-review` and the appeal enters the review queue. *(`REQ-DRV-023`)*
- **Story — Appeal resolution.** "As a backoffice agent, I want to resolve an appeal as either *reinstate* or *confirm suspension*, and the driver is notified of the outcome."
  - **AC:** When an agent resolves an appeal, the driver transitions to either `verified` (reinstated) or `permanently-suspended` and is notified. *(`REQ-DRV-024`)*

## Goals &amp; success metrics {#goals}

- **Onboarding time from application to first eligible ride ≤ 72 hours** at the 95th percentile.
- **Suspension-appeal SLA: 48 hours from submission to resolution at 90%.** Longer harms driver livelihood and platform NPS.
- **False-positive suspension rate ≤ 10%** (appeals resulting in reinstatement). Above this the rating threshold is too tight; below 3% it's probably too loose.

## Constraints {#constraints}

- **Regulatory.** Background checks and vehicle inspections are jurisdiction-specific; the platform integrates with local providers through an infrastructure service (ACL pattern) and does not hard-code any single provider's schema.
- **Document retention.** Identity documents are retained for 7 years after a driver leaves the platform, per accident-investigation obligations in most operating jurisdictions.
- **Appeal due-process.** Permanent suspensions require a documented reason retained with the driver record; a driver who is permanently suspended cannot re-apply under the same identity.

---

**Traceability.** Every feature references one or more `REQ-DRV-…` identifiers formalized in the [System Requirements page](/examples/uber/sysreq/driver-management/). Those requirements become `Driver` entity operations, state-machine transitions, and policies in the [Domain Model page](/examples/uber/domain/driver-management/). The same nouns cross all three layers.

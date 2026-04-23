---
title: "Geolocation & Routing — Product Requirements"
description: "Product requirements for the Geolocation & Routing bounded context of RideNow — driver positioning, proximity queries, ETA and route computation, surge-zone detection."
layout: "single"
type: "examples"
---

**Geolocation &amp; Routing** is the spatial substrate of RideNow. It answers *"where are our drivers right now, which of them are near this pickup, how long until that pickup, which route is best, and is this area surging?"* It has almost no lifecycle state of its own — it's a continuous ingestion of location updates plus a set of fast-read services that other contexts (primarily Ride Management) consume. The one piece of active domain logic is surge: detect imbalance in a zone, publish a multiplier, retire it when supply catches up. The ubiquitous language — *GeoCoordinate*, *Route*, *ETA*, *SurgeMultiplier*, *SurgeZone* — is shared with the [system requirements](/examples/uber/sysreq/geolocation-routing/) and [domain model](/examples/uber/domain/geolocation-routing/).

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

**Vision.** Geolocation is invisible when it works and catastrophic when it doesn't. RideNow's spatial services are fast, accurate, and honest — they reject garbage inputs, they say *"I don't know"* rather than guess, and they explain surge pricing before a rider commits.

**Scope.** Location-update ingestion, online-driver positioning, nearby-driver queries, ETA and route computation, dynamic route recalculation on traffic changes, surge-zone detection and deactivation.

**Non-goals.** Map rendering (frontend concern), turn-by-turn navigation UX (driver-app concern), historical trip analytics.

## Problem statement (SCQ) {#problem}

- **Situation.** Ride Management needs to find the closest driver fast; riders need accurate ETAs; drivers need optimal routes adjusted for traffic; the platform needs to balance supply and demand in congested zones.
- **Complication.** Location signals are noisy (low-accuracy GPS, stale timestamps, ghost-online drivers); ETAs are only as good as the traffic model feeding them; surge pricing is a PR and regulatory landmine if set too high.
- **Question.** How do we deliver fast, accurate spatial services under real-world data-quality conditions, and apply surge pricing that clears demand without feeling predatory?

## Personas &amp; jobs {#personas}

- **Ride Management (system persona).** The main consumer. Jobs: *"find me the closest eligible driver for this pickup", "tell me the ETA", "give me the route"*.
- **Driver (indirect).** Their device sends location updates; they consume routes and re-routes. Job: *"show me the best way to pickup and to dropoff, and update when traffic changes"*.
- **Rider (indirect).** Sees ETAs and surge multipliers in the rider app. Job: *"trust the number I'm seeing"*.
- **Operations / Pricing team.** Tunes surge thresholds. Job: *"detect and clear supply-demand imbalance without triggering customer backlash"*.

## Features, stories &amp; acceptance criteria {#features}

### Feature: driver location tracking

*Problem addressed:* all downstream functions depend on accurate, fresh position data.

- **Story — Driver-device location update.** *(platform-driven, consumed from driver app)*
  - **AC:** When a driver device sends a location update, the system records position with timestamp and makes it available for proximity queries. *(`REQ-GEO-001`)*
  - **AC:** While a driver is online, updates are accepted at a minimum rate of one every 4 seconds. *(`REQ-GEO-002`)*
- **Story — Filter stale and low-quality updates.** *(platform-driven)*
  - **AC:** Updates with timestamps older than 30 seconds are discarded. *(`REQ-GEO-003`)*
  - **AC:** Updates with horizontal accuracy worse than 100 meters are discarded. *(`REQ-GEO-004`)*

### Feature: proximity queries and routing

*Problem addressed:* Ride Management's matching and tracking depend on fast, accurate spatial queries.

- **Story — Nearby driver query.** *(Ride Management requests, Geolocation responds)*
  - **AC:** When queried with a pickup location and a search radius, the system returns online drivers within the radius, ordered by distance. *(`REQ-GEO-010`)*
- **Story — ETA computation.** "As a rider, I want the ETA I see to reflect current traffic, not a static estimate."
  - **AC:** When an ETA is requested between two points, the system returns an estimated travel time based on current traffic. *(`REQ-GEO-011`)*
- **Story — Route computation.** *(consumed by driver app and rider app)*
  - **AC:** When a route is requested between pickup and dropoff, the system returns the optimal polyline with distance and estimated duration. *(`REQ-GEO-012`)*
- **Story — Dynamic route recalculation.** *(platform-driven)*
  - **AC:** During an in-progress ride, if traffic changes significantly on the current route, the route is recomputed and Ride Management is notified. *(`REQ-GEO-013`)*

### Feature: surge zones

*Problem addressed:* supply-demand imbalance must be cleared; riders must not feel gouged; drivers must be incentivized to move.

- **Story — Detect and declare a surge zone.** *(platform-driven)*
  - **AC:** When the ride-requests-to-available-drivers ratio in a zone exceeds the surge threshold, the zone is declared surging and a `SurgeActivated` event is published with the multiplier. *(`REQ-GEO-020`)*
- **Story — Deactivate the surge when supply catches up.** *(platform-driven)*
  - **AC:** When the ratio returns below threshold, surge is deactivated and a `SurgeDeactivated` event is published. *(`REQ-GEO-021`)*
- **Story — Hard cap on surge multiplier.** *(regulatory / PR protection)*
  - **AC:** The system enforces a maximum surge multiplier of 5.0x. *(`REQ-GEO-022`)*
- **Story — Surge transparency to the rider.** "As a rider in a surging zone, I want to see the multiplier before I confirm, not after I commit."
  - **AC:** Ride Management shall display the surge multiplier and require explicit rider confirmation before proceeding. *(`REQ-GEO-023`)*

## Goals &amp; success metrics {#goals}

- **Proximity query p95 latency ≤ 200 ms.** Above this, ride-request → offer latency blows the 60s target.
- **ETA accuracy — mean absolute error ≤ 20%.** Above this, riders lose trust.
- **Surge zone activation → deactivation half-life ≤ 15 minutes** under normal conditions. Persistent surge means the supply response is broken.
- **Discard rate of incoming location updates ≤ 5%** (stale + low-accuracy). Above this, driver-app telemetry is the bottleneck; below 1% the filters may be too loose.

## Constraints {#constraints}

- **Regulatory.** Surge pricing is capped by regulation in several jurisdictions (e.g. emergency conditions forbid surge); the 5.0x ceiling is an internal *floor* — market-specific policies may cap lower, applied through configuration rather than code changes.
- **Technical.** Location data is transient — Geolocation does not retain historical driver trajectories beyond the current online session; long-term movement analytics live in a separate analytics context (out of scope).
- **Privacy.** Driver real-time position is only available to Ride Management during an active ride context; no bulk access outside authorized operational contexts.

---

**Traceability.** Every feature above references `REQ-GEO-…` identifiers formalized in the [System Requirements page](/examples/uber/sysreq/geolocation-routing/). Those requirements become value types, entities, queries, and events in the [Domain Model page](/examples/uber/domain/geolocation-routing/). Surge events (`SurgeActivated`, `SurgeDeactivated`) cross the boundary into Ride Management through a Published Language pattern; location queries are exposed as an Open Host Service.

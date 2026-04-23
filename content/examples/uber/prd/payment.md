---
title: "Payment — Product Requirements"
description: "Product requirements for the Payment bounded context of RideNow — fare calculation, authorize/capture, refunds, driver payouts, promotional credits, and invoicing."
layout: "single"
type: "examples"
---

**Payment** is the financial spine of RideNow — every monetary movement flows through it: rider charges (fare capture), driver credits (earnings and weekly payouts), rider refunds (system, partial, driver-fault), promotional credits (acquisition lever), receipts and invoices (transparency and B2B). It is the most consequential context in the platform — wrong amounts erode trust on both sides and trigger disputes, regulatory exposure, and churn. The ubiquitous language — *Money*, *FareBreakdown*, *Payment*, *DriverBalance*, *RefundRequest*, *PromotionalCredit*, *Receipt* — is shared with the [system requirements](/examples/uber/sysreq/payment/) and the [domain model](/examples/uber/domain/payment/).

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

**Vision.** Payment makes money invisible to riders during the ride and predictable to drivers between rides. Every fare is broken down line-by-line and shown to the rider; every payout lands on the day a driver expects; every refund is fast and explained. Failure modes — declined cards, transient gateway errors, debt — are handled without trapping a rider in a moving vehicle or stiffing a driver after a hard week.

**Scope.** Fare estimation and finalization, payment authorization and capture, payment failure handling and retry, driver earnings and weekly payouts (plus optional instant payout), refunds (automatic and review-queued), promotional credits, receipts and consolidated invoices.

**Non-goals.** Payment-method storage UX (Rider Management holds the reference; the underlying tokenized PII lives in the gateway, not in Payment), accounting/GL integration (separate finance system), tax filing (separate finance system).

## Problem statement (SCQ) {#problem}

- **Situation.** Riders pay; drivers earn; the platform takes a commission and absorbs operational costs (chargebacks, refunds, gateway fees). Money flows in four directions and the platform is on the hook for the right number, the right party, and the right time.
- **Complication.** Payment providers fail (transiently and permanently); riders dispute charges (sometimes legitimately, sometimes fraudulently); drivers cancel rides and are sometimes at fault for refunds; promotional credits create financial liability if mismanaged; the legal regime governing money movement (PCI-DSS, KYC/AML, tax invoicing) is unforgiving.
- **Question.** How do we move money correctly in four directions, absorb provider failures gracefully, distinguish legitimate disputes from fraud, and run a transparent commission and payout model that drivers and regulators trust?

## Personas &amp; jobs {#personas}

- **Rider.** Pays fares; expects transparent breakdowns and easy refunds. Jobs: *"see what I'm being charged before the ride", "see the breakdown after", "get refunded fast for legitimate disputes", "have my failed card retried automatically", "see all my receipts in one place"*.
- **Driver.** Earns money. Jobs: *"see my earnings update in real time after each ride", "get my weekly payout on time", "withdraw my balance instantly when I need cash", "understand commission deductions"*.
- **Finance Ops.** Reviews refund requests, monitors payouts, investigates chargebacks. Jobs: *"approve or reject refund requests within SLA", "ensure no payout cycle slips", "investigate fraud signals"*.
- **Business account admin.** Manages a B2B account. Jobs: *"receive monthly consolidated invoices for all riders on my account"*.

## Features, stories &amp; acceptance criteria {#features}

### Feature: fare calculation

*Problem addressed:* riders need predictable, transparent prices; the platform needs an accurate basis for capture and payouts.

- **Story — Pre-ride fare estimate.** "As a rider, I want to see the price before I confirm the ride."
  - **AC:** When a fare estimate is requested with pickup, dropoff, and ride type, the system computes it from base fare, per-km rate, per-minute rate, and surge multiplier. *(`REQ-PAY-001`)*
- **Story — Final fare on completion.** *(platform-driven)*
  - **AC:** When a final fare is requested with actual distance and duration, the system computes it and applies any promotional credit or adjustment. *(`REQ-PAY-002`)*
- **Story — Minimum fare guard.** *(platform protection)*
  - **AC:** The system enforces a minimum fare — short rides cannot fall below a fixed cost-recovery floor. *(`REQ-PAY-003`)*
- **Story — Fare breakdown to the rider.** "As a rider, I want to see what I'm paying for, line by line."
  - **AC:** Every fare provides a breakdown: base, distance, time, surge, tolls, promotions, total. *(`REQ-PAY-004`)*
- **Story — Cancellation fee.** *(platform-driven, cross-context)*
  - **AC:** When Ride Management cancels a ride with a fee, the system computes the fee from the cancellation policy and time elapsed since assignment. *(`REQ-PAY-005`)*

### Feature: authorize-then-capture payment

*Problem addressed:* gateways fail; riders abandon mid-ride if charges fail; the platform must absorb friction without trapping the rider.

- **Story — Pre-authorization at request.** *(platform-driven)*
  - **AC:** When a ride is requested, the system places a hold on the rider's payment method for the estimated fare. *(`REQ-PAY-011`)*
- **Story — Capture on completion.** "As a rider, I want to step out of the car without doing anything; the charge happens automatically."
  - **AC:** When payment capture is initiated for a completed ride, the system charges the rider's default method for the final amount. *(`REQ-PAY-010`)*
- **Story — Graceful failure.** *(platform protection — non-negotiable)*
  - **AC:** If capture fails, the system records the debt on the rider's account, notifies the rider, and **lets the ride complete normally** (the rider is not trapped). *(`REQ-PAY-012`)*
- **Story — Debt blocks new rides.** *(platform protection)*
  - **AC:** While a rider has outstanding debt, payment authorization for new rides is rejected. *(`REQ-PAY-013`)*
- **Story — Retry with backoff.** *(platform-driven)*
  - **AC:** Transient capture failures retry up to 3 times with exponential backoff. *(`REQ-PAY-014`)*
- **Story — Fallback method.** *(rider protection)*
  - **AC:** When the primary method fails after all retries, the system attempts the rider's next active method. *(`REQ-PAY-015`)*

### Feature: driver earnings and payouts

*Problem addressed:* driver cash-flow predictability is the #1 driver-retention lever the platform controls.

- **Story — See earnings after each ride.** "As a driver, I want my balance to update the moment I complete a ride."
  - **AC:** When a ride is completed and the fare finalized, the system computes earnings (fare minus commission) and credits the driver's balance. *(`REQ-PAY-020`)*
- **Story — Platform commission.** *(revenue model)*
  - **AC:** The system deducts the platform commission from each fare before crediting the driver. *(`REQ-PAY-021`)*
- **Story — Weekly payout.** "As a driver, I want my balance to land in my bank on the same day each week."
  - **AC:** When the weekly payout cycle triggers, the system transfers the driver's balance to their registered bank account and publishes `PayoutCompleted`. *(`REQ-PAY-022`)*
- **Story — Instant payout.** "As a driver, I want to cash out today for a small fee, when I need it."
  - **AC:** Where instant payouts are enabled, an instant-payout request transfers the available balance immediately, minus the instant fee. *(`REQ-PAY-023`)*
- **Story — Payout minimum.** *(platform-driven)*
  - **AC:** Payouts execute only if the balance exceeds the minimum threshold. *(`REQ-PAY-024`)*

### Feature: refunds and adjustments

*Problem addressed:* dispute resolution is mandatory; classification of fault determines who absorbs the cost.

- **Story — Rider refund request.** "As a rider, I want to ask for a refund and get a clear answer."
  - **AC:** When a rider requests a refund for a completed ride, the system records the request and queues it for review. *(`REQ-PAY-030`)*
- **Story — Automatic refund for system cancellation.** *(platform fairness)*
  - **AC:** When a ride is cancelled with `no-driver-available`, the system releases any hold and refunds any charge automatically. *(`REQ-PAY-031`)*
- **Story — Partial refund (review-queued).** "As a Finance Ops agent, I want to approve a partial refund when the dispute is partially valid (e.g. route deviation)."
  - **AC:** When an agent approves a partial refund, the system refunds the specified amount to the original method and adjusts the driver's earnings. *(`REQ-PAY-032`)*
- **Story — Driver-fault refund deduction.** *(platform fairness on the driver side)*
  - **AC:** When a refund is classified as driver-fault, the system deducts the refund amount from the driver's balance. *(`REQ-PAY-033`)*

### Feature: promotional credits

*Problem addressed:* growth lever; managed-incorrectly creates open-ended financial liability.

- **Story — Apply a promo credit.** *(platform-driven)*
  - **AC:** When a promotional credit is granted to a rider, the system records it with an expiry date and applies it automatically to the next eligible fare. *(`REQ-PAY-034`)*
- **Story — Expire unused credits.** *(financial-liability protection)*
  - **AC:** When a credit reaches expiry without being used, the system voids it and removes it from the rider's available balance. *(`REQ-PAY-035`)*

### Feature: invoicing

*Problem addressed:* regulatory minimum on receipts; B2B accounts need consolidated billing.

- **Story — Per-ride receipt.** "As a rider, I want a receipt with the fare breakdown delivered after every ride."
  - **AC:** When a ride is completed and payment captured, the system generates a receipt (breakdown, route, driver, payment method) and delivers it to the rider. *(`REQ-PAY-040`)*
- **Story — Monthly business invoice.** "As a business-account admin, I want a single invoice per month for all my company's rides."
  - **AC:** Where business accounts are enabled, the monthly billing cycle generates a consolidated invoice. *(`REQ-PAY-041`)*
- **Story — Corrected receipt on refund.** *(platform fairness)*
  - **AC:** When a refund is issued, an amended receipt reflecting the adjusted fare is generated and delivered. *(`REQ-PAY-042`)*

## Goals &amp; success metrics {#goals}

- **Capture success rate ≥ 98%** including all retries and fallback methods. The remaining 2% must terminate cleanly to debt rather than cause rider-app failure.
- **Weekly payout slip rate ≤ 0.5%** measured as drivers whose payout did not land on the committed day.
- **Refund SLA — review-queued requests resolved within 72 hours at p90.**
- **Promotional credit expiry leakage ≤ 1%** measured as credits live past expiry.
- **Receipt delivery within 5 minutes of capture at p95.**

## Constraints {#constraints}

- **Regulatory.** PCI-DSS scope is minimized — Payment never stores raw card data; all card material is tokenized at the gateway. KYC/AML obligations on driver payouts are handled through the bank-transfer infrastructure provider; tax-relevant transaction records are exported to the finance system on close of each calendar month.
- **Cross-context.** Pre-authorization is triggered by Ride Management (`REQ-PAY-011` `&larr;` `REQ-RIDE-001`); driver-fault refund deduction crosses into Driver Management's balance projection (`REQ-PAY-033`). Both are formalized as agreements with reconciliations in the domain model.
- **Financial.** Commission rate, minimum fare, payout threshold, and instant-payout fee are configuration values, not constants — they vary by market and may change quarterly. Their values must never be hard-coded in business logic.

---

**Traceability.** Every feature above references `REQ-PAY-…` identifiers formalized in the [System Requirements page](/examples/uber/sysreq/payment/). Those requirements become entities (`Payment`, `DriverBalance`, `RefundRequest`), the authorize/capture state machine, the weekly-payout reconciliation, and the receipt-generation pipeline in the [Domain Model page](/examples/uber/domain/payment/). The same nouns — `Money`, `FareBreakdown`, `commission`, `payout` — appear at all three layers.

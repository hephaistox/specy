---
title: "Domain Model — Payment"
description: "Payment, RiderAccount, PromotionalCredit, DriverBalance, RefundRequest, Receipt entities. Authorization/capture state machine, weekly payout reconciliation, refund classification. Narrative model with concrete .domain DSL."
layout: "single"
type: "examples"
---

Bounded Context: **Payment** (PAY)

Responsibility: Fare calculation, payment processing, driver payouts, refunds, promotional credits, invoicing.

---

## Context Map

| Relationship | Direction | Pattern | Description |
|---|---|---|---|
| Payment → Ride Management | upstream | OHS | Payment exposes fare calculation and payment processing APIs consumed by Ride Management. Ride Management triggers fare estimates, authorization holds, captures, and cancellation fees through Payment's published interface. |
| Payment → Driver Management | downstream | ACL | Payment reads driver bank account details and commission tier from Driver Management. An anti-corruption layer translates Driver Management's model into Payment's own `DriverBalance` and `BankAccount` representations. |
| Payment → Notification | downstream | C/S | Payment requests delivery of receipts, payment failure alerts, payout confirmations, and refund notifications through the Notification bounded context. |

---

## Value Types

### Money
realizes: REQ-PAY-001, REQ-PAY-002, REQ-PAY-003, REQ-PAY-004

Immutable monetary amount with currency. All fare calculations, charges, refunds, and payouts are expressed as `Money`.

| Field | Type | Constraints |
|---|---|---|
| amount | decimal | min(0) |
| currency | string | maxLength(3), default("USD") |

**Invariant — nonNegativeAmount**: "A monetary amount must not be negative" — `amount >= 0`.

---

### Currency
realizes: REQ-PAY-001

Enumeration of supported ISO 4217 currency codes.

| Value |
|---|
| usd |
| eur |
| gbp |

---

### FareBreakdown
realizes: REQ-PAY-004, REQ-PAY-040

Immutable decomposition of a fare into its constituent charges. Used in receipts and rider-facing displays.

| Field | Type | Constraints |
|---|---|---|
| baseFare | Money | required |
| distanceCharge | Money | required |
| timeCharge | Money | required |
| surgeCharge | Money | required |
| tolls | Money | required |
| promotionDiscount | Money | required |
| cancellationFee | Money | optional |
| total | Money | required |

**Invariant — totalConsistency**: "Total must equal the sum of all components minus promotions" — `total.amount = baseFare.amount + distanceCharge.amount + timeCharge.amount + surgeCharge.amount + tolls.amount - promotionDiscount.amount + cancellationFee.amount`.

---

### CommissionRate
realizes: REQ-PAY-021

Immutable platform commission percentage applied to a fare.

| Field | Type | Constraints |
|---|---|---|
| percentage | decimal | min(0), max(100) |

**Invariant — validPercentage**: "Commission rate must be between 0 and 100" — `percentage >= 0 AND percentage <= 100`.

---

### FareParameters
realizes: REQ-PAY-001, REQ-PAY-002

Immutable set of parameters used by `FareCalculationService` to compute a fare.

| Field | Type | Constraints |
|---|---|---|
| baseFare | Money | required |
| perKmRate | Money | required |
| perMinuteRate | Money | required |
| surgeMultiplier | decimal | min(1.0), default(1.0) |
| minimumFare | Money | required |

---

### PaymentMethodInfo
realizes: REQ-PAY-010, REQ-PAY-015

Immutable snapshot of a payment method used in a transaction.

| Field | Type | Constraints |
|---|---|---|
| paymentMethodId | uuid | required |
| type | PaymentMethodType | required |
| last4 | string | maxLength(4) |
| isDefault | boolean | required |
| priority | int | min(1) |

---

### PayoutDetails
realizes: REQ-PAY-022, REQ-PAY-023

Immutable record of a single payout transfer.

| Field | Type | Constraints |
|---|---|---|
| payoutId | uuid | required |
| amount | Money | required |
| fee | Money | required |
| netAmount | Money | required |
| transferredAt | datetime | required |

**Invariant — netAmountConsistency**: "Net amount must equal amount minus fee" — `netAmount.amount = amount.amount - fee.amount`.

---

## Enums

### PaymentStatus
realizes: REQ-PAY-010, REQ-PAY-011, REQ-PAY-012

| Value | Description |
|---|---|
| authorized | Hold placed on rider's payment method for estimated fare |
| captured | Final fare charged successfully |
| failed | Charge attempt failed after all retries and fallbacks |
| partiallyRefunded | A partial refund has been issued |
| fullyRefunded | The full amount has been refunded |

---

### PaymentMethodType
realizes: REQ-PAY-010, REQ-PAY-015

| Value |
|---|
| creditCard |
| debitCard |
| paypal |
| applePay |
| googlePay |

---

### RefundRequestStatus
realizes: REQ-PAY-030, REQ-PAY-031, REQ-PAY-032

| Value | Description |
|---|---|
| pending | Submitted, awaiting review |
| underReview | Assigned to a backoffice agent |
| approved | Refund approved — processing |
| rejected | Refund denied |
| processed | Refund executed on payment method |

---

### RefundFaultType
realizes: REQ-PAY-032, REQ-PAY-033

| Value | Description |
|---|---|
| driverFault | Driver caused the issue — deducted from driver balance |
| platformFault | Platform caused the issue — absorbed by platform |
| disputed | Fault undetermined — under review |

---

### PromotionalCreditStatus
realizes: REQ-PAY-034, REQ-PAY-035

| Value |
|---|
| active |
| applied |
| expired |
| voided |

---

### PayoutType
realizes: REQ-PAY-022, REQ-PAY-023

| Value |
|---|
| weekly |
| instant |

---

### ReceiptStatus
realizes: REQ-PAY-040, REQ-PAY-042

| Value |
|---|
| generated |
| corrected |

---

## Entities

### Payment
realizes: REQ-PAY-010, REQ-PAY-011, REQ-PAY-012, REQ-PAY-014, REQ-PAY-015

The core entity tracking a financial transaction for a ride. Follows a state machine from authorization through capture to potential refund. Each ride has exactly one Payment.

| Field | Type | Constraints |
|---|---|---|
| id | uuid | identifier |
| rideId | uuid | required, immutable |
| riderId | uuid | required, immutable |
| status | PaymentStatus | default("authorized") |
| estimatedAmount | Money | required |
| finalAmount | Money | optional |
| fareBreakdown | FareBreakdown | optional |
| paymentMethodUsed | PaymentMethodInfo | required |
| refundedAmount | Money | optional |
| retryCount | int | default(0), min(0), max(3) |
| debtRecorded | boolean | default(false) |
| authorizedAt | datetime | required, immutable |
| capturedAt | datetime | optional |
| failedAt | datetime | optional |
| failureReason | string | optional, maxLength(500) |
| createdAt | datetime | immutable |

**References:**

| Reference | Target | Cardinality |
|---|---|---|
| riderAccount | RiderAccount | 1..1 |

**Policies:**

- **paymentMustBeAuthorized**(payment: Payment) — realizes: REQ-PAY-010 — "Payment must be in authorized status to capture" — `payment.status = authorized`.
- **retryLimitNotExceeded**(payment: Payment) — realizes: REQ-PAY-014 — "Payment retry count must not exceed 3" — `payment.retryCount < 3`.
- **riderHasNoOutstandingDebt**(riderAccount: RiderAccount) — realizes: REQ-PAY-013 — "Rider must not have outstanding debt to authorize new payments" — `riderAccount.outstandingDebt.amount = 0`.

**Invariants:**

- **finalAmountNonNegative**: "Final amount must not be negative" — `if finalAmount is defined { finalAmount.amount >= 0 }`.
- **refundDoesNotExceedCapture**: "Refunded amount must not exceed captured amount" — `if refundedAmount is defined AND finalAmount is defined { refundedAmount.amount <= finalAmount.amount }`.

**State Machine:**

```domain
[*] --> authorized          on "Authorize payment for ride"
authorized --> captured     on "Capture payment after ride completion"
authorized --> fullyRefunded on "Release hold on system cancellation"
captured --> partiallyRefunded on "Process partial refund"
captured --> fullyRefunded  on "Process full refund"
captured --> failed         on "Record payment failure"
authorized --> failed       on "Record payment failure"
partiallyRefunded --> fullyRefunded on "Process full refund"
```

**Operations:**

#### "Authorize payment for ride" on AuthorizePayment
realizes: REQ-PAY-011, REQ-PAY-013

```domain
resolves RiderAccount from authorizePayment.riderId
precondition riderHasNoOutstandingDebt(RiderAccount)

creates Payment {
    rideId = authorizePayment.rideId
    riderId = authorizePayment.riderId
    status = authorized
    estimatedAmount = authorizePayment.estimatedAmount
    paymentMethodUsed = RiderAccount.defaultPaymentMethod
    authorizedAt = now()
}

PaymentGateway.placeHold(Payment.paymentMethodUsed, Payment.estimatedAmount)

emits PaymentAuthorized {
    paymentId = Payment.id
    rideId = Payment.rideId
    riderId = Payment.riderId
    amount = Payment.estimatedAmount
    authorizedAt = Payment.authorizedAt
}
```

#### "Capture payment after ride completion" on CapturePayment
realizes: REQ-PAY-010, REQ-PAY-002, REQ-PAY-003, REQ-PAY-004

```domain
resolves Payment from capturePayment.paymentId
resolves RiderAccount from Payment.riderId

precondition paymentMustBeAuthorized(Payment)

sets Payment {
    status = captured
    finalAmount = capturePayment.finalAmount
    fareBreakdown = capturePayment.fareBreakdown
    capturedAt = now()
}

PaymentGateway.captureCharge(Payment.paymentMethodUsed, Payment.finalAmount)

emits PaymentCaptured {
    paymentId = Payment.id
    rideId = Payment.rideId
    riderId = Payment.riderId
    amount = Payment.finalAmount
    fareBreakdown = Payment.fareBreakdown
    capturedAt = Payment.capturedAt
}
```

#### "Retry failed payment" on RetryPayment
realizes: REQ-PAY-014, REQ-PAY-015

```domain
resolves Payment from retryPayment.paymentId
resolves RiderAccount from Payment.riderId

precondition retryLimitNotExceeded(Payment)

sets Payment {
    retryCount = Payment.retryCount + 1
}

PaymentGateway.captureCharge(Payment.paymentMethodUsed, Payment.finalAmount)
// NOTE: on transient failure, exponential backoff is handled by infrastructure
// NOTE: on permanent failure after retries, falls back to next payment method per REQ-PAY-015

emits PaymentRetryAttempted {
    paymentId = Payment.id
    retryCount = Payment.retryCount
    attemptedAt = now()
}
```

#### "Fall back to next payment method" when PaymentRetryExhausted then FallbackPaymentMethod
realizes: REQ-PAY-015

```domain
resolves Payment from fallbackPaymentMethod.paymentId
resolves RiderAccount from Payment.riderId

sets Payment {
    paymentMethodUsed = RiderAccount.nextActivePaymentMethod(Payment.paymentMethodUsed)
    retryCount = 0
}

PaymentGateway.captureCharge(Payment.paymentMethodUsed, Payment.finalAmount)

emits PaymentMethodFallback {
    paymentId = Payment.id
    newPaymentMethodId = Payment.paymentMethodUsed.paymentMethodId
    attemptedAt = now()
}
```

#### "Record payment failure" when AllPaymentMethodsExhausted then RecordPaymentFailure
realizes: REQ-PAY-012

```domain
resolves Payment from recordPaymentFailure.paymentId
resolves RiderAccount from Payment.riderId

sets Payment {
    status = failed
    debtRecorded = true
    failedAt = now()
    failureReason = recordPaymentFailure.reason
}

sets RiderAccount {
    outstandingDebt = RiderAccount.outstandingDebt.amount + Payment.finalAmount.amount
}

emits PaymentFailed {
    paymentId = Payment.id
    rideId = Payment.rideId
    riderId = Payment.riderId
    amount = Payment.finalAmount
    reason = Payment.failureReason
    failedAt = Payment.failedAt
}
```

#### "Release hold on system cancellation" when RideCancelledBySystem then ReleasePaymentHold
realizes: REQ-PAY-031

```domain
resolves Payment from releasePaymentHold.paymentId

sets Payment {
    status = fullyRefunded
    refundedAmount = Payment.estimatedAmount
}

PaymentGateway.releaseHold(Payment.paymentMethodUsed, Payment.estimatedAmount)

emits PaymentHoldReleased {
    paymentId = Payment.id
    rideId = Payment.rideId
    riderId = Payment.riderId
    amount = Payment.estimatedAmount
    releasedAt = now()
}
```

#### "Process partial refund" on ProcessPartialRefund
realizes: REQ-PAY-032

```domain
resolves Payment from processPartialRefund.paymentId

sets Payment {
    status = partiallyRefunded
    refundedAmount = processPartialRefund.refundAmount
}

PaymentGateway.refund(Payment.paymentMethodUsed, processPartialRefund.refundAmount)

emits PartialRefundProcessed {
    paymentId = Payment.id
    rideId = Payment.rideId
    riderId = Payment.riderId
    refundAmount = processPartialRefund.refundAmount
    refundedAt = now()
}
```

#### "Process full refund" on ProcessFullRefund
realizes: REQ-PAY-031

```domain
resolves Payment from processFullRefund.paymentId

sets Payment {
    status = fullyRefunded
    refundedAmount = Payment.finalAmount
}

PaymentGateway.refund(Payment.paymentMethodUsed, Payment.finalAmount)

emits FullRefundProcessed {
    paymentId = Payment.id
    rideId = Payment.rideId
    riderId = Payment.riderId
    refundAmount = Payment.finalAmount
    refundedAt = now()
}
```

---

### RiderAccount
realizes: REQ-PAY-012, REQ-PAY-013, REQ-PAY-015, REQ-PAY-034

Tracks a rider's payment methods, outstanding debt, and promotional credits. The `outstandingDebt` field gates new ride authorizations.

| Field | Type | Constraints |
|---|---|---|
| id | uuid | identifier |
| riderId | uuid | required, unique, immutable |
| outstandingDebt | Money | default(0) |
| createdAt | datetime | immutable |

**References:**

| Reference | Target | Cardinality |
|---|---|---|
| paymentMethods | PaymentMethodInfo | 1..N |
| promotionalCredits | PromotionalCredit | 0..N |

**Policies:**

- **hasAtLeastOnePaymentMethod**(riderAccount: RiderAccount) — realizes: REQ-PAY-010 — "Rider must have at least one active payment method" — `isNotEmpty(riderAccount.paymentMethods)`.

**Invariants:**

- **debtNonNegative**: "Outstanding debt must not be negative" — `outstandingDebt.amount >= 0`.

**Operations:**

#### "Add payment method" on AddPaymentMethod
realizes: REQ-PAY-015

```domain
resolves RiderAccount from addPaymentMethod.riderId

sets RiderAccount {
    paymentMethods = append(RiderAccount.paymentMethods, addPaymentMethod.paymentMethod)
}

emits PaymentMethodAdded {
    riderId = RiderAccount.riderId
    paymentMethodId = addPaymentMethod.paymentMethod.paymentMethodId
    addedAt = now()
}
```

#### "Settle outstanding debt" on SettleDebt
realizes: REQ-PAY-013

```domain
resolves RiderAccount from settleDebt.riderId

sets RiderAccount {
    outstandingDebt = Money { amount = 0, currency = RiderAccount.outstandingDebt.currency }
}

PaymentGateway.captureCharge(RiderAccount.defaultPaymentMethod, settleDebt.amount)

emits DebtSettled {
    riderId = RiderAccount.riderId
    amount = settleDebt.amount
    settledAt = now()
}
```

---

### PromotionalCredit
realizes: REQ-PAY-034, REQ-PAY-035

A time-limited credit on a rider's account. Auto-applied to the next eligible ride fare. Voided on expiry.

| Field | Type | Constraints |
|---|---|---|
| id | uuid | identifier |
| riderId | uuid | required, immutable |
| amount | Money | required |
| remainingAmount | Money | required |
| status | PromotionalCreditStatus | default("active") |
| reason | string | maxLength(200) |
| expiresAt | datetime | required |
| appliedAt | datetime | optional |
| voidedAt | datetime | optional |
| createdAt | datetime | immutable |

**Invariants:**

- **remainingDoesNotExceedOriginal**: "Remaining amount must not exceed original credit amount" — `remainingAmount.amount <= amount.amount`.
- **expiryInFuture**: "Credit expiry must be in the future at creation" — `expiresAt > createdAt`.

**State Machine:**

```domain
[*] --> active      on "Grant promotional credit"
active --> applied  on "Apply promotional credit to fare"
active --> expired  on "Expire promotional credit"
active --> voided   on "Void promotional credit"
```

**Operations:**

#### "Grant promotional credit" on GrantPromotionalCredit
realizes: REQ-PAY-034

```domain
resolves RiderAccount from grantPromotionalCredit.riderId

creates PromotionalCredit {
    riderId = grantPromotionalCredit.riderId
    amount = grantPromotionalCredit.amount
    remainingAmount = grantPromotionalCredit.amount
    status = active
    reason = grantPromotionalCredit.reason
    expiresAt = grantPromotionalCredit.expiresAt
}

emits PromotionalCreditGranted {
    creditId = PromotionalCredit.id
    riderId = PromotionalCredit.riderId
    amount = PromotionalCredit.amount
    expiresAt = PromotionalCredit.expiresAt
    grantedAt = now()
}
```

#### "Apply promotional credit to fare" on ApplyPromotionalCredit
realizes: REQ-PAY-034

```domain
resolves PromotionalCredit from applyPromotionalCredit.creditId

sets PromotionalCredit {
    status = applied
    remainingAmount = PromotionalCredit.remainingAmount.amount - applyPromotionalCredit.appliedAmount.amount
    appliedAt = now()
}

emits PromotionalCreditApplied {
    creditId = PromotionalCredit.id
    riderId = PromotionalCredit.riderId
    appliedAmount = applyPromotionalCredit.appliedAmount
    remainingAmount = PromotionalCredit.remainingAmount
    rideId = applyPromotionalCredit.rideId
    appliedAt = PromotionalCredit.appliedAt
}
```

#### "Expire promotional credit" when CreditExpiryReached then ExpirePromotionalCredit
realizes: REQ-PAY-035

```domain
resolves PromotionalCredit from expirePromotionalCredit.creditId

sets PromotionalCredit {
    status = expired
    voidedAt = now()
}

emits PromotionalCreditExpired {
    creditId = PromotionalCredit.id
    riderId = PromotionalCredit.riderId
    amount = PromotionalCredit.remainingAmount
    expiredAt = now()
}
```

#### "Void promotional credit" on VoidPromotionalCredit
realizes: REQ-PAY-035

```domain
resolves PromotionalCredit from voidPromotionalCredit.creditId

sets PromotionalCredit {
    status = voided
    voidedAt = now()
}

emits PromotionalCreditVoided {
    creditId = PromotionalCredit.id
    riderId = PromotionalCredit.riderId
    amount = PromotionalCredit.remainingAmount
    voidedAt = now()
}
```

---

### DriverBalance
realizes: REQ-PAY-020, REQ-PAY-021, REQ-PAY-022, REQ-PAY-023, REQ-PAY-024, REQ-PAY-033

Tracks a driver's accumulated earnings from completed rides. Handles weekly and instant payouts. Driver-fault refunds deduct from this balance.

| Field | Type | Constraints |
|---|---|---|
| id | uuid | identifier |
| driverId | uuid | required, unique, immutable |
| availableBalance | Money | default(0) |
| pendingBalance | Money | default(0) |
| totalEarnings | Money | default(0) |
| totalPayouts | Money | default(0) |
| lastPayoutAt | datetime | optional |
| createdAt | datetime | immutable |

**References:**

| Reference | Target | Cardinality |
|---|---|---|
| bankAccount | BankAccount | 1..1 |

**Policies:**

- **balanceExceedsPayoutMinimum**(driverBalance: DriverBalance, minimumThreshold: Money) — realizes: REQ-PAY-024 — "Driver balance must exceed the minimum payout threshold" — `driverBalance.availableBalance.amount >= minimumThreshold.amount`.
- **hasSufficientBalance**(driverBalance: DriverBalance, amount: Money) — realizes: REQ-PAY-033 — "Driver must have sufficient balance for deduction" — `driverBalance.availableBalance.amount >= amount.amount`.

**Invariants:**

- **balanceNonNegative**: "Available balance must not be negative" — `availableBalance.amount >= 0`.
- **earningsConsistency**: "Total earnings must equal available balance plus total payouts plus pending balance" — `totalEarnings.amount = availableBalance.amount + totalPayouts.amount + pendingBalance.amount`.

**Operations:**

#### "Credit driver earnings for ride" on CreditDriverEarnings
realizes: REQ-PAY-020, REQ-PAY-021

```domain
resolves DriverBalance from creditDriverEarnings.driverId

sets DriverBalance {
    availableBalance = DriverBalance.availableBalance.amount + creditDriverEarnings.driverEarnings.amount
    totalEarnings = DriverBalance.totalEarnings.amount + creditDriverEarnings.driverEarnings.amount
}

emits DriverEarningsCredited {
    driverId = DriverBalance.driverId
    rideId = creditDriverEarnings.rideId
    fareAmount = creditDriverEarnings.fareAmount
    commissionDeducted = creditDriverEarnings.commissionAmount
    driverEarnings = creditDriverEarnings.driverEarnings
    newBalance = DriverBalance.availableBalance
    creditedAt = now()
}
```

#### "Process weekly payout" on ProcessWeeklyPayout
realizes: REQ-PAY-022, REQ-PAY-024

```domain
resolves DriverBalance from processWeeklyPayout.driverId

precondition balanceExceedsPayoutMinimum(DriverBalance, processWeeklyPayout.minimumThreshold)

sets DriverBalance {
    pendingBalance = DriverBalance.availableBalance
    availableBalance = Money { amount = 0, currency = DriverBalance.availableBalance.currency }
}

BankTransferService.transferToBank(DriverBalance.bankAccount, DriverBalance.pendingBalance)

emits WeeklyPayoutInitiated {
    driverId = DriverBalance.driverId
    amount = DriverBalance.pendingBalance
    initiatedAt = now()
}
```

#### "Complete payout" when BankTransferCompleted then CompletePayout
realizes: REQ-PAY-022

```domain
resolves DriverBalance from completePayout.driverId

sets DriverBalance {
    totalPayouts = DriverBalance.totalPayouts.amount + completePayout.transferredAmount.amount
    pendingBalance = Money { amount = 0, currency = DriverBalance.pendingBalance.currency }
    lastPayoutAt = now()
}

emits PayoutCompleted {
    driverId = DriverBalance.driverId
    amount = completePayout.transferredAmount
    payoutType = weekly
    completedAt = now()
}
```

#### "Process instant payout" on ProcessInstantPayout
realizes: REQ-PAY-023, REQ-PAY-024

```domain
resolves DriverBalance from processInstantPayout.driverId

precondition balanceExceedsPayoutMinimum(DriverBalance, processInstantPayout.minimumThreshold)

sets DriverBalance {
    availableBalance = Money { amount = 0, currency = DriverBalance.availableBalance.currency }
    totalPayouts = DriverBalance.totalPayouts.amount + DriverBalance.availableBalance.amount - processInstantPayout.instantPayoutFee.amount
}

BankTransferService.transferToBank(DriverBalance.bankAccount, DriverBalance.availableBalance - processInstantPayout.instantPayoutFee)

emits InstantPayoutProcessed {
    driverId = DriverBalance.driverId
    grossAmount = DriverBalance.availableBalance
    fee = processInstantPayout.instantPayoutFee
    netAmount = DriverBalance.availableBalance.amount - processInstantPayout.instantPayoutFee.amount
    payoutType = instant
    processedAt = now()
}
```

#### "Deduct driver balance for driver-fault refund" on DeductDriverBalance
realizes: REQ-PAY-033

```domain
resolves DriverBalance from deductDriverBalance.driverId

precondition hasSufficientBalance(DriverBalance, deductDriverBalance.amount)

sets DriverBalance {
    availableBalance = DriverBalance.availableBalance.amount - deductDriverBalance.amount.amount
    totalEarnings = DriverBalance.totalEarnings.amount - deductDriverBalance.amount.amount
}

emits DriverBalanceDeducted {
    driverId = DriverBalance.driverId
    rideId = deductDriverBalance.rideId
    amount = deductDriverBalance.amount
    reason = "driver-fault refund"
    deductedAt = now()
}
```

---

### RefundRequest
realizes: REQ-PAY-030, REQ-PAY-031, REQ-PAY-032, REQ-PAY-033

A rider's request for a refund on a completed ride. Follows a review state machine. Approved refunds trigger payment refunds and driver balance adjustments.

| Field | Type | Constraints |
|---|---|---|
| id | uuid | identifier |
| rideId | uuid | required, immutable |
| riderId | uuid | required, immutable |
| paymentId | uuid | required, immutable |
| driverId | uuid | required, immutable |
| requestedAmount | Money | required |
| approvedAmount | Money | optional |
| status | RefundRequestStatus | default("pending") |
| faultType | RefundFaultType | optional |
| reason | string | maxLength(500) |
| reviewerNotes | string | optional, maxLength(1000) |
| requestedAt | datetime | immutable |
| reviewedAt | datetime | optional |
| processedAt | datetime | optional |

**Policies:**

- **refundMustBePending**(refundRequest: RefundRequest) — realizes: REQ-PAY-030 — "Refund must be in pending status to begin review" — `refundRequest.status = pending`.
- **refundMustBeUnderReview**(refundRequest: RefundRequest) — realizes: REQ-PAY-032 — "Refund must be under review to approve or reject" — `refundRequest.status = underReview`.
- **approvedAmountDoesNotExceedRequested**(refundRequest: RefundRequest) — realizes: REQ-PAY-032 — "Approved amount must not exceed the requested refund" — `refundRequest.approvedAmount.amount <= refundRequest.requestedAmount.amount`.

**State Machine:**

```domain
[*] --> pending              on "Request refund"
pending --> underReview      on "Begin refund review"
underReview --> approved     on "Approve refund"
underReview --> rejected     on "Reject refund"
approved --> processed       on "Execute approved refund"
```

**Operations:**

#### "Request refund" on RequestRefund
realizes: REQ-PAY-030

```domain
creates RefundRequest {
    rideId = requestRefund.rideId
    riderId = requestRefund.riderId
    paymentId = requestRefund.paymentId
    driverId = requestRefund.driverId
    requestedAmount = requestRefund.requestedAmount
    status = pending
    reason = requestRefund.reason
    requestedAt = now()
}

emits RefundRequested {
    refundRequestId = RefundRequest.id
    rideId = RefundRequest.rideId
    riderId = RefundRequest.riderId
    requestedAmount = RefundRequest.requestedAmount
    requestedAt = RefundRequest.requestedAt
}
```

#### "Begin refund review" on BeginRefundReview
realizes: REQ-PAY-030

```domain
resolves RefundRequest from beginRefundReview.refundRequestId

precondition refundMustBePending(RefundRequest)

sets RefundRequest {
    status = underReview
}

emits RefundReviewStarted {
    refundRequestId = RefundRequest.id
    startedAt = now()
}
```

#### "Approve refund" on ApproveRefund
realizes: REQ-PAY-032, REQ-PAY-033

```domain
resolves RefundRequest from approveRefund.refundRequestId

precondition refundMustBeUnderReview(RefundRequest)

sets RefundRequest {
    status = approved
    approvedAmount = approveRefund.approvedAmount
    faultType = approveRefund.faultType
    reviewerNotes = approveRefund.reviewerNotes
    reviewedAt = now()
}

precondition approvedAmountDoesNotExceedRequested(RefundRequest)

emits RefundApproved {
    refundRequestId = RefundRequest.id
    rideId = RefundRequest.rideId
    riderId = RefundRequest.riderId
    paymentId = RefundRequest.paymentId
    approvedAmount = RefundRequest.approvedAmount
    faultType = RefundRequest.faultType
    approvedAt = RefundRequest.reviewedAt
}
```

#### "Reject refund" on RejectRefund
realizes: REQ-PAY-030

```domain
resolves RefundRequest from rejectRefund.refundRequestId

precondition refundMustBeUnderReview(RefundRequest)

sets RefundRequest {
    status = rejected
    reviewerNotes = rejectRefund.reviewerNotes
    reviewedAt = now()
}

emits RefundRejected {
    refundRequestId = RefundRequest.id
    rideId = RefundRequest.rideId
    riderId = RefundRequest.riderId
    rejectedAt = RefundRequest.reviewedAt
}
```

#### "Execute approved refund" when RefundApproved then ExecuteRefund
realizes: REQ-PAY-032, REQ-PAY-033

```domain
resolves RefundRequest from executeRefund.refundRequestId
resolves Payment from RefundRequest.paymentId

sets RefundRequest {
    status = processed
    processedAt = now()
}

// Determine if partial or full refund and process accordingly
if RefundRequest.approvedAmount.amount < Payment.finalAmount.amount {
    Payment.processPartialRefund(RefundRequest.approvedAmount)
} else {
    Payment.processFullRefund()
}

// If driver-fault, deduct from driver balance
if RefundRequest.faultType = driverFault {
    DriverBalance.deductDriverBalance(RefundRequest.driverId, RefundRequest.approvedAmount, RefundRequest.rideId)
}

emits RefundExecuted {
    refundRequestId = RefundRequest.id
    paymentId = RefundRequest.paymentId
    amount = RefundRequest.approvedAmount
    faultType = RefundRequest.faultType
    processedAt = RefundRequest.processedAt
}
```

---

### Receipt
realizes: REQ-PAY-040, REQ-PAY-041, REQ-PAY-042

A financial document generated after payment capture. Contains fare breakdown, route, driver details, and payment method. Can be corrected after a refund.

| Field | Type | Constraints |
|---|---|---|
| id | uuid | identifier |
| rideId | uuid | required, immutable |
| riderId | uuid | required, immutable |
| driverId | uuid | required, immutable |
| paymentId | uuid | required, immutable |
| fareBreakdown | FareBreakdown | required |
| routeSummary | string | required, maxLength(2000) |
| driverName | string | required, maxLength(200) |
| driverLicensePlate | string | required, maxLength(20) |
| paymentMethodUsed | PaymentMethodInfo | required |
| originalTotal | Money | required |
| adjustedTotal | Money | optional |
| refundAmount | Money | optional |
| status | ReceiptStatus | default("generated") |
| generatedAt | datetime | immutable |
| correctedAt | datetime | optional |

**Invariants:**

- **adjustedTotalConsistency**: "Adjusted total must equal original total minus refund amount" — `if adjustedTotal is defined AND refundAmount is defined { adjustedTotal.amount = originalTotal.amount - refundAmount.amount }`.

**State Machine:**

```domain
[*] --> generated   on "Generate ride receipt"
generated --> corrected on "Correct receipt after refund"
```

**Operations:**

#### "Generate ride receipt" when PaymentCaptured then GenerateReceipt
realizes: REQ-PAY-040

```domain
creates Receipt {
    rideId = generateReceipt.rideId
    riderId = generateReceipt.riderId
    driverId = generateReceipt.driverId
    paymentId = generateReceipt.paymentId
    fareBreakdown = generateReceipt.fareBreakdown
    routeSummary = generateReceipt.routeSummary
    driverName = generateReceipt.driverName
    driverLicensePlate = generateReceipt.driverLicensePlate
    paymentMethodUsed = generateReceipt.paymentMethodUsed
    originalTotal = generateReceipt.fareBreakdown.total
    status = generated
    generatedAt = now()
}

// NOTE: receipt delivery to rider handled by Notification BC

emits ReceiptGenerated {
    receiptId = Receipt.id
    rideId = Receipt.rideId
    riderId = Receipt.riderId
    generatedAt = Receipt.generatedAt
}
```

#### "Correct receipt after refund" when RefundExecuted then CorrectReceipt
realizes: REQ-PAY-042

```domain
resolves Receipt from correctReceipt.paymentId

sets Receipt {
    status = corrected
    refundAmount = correctReceipt.refundAmount
    adjustedTotal = Receipt.originalTotal.amount - correctReceipt.refundAmount.amount
    correctedAt = now()
}

// NOTE: corrected receipt delivery to rider handled by Notification BC

emits ReceiptCorrected {
    receiptId = Receipt.id
    rideId = Receipt.rideId
    riderId = Receipt.riderId
    originalTotal = Receipt.originalTotal
    adjustedTotal = Receipt.adjustedTotal
    refundAmount = Receipt.refundAmount
    correctedAt = Receipt.correctedAt
}
```

---

## Aggregates

### PaymentAggregate
Root: **Payment**
Contains: Payment

The Payment entity is its own aggregate root. Each payment is an independent transactional boundary scoped to one ride.

---

### RiderAccountAggregate
Root: **RiderAccount**
Contains: RiderAccount, PromotionalCredit

The RiderAccount owns the rider's payment methods, debt, and promotional credits. PromotionalCredit lifecycle is managed through the RiderAccount boundary.

---

### DriverBalanceAggregate
Root: **DriverBalance**
Contains: DriverBalance

Each driver's financial balance is an independent aggregate. Earnings, deductions, and payouts are all managed through the DriverBalance root.

---

### RefundRequestAggregate
Root: **RefundRequest**
Contains: RefundRequest

Each refund request is an independent aggregate with its own review lifecycle.

---

### ReceiptAggregate
Root: **Receipt**
Contains: Receipt

Each receipt is an independent aggregate. Correction creates a new version within the same aggregate.

---

## Commands

### AuthorizePayment
realizes: REQ-PAY-011

| Field | Type | Constraints |
|---|---|---|
| rideId | uuid | required |
| riderId | uuid | required |
| estimatedAmount | Money | required |

---

### CapturePayment
realizes: REQ-PAY-010

| Field | Type | Constraints |
|---|---|---|
| paymentId | uuid | required |
| finalAmount | Money | required |
| fareBreakdown | FareBreakdown | required |

---

### RetryPayment
realizes: REQ-PAY-014

| Field | Type | Constraints |
|---|---|---|
| paymentId | uuid | required |

---

### FallbackPaymentMethod
realizes: REQ-PAY-015

| Field | Type | Constraints |
|---|---|---|
| paymentId | uuid | required |

---

### RecordPaymentFailure
realizes: REQ-PAY-012

| Field | Type | Constraints |
|---|---|---|
| paymentId | uuid | required |
| reason | string | maxLength(500) |

---

### ReleasePaymentHold
realizes: REQ-PAY-031

| Field | Type | Constraints |
|---|---|---|
| paymentId | uuid | required |

---

### ProcessPartialRefund
realizes: REQ-PAY-032

| Field | Type | Constraints |
|---|---|---|
| paymentId | uuid | required |
| refundAmount | Money | required |

---

### ProcessFullRefund
realizes: REQ-PAY-031

| Field | Type | Constraints |
|---|---|---|
| paymentId | uuid | required |

---

### AddPaymentMethod
realizes: REQ-PAY-015

| Field | Type | Constraints |
|---|---|---|
| riderId | uuid | required |
| paymentMethod | PaymentMethodInfo | required |

---

### SettleDebt
realizes: REQ-PAY-013

| Field | Type | Constraints |
|---|---|---|
| riderId | uuid | required |
| amount | Money | required |

---

### GrantPromotionalCredit
realizes: REQ-PAY-034

| Field | Type | Constraints |
|---|---|---|
| riderId | uuid | required |
| amount | Money | required |
| reason | string | maxLength(200) |
| expiresAt | datetime | required, future |

---

### ApplyPromotionalCredit
realizes: REQ-PAY-034

| Field | Type | Constraints |
|---|---|---|
| creditId | uuid | required |
| rideId | uuid | required |
| appliedAmount | Money | required |

---

### ExpirePromotionalCredit
realizes: REQ-PAY-035

| Field | Type | Constraints |
|---|---|---|
| creditId | uuid | required |

---

### VoidPromotionalCredit
realizes: REQ-PAY-035

| Field | Type | Constraints |
|---|---|---|
| creditId | uuid | required |

---

### CreditDriverEarnings
realizes: REQ-PAY-020, REQ-PAY-021

| Field | Type | Constraints |
|---|---|---|
| driverId | uuid | required |
| rideId | uuid | required |
| fareAmount | Money | required |
| commissionAmount | Money | required |
| driverEarnings | Money | required |

---

### ProcessWeeklyPayout
realizes: REQ-PAY-022, REQ-PAY-024

| Field | Type | Constraints |
|---|---|---|
| driverId | uuid | required |
| minimumThreshold | Money | required |

---

### CompletePayout
realizes: REQ-PAY-022

| Field | Type | Constraints |
|---|---|---|
| driverId | uuid | required |
| transferredAmount | Money | required |

---

### ProcessInstantPayout
realizes: REQ-PAY-023, REQ-PAY-024

| Field | Type | Constraints |
|---|---|---|
| driverId | uuid | required |
| minimumThreshold | Money | required |
| instantPayoutFee | Money | required |

---

### DeductDriverBalance
realizes: REQ-PAY-033

| Field | Type | Constraints |
|---|---|---|
| driverId | uuid | required |
| rideId | uuid | required |
| amount | Money | required |

---

### RequestRefund
realizes: REQ-PAY-030

| Field | Type | Constraints |
|---|---|---|
| rideId | uuid | required |
| riderId | uuid | required |
| paymentId | uuid | required |
| driverId | uuid | required |
| requestedAmount | Money | required |
| reason | string | maxLength(500) |

---

### BeginRefundReview
realizes: REQ-PAY-030

| Field | Type | Constraints |
|---|---|---|
| refundRequestId | uuid | required |

---

### ApproveRefund
realizes: REQ-PAY-032, REQ-PAY-033

| Field | Type | Constraints |
|---|---|---|
| refundRequestId | uuid | required |
| approvedAmount | Money | required |
| faultType | RefundFaultType | required |
| reviewerNotes | string | optional, maxLength(1000) |

---

### RejectRefund
realizes: REQ-PAY-030

| Field | Type | Constraints |
|---|---|---|
| refundRequestId | uuid | required |
| reviewerNotes | string | optional, maxLength(1000) |

---

### ExecuteRefund
realizes: REQ-PAY-032

| Field | Type | Constraints |
|---|---|---|
| refundRequestId | uuid | required |

---

### GenerateReceipt
realizes: REQ-PAY-040

| Field | Type | Constraints |
|---|---|---|
| rideId | uuid | required |
| riderId | uuid | required |
| driverId | uuid | required |
| paymentId | uuid | required |
| fareBreakdown | FareBreakdown | required |
| routeSummary | string | maxLength(2000) |
| driverName | string | maxLength(200) |
| driverLicensePlate | string | maxLength(20) |
| paymentMethodUsed | PaymentMethodInfo | required |

---

### CorrectReceipt
realizes: REQ-PAY-042

| Field | Type | Constraints |
|---|---|---|
| paymentId | uuid | required |
| refundAmount | Money | required |

---

### ComputeFareEstimate
realizes: REQ-PAY-001

| Field | Type | Constraints |
|---|---|---|
| pickupLocation | string | required |
| dropoffLocation | string | required |
| rideType | string | required |
| distanceKm | decimal | required, min(0) |
| estimatedMinutes | decimal | required, min(0) |
| fareParameters | FareParameters | required |

---

### ComputeFinalFare
realizes: REQ-PAY-002

| Field | Type | Constraints |
|---|---|---|
| rideId | uuid | required |
| actualDistanceKm | decimal | required, min(0) |
| actualMinutes | decimal | required, min(0) |
| fareParameters | FareParameters | required |
| tolls | Money | optional |
| promotionDiscount | Money | optional |

---

### ComputeCancellationFee
realizes: REQ-PAY-005

| Field | Type | Constraints |
|---|---|---|
| rideId | uuid | required |
| minutesSinceAssignment | decimal | required, min(0) |
| cancellationPolicy | string | required |

---

## Events

### PaymentAuthorized
realizes: REQ-PAY-011

| Field | Type |
|---|---|
| paymentId | uuid |
| rideId | uuid |
| riderId | uuid |
| amount | Money |
| authorizedAt | datetime |

---

### PaymentCaptured
realizes: REQ-PAY-010

| Field | Type |
|---|---|
| paymentId | uuid |
| rideId | uuid |
| riderId | uuid |
| amount | Money |
| fareBreakdown | FareBreakdown |
| capturedAt | datetime |

---

### PaymentRetryAttempted
realizes: REQ-PAY-014

| Field | Type |
|---|---|
| paymentId | uuid |
| retryCount | int |
| attemptedAt | datetime |

---

### PaymentRetryExhausted
realizes: REQ-PAY-014, REQ-PAY-015

| Field | Type |
|---|---|
| paymentId | uuid |
| totalRetries | int |
| exhaustedAt | datetime |

---

### PaymentMethodFallback
realizes: REQ-PAY-015

| Field | Type |
|---|---|
| paymentId | uuid |
| newPaymentMethodId | uuid |
| attemptedAt | datetime |

---

### AllPaymentMethodsExhausted
realizes: REQ-PAY-012

| Field | Type |
|---|---|
| paymentId | uuid |
| reason | string |
| exhaustedAt | datetime |

---

### PaymentFailed
realizes: REQ-PAY-012

| Field | Type |
|---|---|
| paymentId | uuid |
| rideId | uuid |
| riderId | uuid |
| amount | Money |
| reason | string |
| failedAt | datetime |

---

### PaymentHoldReleased
realizes: REQ-PAY-031

| Field | Type |
|---|---|
| paymentId | uuid |
| rideId | uuid |
| riderId | uuid |
| amount | Money |
| releasedAt | datetime |

---

### PartialRefundProcessed
realizes: REQ-PAY-032

| Field | Type |
|---|---|
| paymentId | uuid |
| rideId | uuid |
| riderId | uuid |
| refundAmount | Money |
| refundedAt | datetime |

---

### FullRefundProcessed
realizes: REQ-PAY-031

| Field | Type |
|---|---|
| paymentId | uuid |
| rideId | uuid |
| riderId | uuid |
| refundAmount | Money |
| refundedAt | datetime |

---

### PaymentMethodAdded
realizes: REQ-PAY-015

| Field | Type |
|---|---|
| riderId | uuid |
| paymentMethodId | uuid |
| addedAt | datetime |

---

### DebtSettled
realizes: REQ-PAY-013

| Field | Type |
|---|---|
| riderId | uuid |
| amount | Money |
| settledAt | datetime |

---

### PromotionalCreditGranted
realizes: REQ-PAY-034

| Field | Type |
|---|---|
| creditId | uuid |
| riderId | uuid |
| amount | Money |
| expiresAt | datetime |
| grantedAt | datetime |

---

### PromotionalCreditApplied
realizes: REQ-PAY-034

| Field | Type |
|---|---|
| creditId | uuid |
| riderId | uuid |
| appliedAmount | Money |
| remainingAmount | Money |
| rideId | uuid |
| appliedAt | datetime |

---

### PromotionalCreditExpired
realizes: REQ-PAY-035

| Field | Type |
|---|---|
| creditId | uuid |
| riderId | uuid |
| amount | Money |
| expiredAt | datetime |

---

### PromotionalCreditVoided
realizes: REQ-PAY-035

| Field | Type |
|---|---|
| creditId | uuid |
| riderId | uuid |
| amount | Money |
| voidedAt | datetime |

---

### DriverEarningsCredited
realizes: REQ-PAY-020, REQ-PAY-021

| Field | Type |
|---|---|
| driverId | uuid |
| rideId | uuid |
| fareAmount | Money |
| commissionDeducted | Money |
| driverEarnings | Money |
| newBalance | Money |
| creditedAt | datetime |

---

### WeeklyPayoutInitiated
realizes: REQ-PAY-022

| Field | Type |
|---|---|
| driverId | uuid |
| amount | Money |
| initiatedAt | datetime |

---

### PayoutCompleted
realizes: REQ-PAY-022

| Field | Type |
|---|---|
| driverId | uuid |
| amount | Money |
| payoutType | PayoutType |
| completedAt | datetime |

---

### InstantPayoutProcessed
realizes: REQ-PAY-023

| Field | Type |
|---|---|
| driverId | uuid |
| grossAmount | Money |
| fee | Money |
| netAmount | Money |
| payoutType | PayoutType |
| processedAt | datetime |

---

### BankTransferCompleted
realizes: REQ-PAY-022

External event from BankTransferService infrastructure.

| Field | Type |
|---|---|
| driverId | uuid |
| transferredAmount | Money |
| completedAt | datetime |

---

### DriverBalanceDeducted
realizes: REQ-PAY-033

| Field | Type |
|---|---|
| driverId | uuid |
| rideId | uuid |
| amount | Money |
| reason | string |
| deductedAt | datetime |

---

### RefundRequested
realizes: REQ-PAY-030

| Field | Type |
|---|---|
| refundRequestId | uuid |
| rideId | uuid |
| riderId | uuid |
| requestedAmount | Money |
| requestedAt | datetime |

---

### RefundReviewStarted
realizes: REQ-PAY-030

| Field | Type |
|---|---|
| refundRequestId | uuid |
| startedAt | datetime |

---

### RefundApproved
realizes: REQ-PAY-032, REQ-PAY-033

| Field | Type |
|---|---|
| refundRequestId | uuid |
| rideId | uuid |
| riderId | uuid |
| paymentId | uuid |
| approvedAmount | Money |
| faultType | RefundFaultType |
| approvedAt | datetime |

---

### RefundRejected
realizes: REQ-PAY-030

| Field | Type |
|---|---|
| refundRequestId | uuid |
| rideId | uuid |
| riderId | uuid |
| rejectedAt | datetime |

---

### RefundExecuted
realizes: REQ-PAY-032

| Field | Type |
|---|---|
| refundRequestId | uuid |
| paymentId | uuid |
| amount | Money |
| faultType | RefundFaultType |
| processedAt | datetime |

---

### ReceiptGenerated
realizes: REQ-PAY-040

| Field | Type |
|---|---|
| receiptId | uuid |
| rideId | uuid |
| riderId | uuid |
| generatedAt | datetime |

---

### ReceiptCorrected
realizes: REQ-PAY-042

| Field | Type |
|---|---|
| receiptId | uuid |
| rideId | uuid |
| riderId | uuid |
| originalTotal | Money |
| adjustedTotal | Money |
| refundAmount | Money |
| correctedAt | datetime |

---

### RideCancelledBySystem
realizes: REQ-PAY-031

External event from Ride Management BC.

| Field | Type |
|---|---|
| rideId | uuid |
| paymentId | uuid |
| reason | string |
| cancelledAt | datetime |

---

### CreditExpiryReached
realizes: REQ-PAY-035

**This is now modeled as a temporal event** — see Temporal Events section below.

---

## Temporal Events

```domain
// =============================================================================
// Temporal Events — time-triggered domain facts
// =============================================================================

// realizes: REQ-PAY-035
// Fires when a promotional credit reaches its expiry date.
// Replaces the previous "Scheduler-triggered event" modeling.
temporal event CreditExpiryReached {
    trigger : absolute
    instant : credit.expiresAt
    guard   : credit.status = active
    // If the credit was already applied or voided, the guard is false → suppressed
}

// realizes: REQ-PAY-022
// Fires every Monday at midnight UTC to trigger the weekly payout cycle.
temporal event WeeklyPayoutCycleDue {
    trigger  : recurring
    schedule : "0 0 * * MON"       // every Monday at 00:00 UTC
    guard    : true                 // always fires on schedule
}
```

### Temporal event → reaction → command chains

| Temporal Event | Triggers Policy | Policy Effects Command |
|---|---|---|
| `CreditExpiryReached` | `ExpirePromotionalCreditsOnSchedule` | `ExpirePromotionalCredit` |
| `WeeklyPayoutCycleDue` | `initiateWeeklyPayouts` | `ProcessWeeklyPayout` (for each eligible driver) |

```domain
// realizes: REQ-PAY-035
// Already defined in Policies section as ExpirePromotionalCreditsOnSchedule.
// Trigger updated from "scheduled event" to temporal event CreditExpiryReached.

// realizes: REQ-PAY-022
reaction initiateWeeklyPayouts {
    trigger : WeeklyPayoutCycleDue
    guard   : true
    effect  : ProcessWeeklyPayout { for each DriverBalance where balance > minimumPayoutThreshold }
    :: "Weekly payout cycle — transfer accumulated balances to drivers"
}
```

---

## Queries

### GetFareEstimate
realizes: REQ-PAY-001

Returns the estimated fare breakdown for a prospective ride.

| Parameter | Type |
|---|---|
| pickupLocation | string |
| dropoffLocation | string |
| rideType | string |

Returns: `FareBreakdown`

---

### GetPaymentByRide
realizes: REQ-PAY-010

Returns the payment record for a given ride.

| Parameter | Type |
|---|---|
| rideId | uuid |

Returns: `Payment`

---

### GetFareBreakdown
realizes: REQ-PAY-004

Returns the detailed fare breakdown for a completed ride payment.

| Parameter | Type |
|---|---|
| paymentId | uuid |

Returns: `FareBreakdown`

---

### GetDriverBalance
realizes: REQ-PAY-020

Returns the current balance and earnings summary for a driver.

| Parameter | Type |
|---|---|
| driverId | uuid |

Returns: `DriverBalance`

---

### GetDriverPayoutHistory
realizes: REQ-PAY-022, REQ-PAY-023

Returns the list of completed payouts for a driver.

| Parameter | Type |
|---|---|
| driverId | uuid |
| fromDate | datetime |
| toDate | datetime |

Returns: `list<PayoutDetails>`

---

### GetRiderOutstandingDebt
realizes: REQ-PAY-013

Returns the rider's current outstanding debt amount.

| Parameter | Type |
|---|---|
| riderId | uuid |

Returns: `Money`

---

### GetRefundRequest
realizes: REQ-PAY-030

Returns a refund request by its identifier.

| Parameter | Type |
|---|---|
| refundRequestId | uuid |

Returns: `RefundRequest`

---

### FindPendingRefundRequests
realizes: REQ-PAY-030

Returns all refund requests in the review queue (pending or under review).

| Parameter | Type |
|---|---|
| status | RefundRequestStatus | optional |
| page | int |
| pageSize | int |

Returns: `list<RefundRequest>`

---

### GetReceipt
realizes: REQ-PAY-040

Returns the receipt for a given ride.

| Parameter | Type |
|---|---|
| rideId | uuid |

Returns: `Receipt`

---

### GetRiderPromotionalCredits
realizes: REQ-PAY-034

Returns all active promotional credits for a rider.

| Parameter | Type |
|---|---|
| riderId | uuid |

Returns: `list<PromotionalCredit>`

---

### GetMonthlyInvoice
realizes: REQ-PAY-041

Returns a consolidated monthly invoice for a business account.

| Parameter | Type |
|---|---|
| businessAccountId | uuid |
| month | int |
| year | int |

Returns: `MonthlyInvoice`

---

## Domain Services

### FareCalculationService
realizes: REQ-PAY-001, REQ-PAY-002, REQ-PAY-003, REQ-PAY-004, REQ-PAY-005

Stateless service that computes fare estimates, final fares, and cancellation fees. Enforces minimum fare and produces fare breakdowns.

**Operations:**

#### computeEstimate(distanceKm: decimal, estimatedMinutes: decimal, fareParameters: FareParameters): FareBreakdown
realizes: REQ-PAY-001, REQ-PAY-003, REQ-PAY-004

"Compute an upfront fare estimate for a prospective ride."

```domain
baseFare = fareParameters.baseFare
distanceCharge = fareParameters.perKmRate.amount * distanceKm
timeCharge = fareParameters.perMinuteRate.amount * estimatedMinutes
surgeCharge = (baseFare.amount + distanceCharge + timeCharge) * (fareParameters.surgeMultiplier - 1)
rawTotal = baseFare.amount + distanceCharge + timeCharge + surgeCharge

// REQ-PAY-003: enforce minimum fare
total = max(rawTotal, fareParameters.minimumFare.amount)

returns FareBreakdown {
    baseFare = fareParameters.baseFare
    distanceCharge = Money { amount = distanceCharge, currency = fareParameters.baseFare.currency }
    timeCharge = Money { amount = timeCharge, currency = fareParameters.baseFare.currency }
    surgeCharge = Money { amount = surgeCharge, currency = fareParameters.baseFare.currency }
    tolls = Money { amount = 0, currency = fareParameters.baseFare.currency }
    promotionDiscount = Money { amount = 0, currency = fareParameters.baseFare.currency }
    total = Money { amount = total, currency = fareParameters.baseFare.currency }
}
```

---

#### computeFinalFare(actualDistanceKm: decimal, actualMinutes: decimal, fareParameters: FareParameters, tolls: Money, promotionDiscount: Money): FareBreakdown
realizes: REQ-PAY-002, REQ-PAY-003, REQ-PAY-004

"Compute the final fare after ride completion using actual distance and duration."

```domain
baseFare = fareParameters.baseFare
distanceCharge = fareParameters.perKmRate.amount * actualDistanceKm
timeCharge = fareParameters.perMinuteRate.amount * actualMinutes
surgeCharge = (baseFare.amount + distanceCharge + timeCharge) * (fareParameters.surgeMultiplier - 1)
rawTotal = baseFare.amount + distanceCharge + timeCharge + surgeCharge + tolls.amount - promotionDiscount.amount

// REQ-PAY-003: enforce minimum fare
total = max(rawTotal, fareParameters.minimumFare.amount)

returns FareBreakdown {
    baseFare = fareParameters.baseFare
    distanceCharge = Money { amount = distanceCharge, currency = fareParameters.baseFare.currency }
    timeCharge = Money { amount = timeCharge, currency = fareParameters.baseFare.currency }
    surgeCharge = Money { amount = surgeCharge, currency = fareParameters.baseFare.currency }
    tolls = tolls
    promotionDiscount = promotionDiscount
    total = Money { amount = total, currency = fareParameters.baseFare.currency }
}
```

---

#### computeCancellationFee(minutesSinceAssignment: decimal, cancellationPolicy: string): Money
realizes: REQ-PAY-005

"Compute the cancellation fee based on elapsed time and the applicable cancellation policy."

```domain
// NOTE: cancellation policy details (grace period, fee tiers) are configuration-driven
// Typical: no fee if cancelled within 2 minutes, flat fee otherwise
returns Money { amount = computedFee, currency = "USD" }
```

---

#### computeDriverEarnings(fareAmount: Money, commissionRate: CommissionRate): Money
realizes: REQ-PAY-020, REQ-PAY-021

"Compute driver earnings by deducting the platform commission from the fare."

```domain
commissionAmount = fareAmount.amount * (commissionRate.percentage / 100)
driverEarnings = fareAmount.amount - commissionAmount

returns Money { amount = driverEarnings, currency = fareAmount.currency }
```

---

## Policies

### AutoApplyPromotionalCredit
realizes: REQ-PAY-034

**Trigger:** PaymentAuthorized
**Guard:** RiderAccount has at least one active PromotionalCredit not yet expired.
**Effect:** ApplyPromotionalCredit — apply the oldest active credit to the fare, reducing the capture amount.

---

### RecordDebtOnPaymentFailure
realizes: REQ-PAY-012

**Trigger:** PaymentFailed
**Guard:** Payment.debtRecorded = true.
**Effect:** Notification BC is invoked to notify the rider of the outstanding debt and available settlement options.

---

### BlockNewRidesOnDebt
realizes: REQ-PAY-013

**Trigger:** AuthorizePayment (precondition)
**Guard:** RiderAccount.outstandingDebt.amount > 0.
**Effect:** Reject the authorization — the rider must settle the debt before requesting a new ride.

---

### AutoRefundOnSystemCancellation
realizes: REQ-PAY-031

**Trigger:** RideCancelledBySystem (external event from Ride Management)
**Guard:** Payment exists and status = authorized.
**Effect:** ReleasePaymentHold — release the authorization hold and, if a charge occurred, issue a full refund.

---

### CreditDriverAfterCapture
realizes: REQ-PAY-020, REQ-PAY-021

**Trigger:** PaymentCaptured
**Guard:** Always fires.
**Effect:** CreditDriverEarnings — compute driver earnings (fare minus commission) and credit the driver's balance.

---

### DeductDriverOnFaultRefund
realizes: REQ-PAY-033

**Trigger:** RefundApproved where faultType = driverFault.
**Guard:** RefundRequest.faultType = driverFault.
**Effect:** DeductDriverBalance — deduct the refund amount from the driver's available balance.

---

### GenerateReceiptAfterCapture
realizes: REQ-PAY-040

**Trigger:** PaymentCaptured
**Guard:** Always fires.
**Effect:** GenerateReceipt — create a receipt with fare breakdown, route, driver details, and payment method.

---

### CorrectReceiptAfterRefund
realizes: REQ-PAY-042

**Trigger:** RefundExecuted
**Guard:** Receipt exists for the payment.
**Effect:** CorrectReceipt — generate a corrected receipt reflecting the adjusted fare.

---

### ExpirePromotionalCreditsOnSchedule
realizes: REQ-PAY-035

**Trigger:** CreditExpiryReached (scheduled event)
**Guard:** PromotionalCredit.status = active AND PromotionalCredit.expiresAt <= now().
**Effect:** ExpirePromotionalCredit — void the credit and remove it from the rider's available balance.

---

### RetryPaymentOnTransientFailure
realizes: REQ-PAY-014

**Trigger:** PaymentRetryAttempted (when capture fails with transient error)
**Guard:** Payment.retryCount < 3.
**Effect:** RetryPayment — retry the charge with exponential backoff (infrastructure-managed delay).

---

### FallbackOnRetryExhaustion
realizes: REQ-PAY-015

**Trigger:** PaymentRetryExhausted
**Guard:** RiderAccount has additional active payment methods.
**Effect:** FallbackPaymentMethod — switch to the next active payment method and reset retry count.

---

## Infrastructure Services

### PaymentGateway
realizes: REQ-PAY-010, REQ-PAY-011, REQ-PAY-014, REQ-PAY-015, REQ-PAY-031, REQ-PAY-032

External payment processor adapter (Stripe, Braintree, Adyen, etc.). Handles authorization holds, charge captures, refunds, and payment method validation.

**Operations:**

| Operation | Signature | Description |
|---|---|---|
| placeHold | (paymentMethod: PaymentMethodInfo, amount: Money): void | Place an authorization hold on the rider's payment method for the estimated fare. |
| captureCharge | (paymentMethod: PaymentMethodInfo, amount: Money): void | Capture (finalize) a charge on the rider's payment method. |
| releaseHold | (paymentMethod: PaymentMethodInfo, amount: Money): void | Release a previously placed authorization hold without charging. |
| refund | (paymentMethod: PaymentMethodInfo, amount: Money): void | Refund a specified amount to the rider's original payment method. |
| validatePaymentMethod | (paymentMethod: PaymentMethodInfo): boolean | Verify that a payment method is valid and active with the payment processor. |

---

### BankTransferService
realizes: REQ-PAY-022, REQ-PAY-023

External banking adapter for driver payouts. Handles ACH transfers, wire transfers, and instant transfer providers.

**Operations:**

| Operation | Signature | Description |
|---|---|---|
| transferToBank | (bankAccount: BankAccount, amount: Money): void | Initiate a bank transfer of the specified amount to the driver's registered bank account. Publishes BankTransferCompleted on success. |
| getTransferStatus | (transferId: uuid): string | Query the status of a pending bank transfer. |

---

### InvoicingService
realizes: REQ-PAY-041

External or internal invoicing adapter for generating consolidated monthly invoices for business accounts.

**Operations:**

| Operation | Signature | Description |
|---|---|---|
| generateMonthlyInvoice | (businessAccountId: uuid, month: int, year: int): MonthlyInvoice | Generate a consolidated invoice covering all rides for a business account in the given month. |

---

## Requirements Traceability Matrix

| Requirement | Realized By |
|---|---|
| REQ-PAY-001 | FareCalculationService.computeEstimate, FareParameters, FareBreakdown, GetFareEstimate, ComputeFareEstimate |
| REQ-PAY-002 | FareCalculationService.computeFinalFare, CapturePayment, ComputeFinalFare |
| REQ-PAY-003 | FareCalculationService.computeEstimate, FareCalculationService.computeFinalFare (minimum fare enforcement) |
| REQ-PAY-004 | FareBreakdown, FareCalculationService, GetFareBreakdown |
| REQ-PAY-005 | FareCalculationService.computeCancellationFee, ComputeCancellationFee |
| REQ-PAY-010 | Payment, CapturePayment, PaymentCaptured, PaymentGateway.captureCharge |
| REQ-PAY-011 | Payment, AuthorizePayment, PaymentAuthorized, PaymentGateway.placeHold |
| REQ-PAY-012 | Payment (RecordPaymentFailure), RiderAccount (outstandingDebt), PaymentFailed, RecordDebtOnPaymentFailure |
| REQ-PAY-013 | RiderAccount (outstandingDebt), riderHasNoOutstandingDebt precondition, BlockNewRidesOnDebt, SettleDebt |
| REQ-PAY-014 | Payment (RetryPayment), retryLimitNotExceeded precondition, RetryPaymentOnTransientFailure |
| REQ-PAY-015 | Payment (FallbackPaymentMethod), RiderAccount (paymentMethods), FallbackOnRetryExhaustion |
| REQ-PAY-020 | DriverBalance (CreditDriverEarnings), FareCalculationService.computeDriverEarnings, CreditDriverAfterCapture |
| REQ-PAY-021 | CommissionRate, FareCalculationService.computeDriverEarnings, DriverBalance (CreditDriverEarnings) |
| REQ-PAY-022 | DriverBalance (ProcessWeeklyPayout, CompletePayout), PayoutCompleted, BankTransferService |
| REQ-PAY-023 | DriverBalance (ProcessInstantPayout), InstantPayoutProcessed, BankTransferService |
| REQ-PAY-024 | balanceExceedsPayoutMinimum precondition, ProcessWeeklyPayout, ProcessInstantPayout |
| REQ-PAY-030 | RefundRequest (RequestRefund, BeginRefundReview, RejectRefund), FindPendingRefundRequests |
| REQ-PAY-031 | Payment (ReleasePaymentHold, ProcessFullRefund), AutoRefundOnSystemCancellation |
| REQ-PAY-032 | Payment (ProcessPartialRefund), RefundRequest (ApproveRefund, ExecuteRefund), PartialRefundProcessed |
| REQ-PAY-033 | DriverBalance (DeductDriverBalance), RefundRequest (faultType = driverFault), DeductDriverOnFaultRefund |
| REQ-PAY-034 | PromotionalCredit (GrantPromotionalCredit, ApplyPromotionalCredit), AutoApplyPromotionalCredit |
| REQ-PAY-035 | PromotionalCredit (ExpirePromotionalCredit, VoidPromotionalCredit), ExpirePromotionalCreditsOnSchedule |
| REQ-PAY-040 | Receipt (GenerateReceipt), GenerateReceiptAfterCapture, GetReceipt |
| REQ-PAY-041 | InvoicingService.generateMonthlyInvoice, GetMonthlyInvoice |
| REQ-PAY-042 | Receipt (CorrectReceipt), CorrectReceiptAfterRefund, ReceiptCorrected |

---

## Concrete syntax (`.domain` DSL) {#dsl}

The full `.domain` file that formalizes everything above as Specy DSL. Entity declarations, value types, commands, events, invariants, preconditions, postconditions, and reactions appear in parse order.

```domain
module Payment
uses module RideManagement   // consumes RideCancelledBySystem event
uses module DriverManagement // reads driver bank account details via ACL

// =============================================================================
// Enums
// =============================================================================

// source: payment.model.md
enum Currency {
    usd
    eur
    gbp
}

// source: payment.model.md
enum PaymentStatus {
    authorized
    captured
    failed
    partiallyRefunded
    fullyRefunded
}

// source: payment.model.md
enum PaymentMethodType {
    creditCard
    debitCard
    paypal
    applePay
    googlePay
}

// source: payment.model.md
enum RefundRequestStatus {
    pending
    underReview
    approved
    rejected
    processed
}

// source: payment.model.md
enum RefundFaultType {
    driverFault
    platformFault
    disputed
}

// source: payment.model.md
enum PromotionalCreditStatus {
    active
    applied
    expired
    voided
}

// source: payment.model.md
enum PayoutType {
    weekly
    instant
}

// source: payment.model.md
enum ReceiptStatus {
    generated
    corrected
}

// =============================================================================
// Value Objects
// =============================================================================

// source: payment.model.md
value Money {
    fields {
        amount : decimal min(0)
        currency : string maxLength(3) default("USD")
    }
    invariants {
        nonNegativeAmount :: "A monetary amount must not be negative" {
            amount >= 0
        }
    }
}

// source: payment.model.md
value FareBreakdown {
    fields {
        baseFare : Money
        distanceCharge : Money
        timeCharge : Money
        surgeCharge : Money
        tolls : Money
        promotionDiscount : Money
        cancellationFee : Money optional
        total : Money
    }
    invariants {
        totalConsistency :: "Total must equal the sum of all components minus promotions" {
            total.amount = baseFare.amount + distanceCharge.amount + timeCharge.amount + surgeCharge.amount + tolls.amount - promotionDiscount.amount + cancellationFee.amount
        }
    }
}

// source: payment.model.md
value CommissionRate {
    fields {
        percentage : decimal min(0) max(100)
    }
    invariants {
        validPercentage :: "Commission rate must be between 0 and 100" {
            percentage >= 0 and percentage <= 100
        }
    }
}

// source: payment.model.md
value FareParameters {
    fields {
        baseFare : Money
        perKmRate : Money
        perMinuteRate : Money
        surgeMultiplier : decimal min(1.0) default("1.0")
        minimumFare : Money
    }
}

// source: payment.model.md
value PaymentMethodInfo {
    fields {
        paymentMethodId : uuid
        type : PaymentMethodType
        last4 : string maxLength(4)
        isDefault : boolean
        priority : int min(1)
    }
}

// source: payment.model.md
value PayoutDetails {
    fields {
        payoutId : uuid
        amount : Money
        fee : Money
        netAmount : Money
        transferredAt : datetime
    }
    invariants {
        netAmountConsistency :: "Net amount must equal amount minus fee" {
            netAmount.amount = amount.amount - fee.amount
        }
    }
}

// NOTE: BankAccount not modelled in this context — referenced from Driver Management

// =============================================================================
// Services
// =============================================================================

// source: payment.model.md
service FareCalculationService {
    operations {
        computeEstimate(distanceKm: decimal, estimatedMinutes: decimal, fareParameters: FareParameters) : FareBreakdown
            :: "Compute an upfront fare estimate for a prospective ride" {
            returns FareBreakdown
        }

        computeFinalFare(actualDistanceKm: decimal, actualMinutes: decimal, fareParameters: FareParameters, tolls: Money, promotionDiscount: Money) : FareBreakdown
            :: "Compute the final fare after ride completion using actual distance and duration" {
            returns FareBreakdown
        }

        computeCancellationFee(minutesSinceAssignment: decimal, cancellationPolicy: string) : Money
            :: "Compute the cancellation fee based on elapsed time and the applicable cancellation policy" {
            // NOTE: cancellation policy details (grace period, fee tiers) are configuration-driven
            returns Money
        }

        computeDriverEarnings(fareAmount: Money, commissionRate: CommissionRate) : Money
            :: "Compute driver earnings by deducting the platform commission from the fare" {
            returns Money
        }
    }
}

// =============================================================================
// Infrastructure Services
// =============================================================================

// source: payment.model.md
service PaymentGateway {
    operations {
        placeHold(paymentMethod: PaymentMethodInfo, amount: Money) : void
            :: "Place an authorization hold on the rider's payment method" {
        }
        captureCharge(paymentMethod: PaymentMethodInfo, amount: Money) : void
            :: "Capture a charge on the rider's payment method" {
        }
        releaseHold(paymentMethod: PaymentMethodInfo, amount: Money) : void
            :: "Release a previously placed authorization hold without charging" {
        }
        refund(paymentMethod: PaymentMethodInfo, amount: Money) : void
            :: "Refund a specified amount to the rider's original payment method" {
        }
        validatePaymentMethod(paymentMethod: PaymentMethodInfo) : boolean
            :: "Verify that a payment method is valid and active" {
        }
    }
}

// source: payment.model.md
service BankTransferService {
    operations {
        transferToBank(bankAccount: string, amount: Money) : void
            :: "Initiate a bank transfer to the driver's registered bank account" {
            // NOTE: bankAccount type simplified — actual type from Driver Management
        }
        getTransferStatus(transferId: uuid) : string
            :: "Query the status of a pending bank transfer" {
        }
    }
}

// source: payment.model.md
service InvoicingService {
    operations {
        generateMonthlyInvoice(businessAccountId: uuid, month: int, year: int) : string
            :: "Generate a consolidated invoice for a business account" {
            // NOTE: returns MonthlyInvoice (not modelled)
        }
    }
}

// source: payment.model.md
service NotificationService {
    operations {
        notifyRiderOfDebt(riderId: uuid, amount: Money) : void
            :: "Notify the rider that a payment has failed and debt has been recorded" {
        }
    }
}

// =============================================================================
// Entities
// =============================================================================

// source: payment.model.md
entity Payment :: "A financial transaction for a ride" {
    identifier id : UUID
    fields {
        rideId : uuid immutable
        riderId : uuid immutable
        status : PaymentStatus default("authorized")
        estimatedAmount : Money
        finalAmount : Money optional
        fareBreakdown : FareBreakdown optional
        paymentMethodUsed : PaymentMethodInfo
        refundedAmount : Money optional
        retryCount : int default("0") min(0) max(3)
        debtRecorded : boolean default("false")
        authorizedAt : datetime immutable
        capturedAt : datetime optional
        failedAt : datetime optional
        failureReason : string optional maxLength(500)
        createdAt : datetime immutable
    }
    references {
        riderAccount : RiderAccount 1..1
    }

    invariants {
        finalAmountNonNegative :: "Final amount must not be negative" {
            if finalAmount is defined { finalAmount.amount >= 0 }
        }
        refundDoesNotExceedCapture :: "Refunded amount must not exceed captured amount" {
            if refundedAmount is defined and finalAmount is defined { refundedAmount.amount <= finalAmount.amount }
        }
    }

    operations {
        "Authorize payment for ride" on AuthorizePayment {
            resolves RiderAccount from authorizePayment.riderId

            precondition riderHasNoOutstandingDebt :: "Rider must not have outstanding debt to authorize new payments (formalizes BlockNewRidesOnDebt)" {
                RiderAccount.outstandingDebt.amount = 0
            }

            creates Payment {
                rideId = authorizePayment.rideId
                riderId = authorizePayment.riderId
                status = authorized
                estimatedAmount = authorizePayment.estimatedAmount
                paymentMethodUsed = RiderAccount.defaultPaymentMethod
                authorizedAt = now()
            }

            postcondition paymentStartsAuthorized :: "A freshly authorized payment is in authorized status with the estimated amount recorded" {
                state_after.status = authorized
                state_after.estimatedAmount = authorizePayment.estimatedAmount
                state_after.authorizedAt is defined
            }

            PaymentGateway.placeHold(Payment.paymentMethodUsed, Payment.estimatedAmount)

            emits PaymentAuthorized {
                paymentId = Payment.id
                rideId = Payment.rideId
                riderId = Payment.riderId
                amount = Payment.estimatedAmount
                authorizedAt = Payment.authorizedAt
            }
        }

        "Capture payment after ride completion" on CapturePayment {
            resolves Payment from capturePayment.paymentId
            resolves RiderAccount from Payment.riderId

            precondition paymentMustBeAuthorized :: "Payment must be in authorized status to capture" {
                Payment.status = authorized
            }

            sets Payment {
                status = captured
                finalAmount = capturePayment.finalAmount
                fareBreakdown = capturePayment.fareBreakdown
                capturedAt = now()
            }

            postcondition paymentCaptured :: "After capture the payment records the final amount, breakdown, and a capture timestamp" {
                state_after.status = captured
                state_after.finalAmount = capturePayment.finalAmount
                state_after.fareBreakdown = capturePayment.fareBreakdown
                state_after.capturedAt is defined
            }

            PaymentGateway.captureCharge(Payment.paymentMethodUsed, Payment.finalAmount)

            emits PaymentCaptured {
                paymentId = Payment.id
                rideId = Payment.rideId
                riderId = Payment.riderId
                amount = Payment.finalAmount
                fareBreakdown = Payment.fareBreakdown
                capturedAt = Payment.capturedAt
            }
        }

        "Retry failed payment" on RetryPayment {
            resolves Payment from retryPayment.paymentId
            resolves RiderAccount from Payment.riderId

            precondition retryLimitNotExceeded :: "Payment retry count must not exceed 3" {
                Payment.retryCount < 3
            }

            sets Payment {
                retryCount = Payment.retryCount + 1
            }

            postcondition retryCounterIncremented :: "Retry count advances by one" {
                state_after.retryCount = state_before.retryCount + 1
            }

            PaymentGateway.captureCharge(Payment.paymentMethodUsed, Payment.finalAmount)

            emits PaymentRetryAttempted {
                paymentId = Payment.id
                retryCount = Payment.retryCount
                attemptedAt = now()
            }
        }

        "Fall back to next payment method" on FallbackPaymentMethod {
            resolves Payment from fallbackPaymentMethod.paymentId
            resolves RiderAccount from Payment.riderId

            sets Payment {
                paymentMethodUsed = RiderAccount.nextActivePaymentMethod(Payment.paymentMethodUsed)
                retryCount = 0
            }

            postcondition paymentMethodSwitched :: "After fallback the payment method is different and the retry count is reset to zero" {
                state_after.paymentMethodUsed != state_before.paymentMethodUsed
                state_after.retryCount = 0
            }

            PaymentGateway.captureCharge(Payment.paymentMethodUsed, Payment.finalAmount)

            emits PaymentMethodFallback {
                paymentId = Payment.id
                newPaymentMethodId = Payment.paymentMethodUsed.paymentMethodId
                attemptedAt = now()
            }
        }

        "Record payment failure" on RecordPaymentFailure {
            resolves Payment from recordPaymentFailure.paymentId
            resolves RiderAccount from Payment.riderId

            sets Payment {
                status = failed
                debtRecorded = true
                failedAt = now()
                failureReason = recordPaymentFailure.reason
            }

            sets RiderAccount {
                outstandingDebt = RiderAccount.outstandingDebt.amount + Payment.finalAmount.amount
            }

            postcondition paymentFailedAndDebtRecorded :: "Payment moves to failed with a reason; rider's outstanding debt grows by the unpaid amount" {
                state_after.status = failed
                state_after.debtRecorded = true
                state_after.failureReason is defined
            }

            emits PaymentFailed {
                paymentId = Payment.id
                rideId = Payment.rideId
                riderId = Payment.riderId
                amount = Payment.finalAmount
                reason = Payment.failureReason
                failedAt = Payment.failedAt
            }
        }

        "Release hold on system cancellation" on ReleasePaymentHold {
            resolves Payment from releasePaymentHold.paymentId

            sets Payment {
                status = fullyRefunded
                refundedAmount = Payment.estimatedAmount
            }

            postcondition holdReleasedAsFullRefund :: "A released hold leaves the payment in fullyRefunded with the estimated amount recorded as refunded" {
                state_after.status = fullyRefunded
                state_after.refundedAmount.amount = state_before.estimatedAmount.amount
            }

            PaymentGateway.releaseHold(Payment.paymentMethodUsed, Payment.estimatedAmount)

            emits PaymentHoldReleased {
                paymentId = Payment.id
                rideId = Payment.rideId
                riderId = Payment.riderId
                amount = Payment.estimatedAmount
                releasedAt = now()
            }
        }

        "Process partial refund" on ProcessPartialRefund {
            resolves Payment from processPartialRefund.paymentId

            sets Payment {
                status = partiallyRefunded
                refundedAmount = processPartialRefund.refundAmount
            }

            postcondition partialRefundRecorded :: "Payment moves to partiallyRefunded with the partial refund amount recorded" {
                state_after.status = partiallyRefunded
                state_after.refundedAmount.amount = processPartialRefund.refundAmount.amount
            }

            PaymentGateway.refund(Payment.paymentMethodUsed, processPartialRefund.refundAmount)

            emits PartialRefundProcessed {
                paymentId = Payment.id
                rideId = Payment.rideId
                riderId = Payment.riderId
                refundAmount = processPartialRefund.refundAmount
                refundedAt = now()
            }
        }

        "Process full refund" on ProcessFullRefund {
            resolves Payment from processFullRefund.paymentId

            sets Payment {
                status = fullyRefunded
                refundedAmount = Payment.finalAmount
            }

            postcondition fullRefundRecorded :: "Payment moves to fullyRefunded with the final amount recorded as refunded" {
                state_after.status = fullyRefunded
                state_after.refundedAmount.amount = state_before.finalAmount.amount
            }

            PaymentGateway.refund(Payment.paymentMethodUsed, Payment.finalAmount)

            emits FullRefundProcessed {
                paymentId = Payment.id
                rideId = Payment.rideId
                riderId = Payment.riderId
                refundAmount = Payment.finalAmount
                refundedAt = now()
            }
        }
    }

    transitions {
        [*] --> authorized on "Authorize payment for ride"
        authorized --> captured on "Capture payment after ride completion"
        authorized --> fullyRefunded on "Release hold on system cancellation"
        captured --> partiallyRefunded on "Process partial refund"
        captured --> fullyRefunded on "Process full refund"
        captured --> failed on "Record payment failure"
        authorized --> failed on "Record payment failure"
        partiallyRefunded --> fullyRefunded on "Process full refund"
    }
}

// source: payment.model.md
entity RiderAccount :: "Tracks a rider's payment methods, outstanding debt, and promotional credits" {
    identifier id : UUID
    fields {
        riderId : uuid unique immutable
        outstandingDebt : Money default("0")
        createdAt : datetime immutable
    }
    references {
        paymentMethods : PaymentMethodInfo 1..N
        promotionalCredits : PromotionalCredit 0..N
    }

    invariants {
        debtNonNegative :: "Outstanding debt must not be negative" {
            outstandingDebt.amount >= 0
        }
    }

    operations {
        "Add payment method" on AddPaymentMethod {
            resolves RiderAccount from addPaymentMethod.riderId

            sets RiderAccount {
                paymentMethods = append(RiderAccount.paymentMethods, addPaymentMethod.paymentMethod)
            }

            postcondition paymentMethodAppended :: "The new payment method is appended to the rider's list" {
                count(state_after.paymentMethods) = count(state_before.paymentMethods) + 1
            }

            emits PaymentMethodAdded {
                riderId = RiderAccount.riderId
                paymentMethodId = addPaymentMethod.paymentMethod.paymentMethodId
                addedAt = now()
            }
        }

        "Settle outstanding debt" on SettleDebt {
            resolves RiderAccount from settleDebt.riderId

            precondition hasOutstandingDebt :: "There must be a positive outstanding debt to settle" {
                RiderAccount.outstandingDebt.amount > 0
            }

            sets RiderAccount {
                outstandingDebt = Money { amount = 0, currency = RiderAccount.outstandingDebt.currency }
            }

            postcondition debtCleared :: "After settlement the rider's outstanding debt is zero" {
                state_after.outstandingDebt.amount = 0
            }

            PaymentGateway.captureCharge(RiderAccount.defaultPaymentMethod, settleDebt.amount)

            emits DebtSettled {
                riderId = RiderAccount.riderId
                amount = settleDebt.amount
                settledAt = now()
            }
        }
    }
}

// source: payment.model.md
entity PromotionalCredit :: "A time-limited credit on a rider's account" {
    identifier id : UUID
    fields {
        riderId : uuid immutable
        amount : Money
        remainingAmount : Money
        status : PromotionalCreditStatus default("active")
        reason : string maxLength(200)
        expiresAt : datetime
        appliedAt : datetime optional
        voidedAt : datetime optional
        createdAt : datetime immutable
    }

    invariants {
        remainingDoesNotExceedOriginal :: "Remaining amount must not exceed original credit amount" {
            remainingAmount.amount <= amount.amount
        }
        expiryInFuture :: "Credit expiry must be in the future at creation" {
            expiresAt > createdAt
        }
    }

    operations {
        "Grant promotional credit" on GrantPromotionalCredit {
            resolves RiderAccount from grantPromotionalCredit.riderId

            creates PromotionalCredit {
                riderId = grantPromotionalCredit.riderId
                amount = grantPromotionalCredit.amount
                remainingAmount = grantPromotionalCredit.amount
                status = active
                reason = grantPromotionalCredit.reason
                expiresAt = grantPromotionalCredit.expiresAt
            }

            postcondition creditStartsActive :: "A freshly granted credit is active with remaining equal to the granted amount" {
                state_after.status = active
                state_after.remainingAmount.amount = state_after.amount.amount
            }

            emits PromotionalCreditGranted {
                creditId = PromotionalCredit.id
                riderId = PromotionalCredit.riderId
                amount = PromotionalCredit.amount
                expiresAt = PromotionalCredit.expiresAt
                grantedAt = now()
            }
        }

        "Apply promotional credit to fare" on ApplyPromotionalCredit {
            resolves PromotionalCredit from applyPromotionalCredit.creditId

            precondition creditMustBeActive :: "Only active credits can be applied" {
                PromotionalCredit.status = active
            }
            precondition appliedAmountAvailable :: "Applied amount must not exceed remaining credit" {
                applyPromotionalCredit.appliedAmount.amount <= PromotionalCredit.remainingAmount.amount
            }

            sets PromotionalCredit {
                status = applied
                remainingAmount = PromotionalCredit.remainingAmount.amount - applyPromotionalCredit.appliedAmount.amount
                appliedAt = now()
            }

            postcondition creditDebited :: "Remaining amount decreases by exactly the applied amount; credit moves to applied" {
                state_after.status = applied
                state_after.remainingAmount.amount = state_before.remainingAmount.amount - applyPromotionalCredit.appliedAmount.amount
                state_after.appliedAt is defined
            }

            emits PromotionalCreditApplied {
                creditId = PromotionalCredit.id
                riderId = PromotionalCredit.riderId
                appliedAmount = applyPromotionalCredit.appliedAmount
                remainingAmount = PromotionalCredit.remainingAmount
                rideId = applyPromotionalCredit.rideId
                appliedAt = PromotionalCredit.appliedAt
            }
        }

        "Expire promotional credit" on ExpirePromotionalCredit {
            resolves PromotionalCredit from expirePromotionalCredit.creditId

            sets PromotionalCredit {
                status = expired
                voidedAt = now()
            }

            postcondition creditExpired :: "Credit moves to expired with an expiry timestamp" {
                state_after.status = expired
                state_after.voidedAt is defined
            }

            emits PromotionalCreditExpired {
                creditId = PromotionalCredit.id
                riderId = PromotionalCredit.riderId
                amount = PromotionalCredit.remainingAmount
                expiredAt = now()
            }
        }

        "Void promotional credit" on VoidPromotionalCredit {
            resolves PromotionalCredit from voidPromotionalCredit.creditId

            sets PromotionalCredit {
                status = voided
                voidedAt = now()
            }

            postcondition creditVoided :: "Credit moves to voided with a void timestamp" {
                state_after.status = voided
                state_after.voidedAt is defined
            }

            emits PromotionalCreditVoided {
                creditId = PromotionalCredit.id
                riderId = PromotionalCredit.riderId
                amount = PromotionalCredit.remainingAmount
                voidedAt = now()
            }
        }
    }

    transitions {
        [*] --> active on "Grant promotional credit"
        active --> applied on "Apply promotional credit to fare"
        active --> expired on "Expire promotional credit"
        active --> voided on "Void promotional credit"
    }
}

// source: payment.model.md
entity DriverBalance :: "Tracks a driver's accumulated earnings from completed rides" {
    identifier id : UUID
    fields {
        driverId : uuid unique immutable
        availableBalance : Money default("0")
        pendingBalance : Money default("0")
        totalEarnings : Money default("0")
        totalPayouts : Money default("0")
        lastPayoutAt : datetime optional
        createdAt : datetime immutable
    }
    // NOTE: bankAccount (BankAccount from DriverManagement — not modelled in this context)

    invariants {
        balanceNonNegative :: "Available balance must not be negative" {
            availableBalance.amount >= 0
        }
        earningsConsistency :: "Total earnings must equal available balance plus total payouts plus pending balance" {
            totalEarnings.amount = availableBalance.amount + totalPayouts.amount + pendingBalance.amount
        }
    }

    operations {
        "Credit driver earnings for ride" on CreditDriverEarnings {
            resolves DriverBalance from creditDriverEarnings.driverId

            sets DriverBalance {
                availableBalance = DriverBalance.availableBalance.amount + creditDriverEarnings.driverEarnings.amount
                totalEarnings = DriverBalance.totalEarnings.amount + creditDriverEarnings.driverEarnings.amount
            }

            postcondition balanceIncreasedByEarnings :: "Available balance and total earnings grow by exactly the credited amount" {
                state_after.availableBalance.amount = state_before.availableBalance.amount + creditDriverEarnings.driverEarnings.amount
                state_after.totalEarnings.amount = state_before.totalEarnings.amount + creditDriverEarnings.driverEarnings.amount
            }

            emits DriverEarningsCredited {
                driverId = DriverBalance.driverId
                rideId = creditDriverEarnings.rideId
                fareAmount = creditDriverEarnings.fareAmount
                commissionDeducted = creditDriverEarnings.commissionAmount
                driverEarnings = creditDriverEarnings.driverEarnings
                newBalance = DriverBalance.availableBalance
                creditedAt = now()
            }
        }

        "Process weekly payout" on ProcessWeeklyPayout {
            resolves DriverBalance from processWeeklyPayout.driverId

            precondition balanceExceedsPayoutMinimum :: "Driver balance must exceed the minimum payout threshold" {
                DriverBalance.availableBalance.amount >= processWeeklyPayout.minimumThreshold.amount
            }

            sets DriverBalance {
                pendingBalance = DriverBalance.availableBalance
                availableBalance = Money { amount = 0, currency = DriverBalance.availableBalance.currency }
            }

            postcondition balanceMovedToPending :: "Available balance transfers to pending; available is zeroed" {
                state_after.pendingBalance.amount = state_before.availableBalance.amount
                state_after.availableBalance.amount = 0
            }

            BankTransferService.transferToBank(DriverBalance.bankAccount, DriverBalance.pendingBalance)

            emits WeeklyPayoutInitiated {
                driverId = DriverBalance.driverId
                amount = DriverBalance.pendingBalance
                initiatedAt = now()
            }
        }

        "Complete payout" on CompletePayout {
            resolves DriverBalance from completePayout.driverId

            sets DriverBalance {
                totalPayouts = DriverBalance.totalPayouts.amount + completePayout.transferredAmount.amount
                pendingBalance = Money { amount = 0, currency = DriverBalance.pendingBalance.currency }
                lastPayoutAt = now()
            }

            postcondition payoutAccounted :: "Total payouts grow by the transferred amount; pending balance is cleared" {
                state_after.totalPayouts.amount = state_before.totalPayouts.amount + completePayout.transferredAmount.amount
                state_after.pendingBalance.amount = 0
                state_after.lastPayoutAt is defined
            }

            emits PayoutCompleted {
                driverId = DriverBalance.driverId
                amount = completePayout.transferredAmount
                payoutType = weekly
                completedAt = now()
            }
        }

        "Process instant payout" on ProcessInstantPayout {
            resolves DriverBalance from processInstantPayout.driverId

            precondition balanceExceedsPayoutMinimum :: "Driver balance must exceed the minimum payout threshold" {
                DriverBalance.availableBalance.amount >= processInstantPayout.minimumThreshold.amount
            }
            precondition balanceCoversFee :: "Available balance must cover the instant-payout fee" {
                DriverBalance.availableBalance.amount >= processInstantPayout.instantPayoutFee.amount
            }

            sets DriverBalance {
                availableBalance = Money { amount = 0, currency = DriverBalance.availableBalance.currency }
                totalPayouts = DriverBalance.totalPayouts.amount + DriverBalance.availableBalance.amount - processInstantPayout.instantPayoutFee.amount
            }

            postcondition instantPayoutAccounted :: "Available balance is zeroed; total payouts grow by gross minus fee" {
                state_after.availableBalance.amount = 0
                state_after.totalPayouts.amount = state_before.totalPayouts.amount + state_before.availableBalance.amount - processInstantPayout.instantPayoutFee.amount
            }

            BankTransferService.transferToBank(DriverBalance.bankAccount, DriverBalance.availableBalance - processInstantPayout.instantPayoutFee)

            emits InstantPayoutProcessed {
                driverId = DriverBalance.driverId
                grossAmount = DriverBalance.availableBalance
                fee = processInstantPayout.instantPayoutFee
                netAmount = DriverBalance.availableBalance.amount - processInstantPayout.instantPayoutFee.amount
                payoutType = instant
                processedAt = now()
            }
        }

        "Deduct driver balance for driver-fault refund" on DeductDriverBalance {
            resolves DriverBalance from deductDriverBalance.driverId

            precondition hasSufficientBalance :: "Driver must have sufficient balance for deduction" {
                DriverBalance.availableBalance.amount >= deductDriverBalance.amount.amount
            }

            sets DriverBalance {
                availableBalance = DriverBalance.availableBalance.amount - deductDriverBalance.amount.amount
                totalEarnings = DriverBalance.totalEarnings.amount - deductDriverBalance.amount.amount
            }

            postcondition balanceDecreasedByDeduction :: "Available balance and total earnings shrink by exactly the deducted amount" {
                state_after.availableBalance.amount = state_before.availableBalance.amount - deductDriverBalance.amount.amount
                state_after.totalEarnings.amount = state_before.totalEarnings.amount - deductDriverBalance.amount.amount
            }

            emits DriverBalanceDeducted {
                driverId = DriverBalance.driverId
                rideId = deductDriverBalance.rideId
                amount = deductDriverBalance.amount
                reason = "driver-fault refund"
                deductedAt = now()
            }
        }
    }
}

// source: payment.model.md
entity RefundRequest :: "A rider's request for a refund on a completed ride" {
    identifier id : UUID
    fields {
        rideId : uuid immutable
        riderId : uuid immutable
        paymentId : uuid immutable
        driverId : uuid immutable
        requestedAmount : Money
        approvedAmount : Money optional
        status : RefundRequestStatus default("pending")
        faultType : RefundFaultType optional
        reason : string maxLength(500)
        reviewerNotes : string optional maxLength(1000)
        requestedAt : datetime immutable
        reviewedAt : datetime optional
        processedAt : datetime optional
    }

    operations {
        "Request refund" on RequestRefund {
            creates RefundRequest {
                rideId = requestRefund.rideId
                riderId = requestRefund.riderId
                paymentId = requestRefund.paymentId
                driverId = requestRefund.driverId
                requestedAmount = requestRefund.requestedAmount
                status = pending
                reason = requestRefund.reason
                requestedAt = now()
            }

            postcondition refundStartsPending :: "A freshly submitted refund request is in pending with a requested amount and timestamp" {
                state_after.status = pending
                state_after.requestedAmount.amount > 0
                state_after.requestedAt is defined
            }

            emits RefundRequested {
                refundRequestId = RefundRequest.id
                rideId = RefundRequest.rideId
                riderId = RefundRequest.riderId
                requestedAmount = RefundRequest.requestedAmount
                requestedAt = RefundRequest.requestedAt
            }
        }

        "Begin refund review" on BeginRefundReview {
            resolves RefundRequest from beginRefundReview.refundRequestId

            precondition refundMustBePending :: "Refund must be in pending status to begin review" {
                RefundRequest.status = pending
            }

            sets RefundRequest {
                status = underReview
            }

            postcondition refundUnderReview :: "Refund transitions to underReview" {
                state_after.status = underReview
            }

            emits RefundReviewStarted {
                refundRequestId = RefundRequest.id
                startedAt = now()
            }
        }

        "Approve refund" on ApproveRefund {
            resolves RefundRequest from approveRefund.refundRequestId

            precondition refundMustBeUnderReview :: "Refund must be under review to approve" {
                RefundRequest.status = underReview
            }
            precondition approvedAmountDoesNotExceedRequested :: "Approved amount must not exceed the requested refund" {
                approveRefund.approvedAmount.amount <= RefundRequest.requestedAmount.amount
            }

            sets RefundRequest {
                status = approved
                approvedAmount = approveRefund.approvedAmount
                faultType = approveRefund.faultType
                reviewerNotes = approveRefund.reviewerNotes
                reviewedAt = now()
            }

            postcondition refundApproved :: "Refund moves to approved with approved amount, fault type, and reviewed timestamp recorded" {
                state_after.status = approved
                state_after.approvedAmount = approveRefund.approvedAmount
                state_after.faultType = approveRefund.faultType
                state_after.reviewedAt is defined
            }

            emits RefundApproved {
                refundRequestId = RefundRequest.id
                rideId = RefundRequest.rideId
                riderId = RefundRequest.riderId
                paymentId = RefundRequest.paymentId
                approvedAmount = RefundRequest.approvedAmount
                faultType = RefundRequest.faultType
                approvedAt = RefundRequest.reviewedAt
            }
        }

        "Reject refund" on RejectRefund {
            resolves RefundRequest from rejectRefund.refundRequestId

            precondition refundMustBeUnderReview :: "Refund must be under review to reject" {
                RefundRequest.status = underReview
            }

            sets RefundRequest {
                status = rejected
                reviewerNotes = rejectRefund.reviewerNotes
                reviewedAt = now()
            }

            postcondition refundRejected :: "Refund moves to rejected with reviewer notes recorded" {
                state_after.status = rejected
                state_after.reviewedAt is defined
            }

            emits RefundRejected {
                refundRequestId = RefundRequest.id
                rideId = RefundRequest.rideId
                riderId = RefundRequest.riderId
                rejectedAt = RefundRequest.reviewedAt
            }
        }

        "Execute approved refund" on ExecuteRefund {
            resolves RefundRequest from executeRefund.refundRequestId
            resolves Payment from RefundRequest.paymentId

            precondition refundMustBeApproved :: "Refund must be approved before it can be executed" {
                RefundRequest.status = approved
            }

            sets RefundRequest {
                status = processed
                processedAt = now()
            }

            postcondition refundProcessed :: "Refund moves to processed with a processed timestamp" {
                state_after.status = processed
                state_after.processedAt is defined
            }

            emits RefundExecuted {
                refundRequestId = RefundRequest.id
                paymentId = RefundRequest.paymentId
                amount = RefundRequest.approvedAmount
                faultType = RefundRequest.faultType
                processedAt = RefundRequest.processedAt
            }
        }
    }

    transitions {
        [*] --> pending on "Request refund"
        pending --> underReview on "Begin refund review"
        underReview --> approved on "Approve refund"
        underReview --> rejected on "Reject refund"
        approved --> processed on "Execute approved refund"
    }
}

// source: payment.model.md
entity Receipt :: "A financial document generated after payment capture" {
    identifier id : UUID
    fields {
        rideId : uuid immutable
        riderId : uuid immutable
        driverId : uuid immutable
        paymentId : uuid immutable
        fareBreakdown : FareBreakdown
        routeSummary : string maxLength(2000)
        driverName : string maxLength(200)
        driverLicensePlate : string maxLength(20)
        paymentMethodUsed : PaymentMethodInfo
        originalTotal : Money
        adjustedTotal : Money optional
        refundAmount : Money optional
        status : ReceiptStatus default("generated")
        generatedAt : datetime immutable
        correctedAt : datetime optional
    }

    invariants {
        adjustedTotalConsistency :: "Adjusted total must equal original total minus refund amount" {
            if adjustedTotal is defined and refundAmount is defined {
                adjustedTotal.amount = originalTotal.amount - refundAmount.amount
            }
        }
    }

    operations {
        "Generate ride receipt" on GenerateReceipt {
            creates Receipt {
                rideId = generateReceipt.rideId
                riderId = generateReceipt.riderId
                driverId = generateReceipt.driverId
                paymentId = generateReceipt.paymentId
                fareBreakdown = generateReceipt.fareBreakdown
                routeSummary = generateReceipt.routeSummary
                driverName = generateReceipt.driverName
                driverLicensePlate = generateReceipt.driverLicensePlate
                paymentMethodUsed = generateReceipt.paymentMethodUsed
                originalTotal = generateReceipt.fareBreakdown.total
                status = generated
                generatedAt = now()
            }

            postcondition receiptGenerated :: "Receipt is generated with original total equal to the breakdown's total" {
                state_after.status = generated
                state_after.originalTotal = state_after.fareBreakdown.total
                state_after.generatedAt is defined
            }

            // NOTE: receipt delivery to rider handled by Notification BC

            emits ReceiptGenerated {
                receiptId = Receipt.id
                rideId = Receipt.rideId
                riderId = Receipt.riderId
                generatedAt = Receipt.generatedAt
            }
        }

        "Correct receipt after refund" on CorrectReceipt {
            resolves Receipt from correctReceipt.paymentId

            sets Receipt {
                status = corrected
                refundAmount = correctReceipt.refundAmount
                adjustedTotal = Receipt.originalTotal.amount - correctReceipt.refundAmount.amount
                correctedAt = now()
            }

            postcondition receiptCorrected :: "Receipt moves to corrected; adjusted total equals original minus refund" {
                state_after.status = corrected
                state_after.refundAmount = correctReceipt.refundAmount
                state_after.adjustedTotal.amount = state_before.originalTotal.amount - correctReceipt.refundAmount.amount
            }

            // NOTE: corrected receipt delivery to rider handled by Notification BC

            emits ReceiptCorrected {
                receiptId = Receipt.id
                rideId = Receipt.rideId
                riderId = Receipt.riderId
                originalTotal = Receipt.originalTotal
                adjustedTotal = Receipt.adjustedTotal
                refundAmount = Receipt.refundAmount
                correctedAt = Receipt.correctedAt
            }
        }
    }

    transitions {
        [*] --> generated on "Generate ride receipt"
        generated --> corrected on "Correct receipt after refund"
    }
}

// =============================================================================
// Reactions (top-level, asynchronous, cross-aggregate)
// =============================================================================
//
// These reactions formalize the behaviors previously documented only as NOTE
// comments in the file-level reactions section. Each has an explicit trigger,
// guard, and effect.
//

// source: payment.model.md — formalizes AutoApplyPromotionalCredit NOTE
reaction autoApplyPromotionalCredit triggered by PaymentAuthorized
    :: "When a payment is authorized, apply the rider's oldest active promotional credit to the fare" {
    guard {
        // The oldest-active-credit check is performed by the command handler
        // based on the rider's promotional-credit list.
    }
    effect command ApplyPromotionalCredit {
        creditId      = paymentAuthorized.oldestActiveCreditId
        rideId        = paymentAuthorized.rideId
        appliedAmount = paymentAuthorized.oldestActiveCreditAmount
    }
}

// source: payment.model.md — formalizes RecordDebtOnPaymentFailure NOTE
reaction notifyRiderOfDebtOnPaymentFailure triggered by PaymentFailed
    :: "On payment failure, notify the rider that a debt has been recorded against their account" {
    effect {
        NotificationService.notifyRiderOfDebt(paymentFailed.riderId, paymentFailed.amount)
    }
}

// source: payment.model.md — formalizes AutoRefundOnSystemCancellation NOTE
reaction autoRefundOnSystemCancellation triggered by RideCancelledBySystem
    :: "A system-cancelled ride triggers an automatic release of the payment hold" {
    effect command ReleasePaymentHold {
        paymentId = rideCancelledBySystem.paymentId
    }
}

// source: payment.model.md — formalizes CreditDriverAfterCapture NOTE
reaction creditDriverAfterCapture triggered by PaymentCaptured
    :: "After a successful capture, credit the driver's earnings (fare minus platform commission)" {
    effect command CreditDriverEarnings {
        driverId         = paymentCaptured.driverId
        rideId           = paymentCaptured.rideId
        fareAmount       = paymentCaptured.amount
        commissionAmount = paymentCaptured.commissionAmount
        driverEarnings   = paymentCaptured.driverEarnings
    }
}

// source: payment.model.md — formalizes DeductDriverOnFaultRefund NOTE
reaction deductDriverOnFaultRefund triggered by RefundApproved
    :: "When a refund is classified as driver-fault, deduct the refund amount from the driver's balance" {
    guard {
        refundApproved.faultType = driverFault
    }
    effect command DeductDriverBalance {
        driverId = refundApproved.driverId
        rideId   = refundApproved.rideId
        amount   = refundApproved.approvedAmount
    }
}

// source: payment.model.md — formalizes GenerateReceiptAfterCapture NOTE
reaction generateReceiptAfterCapture triggered by PaymentCaptured
    :: "Every successful capture produces a ride receipt for the rider" {
    effect command GenerateReceipt {
        rideId             = paymentCaptured.rideId
        riderId            = paymentCaptured.riderId
        driverId           = paymentCaptured.driverId
        paymentId          = paymentCaptured.paymentId
        fareBreakdown      = paymentCaptured.fareBreakdown
        routeSummary       = paymentCaptured.routeSummary
        driverName         = paymentCaptured.driverName
        driverLicensePlate = paymentCaptured.driverLicensePlate
        paymentMethodUsed  = paymentCaptured.paymentMethodUsed
    }
}

// source: payment.model.md — formalizes CorrectReceiptAfterRefund NOTE
reaction correctReceiptAfterRefund triggered by RefundExecuted
    :: "After a refund is executed, correct the previously generated receipt" {
    effect command CorrectReceipt {
        paymentId    = refundExecuted.paymentId
        refundAmount = refundExecuted.amount
    }
}

// source: payment.model.md — formalizes RetryPaymentOnTransientFailure NOTE
reaction retryPaymentOnTransientFailure triggered by PaymentRetryAttempted
    :: "Retry a transient payment failure up to three times" {
    guard {
        paymentRetryAttempted.retryCount < 3
    }
    effect command RetryPayment {
        paymentId = paymentRetryAttempted.paymentId
    }
}

// source: payment.model.md — formalizes FallbackOnRetryExhaustion NOTE
reaction fallbackOnRetryExhaustion triggered by PaymentRetryExhausted
    :: "After retries are exhausted, switch to the rider's next active payment method" {
    effect command FallbackPaymentMethod {
        paymentId = paymentRetryExhausted.paymentId
    }
}

// source: payment.model.md — formalizes ExpirePromotionalCreditsOnSchedule NOTE (temporal)
reaction expirePromotionalCreditsOnSchedule triggered by CreditExpiryReached
    :: "When a promotional credit reaches its expiry instant, void the remaining balance" {
    guard {
        creditExpiryReached.credit.status = active
    }
    effect command ExpirePromotionalCredit {
        creditId = creditExpiryReached.credit.id
    }
}

// source: payment.model.md — the original `when PaymentCaptured then GenerateReceipt` operation pattern
// Note: autoApplyPromotionalCredit, creditDriverAfterCapture and generateReceiptAfterCapture
// all trigger on PaymentCaptured. Their guards differentiate which fires for which subscriber.

// source: payment.model.md — formalizes RefundApproved → ExecuteRefund chain (previously when/then)
reaction executeRefundOnApproval triggered by RefundApproved
    :: "When a refund is approved, execute the actual refund" {
    effect command ExecuteRefund {
        refundRequestId = refundApproved.refundRequestId
    }
}

// source: payment.model.md — the original `when BankTransferCompleted then CompletePayout` operation pattern
reaction completePayoutOnBankTransfer triggered by BankTransferCompleted
    :: "When the bank confirms transfer, finalize the payout record on the driver's balance" {
    effect command CompletePayout {
        driverId          = bankTransferCompleted.driverId
        transferredAmount = bankTransferCompleted.transferredAmount
    }
}

// source: payment.model.md — formalizes the weekly payout cycle
reaction initiateWeeklyPayouts triggered by WeeklyPayoutCycleDue
    :: "On the weekly payout schedule, trigger payouts for every driver whose balance exceeds the threshold" {
    effect {
        // NOTE: for each DriverBalance where availableBalance > minimumPayoutThreshold
        //       dispatch ProcessWeeklyPayout { driverId = balance.driverId, minimumThreshold }
    }
}

// source: payment.model.md — payment-retry-exhaustion path (originally `when PaymentRetryExhausted then FallbackPaymentMethod`)
// This chain is already covered by reaction `fallbackOnRetryExhaustion` above.

// source: payment.model.md — payment-all-methods-exhausted path (originally `when AllPaymentMethodsExhausted then RecordPaymentFailure`)
reaction recordFailureOnAllMethodsExhausted triggered by AllPaymentMethodsExhausted
    :: "When every fallback method has failed, record the payment as failed and create debt" {
    effect command RecordPaymentFailure {
        paymentId = allPaymentMethodsExhausted.paymentId
        reason    = allPaymentMethodsExhausted.reason
    }
}

// =============================================================================
// Temporal Events
// =============================================================================

// source: payment.model.md
temporal event CreditExpiryReached {
    trigger : absolute
    instant : credit.expiresAt
    guard   : credit.status = active
}

// source: payment.model.md
temporal event WeeklyPayoutCycleDue {
    trigger  : recurring
    schedule : "0 0 * * MON"
    guard    : true
}

// =============================================================================
// Commands
// =============================================================================

// source: payment.model.md
command AuthorizePayment {
    fields {
        rideId : uuid
        riderId : uuid
        estimatedAmount : Money
    }
}

// source: payment.model.md
command CapturePayment {
    fields {
        paymentId : uuid
        finalAmount : Money
        fareBreakdown : FareBreakdown
    }
}

// source: payment.model.md
command RetryPayment {
    fields {
        paymentId : uuid
    }
}

// source: payment.model.md
command FallbackPaymentMethod {
    fields {
        paymentId : uuid
    }
}

// source: payment.model.md
command RecordPaymentFailure {
    fields {
        paymentId : uuid
        reason : string maxLength(500)
    }
}

// source: payment.model.md
command ReleasePaymentHold {
    fields {
        paymentId : uuid
    }
}

// source: payment.model.md
command ProcessPartialRefund {
    fields {
        paymentId : uuid
        refundAmount : Money
    }
}

// source: payment.model.md
command ProcessFullRefund {
    fields {
        paymentId : uuid
    }
}

// source: payment.model.md
command AddPaymentMethod {
    fields {
        riderId : uuid
        paymentMethod : PaymentMethodInfo
    }
}

// source: payment.model.md
command SettleDebt {
    fields {
        riderId : uuid
        amount : Money
    }
}

// source: payment.model.md
command GrantPromotionalCredit {
    fields {
        riderId : uuid
        amount : Money
        reason : string maxLength(200)
        expiresAt : datetime
    }
}

// source: payment.model.md
command ApplyPromotionalCredit {
    fields {
        creditId : uuid
        rideId : uuid
        appliedAmount : Money
    }
}

// source: payment.model.md
command ExpirePromotionalCredit {
    fields {
        creditId : uuid
    }
}

// source: payment.model.md
command VoidPromotionalCredit {
    fields {
        creditId : uuid
    }
}

// source: payment.model.md
command CreditDriverEarnings {
    fields {
        driverId : uuid
        rideId : uuid
        fareAmount : Money
        commissionAmount : Money
        driverEarnings : Money
    }
}

// source: payment.model.md
command ProcessWeeklyPayout {
    fields {
        driverId : uuid
        minimumThreshold : Money
    }
}

// source: payment.model.md
command CompletePayout {
    fields {
        driverId : uuid
        transferredAmount : Money
    }
}

// source: payment.model.md
command ProcessInstantPayout {
    fields {
        driverId : uuid
        minimumThreshold : Money
        instantPayoutFee : Money
    }
}

// source: payment.model.md
command DeductDriverBalance {
    fields {
        driverId : uuid
        rideId : uuid
        amount : Money
    }
}

// source: payment.model.md
command RequestRefund {
    fields {
        rideId : uuid
        riderId : uuid
        paymentId : uuid
        driverId : uuid
        requestedAmount : Money
        reason : string maxLength(500)
    }
}

// source: payment.model.md
command BeginRefundReview {
    fields {
        refundRequestId : uuid
    }
}

// source: payment.model.md
command ApproveRefund {
    fields {
        refundRequestId : uuid
        approvedAmount : Money
        faultType : RefundFaultType
        reviewerNotes : string optional maxLength(1000)
    }
}

// source: payment.model.md
command RejectRefund {
    fields {
        refundRequestId : uuid
        reviewerNotes : string optional maxLength(1000)
    }
}

// source: payment.model.md
command ExecuteRefund {
    fields {
        refundRequestId : uuid
    }
}

// source: payment.model.md
command GenerateReceipt {
    fields {
        rideId : uuid
        riderId : uuid
        driverId : uuid
        paymentId : uuid
        fareBreakdown : FareBreakdown
        routeSummary : string maxLength(2000)
        driverName : string maxLength(200)
        driverLicensePlate : string maxLength(20)
        paymentMethodUsed : PaymentMethodInfo
    }
}

// source: payment.model.md
command CorrectReceipt {
    fields {
        paymentId : uuid
        refundAmount : Money
    }
}

// source: payment.model.md
command ComputeFareEstimate {
    fields {
        pickupLocation : string
        dropoffLocation : string
        rideType : string
        distanceKm : decimal min(0)
        estimatedMinutes : decimal min(0)
        fareParameters : FareParameters
    }
}

// source: payment.model.md
command ComputeFinalFare {
    fields {
        rideId : uuid
        actualDistanceKm : decimal min(0)
        actualMinutes : decimal min(0)
        fareParameters : FareParameters
        tolls : Money optional
        promotionDiscount : Money optional
    }
}

// source: payment.model.md
command ComputeCancellationFee {
    fields {
        rideId : uuid
        minutesSinceAssignment : decimal min(0)
        cancellationPolicy : string
    }
}

// =============================================================================
// Events
// =============================================================================

// source: payment.model.md
event PaymentAuthorized {
    fields {
        paymentId : uuid
        rideId : uuid
        riderId : uuid
        amount : Money
        authorizedAt : datetime
        oldestActiveCreditId : uuid optional
        oldestActiveCreditAmount : Money optional
    }
}

// source: payment.model.md
event PaymentCaptured {
    fields {
        paymentId : uuid
        rideId : uuid
        riderId : uuid
        driverId : uuid
        amount : Money
        fareBreakdown : FareBreakdown
        commissionAmount : Money
        driverEarnings : Money
        routeSummary : string
        driverName : string
        driverLicensePlate : string
        paymentMethodUsed : PaymentMethodInfo
        capturedAt : datetime
    }
}

// source: payment.model.md
event PaymentRetryAttempted {
    fields {
        paymentId : uuid
        retryCount : int
        attemptedAt : datetime
    }
}

// source: payment.model.md
event PaymentRetryExhausted {
    fields {
        paymentId : uuid
        totalRetries : int
        exhaustedAt : datetime
    }
}

// source: payment.model.md
event PaymentMethodFallback {
    fields {
        paymentId : uuid
        newPaymentMethodId : uuid
        attemptedAt : datetime
    }
}

// source: payment.model.md
event AllPaymentMethodsExhausted {
    fields {
        paymentId : uuid
        reason : string
        exhaustedAt : datetime
    }
}

// source: payment.model.md
event PaymentFailed {
    fields {
        paymentId : uuid
        rideId : uuid
        riderId : uuid
        amount : Money
        reason : string
        failedAt : datetime
    }
}

// source: payment.model.md
event PaymentHoldReleased {
    fields {
        paymentId : uuid
        rideId : uuid
        riderId : uuid
        amount : Money
        releasedAt : datetime
    }
}

// source: payment.model.md
event PartialRefundProcessed {
    fields {
        paymentId : uuid
        rideId : uuid
        riderId : uuid
        refundAmount : Money
        refundedAt : datetime
    }
}

// source: payment.model.md
event FullRefundProcessed {
    fields {
        paymentId : uuid
        rideId : uuid
        riderId : uuid
        refundAmount : Money
        refundedAt : datetime
    }
}

// source: payment.model.md
event PaymentMethodAdded {
    fields {
        riderId : uuid
        paymentMethodId : uuid
        addedAt : datetime
    }
}

// source: payment.model.md
event DebtSettled {
    fields {
        riderId : uuid
        amount : Money
        settledAt : datetime
    }
}

// source: payment.model.md
event PromotionalCreditGranted {
    fields {
        creditId : uuid
        riderId : uuid
        amount : Money
        expiresAt : datetime
        grantedAt : datetime
    }
}

// source: payment.model.md
event PromotionalCreditApplied {
    fields {
        creditId : uuid
        riderId : uuid
        appliedAmount : Money
        remainingAmount : Money
        rideId : uuid
        appliedAt : datetime
    }
}

// source: payment.model.md
event PromotionalCreditExpired {
    fields {
        creditId : uuid
        riderId : uuid
        amount : Money
        expiredAt : datetime
    }
}

// source: payment.model.md
event PromotionalCreditVoided {
    fields {
        creditId : uuid
        riderId : uuid
        amount : Money
        voidedAt : datetime
    }
}

// source: payment.model.md
event DriverEarningsCredited {
    fields {
        driverId : uuid
        rideId : uuid
        fareAmount : Money
        commissionDeducted : Money
        driverEarnings : Money
        newBalance : Money
        creditedAt : datetime
    }
}

// source: payment.model.md
event WeeklyPayoutInitiated {
    fields {
        driverId : uuid
        amount : Money
        initiatedAt : datetime
    }
}

// source: payment.model.md
event PayoutCompleted {
    fields {
        driverId : uuid
        amount : Money
        payoutType : PayoutType
        completedAt : datetime
    }
}

// source: payment.model.md
event InstantPayoutProcessed {
    fields {
        driverId : uuid
        grossAmount : Money
        fee : Money
        netAmount : Money
        payoutType : PayoutType
        processedAt : datetime
    }
}

// source: payment.model.md
event BankTransferCompleted {
    fields {
        driverId : uuid
        transferredAmount : Money
        completedAt : datetime
    }
}

// source: payment.model.md
event DriverBalanceDeducted {
    fields {
        driverId : uuid
        rideId : uuid
        amount : Money
        reason : string
        deductedAt : datetime
    }
}

// source: payment.model.md
event RefundRequested {
    fields {
        refundRequestId : uuid
        rideId : uuid
        riderId : uuid
        requestedAmount : Money
        requestedAt : datetime
    }
}

// source: payment.model.md
event RefundReviewStarted {
    fields {
        refundRequestId : uuid
        startedAt : datetime
    }
}

// source: payment.model.md
event RefundApproved {
    fields {
        refundRequestId : uuid
        rideId : uuid
        riderId : uuid
        driverId : uuid
        paymentId : uuid
        approvedAmount : Money
        faultType : RefundFaultType
        approvedAt : datetime
    }
}

// source: payment.model.md
event RefundRejected {
    fields {
        refundRequestId : uuid
        rideId : uuid
        riderId : uuid
        rejectedAt : datetime
    }
}

// source: payment.model.md
event RefundExecuted {
    fields {
        refundRequestId : uuid
        paymentId : uuid
        amount : Money
        faultType : RefundFaultType
        processedAt : datetime
    }
}

// source: payment.model.md
event ReceiptGenerated {
    fields {
        receiptId : uuid
        rideId : uuid
        riderId : uuid
        generatedAt : datetime
    }
}

// source: payment.model.md
event ReceiptCorrected {
    fields {
        receiptId : uuid
        rideId : uuid
        riderId : uuid
        originalTotal : Money
        adjustedTotal : Money
        refundAmount : Money
        correctedAt : datetime
    }
}

// source: payment.model.md
event RideCancelledBySystem {
    fields {
        rideId : uuid
        paymentId : uuid
        reason : string
        cancelledAt : datetime
    }
}
```

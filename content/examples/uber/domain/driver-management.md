---
title: "Domain Model — Driver Management"
description: "Driver aggregate with dual state machines (verification lifecycle + availability), vehicle and identity documents, ratings and suspension with appeal path. Narrative model with concrete .domain DSL."
layout: "single"
type: "examples"
---


Bounded Context: **Driver Management** (DRV)

Responsibility: Onboarding, identity verification, vehicle registration, availability, ratings, suspension.

> **Known modeling gaps in this example.** This page is rendered verbatim from the source `.model.md` and `.domain` files so readers can see real source material, including its imperfections. Two gaps are worth flagging:
>
> - The verification state machine declares a `pending-verification → rejected` transition (driven by a failed background check), but the `.domain` file's transition map (under `entity Driver`) does not list it explicitly. A canonical fix is one extra line in the transitions block of `Driver`.
> - The `ResolveAppeal` operation models both `REINSTATED` and `PERMANENTLY_SUSPENDED` outcomes in the narrative but the operation body does not branch on `resolution.outcome`. A canonical fix is to split into two operations or add an explicit `if` branch.
>
> These are exactly the kind of issues a soundness review of a real model surfaces. They do not change what the model *means* — only how completely the DSL captures it.

---

## Context Map

| Relation | Other Bounded Context | Position | Pattern | Description |
|---|---|---|---|---|
| DRV → RideManagement | Ride Management (RIDE) | upstream | Open Host Service (OHS) | DRV publishes driver availability events (DriverWentOnline, DriverWentOffline) consumed by Ride Management for matching. |
| DRV ← RideManagement | Ride Management (RIDE) | downstream | Anti-Corruption Layer (ACL) | DRV consumes RideCompleted events from Ride Management to trigger rating workflows. The ACL translates ride concepts into DRV's ubiquitous language. |
| DRV → RiderManagement | Rider Management (RDR) | upstream | Open Host Service (OHS) | DRV publishes DriverSuspended events; Rider Management may use them for transparency. |
| DRV ← GeolocationRouting | Geolocation & Routing (GEO) | downstream | Anti-Corruption Layer (ACL) | DRV consumes location updates from GEO to detect inactivity timeouts. |

---

## Value Types

### EmailAddress

- **Fields:**
  - `value`: String
- **Invariants:**
  - `ValidEmailFormat`: `value` must match a valid email pattern — enforcement: rejection
- **Realizes:** (supporting type, no direct requirement)

### PhoneNumber

- **Fields:**
  - `countryCode`: String
  - `number`: String
- **Invariants:**
  - `ValidPhoneFormat`: `countryCode` must be a valid ISO country dial code and `number` must contain only digits — enforcement: rejection
- **Realizes:** (supporting type, no direct requirement)

### FullName

- **Fields:**
  - `firstName`: String
  - `lastName`: String
- **Invariants:**
  - `NonBlankName`: both `firstName` and `lastName` must be non-blank — enforcement: rejection
- **Realizes:** (supporting type, no direct requirement)

### Rating

- **Fields:**
  - `value`: Integer
- **Invariants:**
  - `RatingRange`: `value >= 1 AND value <= 5` — enforcement: rejection
- **Realizes:** REQ-DRV-021

### AverageRating

- **Fields:**
  - `value`: Decimal
  - `totalRatings`: Integer
  - `ratingSum`: Integer
- **Operations:**
  - `incorporate(newRating: Rating) -> AverageRating`: returns a new AverageRating with `totalRatings + 1`, `ratingSum + newRating.value`, and recomputed `value = ratingSum / totalRatings`
- **Invariants:**
  - `NonNegativeTotals`: `totalRatings >= 0 AND ratingSum >= 0` — enforcement: rejection
  - `ConsistentAverage`: `totalRatings == 0 OR value == ratingSum / totalRatings` — enforcement: rejection
- **Realizes:** REQ-DRV-020

### Address

- **Fields:**
  - `street`: String
  - `city`: String
  - `state`: String
  - `zipCode`: String
  - `country`: String
- **Invariants:**
  - `NonBlankRequiredFields`: `street`, `city`, `zipCode`, and `country` must be non-blank — enforcement: rejection
- **Realizes:** (supporting type, no direct requirement)

### DocumentType

- **Fields:**
  - `value`: Enum { DRIVERS_LICENSE, PASSPORT, NATIONAL_ID }
- **Realizes:** REQ-DRV-002

### VehicleDetails

- **Fields:**
  - `make`: String
  - `model`: String
  - `year`: Integer
  - `color`: String
  - `licensePlate`: String
- **Invariants:**
  - `ValidYear`: `year >= 1900 AND year <= currentYear + 1` — enforcement: rejection
  - `NonBlankPlate`: `licensePlate` must be non-blank — enforcement: rejection
- **Realizes:** REQ-DRV-005

### InspectionResult

- **Fields:**
  - `passed`: Boolean
  - `inspectedAt`: DateTime
  - `expiresAt`: DateTime
  - `notes`: String (optional)
- **Invariants:**
  - `ExpiryAfterInspection`: `expiresAt > inspectedAt` — enforcement: rejection
- **Realizes:** REQ-DRV-006

### AppealDetails

- **Fields:**
  - `reason`: String
  - `submittedAt`: DateTime
  - `supportingDocumentIds`: List<String> (optional)
- **Invariants:**
  - `NonBlankReason`: `reason` must be non-blank — enforcement: rejection
- **Realizes:** REQ-DRV-023

### AppealResolution

- **Fields:**
  - `outcome`: Enum { REINSTATED, PERMANENTLY_SUSPENDED }
  - `resolvedBy`: String
  - `resolvedAt`: DateTime
  - `justification`: String
- **Invariants:**
  - `NonBlankJustification`: `justification` must be non-blank — enforcement: rejection
- **Realizes:** REQ-DRV-024

---

## Entities

### IdentityDocument

- **Identity:** `documentId`: UUID
- **Fields:**
  - `driverId`: UUID (reference to Driver)
  - `documentType`: DocumentType
  - `documentNumber`: String
  - `fileUrl`: String
  - `uploadedAt`: DateTime
  - `expiresAt`: DateTime
  - `verified`: Boolean
- **Invariants:**
  - `NonBlankDocumentNumber`: `documentNumber` must be non-blank — enforcement: rejection
  - `NonBlankFileUrl`: `fileUrl` must be non-blank — enforcement: rejection
  - `FutureExpiry`: `expiresAt > uploadedAt` — enforcement: rejection
- **Operations:**
  - `upload(documentType: DocumentType, documentNumber: String, fileUrl: String, expiresAt: DateTime) -> IdentityDocument`
    - Preconditions: `documentNumber` is non-blank; `fileUrl` is non-blank; `expiresAt` is in the future
    - Postconditions: `verified == false`; `uploadedAt` is set to current time
  - `markVerified() -> IdentityDocument`
    - Preconditions: `verified == false`
    - Postconditions: `verified == true`
  - `checkExpiry(now: DateTime) -> IdentityDocument`
    - Preconditions: none
    - Postconditions: returns the document; caller inspects `expiresAt < now`
- **Realizes:** REQ-DRV-002, REQ-DRV-007

### Vehicle

- **Identity:** `vehicleId`: UUID
- **Fields:**
  - `driverId`: UUID (reference to Driver)
  - `details`: VehicleDetails
  - `inspectionResult`: InspectionResult (optional)
  - `registeredAt`: DateTime
- **Invariants:**
  - `InspectionRequiredForActivation`: if the driver requests activation, `inspectionResult` must be present and `inspectionResult.passed == true` and `inspectionResult.expiresAt > now` — enforcement: rejection
- **Operations:**
  - `register(driverId: UUID, details: VehicleDetails) -> Vehicle`
    - Preconditions: `details.licensePlate` is non-blank
    - Postconditions: `registeredAt` is set to current time; `inspectionResult` is null
  - `recordInspection(result: InspectionResult) -> Vehicle`
    - Preconditions: `result.inspectedAt <= now`
    - Postconditions: `inspectionResult == result`
  - `checkInspectionExpiry(now: DateTime) -> Boolean`
    - Preconditions: `inspectionResult` is present
    - Postconditions: returns `inspectionResult.expiresAt < now`
- **Duplicate detection:** `details.licensePlate` — no two vehicles may share the same license plate
- **Realizes:** REQ-DRV-005, REQ-DRV-006, REQ-DRV-007

### Driver (Aggregate Root)

- **Identity:** `driverId`: UUID
- **Fields:**
  - `fullName`: FullName
  - `email`: EmailAddress
  - `phone`: PhoneNumber
  - `address`: Address
  - `identityDocuments`: List<IdentityDocument>
  - `vehicle`: Vehicle (optional)
  - `averageRating`: AverageRating
  - `totalRidesCompleted`: Integer
  - `suspensionReason`: String (optional)
  - `appeal`: AppealDetails (optional)
  - `appealResolution`: AppealResolution (optional)
  - `lastLocationUpdateAt`: DateTime (optional)
  - `registeredAt`: DateTime
  - `verifiedAt`: DateTime (optional)
  - `suspendedAt`: DateTime (optional)

#### State Machine 1: Verification Lifecycle

- **States:**
  - `pending-verification` (start state)
    - Invariants: `identityDocuments` may be empty; `vehicle` may be absent; `verifiedAt` is null
  - `verified`
    - Invariants: at least one `IdentityDocument` with `verified == true`; `verifiedAt` is not null
  - `rejected` (final state)
    - Invariants: driver cannot transition to any other verification state
  - `suspended`
    - Invariants: `suspensionReason` is non-blank; `suspendedAt` is not null
  - `appeal-in-review`
    - Invariants: `appeal` is not null; `suspensionReason` is non-blank
  - `permanently-suspended` (final state)
    - Invariants: `appealResolution.outcome == PERMANENTLY_SUSPENDED`

- **Transitions:**

  | From | To | Triggered by | Guard | Realizes |
  |---|---|---|---|---|
  | pending-verification | verified | completeBackgroundCheck | backgroundCheckResult == CLEAR | REQ-DRV-003 |
  | pending-verification | rejected | rejectApplication | backgroundCheckResult == FAILED | REQ-DRV-004 |
  | verified | suspended | suspend | suspensionReason is provided | REQ-DRV-007, REQ-DRV-022 |
  | suspended | appeal-in-review | submitAppeal | appeal details are provided | REQ-DRV-023 |
  | appeal-in-review | verified | resolveAppeal | resolution.outcome == REINSTATED | REQ-DRV-024 |
  | appeal-in-review | permanently-suspended | resolveAppeal | resolution.outcome == PERMANENTLY_SUSPENDED | REQ-DRV-024 |

#### State Machine 2: Availability

- **States:**
  - `offline` (start state)
    - Invariants: none
  - `online`
    - Invariants: `lastLocationUpdateAt` is not null; verification lifecycle state must be `verified` (not `suspended`, not `appeal-in-review`, not `permanently-suspended`)

- **Transitions:**

  | From | To | Triggered by | Guard | Realizes |
  |---|---|---|---|---|
  | offline | online | goOnline | verification state == `verified` AND driver is not suspended AND vehicle is present AND vehicle inspection is valid | REQ-DRV-010, REQ-DRV-006, REQ-DRV-012 |
  | online | offline | goOffline | none | REQ-DRV-011 |
  | online | offline | timeoutInactivity | `now - lastLocationUpdateAt > 5 minutes` | REQ-DRV-013 |

- **Cross-machine constraint:** When verification lifecycle transitions to `suspended`, if availability is `online`, availability must immediately transition to `offline`.

#### Operations

- **registerDriver(fullName: FullName, email: EmailAddress, phone: PhoneNumber, address: Address) -> Driver**
  - Preconditions: `fullName`, `email`, `phone` are valid value types
  - Postconditions: driver is created with verification state = `pending-verification`, availability state = `offline`, `averageRating` initialized to (value=0.0, totalRatings=0, ratingSum=0), `totalRidesCompleted = 0`
  - Emits: `DriverRegistered`
  - Realizes: REQ-DRV-001

- **uploadIdentityDocument(documentType: DocumentType, documentNumber: String, fileUrl: String, expiresAt: DateTime) -> Driver**
  - Preconditions: verification state is `pending-verification` or `verified`; `documentNumber` is non-blank; `fileUrl` is non-blank; `expiresAt` is in the future
  - Postconditions: new `IdentityDocument` is added to `identityDocuments` with `verified = false`
  - Emits: `IdentityDocumentUploaded`
  - Realizes: REQ-DRV-002

- **completeBackgroundCheck(backgroundCheckResult: Enum { CLEAR, FAILED }) -> Driver**
  - Preconditions: verification state is `pending-verification`
  - Postconditions (CLEAR): verification state = `verified`; `verifiedAt` is set to current time
  - Postconditions (FAILED): verification state = `rejected`
  - Emits: `BackgroundCheckCompleted` (when CLEAR), `BackgroundCheckFailed` (when FAILED)
  - Realizes: REQ-DRV-003, REQ-DRV-004

- **registerVehicle(details: VehicleDetails) -> Driver**
  - Preconditions: verification state is `pending-verification` or `verified`
  - Postconditions: `vehicle` is set with the provided details; `vehicle.inspectionResult` is null
  - Emits: `VehicleRegistered`
  - Realizes: REQ-DRV-005

- **recordVehicleInspection(result: InspectionResult) -> Driver**
  - Preconditions: `vehicle` is present; `result.inspectedAt <= now`
  - Postconditions: `vehicle.inspectionResult == result`
  - Emits: `VehicleInspectionRecorded`
  - Realizes: REQ-DRV-006

- **goOnline() -> Driver**
  - Preconditions: verification state == `verified`; driver is not suspended; `vehicle` is present; `vehicle.inspectionResult` is present and `passed == true` and `expiresAt > now`
  - Postconditions: availability state = `online`; `lastLocationUpdateAt` is set to current time
  - Emits: `DriverWentOnline`
  - Violation reason (suspended): "Suspended drivers cannot go online"
  - Violation reason (no vehicle): "A vehicle with valid inspection is required to go online"
  - Realizes: REQ-DRV-010, REQ-DRV-006, REQ-DRV-012

- **goOffline() -> Driver**
  - Preconditions: availability state == `online`
  - Postconditions: availability state = `offline`
  - Emits: `DriverWentOffline`
  - Realizes: REQ-DRV-011

- **timeoutInactivity(now: DateTime) -> Driver**
  - Preconditions: availability state == `online`; `now - lastLocationUpdateAt > 5 minutes`
  - Postconditions: availability state = `offline`
  - Emits: `DriverWentOffline`
  - Realizes: REQ-DRV-013

- **updateLocation(latitude: Decimal, longitude: Decimal, timestamp: DateTime) -> Driver**
  - Preconditions: availability state == `online`
  - Postconditions: `lastLocationUpdateAt = timestamp`
  - Emits: (none — internal heartbeat)
  - Realizes: REQ-DRV-013

- **submitRating(rating: Rating) -> Driver**
  - Preconditions: `rating.value >= 1 AND rating.value <= 5`
  - Postconditions: `averageRating = averageRating.incorporate(rating)`; `totalRidesCompleted` is incremented by 1
  - Emits: `RatingSubmitted`
  - Realizes: REQ-DRV-020, REQ-DRV-021

- **suspend(reason: String) -> Driver**
  - Preconditions: verification state is `verified`; `reason` is non-blank
  - Postconditions: verification state = `suspended`; `suspensionReason = reason`; `suspendedAt` is set to current time; if availability state was `online`, availability state = `offline`
  - Emits: `DriverSuspended`, and `DriverWentOffline` if was online
  - Realizes: REQ-DRV-007, REQ-DRV-022

- **submitAppeal(appeal: AppealDetails) -> Driver**
  - Preconditions: verification state == `suspended`; `appeal.reason` is non-blank
  - Postconditions: verification state = `appeal-in-review`; `appeal` is set
  - Emits: `AppealSubmitted`
  - Realizes: REQ-DRV-023

- **resolveAppeal(resolution: AppealResolution) -> Driver**
  - Preconditions: verification state == `appeal-in-review`; `resolution.justification` is non-blank
  - Postconditions (REINSTATED): verification state = `verified`; `suspensionReason` is cleared; `suspendedAt` is cleared; `appealResolution = resolution`
  - Postconditions (PERMANENTLY_SUSPENDED): verification state = `permanently-suspended`; `appealResolution = resolution`
  - Emits: `AppealResolved`
  - Realizes: REQ-DRV-024

#### Entity-Level Invariants

- `UniqueEmail`: no two drivers may share the same `email` — enforcement: rejection (via duplicate detection)
- `UniquePhone`: no two drivers may share the same `phone` — enforcement: rejection (via duplicate detection)
- `SingleVehicle`: a driver has at most one active vehicle — enforcement: rejection

#### Duplicate Detection

- Predicate: `email` — evaluated through DriverRepository

---

## Aggregates

### Driver Aggregate

- **Root:** Driver
- **Contains:** Driver, IdentityDocument, Vehicle
- **Invariants:**
  - `DocumentsBelongToDriver`: every `IdentityDocument` in `identityDocuments` must have `driverId == driver.driverId` — enforcement: rejection
  - `VehicleBelongsToDriver`: if `vehicle` is present, `vehicle.driverId == driver.driverId` — enforcement: rejection
  - `InspectionRequiredForOnline`: if availability state is `online`, then `vehicle.inspectionResult` must be present, `passed == true`, and `expiresAt > now` — enforcement: rejection (realizes REQ-DRV-006)
  - `VerifiedForOnline`: if availability state is `online`, then verification state must be `verified` — enforcement: rejection (realizes REQ-DRV-010, REQ-DRV-012)
- **Repository:** DriverRepository
  - `store(driver: Driver) -> void`
  - `getById(driverId: UUID) -> Driver`
  - `remove(driverId: UUID) -> void`
  - `findByEmail(email: EmailAddress) -> Driver?`
  - `findByPhone(phone: PhoneNumber) -> Driver?`
  - `findByVerificationState(state: VerificationState) -> List<Driver>`
  - `findByAvailabilityState(state: AvailabilityState) -> List<Driver>`
  - `findOnlineDriversWithStaleLocation(threshold: DateTime) -> List<Driver>`
  - `findByLicensePlate(licensePlate: String) -> Driver?`
- **Realizes:** REQ-DRV-001, REQ-DRV-002, REQ-DRV-003, REQ-DRV-004, REQ-DRV-005, REQ-DRV-006, REQ-DRV-007, REQ-DRV-010, REQ-DRV-011, REQ-DRV-012, REQ-DRV-013, REQ-DRV-020, REQ-DRV-021, REQ-DRV-022, REQ-DRV-023, REQ-DRV-024

---

## Commands

### RegisterDriver

- **Fields:**
  - `fullName`: FullName
  - `email`: EmailAddress
  - `phone`: PhoneNumber
  - `address`: Address
- **Targets:** Driver (aggregate)
- **Triggers operation:** `registerDriver`
- **Produces events:** `DriverRegistered`
- **Realizes:** REQ-DRV-001

### UploadIdentityDocument

- **Fields:**
  - `driverId`: UUID
  - `documentType`: DocumentType
  - `documentNumber`: String
  - `fileUrl`: String
  - `expiresAt`: DateTime
- **Targets:** Driver (aggregate)
- **Triggers operation:** `uploadIdentityDocument`
- **Produces events:** `IdentityDocumentUploaded`
- **Realizes:** REQ-DRV-002

### CompleteBackgroundCheck

- **Fields:**
  - `driverId`: UUID
  - `backgroundCheckResult`: Enum { CLEAR, FAILED }
  - `checkId`: String
- **Targets:** Driver (aggregate)
- **Triggers operation:** `completeBackgroundCheck`
- **Produces events:** `BackgroundCheckCompleted` | `BackgroundCheckFailed`
- **Realizes:** REQ-DRV-003, REQ-DRV-004

### RegisterVehicle

- **Fields:**
  - `driverId`: UUID
  - `details`: VehicleDetails
- **Targets:** Driver (aggregate)
- **Triggers operation:** `registerVehicle`
- **Produces events:** `VehicleRegistered`
- **Realizes:** REQ-DRV-005

### RecordVehicleInspection

- **Fields:**
  - `driverId`: UUID
  - `vehicleId`: UUID
  - `result`: InspectionResult
- **Targets:** Driver (aggregate)
- **Triggers operation:** `recordVehicleInspection`
- **Produces events:** `VehicleInspectionRecorded`
- **Realizes:** REQ-DRV-006

### GoOnline

- **Fields:**
  - `driverId`: UUID
- **Targets:** Driver (aggregate)
- **Triggers operation:** `goOnline`
- **Produces events:** `DriverWentOnline`
- **Realizes:** REQ-DRV-010, REQ-DRV-006, REQ-DRV-012

### GoOffline

- **Fields:**
  - `driverId`: UUID
- **Targets:** Driver (aggregate)
- **Triggers operation:** `goOffline`
- **Produces events:** `DriverWentOffline`
- **Realizes:** REQ-DRV-011

### TimeoutInactiveDriver

- **Fields:**
  - `driverId`: UUID
  - `now`: DateTime
- **Targets:** Driver (aggregate)
- **Triggers operation:** `timeoutInactivity`
- **Produces events:** `DriverWentOffline`
- **Realizes:** REQ-DRV-013

### SubmitRating

- **Fields:**
  - `driverId`: UUID
  - `rideId`: UUID
  - `rating`: Rating
- **Targets:** Driver (aggregate)
- **Triggers operation:** `submitRating`
- **Produces events:** `RatingSubmitted`
- **Realizes:** REQ-DRV-020, REQ-DRV-021

### SuspendDriver

- **Fields:**
  - `driverId`: UUID
  - `reason`: String
- **Targets:** Driver (aggregate)
- **Triggers operation:** `suspend`
- **Produces events:** `DriverSuspended`
- **Realizes:** REQ-DRV-007, REQ-DRV-022

### SubmitAppeal

- **Fields:**
  - `driverId`: UUID
  - `appeal`: AppealDetails
- **Targets:** Driver (aggregate)
- **Triggers operation:** `submitAppeal`
- **Produces events:** `AppealSubmitted`
- **Realizes:** REQ-DRV-023

### ResolveAppeal

- **Fields:**
  - `driverId`: UUID
  - `resolution`: AppealResolution
- **Targets:** Driver (aggregate)
- **Triggers operation:** `resolveAppeal`
- **Produces events:** `AppealResolved`
- **Realizes:** REQ-DRV-024

### NotifyDriver

- **Fields:**
  - `driverId`: UUID
  - `subject`: String
  - `message`: String
  - `channel`: Enum { EMAIL, SMS, PUSH }
- **Targets:** NotificationService (infrastructure)
- **Triggers operation:** `sendNotification`
- **Produces events:** `DriverNotified`
- **Realizes:** REQ-DRV-004, REQ-DRV-007, REQ-DRV-022, REQ-DRV-024

---

## Events

### DriverRegistered

- **Fields:**
  - `driverId`: UUID
  - `fullName`: FullName
  - `email`: EmailAddress
  - `phone`: PhoneNumber
  - `registeredAt`: DateTime
- **Caused by command:** `RegisterDriver`
- **Raised by operation:** `registerDriver`
- **Type:** Internal
- **Realizes:** REQ-DRV-001

### IdentityDocumentUploaded

- **Fields:**
  - `driverId`: UUID
  - `documentId`: UUID
  - `documentType`: DocumentType
  - `uploadedAt`: DateTime
- **Caused by command:** `UploadIdentityDocument`
- **Raised by operation:** `uploadIdentityDocument`
- **Type:** Internal
- **Triggers policy:** `InitiateVerificationOnDocumentUpload`
- **Realizes:** REQ-DRV-002

### BackgroundCheckCompleted

- **Fields:**
  - `driverId`: UUID
  - `checkId`: String
  - `result`: CLEAR
  - `completedAt`: DateTime
- **Caused by command:** `CompleteBackgroundCheck`
- **Raised by operation:** `completeBackgroundCheck`
- **Type:** Internal
- **Realizes:** REQ-DRV-003

### BackgroundCheckFailed

- **Fields:**
  - `driverId`: UUID
  - `checkId`: String
  - `result`: FAILED
  - `failureReason`: String
  - `completedAt`: DateTime
- **Caused by command:** `CompleteBackgroundCheck`
- **Raised by operation:** `completeBackgroundCheck`
- **Type:** Internal
- **Triggers policy:** `NotifyOnBackgroundCheckFailure`
- **Realizes:** REQ-DRV-004

### VehicleRegistered

- **Fields:**
  - `driverId`: UUID
  - `vehicleId`: UUID
  - `details`: VehicleDetails
  - `registeredAt`: DateTime
- **Caused by command:** `RegisterVehicle`
- **Raised by operation:** `registerVehicle`
- **Type:** Internal
- **Realizes:** REQ-DRV-005

### VehicleInspectionRecorded

- **Fields:**
  - `driverId`: UUID
  - `vehicleId`: UUID
  - `result`: InspectionResult
  - `recordedAt`: DateTime
- **Caused by command:** `RecordVehicleInspection`
- **Raised by operation:** `recordVehicleInspection`
- **Type:** Internal
- **Realizes:** REQ-DRV-006

### DriverWentOnline

- **Fields:**
  - `driverId`: UUID
  - `timestamp`: DateTime
- **Caused by command:** `GoOnline`
- **Raised by operation:** `goOnline`
- **Type:** Internal
- **Realizes:** REQ-DRV-010

### DriverWentOffline

- **Fields:**
  - `driverId`: UUID
  - `reason`: Enum { VOLUNTARY, INACTIVITY_TIMEOUT, SUSPENSION }
  - `timestamp`: DateTime
- **Caused by command:** `GoOffline` | `TimeoutInactiveDriver` | `SuspendDriver`
- **Raised by operation:** `goOffline` | `timeoutInactivity` | `suspend`
- **Type:** Internal
- **Realizes:** REQ-DRV-011, REQ-DRV-013

### RatingSubmitted

- **Fields:**
  - `driverId`: UUID
  - `rideId`: UUID
  - `rating`: Rating
  - `newAverageRating`: AverageRating
  - `totalRidesCompleted`: Integer
  - `submittedAt`: DateTime
- **Caused by command:** `SubmitRating`
- **Raised by operation:** `submitRating`
- **Type:** Internal
- **Triggers policy:** `SuspendOnLowRating`
- **Realizes:** REQ-DRV-020

### DriverSuspended

- **Fields:**
  - `driverId`: UUID
  - `reason`: String
  - `suspendedAt`: DateTime
- **Caused by command:** `SuspendDriver`
- **Raised by operation:** `suspend`
- **Type:** Internal
- **Triggers policy:** `NotifyOnSuspension`
- **Realizes:** REQ-DRV-007, REQ-DRV-022

### AppealSubmitted

- **Fields:**
  - `driverId`: UUID
  - `appeal`: AppealDetails
- **Caused by command:** `SubmitAppeal`
- **Raised by operation:** `submitAppeal`
- **Type:** Internal
- **Realizes:** REQ-DRV-023

### AppealResolved

- **Fields:**
  - `driverId`: UUID
  - `resolution`: AppealResolution
  - `resolvedAt`: DateTime
- **Caused by command:** `ResolveAppeal`
- **Raised by operation:** `resolveAppeal`
- **Type:** Internal
- **Triggers policy:** `NotifyOnAppealResolution`
- **Realizes:** REQ-DRV-024

### DriverNotified

- **Fields:**
  - `driverId`: UUID
  - `subject`: String
  - `channel`: Enum { EMAIL, SMS, PUSH }
  - `sentAt`: DateTime
- **Caused by command:** `NotifyDriver`
- **Raised by operation:** `sendNotification`
- **Type:** Internal
- **Realizes:** REQ-DRV-004, REQ-DRV-007, REQ-DRV-022, REQ-DRV-024

### DocumentExpired

- **Fields:**
  - `driverId`: UUID
  - `documentId`: UUID (optional — null if vehicle inspection)
  - `vehicleId`: UUID (optional — null if identity document)
  - `expiryType`: Enum { IDENTITY_DOCUMENT, VEHICLE_INSPECTION }
  - `expiredAt`: DateTime
- **Caused by command:** (raised by scheduled check, not a direct command)
- **Raised by operation:** `checkDocumentExpiry` (domain service)
- **Type:** Internal
- **Triggers policy:** `SuspendOnDocumentExpiry`
- **Realizes:** REQ-DRV-007

### External: RideCompleted

- **Fields:**
  - `rideId`: UUID
  - `driverId`: UUID
  - `riderId`: UUID
  - `completedAt`: DateTime
- **Origin:** Ride Management (RIDE) bounded context
- **Type:** External
- **Triggers command:** (consumed by Rider Management for rating prompt; rating arrives via `SubmitRating`)
- **Realizes:** REQ-DRV-020

---

## Queries

### GetDriver

- **Fields:**
  - `driverId`: UUID
- **Reads from:** DriverRepository.getById
- **Returns:** Driver
- **Realizes:** (supporting query, no direct requirement)

### FindDriversByVerificationState

- **Fields:**
  - `state`: Enum { PENDING_VERIFICATION, VERIFIED, REJECTED, SUSPENDED, APPEAL_IN_REVIEW, PERMANENTLY_SUSPENDED }
  - `page`: Integer
  - `pageSize`: Integer
- **Reads from:** DriverRepository.findByVerificationState
- **Returns:** Paginated<Driver>
- **Realizes:** (supporting query, no direct requirement)

### FindDriversByAvailabilityState

- **Fields:**
  - `state`: Enum { ONLINE, OFFLINE }
  - `page`: Integer
  - `pageSize`: Integer
- **Reads from:** DriverRepository.findByAvailabilityState
- **Returns:** Paginated<Driver>
- **Realizes:** REQ-DRV-010

### FindOnlineDriversWithStaleLocation

- **Fields:**
  - `threshold`: DateTime
- **Reads from:** DriverRepository.findOnlineDriversWithStaleLocation
- **Returns:** List<Driver>
- **Realizes:** REQ-DRV-013

### GetDriverRating

- **Fields:**
  - `driverId`: UUID
- **Reads from:** DriverRepository.getById (projects `averageRating` and `totalRidesCompleted`)
- **Returns:** { averageRating: AverageRating, totalRidesCompleted: Integer }
- **Realizes:** REQ-DRV-020

---

## Domain Services

### DocumentExpiryChecker

- **Operations:**
  - `checkDocumentExpiry(now: DateTime) -> List<DocumentExpired>`
    - Description: scans all verified drivers for identity documents or vehicle inspections where `expiresAt < now`. Emits a `DocumentExpired` event for each expired document found.
    - Preconditions: none
    - Postconditions: one `DocumentExpired` event per expired document
- **Realizes:** REQ-DRV-007

### InactivityMonitor

- **Operations:**
  - `detectInactiveDrivers(now: DateTime) -> List<UUID>`
    - Description: queries `findOnlineDriversWithStaleLocation(now - 5 minutes)` and issues a `TimeoutInactiveDriver` command for each.
    - Preconditions: none
    - Postconditions: one `TimeoutInactiveDriver` command per stale driver
- **Realizes:** REQ-DRV-013

---

## Policies

### InitiateVerificationOnDocumentUpload

- **Trigger event:** `IdentityDocumentUploaded`
- **Guard:** driver verification state == `pending-verification` and at least one identity document has been uploaded
- **Effect command:** initiates background check via `BackgroundCheckService.requestBackgroundCheck`
- **Realizes:** REQ-DRV-002, REQ-DRV-003

### NotifyOnBackgroundCheckFailure

- **Trigger event:** `BackgroundCheckFailed`
- **Guard:** none (always fires)
- **Effect command:** `NotifyDriver` with subject "Application Rejected" and reason from the failure
- **Realizes:** REQ-DRV-004

### SuspendOnLowRating

- **Trigger event:** `RatingSubmitted`
- **Guard:** `event.totalRidesCompleted > 20 AND event.newAverageRating.value < 4.2`
- **Effect command:** `SuspendDriver` with reason "Average rating below 4.2 after more than 20 rides"
- **Realizes:** REQ-DRV-022

### NotifyOnSuspension

- **Trigger event:** `DriverSuspended`
- **Guard:** none (always fires)
- **Effect command:** `NotifyDriver` with subject "Account Suspended" and the suspension reason
- **Realizes:** REQ-DRV-007, REQ-DRV-022

### SuspendOnDocumentExpiry

- **Trigger event:** `DocumentExpired`
- **Guard:** driver verification state == `verified` (not already suspended)
- **Effect command:** `SuspendDriver` with reason "Document expired: {expiryType}" followed by `NotifyDriver` with subject "Document Expired — Action Required"
- **Realizes:** REQ-DRV-007

### NotifyOnAppealResolution

- **Trigger event:** `AppealResolved`
- **Guard:** none (always fires)
- **Effect command:** `NotifyDriver` with subject "Appeal Decision" and outcome from the resolution
- **Realizes:** REQ-DRV-024

### AutoOfflineOnInactivity

- **Trigger event:** (scheduled — `InactivityMonitor` runs periodically)
- **Guard:** driver is `online` AND `now - lastLocationUpdateAt > 5 minutes`
- **Effect command:** `TimeoutInactiveDriver`
- **Realizes:** REQ-DRV-013

---

## Infrastructure Services

### BackgroundCheckService

- **Interface:**
  - `requestBackgroundCheck(driverId: UUID, fullName: FullName, documentNumber: String) -> BackgroundCheckRequestId`
    - Description: submits a background check request to the external background screening provider. The result will arrive asynchronously as a `CompleteBackgroundCheck` command (callback/webhook from the provider).
    - Preconditions: `driverId` exists; `documentNumber` is non-blank
    - Postconditions: a background check request is initiated; a `BackgroundCheckRequestId` is returned for correlation
  - `getBackgroundCheckStatus(requestId: BackgroundCheckRequestId) -> Enum { PENDING, CLEAR, FAILED }`
    - Description: queries the external provider for the current status of a background check request.
    - Preconditions: `requestId` is valid
    - Postconditions: returns the current status without side effects
- **Realizes:** REQ-DRV-003, REQ-DRV-004

### NotificationService

- **Interface:**
  - `sendNotification(driverId: UUID, subject: String, message: String, channel: Enum { EMAIL, SMS, PUSH }) -> NotificationId`
    - Description: dispatches a notification to the driver through the specified channel. Delegates to external messaging infrastructure (email gateway, SMS provider, push notification service).
    - Preconditions: `driverId` exists; `subject` and `message` are non-blank
    - Postconditions: notification is queued for delivery; `NotificationId` is returned for tracking
- **Realizes:** REQ-DRV-004, REQ-DRV-007, REQ-DRV-022, REQ-DRV-024

### DocumentStorageService

- **Interface:**
  - `storeDocument(driverId: UUID, documentType: DocumentType, fileContent: Binary) -> String`
    - Description: uploads the document to external object storage and returns the file URL.
    - Preconditions: `fileContent` is non-empty
    - Postconditions: file is persisted; URL is returned
  - `getDocumentUrl(fileUrl: String) -> String`
    - Description: returns a time-limited signed URL for accessing the stored document.
    - Preconditions: `fileUrl` is valid
    - Postconditions: returns a signed URL without side effects
- **Realizes:** REQ-DRV-002

---

## Requirements Traceability Matrix

| Requirement | Realized by |
|---|---|
| REQ-DRV-001 | RegisterDriver (command), registerDriver (operation), DriverRegistered (event), Driver entity (pending-verification state) |
| REQ-DRV-002 | UploadIdentityDocument (command), uploadIdentityDocument (operation), IdentityDocumentUploaded (event), IdentityDocument entity, DocumentType (value), DocumentStorageService, InitiateVerificationOnDocumentUpload (policy) |
| REQ-DRV-003 | CompleteBackgroundCheck (command), completeBackgroundCheck (operation), BackgroundCheckCompleted (event), pending-verification→verified transition, BackgroundCheckService |
| REQ-DRV-004 | CompleteBackgroundCheck (command), completeBackgroundCheck (operation), BackgroundCheckFailed (event), pending-verification→rejected transition, NotifyOnBackgroundCheckFailure (policy), NotificationService |
| REQ-DRV-005 | RegisterVehicle (command), registerVehicle (operation), VehicleRegistered (event), Vehicle entity, VehicleDetails (value) |
| REQ-DRV-006 | RecordVehicleInspection (command), recordVehicleInspection (operation), VehicleInspectionRecorded (event), InspectionResult (value), InspectionRequiredForActivation (invariant), goOnline guard |
| REQ-DRV-007 | DocumentExpiryChecker (domain service), DocumentExpired (event), SuspendOnDocumentExpiry (policy), SuspendDriver (command), NotifyOnSuspension (policy), NotificationService |
| REQ-DRV-010 | GoOnline (command), goOnline (operation), DriverWentOnline (event), offline→online transition, VerifiedForOnline (aggregate invariant) |
| REQ-DRV-011 | GoOffline (command), goOffline (operation), DriverWentOffline (event), online→offline transition |
| REQ-DRV-012 | goOnline precondition (verification state must be verified, not suspended), VerifiedForOnline (aggregate invariant) |
| REQ-DRV-013 | InactivityMonitor (domain service), TimeoutInactiveDriver (command), timeoutInactivity (operation), DriverWentOffline (event), AutoOfflineOnInactivity (policy), FindOnlineDriversWithStaleLocation (query) |
| REQ-DRV-020 | SubmitRating (command), submitRating (operation), RatingSubmitted (event), AverageRating (value) |
| REQ-DRV-021 | Rating (value type, invariant RatingRange), submitRating precondition |
| REQ-DRV-022 | SuspendOnLowRating (policy), SuspendDriver (command), suspend (operation), DriverSuspended (event), NotifyOnSuspension (policy) |
| REQ-DRV-023 | SubmitAppeal (command), submitAppeal (operation), AppealSubmitted (event), AppealDetails (value), suspended→appeal-in-review transition |
| REQ-DRV-024 | ResolveAppeal (command), resolveAppeal (operation), AppealResolved (event), AppealResolution (value), appeal-in-review→verified / permanently-suspended transitions, NotifyOnAppealResolution (policy) |

---
---

## Concrete syntax (`.domain` DSL) {#dsl}

The full `.domain` file that formalizes everything above as Specy DSL. Entity declarations, value types, commands, events, invariants, preconditions, postconditions, and reactions appear in parse order.

```domain
module DriverManagement
uses module RideManagement  // consumes RideCompleted events for rating workflows
uses module GeolocationRouting // consumes location updates for inactivity detection

// =============================================================================
// Enums
// =============================================================================

// source: driver-management.model.md
enum VerificationState {
    pendingVerification
    verified
    rejected
    suspended
    appealInReview
    permanentlySuspended
}

// source: driver-management.model.md
enum AvailabilityState {
    offline
    online
}

// source: driver-management.model.md
enum DocumentType {
    driversLicense
    passport
    nationalId
}

// source: driver-management.model.md
enum BackgroundCheckResult {
    clear
    failed
}

// source: driver-management.model.md
enum OfflineReason {
    voluntary
    inactivityTimeout
    suspension
}

// source: driver-management.model.md
enum AppealOutcome {
    reinstated
    permanentlySuspended
}

// source: driver-management.model.md
enum NotificationChannel {
    email
    sms
    push
}

// =============================================================================
// Value Objects
// =============================================================================

// source: driver-management.model.md
value EmailAddress {
    fields {
        value : string
    }
    invariants {
        validEmailFormat :: "Value must match a valid email pattern" {
            // UNCLEAR: email pattern validation not expressible as simple expression
        }
    }
}

// source: driver-management.model.md
value PhoneNumber {
    fields {
        countryCode : string
        number : string
    }
    invariants {
        validPhoneFormat :: "Country code must be valid ISO dial code and number must contain only digits" {
            // UNCLEAR: phone format validation not expressible as simple expression
        }
    }
}

// source: driver-management.model.md
value FullName {
    fields {
        firstName : string
        lastName : string
    }
    invariants {
        nonBlankName :: "Both firstName and lastName must be non-blank" {
            size(firstName) > 0 and size(lastName) > 0
        }
    }
}

// source: driver-management.model.md
value Rating {
    fields {
        value : int
    }
    invariants {
        ratingRange :: "Rating value must be between 1 and 5" {
            value >= 1 and value <= 5
        }
    }
}

// source: driver-management.model.md
value AverageRating {
    fields {
        value : decimal
        totalRatings : int
        ratingSum : int
    }
    invariants {
        nonNegativeTotals :: "Total ratings and rating sum must be non-negative" {
            totalRatings >= 0 and ratingSum >= 0
        }
        // UNCLEAR: ConsistentAverage — totalRatings == 0 OR value == ratingSum / totalRatings (division not expressible)
    }
}

// source: driver-management.model.md
value Address {
    fields {
        street : string
        city : string
        state : string
        zipCode : string
        country : string
    }
    invariants {
        nonBlankRequiredFields :: "Street, city, zipCode, and country must be non-blank" {
            size(street) > 0 and size(city) > 0 and size(zipCode) > 0 and size(country) > 0
        }
    }
}

// source: driver-management.model.md
value VehicleDetails {
    fields {
        make : string
        model : string
        year : int
        color : string
        licensePlate : string
    }
    invariants {
        validYear :: "Year must be between 1900 and current year + 1" {
            year >= 1900
        }
        nonBlankPlate :: "License plate must be non-blank" {
            size(licensePlate) > 0
        }
    }
}

// source: driver-management.model.md
value InspectionResult {
    fields {
        passed : boolean
        inspectedAt : datetime
        expiresAt : datetime
        notes : string optional
    }
    invariants {
        expiryAfterInspection :: "Expiry must be after inspection date" {
            expiresAt > inspectedAt
        }
    }
}

// source: driver-management.model.md
value AppealDetails {
    fields {
        reason : string
        submittedAt : datetime
        supportingDocumentIds : list<string> optional
    }
    invariants {
        nonBlankReason :: "Reason must be non-blank" {
            size(reason) > 0
        }
    }
}

// source: driver-management.model.md
value AppealResolution {
    fields {
        outcome : AppealOutcome
        resolvedBy : string
        resolvedAt : datetime
        justification : string
    }
    invariants {
        nonBlankJustification :: "Justification must be non-blank" {
            size(justification) > 0
        }
    }
}

// =============================================================================
// Domain Services
// =============================================================================

// source: driver-management.model.md
service DocumentExpiryChecker {
    operations {
        checkDocumentExpiry(now: datetime) : void
            :: "Scan all verified drivers for expired identity documents or vehicle inspections" {
            // Emits DocumentExpired event for each expired document found
        }
    }
}

// source: driver-management.model.md
service InactivityMonitor {
    operations {
        detectInactiveDrivers(now: datetime) : void
            :: "Find online drivers with stale location updates and issue timeout commands" {
            // Queries drivers where now - lastLocationUpdateAt > 5 minutes
            // Issues TimeoutInactiveDriver command for each
        }
    }
}

// =============================================================================
// Infrastructure Services
// =============================================================================

// source: driver-management.model.md
service BackgroundCheckService {
    operations {
        requestBackgroundCheck(driverId: uuid, fullName: FullName, documentNumber: string) : string
            :: "Submit a background check request to external screening provider" {
            // NOTE: infrastructure — result arrives asynchronously as CompleteBackgroundCheck command
        }

        getBackgroundCheckStatus(requestId: string) : string
            :: "Query external provider for current status of a background check" {
            // NOTE: infrastructure — returns PENDING, CLEAR, or FAILED
        }
    }
}

// source: driver-management.model.md
service NotificationService {
    operations {
        sendNotification(driverId: uuid, subject: string, message: string, channel: NotificationChannel) : void
            :: "Dispatch a notification to the driver through the specified channel" {
            // NOTE: infrastructure — delegates to external messaging infrastructure
        }
    }
}

// source: driver-management.model.md
service DocumentStorageService {
    operations {
        storeDocument(driverId: uuid, documentType: DocumentType, fileContent: string) : string
            :: "Upload document to external object storage and return file URL" {
            // NOTE: infrastructure — returns URL
        }

        getDocumentUrl(fileUrl: string) : string
            :: "Return a time-limited signed URL for accessing the stored document" {
            // NOTE: infrastructure
        }
    }
}

// =============================================================================
// Entities
// =============================================================================

// source: driver-management.model.md
entity IdentityDocument :: "An identity document uploaded by a driver for verification" {
    identifier documentId : UUID
    fields {
        driverId : uuid
        documentType : DocumentType
        documentNumber : string
        fileUrl : string
        uploadedAt : datetime
        expiresAt : datetime
        verified : boolean default("false")
    }

    invariants {
        nonBlankDocumentNumber :: "Document number must be non-blank" {
            size(documentNumber) > 0
        }
        nonBlankFileUrl :: "File URL must be non-blank" {
            size(fileUrl) > 0
        }
        futureExpiry :: "Expiry must be after upload date" {
            expiresAt > uploadedAt
        }
    }

    operations {
        "Upload identity document" on UploadIdentityDocument {
            creates IdentityDocument {
                driverId = uploadIdentityDocument.driverId
                documentType = uploadIdentityDocument.documentType
                documentNumber = uploadIdentityDocument.documentNumber
                fileUrl = uploadIdentityDocument.fileUrl
                expiresAt = uploadIdentityDocument.expiresAt
                uploadedAt = now()
                verified = false
            }

            postcondition documentRecordedUnverified :: "Newly uploaded documents start unverified with an upload timestamp and a future expiry" {
                state_after.verified = false
                state_after.uploadedAt is defined
                state_after.expiresAt > state_after.uploadedAt
            }

            emits IdentityDocumentUploaded {
                driverId = IdentityDocument.driverId
                documentId = IdentityDocument.documentId
                documentType = IdentityDocument.documentType
                uploadedAt = IdentityDocument.uploadedAt
            }
        }

        markVerified() :: "Mark document as verified" {
            sets IdentityDocument {
                verified = true
            }

            postcondition documentMarkedVerified :: "After verification the document's verified flag is true" {
                state_after.verified = true
            }
        }
    }
}

// source: driver-management.model.md
entity Vehicle :: "A vehicle registered by a driver" {
    identifier vehicleId : UUID
    fields {
        driverId : uuid
        details : VehicleDetails
        inspectionResult : InspectionResult optional
        registeredAt : datetime
    }

    invariants {
        // UNCLEAR: InspectionRequiredForActivation — cross-aggregate invariant with Driver.goOnline
    }

    operations {
        "Register vehicle" on RegisterVehicle {
            creates Vehicle {
                driverId = registerVehicle.driverId
                details = registerVehicle.details
                registeredAt = now()
            }

            postcondition vehicleRegistered :: "A newly registered vehicle has its details and a registration timestamp, no inspection yet" {
                state_after.details = registerVehicle.details
                state_after.registeredAt is defined
                state_after.inspectionResult is not defined
            }

            emits VehicleRegistered {
                driverId = Vehicle.driverId
                vehicleId = Vehicle.vehicleId
                details = Vehicle.details
                registeredAt = Vehicle.registeredAt
            }
        }

        "Record vehicle inspection" on RecordVehicleInspection {
            resolves Vehicle from recordVehicleInspection.vehicleId

            sets Vehicle {
                inspectionResult = recordVehicleInspection.result
            }

            postcondition inspectionStored :: "After recording, the vehicle carries the inspection outcome" {
                state_after.inspectionResult = recordVehicleInspection.result
            }

            emits VehicleInspectionRecorded {
                driverId = Vehicle.driverId
                vehicleId = Vehicle.vehicleId
                result = Vehicle.inspectionResult
                recordedAt = now()
            }
        }
    }
}

// source: driver-management.model.md
entity Driver :: "A driver who provides rides through the platform" {
    identifier driverId : UUID
    fields {
        fullName : FullName
        email : EmailAddress unique
        phone : PhoneNumber unique
        address : Address
        verificationState : VerificationState default("pendingVerification")
        availabilityState : AvailabilityState default("offline")
        averageRating : AverageRating
        totalRidesCompleted : int default("0")
        suspensionReason : string optional
        appeal : AppealDetails optional
        appealResolution : AppealResolution optional
        lastLocationUpdateAt : datetime optional
        registeredAt : datetime immutable
        verifiedAt : datetime optional
        suspendedAt : datetime optional
    }

    references {
        identityDocuments : IdentityDocument 0..N
        vehicle : Vehicle 0..1
    }

    invariants {
        singleVehicle :: "A driver has at most one active vehicle" {
            // NOTE: enforced by 0..1 cardinality in references
        }
    }

    operations {
        // === Registration ===

        "Register a new driver" on RegisterDriver {
            creates Driver {
                fullName = registerDriver.fullName
                email = registerDriver.email
                phone = registerDriver.phone
                address = registerDriver.address
                verificationState = pendingVerification
                availabilityState = offline
                averageRating = AverageRating { value = 0.0, totalRatings = 0, ratingSum = 0 }
                totalRidesCompleted = 0
                registeredAt = now()
            }

            postcondition driverIsPendingVerification :: "A freshly registered driver starts pending verification, offline, with empty rating record" {
                state_after.verificationState = pendingVerification
                state_after.availabilityState = offline
                state_after.totalRidesCompleted = 0
            }

            emits DriverRegistered {
                driverId = Driver.driverId
                fullName = Driver.fullName
                email = Driver.email
                phone = Driver.phone
                registeredAt = Driver.registeredAt
            }
        }

        // === Verification ===

        "Complete background check — clear" on CompleteBackgroundCheck {
            resolves Driver from completeBackgroundCheck.driverId

            precondition driverMustBePendingVerification :: "Driver must be pending verification" {
                Driver.verificationState = pendingVerification
            }
            precondition resultMustBeClear :: "This operation handles only the clear-result branch" {
                completeBackgroundCheck.backgroundCheckResult = clear
            }

            sets Driver {
                verificationState = verified
                verifiedAt = now()
            }

            postcondition driverBecomesVerified :: "On a clear background check the driver transitions to verified with a verification timestamp" {
                state_after.verificationState = verified
                state_after.verifiedAt is defined
            }

            emits BackgroundCheckCompleted {
                driverId = Driver.driverId
                checkId = completeBackgroundCheck.checkId
                result = clear
                completedAt = now()
            }
        }

        "Reject driver application" on RejectDriverApplication {
            resolves Driver from rejectDriverApplication.driverId

            precondition driverMustBePendingVerification :: "Only pending applicants can be rejected via background-check failure" {
                Driver.verificationState = pendingVerification
            }

            sets Driver {
                verificationState = rejected
            }

            postcondition driverBecomesRejected :: "On a failed background check the driver transitions to rejected" {
                state_after.verificationState = rejected
            }

            emits DriverApplicationRejected {
                driverId = Driver.driverId
                checkId = rejectDriverApplication.checkId
                failureReason = rejectDriverApplication.failureReason
                rejectedAt = now()
            }
        }

        // === Availability ===

        "Go online" on GoOnline {
            resolves Driver from goOnline.driverId

            precondition driverNotSuspended :: "Suspended drivers cannot go online" {
                Driver.verificationState = verified
            }
            precondition driverMustBeOffline :: "Driver must be offline to go online" {
                Driver.availabilityState = offline
            }
            precondition vehicleReadyForOnline :: "A vehicle with valid inspection is required to go online" {
                Driver.vehicle is defined
                and Driver.vehicle.inspectionResult is defined
                and Driver.vehicle.inspectionResult.passed = true
            }

            sets Driver {
                availabilityState = online
                lastLocationUpdateAt = now()
            }

            postcondition driverIsOnline :: "After going online the driver is in the online availability state with a fresh activity timestamp" {
                state_after.availabilityState = online
                state_after.lastLocationUpdateAt is defined
            }

            emits DriverWentOnline {
                driverId = Driver.driverId
                timestamp = now()
            }
        }

        "Go offline" on GoOffline {
            resolves Driver from goOffline.driverId

            precondition driverMustBeOnline :: "Driver must be online to go offline" {
                Driver.availabilityState = online
            }

            sets Driver {
                availabilityState = offline
            }

            postcondition driverIsOffline :: "After going offline the driver is in the offline availability state" {
                state_after.availabilityState = offline
            }

            emits DriverWentOffline {
                driverId = Driver.driverId
                reason = voluntary
                timestamp = now()
            }
        }

        "Timeout inactive driver" on TimeoutInactiveDriver {
            resolves Driver from timeoutInactiveDriver.driverId

            precondition driverMustBeOnline :: "Inactivity timeout only applies to online drivers" {
                Driver.availabilityState = online
            }
            // UNCLEAR: now() - Driver.lastLocationUpdateAt > 5 minutes (duration arithmetic)

            sets Driver {
                availabilityState = offline
            }

            postcondition driverIsOffline :: "An inactivity timeout transitions the driver to offline" {
                state_after.availabilityState = offline
            }

            emits DriverWentOffline {
                driverId = Driver.driverId
                reason = inactivityTimeout
                timestamp = now()
            }
        }

        // === Rating ===

        "Submit rating for driver" on SubmitRating {
            resolves Driver from submitRating.driverId

            sets Driver {
                averageRating = Driver.averageRating.incorporate(submitRating.rating)
                totalRidesCompleted = Driver.totalRidesCompleted + 1
            }

            postcondition ratingIncorporated :: "Total rides completed advances by one and average rating is recomputed by incorporating the new score" {
                state_after.totalRidesCompleted = state_before.totalRidesCompleted + 1
                state_after.averageRating.totalRatings = state_before.averageRating.totalRatings + 1
                state_after.averageRating.ratingSum = state_before.averageRating.ratingSum + submitRating.rating.value
            }

            emits RatingSubmitted {
                driverId = Driver.driverId
                rideId = submitRating.rideId
                rating = submitRating.rating
                newAverageRating = Driver.averageRating
                totalRidesCompleted = Driver.totalRidesCompleted
                submittedAt = now()
            }
        }

        // === Suspension ===

        "Suspend driver" on SuspendDriver {
            resolves Driver from suspendDriver.driverId

            precondition driverMustBeVerified :: "Driver must be verified to be suspended" {
                Driver.verificationState = verified
            }

            sets Driver {
                verificationState = suspended
                suspensionReason = suspendDriver.reason
                suspendedAt = now()
                availabilityState = offline
            }

            postcondition driverIsSuspended :: "After suspension the driver is in the suspended state, offline, with reason and timestamp recorded" {
                state_after.verificationState = suspended
                state_after.availabilityState = offline
                state_after.suspendedAt is defined
                state_after.suspensionReason is defined
            }

            emits DriverSuspended {
                driverId = Driver.driverId
                reason = suspendDriver.reason
                suspendedAt = now()
            }
        }

        // === Appeal ===

        "Submit appeal" on SubmitAppeal {
            resolves Driver from submitAppeal.driverId

            precondition driverMustBeSuspended :: "Driver must be suspended to submit appeal" {
                Driver.verificationState = suspended
            }

            sets Driver {
                verificationState = appealInReview
                appeal = submitAppeal.appeal
            }

            postcondition appealRecorded :: "After submission the driver is in appeal-in-review with the appeal recorded" {
                state_after.verificationState = appealInReview
                state_after.appeal is defined
            }

            emits AppealSubmitted {
                driverId = Driver.driverId
                appeal = submitAppeal.appeal
            }
        }

        "Reinstate driver after appeal" on ReinstateDriver {
            resolves Driver from reinstateDriver.driverId

            precondition driverMustBeAppealInReview :: "Driver must be in appeal-in-review to be reinstated" {
                Driver.verificationState = appealInReview
            }

            sets Driver {
                appealResolution = reinstateDriver.resolution
                verificationState = verified
                suspensionReason = cleared
            }

            postcondition driverIsReinstated :: "After reinstatement the driver returns to verified with the appeal resolution recorded" {
                state_after.verificationState = verified
                state_after.appealResolution is defined
                state_after.appealResolution.outcome = reinstated
            }

            emits AppealResolved {
                driverId = Driver.driverId
                resolution = reinstateDriver.resolution
                resolvedAt = now()
            }
        }

        "Permanently suspend driver after appeal" on PermanentlySuspendDriver {
            resolves Driver from permanentlySuspendDriver.driverId

            precondition driverMustBeAppealInReview :: "Driver must be in appeal-in-review to be permanently suspended" {
                Driver.verificationState = appealInReview
            }

            sets Driver {
                appealResolution = permanentlySuspendDriver.resolution
                verificationState = permanentlySuspended
            }

            postcondition driverIsPermanentlySuspended :: "After this resolution the driver is permanently suspended with the appeal resolution recorded" {
                state_after.verificationState = permanentlySuspended
                state_after.appealResolution is defined
                state_after.appealResolution.outcome = permanentlySuspended
            }

            emits AppealResolved {
                driverId = Driver.driverId
                resolution = permanentlySuspendDriver.resolution
                resolvedAt = now()
            }
        }
    }

    // Verification Lifecycle transitions
    transitions {
        [*] --> pendingVerification on "Register a new driver"
        pendingVerification --> verified on "Complete background check — clear"
        pendingVerification --> rejected on "Reject driver application"
        verified --> suspended on "Suspend driver"
        suspended --> appealInReview on "Submit appeal"
        appealInReview --> verified on "Reinstate driver after appeal"
        appealInReview --> permanentlySuspended on "Permanently suspend driver after appeal"
    }
}

// =============================================================================
// Reactions (top-level, asynchronous, cross-aggregate)
// =============================================================================

// source: driver-management.model.md — formalizes REQ-DRV-002 → REQ-DRV-003 chain
reaction initiateVerificationOnDocumentUpload triggered by IdentityDocumentUploaded
    :: "Each document upload kicks off a background check while the driver is still pending verification" {
    guard {
        // The Driver entity status is checked by the precondition on RequestBackgroundCheck;
        // here the reaction simply forwards the event to the verification machinery.
    }
    effect command RequestBackgroundCheck {
        driverId = identityDocumentUploaded.driverId
        documentId = identityDocumentUploaded.documentId
    }
}

// source: driver-management.model.md — formalizes REQ-DRV-004
reaction rejectDriverOnBackgroundCheckFailure triggered by BackgroundCheckFailed
    :: "Background-check failures auto-reject the application before any onboarding can proceed" {
    effect command RejectDriverApplication {
        driverId = backgroundCheckFailed.driverId
        checkId = backgroundCheckFailed.checkId
        failureReason = backgroundCheckFailed.failureReason
    }
}

// source: driver-management.model.md — formalizes REQ-DRV-004 (notification side)
reaction notifyOnBackgroundCheckFailure triggered by BackgroundCheckFailed
    :: "Tell the applicant their background check failed and the application is rejected" {
    effect command NotifyDriver {
        driverId = backgroundCheckFailed.driverId
        subject = "Application not approved"
        message = "Your background check could not be cleared. Reason: " + backgroundCheckFailed.failureReason
        channel = email
    }
}

// source: driver-management.model.md — formalizes REQ-DRV-022
reaction suspendOnLowRating triggered by RatingSubmitted
    :: "Suspend a driver whose average rating drops below 4.2 after more than 20 completed rides" {
    guard {
        ratingSubmitted.totalRidesCompleted > 20
        and ratingSubmitted.newAverageRating.value < 4.2
    }
    effect command SuspendDriver {
        driverId = ratingSubmitted.driverId
        reason = "Average rating below threshold (" + ratingSubmitted.newAverageRating.value + ")"
    }
}

// source: driver-management.model.md — formalizes notification of REQ-DRV-022
reaction notifyOnSuspension triggered by DriverSuspended
    :: "Always notify a driver when their account is suspended" {
    effect command NotifyDriver {
        driverId = driverSuspended.driverId
        subject = "Your driver account has been suspended"
        message = "Reason: " + driverSuspended.reason
        channel = email
    }
}

// source: driver-management.model.md — formalizes REQ-DRV-007
reaction suspendOnDocumentExpiry triggered by DocumentExpired
    :: "When a driver's identity document or vehicle inspection expires, suspend them and prompt for renewal" {
    effect command SuspendDriver {
        driverId = documentExpired.driverId
        reason = "Document expired: " + documentExpired.expiryType
    }
}

// source: driver-management.model.md — formalizes REQ-DRV-013
reaction autoOfflineOnInactivity triggered by DriverInactivityDetected
    :: "Take an online driver offline if no location update has arrived for more than five minutes" {
    effect command TimeoutInactiveDriver {
        driverId = driverInactivityDetected.driverId
        now = driverInactivityDetected.detectedAt
    }
}

// source: driver-management.model.md — notifications for resolved appeals
reaction notifyOnReinstatement triggered by AppealResolved
    :: "Tell the driver they have been reinstated after their appeal was upheld" {
    guard {
        appealResolved.resolution.outcome = reinstated
    }
    effect command NotifyDriver {
        driverId = appealResolved.driverId
        subject = "Your appeal has been upheld"
        message = "You have been reinstated. " + appealResolved.resolution.justification
        channel = email
    }
}

// source: driver-management.model.md — notifications for resolved appeals
reaction notifyOnPermanentSuspension triggered by AppealResolved
    :: "Tell the driver their appeal was denied and the suspension is now permanent" {
    guard {
        appealResolved.resolution.outcome = permanentlySuspended
    }
    effect command NotifyDriver {
        driverId = appealResolved.driverId
        subject = "Your appeal has been denied"
        message = "Your suspension is now permanent. " + appealResolved.resolution.justification
        channel = email
    }
}

// =============================================================================
// Commands
// =============================================================================

// source: driver-management.model.md
command RegisterDriver {
    fields {
        fullName : FullName
        email : EmailAddress
        phone : PhoneNumber
        address : Address
    }
}

// source: driver-management.model.md
command UploadIdentityDocument {
    fields {
        driverId : uuid
        documentType : DocumentType
        documentNumber : string
        fileUrl : string
        expiresAt : datetime
    }
}

// source: driver-management.model.md — added during policy rework
command RequestBackgroundCheck {
    fields {
        driverId : uuid
        documentId : uuid
    }
}

// source: driver-management.model.md
command CompleteBackgroundCheck {
    fields {
        driverId : uuid
        backgroundCheckResult : BackgroundCheckResult
        checkId : string
    }
}

// source: driver-management.model.md — added during policy rework
command RejectDriverApplication {
    fields {
        driverId : uuid
        checkId : string
        failureReason : string
    }
}

// source: driver-management.model.md
command RegisterVehicle {
    fields {
        driverId : uuid
        details : VehicleDetails
    }
}

// source: driver-management.model.md
command RecordVehicleInspection {
    fields {
        driverId : uuid
        vehicleId : uuid
        result : InspectionResult
    }
}

// source: driver-management.model.md
command GoOnline {
    fields {
        driverId : uuid
    }
}

// source: driver-management.model.md
command GoOffline {
    fields {
        driverId : uuid
    }
}

// source: driver-management.model.md
command TimeoutInactiveDriver {
    fields {
        driverId : uuid
        now : datetime
    }
}

// source: driver-management.model.md
command SubmitRating {
    fields {
        driverId : uuid
        rideId : uuid
        rating : Rating
    }
}

// source: driver-management.model.md
command SuspendDriver {
    fields {
        driverId : uuid
        reason : string
    }
}

// source: driver-management.model.md
command SubmitAppeal {
    fields {
        driverId : uuid
        appeal : AppealDetails
    }
}

// source: driver-management.model.md — replaces ResolveAppeal (reinstate branch)
command ReinstateDriver {
    fields {
        driverId : uuid
        resolution : AppealResolution
    }
}

// source: driver-management.model.md — replaces ResolveAppeal (permanent-suspension branch)
command PermanentlySuspendDriver {
    fields {
        driverId : uuid
        resolution : AppealResolution
    }
}

// source: driver-management.model.md
command NotifyDriver {
    fields {
        driverId : uuid
        subject : string
        message : string
        channel : NotificationChannel
    }
}

// =============================================================================
// Events
// =============================================================================

// source: driver-management.model.md
event DriverRegistered {
    fields {
        driverId : uuid
        fullName : FullName
        email : EmailAddress
        phone : PhoneNumber
        registeredAt : datetime
    }
}

// source: driver-management.model.md
event IdentityDocumentUploaded {
    fields {
        driverId : uuid
        documentId : uuid
        documentType : DocumentType
        uploadedAt : datetime
    }
}

// source: driver-management.model.md
event BackgroundCheckCompleted {
    fields {
        driverId : uuid
        checkId : string
        result : BackgroundCheckResult
        completedAt : datetime
    }
}

// source: driver-management.model.md
event BackgroundCheckFailed {
    fields {
        driverId : uuid
        checkId : string
        result : BackgroundCheckResult
        failureReason : string
        completedAt : datetime
    }
}

// source: driver-management.model.md — added during policy rework
event DriverApplicationRejected {
    fields {
        driverId : uuid
        checkId : string
        failureReason : string
        rejectedAt : datetime
    }
}

// source: driver-management.model.md
event VehicleRegistered {
    fields {
        driverId : uuid
        vehicleId : uuid
        details : VehicleDetails
        registeredAt : datetime
    }
}

// source: driver-management.model.md
event VehicleInspectionRecorded {
    fields {
        driverId : uuid
        vehicleId : uuid
        result : InspectionResult
        recordedAt : datetime
    }
}

// source: driver-management.model.md
event DriverWentOnline {
    fields {
        driverId : uuid
        timestamp : datetime
    }
}

// source: driver-management.model.md
event DriverWentOffline {
    fields {
        driverId : uuid
        reason : OfflineReason
        timestamp : datetime
    }
}

// source: driver-management.model.md — emitted by InactivityMonitor when stale-location detection fires
event DriverInactivityDetected {
    fields {
        driverId : uuid
        lastLocationUpdateAt : datetime
        detectedAt : datetime
    }
}

// source: driver-management.model.md
event RatingSubmitted {
    fields {
        driverId : uuid
        rideId : uuid
        rating : Rating
        newAverageRating : AverageRating
        totalRidesCompleted : int
        submittedAt : datetime
    }
}

// source: driver-management.model.md
event DriverSuspended {
    fields {
        driverId : uuid
        reason : string
        suspendedAt : datetime
    }
}

// source: driver-management.model.md
event AppealSubmitted {
    fields {
        driverId : uuid
        appeal : AppealDetails
    }
}

// source: driver-management.model.md
event AppealResolved {
    fields {
        driverId : uuid
        resolution : AppealResolution
        resolvedAt : datetime
    }
}

// source: driver-management.model.md
event DriverNotified {
    fields {
        driverId : uuid
        subject : string
        channel : NotificationChannel
        sentAt : datetime
    }
}

// source: driver-management.model.md
event DocumentExpired {
    fields {
        driverId : uuid
        documentId : uuid optional
        vehicleId : uuid optional
        expiryType : string
        expiredAt : datetime
    }
}
```

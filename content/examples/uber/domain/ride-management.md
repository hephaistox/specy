---
title: "Domain Model — Ride Management"
description: "Ride, RideRequest, RideOffer entities with the full lifecycle from request through matching, dispatch, tracking, completion, and cancellation. Safety reporting and emergency flow. Narrative with concrete .domain DSL."
layout: "single"
type: "examples"
---


Bounded Context: **Ride Management** (RIDE)

Responsibility: Ride lifecycle from request to completion — matching, dispatch, tracking, cancellation, completion, safety.

**Design decision**: The ride lifecycle is split into two aggregates for complexity management:
- **RideRequest** handles the demand side — from rider intent through driver matching. Its lifecycle ends when both parties agree (driver accepts) or when matching fails.
- **Ride** handles the fulfillment side — from driver assignment through transportation to completion. A Ride is created when a RideRequest is matched.

This separation ensures that matching logic (offers, timeouts, retries) does not pollute the trip execution model (tracking, safety, fare finalization), and vice versa.

> **Known modeling gap in this example.** This page is rendered verbatim from the source `.model.md` and `.domain` files. One soundness gap is worth flagging:
>
> - A relative temporal event references `ride.estimatedDriverArrivalTime + 5 minutes` as its offset (in `DriverArrivalDeadlineElapsed`), but the `Ride` entity does not declare an `estimatedDriverArrivalTime` field explicitly. The intent is clear from context — the ETA is computed by Geolocation &amp; Routing and stored on the ride at offer-acceptance time — but the domain model should either declare the field on `Ride` or compute it through a helper.
>
> This is the kind of finding a property-based test would surface immediately: the test generator would try to evaluate the temporal-event offset and fail on the missing field.

---

## Context Map

| Relationship | Upstream BC | Downstream BC | Pattern | Requirement |
|---|---|---|---|---|
| Nearby driver query | Geolocation & Routing | Ride Management | ACL (GeolocationGateway) | REQ-RIDE-004, REQ-RIDE-013 |
| Fare estimate computation | Payment | Ride Management | ACL (PaymentGateway) | REQ-RIDE-003 |
| Final fare computation | Payment | Ride Management | ACL (PaymentGateway) | REQ-RIDE-015 |
| Payment capture | Payment | Ride Management | ACL (PaymentGateway) | REQ-RIDE-016 |
| Cancellation fee charge | Payment | Ride Management | ACL (PaymentGateway) | REQ-RIDE-011, REQ-RIDE-021 |
| Rider status verification | Rider Management | Ride Management | ACL | REQ-RIDE-002 |
| Driver suspension | Driver Management | Ride Management | Published Language (event) | REQ-RIDE-023, REQ-RIDE-026 |
| Driver reliability signal | Ride Management | Driver Management | Published Language (event) | REQ-RIDE-027 |
| Notification delivery | Notification (generic) | Ride Management | OHS | REQ-RIDE-006, REQ-RIDE-007, REQ-RIDE-010, REQ-RIDE-025, REQ-RIDE-030, REQ-RIDE-031, REQ-RIDE-032 |

---

## Value Types

```domain
// =============================================================================
// Enums
// =============================================================================

// realizes: REQ-RIDE-001, REQ-RIDE-004, REQ-RIDE-006, REQ-RIDE-007, REQ-RIDE-020
enum RideRequestStatus {
    searching       // actively matching — offers being sent to drivers
    matched         // a driver accepted — terminal success, Ride will be created
    cancelled       // matching failed or rider cancelled — terminal failure
}

// realizes: REQ-RIDE-007, REQ-RIDE-010, REQ-RIDE-012, REQ-RIDE-014,
//           REQ-RIDE-021, REQ-RIDE-022
enum RideStatus {
    driverEnRoute   // driver accepted, heading to pickup
    driverArrived   // driver at pickup location, waiting for rider
    inProgress      // rider aboard, trip underway
    completed       // arrived at destination — terminal
    cancelled       // cancelled after match (no-show, rider/driver cancel) — terminal
}

// realizes: REQ-RIDE-005, REQ-RIDE-007
enum RideOfferStatus {
    pending
    accepted
    rejected
    timeout
    retracted
}

// realizes: REQ-RIDE-006, REQ-RIDE-011, REQ-RIDE-020, REQ-RIDE-021, REQ-RIDE-022, REQ-RIDE-024
enum CancellationReason {
    // RideRequest-scoped reasons
    riderCancelledBeforeMatch
    noDriverAvailable
    // Ride-scoped reasons
    riderCancelledAfterMatch
    driverCancelled
    riderNoShow
    driverNoShow            // driver failed to arrive within ETA + grace period
}

// realizes: REQ-RIDE-030, REQ-RIDE-033
enum SafetyReportSeverity { low, medium, high, critical }

// realizes: REQ-RIDE-030
enum EmergencyEventType { riderEmergency, driverEmergency }

// realizes: REQ-RIDE-008
enum RideScheduleType { immediate, scheduled }

// =============================================================================
// Value Objects
// =============================================================================

// realizes: REQ-RIDE-001, REQ-RIDE-010, REQ-RIDE-012, REQ-RIDE-014
value Location {
    fields {
        latitude  : decimal min(-90) max(90)
        longitude : decimal min(-180) max(180)
    }
}

// realizes: REQ-RIDE-013
value Route {
    fields {
        waypoints      : list<Location>
        distanceMeters : int min(0)
        durationSeconds: int min(0)
    }
}

// realizes: REQ-RIDE-003
value FareEstimate {
    fields {
        amount          : decimal min(0)
        currency        : string maxLength(3) default("USD")
        surgeMultiplier : decimal min(1) default("1.0")
        distanceMeters  : int min(0)
        durationSeconds : int min(0)
    }
    invariants {
        amountNonNegative :: "Fare estimate must be non-negative" {
            amount >= 0
        }
    }
}

// realizes: REQ-RIDE-015
value FinalFare {
    fields {
        amount               : decimal min(0)
        currency             : string maxLength(3) default("USD")
        surgeMultiplier      : decimal min(1)
        actualDistanceMeters : int min(0)
        actualDurationSeconds: int min(0)
    }
}

// realizes: REQ-RIDE-020, REQ-RIDE-021, REQ-RIDE-022, REQ-RIDE-011
value CancellationDetail {
    fields {
        reason      : CancellationReason
        cancelledBy : string         // "rider", "driver", "system"
        cancelledAt : datetime
        feeCharged  : boolean default("false")
        feeAmount   : decimal optional min(0)
    }
}

// realizes: REQ-RIDE-031
value TripSharingLink {
    fields {
        linkToken    : string
        contactName  : string maxLength(100)
        contactPhone : string maxLength(20)
        activatedAt  : datetime
        expiresAt    : datetime
    }
}
```

---

## Entities

```domain
// =============================================================================
// RideOffer — child entity of RideRequest
// =============================================================================

// realizes: REQ-RIDE-004, REQ-RIDE-005, REQ-RIDE-007
entity RideOffer :: "An offer made to a specific driver during matching" {
    identifier id : UUID
    fields {
        driverId       : uuid
        status         : RideOfferStatus default("pending")
        offeredAt      : datetime immutable pastOrPresent
        respondedAt    : datetime optional pastOrPresent
        timeoutSeconds : int default("15") min(1)
    }
    references {
        rideRequest : RideRequest 1..1
    }
    invariants {
        responseAfterOffer :: "Response must be after offer" {
            if respondedAt is defined { respondedAt >= offeredAt }
        }
    }
}

// =============================================================================
// EmergencyEvent — child entity of Ride
// =============================================================================

// realizes: REQ-RIDE-030
entity EmergencyEvent :: "An emergency triggered during a ride" {
    identifier id : UUID
    fields {
        type        : EmergencyEventType
        triggeredBy : string
        triggeredAt : datetime immutable pastOrPresent
        location    : Location
        resolved    : boolean default("false")
        resolvedAt  : datetime optional
    }
    references {
        ride : Ride 1..1
    }
}

// =============================================================================
// SafetyReport — child entity of Ride
// =============================================================================

// realizes: REQ-RIDE-033
entity SafetyReport :: "A post-ride safety report filed by rider or driver" {
    identifier id : UUID
    fields {
        reportedBy  : string
        severity    : SafetyReportSeverity
        description : string maxLength(2000)
        reportedAt  : datetime immutable pastOrPresent
        escalated   : boolean default("false")
        escalatedAt : datetime optional
    }
    references {
        ride : Ride 1..1
    }
}
```

---

## Aggregates

### RideRequest — Demand-Side Aggregate

The **RideRequest** aggregate manages everything from the rider's intent to the moment both parties agree. It owns the matching lifecycle.

```domain
// realizes: REQ-RIDE-001, REQ-RIDE-002, REQ-RIDE-003, REQ-RIDE-004, REQ-RIDE-005,
//           REQ-RIDE-006, REQ-RIDE-007, REQ-RIDE-008, REQ-RIDE-020
entity RideRequest :: "A rider's request for transportation, covering matching until a driver accepts" {
    identifier id : UUID
    fields {
        riderId              : uuid
        status               : RideRequestStatus default("searching")
        scheduleType         : RideScheduleType default("immediate")
        scheduledPickupTime  : datetime optional futureOrPresent
        pickupLocation       : Location
        dropoffLocation      : Location
        fareEstimate         : FareEstimate optional
        cancellation         : CancellationDetail optional
        matchedDriverId      : uuid optional
        matchedAt            : datetime optional
        createdAt            : datetime immutable pastOrPresent
        updatedAt            : datetime pastOrPresent
    }
    references {
        offers : RideOffer 0..N
    }

    policies {
        // realizes: REQ-RIDE-002
        riderMustBeActive(riderId: uuid) :: "Only active riders can request rides" {
            // Verified via Rider Management ACL — rider status must be active
        }

        // realizes: REQ-RIDE-004
        requestMustBeSearching(rideRequest: RideRequest) :: "Can only match while searching" {
            rideRequest.status = searching
        }

        // realizes: REQ-RIDE-020
        requestCanBeCancelledByRider(rideRequest: RideRequest) :: "Rider can cancel while searching" {
            rideRequest.status = searching
        }
    }

    invariants {
        // realizes: REQ-RIDE-001
        pickupAndDropoffRequired :: "Must have both pickup and dropoff" {
            pickupLocation is defined and dropoffLocation is defined
        }

        // realizes: REQ-RIDE-008
        scheduledRideHasPickupTime :: "Scheduled ride must have future pickup time" {
            if scheduleType = scheduled { scheduledPickupTime is defined }
        }

        // realizes: REQ-RIDE-007
        matchedRequestHasDriver :: "A matched request must have a driver" {
            if status = matched { matchedDriverId is defined }
        }
    }

    operations {
        // realizes: REQ-RIDE-001, REQ-RIDE-002, REQ-RIDE-003
        "Request a ride" on RequestRide {
            policy riderMustBeActive(requestRide.riderId)

            creates RideRequest {
                riderId         = requestRide.riderId
                status          = searching
                scheduleType    = requestRide.scheduleType
                scheduledPickupTime = requestRide.scheduledPickupTime
                pickupLocation  = requestRide.pickupLocation
                dropoffLocation = requestRide.dropoffLocation
                fareEstimate    = PaymentGateway.computeFareEstimate(
                                    requestRide.pickupLocation, requestRide.dropoffLocation)
                createdAt       = now()
                updatedAt       = now()
            }

            emits RideRequested {
                rideRequestId   = RideRequest.id
                riderId         = RideRequest.riderId
                pickupLocation  = RideRequest.pickupLocation
                dropoffLocation = RideRequest.dropoffLocation
                fareEstimate    = RideRequest.fareEstimate
                scheduleType    = RideRequest.scheduleType
                requestedAt     = RideRequest.createdAt
            }
        }

        // realizes: REQ-RIDE-004
        "Initiate driver matching" when RideRequested then InitiateMatching {
            resolves RideRequest from initiateMatching.rideRequestId

            policy requestMustBeSearching(RideRequest)

            MatchingService.findAndOfferDriver(RideRequest)
              :: "Query Geo for nearby drivers and offer to closest"
        }

        // realizes: REQ-RIDE-005
        "Handle driver offer timeout" on HandleOfferTimeout {
            resolves RideRequest from handleOfferTimeout.rideRequestId

            policy requestMustBeSearching(RideRequest)

            sets RideOffer {
                status      = timeout
                respondedAt = now()
            }

            emits RideOfferTimedOut {
                rideRequestId = RideRequest.id
                offerId       = RideOffer.id
                driverId      = RideOffer.driverId
                timedOutAt    = now()
            }

            MatchingService.findAndOfferDriver(RideRequest)
              :: "Offer to next closest eligible driver"
        }

        // realizes: REQ-RIDE-006
        "Cancel request — no driver available" on CancelRequestNoDriver {
            resolves RideRequest from cancelRequestNoDriver.rideRequestId

            policy requestMustBeSearching(RideRequest)

            sets RideRequest {
                status = cancelled
                cancellation = CancellationDetail {
                    reason      = noDriverAvailable
                    cancelledBy = "system"
                    cancelledAt = now()
                    feeCharged  = false
                }
                updatedAt = now()
            }

            NotificationService.notifyRider(RideRequest.riderId,
              "No drivers available nearby. Your ride request has been cancelled.")

            emits RideRequestCancelled {
                rideRequestId = RideRequest.id
                riderId       = RideRequest.riderId
                reason        = noDriverAvailable
                cancelledAt   = now()
            }
        }

        // realizes: REQ-RIDE-007
        "Driver accepts ride offer" on AcceptRideOffer {
            resolves RideRequest from acceptRideOffer.rideRequestId

            policy requestMustBeSearching(RideRequest)

            sets RideOffer {
                status      = accepted
                respondedAt = now()
            }

            sets RideRequest {
                status          = matched
                matchedDriverId = acceptRideOffer.driverId
                matchedAt       = now()
                updatedAt       = now()
            }

            emits RideRequestMatched {
                rideRequestId   = RideRequest.id
                riderId         = RideRequest.riderId
                driverId        = RideRequest.matchedDriverId
                pickupLocation  = RideRequest.pickupLocation
                dropoffLocation = RideRequest.dropoffLocation
                fareEstimate    = RideRequest.fareEstimate
                matchedAt       = RideRequest.matchedAt
            }
        }

        // realizes: REQ-RIDE-020
        "Rider cancels request" on CancelRequestByRider {
            resolves RideRequest from cancelRequestByRider.rideRequestId

            policy requestCanBeCancelledByRider(RideRequest)

            sets RideRequest {
                status = cancelled
                cancellation = CancellationDetail {
                    reason      = riderCancelledBeforeMatch
                    cancelledBy = "rider"
                    cancelledAt = now()
                    feeCharged  = false
                }
                updatedAt = now()
            }

            emits RideRequestCancelledByRider {
                rideRequestId = RideRequest.id
                riderId       = RideRequest.riderId
                cancelledAt   = now()
            }
        }
    }

    // State Machine
    transitions {
        [*] --> searching on "Request a ride"
        searching --> matched on "Driver accepts ride offer"
        searching --> cancelled on "Rider cancels request", "Cancel request — no driver available"
    }
}
```

---

### Ride — Fulfillment-Side Aggregate

The **Ride** aggregate manages the actual transportation — from driver heading to pickup through trip completion. A Ride is created when a RideRequest reaches `matched` status.

```domain
// realizes: REQ-RIDE-007, REQ-RIDE-010, REQ-RIDE-011, REQ-RIDE-012, REQ-RIDE-013,
//           REQ-RIDE-014, REQ-RIDE-015, REQ-RIDE-016, REQ-RIDE-021, REQ-RIDE-022,
//           REQ-RIDE-023, REQ-RIDE-030, REQ-RIDE-031, REQ-RIDE-032, REQ-RIDE-033
entity Ride :: "The actual ride from driver assignment through trip completion" {
    identifier id : UUID
    fields {
        rideRequestId          : uuid immutable
        riderId                : uuid immutable
        driverId               : uuid
        status                 : RideStatus default("driverEnRoute")
        pickupLocation         : Location immutable
        dropoffLocation        : Location immutable
        fareEstimate           : FareEstimate immutable
        actualPickupLocation   : Location optional
        actualPickupTime       : datetime optional pastOrPresent
        actualDropoffLocation  : Location optional
        actualDropoffTime      : datetime optional pastOrPresent
        finalFare              : FinalFare optional
        currentRoute           : Route optional
        cancellation           : CancellationDetail optional
        tripSharingActive      : boolean default("false")
        createdAt              : datetime immutable pastOrPresent
        updatedAt              : datetime pastOrPresent
    }
    references {
        emergencyEvents   : EmergencyEvent 0..N
        safetyReports     : SafetyReport 0..N
        tripSharingLinks  : TripSharingLink 0..N
    }

    policies {
        // realizes: REQ-RIDE-010
        rideMustBeDriverEnRoute(ride: Ride) :: "Driver must be en route to signal arrival" {
            ride.status = driverEnRoute
        }

        // realizes: REQ-RIDE-012
        rideMustBeDriverArrived(ride: Ride) :: "Driver must have arrived to start ride" {
            ride.status = driverArrived
        }

        // realizes: REQ-RIDE-014
        rideMustBeInProgress(ride: Ride) :: "Ride must be in progress to complete" {
            ride.status = inProgress
        }

        // realizes: REQ-RIDE-021
        rideCanBeCancelledByRider(ride: Ride) :: "Rider can cancel while driver en route or arrived" {
            ride.status in { driverEnRoute, driverArrived }
        }

        // realizes: REQ-RIDE-022
        rideCanBeCancelledByDriver(ride: Ride) :: "Driver can cancel while en route" {
            ride.status = driverEnRoute
        }

        // realizes: REQ-RIDE-011
        rideMustBeDriverArrivedForNoShow(ride: Ride) :: "No-show only when driver arrived" {
            ride.status = driverArrived
        }

        // realizes: REQ-RIDE-030
        rideMustBeActiveForEmergency(ride: Ride) :: "Emergency requires an active ride" {
            ride.status in { driverEnRoute, driverArrived, inProgress }
        }

        // realizes: REQ-RIDE-033
        rideMustBeCompletedForSafetyReport(ride: Ride) :: "Safety reports filed after completion" {
            ride.status = completed
        }
    }

    invariants {
        // realizes: REQ-RIDE-014
        completedRideHasActualTimes :: "Completed ride must have actual pickup and dropoff data" {
            if status = completed {
                actualPickupTime is defined and actualDropoffTime is defined
                and actualPickupLocation is defined and actualDropoffLocation is defined
            }
        }

        // realizes: REQ-RIDE-015
        completedRideHasFinalFare :: "Completed ride must have a final fare" {
            if status = completed { finalFare is defined }
        }
    }

    operations {
        // =====================================================================
        // Ride Creation — triggered by RideRequestMatched event
        // =====================================================================

        // realizes: REQ-RIDE-007
        "Create ride from matched request" when RideRequestMatched then CreateRide {
            creates Ride {
                rideRequestId   = createRide.rideRequestId
                riderId         = createRide.riderId
                driverId        = createRide.driverId
                status          = driverEnRoute
                pickupLocation  = createRide.pickupLocation
                dropoffLocation = createRide.dropoffLocation
                fareEstimate    = createRide.fareEstimate
                createdAt       = now()
                updatedAt       = now()
            }

            NotificationService.notifyRider(Ride.riderId,
              "A driver has been assigned. They are on their way.")

            emits RideCreated {
                rideId          = Ride.id
                rideRequestId   = Ride.rideRequestId
                riderId         = Ride.riderId
                driverId        = Ride.driverId
                pickupLocation  = Ride.pickupLocation
                dropoffLocation = Ride.dropoffLocation
                fareEstimate    = Ride.fareEstimate
                createdAt       = Ride.createdAt
            }
        }

        // =====================================================================
        // Pickup Phase
        // =====================================================================

        // realizes: REQ-RIDE-010
        "Driver arrives at pickup" on SignalDriverArrival {
            resolves Ride from signalDriverArrival.rideId

            policy rideMustBeDriverEnRoute(Ride)

            sets Ride {
                status    = driverArrived
                updatedAt = now()
            }

            NotificationService.notifyRider(Ride.riderId,
              "Your driver has arrived at the pickup point.")

            emits DriverArrived {
                rideId    = Ride.id
                riderId   = Ride.riderId
                driverId  = Ride.driverId
                arrivedAt = now()
            }
        }

        // realizes: REQ-RIDE-011
        "Cancel ride — rider no-show" on CancelRideNoShow {
            resolves Ride from cancelRideNoShow.rideId

            policy rideMustBeDriverArrivedForNoShow(Ride)
            // Caused by: temporal event RiderBoardingDeadlineElapsed → cancelOnRiderNoShow policy

            sets Ride {
                status = cancelled
                cancellation = CancellationDetail {
                    reason      = riderNoShow
                    cancelledBy = "system"
                    cancelledAt = now()
                    feeCharged  = true
                    feeAmount   = PaymentGateway.computeCancellationFee(Ride.rideRequestId)
                }
                updatedAt = now()
            }

            PaymentGateway.chargeCancellationFee(Ride.riderId, Ride.cancellation.feeAmount)

            emits RideCancelledNoShow {
                rideId    = Ride.id
                riderId   = Ride.riderId
                driverId  = Ride.driverId
                feeAmount = Ride.cancellation.feeAmount
                cancelledAt = now()
            }
        }

        // realizes: REQ-RIDE-024, REQ-RIDE-025
        "Cancel ride — driver no-show" on CancelRideDriverNoShow {
            resolves Ride from cancelRideDriverNoShow.rideId

            policy rideMustBeDriverEnRoute(Ride)
            // Caused by: temporal event DriverArrivalDeadlineElapsed → cancelOnDriverNoShow policy

            sets Ride {
                status = cancelled
                cancellation = CancellationDetail {
                    reason      = driverNoShow
                    cancelledBy = "system"
                    cancelledAt = now()
                    feeCharged  = false
                }
                updatedAt = now()
            }

            NotificationService.notifyRider(Ride.riderId,
              "Your driver did not arrive. We are finding you a new driver.")

            emits RideCancelledDriverNoShow {
                rideId   = Ride.id
                riderId  = Ride.riderId
                driverId = Ride.driverId
                cancelledAt = now()
            }
        }

        // =====================================================================
        // Trip Phase
        // =====================================================================

        // realizes: REQ-RIDE-012
        "Start the ride" on StartRide {
            resolves Ride from startRide.rideId

            policy rideMustBeDriverArrived(Ride)

            sets Ride {
                status               = inProgress
                actualPickupLocation = startRide.pickupLocation
                actualPickupTime     = now()
                updatedAt            = now()
            }

            emits RideStarted {
                rideId               = Ride.id
                riderId              = Ride.riderId
                driverId             = Ride.driverId
                actualPickupLocation = Ride.actualPickupLocation
                startedAt            = Ride.actualPickupTime
            }
        }

        // realizes: REQ-RIDE-013
        "Update ride tracking" on UpdateRideTracking {
            resolves Ride from updateRideTracking.rideId

            policy rideMustBeInProgress(Ride)

            sets Ride {
                currentRoute = GeolocationGateway.getCurrentRoute(Ride.id)
                updatedAt    = now()
            }

            emits RideLocationUpdated {
                rideId          = Ride.id
                currentLocation = updateRideTracking.currentLocation
                updatedAt       = now()
            }
        }

        // realizes: REQ-RIDE-014, REQ-RIDE-015, REQ-RIDE-016
        "Complete the ride" on CompleteRide {
            resolves Ride from completeRide.rideId

            policy rideMustBeInProgress(Ride)

            sets Ride {
                status                = completed
                actualDropoffLocation = completeRide.dropoffLocation
                actualDropoffTime     = now()
                finalFare             = PaymentGateway.computeFinalFare(
                                          Ride.rideRequestId,
                                          Ride.actualPickupLocation,
                                          completeRide.dropoffLocation,
                                          Ride.actualPickupTime, now())
                updatedAt             = now()
            }

            PaymentGateway.capturePayment(Ride.riderId, Ride.finalFare)

            emits RideCompleted {
                rideId               = Ride.id
                riderId              = Ride.riderId
                driverId             = Ride.driverId
                actualDropoffLocation = Ride.actualDropoffLocation
                finalFare            = Ride.finalFare
                completedAt          = Ride.actualDropoffTime
            }
        }

        // =====================================================================
        // Cancellation (post-match)
        // =====================================================================

        // realizes: REQ-RIDE-021
        "Rider cancels ride after match" on CancelRideByRider {
            resolves Ride from cancelRideByRider.rideId

            policy rideCanBeCancelledByRider(Ride)

            sets Ride {
                status = cancelled
                cancellation = CancellationDetail {
                    reason      = riderCancelledAfterMatch
                    cancelledBy = "rider"
                    cancelledAt = now()
                    feeCharged  = true
                    feeAmount   = PaymentGateway.computeCancellationFee(Ride.rideRequestId)
                }
                updatedAt = now()
            }

            PaymentGateway.chargeCancellationFee(Ride.riderId, Ride.cancellation.feeAmount)

            emits RideCancelledByRider {
                rideId    = Ride.id
                riderId   = Ride.riderId
                driverId  = Ride.driverId
                feeAmount = Ride.cancellation.feeAmount
                cancelledAt = now()
            }
        }

        // realizes: REQ-RIDE-022, REQ-RIDE-023
        "Driver cancels ride" on CancelRideByDriver {
            resolves Ride from cancelRideByDriver.rideId

            policy rideCanBeCancelledByDriver(Ride)

            sets Ride {
                status = cancelled
                cancellation = CancellationDetail {
                    reason      = driverCancelled
                    cancelledBy = "driver"
                    cancelledAt = now()
                    feeCharged  = false
                }
                updatedAt = now()
            }

            emits RideCancelledByDriver {
                rideId   = Ride.id
                riderId  = Ride.riderId
                driverId = cancelRideByDriver.driverId
                cancelledAt = now()
            }
        }

        // =====================================================================
        // Safety
        // =====================================================================

        // realizes: REQ-RIDE-030
        "Trigger emergency" on TriggerEmergency {
            resolves Ride from triggerEmergency.rideId

            policy rideMustBeActiveForEmergency(Ride)

            creates EmergencyEvent {
                type        = triggerEmergency.emergencyType
                triggeredBy = triggerEmergency.triggeredBy
                triggeredAt = now()
                location    = GeolocationGateway.getCurrentLocation(Ride.id)
                ride        = Ride
            }

            NotificationService.shareLocationWithEmergencyServices(Ride.id, EmergencyEvent.location)
            NotificationService.notifySafetyTeam(Ride.id, EmergencyEvent)

            emits EmergencyTriggered {
                rideId      = Ride.id
                emergencyId = EmergencyEvent.id
                type        = EmergencyEvent.type
                triggeredBy = EmergencyEvent.triggeredBy
                location    = EmergencyEvent.location
                triggeredAt = EmergencyEvent.triggeredAt
            }
        }

        // realizes: REQ-RIDE-031
        "Activate trip sharing" on ActivateTripSharing {
            resolves Ride from activateTripSharing.rideId

            sets Ride {
                tripSharingActive = true
                updatedAt         = now()
            }

            NotificationService.sendTrackingLink(activateTripSharing.contacts, Ride.id)

            emits TripSharingActivated {
                rideId      = Ride.id
                riderId     = Ride.riderId
                activatedAt = now()
            }
        }

        // realizes: REQ-RIDE-032
        "Detect unusual stop" on DetectUnusualStop {
            resolves Ride from detectUnusualStop.rideId

            policy rideMustBeInProgress(Ride)

            NotificationService.sendSafetyCheck(Ride.riderId, Ride.id,
              detectUnusualStop.stopLocation)

            emits UnusualStopDetected {
                rideId       = Ride.id
                riderId      = Ride.riderId
                driverId     = Ride.driverId
                stopLocation = detectUnusualStop.stopLocation
                detectedAt   = now()
            }
        }

        // realizes: REQ-RIDE-033
        "File safety report" on FileSafetyReport {
            resolves Ride from fileSafetyReport.rideId

            policy rideMustBeCompletedForSafetyReport(Ride)

            creates SafetyReport {
                ride        = Ride
                reportedBy  = fileSafetyReport.reportedBy
                severity    = fileSafetyReport.severity
                description = fileSafetyReport.description
                reportedAt  = now()
                escalated   = true
                escalatedAt = now()
            }

            NotificationService.escalateToSafetyTeam(Ride.id, SafetyReport)

            emits SafetyReportFiled {
                rideId     = Ride.id
                reportId   = SafetyReport.id
                reportedBy = SafetyReport.reportedBy
                severity   = SafetyReport.severity
                reportedAt = SafetyReport.reportedAt
            }
        }
    }

    // State Machine
    transitions {
        [*] --> driverEnRoute on "Create ride from matched request"
        driverEnRoute --> driverArrived on "Driver arrives at pickup"
        driverEnRoute --> cancelled on "Rider cancels ride after match", "Driver cancels ride", "Cancel ride — driver no-show"
        driverArrived --> inProgress on "Start the ride"
        driverArrived --> cancelled on "Rider cancels ride after match", "Cancel ride — rider no-show"
        inProgress --> completed on "Complete the ride"
    }
}
```

---

## Commands

```domain
// =============================================================================
// RideRequest Commands
// =============================================================================

// realizes: REQ-RIDE-001, REQ-RIDE-002, REQ-RIDE-003, REQ-RIDE-008
command RequestRide {
    fields {
        riderId             : uuid
        pickupLocation      : Location
        dropoffLocation     : Location
        scheduleType        : RideScheduleType default("immediate")
        scheduledPickupTime : datetime optional
    }
}

// realizes: REQ-RIDE-004
command InitiateMatching {
    fields {
        rideRequestId : uuid
    }
}

// realizes: REQ-RIDE-005
command HandleOfferTimeout {
    fields {
        rideRequestId : uuid
        offerId       : uuid
        driverId      : uuid
    }
}

// realizes: REQ-RIDE-006
command CancelRequestNoDriver {
    fields {
        rideRequestId : uuid
    }
}

// realizes: REQ-RIDE-007
command AcceptRideOffer {
    fields {
        rideRequestId : uuid
        offerId       : uuid
        driverId      : uuid
    }
}

// realizes: REQ-RIDE-020
command CancelRequestByRider {
    fields {
        rideRequestId : uuid
        riderId       : uuid
    }
}

// =============================================================================
// Ride Commands
// =============================================================================

// realizes: REQ-RIDE-007
command CreateRide {
    fields {
        rideRequestId   : uuid
        riderId         : uuid
        driverId        : uuid
        pickupLocation  : Location
        dropoffLocation : Location
        fareEstimate    : FareEstimate
    }
}

// realizes: REQ-RIDE-010
command SignalDriverArrival {
    fields {
        rideId   : uuid
        driverId : uuid
    }
}

// realizes: REQ-RIDE-011
command CancelRideNoShow {
    fields {
        rideId : uuid
    }
}

// realizes: REQ-RIDE-012
command StartRide {
    fields {
        rideId         : uuid
        pickupLocation : Location
    }
}

// realizes: REQ-RIDE-013
command UpdateRideTracking {
    fields {
        rideId          : uuid
        currentLocation : Location
    }
}

// realizes: REQ-RIDE-014, REQ-RIDE-015, REQ-RIDE-016
command CompleteRide {
    fields {
        rideId          : uuid
        dropoffLocation : Location
    }
}

// realizes: REQ-RIDE-021
command CancelRideByRider {
    fields {
        rideId  : uuid
        riderId : uuid
    }
}

// realizes: REQ-RIDE-022
command CancelRideByDriver {
    fields {
        rideId   : uuid
        driverId : uuid
    }
}

// realizes: REQ-RIDE-024
command CancelRideDriverNoShow {
    fields {
        rideId : uuid
    }
}

// realizes: REQ-RIDE-030
command TriggerEmergency {
    fields {
        rideId        : uuid
        triggeredBy   : string
        emergencyType : EmergencyEventType
    }
}

// realizes: REQ-RIDE-031
command ActivateTripSharing {
    fields {
        rideId   : uuid
        contacts : list<TripSharingLink>
    }
}

// realizes: REQ-RIDE-032
command DetectUnusualStop {
    fields {
        rideId              : uuid
        stopLocation        : Location
        stoppedSinceSeconds : int
    }
}

// realizes: REQ-RIDE-033
command FileSafetyReport {
    fields {
        rideId      : uuid
        reportedBy  : string
        severity    : SafetyReportSeverity
        description : string maxLength(2000)
    }
}
```

---

## Events

```domain
// =============================================================================
// RideRequest Events
// =============================================================================

// realizes: REQ-RIDE-001, REQ-RIDE-003
event RideRequested {
    fields {
        rideRequestId   : uuid
        riderId         : uuid
        pickupLocation  : Location
        dropoffLocation : Location
        fareEstimate    : FareEstimate
        scheduleType    : RideScheduleType
        requestedAt     : datetime
    }
}

// realizes: REQ-RIDE-005
event RideOfferTimedOut {
    fields {
        rideRequestId : uuid
        offerId       : uuid
        driverId      : uuid
        timedOutAt    : datetime
    }
}

// realizes: REQ-RIDE-007
// KEY EVENT: bridges RideRequest → Ride. Triggers Ride creation.
event RideRequestMatched {
    fields {
        rideRequestId   : uuid
        riderId         : uuid
        driverId        : uuid
        pickupLocation  : Location
        dropoffLocation : Location
        fareEstimate    : FareEstimate
        matchedAt       : datetime
    }
}

// realizes: REQ-RIDE-006
event RideRequestCancelled {
    fields {
        rideRequestId : uuid
        riderId       : uuid
        reason        : CancellationReason
        cancelledAt   : datetime
    }
}

// realizes: REQ-RIDE-020
event RideRequestCancelledByRider {
    fields {
        rideRequestId : uuid
        riderId       : uuid
        cancelledAt   : datetime
    }
}

// =============================================================================
// Ride Events
// =============================================================================

// realizes: REQ-RIDE-007
event RideCreated {
    fields {
        rideId          : uuid
        rideRequestId   : uuid
        riderId         : uuid
        driverId        : uuid
        pickupLocation  : Location
        dropoffLocation : Location
        fareEstimate    : FareEstimate
        createdAt       : datetime
    }
}

// realizes: REQ-RIDE-010
event DriverArrived {
    fields {
        rideId    : uuid
        riderId   : uuid
        driverId  : uuid
        arrivedAt : datetime
    }
}

// realizes: REQ-RIDE-012
event RideStarted {
    fields {
        rideId               : uuid
        riderId              : uuid
        driverId             : uuid
        actualPickupLocation : Location
        startedAt            : datetime
    }
}

// realizes: REQ-RIDE-013
event RideLocationUpdated {
    fields {
        rideId          : uuid
        currentLocation : Location
        updatedAt       : datetime
    }
}

// realizes: REQ-RIDE-014
event RideCompleted {
    fields {
        rideId                : uuid
        riderId               : uuid
        driverId              : uuid
        actualDropoffLocation : Location
        finalFare             : FinalFare
        completedAt           : datetime
    }
}

// realizes: REQ-RIDE-011
event RideCancelledNoShow {
    fields {
        rideId      : uuid
        riderId     : uuid
        driverId    : uuid
        feeAmount   : decimal
        cancelledAt : datetime
    }
}

// realizes: REQ-RIDE-021
event RideCancelledByRider {
    fields {
        rideId      : uuid
        riderId     : uuid
        driverId    : uuid
        feeAmount   : decimal
        cancelledAt : datetime
    }
}

// realizes: REQ-RIDE-022
event RideCancelledByDriver {
    fields {
        rideId      : uuid
        riderId     : uuid
        driverId    : uuid
        cancelledAt : datetime
    }
}

// realizes: REQ-RIDE-024, REQ-RIDE-025
event RideCancelledDriverNoShow {
    fields {
        rideId      : uuid
        riderId     : uuid
        driverId    : uuid
        cancelledAt : datetime
    }
}

// realizes: REQ-RIDE-027
event DriverNoShowRecorded {
    fields {
        driverId     : uuid
        rideId       : uuid
        rideRequestId: uuid
        recordedAt   : datetime
    }
}

// realizes: REQ-RIDE-030
event EmergencyTriggered {
    fields {
        rideId      : uuid
        emergencyId : uuid
        type        : EmergencyEventType
        triggeredBy : string
        location    : Location
        triggeredAt : datetime
    }
}

// realizes: REQ-RIDE-031
event TripSharingActivated {
    fields {
        rideId      : uuid
        riderId     : uuid
        activatedAt : datetime
    }
}

// realizes: REQ-RIDE-032
event UnusualStopDetected {
    fields {
        rideId       : uuid
        riderId      : uuid
        driverId     : uuid
        stopLocation : Location
        detectedAt   : datetime
    }
}

// realizes: REQ-RIDE-033
event SafetyReportFiled {
    fields {
        rideId     : uuid
        reportId   : uuid
        reportedBy : string
        severity   : SafetyReportSeverity
        reportedAt : datetime
    }
}
```

---

## Temporal Events

```domain
// =============================================================================
// Temporal Events — time-triggered domain facts
// =============================================================================

// realizes: REQ-RIDE-005
// Fires when a driver does not respond to a ride offer within the timeout period.
// Replaces the previous "// NOTE: 15-second timeout timer is scheduled via infrastructure"
temporal event RideOfferDeadlineElapsed {
    trigger   : relative
    reference : RideOffer.offeredAt     // the moment the offer was created
    offset    : 15 seconds
    guard     : rideOffer.status = pending
    // If the driver already accepted or rejected, the guard is false → suppressed
}

// realizes: REQ-RIDE-011
// Fires when the rider does not board within 5 minutes of driver arrival.
// Replaces the previous "// NOTE: 5-minute timer is infrastructure"
temporal event RiderBoardingDeadlineElapsed {
    trigger   : relative
    reference : DriverArrived           // the event that starts the countdown
    offset    : 5 minutes
    guard     : ride.status = driverArrived
    // If the ride already started (status = inProgress), the guard is false → suppressed
}

// realizes: REQ-RIDE-024
// Fires when the driver does not arrive within ETA + 5 minutes of ride creation.
// Replaces the previous "// NOTE: timer is infrastructure — scheduler triggers this command
//                         when ETA + 5 min grace elapses without a DriverArrived event"
temporal event DriverArrivalDeadlineElapsed {
    trigger   : relative
    reference : RideCreated             // the event that starts the countdown
    offset    : ride.estimatedDriverArrivalTime + 5 minutes
    guard     : ride.status = driverEnRoute
    // If the driver already arrived (status = driverArrived), the guard is false → suppressed
    //
    // RECOMPUTATION HEURISTIC: if a RouteRecalculated event changes the ETA,
    // define a recomputation policy that re-arms this deadline with the new ETA + 5 min.
}
```

### Temporal event → policy → command chains

These temporal events replace direct infrastructure-scheduled commands. The causal chain is now explicit:

| Temporal Event | Triggers Policy | Policy Effects Command |
|---|---|---|
| `RideOfferDeadlineElapsed` | `retractExpiredOffer` | `HandleOfferTimeout` |
| `RiderBoardingDeadlineElapsed` | `cancelOnRiderNoShow` | `CancelRideNoShow` |
| `DriverArrivalDeadlineElapsed` | `cancelOnDriverNoShow` | `CancelRideDriverNoShow` |

```domain
// realizes: REQ-RIDE-005
policy retractExpiredOffer {
    trigger : RideOfferDeadlineElapsed
    guard   : rideOffer.status = pending
    effect  : HandleOfferTimeout {
                  rideRequestId = rideOffer.rideRequest.id
                  offerId       = rideOffer.id
                  driverId      = rideOffer.driverId
              }
    :: "Offer timed out — retract and try next driver"
}

// realizes: REQ-RIDE-011
policy cancelOnRiderNoShow {
    trigger : RiderBoardingDeadlineElapsed
    guard   : ride.status = driverArrived
    effect  : CancelRideNoShow { rideId = ride.id }
    :: "Rider did not board within 5 minutes — cancel and charge fee"
}

// realizes: REQ-RIDE-024
policy cancelOnDriverNoShow {
    trigger : DriverArrivalDeadlineElapsed
    guard   : ride.status = driverEnRoute
    effect  : CancelRideDriverNoShow { rideId = ride.id }
    :: "Driver did not arrive within ETA + 5 min — cancel and re-match"
}
```

---

## Queries

```domain
// realizes: REQ-RIDE-013
query GetRideStatus {
    fields { rideId : uuid }
    reads-from Ride
    returns { Ride projection: status, driverId, currentRoute, pickupLocation, dropoffLocation }
}

// realizes: REQ-RIDE-031
query GetTripSharingView {
    fields { linkToken : string }
    reads-from Ride
    returns { Ride projection: status, driverId, currentRoute, pickupLocation, dropoffLocation }
}

// realizes: REQ-RIDE-013
query GetActiveRidesForDriver {
    fields { driverId : uuid }
    reads-from Ride
    returns { list of Ride in { driverEnRoute, driverArrived, inProgress } }
}

// realizes: REQ-RIDE-023
query GetDriverCancellationCount {
    fields { driverId : uuid, windowHours : int }
    reads-from Ride
    returns { count : int }
}

// realizes: REQ-RIDE-026
query GetDriverNoShowCount {
    fields { driverId : uuid, windowHours : int }
    reads-from Ride
    returns { count : int }
}
```

---

## Domain Services

```domain
// realizes: REQ-RIDE-004, REQ-RIDE-005, REQ-RIDE-006
service MatchingService :: "Coordinates finding drivers via Geolocation and offering rides" {
    operations {
        findAndOfferDriver(rideRequest: RideRequest): void
          :: "Find the closest available driver and create a RideOffer" {
            // 1. Query GeolocationGateway for nearby available drivers
            // 2. Filter already-offered drivers (check rideRequest.offers)
            // 3. If no eligible drivers remain → dispatch CancelRequestNoDriver command
            // 4. Otherwise → create RideOffer for closest driver with 15-second timeout
        }
    }
}
```

---

## Policies

```domain
// =============================================================================
// Reactive Policies
// =============================================================================

// realizes: REQ-RIDE-022
// When a driver cancels a Ride, re-enter matching by creating a new RideRequest
// with the same parameters (pickup, dropoff, rider)
policy reMatchOnDriverCancellation {
    trigger  : RideCancelledByDriver
    guard    : true
    effect   : RequestRide {
                   riderId         = event.riderId
                   pickupLocation  = ride.pickupLocation
                   dropoffLocation = ride.dropoffLocation
               }
    :: "Driver cancelled — re-enter matching for the rider with a new request"
}

// realizes: REQ-RIDE-023
// When a driver cancels, check their recent cancellation rate and suspend if excessive
policy suspendDriverOnExcessiveCancellation {
    trigger  : RideCancelledByDriver
    guard    : GetDriverCancellationCount(event.driverId, 24) > 3
    effect   : DriverManagementGateway.requestTemporarySuspension(event.driverId, 30)
    :: "Driver cancelled >3 rides in 24h — suspend for 30 minutes"
}

// realizes: REQ-RIDE-024, REQ-RIDE-025
// When a driver no-shows, re-enter matching for the rider with a new RideRequest
policy reMatchOnDriverNoShow {
    trigger  : RideCancelledDriverNoShow
    guard    : true
    effect   : RequestRide {
                   riderId         = event.riderId
                   pickupLocation  = ride.pickupLocation
                   dropoffLocation = ride.dropoffLocation
               }
    :: "Driver did not arrive — create a new request to find another driver"
}

// realizes: REQ-RIDE-026
// When a driver no-shows, check their recent no-show count and suspend if excessive
policy suspendDriverOnExcessiveNoShows {
    trigger  : RideCancelledDriverNoShow
    guard    : GetDriverNoShowCount(event.driverId, 24) > 2
    effect   : DriverManagementGateway.requestTemporarySuspension(event.driverId, 60)
    :: "Driver no-showed >2 times in 24h — suspend for 1 hour"
}

// realizes: REQ-RIDE-027
// When a driver no-shows, publish an event so Driver Management can degrade reliability score
policy recordDriverNoShowForReliability {
    trigger  : RideCancelledDriverNoShow
    guard    : true
    effect   : emits DriverNoShowRecorded {
                   driverId      = event.driverId
                   rideId        = event.rideId
                   rideRequestId = ride.rideRequestId
                   recordedAt    = now()
               }
    :: "Notify Driver Management of no-show for reliability scoring"
}
```

---

## Infrastructure Services

```domain
// realizes: REQ-RIDE-004, REQ-RIDE-013, REQ-RIDE-030, REQ-RIDE-032
// ACL to Geolocation & Routing bounded context
service GeolocationGateway {
    operations {
        findNearbyAvailableDrivers(pickupLocation: Location, radiusMeters: int): list<uuid>
        getCurrentRoute(rideId: uuid): Route
        getCurrentLocation(rideId: uuid): Location
        isStopOffRoute(rideId: uuid, stopLocation: Location): boolean
    }
}

// realizes: REQ-RIDE-003, REQ-RIDE-011, REQ-RIDE-015, REQ-RIDE-016, REQ-RIDE-021
// ACL to Payment bounded context
service PaymentGateway {
    operations {
        computeFareEstimate(pickupLocation: Location, dropoffLocation: Location): FareEstimate
        computeFinalFare(rideRequestId: uuid, pickupLocation: Location, dropoffLocation: Location,
                         startTime: datetime, endTime: datetime): FinalFare
        capturePayment(riderId: uuid, fare: FinalFare): void
        computeCancellationFee(rideRequestId: uuid): decimal
        chargeCancellationFee(riderId: uuid, amount: decimal): void
    }
}

// realizes: REQ-RIDE-006, REQ-RIDE-007, REQ-RIDE-010, REQ-RIDE-011,
//           REQ-RIDE-030, REQ-RIDE-031, REQ-RIDE-032, REQ-RIDE-033
service NotificationService {
    operations {
        notifyRider(riderId: uuid, message: string): void
        notifyDriver(driverId: uuid, message: string): void
        sendTrackingLink(contacts: list<TripSharingLink>, rideId: uuid): void
        sendSafetyCheck(riderId: uuid, rideId: uuid, stopLocation: Location): void
        shareLocationWithEmergencyServices(rideId: uuid, location: Location): void
        notifySafetyTeam(rideId: uuid, event: EmergencyEvent): void
        escalateToSafetyTeam(rideId: uuid, report: SafetyReport): void
    }
}

// realizes: REQ-RIDE-023
// ACL to Driver Management bounded context
service DriverManagementGateway {
    operations {
        requestTemporarySuspension(driverId: uuid, durationMinutes: int): void
    }
}
```

---

## Requirement Traceability Matrix

| Requirement | Aggregate | Model Elements |
|---|---|---|
| REQ-RIDE-001 | RideRequest | `RequestRide` cmd, `"Request a ride"` op, `RideRequested` event, `pickupAndDropoffRequired` invariant |
| REQ-RIDE-002 | RideRequest | `riderMustBeActive` policy |
| REQ-RIDE-003 | RideRequest | `FareEstimate` value, `PaymentGateway.computeFareEstimate`, `"Request a ride"` op |
| REQ-RIDE-004 | RideRequest | `MatchingService.findAndOfferDriver`, `GeolocationGateway.findNearbyAvailableDrivers`, `"Initiate driver matching"` reactor |
| REQ-RIDE-005 | RideRequest | `HandleOfferTimeout` cmd, `RideOfferTimedOut` event, `RideOffer` entity |
| REQ-RIDE-006 | RideRequest | `CancelRequestNoDriver` cmd, `RideRequestCancelled` event, `MatchingService` |
| REQ-RIDE-007 | RideRequest → Ride | `AcceptRideOffer` cmd, `RideRequestMatched` event (bridge), `CreateRide` cmd, `RideCreated` event |
| REQ-RIDE-008 | RideRequest | `RideScheduleType` enum, `scheduledPickupTime` field, `scheduledRideHasPickupTime` invariant |
| REQ-RIDE-010 | Ride | `SignalDriverArrival` cmd, `DriverArrived` event, `rideMustBeDriverEnRoute` policy |
| REQ-RIDE-011 | Ride | `CancelRideNoShow` cmd, `RideCancelledNoShow` event, `rideMustBeDriverArrivedForNoShow` policy |
| REQ-RIDE-012 | Ride | `StartRide` cmd, `RideStarted` event, `actualPickupLocation/Time` fields |
| REQ-RIDE-013 | Ride | `UpdateRideTracking` cmd, `RideLocationUpdated` event, `GeolocationGateway.getCurrentRoute` |
| REQ-RIDE-014 | Ride | `CompleteRide` cmd, `RideCompleted` event, `completedRideHasActualTimes` invariant |
| REQ-RIDE-015 | Ride | `FinalFare` value, `PaymentGateway.computeFinalFare`, `completedRideHasFinalFare` invariant |
| REQ-RIDE-016 | Ride | `PaymentGateway.capturePayment`, `"Complete the ride"` op |
| REQ-RIDE-020 | RideRequest | `CancelRequestByRider` cmd, `RideRequestCancelledByRider` event |
| REQ-RIDE-021 | Ride | `CancelRideByRider` cmd, `RideCancelledByRider` event, `rideCanBeCancelledByRider` policy |
| REQ-RIDE-022 | Ride | `CancelRideByDriver` cmd, `RideCancelledByDriver` event, `reMatchOnDriverCancellation` policy |
| REQ-RIDE-023 | Ride | `suspendDriverOnExcessiveCancellation` policy, `DriverManagementGateway.requestTemporarySuspension` |
| REQ-RIDE-024 | Ride | `CancelRideDriverNoShow` cmd, `"Cancel ride — driver no-show"` op, `RideCancelledDriverNoShow` event, `rideMustBeDriverEnRoute` policy |
| REQ-RIDE-025 | Ride | `RideCancelledDriverNoShow` event, `NotificationService.notifyRider`, `reMatchOnDriverNoShow` policy |
| REQ-RIDE-026 | Ride | `suspendDriverOnExcessiveNoShows` policy, `GetDriverNoShowCount` query, `DriverManagementGateway.requestTemporarySuspension` |
| REQ-RIDE-027 | Ride | `recordDriverNoShowForReliability` policy, `DriverNoShowRecorded` event (published to Driver Management BC) |
| REQ-RIDE-030 | Ride | `TriggerEmergency` cmd, `EmergencyEvent` entity, `EmergencyTriggered` event |
| REQ-RIDE-031 | Ride | `ActivateTripSharing` cmd, `TripSharingLink` value, `TripSharingActivated` event |
| REQ-RIDE-032 | Ride | `DetectUnusualStop` cmd, `UnusualStopDetected` event, `GeolocationGateway.isStopOffRoute` |
| REQ-RIDE-033 | Ride | `FileSafetyReport` cmd, `SafetyReport` entity, `SafetyReportFiled` event |

---
---

## Concrete syntax (`.domain` DSL) {#dsl}

The full `.domain` file that formalizes everything above as Specy DSL. Entity declarations, value types, commands, events, invariants, preconditions, postconditions, and reactions appear in parse order.

```domain
module RideManagement
uses module GeolocationRouting // ACL — nearby drivers, routes, locations
uses module Payment           // ACL — fare estimates, payment capture, cancellation fees
uses module RiderManagement   // ACL — rider status verification
uses module DriverManagement  // ACL — driver suspension on excessive cancellation/no-show

// =============================================================================
// Enums
// =============================================================================

// source: ride-management.model.md
enum RideRequestStatus {
    searching
    matched
    cancelled
}

// source: ride-management.model.md
enum RideStatus {
    driverEnRoute
    driverArrived
    inProgress
    completed
    cancelled
}

// source: ride-management.model.md
enum RideOfferStatus {
    pending
    accepted
    rejected
    timeout
    retracted
}

// source: ride-management.model.md
enum CancellationReason {
    riderCancelledBeforeMatch
    noDriverAvailable
    riderCancelledAfterMatch
    driverCancelled
    riderNoShow
    driverNoShow
}

// source: ride-management.model.md
enum SafetyReportSeverity { low, medium, high, critical }

// source: ride-management.model.md
enum EmergencyEventType { riderEmergency, driverEmergency }

// source: ride-management.model.md
enum RideScheduleType { immediate, scheduled }

// =============================================================================
// Value Objects
// =============================================================================

// source: ride-management.model.md
value Location {
    fields {
        latitude  : decimal min(-90) max(90)
        longitude : decimal min(-180) max(180)
    }
}

// source: ride-management.model.md
value Route {
    fields {
        waypoints      : list<Location>
        distanceMeters : int min(0)
        durationSeconds: int min(0)
    }
}

// source: ride-management.model.md
value FareEstimate {
    fields {
        amount          : decimal min(0)
        currency        : string maxLength(3) default("USD")
        surgeMultiplier : decimal min(1) default("1.0")
        distanceMeters  : int min(0)
        durationSeconds : int min(0)
    }
    invariants {
        amountNonNegative :: "Fare estimate must be non-negative" {
            amount >= 0
        }
    }
}

// source: ride-management.model.md
value FinalFare {
    fields {
        amount               : decimal min(0)
        currency             : string maxLength(3) default("USD")
        surgeMultiplier      : decimal min(1)
        actualDistanceMeters : int min(0)
        actualDurationSeconds: int min(0)
    }
}

// source: ride-management.model.md
value CancellationDetail {
    fields {
        reason      : CancellationReason
        cancelledBy : string
        cancelledAt : datetime
        feeCharged  : boolean default("false")
        feeAmount   : decimal optional min(0)
    }
}

// source: ride-management.model.md
value TripSharingLink {
    fields {
        linkToken    : string
        contactName  : string maxLength(100)
        contactPhone : string maxLength(20)
        activatedAt  : datetime
        expiresAt    : datetime
    }
}

// =============================================================================
// Services
// =============================================================================

// source: ride-management.model.md
service MatchingService :: "Coordinates finding drivers via Geolocation and offering rides" {
    operations {
        findAndOfferDriver(rideRequest: RideRequest): void
          :: "Find the closest available driver and create a RideOffer" {
            // 1. Query GeolocationGateway for nearby available drivers
            // 2. Filter already-offered drivers (check rideRequest.offers)
            // 3. If no eligible drivers remain → dispatch CancelRequestNoDriver command
            // 4. Otherwise → create RideOffer for closest driver with 15-second timeout
        }
    }
}

// =============================================================================
// Infrastructure Services
// =============================================================================

// source: ride-management.model.md
// ACL to Geolocation & Routing bounded context
service GeolocationGateway {
    operations {
        findNearbyAvailableDrivers(pickupLocation: Location, radiusMeters: int): list<uuid> :: "Find nearby available drivers" {
        }
        getCurrentRoute(rideId: uuid): Route :: "Get current route for a ride" {
        }
        getCurrentLocation(rideId: uuid): Location :: "Get current location for a ride" {
        }
        isStopOffRoute(rideId: uuid, stopLocation: Location): boolean :: "Check if a stop is off-route" {
        }
        estimateDriverArrival(driverId: uuid, pickupLocation: Location): datetime :: "Estimate when the assigned driver will arrive at pickup" {
            // Supports the DriverArrivalDeadlineElapsed temporal event offset.
        }
    }
}

// source: ride-management.model.md
// ACL to Payment bounded context
service PaymentGateway {
    operations {
        computeFareEstimate(pickupLocation: Location, dropoffLocation: Location): FareEstimate :: "Compute fare estimate" {
        }
        computeFinalFare(rideRequestId: uuid, pickupLocation: Location, dropoffLocation: Location, startTime: datetime, endTime: datetime): FinalFare :: "Compute final fare" {
        }
        capturePayment(riderId: uuid, fare: FinalFare): void :: "Capture payment" {
        }
        computeCancellationFee(rideRequestId: uuid): decimal :: "Compute cancellation fee" {
        }
        chargeCancellationFee(riderId: uuid, amount: decimal): void :: "Charge cancellation fee" {
        }
    }
}

// source: ride-management.model.md
service NotificationService {
    operations {
        notifyRider(riderId: uuid, message: string): void :: "Notify rider" {
        }
        notifyDriver(driverId: uuid, message: string): void :: "Notify driver" {
        }
        sendTrackingLink(contacts: list<TripSharingLink>, rideId: uuid): void :: "Send tracking link to contacts" {
        }
        sendSafetyCheck(riderId: uuid, rideId: uuid, stopLocation: Location): void :: "Send safety check notification" {
        }
        shareLocationWithEmergencyServices(rideId: uuid, location: Location): void :: "Share location with emergency services" {
        }
        notifySafetyTeam(rideId: uuid, event: EmergencyEvent): void :: "Notify safety team of emergency" {
        }
        escalateToSafetyTeam(rideId: uuid, report: SafetyReport): void :: "Escalate safety report" {
        }
    }
}

// source: ride-management.model.md
// ACL to Driver Management bounded context
service DriverManagementGateway {
    operations {
        requestTemporarySuspension(driverId: uuid, durationMinutes: int): void :: "Request temporary driver suspension" {
        }
        getCancellationCount(driverId: uuid, windowHours: int): int :: "Get driver cancellation count within a time window" {
        }
        getNoShowCount(driverId: uuid, windowHours: int): int :: "Get driver no-show count within a time window" {
        }
    }
}

// =============================================================================
// Entities
// =============================================================================

// source: ride-management.model.md
entity RideOffer :: "An offer made to a specific driver during matching" {
    identifier id : UUID
    fields {
        driverId       : uuid
        status         : RideOfferStatus default("pending")
        offeredAt      : datetime immutable pastOrPresent
        respondedAt    : datetime optional pastOrPresent
        timeoutSeconds : int default("15") min(1)
    }
    references {
        rideRequest : RideRequest 1..1
    }
    invariants {
        responseAfterOffer :: "Response must be after offer" {
            if respondedAt is defined { respondedAt >= offeredAt }
        }
    }
}

// source: ride-management.model.md
entity EmergencyEvent :: "An emergency triggered during a ride" {
    identifier id : UUID
    fields {
        type        : EmergencyEventType
        triggeredBy : string
        triggeredAt : datetime immutable pastOrPresent
        location    : Location
        resolved    : boolean default("false")
        resolvedAt  : datetime optional
    }
    references {
        ride : Ride 1..1
    }
}

// source: ride-management.model.md
entity SafetyReport :: "A post-ride safety report filed by rider or driver" {
    identifier id : UUID
    fields {
        reportedBy  : string
        severity    : SafetyReportSeverity
        description : string maxLength(2000)
        reportedAt  : datetime immutable pastOrPresent
        escalated   : boolean default("false")
        escalatedAt : datetime optional
    }
    references {
        ride : Ride 1..1
    }
}

// source: ride-management.model.md
entity RideRequest :: "A rider's request for transportation, covering matching until a driver accepts" {
    identifier id : UUID
    fields {
        riderId              : uuid
        status               : RideRequestStatus default("searching")
        scheduleType         : RideScheduleType default("immediate")
        scheduledPickupTime  : datetime optional futureOrPresent
        pickupLocation       : Location
        dropoffLocation      : Location
        fareEstimate         : FareEstimate optional
        cancellation         : CancellationDetail optional
        matchedDriverId      : uuid optional
        matchedAt            : datetime optional
        createdAt            : datetime immutable pastOrPresent
        updatedAt            : datetime pastOrPresent
    }
    references {
        offers : RideOffer 0..N
    }

    invariants {
        pickupAndDropoffRequired :: "Must have both pickup and dropoff" {
            pickupLocation is defined and dropoffLocation is defined
        }

        scheduledRideHasPickupTime :: "Scheduled ride must have future pickup time" {
            if scheduleType = scheduled { scheduledPickupTime is defined }
        }

        matchedRequestHasDriver :: "A matched request must have a driver" {
            if status = matched { matchedDriverId is defined }
        }
    }

    operations {
        "Request a ride" on RequestRide {
            precondition riderMustBeActive :: "Only active riders can request rides (verified via Rider Management ACL)" {
                // ACL check — rider status must be active in Rider Management
            }

            creates RideRequest {
                riderId         = requestRide.riderId
                status          = searching
                scheduleType    = requestRide.scheduleType
                scheduledPickupTime = requestRide.scheduledPickupTime
                pickupLocation  = requestRide.pickupLocation
                dropoffLocation = requestRide.dropoffLocation
                fareEstimate    = PaymentGateway.computeFareEstimate(
                                    requestRide.pickupLocation, requestRide.dropoffLocation)
                createdAt       = now()
                updatedAt       = now()
            }

            postcondition requestStartsSearching :: "A fresh ride request starts in searching with a computed fare estimate and no cancellation" {
                state_after.status = searching
                state_after.fareEstimate is defined
                state_after.cancellation is not defined
            }

            emits RideRequested {
                rideRequestId   = RideRequest.id
                riderId         = RideRequest.riderId
                pickupLocation  = RideRequest.pickupLocation
                dropoffLocation = RideRequest.dropoffLocation
                fareEstimate    = RideRequest.fareEstimate
                scheduleType    = RideRequest.scheduleType
                requestedAt     = RideRequest.createdAt
            }
        }

        "Initiate driver matching" on InitiateMatching {
            resolves RideRequest from initiateMatching.rideRequestId

            precondition requestMustBeSearching :: "Can only match while searching" {
                RideRequest.status = searching
            }

            MatchingService.findAndOfferDriver(RideRequest)
              :: "Query Geo for nearby drivers and offer to closest"
        }

        "Handle driver offer timeout" on HandleOfferTimeout {
            resolves RideRequest from handleOfferTimeout.rideRequestId

            precondition requestMustBeSearching :: "Can only retry matching while searching" {
                RideRequest.status = searching
            }

            sets RideOffer {
                status      = timeout
                respondedAt = now()
            }

            postcondition offerMarkedTimeout :: "The targeted offer is recorded as timed out with a response timestamp" {
                state_after.status = timeout
                state_after.respondedAt is defined
            }

            emits RideOfferTimedOut {
                rideRequestId = RideRequest.id
                offerId       = RideOffer.id
                driverId      = RideOffer.driverId
                timedOutAt    = now()
            }

            MatchingService.findAndOfferDriver(RideRequest)
              :: "Offer to next closest eligible driver"
        }

        "Cancel request — no driver available" on CancelRequestNoDriver {
            resolves RideRequest from cancelRequestNoDriver.rideRequestId

            precondition requestMustBeSearching :: "Only searching requests can be cancelled for lack of drivers" {
                RideRequest.status = searching
            }

            sets RideRequest {
                status = cancelled
                cancellation = CancellationDetail {
                    reason      = noDriverAvailable
                    cancelledBy = "system"
                    cancelledAt = now()
                    feeCharged  = false
                }
                updatedAt = now()
            }

            postcondition cancelledWithNoDriverReason :: "Request is cancelled with the no-driver reason and no fee" {
                state_after.status = cancelled
                state_after.cancellation.reason = noDriverAvailable
                state_after.cancellation.feeCharged = false
            }

            NotificationService.notifyRider(RideRequest.riderId,
              "No drivers available nearby. Your ride request has been cancelled.")

            emits RideRequestCancelled {
                rideRequestId = RideRequest.id
                riderId       = RideRequest.riderId
                reason        = noDriverAvailable
                cancelledAt   = now()
            }
        }

        "Driver accepts ride offer" on AcceptRideOffer {
            resolves RideRequest from acceptRideOffer.rideRequestId

            precondition requestMustBeSearching :: "Offer can only be accepted while request is still searching" {
                RideRequest.status = searching
            }

            sets RideOffer {
                status      = accepted
                respondedAt = now()
            }

            sets RideRequest {
                status          = matched
                matchedDriverId = acceptRideOffer.driverId
                matchedAt       = now()
                updatedAt       = now()
            }

            postcondition requestMatchedToDriver :: "After acceptance the request is matched to a driver with a match timestamp" {
                state_after.status = matched
                state_after.matchedDriverId = acceptRideOffer.driverId
                state_after.matchedAt is defined
            }

            emits RideRequestMatched {
                rideRequestId   = RideRequest.id
                riderId         = RideRequest.riderId
                driverId        = RideRequest.matchedDriverId
                pickupLocation  = RideRequest.pickupLocation
                dropoffLocation = RideRequest.dropoffLocation
                fareEstimate    = RideRequest.fareEstimate
                matchedAt       = RideRequest.matchedAt
            }
        }

        "Rider cancels request" on CancelRequestByRider {
            resolves RideRequest from cancelRequestByRider.rideRequestId

            precondition requestCanBeCancelledByRider :: "Rider can cancel while still searching" {
                RideRequest.status = searching
            }

            sets RideRequest {
                status = cancelled
                cancellation = CancellationDetail {
                    reason      = riderCancelledBeforeMatch
                    cancelledBy = "rider"
                    cancelledAt = now()
                    feeCharged  = false
                }
                updatedAt = now()
            }

            postcondition cancelledByRiderBeforeMatch :: "Request is cancelled with rider-cancelled-before-match reason and no fee" {
                state_after.status = cancelled
                state_after.cancellation.reason = riderCancelledBeforeMatch
                state_after.cancellation.cancelledBy = "rider"
                state_after.cancellation.feeCharged = false
            }

            emits RideRequestCancelledByRider {
                rideRequestId = RideRequest.id
                riderId       = RideRequest.riderId
                cancelledAt   = now()
            }
        }
    }

    transitions {
        [*] --> searching on "Request a ride"
        searching --> matched on "Driver accepts ride offer"
        searching --> cancelled on "Rider cancels request", "Cancel request — no driver available"
    }
}

// source: ride-management.model.md
entity Ride :: "The actual ride from driver assignment through trip completion" {
    identifier id : UUID
    fields {
        rideRequestId               : uuid immutable
        riderId                     : uuid immutable
        driverId                    : uuid
        status                      : RideStatus default("driverEnRoute")
        pickupLocation              : Location immutable
        dropoffLocation             : Location immutable
        fareEstimate                : FareEstimate immutable
        estimatedDriverArrivalTime  : datetime optional
        actualPickupLocation        : Location optional
        actualPickupTime            : datetime optional pastOrPresent
        actualDropoffLocation       : Location optional
        actualDropoffTime           : datetime optional pastOrPresent
        finalFare                   : FinalFare optional
        currentRoute                : Route optional
        cancellation                : CancellationDetail optional
        tripSharingActive           : boolean default("false")
        createdAt                   : datetime immutable pastOrPresent
        updatedAt                   : datetime pastOrPresent
    }
    references {
        emergencyEvents   : EmergencyEvent 0..N
        safetyReports     : SafetyReport 0..N
        tripSharingLinks  : TripSharingLink 0..N
    }

    invariants {
        completedRideHasActualTimes :: "Completed ride must have actual pickup and dropoff data" {
            if status = completed {
                actualPickupTime is defined and actualDropoffTime is defined
                and actualPickupLocation is defined and actualDropoffLocation is defined
            }
        }

        completedRideHasFinalFare :: "Completed ride must have a final fare" {
            if status = completed { finalFare is defined }
        }
    }

    operations {
        // === Ride Creation ===

        "Create ride from matched request" on CreateRide {
            creates Ride {
                rideRequestId              = createRide.rideRequestId
                riderId                    = createRide.riderId
                driverId                   = createRide.driverId
                status                     = driverEnRoute
                pickupLocation             = createRide.pickupLocation
                dropoffLocation            = createRide.dropoffLocation
                fareEstimate               = createRide.fareEstimate
                estimatedDriverArrivalTime = GeolocationGateway.estimateDriverArrival(
                                               createRide.driverId, createRide.pickupLocation)
                createdAt                  = now()
                updatedAt                  = now()
            }

            postcondition rideStartsDriverEnRoute :: "A new Ride starts in driverEnRoute with driver assigned and an estimated arrival time" {
                state_after.status = driverEnRoute
                state_after.driverId is defined
                state_after.estimatedDriverArrivalTime is defined
            }

            NotificationService.notifyRider(Ride.riderId,
              "A driver has been assigned. They are on their way.")

            emits RideCreated {
                rideId          = Ride.id
                rideRequestId   = Ride.rideRequestId
                riderId         = Ride.riderId
                driverId        = Ride.driverId
                pickupLocation  = Ride.pickupLocation
                dropoffLocation = Ride.dropoffLocation
                fareEstimate    = Ride.fareEstimate
                createdAt       = Ride.createdAt
            }
        }

        // === Pickup Phase ===

        "Driver arrives at pickup" on SignalDriverArrival {
            resolves Ride from signalDriverArrival.rideId

            precondition rideMustBeDriverEnRoute :: "Driver must be en route to signal arrival" {
                Ride.status = driverEnRoute
            }

            sets Ride {
                status    = driverArrived
                updatedAt = now()
            }

            postcondition driverNowArrived :: "After arrival the ride transitions to driverArrived" {
                state_after.status = driverArrived
            }

            NotificationService.notifyRider(Ride.riderId,
              "Your driver has arrived at the pickup point.")

            emits DriverArrived {
                rideId    = Ride.id
                riderId   = Ride.riderId
                driverId  = Ride.driverId
                arrivedAt = now()
            }
        }

        "Cancel ride — rider no-show" on CancelRideNoShow {
            resolves Ride from cancelRideNoShow.rideId

            precondition rideMustBeDriverArrivedForNoShow :: "No-show only when driver has arrived" {
                Ride.status = driverArrived
            }

            sets Ride {
                status = cancelled
                cancellation = CancellationDetail {
                    reason      = riderNoShow
                    cancelledBy = "system"
                    cancelledAt = now()
                    feeCharged  = true
                    feeAmount   = PaymentGateway.computeCancellationFee(Ride.rideRequestId)
                }
                updatedAt = now()
            }

            postcondition cancelledRiderNoShowWithFee :: "Ride cancelled with rider-no-show reason, fee charged and amount recorded" {
                state_after.status = cancelled
                state_after.cancellation.reason = riderNoShow
                state_after.cancellation.feeCharged = true
                state_after.cancellation.feeAmount is defined
            }

            PaymentGateway.chargeCancellationFee(Ride.riderId, Ride.cancellation.feeAmount)

            emits RideCancelledNoShow {
                rideId    = Ride.id
                riderId   = Ride.riderId
                driverId  = Ride.driverId
                feeAmount = Ride.cancellation.feeAmount
                cancelledAt = now()
            }
        }

        "Cancel ride — driver no-show" on CancelRideDriverNoShow {
            resolves Ride from cancelRideDriverNoShow.rideId

            precondition rideMustBeDriverEnRoute :: "Driver no-show only while driver is en route" {
                Ride.status = driverEnRoute
            }

            sets Ride {
                status = cancelled
                cancellation = CancellationDetail {
                    reason      = driverNoShow
                    cancelledBy = "system"
                    cancelledAt = now()
                    feeCharged  = false
                }
                updatedAt = now()
            }

            postcondition cancelledDriverNoShow :: "Ride cancelled with driver-no-show reason and no rider fee" {
                state_after.status = cancelled
                state_after.cancellation.reason = driverNoShow
                state_after.cancellation.feeCharged = false
            }

            NotificationService.notifyRider(Ride.riderId,
              "Your driver did not arrive. We are finding you a new driver.")

            emits RideCancelledDriverNoShow {
                rideId   = Ride.id
                riderId  = Ride.riderId
                driverId = Ride.driverId
                cancelledAt = now()
            }
        }

        // === Trip Phase ===

        "Start the ride" on StartRide {
            resolves Ride from startRide.rideId

            precondition rideMustBeDriverArrived :: "Driver must have arrived to start the ride" {
                Ride.status = driverArrived
            }

            sets Ride {
                status               = inProgress
                actualPickupLocation = startRide.pickupLocation
                actualPickupTime     = now()
                updatedAt            = now()
            }

            postcondition rideInProgressWithActualPickup :: "Ride moves to inProgress with actual pickup location and time recorded" {
                state_after.status = inProgress
                state_after.actualPickupLocation is defined
                state_after.actualPickupTime is defined
            }

            emits RideStarted {
                rideId               = Ride.id
                riderId              = Ride.riderId
                driverId             = Ride.driverId
                actualPickupLocation = Ride.actualPickupLocation
                startedAt            = Ride.actualPickupTime
            }
        }

        "Update ride tracking" on UpdateRideTracking {
            resolves Ride from updateRideTracking.rideId

            precondition rideMustBeInProgress :: "Tracking only updates while ride is in progress" {
                Ride.status = inProgress
            }

            sets Ride {
                currentRoute = GeolocationGateway.getCurrentRoute(Ride.id)
                updatedAt    = now()
            }

            postcondition routeUpdated :: "Current route is refreshed and update timestamp advances" {
                state_after.currentRoute is defined
                state_after.updatedAt > state_before.updatedAt
            }

            emits RideLocationUpdated {
                rideId          = Ride.id
                currentLocation = updateRideTracking.currentLocation
                updatedAt       = now()
            }
        }

        "Complete the ride" on CompleteRide {
            resolves Ride from completeRide.rideId

            precondition rideMustBeInProgress :: "Only in-progress rides can be completed" {
                Ride.status = inProgress
            }

            sets Ride {
                status                = completed
                actualDropoffLocation = completeRide.dropoffLocation
                actualDropoffTime     = now()
                finalFare             = PaymentGateway.computeFinalFare(
                                          Ride.rideRequestId,
                                          Ride.actualPickupLocation,
                                          completeRide.dropoffLocation,
                                          Ride.actualPickupTime, now())
                updatedAt             = now()
            }

            postcondition rideCompletedWithFinalFare :: "A completed ride carries actual dropoff location, time, and a final fare" {
                state_after.status = completed
                state_after.actualDropoffLocation is defined
                state_after.actualDropoffTime is defined
                state_after.finalFare is defined
            }

            PaymentGateway.capturePayment(Ride.riderId, Ride.finalFare)

            emits RideCompleted {
                rideId                = Ride.id
                riderId               = Ride.riderId
                driverId              = Ride.driverId
                actualDropoffLocation = Ride.actualDropoffLocation
                finalFare             = Ride.finalFare
                completedAt           = Ride.actualDropoffTime
            }
        }

        // === Cancellation (post-match) ===

        "Rider cancels ride after match" on CancelRideByRider {
            resolves Ride from cancelRideByRider.rideId

            precondition rideCanBeCancelledByRider :: "Rider can cancel while driver en route or arrived" {
                Ride.status in { driverEnRoute, driverArrived }
            }

            sets Ride {
                status = cancelled
                cancellation = CancellationDetail {
                    reason      = riderCancelledAfterMatch
                    cancelledBy = "rider"
                    cancelledAt = now()
                    feeCharged  = true
                    feeAmount   = PaymentGateway.computeCancellationFee(Ride.rideRequestId)
                }
                updatedAt = now()
            }

            postcondition cancelledByRiderAfterMatch :: "Ride cancelled with rider-after-match reason and a charged fee" {
                state_after.status = cancelled
                state_after.cancellation.reason = riderCancelledAfterMatch
                state_after.cancellation.feeCharged = true
            }

            PaymentGateway.chargeCancellationFee(Ride.riderId, Ride.cancellation.feeAmount)

            emits RideCancelledByRider {
                rideId    = Ride.id
                riderId   = Ride.riderId
                driverId  = Ride.driverId
                feeAmount = Ride.cancellation.feeAmount
                cancelledAt = now()
            }
        }

        "Driver cancels ride" on CancelRideByDriver {
            resolves Ride from cancelRideByDriver.rideId

            precondition rideCanBeCancelledByDriver :: "Driver can cancel only while en route" {
                Ride.status = driverEnRoute
            }

            sets Ride {
                status = cancelled
                cancellation = CancellationDetail {
                    reason      = driverCancelled
                    cancelledBy = "driver"
                    cancelledAt = now()
                    feeCharged  = false
                }
                updatedAt = now()
            }

            postcondition cancelledByDriver :: "Ride cancelled with driver-cancelled reason and no rider fee" {
                state_after.status = cancelled
                state_after.cancellation.reason = driverCancelled
                state_after.cancellation.cancelledBy = "driver"
            }

            emits RideCancelledByDriver {
                rideId   = Ride.id
                riderId  = Ride.riderId
                driverId = cancelRideByDriver.driverId
                cancelledAt = now()
            }
        }

        // === Safety ===

        "Trigger emergency" on TriggerEmergency {
            resolves Ride from triggerEmergency.rideId

            precondition rideMustBeActiveForEmergency :: "Emergency requires an active ride (en route, arrived, or in progress)" {
                Ride.status in { driverEnRoute, driverArrived, inProgress }
            }

            creates EmergencyEvent {
                type        = triggerEmergency.emergencyType
                triggeredBy = triggerEmergency.triggeredBy
                triggeredAt = now()
                location    = GeolocationGateway.getCurrentLocation(Ride.id)
                ride        = Ride
            }

            postcondition emergencyEventAppended :: "A new EmergencyEvent is appended referencing this ride" {
                count(state_after.emergencyEvents) = count(state_before.emergencyEvents) + 1
            }

            NotificationService.shareLocationWithEmergencyServices(Ride.id, EmergencyEvent.location)
            NotificationService.notifySafetyTeam(Ride.id, EmergencyEvent)

            emits EmergencyTriggered {
                rideId      = Ride.id
                emergencyId = EmergencyEvent.id
                type        = EmergencyEvent.type
                triggeredBy = EmergencyEvent.triggeredBy
                location    = EmergencyEvent.location
                triggeredAt = EmergencyEvent.triggeredAt
            }
        }

        "Activate trip sharing" on ActivateTripSharing {
            resolves Ride from activateTripSharing.rideId

            sets Ride {
                tripSharingActive = true
                updatedAt         = now()
            }

            postcondition tripSharingEnabled :: "Trip sharing is active after activation" {
                state_after.tripSharingActive = true
            }

            NotificationService.sendTrackingLink(activateTripSharing.contacts, Ride.id)

            emits TripSharingActivated {
                rideId      = Ride.id
                riderId     = Ride.riderId
                activatedAt = now()
            }
        }

        "Detect unusual stop" on DetectUnusualStop {
            resolves Ride from detectUnusualStop.rideId

            precondition rideMustBeInProgress :: "Unusual-stop detection only applies to in-progress rides" {
                Ride.status = inProgress
            }

            NotificationService.sendSafetyCheck(Ride.riderId, Ride.id,
              detectUnusualStop.stopLocation)

            emits UnusualStopDetected {
                rideId       = Ride.id
                riderId      = Ride.riderId
                driverId     = Ride.driverId
                stopLocation = detectUnusualStop.stopLocation
                detectedAt   = now()
            }
        }

        "File safety report" on FileSafetyReport {
            resolves Ride from fileSafetyReport.rideId

            precondition rideMustBeCompletedForSafetyReport :: "Safety reports are filed after completion" {
                Ride.status = completed
            }

            creates SafetyReport {
                ride        = Ride
                reportedBy  = fileSafetyReport.reportedBy
                severity    = fileSafetyReport.severity
                description = fileSafetyReport.description
                reportedAt  = now()
                escalated   = true
                escalatedAt = now()
            }

            postcondition safetyReportAppended :: "A new SafetyReport is appended, flagged as escalated" {
                count(state_after.safetyReports) = count(state_before.safetyReports) + 1
            }

            NotificationService.escalateToSafetyTeam(Ride.id, SafetyReport)

            emits SafetyReportFiled {
                rideId     = Ride.id
                reportId   = SafetyReport.id
                reportedBy = SafetyReport.reportedBy
                severity   = SafetyReport.severity
                reportedAt = SafetyReport.reportedAt
            }
        }
    }

    transitions {
        [*] --> driverEnRoute on "Create ride from matched request"
        driverEnRoute --> driverArrived on "Driver arrives at pickup"
        driverEnRoute --> cancelled on "Rider cancels ride after match", "Driver cancels ride", "Cancel ride — driver no-show"
        driverArrived --> inProgress on "Start the ride"
        driverArrived --> cancelled on "Rider cancels ride after match", "Cancel ride — rider no-show"
        inProgress --> completed on "Complete the ride"
    }
}

// =============================================================================
// Reactions (top-level, asynchronous, cross-aggregate)
// =============================================================================

// source: ride-management.model.md — the original `when RideRequested then InitiateMatching` operation
reaction startMatchingOnRequest triggered by RideRequested
    :: "Every accepted ride request immediately enters matching" {
    effect command InitiateMatching {
        rideRequestId = rideRequested.rideRequestId
    }
}

// source: ride-management.model.md — the original `when RideRequestMatched then CreateRide` operation
reaction createRideOnMatch triggered by RideRequestMatched
    :: "When a driver accepts, materialize the Ride aggregate so the trip can begin" {
    effect command CreateRide {
        rideRequestId   = rideRequestMatched.rideRequestId
        riderId         = rideRequestMatched.riderId
        driverId        = rideRequestMatched.driverId
        pickupLocation  = rideRequestMatched.pickupLocation
        dropoffLocation = rideRequestMatched.dropoffLocation
        fareEstimate    = rideRequestMatched.fareEstimate
    }
}

// source: ride-management.model.md — formalizes REQ-RIDE-022 (re-match)
reaction reMatchOnDriverCancellation triggered by RideCancelledByDriver
    :: "Driver cancelled — re-enter matching for the rider with a new request" {
    effect command RequestRide {
        riderId         = rideCancelledByDriver.riderId
        pickupLocation  = rideCancelledByDriver.pickupLocation
        dropoffLocation = rideCancelledByDriver.dropoffLocation
    }
}

// source: ride-management.model.md — formalizes REQ-RIDE-023
reaction suspendDriverOnExcessiveCancellation triggered by RideCancelledByDriver
    :: "A driver who has cancelled more than 3 rides in the last 24h is suspended for 30 minutes" {
    guard {
        DriverManagementGateway.getCancellationCount(rideCancelledByDriver.driverId, 24) > 3
    }
    effect {
        DriverManagementGateway.requestTemporarySuspension(rideCancelledByDriver.driverId, 30)
    }
}

// source: ride-management.model.md — formalizes REQ-RIDE-024 (re-match on driver no-show)
reaction reMatchOnDriverNoShow triggered by RideCancelledDriverNoShow
    :: "Driver did not arrive — create a new request to find another driver" {
    effect command RequestRide {
        riderId         = rideCancelledDriverNoShow.riderId
        pickupLocation  = rideCancelledDriverNoShow.pickupLocation
        dropoffLocation = rideCancelledDriverNoShow.dropoffLocation
    }
}

// source: ride-management.model.md — formalizes REQ-RIDE-026
reaction suspendDriverOnExcessiveNoShows triggered by RideCancelledDriverNoShow
    :: "A driver who has no-showed more than 2 times in the last 24h is suspended for 1 hour" {
    guard {
        DriverManagementGateway.getNoShowCount(rideCancelledDriverNoShow.driverId, 24) > 2
    }
    effect {
        DriverManagementGateway.requestTemporarySuspension(rideCancelledDriverNoShow.driverId, 60)
    }
}

// source: ride-management.model.md — formalizes REQ-RIDE-027
reaction recordDriverNoShowForReliability triggered by RideCancelledDriverNoShow
    :: "Notify Driver Management of no-show for reliability scoring" {
    effect emits DriverNoShowRecorded {
        driverId      = rideCancelledDriverNoShow.driverId
        rideId        = rideCancelledDriverNoShow.rideId
        rideRequestId = rideCancelledDriverNoShow.rideRequestId
        recordedAt    = now()
    }
}

// source: ride-management.model.md — formalizes REQ-RIDE-005 (15s offer timeout)
reaction retractExpiredOffer triggered by RideOfferDeadlineElapsed
    :: "Offer timed out — retract and try next driver" {
    guard {
        rideOfferDeadlineElapsed.rideOffer.status = pending
    }
    effect command HandleOfferTimeout {
        rideRequestId = rideOfferDeadlineElapsed.rideOffer.rideRequest.id
        offerId       = rideOfferDeadlineElapsed.rideOffer.id
        driverId      = rideOfferDeadlineElapsed.rideOffer.driverId
    }
}

// source: ride-management.model.md — formalizes REQ-RIDE-011 (rider 5-min boarding deadline)
reaction cancelOnRiderNoShow triggered by RiderBoardingDeadlineElapsed
    :: "Rider did not board within 5 minutes — cancel and charge fee" {
    guard {
        riderBoardingDeadlineElapsed.ride.status = driverArrived
    }
    effect command CancelRideNoShow {
        rideId = riderBoardingDeadlineElapsed.ride.id
    }
}

// source: ride-management.model.md — formalizes REQ-RIDE-024 (ETA+5min driver arrival deadline)
reaction cancelOnDriverNoShow triggered by DriverArrivalDeadlineElapsed
    :: "Driver did not arrive within ETA + 5 min — cancel and re-match" {
    guard {
        driverArrivalDeadlineElapsed.ride.status = driverEnRoute
    }
    effect command CancelRideDriverNoShow {
        rideId = driverArrivalDeadlineElapsed.ride.id
    }
}

// =============================================================================
// Temporal Events
// =============================================================================

// source: ride-management.model.md
temporal event RideOfferDeadlineElapsed {
    trigger   : relative
    reference : RideOffer.offeredAt
    offset    : 15 seconds
    guard     : rideOffer.status = pending
}

// source: ride-management.model.md
temporal event RiderBoardingDeadlineElapsed {
    trigger   : relative
    reference : DriverArrived
    offset    : 5 minutes
    guard     : ride.status = driverArrived
}

// source: ride-management.model.md
temporal event DriverArrivalDeadlineElapsed {
    trigger   : relative
    reference : RideCreated
    offset    : ride.estimatedDriverArrivalTime + 5 minutes
    guard     : ride.status = driverEnRoute
}

// =============================================================================
// Commands — RideRequest
// =============================================================================

// source: ride-management.model.md
command RequestRide {
    fields {
        riderId             : uuid
        pickupLocation      : Location
        dropoffLocation     : Location
        scheduleType        : RideScheduleType default("immediate")
        scheduledPickupTime : datetime optional
    }
}

// source: ride-management.model.md
command InitiateMatching {
    fields {
        rideRequestId : uuid
    }
}

// source: ride-management.model.md
command HandleOfferTimeout {
    fields {
        rideRequestId : uuid
        offerId       : uuid
        driverId      : uuid
    }
}

// source: ride-management.model.md
command CancelRequestNoDriver {
    fields {
        rideRequestId : uuid
    }
}

// source: ride-management.model.md
command AcceptRideOffer {
    fields {
        rideRequestId : uuid
        offerId       : uuid
        driverId      : uuid
    }
}

// source: ride-management.model.md
command CancelRequestByRider {
    fields {
        rideRequestId : uuid
        riderId       : uuid
    }
}

// =============================================================================
// Commands — Ride
// =============================================================================

// source: ride-management.model.md
command CreateRide {
    fields {
        rideRequestId   : uuid
        riderId         : uuid
        driverId        : uuid
        pickupLocation  : Location
        dropoffLocation : Location
        fareEstimate    : FareEstimate
    }
}

// source: ride-management.model.md
command SignalDriverArrival {
    fields {
        rideId   : uuid
        driverId : uuid
    }
}

// source: ride-management.model.md
command CancelRideNoShow {
    fields {
        rideId : uuid
    }
}

// source: ride-management.model.md
command StartRide {
    fields {
        rideId         : uuid
        pickupLocation : Location
    }
}

// source: ride-management.model.md
command UpdateRideTracking {
    fields {
        rideId          : uuid
        currentLocation : Location
    }
}

// source: ride-management.model.md
command CompleteRide {
    fields {
        rideId          : uuid
        dropoffLocation : Location
    }
}

// source: ride-management.model.md
command CancelRideByRider {
    fields {
        rideId  : uuid
        riderId : uuid
    }
}

// source: ride-management.model.md
command CancelRideByDriver {
    fields {
        rideId   : uuid
        driverId : uuid
    }
}

// source: ride-management.model.md
command CancelRideDriverNoShow {
    fields {
        rideId : uuid
    }
}

// source: ride-management.model.md
command TriggerEmergency {
    fields {
        rideId        : uuid
        triggeredBy   : string
        emergencyType : EmergencyEventType
    }
}

// source: ride-management.model.md
command ActivateTripSharing {
    fields {
        rideId   : uuid
        contacts : list<TripSharingLink>
    }
}

// source: ride-management.model.md
command DetectUnusualStop {
    fields {
        rideId              : uuid
        stopLocation        : Location
        stoppedSinceSeconds : int
    }
}

// source: ride-management.model.md
command FileSafetyReport {
    fields {
        rideId      : uuid
        reportedBy  : string
        severity    : SafetyReportSeverity
        description : string maxLength(2000)
    }
}

// =============================================================================
// Events — RideRequest
// =============================================================================

// source: ride-management.model.md
event RideRequested {
    fields {
        rideRequestId   : uuid
        riderId         : uuid
        pickupLocation  : Location
        dropoffLocation : Location
        fareEstimate    : FareEstimate
        scheduleType    : RideScheduleType
        requestedAt     : datetime
    }
}

// source: ride-management.model.md
event RideOfferTimedOut {
    fields {
        rideRequestId : uuid
        offerId       : uuid
        driverId      : uuid
        timedOutAt    : datetime
    }
}

// source: ride-management.model.md
event RideRequestMatched {
    fields {
        rideRequestId   : uuid
        riderId         : uuid
        driverId        : uuid
        pickupLocation  : Location
        dropoffLocation : Location
        fareEstimate    : FareEstimate
        matchedAt       : datetime
    }
}

// source: ride-management.model.md
event RideRequestCancelled {
    fields {
        rideRequestId : uuid
        riderId       : uuid
        reason        : CancellationReason
        cancelledAt   : datetime
    }
}

// source: ride-management.model.md
event RideRequestCancelledByRider {
    fields {
        rideRequestId : uuid
        riderId       : uuid
        cancelledAt   : datetime
    }
}

// =============================================================================
// Events — Ride
// =============================================================================

// source: ride-management.model.md
event RideCreated {
    fields {
        rideId          : uuid
        rideRequestId   : uuid
        riderId         : uuid
        driverId        : uuid
        pickupLocation  : Location
        dropoffLocation : Location
        fareEstimate    : FareEstimate
        createdAt       : datetime
    }
}

// source: ride-management.model.md
event DriverArrived {
    fields {
        rideId    : uuid
        riderId   : uuid
        driverId  : uuid
        arrivedAt : datetime
    }
}

// source: ride-management.model.md
event RideStarted {
    fields {
        rideId               : uuid
        riderId              : uuid
        driverId             : uuid
        actualPickupLocation : Location
        startedAt            : datetime
    }
}

// source: ride-management.model.md
event RideLocationUpdated {
    fields {
        rideId          : uuid
        currentLocation : Location
        updatedAt       : datetime
    }
}

// source: ride-management.model.md
event RideCompleted {
    fields {
        rideId                : uuid
        riderId               : uuid
        driverId              : uuid
        actualDropoffLocation : Location
        finalFare             : FinalFare
        completedAt           : datetime
    }
}

// source: ride-management.model.md
event RideCancelledNoShow {
    fields {
        rideId      : uuid
        riderId     : uuid
        driverId    : uuid
        feeAmount   : decimal
        cancelledAt : datetime
    }
}

// source: ride-management.model.md
event RideCancelledByRider {
    fields {
        rideId      : uuid
        riderId     : uuid
        driverId    : uuid
        feeAmount   : decimal
        cancelledAt : datetime
    }
}

// source: ride-management.model.md
event RideCancelledByDriver {
    fields {
        rideId          : uuid
        riderId         : uuid
        driverId        : uuid
        pickupLocation  : Location
        dropoffLocation : Location
        cancelledAt     : datetime
    }
}

// source: ride-management.model.md
event RideCancelledDriverNoShow {
    fields {
        rideId          : uuid
        riderId         : uuid
        driverId        : uuid
        rideRequestId   : uuid
        pickupLocation  : Location
        dropoffLocation : Location
        cancelledAt     : datetime
    }
}

// source: ride-management.model.md
event DriverNoShowRecorded {
    fields {
        driverId     : uuid
        rideId       : uuid
        rideRequestId: uuid
        recordedAt   : datetime
    }
}

// source: ride-management.model.md
event EmergencyTriggered {
    fields {
        rideId      : uuid
        emergencyId : uuid
        type        : EmergencyEventType
        triggeredBy : string
        location    : Location
        triggeredAt : datetime
    }
}

// source: ride-management.model.md
event TripSharingActivated {
    fields {
        rideId      : uuid
        riderId     : uuid
        activatedAt : datetime
    }
}

// source: ride-management.model.md
event UnusualStopDetected {
    fields {
        rideId       : uuid
        riderId      : uuid
        driverId     : uuid
        stopLocation : Location
        detectedAt   : datetime
    }
}

// source: ride-management.model.md
event SafetyReportFiled {
    fields {
        rideId     : uuid
        reportId   : uuid
        reportedBy : string
        severity   : SafetyReportSeverity
        reportedAt : datetime
    }
}
```

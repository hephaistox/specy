import type { DiagramFile, DiagramNode } from './types';

/** A diagram node whose position the engine computes (docs/DERIVED-DIAGRAMS.md §2). */
type LayoutNode = Omit<DiagramNode, 'position'> & { position?: DiagramNode['position'] };

/**
 * Hand-written sample of the `domain-class` metamodel (one module of a
 * bounded context), following docs/DERIVED-DIAGRAMS.md §3. Mirrored as
 * examples/diagrams/domain-class-sample.json.
 *
 * Exercises: an aggregate that CONTAINS two entities, a value type and an
 * enum referenced by fields (quiet attribute-type edges), a domain service
 * that CALLS the aggregate, an application service that DELEGATES TO it, an
 * interface that DESCRIBES the application service, a ghost card for a value
 * defined in another module, and two edge-less cards for the shelf.
 */

const MODEL_ID = 'acme.mobility.rides';
const BILLING_MODEL_ID = 'acme.mobility.billing';

const id = (name: string) => `${MODEL_ID}.${name}`;
const ref = (name: string) => ({ modelId: MODEL_ID, elementId: id(name) });
const rel = (relationId: string) => ({ modelId: MODEL_ID, relationId });

export const domainClassSample: DiagramFile = {
  version: 1,
  model: {
    id: MODEL_ID,
    name: 'rides',
    metamodel: 'domain-class',
    elements: [
      {
        id: id('RideRequest'),
        type: 'aggregate',
        data: {
          name: 'RideRequest',
          description: 'A passenger asking to be driven from a pickup to a drop-off location.',
          module: 'rides',
          identity: 'id: RideRequestId',
          fields: [
            { name: 'passenger', type: 'PassengerId', optional: false },
            { name: 'pickup', type: 'Location', optional: false },
            { name: 'dropoff', type: 'Location', optional: false },
            { name: 'status', type: 'RideStatus', optional: false },
            { name: 'requestedAt', type: 'Instant', optional: false },
          ],
          operations: [
            { label: 'Request ride', sig: '(RequestRide): RideRequested' },
            { label: 'Cancel', sig: '(CancelRide): RideCancelled' },
          ],
          invariants: ['pickup differs from dropoff'],
        },
      },
      {
        id: id('RideOffer'),
        type: 'entity',
        data: {
          name: 'RideOffer',
          description: 'A price and driver proposed for a ride request.',
          module: 'rides',
          identity: 'id: OfferId',
          fields: [
            { name: 'driver', type: 'DriverId', optional: false },
            { name: 'price', type: 'Money', optional: false },
            { name: 'expiresAt', type: 'Instant', optional: false },
          ],
          operations: [{ label: 'Accept', sig: '(): OfferAccepted' }],
        },
      },
      {
        id: id('RideAssignment'),
        type: 'entity',
        data: {
          name: 'RideAssignment',
          description: 'The driver actually assigned to a ride.',
          module: 'rides',
          identity: 'id: AssignmentId',
          fields: [
            { name: 'driver', type: 'DriverId', optional: false },
            { name: 'acceptedAt', type: 'Instant', optional: false },
            { name: 'eta', type: 'Duration', optional: true },
          ],
        },
      },
      {
        id: id('Location'),
        type: 'value',
        data: {
          name: 'Location',
          description: 'A geographic point with an optional human label.',
          module: 'rides',
          fields: [
            { name: 'lat', type: 'Decimal', optional: false },
            { name: 'lng', type: 'Decimal', optional: false },
            { name: 'label', type: 'String', optional: true },
          ],
        },
      },
      {
        id: id('RideStatus'),
        type: 'enum',
        data: {
          name: 'RideStatus',
          module: 'rides',
          values: ['requested', 'offered', 'assigned', 'inProgress', 'completed', 'cancelled'],
        },
      },
      {
        id: id('RideMatching'),
        type: 'domain-service',
        data: {
          name: 'RideMatching',
          description: 'Finds the best driver for a ride request.',
          module: 'rides',
          operations: [
            { label: 'Match ride', sig: '(RideRequestId): RideOffer' },
            { label: 'Rank drivers', sig: '(Location): List<DriverId>' },
          ],
        },
      },
      {
        id: id('RideBooking'),
        type: 'application-service',
        data: {
          name: 'RideBooking',
          description: 'Use cases of the passenger booking flow.',
          module: 'rides',
          operations: [
            { label: 'Book ride', sig: '(BookRide): RideRequestId' },
            { label: 'Cancel ride', sig: '(RideRequestId): void' },
          ],
        },
      },
      {
        id: id('RideBookingApi'),
        type: 'interface',
        data: {
          name: 'RideBookingApi',
          description: 'HTTP surface of the booking use cases.',
          module: 'rides',
          exposes: ['POST /rides', 'DELETE /rides/{id}', 'GET /rides/{id}'],
        },
      },
      {
        id: id('TimeWindow'),
        type: 'value',
        data: {
          name: 'TimeWindow',
          module: 'rides',
          fields: [
            { name: 'from', type: 'Instant', optional: false },
            { name: 'to', type: 'Instant', optional: false },
          ],
        },
      },
      {
        id: id('CancellationReason'),
        type: 'enum',
        data: {
          name: 'CancellationReason',
          module: 'rides',
          values: ['passengerChangedMind', 'driverNoShow', 'priceTooHigh'],
        },
      },
    ],
    relations: [
      { id: 'r0', type: 'contains', sourceElementId: id('RideRequest'), targetElementId: id('RideOffer'), data: { label: 'CONTAINS' } },
      { id: 'r1', type: 'contains', sourceElementId: id('RideRequest'), targetElementId: id('RideAssignment'), data: { label: 'CONTAINS' } },
      { id: 'r2', type: 'attribute-type', sourceElementId: id('RideRequest'), targetElementId: id('Location'), data: { label: 'pickup' } },
      { id: 'r3', type: 'attribute-type', sourceElementId: id('RideRequest'), targetElementId: id('RideStatus'), data: { label: 'status' } },
      { id: 'r4', type: 'attribute-type', sourceElementId: id('RideOffer'), targetElementId: `${BILLING_MODEL_ID}.Money`, data: { label: 'price' } },
      { id: 'r5', type: 'calls', sourceElementId: id('RideMatching'), targetElementId: id('RideRequest'), data: { label: 'CALLS' } },
      { id: 'r6', type: 'delegates-to', sourceElementId: id('RideBooking'), targetElementId: id('RideMatching'), data: { label: 'DELEGATES TO' } },
      { id: 'r7', type: 'describes', sourceElementId: id('RideBookingApi'), targetElementId: id('RideBooking'), data: { label: 'DESCRIBES' } },
    ],
  },
  diagram: {
    id: `${MODEL_ID}#class`,
    name: 'rides',
    layout: { engine: 'dagre', rankdir: 'LR', nodesep: 26, ranksep: 80 },
    nodes: ([
      {
        id: id('RideRequest'),
        type: 'class-card',
        data: {
          modelRef: ref('RideRequest'),
          name: 'RideRequest',
          kind: 'aggregate',
          kindLabel: 'A',
          kindTitle: 'Aggregate',
          kindShort: 'Aggregate',
          color: '#172741',
          description: 'A passenger asking to be driven from a pickup to a drop-off location.',
          compartments: [
            {
              rows: [
                { left: 'id', right: 'RideRequestId', cls: 'id', title: 'identity id: RideRequestId' },
                { left: 'passenger', right: 'PassengerId', title: 'passenger: PassengerId' },
                { left: 'pickup', right: 'Location', title: 'pickup: Location' },
                { left: 'dropoff', right: 'Location', title: 'dropoff: Location' },
                { left: 'status', right: 'RideStatus', title: 'status: RideStatus' },
                { left: 'requestedAt', right: 'Instant', title: 'requestedAt: Instant' },
              ],
            },
            {
              rows: [
                { left: 'Request ride', right: '(RequestRide): RideRequested', cls: 'op', title: 'Request ride (RequestRide): RideRequested' },
                { left: 'Cancel', right: '(CancelRide): RideCancelled', cls: 'op', title: 'Cancel (CancelRide): RideCancelled' },
              ],
            },
            {
              rows: [
                { left: '{ pickup differs from dropoff }', cls: 'inv', title: 'invariant pickup differs from dropoff' },
              ],
            },
          ],
        },
      },
      {
        id: id('RideOffer'),
        type: 'class-card',
        data: {
          modelRef: ref('RideOffer'),
          name: 'RideOffer',
          kind: 'entity',
          kindLabel: 'E',
          kindTitle: 'Entity',
          kindShort: 'Entity',
          color: '#F65E5E',
          description: 'A price and driver proposed for a ride request.',
          compartments: [
            {
              rows: [
                { left: 'id', right: 'OfferId', cls: 'id', title: 'identity id: OfferId' },
                { left: 'driver', right: 'DriverId', title: 'driver: DriverId' },
                { left: 'price', right: 'Money', title: 'price: Money' },
                { left: 'expiresAt', right: 'Instant', title: 'expiresAt: Instant' },
              ],
            },
            { rows: [{ left: 'Accept', right: '(): OfferAccepted', cls: 'op', title: 'Accept (): OfferAccepted' }] },
          ],
        },
      },
      {
        id: id('RideAssignment'),
        type: 'class-card',
        data: {
          modelRef: ref('RideAssignment'),
          name: 'RideAssignment',
          kind: 'entity',
          kindLabel: 'E',
          kindTitle: 'Entity',
          kindShort: 'Entity',
          color: '#F65E5E',
          description: 'The driver actually assigned to a ride.',
          compartments: [
            {
              rows: [
                { left: 'id', right: 'AssignmentId', cls: 'id', title: 'identity id: AssignmentId' },
                { left: 'driver', right: 'DriverId', title: 'driver: DriverId' },
                { left: 'acceptedAt', right: 'Instant', title: 'acceptedAt: Instant' },
                { left: 'eta', right: 'Duration?', title: 'eta: Duration' },
              ],
            },
          ],
        },
      },
      {
        id: id('Location'),
        type: 'class-card',
        data: {
          modelRef: ref('Location'),
          name: 'Location',
          kind: 'value',
          kindLabel: 'V',
          kindTitle: 'Value Type',
          kindShort: 'Value Type',
          color: '#8d7e63',
          description: 'A geographic point with an optional human label.',
          compartments: [
            {
              rows: [
                { left: 'lat', right: 'Decimal', title: 'lat: Decimal' },
                { left: 'lng', right: 'Decimal', title: 'lng: Decimal' },
                { left: 'label', right: 'String?', title: 'label: String' },
              ],
            },
          ],
        },
      },
      {
        id: id('RideStatus'),
        type: 'class-card',
        data: {
          modelRef: ref('RideStatus'),
          name: 'RideStatus',
          kind: 'enum',
          kindLabel: 'En',
          kindTitle: 'Enum (Referential)',
          kindShort: 'Enum',
          color: '#b7a480',
          compartments: [
            {
              rows: [
                { left: 'requested', cls: 'lit' },
                { left: 'offered', cls: 'lit' },
                { left: 'assigned', cls: 'lit' },
                { left: 'inProgress', cls: 'lit' },
                { left: 'completed', cls: 'lit' },
                { left: 'cancelled', cls: 'lit' },
              ],
            },
          ],
        },
      },
      {
        id: id('RideMatching'),
        type: 'class-card',
        data: {
          modelRef: ref('RideMatching'),
          name: 'RideMatching',
          kind: 'domain-service',
          kindLabel: 'S',
          kindTitle: 'Domain Service',
          kindShort: 'Domain svc',
          color: '#1e416e',
          description: 'Finds the best driver for a ride request.',
          compartments: [
            {
              rows: [
                { left: 'Match ride', right: '(RideRequestId): RideOffer', cls: 'op', title: 'Match ride (RideRequestId): RideOffer' },
                { left: 'Rank drivers', right: '(Location): List<DriverId>', cls: 'op', title: 'Rank drivers (Location): List<DriverId>' },
              ],
            },
          ],
        },
      },
      {
        id: id('RideBooking'),
        type: 'class-card',
        data: {
          modelRef: ref('RideBooking'),
          name: 'RideBooking',
          kind: 'application-service',
          kindLabel: 'As',
          kindTitle: 'Application Service',
          kindShort: 'App svc',
          color: '#2a5a98',
          description: 'Use cases of the passenger booking flow.',
          compartments: [
            {
              rows: [
                { left: 'Book ride', right: '(BookRide): RideRequestId', cls: 'op', title: 'Book ride (BookRide): RideRequestId' },
                { left: 'Cancel ride', right: '(RideRequestId): void', cls: 'op', title: 'Cancel ride (RideRequestId): void' },
              ],
            },
          ],
        },
      },
      {
        id: id('RideBookingApi'),
        type: 'class-card',
        data: {
          modelRef: ref('RideBookingApi'),
          name: 'RideBookingApi',
          kind: 'interface',
          kindLabel: 'I',
          kindTitle: 'Interface',
          kindShort: 'Interface',
          color: '#3b5468',
          description: 'HTTP surface of the booking use cases.',
          compartments: [
            {
              rows: [
                { left: 'POST /rides', cls: 'op', title: 'POST /rides' },
                { left: 'DELETE /rides/{id}', cls: 'op', title: 'DELETE /rides/{id}' },
                { left: 'GET /rides/{id}', cls: 'op', title: 'GET /rides/{id}' },
              ],
            },
          ],
        },
      },
      {
        id: `ghost:${BILLING_MODEL_ID}.Money`,
        type: 'ghost-card',
        data: {
          modelRef: { modelId: BILLING_MODEL_ID, elementId: `${BILLING_MODEL_ID}.Money` },
          name: 'Money',
          kind: 'value',
          kindLabel: 'V',
          kindTitle: 'Value Type',
          color: '#8d7e63',
          module: 'billing',
        },
      },
      {
        id: id('TimeWindow'),
        type: 'class-card',
        data: {
          modelRef: ref('TimeWindow'),
          name: 'TimeWindow',
          kind: 'value',
          kindLabel: 'V',
          kindTitle: 'Value Type',
          kindShort: 'Value Type',
          color: '#8d7e63',
          compartments: [
            {
              rows: [
                { left: 'from', right: 'Instant', title: 'from: Instant' },
                { left: 'to', right: 'Instant', title: 'to: Instant' },
              ],
            },
          ],
        },
      },
      {
        id: id('CancellationReason'),
        type: 'class-card',
        data: {
          modelRef: ref('CancellationReason'),
          name: 'CancellationReason',
          kind: 'enum',
          kindLabel: 'En',
          kindTitle: 'Enum (Referential)',
          kindShort: 'Enum',
          color: '#b7a480',
          compartments: [
            {
              rows: [
                { left: 'passengerChangedMind', cls: 'lit' },
                { left: 'driverNoShow', cls: 'lit' },
                { left: 'priceTooHigh', cls: 'lit' },
              ],
            },
          ],
        },
      },
    ] as LayoutNode[]) as DiagramNode[],
    edges: [
      { id: 'e0', source: id('RideRequest'), target: id('RideOffer'), type: 'class-edge', data: { modelRef: rel('r0'), label: 'CONTAINS', strong: true, quiet: false } },
      { id: 'e1', source: id('RideRequest'), target: id('RideAssignment'), type: 'class-edge', data: { modelRef: rel('r1'), label: 'CONTAINS', strong: true, quiet: false } },
      { id: 'e2', source: id('RideRequest'), target: id('Location'), type: 'class-edge', data: { modelRef: rel('r2'), label: 'pickup', strong: false, quiet: true } },
      { id: 'e3', source: id('RideRequest'), target: id('RideStatus'), type: 'class-edge', data: { modelRef: rel('r3'), label: 'status', strong: false, quiet: true } },
      { id: 'e4', source: id('RideOffer'), target: `ghost:${BILLING_MODEL_ID}.Money`, type: 'class-edge', data: { modelRef: rel('r4'), label: 'price', strong: false, quiet: true } },
      { id: 'e5', source: id('RideMatching'), target: id('RideRequest'), type: 'class-edge', data: { modelRef: rel('r5'), label: 'CALLS', strong: false, quiet: false } },
      { id: 'e6', source: id('RideBooking'), target: id('RideMatching'), type: 'class-edge', data: { modelRef: rel('r6'), label: 'DELEGATES TO', strong: false, quiet: false } },
      { id: 'e7', source: id('RideBookingApi'), target: id('RideBooking'), type: 'class-edge', data: { modelRef: rel('r7'), label: 'DESCRIBES', strong: false, quiet: false } },
    ],
  },
};

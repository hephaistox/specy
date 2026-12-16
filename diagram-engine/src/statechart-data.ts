import type { DiagramFile, DiagramNode, DiagramEdge, ModelElement, ModelRelation } from './types';

/**
 * Sample `state-machine` DiagramFile (docs/DERIVED-DIAGRAMS.md §4) for the
 * statechart dev page. It exercises every routing kind of the renderer:
 *   - an initial pseudo-state with two start transitions
 *   - two self-loops on the same state (nested arcs)
 *   - a back-transition (target above source)
 *   - a long transition that has to bow around an intermediate state
 *   - three sibling transitions out of one state (fanned endpoints)
 *   - final states, one with an invariant
 * `examples/diagrams/statechart-sample.json` is generated from this file.
 */

const MODEL_ID = 'acme.mobility.rides.Ride.lifecycle';

type StateSpec = { id: string; description?: string; invariants?: string[]; initial?: boolean; final?: boolean };
type TransitionSpec = { id: string; from: string; to: string; operation: string; guard?: string };

const states: StateSpec[] = [
  { id: 'Requested', description: 'A rider asked for a ride; no driver yet.', invariants: ['pickup within service area'], initial: true },
  { id: 'Scheduled', description: 'A ride booked for later.', invariants: ['pickupAt > now'] },
  { id: 'Assigned', description: 'A driver accepted the ride.', invariants: ['driver.available', 'eta <= 20 minutes'] },
  { id: 'InProgress', description: 'The rider is on board.' },
  { id: 'Completed', description: 'The trip ended and the fare is settled.', invariants: ['fare settled'], final: true },
  { id: 'Cancelled', description: 'The ride was cancelled by either party.', final: true },
  { id: 'Expired', description: 'No driver was found in time.', final: true },
];

const transitions: TransitionSpec[] = [
  { id: 't0', from: '[*]', to: 'Requested', operation: 'Request ride' },
  { id: 't1', from: '[*]', to: 'Scheduled', operation: 'Schedule ride', guard: 'pickupAt > now + 15min' },
  { id: 't2', from: 'Scheduled', to: 'Requested', operation: 'Release', guard: 'pickupAt - now <= 15min' },
  { id: 't3', from: 'Requested', to: 'Assigned', operation: 'Assign driver', guard: 'driver.available && driver.distance(pickup) < 5km' },
  { id: 't4', from: 'Requested', to: 'Expired', operation: 'Expire', guard: 'no driver within 10min' },
  { id: 't5', from: 'Requested', to: 'Cancelled', operation: 'Cancel' },
  { id: 't6', from: 'Assigned', to: 'Assigned', operation: 'Reassign driver' },
  { id: 't7', from: 'Assigned', to: 'Assigned', operation: 'Update ETA' },
  { id: 't8', from: 'Assigned', to: 'Requested', operation: 'Driver declines' },
  { id: 't9', from: 'Assigned', to: 'InProgress', operation: 'Start trip', guard: 'rider on board' },
  { id: 't10', from: 'Assigned', to: 'Cancelled', operation: 'Cancel' },
  { id: 't11', from: 'InProgress', to: 'Completed', operation: 'Complete trip' },
  { id: 't12', from: 'InProgress', to: 'Cancelled', operation: 'Abort', guard: 'safety incident' },
  { id: 't13', from: 'Scheduled', to: 'Cancelled', operation: 'Cancel' },
];

const elements: ModelElement[] = [
  { id: '[*]', type: 'initial', data: {} },
  ...states.map<ModelElement>((s) => ({
    id: s.id,
    type: 'state',
    data: { name: s.id, description: s.description ?? '', invariants: s.invariants ?? [], initial: !!s.initial, final: !!s.final },
  })),
];

const relations: ModelRelation[] = transitions.map((t) => ({
  id: t.id,
  type: 'transition',
  sourceElementId: t.from,
  targetElementId: t.to,
  data: { operation: t.operation, guard: t.guard ?? '' },
}));

// Positions are omitted on purpose: the renderer lays the chart out (contract §2).
const nodes = [
  { id: '[*]', type: 'sm-initial', data: { modelRef: { modelId: MODEL_ID, elementId: '[*]' } } },
  ...states.map((s) => ({
    id: s.id,
    type: 'sm-state',
    data: {
      modelRef: { modelId: MODEL_ID, elementId: s.id },
      name: s.id,
      description: s.description ?? '',
      invariants: s.invariants ?? [],
      initial: !!s.initial,
      final: !!s.final,
    },
  })),
] as Omit<DiagramNode, 'position'>[] as DiagramNode[];

const edges: DiagramEdge[] = transitions.map((t) => ({
  id: t.id,
  source: t.from,
  target: t.to,
  type: 'sm-transition',
  data: { modelRef: { modelId: MODEL_ID, relationId: t.id }, operation: t.operation, guard: t.guard ?? '' },
}));

export const statechartSample: DiagramFile = {
  version: 1,
  model: {
    id: MODEL_ID,
    name: 'Ride · lifecycle',
    metamodel: 'state-machine',
    elements,
    relations,
  },
  diagram: {
    id: `${MODEL_ID}#statechart`,
    name: 'Ride · lifecycle',
    layout: { engine: 'dagre', rankdir: 'TB', nodesep: 55, ranksep: 65 },
    nodes,
    edges,
  },
};

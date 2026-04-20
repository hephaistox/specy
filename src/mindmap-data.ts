import type { AppState, Metamodel, Model, Diagram } from './types';

// ---------------------------------------------------------------------------
// Metamodel
// ---------------------------------------------------------------------------

const mindmapMetamodel: Metamodel = {
  name: 'mindmap',
  elementTypes: [
    {
      name: 'concept',
      description: 'A concept node with title, optional icon, and markdown content.',
    },
  ],
  relationTypes: [
    {
      name: 'conceptRelation',
      description: 'A directed link between two concepts.',
      sourceElementType: 'concept',
      targetElementType: 'concept',
    },
  ],
};

// ---------------------------------------------------------------------------
// Model -- pure domain content, no positions or styles
// ---------------------------------------------------------------------------

const MODEL_ID = 'mindmap-domain-concept';

const mindmapModel: Model = {
  id: MODEL_ID,
  name: 'Domain Concept Mindmap',
  metamodel: 'mindmap',
  elements: [
    {
      id: 'center',
      type: 'concept',
      data: { title: 'Domain Concept?', variant: 'center' },
    },
    {
      id: 'name',
      type: 'concept',
      data: {
        icon: '/assets/icons/name.svg',
        iconAlt: 'Name icon',
        title: 'Name',
        points: [
          'Use a term domain experts already say out loud.',
          'Keep it concise, evocative, and free of tech jargon that does not belong to the model.',
        ],
      },
    },
    {
      id: 'definition',
      type: 'concept',
      data: {
        icon: '/assets/icons/definition.svg',
        iconAlt: 'Definition icon',
        title: 'Definition & Purpose',
        points: [
          'Explain what the concept is and why it matters from an outside perspective (user, customer, business).',
          'State impacts, objectives, and constraints succinctly.',
        ],
      },
    },
    {
      id: 'identity',
      type: 'concept',
      data: {
        icon: '/assets/icons/identity.svg',
        iconAlt: 'Identity icon',
        title: 'Identity',
        points: [
          'Describe the identifier that must remain stable as the instance changes state.',
          'Call out the uniqueness strategy (domain, surrogate, or composite key) and consistency rules.',
        ],
      },
    },
    {
      id: 'key-attributes',
      type: 'concept',
      data: {
        icon: '/assets/icons/key-attributes.svg',
        iconAlt: 'Key attributes icon',
        title: 'Key Attributes',
        points: [
          'List only the attributes that justify the concept\u2019s existence in the domain.',
          'Prefer attributes tied to business rules (reservation date, room, customer) over incidental UI data.',
        ],
      },
    },
    {
      id: 'behavior',
      type: 'concept',
      data: {
        icon: '/assets/icons/gear.svg',
        iconAlt: 'Behavior icon',
        title: 'Behavior & Lifecycle',
        points: [
          '<b>How the concept instance gets created?</b>',
          'Document how the instance is created, which commands mutate it, and when it is considered complete.',
          'If no lifecycle exists, treat the concept as a value object instead.',
        ],
      },
    },
    {
      id: 'scenarios',
      type: 'concept',
      data: {
        icon: '/assets/icons/scenarios.svg',
        iconAlt: 'Scenarios icon',
        title: 'Scenarios & Examples',
        points: [
          'Walk through real domain scenarios that exercise the concept.',
          'Call out triggers, events raised, and interactions with surrounding concepts.',
        ],
      },
    },
    {
      id: 'invariants',
      type: 'concept',
      data: {
        icon: '/assets/icons/invariants.svg',
        iconAlt: 'Invariants icon',
        title: 'Invariants & Rules',
        points: [
          'List the constraints that must always hold true.',
          'For example, a reservation cannot be confirmed if the resource is already booked during that time window.',
        ],
      },
    },
    {
      id: 'relationships',
      type: 'concept',
      data: {
        icon: '/assets/icons/relationships.svg',
        iconAlt: 'Relationships icon',
        title: 'Relationships',
        points: [
          'Explain how this concept interacts with the rest of the model.',
          'Note aggregations, dependencies, and whether other concepts own or reference it.',
        ],
      },
    },
  ],
  relations: [
    { id: 'rel-name', type: 'conceptRelation', sourceElementId: 'center', targetElementId: 'name' },
    { id: 'rel-definition', type: 'conceptRelation', sourceElementId: 'center', targetElementId: 'definition' },
    { id: 'rel-identity', type: 'conceptRelation', sourceElementId: 'center', targetElementId: 'identity' },
    { id: 'rel-key-attributes', type: 'conceptRelation', sourceElementId: 'center', targetElementId: 'key-attributes' },
    { id: 'rel-behavior', type: 'conceptRelation', sourceElementId: 'center', targetElementId: 'behavior' },
    { id: 'rel-scenarios', type: 'conceptRelation', sourceElementId: 'center', targetElementId: 'scenarios' },
    { id: 'rel-invariants', type: 'conceptRelation', sourceElementId: 'center', targetElementId: 'invariants' },
    { id: 'rel-relationships', type: 'conceptRelation', sourceElementId: 'center', targetElementId: 'relationships' },
  ],
};

// ---------------------------------------------------------------------------
// Diagram -- visual layer referencing the model
// ---------------------------------------------------------------------------

const accentColor = '#F65D60';
const defaultEdgeStyle = { stroke: accentColor, strokeWidth: 2 };

/** Determine which source handle on the center node faces toward a given node. */
function determineCenterHandle(pos: { x: number; y: number }): string {
  if (Math.abs(pos.x) > Math.abs(pos.y)) {
    return pos.x >= 0 ? 'source-right' : 'source-left';
  }
  return pos.y >= 0 ? 'source-bottom' : 'source-top';
}

/** Determine which target handle on a peripheral node faces toward center. */
function determineTargetHandle(pos: { x: number; y: number }): string {
  if (Math.abs(pos.x) > Math.abs(pos.y)) {
    return pos.x >= 0 ? 'target-left' : 'target-right';
  }
  return pos.y >= 0 ? 'target-top' : 'target-bottom';
}

// Node positions -- purely visual, belong in the diagram
const nodePositions: Record<string, { x: number; y: number }> = {
  center: { x: 22.01, y: 84.18 },
  name: { x: -459.24, y: -150.59 },
  definition: { x: -66.96, y: -302.15 },
  identity: { x: 225.24, y: -280.87 },
  'key-attributes': { x: 415.90, y: -8.15 },
  behavior: { x: 417.99, y: 258.51 },
  scenarios: { x: 97.19, y: 340.19 },
  invariants: { x: -176.76, y: 341.81 },
  relationships: { x: -464.29, y: 92.68 },
};

const mindmapDiagram: Diagram = {
  id: 'diagram-domain-concept',
  name: 'Domain Concept Mindmap',
  nodes: mindmapModel.elements.map((element) => ({
    id: `node-${element.id}`,
    type: 'concept',
    position: nodePositions[element.id],
    style: { width: element.id === 'center' ? 230 : 260 },
    data: {
      modelRef: { modelId: MODEL_ID, elementId: element.id },
      ...element.data,
    },
  })),
  edges: mindmapModel.relations.map((relation) => {
    const targetPos = nodePositions[relation.targetElementId];
    return {
      id: `edge-${relation.id}`,
      type: 'bezier',
      source: `node-${relation.sourceElementId}`,
      target: `node-${relation.targetElementId}`,
      sourceHandle: determineCenterHandle(targetPos),
      targetHandle: determineTargetHandle(targetPos),
      markerEnd: 'url(#concept-edge-arrow)',
      style: { ...defaultEdgeStyle },
      selected: false,
      data: {
        modelRef: { modelId: MODEL_ID, relationId: relation.id },
        points: [],
      },
    };
  }),
};

// ---------------------------------------------------------------------------
// AppState
// ---------------------------------------------------------------------------

export const mindmapAppState: AppState = {
  metamodels: [mindmapMetamodel],
  models: [mindmapModel],
  diagrams: [mindmapDiagram],
};

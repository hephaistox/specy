import type React from 'react';
import type { AppState, Metamodel, Model, ModelRelation, CanvasNode, CanvasEdge, CanvasDiagram, CanvasSide } from './types';
import { canvasDiagramToReactFlow } from './types';

// ---------------------------------------------------------------------------
// Metamodel
// ---------------------------------------------------------------------------

const entityRelationMetamodel: Metamodel = {
  name: 'entity-relation',
  elementTypes: [
    {
      name: 'concept',
      description: 'A domain concept with a name and optional subtitle.',
    },
  ],
  relationTypes: [
    {
      name: 'composition',
      description: 'Strong ownership: parent contains children.',
      sourceElementType: 'concept',
      targetElementType: 'concept',
    },
    {
      name: 'association',
      description: 'Directed relationship between concepts.',
      sourceElementType: 'concept',
      targetElementType: 'concept',
    },
    {
      name: 'dependency',
      description: 'Weak directed dependency (calls, uses, delegates).',
      sourceElementType: 'concept',
      targetElementType: 'concept',
    },
    {
      name: 'generalization',
      description: 'Is-a / subtype relationship.',
      sourceElementType: 'concept',
      targetElementType: 'concept',
    },
  ],
};

// ---------------------------------------------------------------------------
// Model -- pure domain content, no positions or styles
// ---------------------------------------------------------------------------

const MODEL_ID = 'domain-metamodel';

const entityRelationModel: Model = {
  id: MODEL_ID,
  name: 'Domain Metamodel',
  metamodel: 'entity-relation',
  elements: [
    { id: 'organization',           type: 'concept', data: { name: 'Organization' } },
    { id: 'bounded-context',        type: 'concept', data: { name: 'Bounded Context' } },
    { id: 'module',                 type: 'concept', data: { name: 'Module' } },
    { id: 'interface',              type: 'concept', data: { name: 'Interface API', subtitle: 'as set of exposed operations', url: '#' } },
    { id: 'entity-aggregate',       type: 'concept', data: { name: 'Entity / Aggregate' } },
    { id: 'value-type',             type: 'concept', data: { name: 'Value Type' } },
    { id: 'domain-service',         type: 'concept', data: { name: 'Domain Service' } },
    { id: 'operation',              type: 'concept', data: { name: 'Operation', subtitle: 'Name(Arguments...): Return\nPre & Post-Conditions' } },
    { id: 'command',                type: 'concept', data: { name: 'Command' } },
    { id: 'query',                  type: 'concept', data: { name: 'Query' } },
    { id: 'event',                  type: 'concept', data: { name: 'Event' } },
    { id: 'internal-event',         type: 'concept', data: { name: 'Internal Event' } },
    { id: 'error-event',            type: 'concept', data: { name: 'Error Event' } },
    { id: 'external-event',         type: 'concept', data: { name: 'External Event' } },
    { id: 'temporal-event',         type: 'concept', data: { name: 'Temporal Event' } },
    { id: 'state-machine',          type: 'concept', data: { name: 'State Machine' } },
    { id: 'state',                  type: 'concept', data: { name: 'State' } },
    { id: 'transition',             type: 'concept', data: { name: 'Transition', subtitle: 'Operation' } },
    { id: 'invariant',              type: 'concept', data: { name: 'Invariant', subtitle: 'Always or state-related' } },
    { id: 'policy',                 type: 'concept', data: { name: 'Policy' } },
    { id: 'agreement',              type: 'concept', data: { name: 'Agreement' } },
    { id: 'reconciliation',         type: 'concept', data: { name: 'Reconciliation' } },
    { id: 'escalation-chain',       type: 'concept', data: { name: 'Escalation' } },
    { id: 'identifier',             type: 'concept', data: { name: 'Identifier' } },
    { id: 'field',                  type: 'concept', data: { name: 'Field' } },
    { id: 'relationship',           type: 'concept', data: { name: 'Relationship' } },
    { id: 'vt-field',               type: 'concept', data: { name: 'Field' } },
    { id: 'vt-operation',           type: 'concept', data: { name: 'Operation' } },
  ],
  relations: [
    // -- Structural hierarchy --
    { id: 'r01', type: 'composition',    sourceElementId: 'organization',      targetElementId: 'bounded-context',      data: {} },
    { id: 'r03', type: 'composition',    sourceElementId: 'bounded-context',   targetElementId: 'module',               data: {} },
    { id: 'r05', type: 'composition',    sourceElementId: 'module',            targetElementId: 'interface',            data: {} },
    // -- Interface relations --
    { id: 'r07', type: 'dependency',     sourceElementId: 'interface',         targetElementId: 'entity-aggregate',     data: {} },
    { id: 'r43', type: 'dependency',     sourceElementId: 'interface',         targetElementId: 'domain-service',       data: {} },

    // -- Entity / Aggregate children --
   { id: 'r46', type: 'composition',    sourceElementId: 'entity-aggregate',  targetElementId: 'identifier',           data: {} },
    { id: 'r47', type: 'composition',    sourceElementId: 'entity-aggregate',  targetElementId: 'field',                data: {} },
    { id: 'r48', type: 'composition',    sourceElementId: 'entity-aggregate',  targetElementId: 'relationship',         data: {} },
    { id: 'r08', type: 'composition',    sourceElementId: 'entity-aggregate',  targetElementId: 'operation',            data: {} },
    { id: 'r09', type: 'composition',    sourceElementId: 'entity-aggregate',  targetElementId: 'command',              data: {} },
    { id: 'r10', type: 'composition',    sourceElementId: 'entity-aggregate',  targetElementId: 'event',                data: {} },
    { id: 'r40', type: 'composition',    sourceElementId: 'entity-aggregate',  targetElementId: 'query',                data: {} },
    { id: 'r11', type: 'composition',    sourceElementId: 'entity-aggregate',  targetElementId: 'state-machine',        data: {} },
    { id: 'r13', type: 'composition',    sourceElementId: 'entity-aggregate',  targetElementId: 'invariant',            data: {} },
    { id: 'r14', type: 'composition',    sourceElementId: 'entity-aggregate',  targetElementId: 'agreement',            data: {} },
    { id: 'r16', type: 'composition',    sourceElementId: 'field',             targetElementId: 'value-type',           data: {} },

    // -- State Machine details --
    { id: 'r18', type: 'composition',    sourceElementId: 'state-machine',     targetElementId: 'state',                data: {} },
    { id: 'r19', type: 'association',    sourceElementId: 'state',             targetElementId: 'transition',           data: {} },

    // -- Command / Query / Event interactions --

    // -- Event subtypes (generalization) --
    { id: 'r21', type: 'generalization', sourceElementId: 'event',            targetElementId: 'internal-event',       data: {} },
    { id: 'r22', type: 'generalization', sourceElementId: 'event',            targetElementId: 'error-event',          data: {} },
    { id: 'r23', type: 'generalization', sourceElementId: 'event',            targetElementId: 'external-event',       data: {} },
    { id: 'r24', type: 'association',    sourceElementId: 'reconciliation',   targetElementId: 'reconciliation',       data: {} },

    // -- Event -> Policy reactive triggers --
    { id: 'r29', type: 'association',    sourceElementId: 'internal-event',   targetElementId: 'policy',               data: {} },
    { id: 'r31', type: 'association',    sourceElementId: 'error-event',      targetElementId: 'policy',               data: {} },
    { id: 'r34', type: 'dependency',     sourceElementId: 'policy',           targetElementId: 'temporal-event',       data: {} },

    // -- Agreement / Reconciliation --
    { id: 'r33', type: 'association',    sourceElementId: 'agreement',        targetElementId: 'reconciliation',       data: {} },
    { id: 'r51', type: 'association',    sourceElementId: 'reconciliation',   targetElementId: 'escalation-chain',     data: {} },

    // -- Value Type children --
    { id: 'r49', type: 'composition',    sourceElementId: 'value-type',       targetElementId: 'vt-operation',         data: {} },
    { id: 'r50', type: 'composition',    sourceElementId: 'value-type',       targetElementId: 'vt-field',             data: {} },

    // -- Domain Service children --
    { id: 'r39', type: 'composition',    sourceElementId: 'domain-service',   targetElementId: 'operation',            data: {} },
  ] as ModelRelation[],
};

// ---------------------------------------------------------------------------
// Diagram -- visual layer referencing the model
// ---------------------------------------------------------------------------

const accentColor = '#F65D60';

const solidEdgeStyle = { stroke: accentColor, strokeWidth: 2 };
const dashedEdgeStyle = { stroke: accentColor, strokeWidth: 1.6 };
const generalizationEdgeStyle = { stroke: accentColor, strokeWidth: 1.4 };

// Node layout: position + size — matched to reference screenshot, scaled for serif font
// Node layout: position + size — synced from manually arranged Chrome positions
const nodeLayout: Record<string, { x: number; y: number; w: number; h: number }> = {
  // Left column — structural hierarchy
  'organization':           { x: 101,  y: 100,  w: 128, h: 32 },
  'bounded-context':        { x: 116,  y: 167,  w: 128, h: 32 },
  'module':                 { x: 138,  y: 236,  w: 128, h: 32 },

  // Center-left
  'interface':              { x: 146,  y: 318,  w: 162, h: 47 },
  'entity-aggregate':       { x: 352,  y: 325,  w: 144, h: 55 },
  'domain-service':         { x: 351,  y: 399,  w: 144, h: 55 },

  // Entity children column
  'identifier':             { x: 554,  y: 34,   w: 132, h: 28 },
  'field':                  { x: 554,  y: 71,   w: 132, h: 28 },
  'relationship':           { x: 554,  y: 109,  w: 95,  h: 28 },
  'state-machine':          { x: 554,  y: 146,  w: 95,  h: 28 },
  'state':                  { x: 747,  y: 147,  w: 62,  h: 28 },
  'transition':             { x: 850,  y: 144,  w: 95,  h: 38 },
  'invariant':              { x: 554,  y: 183,  w: 149, h: 41 },

  // Command / Query / Event row
  'command':                { x: 554,  y: 233,  w: 95,  h: 28 },
  'query':                  { x: 676,  y: 233,  w: 68,  h: 28 },
  'event':                  { x: 777,  y: 232,  w: 65,  h: 28 },

  // Event subtypes row
  'external-event':         { x: 665,  y: 300,  w: 122, h: 28 },
  'internal-event':         { x: 798,  y: 298,  w: 122, h: 28 },
  'temporal-event':         { x: 937,  y: 296,  w: 132, h: 28 },
  'error-event':            { x: 1085, y: 298,  w: 108, h: 28 },

  // Value Type area (top right)
  'value-type':             { x: 746,  y: 55,   w: 145, h: 45 },
  'vt-field':               { x: 932,  y: 41,   w: 58,  h: 28 },
  'vt-operation':           { x: 925,  y: 84,   w: 114, h: 31 },

  // Operation (with subtitle)
  'operation':              { x: 545,  y: 357,  w: 154, h: 60 },

  // Bottom right
  'policy':                 { x: 970,  y: 359,  w: 68,  h: 32 },
  'agreement':              { x: 683,  y: 336,  w: 110, h: 27 },
  'reconciliation':         { x: 754,  y: 384,  w: 122, h: 28 },
  'escalation-chain':       { x: 895,  y: 410,  w: 90,  h: 28 },
};

// Manual side overrides for cleaner edge routing (key: "srcId->tgtId")
const sideOverrides: Record<string, { fromSide: CanvasSide; toSide: CanvasSide }> = {
  // Org/BC/Module hierarchy
  'organization->bounded-context':   { fromSide: 'bottom', toSide: 'top' },
  'bounded-context->module':         { fromSide: 'bottom', toSide: 'top' },
  'module->interface':               { fromSide: 'bottom', toSide: 'top' },
  // Interface API
  'interface->entity-aggregate':     { fromSide: 'right',  toSide: 'left' },
  'interface->domain-service':       { fromSide: 'right',  toSide: 'left' },
  // Entity/Aggregate → children (all right→left)
  'entity-aggregate->identifier':    { fromSide: 'right',  toSide: 'left' },
  'entity-aggregate->field':         { fromSide: 'right',  toSide: 'left' },
  'entity-aggregate->relationship':  { fromSide: 'right',  toSide: 'left' },
  'entity-aggregate->state-machine': { fromSide: 'right',  toSide: 'left' },
  'entity-aggregate->invariant':     { fromSide: 'right',  toSide: 'left' },
  'entity-aggregate->command':       { fromSide: 'right',  toSide: 'left' },
  'entity-aggregate->query':         { fromSide: 'right',  toSide: 'left' },
  'entity-aggregate->event':         { fromSide: 'right',  toSide: 'left' },
  'entity-aggregate->operation':     { fromSide: 'right',  toSide: 'left' },
  'entity-aggregate->agreement':     { fromSide: 'right',  toSide: 'left' },
  // Field → Value Type
  'field->value-type':               { fromSide: 'right',  toSide: 'left' },
  // State Machine → State → Transition
  'state-machine->state':            { fromSide: 'right',  toSide: 'left' },
  'state->transition':               { fromSide: 'right',  toSide: 'left' },
  // Value Type → children
  'value-type->vt-operation':        { fromSide: 'right',  toSide: 'left' },
  'value-type->vt-field':            { fromSide: 'right',  toSide: 'left' },
  // Event → subtypes
  'event->internal-event':           { fromSide: 'bottom', toSide: 'top' },
  'event->error-event':              { fromSide: 'bottom', toSide: 'top' },
  'event->external-event':           { fromSide: 'bottom', toSide: 'top' },
  // Reconciliation self-loop
  'reconciliation->reconciliation':  { fromSide: 'left',   toSide: 'left' },
  // Event subtypes → Policy
  'internal-event->policy':          { fromSide: 'bottom', toSide: 'top' },
  'error-event->policy':             { fromSide: 'bottom', toSide: 'top' },
  // Policy → Temporal Event
  'policy->temporal-event':          { fromSide: 'top',    toSide: 'bottom' },
  // Agreement / Reconciliation chain
  'agreement->reconciliation':       { fromSide: 'bottom', toSide: 'left' },
  'reconciliation->escalation-chain':{ fromSide: 'right',  toSide: 'left' },
  // Domain service → operation
  'domain-service->operation':       { fromSide: 'right',  toSide: 'left' },
};

/** Pick the best fromSide/toSide based on node positions */
function pickSides(
  srcId: string,
  tgtId: string,
): { fromSide: CanvasSide; toSide: CanvasSide } {
  const overrideKey = `${srcId}->${tgtId}`;
  if (sideOverrides[overrideKey]) {
    return sideOverrides[overrideKey];
  }
  if (srcId === tgtId) {
    return { fromSide: 'right', toSide: 'right' };
  }
  const src = nodeLayout[srcId];
  const tgt = nodeLayout[tgtId];
  const srcCx = src.x + src.w / 2;
  const srcCy = src.y + src.h / 2;
  const tgtCx = tgt.x + tgt.w / 2;
  const tgtCy = tgt.y + tgt.h / 2;
  const dx = tgtCx - srcCx;
  const dy = tgtCy - srcCy;

  let fromDir: CanvasSide;
  let toDir: CanvasSide;

  if (Math.abs(dx) > Math.abs(dy)) {
    fromDir = dx > 0 ? 'right' : 'left';
    toDir = dx > 0 ? 'left' : 'right';
  } else {
    fromDir = dy > 0 ? 'bottom' : 'top';
    toDir = dy > 0 ? 'top' : 'bottom';
  }

  return { fromSide: fromDir, toSide: toDir };
}

/** Map relation type to visual style */
function edgeStyleForType(relationType: string): React.CSSProperties {
  switch (relationType) {
    case 'composition':
      return solidEdgeStyle;
    case 'association':
      return solidEdgeStyle;
    case 'dependency':
      return dashedEdgeStyle;
    case 'generalization':
      return generalizationEdgeStyle;
    default:
      return solidEdgeStyle;
  }
}

/** Map relation type to marker */
function markerForType(relationType: string): string {
  // Return just the marker ID — ReactFlow wraps it with url('#...') automatically
  return relationType === 'generalization' ? 'er-open-arrow' : 'er-arrow';
}

// ---------------------------------------------------------------------------
// Build diagram using JSON Canvas naming (https://jsoncanvas.org/spec/1.0/)
// ---------------------------------------------------------------------------

const erCanvasDiagram: CanvasDiagram = {
  id: 'diagram-domain-metamodel',
  name: 'Domain Metamodel Entity-Relation',
  nodes: [
    // Frame node (group-like container with dashed border)
    {
      id: 'node-frame',
      type: 'er-frame',
      x: 12,
      y: 12,
      width: 1226,
      height: 488,
      data: { name: 'Domain-Driven Design\nMetamodel', selectable: false, draggable: false, zIndex: -1 },
    } as CanvasNode,
    // Model element nodes
    ...entityRelationModel.elements.map((element): CanvasNode => {
      const layout = nodeLayout[element.id];
      return {
        id: `node-${element.id}`,
        type: 'er-concept',
        x: layout.x,
        y: layout.y,
        width: layout.w,
        height: layout.h,
        data: {
          modelRef: { modelId: MODEL_ID, elementId: element.id },
          ...element.data
        },
      };
    }),
  ],
  edges: entityRelationModel.relations.map((relation): CanvasEdge => {
    const { fromSide, toSide } = pickSides(
      relation.sourceElementId,
      relation.targetElementId,
    );
    return {
      id: `edge-${relation.id}`,
      fromNode: `node-${relation.sourceElementId}`,
      toNode: `node-${relation.targetElementId}`,
      fromSide,
      toSide,
      color: accentColor,
      data: {
        edgeType: 'er-edge',
        style: edgeStyleForType(relation.type),
        modelRef: { modelId: MODEL_ID, relationId: relation.id },
        points: [],
      },
    };
  }),
};

// ---------------------------------------------------------------------------
// AppState — convert Canvas diagram to ReactFlow for rendering
// ---------------------------------------------------------------------------

export const entityRelationAppState: AppState = {
  metamodels: [entityRelationMetamodel],
  models: [entityRelationModel],
  diagrams: [canvasDiagramToReactFlow(erCanvasDiagram)],
};

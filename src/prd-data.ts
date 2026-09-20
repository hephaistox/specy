import type React from 'react';
import type {
  AppState,
  Metamodel,
  Model,
  ModelRelation,
  CanvasNode,
  CanvasEdge,
  CanvasDiagram,
  CanvasSide,
} from './types';
import { canvasDiagramToReactFlow } from './types';

// ---------------------------------------------------------------------------
// Metamodel — PRD vocabulary, structurally identical to entity-relation
// ---------------------------------------------------------------------------

const prdMetamodel: Metamodel = {
  name: 'product-req',
  elementTypes: [
    {
      name: 'concept',
      description:
        'A product-requirement concept (Product, Persona, Goal, Feature, ...) with a name and attribute list.',
    },
  ],
  relationTypes: [
    {
      name: 'composition',
      description: 'Strong ownership / containment.',
      sourceElementType: 'concept',
      targetElementType: 'concept',
    },
    {
      name: 'association',
      description: 'Directed labeled relationship between concepts.',
      sourceElementType: 'concept',
      targetElementType: 'concept',
    },
    {
      name: 'dependency',
      description: 'Weak directed dependency (raises, faces, bounded by, traces to).',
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
// Model — PRD concepts and their relations
// ---------------------------------------------------------------------------

const MODEL_ID = 'product-req-metamodel';

const prdModel: Model = {
  id: MODEL_ID,
  name: 'Product Requirements Metamodel',
  metamodel: 'product-req',
  elements: [
    { id: 'product', type: 'concept', data: { name: 'Product', emphasis: true, titleFontSize: '14pt', attributes: ['vision', 'scope', 'non-goals'] } },
    { id: 'persona', type: 'concept', data: { name: 'Persona', attributes: ['role', 'goals', 'frustrations', 'context', 'weight'] } },
    { id: 'goal', type: 'concept', data: { name: 'Goal', attributes: ['statement', 'horizon', 'owner'] } },
    { id: 'problem-statement', type: 'concept', data: { name: 'Problem Statement', attributes: ['situation', 'complication', 'question'] } },
    { id: 'supporting-evidence', type: 'concept', data: { name: 'Supporting Evidence', attributes: ['type', 'summary', 'confidence'] } },
    { id: 'success-metric', type: 'concept', data: { name: 'Success Metric', attributes: ['indicator', 'target', 'baseline'] } },
    { id: 'hypothesis', type: 'concept', data: { name: 'Hypothesis', attributes: ['intervention', 'outcome', 'status'] } },
    { id: 'feature', type: 'concept', data: { name: 'Feature', emphasis: true, titleFontSize: '13pt', attributes: ['summary', 'priority (MoSCoW)', 'status', 'non-goals'] } },
    { id: 'user-story', type: 'concept', data: { name: 'User Story', subtitle: 'As a ... I want ... so that ...' } },
    { id: 'user-journey', type: 'concept', data: { name: 'User Journey', attributes: ['trigger', 'outcome', 'steps'] } },
    { id: 'acceptance-criteria', type: 'concept', data: { name: 'Acceptance Criteria' } },
    { id: 'release', type: 'concept', data: { name: 'Release', attributes: ['target-date', 'theme', 'status'] } },
    { id: 'assumption', type: 'concept', data: { name: 'Assumption', attributes: ['statement', 'status'] } },
    { id: 'risk', type: 'concept', data: { name: 'Risk', attributes: ['likelihood', 'impact', 'mitigation'] } },
    { id: 'constraint', type: 'concept', data: { name: 'Constraint', attributes: ['source', 'impact'] } },
    { id: 'open-question', type: 'concept', data: { name: 'Open Question', attributes: ['owner', 'deadline', 'status'] } },
    {
      id: 'source',
      type: 'concept',
      data: {
        name: 'source (provenance)',
        body: { kind: 'code', text: '"Feature: X — Story: Y — AC: Z"' },
      },
    },
    {
      id: 'audience-strip',
      type: 'concept',
      data: {
        name: 'Audience: PM, Design, Leadership',
        subtitle: 'File: .prd.md   |   Language: Personas, Goals, Features, Metrics',
        variant: 'annotation',
        align: 'left',
        titleFontSize: '9pt',
      },
    },
    {
      id: 'concerns',
      type: 'concept',
      data: {
        name: 'Concerns',
        variant: 'annotation',
        align: 'left',
        titleFontSize: '12pt',
        body: {
          kind: 'list',
          items: [
            'Who are the users? (Persona)',
            'What pain do they have? (Problem Statement)',
            'What capabilities does the product offer? (Feature)',
            'How do we measure success? (Goal + Success Metric)',
            'What are the bets? (Hypothesis)',
          ],
        },
      },
    },
  ],
  relations: [
    // -- Product anchors the diagram --
    { id: 'p01', type: 'association', sourceElementId: 'product', targetElementId: 'persona', data: { sourceCardinality: '1..n', label: 'serves' } },
    { id: 'p02', type: 'association', sourceElementId: 'product', targetElementId: 'problem-statement', data: { sourceCardinality: '1..1', label: 'addresses' } },
    { id: 'p03', type: 'association', sourceElementId: 'product', targetElementId: 'goal', data: { sourceCardinality: '1..n', label: 'pursues' } },

    // -- Risk / Assumption / Constraint cluster (dashed) --
    { id: 'p04', type: 'dependency', sourceElementId: 'product', targetElementId: 'assumption', data: { sourceCardinality: '0..n', label: 'assumes' } },
    { id: 'p05', type: 'dependency', sourceElementId: 'product', targetElementId: 'risk', data: { sourceCardinality: '0..n', label: 'faces' } },
    { id: 'p06', type: 'dependency', sourceElementId: 'product', targetElementId: 'constraint', data: { sourceCardinality: '0..n', label: 'bounded by' } },
    { id: 'p07', type: 'dependency', sourceElementId: 'feature', targetElementId: 'open-question', data: { sourceCardinality: '0..n', label: 'raises' } },

    // -- Evidence supports persona / problem-statement --
    { id: 'p08', type: 'association', sourceElementId: 'persona', targetElementId: 'supporting-evidence', data: { sourceCardinality: '0..n', label: 'presents' } },
    { id: 'p09', type: 'association', sourceElementId: 'problem-statement', targetElementId: 'supporting-evidence', data: { sourceCardinality: '0..n', label: 'presents' } },

    // -- Goal measurement and hypotheses --
    { id: 'p10', type: 'association', sourceElementId: 'goal', targetElementId: 'success-metric', data: { sourceCardinality: '1..n', label: 'is measured by' } },
    { id: 'p11', type: 'association', sourceElementId: 'hypothesis', targetElementId: 'goal', data: { label: 'supports' } },
    { id: 'p12', type: 'association', sourceElementId: 'hypothesis', targetElementId: 'success-metric', data: { sourceCardinality: '0..n', label: 'tested by' } },

    // -- Problem statement → feature --
    { id: 'p13', type: 'association', sourceElementId: 'problem-statement', targetElementId: 'feature', data: { label: 'solved by' } },
    { id: 'p14', type: 'association', sourceElementId: 'supporting-evidence', targetElementId: 'feature', data: { label: 'informs' } },

    // -- Feature decomposition --
    { id: 'p15', type: 'composition', sourceElementId: 'feature', targetElementId: 'user-story', data: { sourceCardinality: '1..n', label: 'is described by' } },
    { id: 'p16', type: 'composition', sourceElementId: 'feature', targetElementId: 'user-journey', data: { sourceCardinality: '1..n', label: 'is illustrated by' } },
    { id: 'p17', type: 'composition', sourceElementId: 'user-story', targetElementId: 'acceptance-criteria', data: { sourceCardinality: '1..n', label: 'primary candidate for EARS formalization →' } },

    // -- Release planning --
    { id: 'p18', type: 'association', sourceElementId: 'feature', targetElementId: 'release', data: { sourceCardinality: '0..n', label: 'plans in' } },

    // -- Provenance / source links (dashed, fan-in from feature/story/ac) --
    { id: 'p19', type: 'dependency', sourceElementId: 'feature', targetElementId: 'source', data: { label: 'traces to' } },
    { id: 'p20', type: 'dependency', sourceElementId: 'user-story', targetElementId: 'source', data: {} },
    { id: 'p21', type: 'dependency', sourceElementId: 'acceptance-criteria', targetElementId: 'source', data: {} },
  ] as ModelRelation[],
};

// ---------------------------------------------------------------------------
// Diagram visual layer
// ---------------------------------------------------------------------------

const accentColor = '#F65D60';

const solidEdgeStyle: React.CSSProperties = { stroke: accentColor, strokeWidth: 2 };
const dashedEdgeStyle: React.CSSProperties = {
  stroke: accentColor,
  strokeWidth: 1.6,
  strokeDasharray: '6 4',
};
const generalizationEdgeStyle: React.CSSProperties = {
  stroke: accentColor,
  strokeWidth: 1.4,
};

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

function markerForType(relationType: string): string {
  return relationType === 'generalization' ? 'url(#er-open-arrow)' : 'url(#er-arrow)';
}

// Layout: hand-tuned positions matching prd-schema.png
//         x grows rightward; y grows downward; canvas ~1560 wide.
const nodeLayout: Record<string, { x: number; y: number; w: number; h: number }> = {
  // -- Frame title strip — placed below the frame title (bigger gap) --
  'audience-strip':       { x: 60,   y: 120,  w: 540, h: 40 },

  // -- Left column: Product / Problem Statement / Release --
  'product':              { x: 80,   y: 200,  w: 180, h: 70 },
  'problem-statement':    { x: 80,   y: 320,  w: 180, h: 70 },
  'release':              { x: 80,   y: 600,  w: 170, h: 70 },

  // -- Mid-upper row: Persona / Goal --
  'persona':              { x: 320,  y: 210,  w: 200, h: 80 },
  'goal':                 { x: 560,  y: 215,  w: 190, h: 70 },

  // -- Mid row: Supporting Evidence / Success Metric / Hypothesis --
  'supporting-evidence':  { x: 320,  y: 340,  w: 210, h: 70 },
  'success-metric':       { x: 560,  y: 340,  w: 200, h: 70 },
  'hypothesis':           { x: 790,  y: 335,  w: 200, h: 70 },

  // -- Center: Feature, User Story, User Journey, Acceptance Criteria --
  'feature':              { x: 360,  y: 470,  w: 230, h: 80 },
  'user-story':           { x: 270,  y: 600,  w: 190, h: 75 },
  'user-journey':         { x: 510,  y: 600,  w: 200, h: 70 },
  'acceptance-criteria':  { x: 310,  y: 720,  w: 220, h: 50 },

  // -- Source / provenance (bottom center) --
  'source':               { x: 360,  y: 810,  w: 280, h: 60 },

  // -- Right column: Assumption / Risk / Constraint --
  'assumption':           { x: 1060, y: 200,  w: 150, h: 70 },
  'risk':                 { x: 1230, y: 200,  w: 150, h: 70 },
  'constraint':           { x: 1400, y: 200,  w: 150, h: 70 },
  'open-question':        { x: 1060, y: 320,  w: 170, h: 70 },

  // -- Concerns annotation panel (right) --
  'concerns':             { x: 1060, y: 460,  w: 380, h: 220 },
};

// Manual side overrides for cleaner edge routing (key: "srcId->tgtId")
const sideOverrides: Record<string, { fromSide: CanvasSide; toSide: CanvasSide }> = {
  // Top horizontal flow
  'product->persona':                { fromSide: 'right',  toSide: 'left' },
  'product->problem-statement':      { fromSide: 'bottom', toSide: 'top' },
  'product->goal':                   { fromSide: 'right',  toSide: 'top' },

  // Risk cluster — dashed long arrows from product to right cluster
  'product->assumption':             { fromSide: 'right',  toSide: 'top' },
  'product->risk':                   { fromSide: 'right',  toSide: 'top' },
  'product->constraint':             { fromSide: 'right',  toSide: 'top' },
  'feature->open-question':          { fromSide: 'right',  toSide: 'bottom' },

  // Evidence
  'persona->supporting-evidence':    { fromSide: 'bottom', toSide: 'top' },
  'problem-statement->supporting-evidence': { fromSide: 'right', toSide: 'left' },
  'goal->success-metric':            { fromSide: 'bottom', toSide: 'top' },
  'hypothesis->goal':                { fromSide: 'top',    toSide: 'right' },
  'hypothesis->success-metric':      { fromSide: 'left',   toSide: 'right' },

  // Problem → feature, evidence → feature
  'problem-statement->feature':      { fromSide: 'right',  toSide: 'left' },
  'supporting-evidence->feature':    { fromSide: 'bottom', toSide: 'top' },

  // Feature decomposition
  'feature->user-story':             { fromSide: 'bottom', toSide: 'top' },
  'feature->user-journey':           { fromSide: 'bottom', toSide: 'top' },
  'user-story->acceptance-criteria': { fromSide: 'bottom', toSide: 'top' },

  // Release
  'feature->release':                { fromSide: 'left',   toSide: 'right' },

  // Provenance
  'feature->source':                 { fromSide: 'bottom', toSide: 'top' },
  'user-story->source':              { fromSide: 'bottom', toSide: 'top' },
  'acceptance-criteria->source':     { fromSide: 'bottom', toSide: 'top' },
};

function pickSides(srcId: string, tgtId: string): { fromSide: CanvasSide; toSide: CanvasSide } {
  const overrideKey = `${srcId}->${tgtId}`;
  if (sideOverrides[overrideKey]) return sideOverrides[overrideKey];
  if (srcId === tgtId) return { fromSide: 'right', toSide: 'right' };
  const src = nodeLayout[srcId];
  const tgt = nodeLayout[tgtId];
  if (!src || !tgt) return { fromSide: 'right', toSide: 'left' };
  const srcCx = src.x + src.w / 2;
  const srcCy = src.y + src.h / 2;
  const tgtCx = tgt.x + tgt.w / 2;
  const tgtCy = tgt.y + tgt.h / 2;
  const dx = tgtCx - srcCx;
  const dy = tgtCy - srcCy;
  if (Math.abs(dx) > Math.abs(dy)) {
    return dx > 0 ? { fromSide: 'right', toSide: 'left' } : { fromSide: 'left', toSide: 'right' };
  }
  return dy > 0 ? { fromSide: 'bottom', toSide: 'top' } : { fromSide: 'top', toSide: 'bottom' };
}

// ---------------------------------------------------------------------------
// Build canvas diagram
// ---------------------------------------------------------------------------

const prdCanvasDiagram: CanvasDiagram = {
  id: 'diagram-product-req-metamodel',
  name: 'PRD Metamodel',
  nodes: [
    // Frame container
    {
      id: 'node-frame',
      type: 'er-frame',
      x: 12,
      y: 12,
      width: 1620,
      height: 920,
      data: {
        name: 'PRODUCT-REQ-METAMODEL\n"What & Why & For Whom"',
        selectable: false,
        draggable: false,
        zIndex: -1,
      },
    } as CanvasNode,
    // Concept nodes
    ...prdModel.elements.map((element): CanvasNode => {
      const layout = nodeLayout[element.id];
      if (!layout) {
        throw new Error(`Missing nodeLayout entry for element id "${element.id}"`);
      }
      return {
        id: `node-${element.id}`,
        type: 'er-concept',
        x: layout.x,
        y: layout.y,
        width: layout.w,
        height: layout.h,
        data: {
          modelRef: { modelId: MODEL_ID, elementId: element.id },
          ...element.data,
        },
      };
    }),
  ],
  edges: prdModel.relations.map((relation): CanvasEdge => {
    const { fromSide, toSide } = pickSides(relation.sourceElementId, relation.targetElementId);
    return {
      id: `edge-${relation.id}`,
      fromNode: `node-${relation.sourceElementId}`,
      toNode: `node-${relation.targetElementId}`,
      fromSide,
      toSide,
      toEnd: 'arrow',
      color: accentColor,
      data: {
        edgeType: 'er-edge',
        style: edgeStyleForType(relation.type),
        markerEnd: markerForType(relation.type),
        modelRef: { modelId: MODEL_ID, relationId: relation.id },
        sourceCardinality: relation.data?.sourceCardinality,
        targetCardinality: relation.data?.targetCardinality,
        label: relation.data?.label,
        points: [],
      },
    };
  }),
};

// ---------------------------------------------------------------------------
// Export AppState
// ---------------------------------------------------------------------------

export const prdAppState: AppState = {
  metamodels: [prdMetamodel],
  models: [prdModel],
  diagrams: [canvasDiagramToReactFlow(prdCanvasDiagram)],
};

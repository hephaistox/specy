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
// Metamodel — SYSREQ vocabulary, structurally similar to entity-relation/PRD
// ---------------------------------------------------------------------------

const sysreqMetamodel: Metamodel = {
  name: 'system-req',
  elementTypes: [
    {
      name: 'concept',
      description:
        'A system-requirement concept (Requirement, Requirement Set, Satisfaction Link, EARS pattern, ...).',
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
      description: 'Weak directed dependency (traces to, decomposed into, conflicts with).',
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
// Model — SYSREQ concepts and their relations
// ---------------------------------------------------------------------------

const MODEL_ID = 'system-req-metamodel';

const sysreqModel: Model = {
  id: MODEL_ID,
  name: 'System Requirements Metamodel',
  metamodel: 'system-req',
  elements: [
    // Title-strip annotation (audience / file / language)
    {
      id: 'audience-strip',
      type: 'concept',
      data: {
        name: 'Audience: Engineers, QA, Architects',
        subtitle: 'File: .sreq   |   Language: EARS patterns, Shall statements, MoSCoW',
        variant: 'annotation',
        align: 'left',
        titleFontSize: '9pt',
      },
    },

    // Provenance banner (above Requirement)
    {
      id: 'source-banner',
      type: 'concept',
      data: {
        name: 'source: ← PRD provenance',
        variant: 'annotation',
        align: 'left',
        titleFontSize: '9pt',
      },
    },

    // Requirement Set — left
    {
      id: 'requirement-set',
      type: 'concept',
      data: {
        name: 'Requirement Set',
        subtitle: 'scoped to Bounded Context',
        emphasis: true,
        titleFontSize: '13pt',
      },
    },

    // Requirement — center, large, key-value structured
    {
      id: 'requirement',
      type: 'concept',
      data: {
        name: 'Requirement',
        emphasis: true,
        titleFontSize: '15pt',
        body: {
          kind: 'kv',
          rows: [
            { key: 'id:', value: 'REQ-XXX-NNN' },
            { key: 'pattern:', value: 'ubiq | state | event | unwanted | opt | complex' },
            { key: 'statement:', value: 'EARS sentence (ed…)' },
            { key: 'priority:', value: 'must | should | could | wont' },
          ],
        },
      },
    },

    // Satisfaction Link — center-bottom, key-value structured
    {
      id: 'satisfaction-link',
      type: 'concept',
      data: {
        name: 'Satisfaction Link',
        emphasis: true,
        titleFontSize: '13pt',
        body: {
          kind: 'kv',
          rows: [
            {
              key: 'role:',
              value:
                'structured-by | enforced-by | implemented-by | reconciled-by | detected-by | quality-constrained-by | satisfied-by-infrastructure',
            },
            { key: 'coverage:', value: 'full | partial' },
            { key: 'target:', value: '→ domain.model.element' },
          ],
        },
      },
    },

    // Bottom annotation about satisfied-by
    {
      id: 'satisfied-by-note',
      type: 'concept',
      data: {
        name: 'satisfied-by { role: Target.element }',
        subtitle: 'typed links to domain constructs',
        variant: 'annotation',
        align: 'left',
        titleFontSize: '11pt',
      },
    },

    // EARS Patterns — bottom-left annotation panel (kv table)
    {
      id: 'ears-patterns',
      type: 'concept',
      data: {
        name: 'EARS Patterns',
        variant: 'annotation',
        align: 'left',
        titleFontSize: '12pt',
        body: {
          kind: 'kv',
          rows: [
            { key: 'Ubiquitous', value: 'The <system> shall <response>…' },
            { key: 'State-driven', value: 'While <state>, the <system> shall …' },
            { key: 'Event-driven', value: 'When <trigger>, the <system> shall …' },
            { key: 'Unwanted', value: 'If <condition>, then the <system> shall …' },
            { key: 'Optional', value: 'Where <feature>, the <system> shall …' },
            { key: 'Complex', value: 'While … When/If/Where … shall …' },
          ],
        },
      },
    },

    // EARS → DDD Realization Mapping — right-mid annotation panel (kv)
    {
      id: 'ears-ddd-mapping',
      type: 'concept',
      data: {
        name: 'EARS → DDD Realization Mapping',
        variant: 'annotation',
        align: 'left',
        titleFontSize: '12pt',
        body: {
          kind: 'kv',
          rows: [
            { key: 'Ubiquitous', value: '→ Invariant, Value Type (enforced-by, structured-by)' },
            { key: 'State-driven', value: '→ State machine, precondition (enforced-by)' },
            { key: 'Event-driven', value: '→ Command → Operation → Event (implemented-by)' },
            { key: 'Unwanted', value: '→ Error Event, Policy (detected-by, enforced-by)' },
            { key: 'Optional', value: '→ Module, conditional Operation (structured-by)' },
          ],
        },
      },
    },

    // Concerns — top-right annotation panel (bulleted list)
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
            'What shall the system do? (EARS statement)',
            'Under what conditions? (While, When, If, Where clauses)',
            'How is each obligation traced? (Satisfaction Link)',
            'What are the gaps? (unsatisfied reqs, orphaned elements)',
            'How do requirements relate? (depends-on, conflicts-with, decomposed-into)',
            'Where did this come from? (source → PRD)',
          ],
        },
      },
    },
  ],
  relations: [
    // Structural
    {
      id: 's01',
      type: 'composition',
      sourceElementId: 'requirement-set',
      targetElementId: 'requirement',
      data: { sourceCardinality: '1..n', label: 'contains' },
    },

    // Provenance from PRD source banner → requirement
    {
      id: 's02',
      type: 'dependency',
      sourceElementId: 'source-banner',
      targetElementId: 'requirement',
      data: { label: 'traces from' },
    },

    // Self-relations on Requirement (depicted as small loops in PNG)
    {
      id: 's03',
      type: 'dependency',
      sourceElementId: 'requirement',
      targetElementId: 'requirement',
      data: { label: 'depends-on / conflicts-with / decomposed-into' },
    },

    // Requirement satisfied by Satisfaction Link
    {
      id: 's04',
      type: 'association',
      sourceElementId: 'requirement',
      targetElementId: 'satisfaction-link',
      data: { label: 'satisfied-by' },
    },

    // Satisfaction Link → bottom note (typed-link explanation)
    {
      id: 's05',
      type: 'dependency',
      sourceElementId: 'satisfaction-link',
      targetElementId: 'satisfied-by-note',
      data: {},
    },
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

// Layout: hand-tuned positions matching sysreq-schema.png
const nodeLayout: Record<string, { x: number; y: number; w: number; h: number }> = {
  // Title strip below frame title
  'audience-strip':       { x: 60,   y: 120,  w: 540, h: 40 },

  // Provenance banner (small) — above Requirement
  'source-banner':        { x: 540,  y: 200,  w: 240, h: 36 },

  // Requirement Set — left
  'requirement-set':      { x: 80,   y: 290,  w: 240, h: 110 },

  // Requirement — center
  'requirement':          { x: 430,  y: 250,  w: 530, h: 200 },

  // Satisfaction Link — center-bottom
  'satisfaction-link':    { x: 470,  y: 540,  w: 460, h: 170 },

  // Bottom note
  'satisfied-by-note':    { x: 460,  y: 800,  w: 480, h: 60 },

  // EARS Patterns — bottom-left
  'ears-patterns':        { x: 60,   y: 540,  w: 360, h: 220 },

  // EARS → DDD Realization Mapping — right-mid
  'ears-ddd-mapping':     { x: 1000, y: 470,  w: 460, h: 240 },

  // Concerns — top-right
  'concerns':             { x: 1000, y: 200,  w: 460, h: 240 },
};

const sideOverrides: Record<string, { fromSide: CanvasSide; toSide: CanvasSide }> = {
  'requirement-set->requirement':       { fromSide: 'right',  toSide: 'left' },
  'source-banner->requirement':         { fromSide: 'bottom', toSide: 'top' },
  'requirement->satisfaction-link':     { fromSide: 'bottom', toSide: 'top' },
  'satisfaction-link->satisfied-by-note': { fromSide: 'bottom', toSide: 'top' },
  'requirement->requirement':           { fromSide: 'right',  toSide: 'right' },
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

const sysreqCanvasDiagram: CanvasDiagram = {
  id: 'diagram-system-req-metamodel',
  name: 'System Requirements Metamodel',
  nodes: [
    {
      id: 'node-frame',
      type: 'er-frame',
      x: 12,
      y: 12,
      width: 1500,
      height: 900,
      data: {
        name: 'SYSTEM-REQ-METAMODEL\n"What thy Systems Shall Do"',
        selectable: false,
        draggable: false,
        zIndex: -1,
      },
    } as CanvasNode,
    ...sysreqModel.elements.map((element): CanvasNode => {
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
  edges: sysreqModel.relations.map((relation): CanvasEdge => {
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

export const sysreqAppState: AppState = {
  metamodels: [sysreqMetamodel],
  models: [sysreqModel],
  diagrams: [canvasDiagramToReactFlow(sysreqCanvasDiagram)],
};

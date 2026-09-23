import type React from 'react';
import type { Node, Edge } from '@xyflow/react';
import { orderParentsFirst } from './utils/node-order';

// ---------------------------------------------------------------------------
// Metamodel -- defines the vocabulary of element and relation types
// ---------------------------------------------------------------------------

export type MetamodelElementType = {
  name: string;
  /** Informal description of what data this element type carries. */
  description?: string;
};

export type MetamodelRelationType = {
  name: string;
  description?: string;
  /** If set, constrains which element types can appear as source/target. */
  sourceElementType?: string;
  targetElementType?: string;
};

export type Metamodel = {
  name: string;
  elementTypes: MetamodelElementType[];
  relationTypes: MetamodelRelationType[];
};

// ---------------------------------------------------------------------------
// Model -- domain content, no visual concerns
// ---------------------------------------------------------------------------

export type ModelElement = {
  id: string;
  /** Must match a MetamodelElementType.name in the model's metamodel. */
  type: string;
  /** Arbitrary domain data for this element. Shape depends on the metamodel. */
  data: Record<string, unknown>;
};

export type ModelRelation = {
  id: string;
  /** Must match a MetamodelRelationType.name in the model's metamodel. */
  type: string;
  sourceElementId: string;
  targetElementId: string;
  data?: Record<string, unknown>;
};

export type Model = {
  id: string;
  name: string;
  /** Name of the metamodel that governs this model's types. */
  metamodel: string;
  elements: ModelElement[];
  relations: ModelRelation[];
};

// ---------------------------------------------------------------------------
// Diagram -- visual representation, references into models
// ---------------------------------------------------------------------------

/** Points a diagram node to its backing model element. */
export type ElementRef = {
  modelId: string;
  elementId: string;
};

/** Points a diagram edge to its backing model relation. */
export type RelationRef = {
  modelId: string;
  relationId: string;
};

/** Detail level of a group node: 1 = folded (name only), 2 = name-only members, 3 = full members. */
export type GroupLevel = 1 | 2 | 3;

/**
 * An action a host declares on a node (`data.actions`); JSON-safe, no
 * functions. `href` renders a link (new tab for absolute http(s) URLs, same
 * tab otherwise — `target` overrides); `navigate: true` renders a command
 * with the same effect as double-clicking the node (`onNavigate` + the
 * `specy-diagram:navigate` event). Entries without `label`, or with neither
 * `href` nor `navigate`, are ignored. See README "Node actions".
 */
export type DeclaredNodeAction = {
  id?: string;
  label: string;
  href?: string;
  target?: '_blank' | '_self';
  navigate?: boolean;
  /** Menu section (default `links`). */
  group?: string;
  title?: string;
};

/**
 * The `data` payload carried by every diagram node.
 * modelRef is optional so purely decorative/annotation nodes are allowed.
 * Additional visual/display properties live alongside modelRef.
 */
export type DiagramNodeData = {
  modelRef?: ElementRef;
  /** Host-declared entries of the node's action menu. */
  actions?: DeclaredNodeAction[];
  /** Group nodes only: authored default detail level (default 3). */
  level?: GroupLevel;
  /** Group nodes only: width of the folded (level 1) box. */
  foldedWidth?: number;
  /** Group nodes only: layout hint overrides for this group's members (e.g. its own `rankdir`). */
  layout?: Partial<DiagramLayoutHint>;
  /** Set by the group projection on members of a level-2 group; never authored. */
  compact?: boolean;
  [key: string]: unknown;
};

/**
 * The `data` payload carried by every diagram edge.
 * modelRef is optional for decorative edges (e.g. annotation connectors).
 */
export type DiagramEdgeData = {
  modelRef?: RelationRef;
  [key: string]: unknown;
};

/** A diagram node is a React Flow Node whose data includes an optional model ref. */
export type DiagramNode = Node<DiagramNodeData>;

/** A diagram edge is a React Flow Edge whose data includes an optional model ref. */
export type DiagramEdge = Edge<DiagramEdgeData>;

/** Auto-layout hint; see src/layout.ts and docs/DERIVED-DIAGRAMS.md. */
export type DiagramLayoutHint = {
  engine?: 'dagre';
  rankdir?: 'LR' | 'TB' | 'RL' | 'BT';
  nodesep?: number;
  ranksep?: number;
  marginx?: number;
  marginy?: number;
  shelf?: boolean;
  shelfGap?: number;
  /** Inner padding of a group box around its laid-out members (default 16). */
  groupPadding?: number;
  /** Height reserved for a group's header above its members (default 60). */
  groupHeader?: number;
  /** Columns of the edge-less members' grid inside a group (default ceil(sqrt(n))). */
  shelfColumns?: number;
  /** `'auto'`: edges without handles get their sides from the current node geometry. */
  handles?: 'auto';
};

export type Diagram = {
  id: string;
  name: string;
  /** When present, nodes may omit `position`; the engine lays them out. */
  layout?: DiagramLayoutHint;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
};

// ---------------------------------------------------------------------------
// AppState -- root state for unidirectional architecture
// ---------------------------------------------------------------------------

export type AppState = {
  metamodels: Metamodel[];
  models: Model[];
  diagrams: Diagram[];
};

// ---------------------------------------------------------------------------
// DiagramFile -- the on-disk export format
// ---------------------------------------------------------------------------

/**
 * Shape of an exported diagram file (and the inline JSON the engine loads).
 * The dispatch key is `model.metamodel`; the top-level `metamodel` object is
 * optional and only needed by tooling that wants the full vocabulary.
 */
export type DiagramFile = {
  version?: number;
  exportedAt?: string;
  metamodel?: Metamodel;
  model: Model;
  diagram: Diagram;
};

// ---------------------------------------------------------------------------
// JSON Canvas (https://jsoncanvas.org/spec/1.0/) compatible types
// ---------------------------------------------------------------------------

export type CanvasSide = 'top' | 'right' | 'bottom' | 'left';
export type CanvasEnd = 'none' | 'arrow';

export type CanvasNode = {
  id: string;
  type: string;
  /** Always absolute, even for a node with a `parent` (extension). */
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  /**
   * Id of the enclosing group node (extension beyond the JSON Canvas spec).
   * The converter turns it into React Flow's `parentId` + `extent: 'parent'`
   * and derives the parent-relative position.
   */
  parent?: string;
  /** Custom data payload (extensions beyond the JSON Canvas spec). */
  data?: Record<string, unknown>;
};

export type CanvasEdge = {
  id: string;
  fromNode: string;
  toNode: string;
  fromSide?: CanvasSide;
  toSide?: CanvasSide;
  fromEnd?: CanvasEnd;
  toEnd?: CanvasEnd;
  color?: string;
  label?: string;
  /** Custom data payload (extensions beyond the JSON Canvas spec). */
  data?: Record<string, unknown>;
};

export type CanvasDiagram = {
  id: string;
  name: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
};

// ---------------------------------------------------------------------------
// Canvas → ReactFlow conversion
// ---------------------------------------------------------------------------

/**
 * Convert a CanvasDiagram to a ReactFlow-compatible Diagram. Groups come out
 * before their members (React Flow adopts nodes in array order) and member
 * positions become parent-relative.
 */
export function canvasDiagramToReactFlow(canvas: CanvasDiagram): Diagram {
  const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
  return {
    id: canvas.id,
    name: canvas.name,
    nodes: orderParentsFirst(canvas.nodes, (n) => n.parent).map((n) => {
      const parent = n.parent ? byId.get(n.parent) : undefined;
      return {
        id: n.id,
        type: n.type,
        position: parent ? { x: n.x - parent.x, y: n.y - parent.y } : { x: n.x, y: n.y },
        style: { width: n.width, height: n.height },
        data: n.data ?? {},
        ...(parent ? { parentId: parent.id, extent: 'parent' as const } : {}),
        ...(n.data?.selectable === false ? { selectable: false } : {}),
        ...(n.data?.draggable === false ? { draggable: false } : {}),
        ...(typeof n.data?.zIndex === 'number' ? { zIndex: n.data.zIndex as number } : {}),
      };
    }),
    edges: canvas.edges.map((e) => ({
      id: e.id,
      type: e.data?.edgeType as string | undefined,
      source: e.fromNode,
      target: e.toNode,
      sourceHandle: e.fromSide ? `source-${e.fromSide}` : undefined,
      targetHandle: e.toSide ? `target-${e.toSide}` : undefined,
      markerEnd: e.toEnd === 'arrow' ? (e.data?.markerEnd as string) : undefined,
      style: e.data?.style as React.CSSProperties | undefined,
      data: {
        ...(e.data ?? {}),
        label: e.label,
        points: e.data?.points ?? [],
      },
    })),
  };
}

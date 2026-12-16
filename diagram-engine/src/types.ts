import type React from 'react';
import type { Node, Edge } from '@xyflow/react';
import { orderParentsFirst } from './utils/node-order';
import type { DiagramRun } from './running';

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
  /**
   * An edit request (docs/DERIVED-DIAGRAMS.md §11): shown only when editing is
   * on; choosing it sends `{ ...edit, source: 'action', nodeId, instance }` to
   * the host. Nothing changes until the host answers with an update.
   */
  edit?: { op: string; [key: string]: unknown };
  /** Menu section (default `links`; `edit` for edit actions). */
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
  /** The step of a generation's log the diagram is drawn at (docs §12). */
  step?: DiagramStep;
  /** Drawn at a timeline cursor (cursor 0 included): the words about steps that are not the step's own (docs §12). */
  texts?: DiagramTexts;
  /** Present when the host runs the model from this diagram (docs §13). */
  run?: DiagramRun;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
};

/** The step being looked at (docs/DERIVED-DIAGRAMS.md §12); node ids of this diagram. */
export type DiagramStep = {
  step: number;
  of?: number;
  at?: string;
  kind: 'command' | 'event' | 'refresh' | 'edit';
  outcome?: 'accepted' | 'rejected';
  title?: string;
  command?: string;
  about?: string;
  /** A refresh: the cards it created, changed or removed (node order), and the context group holding them all. */
  cards?: string[];
  group?: string;
  projection?: { entity: string; context?: string; source?: { entity: string; context?: string } };
  transition?: { machine?: string; from?: string; to?: string };
  /** An exact step that took several transitions (docs §12): one per machine, on this or another instance (`about`, a node id). */
  transitions?: { machine?: string; from?: string; to?: string; about?: string }[];
  rejection?: {
    precondition?: string;
    condition?: string;
    state?: string;
    reason?: string;
    /** Which rule refused it: read for the refusal's family (its look), never shown as a word. */
    kind?: RejectionKind;
    unknown?: boolean;
    unresolved?: string[];
    notHeld?: string[];
    also?: { precondition: string; condition?: string; reason?: string; unknown?: boolean }[];
    /** The error event the refusal raised. */
    errorEvent?: string;
  };
  /** A refused attempt a generator made on purpose (a probe): no consequence. */
  probe?: boolean;
  /** How an event step's event arrived: delivered from a step elsewhere, injected from outside, come due on the clock. */
  via?: 'delivery' | 'injection' | 'clock';
  /** Node ids whose alert-level invariant broke at this step. */
  alerted?: string[];
  /** Who gave a value the model did not compute: node id → row key → `default` | `stub`. */
  given?: Record<string, Record<string, 'default' | 'stub'>>;
  /** One per call the step made, in order: what answered it (a written stub, the default stub, nothing). */
  calls?: {
    by?: 'stub' | 'default' | 'none';
    /** With `by: "stub"`: the written stub's file as the generation records it (`orders.stubs/X.ts`), named in `texts.calls[i]`. */
    file?: string;
  }[];
  events?: string[];
  cause?: { step?: number; event?: string; from?: string };
  changed?: Record<string, true | string[]>;
  created?: string[];
  removed?: string[];
  exact?: boolean;
  /** Every word the callout shows, in the generation's language (docs §12); the engine's English for a missing one. */
  texts?: DiagramStepTexts;
};

/** The callout's phrases, part by part, each a full line (docs §12). */
export type DiagramStepTexts = {
  head?: string;
  refused?: string;
  why?: string;
  reason?: string;
  transition?: string;
  events?: string;
  position?: string;
  at?: string;
  after?: string;
  folded?: string;
  /** Exact steps (docs §12): each a full line, lists one line per item. */
  unknown?: string;
  also?: string[];
  transitions?: string[];
  defects?: string[];
  alerts?: string[];
  calls?: string[];
  returned?: string;
  probe?: string;
  errorEvent?: string;
};

/** The eleven kinds of refusal of an exact step (the generation contract, Exact steps). */
export type RejectionKind =
  | 'malformed'
  | 'no-target'
  | 'not-found'
  | 'not-in-state'
  | 'precondition'
  | 'transition-precondition'
  | 'invariant'
  | 'constraint'
  | 'callee'
  | 'service-failure'
  | 'stub-error';

/** The words of a diagram drawn at a timeline cursor that are not the step's own (docs §12). */
export type DiagramTexts = {
  inexact?: string;
  inexactTitle?: string;
  /** A row not known as of this step (`known: false`, after a fork): the legend line, the ◌ tooltip. */
  notKnown?: string;
  notKnownTitle?: string;
  created?: string;
  notYet?: string;
  notYetLegend?: string;
  gone?: string;
  goneLegend?: string;
  causedBy?: string;
  /** Exact steps: the tooltips of a value given by default / by a stub, the legend line of an alert raised at the step. */
  givenDefault?: string;
  givenStub?: string;
  alerted?: string;
  /** The legend line, and its tooltip, of a rule not decided at this step (a row `val: "undecided"`). */
  undecided?: string;
  undecidedTitle?: string;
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

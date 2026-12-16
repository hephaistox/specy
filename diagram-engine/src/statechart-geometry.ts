import { layoutDiagram } from './layout';
import type { Diagram, DiagramEdge, DiagramEdgeData, DiagramNode } from './types';

/**
 * Geometry and edge routing of the `state-machine` renderer (UML statechart),
 * ported from the Specy Navigator's `buildStateGraph` (app/diagram.js,
 * deleted in app commit 021b22d).
 * See docs/DERIVED-DIAGRAMS.md §4 and docs/STATECHART-RENDERER.md.
 *
 * Non-component module: the node/edge components import from here so they
 * stay react-refresh friendly (no non-component exports in component files).
 */

/** Name row height — mirrors `.specy-state-name` (30px + 1.5px borders). */
export const SM_HEAD = 33;
/** One `{ invariant }` row — mirrors `.specy-state-inv`. */
export const SM_ROW = 16;
/** Initial pseudo-state bullet diameter — mirrors `.specy-sm-initial`. */
export const SM_DOT = 16;

export const SM_STATE_NODE = 'sm-state';
export const SM_INITIAL_NODE = 'sm-initial';
export const SM_TRANSITION_EDGE = 'sm-transition';

export const SM_SOURCE_HANDLE = 'source-bottom';
export const SM_TARGET_HANDLE = 'target-top';

/** Sideways bow offsets tried, in order, for a long edge that crosses a state. */
export const SM_BOW_OFFSETS = [-110, 110, -180, 180];

export type StateNodeData = {
  name?: string;
  description?: string;
  invariants?: string[];
  initial?: boolean;
  final?: boolean;
  [key: string]: unknown;
};

export type StateChartRoute = 'fan' | 'bow' | 'selfloop';

export type TransitionEdgeData = DiagramEdgeData & {
  operation?: string;
  guard?: string;
  /** Routing kind chosen by `buildStateChart`; the edge component switches on it. */
  route?: StateChartRoute;
  /** fan: horizontal offset from the source-bottom handle centre. */
  so?: number;
  /** fan: horizontal offset from the target-top handle centre. */
  to?: number;
  /** fan: label stagger index among sibling transitions (…, -1, -0.5, 0, 0.5, 1, …). */
  li?: number;
  /** bow (long edge): signed sideways bow offset in px. */
  k?: number;
  /** bow (back transition): side of the arc, -1 = left. */
  side?: -1 | 1;
  /** bow: true when the target is above the source (back transition). */
  back?: boolean;
  /** selfloop: width of the looped state, so the arc clears its right border. */
  w?: number;
  /** selfloop: index among the loops on the same state (nests them outward). */
  n?: number;
};

/** Size of a state box — mirrors the `.specy-state` CSS: name row + optional invariants compartment. */
export function stateSize(s: StateNodeData): { width: number; height: number } {
  const name = s.name ?? '';
  let w = 36 + name.length * 7;
  const invs = s.invariants ?? [];
  for (const inv of invs) w = Math.max(w, 30 + (inv.length + 4) * 5.8);
  w = Math.max(110, Math.min(Math.round(w), 250));
  let hgt = SM_HEAD + (invs.length ? 6 + invs.length * SM_ROW : 0);
  if (s.final && invs.length) hgt += 3;
  return { width: w, height: hgt };
}

/** `operation [guard]`, guard truncated at 30 chars. */
export function smLabel(t: { operation?: string; guard?: string } | undefined): string {
  if (!t) return '';
  const op = t.operation ?? '';
  const guard = t.guard ?? '';
  if (!guard) return op;
  return op + ` [${guard.length > 30 ? guard.slice(0, 29) + '…' : guard}]`;
}

export function measureStateChartNode(node: DiagramNode): { width: number; height: number } | undefined {
  if (node.type === SM_INITIAL_NODE) return { width: SM_DOT, height: SM_DOT };
  if (node.type === SM_STATE_NODE) return stateSize((node.data ?? {}) as StateNodeData);
  return undefined;
}

// ── Routing over laid-out node boxes ────────────────────────────────────────

/** Node box by centre — what the dagre graph exposes, rebuilt from the laid-out diagram. */
export type NodeBox = { x: number; y: number; width: number; height: number };
export type NodeBoxes = Map<string, NodeBox>;

/**
 * Does the source-bottom → target-top curve, bowed sideways by k (0 =
 * straight), cross another state? The bow offset follows the bezier bell.
 */
export function smCrosses(boxes: NodeBoxes, from: string, to: string, k: number): boolean {
  const s = boxes.get(from);
  const t = boxes.get(to);
  if (!s || !t) return false;
  for (const [name, n] of boxes) {
    if (name === from || name === to) continue;
    if (n.y <= s.y || n.y >= t.y) continue;
    const fr = (n.y - s.y) / (t.y - s.y);
    const lx = s.x + fr * (t.x - s.x) + 3 * fr * (1 - fr) * (k || 0);
    if (Math.abs(lx - n.x) < n.width / 2 + 26) return true;
  }
  return false;
}

/** Long transition needing a reroute → the bow offset that clears obstacles (0 = none needed). */
export function smBowOffset(boxes: NodeBoxes, from: string, to: string): number {
  const s = boxes.get(from);
  const t = boxes.get(to);
  if (!s || !t) return 0;
  if (t.y - s.y < s.height / 2 + t.height / 2 + 80) return 0;
  if (!smCrosses(boxes, from, to, 0)) return 0;
  for (const k of SM_BOW_OFFSETS) if (!smCrosses(boxes, from, to, k)) return k;
  return SM_BOW_OFFSETS[0];
}

export type StateChartLayout = {
  diagram: Diagram;
  /** Extent of the laid-out graph (px) — feeds `autoHeight`. */
  width: number;
  height: number;
};

/**
 * Size the nodes, lay them out with dagre (TB, without self-loops) and route
 * every transition:
 *   - self-loop → 'selfloop' { w, n }
 *   - target above source → 'bow' { side: -1, back: true }
 *   - long edge crossing a state → 'bow' { k }
 *   - otherwise → 'fan' { so, to, li }
 * Every edge gets type `sm-transition` and the bottom/top handle pair.
 */
export function buildStateChart(diagram: Diagram): StateChartLayout {
  const hint = { engine: 'dagre' as const, rankdir: 'TB' as const, nodesep: 55, ranksep: 65, marginx: 24, marginy: 20, shelf: false };
  const laid = layoutDiagram(
    { ...diagram, layout: { ...hint, ...(diagram.layout ?? {}) } },
    { ...hint, ...(diagram.layout ?? {}), shelf: false },
    measureStateChartNode,
  );

  const boxes: NodeBoxes = new Map();
  const nodes: DiagramNode[] = laid.diagram.nodes.map((n) => {
    const width = n.width ?? 0;
    const height = n.height ?? 0;
    boxes.set(n.id, { x: n.position.x + width / 2, y: n.position.y + height / 2, width, height });
    // Mirror the size onto `style` so DiagramRenderer treats the node as
    // dimensioned before measurement (edges render on first paint).
    return { ...n, style: { ...(n.style ?? {}), width, height } };
  });

  type Flat = { edge: DiagramEdge; so: number; to: number; li: number };
  const flat: Flat[] = [];
  const selfs: DiagramEdge[] = [];
  for (const e of diagram.edges) {
    if (e.source === e.target) selfs.push(e);
    else if (boxes.has(e.source) && boxes.has(e.target)) flat.push({ edge: e, so: 0, to: 0, li: 0 });
  }

  // Fan the endpoints of plain edges across the node border so several
  // transitions on one state don't knot at its centre.
  const bySrc = new Map<string, Flat[]>();
  const byTgt = new Map<string, Flat[]>();
  for (const f of flat) {
    (bySrc.get(f.edge.source) ?? bySrc.set(f.edge.source, []).get(f.edge.source)!).push(f);
    (byTgt.get(f.edge.target) ?? byTgt.set(f.edge.target, []).get(f.edge.target)!).push(f);
  }
  for (const [name, list] of bySrc) {
    list.sort((a, b) => boxes.get(a.edge.target)!.x - boxes.get(b.edge.target)!.x);
    const step = Math.min(30, (boxes.get(name)!.width - 20) / list.length);
    list.forEach((f, i) => {
      f.so = (i - (list.length - 1) / 2) * step;
      f.li = i - (list.length - 1) / 2; // label stagger index
    });
  }
  for (const [name, list] of byTgt) {
    list.sort((a, b) => boxes.get(a.edge.source)!.x - boxes.get(b.edge.source)!.x);
    const step = Math.min(30, (boxes.get(name)!.width - 20) / list.length);
    list.forEach((f, i) => {
      f.to = (i - (list.length - 1) / 2) * step;
    });
  }

  const routed = (e: DiagramEdge, extra: Partial<TransitionEdgeData>): DiagramEdge => ({
    ...e,
    type: SM_TRANSITION_EDGE,
    sourceHandle: SM_SOURCE_HANDLE,
    targetHandle: SM_TARGET_HANDLE,
    data: { ...(e.data ?? {}), ...extra } as TransitionEdgeData,
  });

  const edges: DiagramEdge[] = flat.map((f) => {
    const { edge } = f;
    const up = boxes.get(edge.target)!.y < boxes.get(edge.source)!.y - 10;
    if (up) return routed(edge, { route: 'bow', side: -1, back: true });
    const k = smBowOffset(boxes, edge.source, edge.target);
    if (k) return routed(edge, { route: 'bow', k });
    return routed(edge, { route: 'fan', so: f.so, to: f.to, li: f.li });
  });

  const selfIdx = new Map<string, number>();
  for (const e of selfs) {
    const n = selfIdx.get(e.source) ?? 0;
    selfIdx.set(e.source, n + 1);
    edges.push(routed(e, { route: 'selfloop', w: boxes.get(e.source)?.width ?? 140, n }));
  }

  return { diagram: { ...laid.diagram, nodes, edges }, width: laid.width, height: laid.height };
}

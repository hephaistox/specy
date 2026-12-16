import type { DiagramEdge, DiagramNode } from '../types';

/**
 * Transient "highlight" view state (not persisted): a set of nodes and edges
 * to keep lit while everything else is dimmed. Built from the *display* edges
 * (what `<ReactFlow>` currently shows), so a folded neighbour lights its
 * aggregated edge and the folded group box.
 */

export type HighlightMode = 'incoming' | 'outgoing' | 'isolate';

export type Highlight = {
  nodeIds: Set<string>;
  edgeIds: Set<string>;
  mode: HighlightMode;
} | null;

function visible(edges: DiagramEdge[]): DiagramEdge[] {
  return edges.filter((e) => !e.hidden);
}

/** Bit flags for `edgeDirections`: the node has a visible incoming / outgoing edge. */
export const HAS_INCOMING = 1;
export const HAS_OUTGOING = 2;

/** Which directions `nodeId` has visible edges in, as `HAS_INCOMING | HAS_OUTGOING` flags. */
export function edgeDirections(nodeId: string, edges: DiagramEdge[]): number {
  let flags = 0;
  for (const e of edges) {
    if (e.hidden) continue;
    if (e.target === nodeId) flags |= HAS_INCOMING;
    if (e.source === nodeId) flags |= HAS_OUTGOING;
    if (flags === (HAS_INCOMING | HAS_OUTGOING)) break;
  }
  return flags;
}

export function incomingOf(nodeId: string, edges: DiagramEdge[]): Highlight {
  const hits = visible(edges).filter((e) => e.target === nodeId);
  return {
    mode: 'incoming',
    nodeIds: new Set([nodeId, ...hits.map((e) => e.source)]),
    edgeIds: new Set(hits.map((e) => e.id)),
  };
}

export function outgoingOf(nodeId: string, edges: DiagramEdge[]): Highlight {
  const hits = visible(edges).filter((e) => e.source === nodeId);
  return {
    mode: 'outgoing',
    nodeIds: new Set([nodeId, ...hits.map((e) => e.target)]),
    edgeIds: new Set(hits.map((e) => e.id)),
  };
}

export function neighbourhoodOf(nodeId: string, edges: DiagramEdge[]): Highlight {
  const hits = visible(edges).filter((e) => e.source === nodeId || e.target === nodeId);
  return {
    mode: 'isolate',
    nodeIds: new Set([nodeId, ...hits.map((e) => (e.source === nodeId ? e.target : e.source))]),
    edgeIds: new Set(hits.map((e) => e.id)),
  };
}

const HIGHLIGHT_CLASSES = new Set(['is-highlighted', 'is-dimmed']);

function withClass(existing: string | undefined, add: string): string {
  const kept = (existing ?? '').split(/\s+/).filter((c) => c && !HIGHLIGHT_CLASSES.has(c));
  return [...kept, add].join(' ');
}

/**
 * Apply a highlight as `className` on nodes/edges (`is-highlighted` /
 * `is-dimmed`). Non-selectable nodes (decorative frames) are left alone; a
 * lit node lights its enclosing group boxes and a lit group lights everything
 * inside it. Dimmed
 * edges also get `data.dimmed` because their labels render outside the SVG
 * `<g>` and can't inherit the class.
 */
export function applyHighlight(
  nodes: DiagramNode[],
  edges: DiagramEdge[],
  highlight: Highlight,
): { nodes: DiagramNode[]; edges: DiagramEdge[] } {
  if (!highlight) return { nodes, edges };

  const direct = highlight.nodeIds;
  const lit = new Set(direct);
  const parentOf = new Map<string, string>();
  for (const n of nodes) if (n.parentId) parentOf.set(n.id, n.parentId);
  for (const n of nodes) {
    // Walk the enclosing groups (nested groups: system ⊃ container ⊃ component).
    let cur = n.parentId;
    let guard = 0;
    while (cur && guard++ < 64) {
      // A lit member lights its enclosing group boxes (but not its siblings) …
      if (direct.has(n.id)) lit.add(cur);
      // … and a group that is itself a highlight target (e.g. a folded group
      // at the end of an aggregated edge) lights everything inside it.
      if (direct.has(cur)) lit.add(n.id);
      cur = parentOf.get(cur);
    }
  }

  return {
    nodes: nodes.map((n) => {
      if (n.selectable === false) return n;
      return { ...n, className: withClass(n.className, lit.has(n.id) ? 'is-highlighted' : 'is-dimmed') };
    }),
    edges: edges.map((e) =>
      highlight.edgeIds.has(e.id)
        ? { ...e, className: withClass(e.className, 'is-highlighted') }
        : { ...e, className: withClass(e.className, 'is-dimmed'), data: { ...e.data, dimmed: true } },
    ),
  };
}

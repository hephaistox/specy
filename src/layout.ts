import dagre, { graphlib } from '@dagrejs/dagre';
import type { Diagram, DiagramNode } from './types';

/**
 * Optional auto-layout stage.
 *
 * A DiagramFile may ship nodes without `position` (typically a diagram that
 * was *derived* from a model rather than authored by hand). When the diagram
 * carries a `layout` hint, `layoutDiagram()` computes positions with dagre
 * for every node that lacks one, and leaves authored positions untouched.
 *
 * Nodes must be dimensioned before layout: `width`/`height` on the node, or
 * `style.width`/`style.height`, or the `measure` callback.
 *
 * Nodes with no edges at all are not given to dagre; they are flowed into a
 * wrapped grid "shelf" to the right (rankdir LR) or below (rankdir TB) of the
 * connected graph, so a mostly-disconnected module doesn't become one giant
 * row.
 */
export type LayoutHint = {
  engine?: 'dagre';
  rankdir?: 'LR' | 'TB' | 'RL' | 'BT';
  nodesep?: number;
  ranksep?: number;
  marginx?: number;
  marginy?: number;
  /** Gap between cards on the isolated-nodes shelf (default 20). */
  shelfGap?: number;
  /** Put edge-less nodes on the shelf instead of handing them to dagre (default true). */
  shelf?: boolean;
};

export type Size = { width: number; height: number };
export type Measure = (_node: DiagramNode) => Size | undefined;

export type LayoutResult = {
  diagram: Diagram;
  /** dagre graph of the connected part — renderers that need the ranked
   *  positions for custom edge routing (e.g. statecharts) can read it. */
  graph: graphlib.Graph | null;
  width: number;
  height: number;
};

export function nodeSize(node: DiagramNode, measure?: Measure): Size {
  const w = numeric(node.width ?? node.style?.width);
  const h = numeric(node.height ?? node.style?.height);
  if (w !== undefined && h !== undefined) return { width: w, height: h };
  const m = measure?.(node);
  if (m) return m;
  return { width: w ?? 200, height: h ?? 60 };
}

function numeric(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isNaN(v) ? undefined : v;
  if (typeof v === 'string') {
    const n = parseFloat(v);
    return Number.isNaN(n) ? undefined : n;
  }
  return undefined;
}

export function needsLayout(diagram: Diagram): boolean {
  return diagram.nodes.some((n) => !n.position || typeof n.position.x !== 'number');
}

export function layoutDiagram(diagram: Diagram, hint: LayoutHint = {}, measure?: Measure): LayoutResult {
  const rankdir = hint.rankdir ?? 'LR';
  const shelfGap = hint.shelfGap ?? 20;
  const useShelf = hint.shelf ?? true;
  const marginx = hint.marginx ?? 24;
  const marginy = hint.marginy ?? 24;

  const sizes = new Map<string, Size>();
  for (const n of diagram.nodes) sizes.set(n.id, nodeSize(n, measure));

  const degree: Record<string, number> = {};
  for (const e of diagram.edges) {
    if (e.source === e.target) continue; // self-loops don't anchor a node
    degree[e.source] = (degree[e.source] ?? 0) + 1;
    degree[e.target] = (degree[e.target] ?? 0) + 1;
  }

  const unpositioned = diagram.nodes.filter((n) => !n.position || typeof n.position.x !== 'number');
  const connected = useShelf ? unpositioned.filter((n) => degree[n.id]) : unpositioned;
  const isolated = useShelf ? unpositioned.filter((n) => !degree[n.id]) : [];

  const positions = new Map<string, { x: number; y: number }>();
  let graph: graphlib.Graph | null = null;
  let graphW = 0;
  let graphH = 0;

  if (connected.length) {
    const g = new graphlib.Graph();
    g.setGraph({
      rankdir,
      nodesep: hint.nodesep ?? 26,
      ranksep: hint.ranksep ?? 80,
      marginx,
      marginy,
    });
    g.setDefaultEdgeLabel(() => ({}));
    const ids = new Set(connected.map((n) => n.id));
    for (const n of connected) g.setNode(n.id, { ...sizes.get(n.id)! });
    for (const e of diagram.edges) {
      if (e.source === e.target) continue;
      if (ids.has(e.source) && ids.has(e.target)) g.setEdge(e.source, e.target);
    }
    dagre.layout(g);
    for (const n of connected) {
      const p = g.node(n.id);
      const s = sizes.get(n.id)!;
      positions.set(n.id, { x: p.x - s.width / 2, y: p.y - s.height / 2 });
    }
    const gl = g.graph();
    graphW = gl.width ?? 0;
    graphH = gl.height ?? 0;
    graph = g;
  }

  if (isolated.length) {
    const horizontalFlow = rankdir === 'LR' || rankdir === 'RL';
    if (horizontalFlow) {
      // columns to the right of the graph, wrapping at colH
      const totalH = isolated.reduce((a, n) => a + sizes.get(n.id)!.height + shelfGap, 0);
      const colH = Math.max(Math.min(graphH, 1600), 700, Math.ceil(totalH / 4));
      let x = graphW + (connected.length ? 80 : marginx);
      let y = marginy;
      let colW = 0;
      for (const n of isolated) {
        const s = sizes.get(n.id)!;
        if (y > marginy && y + s.height > colH) {
          x += colW + 32;
          y = marginy;
          colW = 0;
        }
        positions.set(n.id, { x, y });
        y += s.height + shelfGap;
        colW = Math.max(colW, s.width);
      }
    } else {
      // rows below the graph, wrapping at rowW
      const totalW = isolated.reduce((a, n) => a + sizes.get(n.id)!.width + shelfGap, 0);
      const rowW = Math.max(Math.min(graphW, 1600), 900, Math.ceil(totalW / 4));
      let y = graphH + (connected.length ? 80 : marginy);
      let x = marginx;
      let rowH = 0;
      for (const n of isolated) {
        const s = sizes.get(n.id)!;
        if (x > marginx && x + s.width > rowW) {
          y += rowH + 32;
          x = marginx;
          rowH = 0;
        }
        positions.set(n.id, { x, y });
        x += s.width + shelfGap;
        rowH = Math.max(rowH, s.height);
      }
    }
  }

  let maxX = 0;
  let maxY = 0;
  const nodes = diagram.nodes.map((n) => {
    const s = sizes.get(n.id)!;
    const pos = positions.get(n.id) ?? n.position;
    maxX = Math.max(maxX, pos.x + s.width);
    maxY = Math.max(maxY, pos.y + s.height);
    return { ...n, position: pos, width: s.width, height: s.height };
  });

  return { diagram: { ...diagram, nodes }, graph, width: maxX + marginx, height: maxY + marginy };
}

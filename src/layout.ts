import dagre, { graphlib } from '@dagrejs/dagre';
import type { Diagram, DiagramLayoutHint, DiagramNode } from './types';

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
 *
 * Groups (nodes other nodes name as `parentId`) are laid out bottom-up: each
 * group's visible members are laid out in the group's own frame (dagre on the
 * edges between them, a grid for the edge-less ones), the group is sized to
 * fit them under its header, and the group then takes part in its parent's
 * layout as one box. An edge whose endpoints sit deeper in the tree counts at
 * each level between the ancestors of its endpoints that are siblings there,
 * so a component-to-component edge ranks their containers too. Hidden nodes
 * (members of a folded group) are skipped: they lift to their visible folded
 * ancestor, which is laid out at its folded size.
 */
export type LayoutHint = DiagramLayoutHint;

export type Size = { width: number; height: number };
export type Measure = (_node: DiagramNode) => Size | undefined;

export type LayoutOptions = {
  /**
   * Write every laid-out leaf's size back as `width`/`height` (default true).
   * Off for nodes whose height React Flow measures from their content: a
   * written height would pin the DOM box and stop the measurement.
   */
  writeLeafSizes?: boolean;
  /** Lay out every visible node, ignoring the positions it carries (re-layout). */
  ignorePositions?: boolean;
};

export type LayoutResult = {
  diagram: Diagram;
  /** dagre graph of the connected top-level part — renderers that need the
   *  ranked positions for custom edge routing (e.g. statecharts) can read it. */
  graph: graphlib.Graph | null;
  width: number;
  height: number;
};

/** Smallest width a laid-out group takes (the folded box width, see group-projection). */
const GROUP_MIN_WIDTH = 220;

/** Room reserved for a group's header above its members when the hint names none. */
export const DEFAULT_GROUP_HEADER = 60;
/** Inner padding of a group around its members when the hint names none. */
export const DEFAULT_GROUP_PADDING = 16;

/**
 * The hint that applies to one group: the diagram's hint, overridden by the
 * group's own `data.layout`. It governs that group only — how its members are
 * arranged (`rankdir`, `nodesep`, …) and its own frame (`groupHeader`,
 * `groupPadding`); it never cascades to the groups nested in it, which merge
 * their own `data.layout` over the diagram's hint in turn.
 */
export function groupHintOf(hint: LayoutHint | undefined, group: DiagramNode | undefined): LayoutHint {
  return { ...(hint ?? {}), ...((group?.data?.layout as Partial<LayoutHint> | undefined) ?? {}) };
}

/**
 * Height of the header band the layout reserves above a group's members. A
 * renderer draws the header of an open group exactly that tall (GroupNode
 * exposes it as `--specy-group-header`), so the two never disagree.
 */
export function groupHeaderOf(hint: LayoutHint | undefined, group: DiagramNode | undefined): number {
  return groupHintOf(hint, group).groupHeader ?? DEFAULT_GROUP_HEADER;
}

/**
 * An overlay edge (`data.overlay`, e.g. a timeline step's cause, docs §12) is
 * drawn over the arrangement: it takes no part in the layout, and folding
 * never merges it into an aggregated edge.
 */
export const isOverlayEdge = (e: { data?: Record<string, unknown> }): boolean => e.data?.overlay === true;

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

function hasPosition(n: DiagramNode): boolean {
  return !!n.position && typeof n.position.x === 'number';
}

export function needsLayout(diagram: Diagram): boolean {
  return diagram.nodes.some((n) => !hasPosition(n));
}

type XY = { x: number; y: number };

export function layoutDiagram(
  diagram: Diagram,
  hint: LayoutHint = {},
  measure?: Measure,
  options: LayoutOptions = {},
): LayoutResult {
  const writeLeafSizes = options.writeLeafSizes ?? true;
  const placed = (n: DiagramNode): boolean => !options.ignorePositions && hasPosition(n);
  const marginx = hint.marginx ?? 24;
  const marginy = hint.marginy ?? 24;

  const byId = new Map(diagram.nodes.map((n) => [n.id, n]));
  const parentOf = new Map<string, string>();
  for (const n of diagram.nodes) {
    if (n.parentId && byId.has(n.parentId)) parentOf.set(n.id, n.parentId);
  }
  const ROOT = '';
  const childrenOf = new Map<string, DiagramNode[]>();
  for (const n of diagram.nodes) {
    if (n.hidden) continue;
    const p = parentOf.get(n.id) ?? ROOT;
    const siblings = childrenOf.get(p);
    if (siblings) siblings.push(n);
    else childrenOf.set(p, [n]);
  }

  const sizes = new Map<string, Size>();
  const positions = new Map<string, XY>();
  const resized = new Set<string>();

  // The member of `members` that `id` sits in (itself or an ancestor), if any.
  const liftInto = (id: string, members: Set<string>): string | undefined => {
    let cur: string | undefined = id;
    let guard = 0;
    while (cur !== undefined && guard++ < 64) {
      if (members.has(cur)) return cur;
      cur = parentOf.get(cur);
    }
    return undefined;
  };

  /**
   * Lay out one sibling set. Positions written for the unpositioned members
   * are relative to the parent frame (absolute at the top level) and offset
   * by `offset`. Returns the dagre graph of the connected part.
   */
  const layoutLevel = (members: DiagramNode[], h: LayoutHint, inner: boolean, offset: XY): graphlib.Graph | null => {
    const rankdir = h.rankdir ?? 'LR';
    const shelfGap = h.shelfGap ?? 20;
    const useShelf = h.shelf ?? true;
    const mx = inner ? 0 : marginx;
    const my = inner ? 0 : marginy;

    const memberIds = new Set(members.map((n) => n.id));
    const lifted: [string, string][] = [];
    const seen = new Set<string>();
    for (const e of diagram.edges) {
      if (e.source === e.target) continue; // self-loops don't anchor a node
      if (isOverlayEdge(e)) continue; // drawn over the arrangement, never part of it (docs §12)
      const s = liftInto(e.source, memberIds);
      const t = liftInto(e.target, memberIds);
      if (!s || !t || s === t) continue;
      const key = `${s}\u0000${t}`;
      if (seen.has(key) && inner) continue;
      seen.add(key);
      lifted.push([s, t]);
    }

    const degree: Record<string, number> = {};
    for (const [s, t] of lifted) {
      degree[s] = (degree[s] ?? 0) + 1;
      degree[t] = (degree[t] ?? 0) + 1;
    }

    const unpositioned = members.filter((n) => !placed(n));
    const connected = useShelf ? unpositioned.filter((n) => degree[n.id]) : unpositioned;
    const isolated = useShelf ? unpositioned.filter((n) => !degree[n.id]) : [];

    let graph: graphlib.Graph | null = null;
    let graphW = 0;
    let graphH = 0;

    if (connected.length) {
      const g = new graphlib.Graph();
      g.setGraph({
        rankdir,
        nodesep: h.nodesep ?? 26,
        ranksep: h.ranksep ?? 80,
        marginx: mx,
        marginy: my,
      });
      g.setDefaultEdgeLabel(() => ({}));
      const ids = new Set(connected.map((n) => n.id));
      for (const n of connected) g.setNode(n.id, { ...sizes.get(n.id)! });
      for (const [s, t] of lifted) {
        if (ids.has(s) && ids.has(t)) g.setEdge(s, t);
      }
      dagre.layout(g);
      for (const n of connected) {
        const p = g.node(n.id);
        const s = sizes.get(n.id)!;
        positions.set(n.id, { x: offset.x + p.x - s.width / 2, y: offset.y + p.y - s.height / 2 });
      }
      const gl = g.graph();
      graphW = gl.width ?? 0;
      graphH = gl.height ?? 0;
      graph = g;
    }

    if (isolated.length && inner) {
      // A wrapped grid below (TB/BT) or to the right (LR/RL) of the members'
      // graph, `shelfColumns` wide (default: about square).
      const n = isolated.length;
      const cols = Math.max(1, h.shelfColumns ?? (n <= 3 ? n : Math.ceil(Math.sqrt(n))));
      const horizontalFlow = rankdir === 'LR' || rankdir === 'RL';
      const gap = connected.length ? Math.max(shelfGap, 32) : 0;
      const x0 = horizontalFlow && connected.length ? graphW + gap : 0;
      let y = !horizontalFlow && connected.length ? graphH + gap : 0;
      for (let i = 0; i < n; i += cols) {
        const row = isolated.slice(i, i + cols);
        let x = x0;
        let rowH = 0;
        for (const node of row) {
          const s = sizes.get(node.id)!;
          positions.set(node.id, { x: offset.x + x, y: offset.y + y });
          x += s.width + shelfGap;
          rowH = Math.max(rowH, s.height);
        }
        y += rowH + shelfGap;
      }
    } else if (isolated.length) {
      const horizontalFlow = rankdir === 'LR' || rankdir === 'RL';
      if (horizontalFlow) {
        // columns to the right of the graph, wrapping at colH
        const totalH = isolated.reduce((a, n) => a + sizes.get(n.id)!.height + shelfGap, 0);
        const colH = Math.max(Math.min(graphH, 1600), 700, Math.ceil(totalH / 4));
        let x = graphW + (connected.length ? 80 : mx);
        let y = my;
        let colW = 0;
        for (const n of isolated) {
          const s = sizes.get(n.id)!;
          if (y > my && y + s.height > colH) {
            x += colW + 32;
            y = my;
            colW = 0;
          }
          positions.set(n.id, { x: offset.x + x, y: offset.y + y });
          y += s.height + shelfGap;
          colW = Math.max(colW, s.width);
        }
      } else {
        // rows below the graph, wrapping at rowW
        const totalW = isolated.reduce((a, n) => a + sizes.get(n.id)!.width + shelfGap, 0);
        const rowW = Math.max(Math.min(graphW, 1600), 900, Math.ceil(totalW / 4));
        let y = graphH + (connected.length ? 80 : my);
        let x = mx;
        let rowH = 0;
        for (const n of isolated) {
          const s = sizes.get(n.id)!;
          if (x > mx && x + s.width > rowW) {
            y += rowH + 32;
            x = mx;
            rowH = 0;
          }
          positions.set(n.id, { x: offset.x + x, y: offset.y + y });
          x += s.width + shelfGap;
          rowH = Math.max(rowH, s.height);
        }
      }
    }
    return graph;
  };

  // Post-order: a group's size is known once its members are laid out.
  const sizeOf = (n: DiagramNode, depth = 0): Size => {
    const known = sizes.get(n.id);
    if (known) return known;
    const members = childrenOf.get(n.id);
    if (!members || members.length === 0 || depth > 64) {
      const s = nodeSize(n, measure);
      sizes.set(n.id, s);
      return s;
    }
    for (const m of members) sizeOf(m, depth + 1);
    if (!members.some((m) => !placed(m))) {
      // Hand-placed members: keep the authored group box.
      const s = nodeSize(n, measure);
      sizes.set(n.id, s);
      return s;
    }
    const groupHint = groupHintOf(hint, n);
    const pad = groupHint.groupPadding ?? DEFAULT_GROUP_PADDING;
    const header = groupHeaderOf(hint, n);
    layoutLevel(members, groupHint, true, { x: pad, y: header });
    let maxX = 0;
    let maxY = 0;
    for (const m of members) {
      const p = positions.get(m.id) ?? m.position;
      const s = sizes.get(m.id)!;
      maxX = Math.max(maxX, p.x + s.width);
      maxY = Math.max(maxY, p.y + s.height);
    }
    const minWidth = numeric(n.data?.foldedWidth) ?? GROUP_MIN_WIDTH;
    const s = { width: Math.max(maxX + pad, minWidth), height: Math.max(maxY + pad, header + pad) };
    sizes.set(n.id, s);
    resized.add(n.id);
    return s;
  };

  const roots = childrenOf.get(ROOT) ?? [];
  for (const n of roots) sizeOf(n);
  const graph = layoutLevel(roots, hint, false, { x: 0, y: 0 });

  let maxX = 0;
  let maxY = 0;
  const rootIds = new Set(roots.map((n) => n.id));
  const nodes = diagram.nodes.map((n) => {
    if (n.hidden) return hasPosition(n) ? n : { ...n, position: { x: 0, y: 0 } };
    const s = sizes.get(n.id) ?? nodeSize(n, measure);
    const pos = positions.get(n.id) ?? (hasPosition(n) ? n.position : { x: 0, y: 0 });
    if (rootIds.has(n.id)) {
      maxX = Math.max(maxX, pos.x + s.width);
      maxY = Math.max(maxY, pos.y + s.height);
    }
    if (resized.has(n.id)) {
      return { ...n, position: pos, width: s.width, height: s.height, style: { ...n.style, width: s.width, height: s.height } };
    }
    if (writeLeafSizes) return { ...n, position: pos, width: s.width, height: s.height };
    return { ...n, position: pos };
  });

  return { diagram: { ...diagram, nodes }, graph, width: maxX + marginx, height: maxY + marginy };
}

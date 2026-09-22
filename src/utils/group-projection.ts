import { Position, type XYPosition } from '@xyflow/react';
import type { DiagramEdge, DiagramNode, GroupLevel } from '../types';
import { pickSides, type Rect } from './edge-geometry';

/** Element type of a node's `handles` array (`@xyflow/system`'s `NodeHandle`, not re-exported by `@xyflow/react`). */
type NodeHandle = NonNullable<DiagramNode['handles']>[number];

/**
 * Group folding as a *projection*: the base `nodes`/`edges` state that
 * `DiagramRenderer` owns (and persists, snapshots, exports) never changes when
 * a group folds. What `<ReactFlow>` receives is derived from the base arrays
 * plus a `LevelMap`:
 *
 *   level 1 — the group is a compact box; its members are hidden, their
 *             internal edges disappear and their external edges are re-attached
 *             to the group, one synthetic `agg:` edge per (source, target);
 *   level 2 — members render name-only (`data.compact`) at a fixed height;
 *   level 3 — everything as authored.
 *
 * A node is a group iff some node has `parentId === its id` — no type check,
 * so the renderer stays agnostic of the node types an App registers.
 *
 * Sizes are set on `style`, `width`/`height`, `measured` *and* `handles`
 * together: React Flow prefers a node's `handles` array over its measured
 * handle bounds whenever the node object changes, so a projected size without
 * matching handles would pin edges to stale attachment points.
 */

export const COMPACT_NODE_HEIGHT = 30;
export const GROUP_FOLDED_WIDTH = 220;
export const GROUP_FOLDED_HEIGHT = 48;
export const SYNTHETIC_EDGE_PREFIX = 'agg:';

export type LevelMap = Record<string, GroupLevel>;

export type GroupIndex = {
  groupIds: string[];
  parentOf: Map<string, string>;
  childrenOf: Map<string, string[]>;
};

/** One underlying edge folded into an aggregated edge (`data.members`). */
export type AggregatedMember = {
  id: string;
  label?: string;
  sourceName: string;
  targetName: string;
};

// -- Persistence --------------------------------------------------------------

export function groupLevelsKey(storagePrefix: string): string {
  return `${storagePrefix}-group-levels`;
}

export function readGroupLevels(storagePrefix: string): LevelMap {
  const raw = JSON.parse(localStorage.getItem(groupLevelsKey(storagePrefix)) || '{}') as Record<string, unknown>;
  const levels: LevelMap = {};
  for (const [id, level] of Object.entries(raw)) {
    if (level === 1 || level === 2 || level === 3) levels[id] = level;
  }
  return levels;
}

export function writeGroupLevels(storagePrefix: string, levels: LevelMap): void {
  localStorage.setItem(groupLevelsKey(storagePrefix), JSON.stringify(levels));
}

// -- Structure ----------------------------------------------------------------

export function isSyntheticEdgeId(id: string): boolean {
  return id.startsWith(SYNTHETIC_EDGE_PREFIX);
}

export function collectGroups(nodes: DiagramNode[]): GroupIndex {
  const parentOf = new Map<string, string>();
  const childrenOf = new Map<string, string[]>();
  for (const n of nodes) {
    if (!n.parentId) continue;
    parentOf.set(n.id, n.parentId);
    const siblings = childrenOf.get(n.parentId);
    if (siblings) siblings.push(n.id);
    else childrenOf.set(n.parentId, [n.id]);
  }
  return { groupIds: [...childrenOf.keys()], parentOf, childrenOf };
}

/** User-chosen level, else the authored `data.level`, else 3. */
export function effectiveLevel(node: DiagramNode | undefined, levels: LevelMap): GroupLevel {
  if (!node) return 3;
  const chosen = levels[node.id];
  if (chosen) return chosen;
  const authored = node.data?.level;
  return authored === 1 || authored === 2 || authored === 3 ? authored : 3;
}

function numeric(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isNaN(v) ? undefined : v;
  if (typeof v === 'string') {
    const n = parseFloat(v);
    return Number.isNaN(n) ? undefined : n;
  }
  return undefined;
}

/** Explicit size (`width`/`height`, then `style`), else the measured one, else a default. */
export function effectiveSize(node: DiagramNode): { width: number; height: number } {
  return {
    width: numeric(node.width) ?? numeric(node.style?.width) ?? node.measured?.width ?? 120,
    height: numeric(node.height) ?? numeric(node.style?.height) ?? node.measured?.height ?? 40,
  };
}

export function foldedSize(node: DiagramNode): { width: number; height: number } {
  return { width: numeric(node.data?.foldedWidth) ?? GROUP_FOLDED_WIDTH, height: GROUP_FOLDED_HEIGHT };
}

/**
 * The 8 handles `NodeShell` renders (`source-*` / `target-*` on every side),
 * placed for a node of the given size. Lets edges render before the per-node
 * ResizeObserver measures handle positions — which doesn't reliably happen in
 * every embed (e.g. Hugo SSR rehydration).
 */
export function synthHandles(width: number, height: number): NodeHandle[] {
  const make = (id: string, type: 'source' | 'target', position: Position, x: number, y: number): NodeHandle => ({
    id, type, position, x, y, width: 1, height: 1,
  });
  return [
    make('source-top',    'source', Position.Top,    width / 2, 0),
    make('source-right',  'source', Position.Right,  width,     height / 2),
    make('source-bottom', 'source', Position.Bottom, width / 2, height),
    make('source-left',   'source', Position.Left,   0,         height / 2),
    make('target-top',    'target', Position.Top,    width / 2, 0),
    make('target-right',  'target', Position.Right,  width,     height / 2),
    make('target-bottom', 'target', Position.Bottom, width / 2, height),
    make('target-left',   'target', Position.Left,   0,         height / 2),
  ];
}

/** Flow-space position of a node (member positions are parent-relative). */
export function absolutePosition(node: DiagramNode, byId: Map<string, DiagramNode>): XYPosition {
  let x = node.position.x;
  let y = node.position.y;
  let parentId = node.parentId;
  let guard = 0;
  while (parentId && guard++ < 64) {
    const parent = byId.get(parentId);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    parentId = parent.parentId;
  }
  return { x, y };
}

/** A node re-dimensioned on every channel React Flow reads a size from. */
export function withSize(node: DiagramNode, width: number, height: number): DiagramNode {
  return {
    ...node,
    style: { ...node.style, width, height },
    width,
    height,
    measured: { width, height },
    handles: synthHandles(width, height),
  };
}

// -- Projection ---------------------------------------------------------------

export function projectNodes(base: DiagramNode[], levels: LevelMap): DiagramNode[] {
  const index = collectGroups(base);
  if (index.groupIds.length === 0) return base;

  const byId = new Map(base.map((n) => [n.id, n]));
  let changed = false;
  const out = base.map((n) => {
    const parentId = index.parentOf.get(n.id);
    if (parentId) {
      const level = effectiveLevel(byId.get(parentId), levels);
      if (level === 1) {
        changed = true;
        return { ...n, hidden: true };
      }
      if (level === 2) {
        changed = true;
        const compact = withSize(n, effectiveSize(n).width, COMPACT_NODE_HEIGHT);
        return { ...compact, data: { ...compact.data, compact: true } };
      }
      return n;
    }
    if (index.childrenOf.has(n.id)) {
      const level = effectiveLevel(n, levels);
      if (level === 1) {
        changed = true;
        const { width, height } = foldedSize(n);
        return withSize(n, width, height);
      }
      // `extent: 'parent'` clamps members against the parent's *measured* size,
      // which still holds the folded box for a frame after unfolding — keep it
      // equal to the explicit size so members never snap.
      const size = effectiveSize(n);
      if (n.measured?.width !== size.width || n.measured?.height !== size.height) {
        changed = true;
        return { ...n, measured: size };
      }
      return n;
    }
    return n;
  });
  return changed ? out : base;
}

export function projectEdges(baseEdges: DiagramEdge[], baseNodes: DiagramNode[], levels: LevelMap): DiagramEdge[] {
  const index = collectGroups(baseNodes);
  if (index.groupIds.length === 0) return baseEdges;

  const byId = new Map(baseNodes.map((n) => [n.id, n]));
  const folded = new Set(index.groupIds.filter((id) => effectiveLevel(byId.get(id), levels) === 1));
  if (folded.size === 0) return baseEdges;

  // The node an endpoint is drawn at: the outermost folded ancestor, if any.
  const display = (id: string): string => {
    let shown = id;
    let parentId = index.parentOf.get(id);
    while (parentId) {
      if (folded.has(parentId)) shown = parentId;
      parentId = index.parentOf.get(parentId);
    }
    return shown;
  };

  const nameOf = (id: string): string => {
    const name = byId.get(id)?.data?.name;
    return typeof name === 'string' ? name : id;
  };

  const rectOf = (id: string): Rect => {
    const node = byId.get(id);
    if (!node) return { x: 0, y: 0, width: 0, height: 0 };
    const size = folded.has(id) ? foldedSize(node) : effectiveSize(node);
    return { ...absolutePosition(node, byId), ...size };
  };

  const out: DiagramEdge[] = [];
  const buckets = new Map<string, DiagramEdge[]>();
  for (const e of baseEdges) {
    const s = display(e.source);
    const t = display(e.target);
    if (s === e.source && t === e.target) {
      out.push(e);
      continue;
    }
    if (s === t) continue; // internal to a folded group
    const key = `${s}\u0000${t}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(e);
    else buckets.set(key, [e]);
  }

  for (const [key, members] of buckets) {
    const [s, t] = key.split('\u0000');
    const first = members[0];
    const { fromSide, toSide } = pickSides(rectOf(s), rectOf(t));
    const memberInfo: AggregatedMember[] = members.map((e) => ({
      id: e.id,
      label: typeof e.data?.label === 'string' ? e.data.label : undefined,
      sourceName: nameOf(e.source),
      targetName: nameOf(e.target),
    }));
    out.push({
      id: `${SYNTHETIC_EDGE_PREFIX}${s}:${t}`,
      type: first.type,
      source: s,
      target: t,
      sourceHandle: `source-${fromSide}`,
      targetHandle: `target-${toSide}`,
      style: first.style,
      markerEnd: first.markerEnd,
      selectable: false,
      deletable: false,
      reconnectable: false,
      focusable: false,
      data: { aggregated: true, count: members.length, members: memberInfo, points: [] },
    });
  }
  return out;
}

/**
 * A `replace` change carries the *projected* node object back; keep only the
 * fields React Flow legitimately changes so projection-owned ones (`hidden`,
 * compact size, `handles`, `data.compact`) never leak into the base state.
 */
export function unprojectNode(item: DiagramNode, base: DiagramNode): DiagramNode {
  const next: DiagramNode = { ...base, position: item.position };
  if (item.selected !== base.selected) next.selected = item.selected;
  if (item.dragging !== base.dragging) next.dragging = item.dragging;
  return next;
}

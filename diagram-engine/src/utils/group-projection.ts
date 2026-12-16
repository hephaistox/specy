import { Position, type XYPosition } from '@xyflow/react';
import type { DiagramEdge, DiagramNode, GroupLevel } from '../types';
import { pickSides, type Rect } from './edge-geometry';
import { readRecord, writeRecord, type ViewStore } from './view-store';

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
 * Groups nest (see `displayStateOf`): folding a group hides everything below
 * it, and a group inside a level-2 group is drawn as its folded box.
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

export function readGroupLevels(store: ViewStore, storagePrefix: string): LevelMap {
  return validLevels(readRecord<unknown>(store, groupLevelsKey(storagePrefix)));
}

export function writeGroupLevels(store: ViewStore, storagePrefix: string, levels: LevelMap): void {
  writeRecord(store, groupLevelsKey(storagePrefix), levels);
}

/** The entries of `raw` that are fold levels (1 | 2 | 3). */
export function validLevels(raw: Record<string, unknown> | undefined): LevelMap {
  const levels: LevelMap = {};
  for (const [id, level] of Object.entries(raw ?? {})) {
    if (isGroupLevel(level)) levels[id] = level;
  }
  return levels;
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

// -- Display state (nested groups) --------------------------------------------

/**
 * How a node is drawn once the levels of every enclosing group are applied:
 *
 *   full    — a leaf drawn as authored, or a group drawn open;
 *   compact — a leaf member of an open level-2 group (name only);
 *   folded  — a group drawn as its compact level-1 box: its own level is 1,
 *             or its parent is an open level-2 group (a nested group inside a
 *             "member names" group shows as a name-only box, like a leaf);
 *   hidden  — inside a folded (or hidden) group.
 *
 * With system ⊃ container ⊃ component nesting, "all groups at 1 / 2 / 3"
 * reads as the C4 context / container / component views.
 */
export type DisplayState = 'full' | 'compact' | 'folded' | 'hidden';

export function displayStateOf(nodes: DiagramNode[], levels: LevelMap): Map<string, DisplayState> {
  const index = collectGroups(nodes);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out = new Map<string, DisplayState>();

  const resolve = (id: string, depth: number): DisplayState => {
    const known = out.get(id);
    if (known) return known;
    const node = byId.get(id);
    const isGroup = index.childrenOf.has(id);
    const own: DisplayState = isGroup && effectiveLevel(node, levels) === 1 ? 'folded' : 'full';
    const parentId = index.parentOf.get(id);
    let state: DisplayState = own;
    if (parentId && byId.has(parentId) && depth < 64) {
      const parentState = resolve(parentId, depth + 1);
      if (parentState === 'folded' || parentState === 'hidden') state = 'hidden';
      else if (effectiveLevel(byId.get(parentId), levels) === 2) state = isGroup ? 'folded' : 'compact';
    }
    out.set(id, state);
    return state;
  };

  for (const n of nodes) resolve(n.id, 0);
  return out;
}

/** The level every group is set to (user choice, else authored, else 3). */
export function levelsOf(nodes: DiagramNode[], levels: LevelMap): LevelMap {
  const { groupIds } = collectGroups(nodes);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out: LevelMap = {};
  for (const id of groupIds) if (byId.has(id)) out[id] = effectiveLevel(byId.get(id), levels);
  return out;
}

export const isGroupLevel = (v: unknown): v is GroupLevel => v === 1 || v === 2 || v === 3;

/**
 * Level changes applied as the groups' `1 | 2 | 3` controls apply them: each
 * group takes its level, and a group set to 2 or 3 opens its enclosing groups
 * to 3 (inside a folded or level-2 parent it would still be drawn as a folded
 * box) — except an enclosing group whose level is among the changes: an
 * explicit level wins over an implied opening, so applying a snapshot of the
 * levels (`levelsOf`) restores it exactly, whatever the order. Ids that are
 * not groups and invalid levels are ignored. Returns `prev` itself when
 * nothing changes, so a caller can skip the re-render.
 */
export function applyLevelChanges(
  nodes: DiagramNode[],
  prev: LevelMap,
  changes: Iterable<readonly [string, GroupLevel]>,
): LevelMap {
  const index = collectGroups(nodes);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const valid = [...changes].filter(([id, level]) => index.childrenOf.has(id) && byId.has(id) && isGroupLevel(level));
  const explicit = new Set(valid.map(([id]) => id));
  const next: LevelMap = { ...prev };
  for (const [id, level] of valid) next[id] = level;
  for (const [id, level] of valid) {
    if (level === 1) continue;
    for (const a of ancestorsOf(id, index.parentOf)) {
      if (!explicit.has(a) && effectiveLevel(byId.get(a), next) < 3) next[a] = 3;
    }
  }
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  return [...keys].every((k) => prev[k] === next[k]) ? prev : next;
}

/** `M x y h w v h h -w Z` — one closed rectangle of an SVG path. */
const rectPath = (r: Rect): string => `M${r.x} ${r.y}h${r.width}v${r.height}h${-r.width}Z`;

/**
 * Where the groups' headers are drawn, in flow coordinates: the header band of
 * every group drawn open (`headerOf` gives its height, the one the layout
 * reserves) and the whole box of every group drawn folded (its header fills
 * it). These carry the group's own controls — its menu, its `1 | 2 | 3`
 * control, its title (drag, double-click) — which the edge layer, stacked
 * above the group boxes, must not cover with its hit areas.
 */
export function groupHeaderRects(
  nodes: DiagramNode[],
  levels: LevelMap,
  headerOf: (_group: DiagramNode) => number,
): Rect[] {
  const index = collectGroups(nodes);
  if (index.groupIds.length === 0) return [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const display = displayStateOf(nodes, levels);
  const out: Rect[] = [];
  for (const id of index.groupIds) {
    const node = byId.get(id);
    const state = display.get(id);
    if (!node || !node.position || (state !== 'full' && state !== 'folded')) continue;
    const at = absolutePosition(node, byId);
    if (state === 'folded') {
      out.push({ ...at, ...foldedSize(node) });
      continue;
    }
    const size = effectiveSize(node);
    out.push({ ...at, width: size.width, height: Math.min(headerOf(node), size.height) });
  }
  return out;
}

/**
 * A clip region that is everything but `holes`: one huge rectangle and every
 * hole, to be used with `clip-rule: evenodd`. Empty when there is no hole.
 */
export function clipOutPath(holes: Rect[]): string {
  if (holes.length === 0) return '';
  const FAR = 1e6;
  return [rectPath({ x: -FAR, y: -FAR, width: 2 * FAR, height: 2 * FAR }), ...holes.map(rectPath)].join('');
}

/** Every ancestor group of `id`, nearest first. */
export function ancestorsOf(id: string, parentOf: Map<string, string>): string[] {
  const out: string[] = [];
  let cur = parentOf.get(id);
  let guard = 0;
  while (cur && guard++ < 64) {
    out.push(cur);
    cur = parentOf.get(cur);
  }
  return out;
}

/** Every descendant of the given groups (members, members' members, …). */
export function descendantsOf(groupIds: Iterable<string>, childrenOf: Map<string, string[]>): Set<string> {
  const out = new Set<string>();
  const stack = [...groupIds];
  while (stack.length) {
    const id = stack.pop()!;
    for (const child of childrenOf.get(id) ?? []) {
      if (out.has(child)) continue;
      out.add(child);
      stack.push(child);
    }
  }
  return out;
}

// -- Projection ---------------------------------------------------------------

export function projectNodes(base: DiagramNode[], levels: LevelMap): DiagramNode[] {
  const index = collectGroups(base);
  if (index.groupIds.length === 0) return base;

  const display = displayStateOf(base, levels);
  let changed = false;
  const out = base.map((n) => {
    switch (display.get(n.id)) {
      case 'hidden':
        changed = true;
        return { ...n, hidden: true };
      case 'compact': {
        changed = true;
        const compact = withSize(n, effectiveSize(n).width, COMPACT_NODE_HEIGHT);
        return { ...compact, data: { ...compact.data, compact: true } };
      }
      case 'folded': {
        changed = true;
        const { width, height } = foldedSize(n);
        return withSize(n, width, height);
      }
      default:
        break;
    }
    if (index.childrenOf.has(n.id)) {
      // `extent: 'parent'` clamps members against the parent's *measured* size,
      // which still holds the folded box for a frame after unfolding — keep it
      // equal to the explicit size so members never snap.
      const size = effectiveSize(n);
      if (n.measured?.width !== size.width || n.measured?.height !== size.height) {
        changed = true;
        return { ...n, measured: size };
      }
    }
    return n;
  });
  return changed ? out : base;
}

export function projectEdges(baseEdges: DiagramEdge[], baseNodes: DiagramNode[], levels: LevelMap): DiagramEdge[] {
  const index = collectGroups(baseNodes);
  if (index.groupIds.length === 0) return baseEdges;

  const byId = new Map(baseNodes.map((n) => [n.id, n]));
  const displayState = displayStateOf(baseNodes, levels);
  const folded = new Set(index.groupIds.filter((id) => displayState.get(id) === 'folded'));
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
  const passThrough: DiagramEdge[] = [];
  const buckets = new Map<string, DiagramEdge[]>();
  for (const e of baseEdges) {
    const s = display(e.source);
    const t = display(e.target);
    if (s === e.source && t === e.target) {
      passThrough.push(e);
      continue;
    }
    if (s === t) continue; // internal to a folded group
    if (e.data?.overlay === true) {
      // An overlay edge (docs §12) goes to the boxes that fold its ends away,
      // on its own, with its style and label: never merged into an aggregate.
      out.push({ ...e, source: s, target: t, sourceHandle: undefined, targetHandle: undefined, data: { ...e.data, folded: true } });
      continue;
    }
    const key = `${s}\u0000${t}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(e);
    else buckets.set(key, [e]);
  }
  // An edge already drawn between the same (source, target) as an aggregate
  // joins it rather than running parallel to it.
  for (const e of passThrough) {
    if (e.hidden || e.data?.overlay === true) {
      out.push(e);
      continue;
    }
    const bucket = buckets.get(`${e.source}\u0000${e.target}`);
    if (bucket) bucket.unshift(e);
    else out.push(e);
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
      // No click band: edges are stacked above group boxes, and an
      // unselectable aggregate would otherwise swallow the clicks meant for
      // the folded boxes it crosses (hovering the line lists its members).
      interactionWidth: 0,
      data: { aggregated: true, count: members.length, members: memberInfo, points: [] },
    });
  }
  return out;
}

/**
 * `layout.handles: 'auto'`: an edge that names neither handle gets the sides
 * facing each other from the current (projected) geometry, by the same
 * centre-delta rule the aggregated edges use. Edges that name a handle
 * (authored, reconnected, aggregated) are returned unchanged. Applied to the
 * projected arrays on every render, so sides follow drags and folds.
 */
export function autoEdgeSides(edges: DiagramEdge[], nodes: DiagramNode[]): DiagramEdge[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const rects = new Map<string, Rect>();
  const rectOf = (id: string): Rect | undefined => {
    const known = rects.get(id);
    if (known) return known;
    const node = byId.get(id);
    if (!node || !node.position) return undefined;
    const rect = { ...absolutePosition(node, byId), ...effectiveSize(node) };
    rects.set(id, rect);
    return rect;
  };
  let changed = false;
  const out = edges.map((e) => {
    if (e.sourceHandle || e.targetHandle) return e;
    const src = rectOf(e.source);
    const tgt = rectOf(e.target);
    if (!src || !tgt) return e;
    const { fromSide, toSide } = pickSides(src, tgt);
    const sourceHandle = `source-${fromSide}`;
    const targetHandle = `target-${toSide}`;
    changed = true;
    return { ...e, sourceHandle, targetHandle };
  });
  return changed ? out : edges;
}

// -- Stacking -----------------------------------------------------------------

/**
 * `zIndex` given to every leaf (non-group) node on display. Stacking inside
 * the viewport, bottom → top: decorative frames (explicit negative `zIndex`),
 * group boxes (React Flow's own 0 + nesting depth, +1000 when selected), edge
 * labels, the edge layer, the connection line (`DiagramRenderer.css`), leaf
 * nodes (+1000 when selected). Group bodies are opaque, so every edge — even
 * one between members of a nested group — is drawn above all group boxes and
 * below all leaves.
 */
export const LEAF_NODE_Z = 3000;

/**
 * Lift leaf nodes above the edge layer (display only: `unprojectNode` never
 * copies `zIndex` back). Nodes carrying their own `zIndex` keep it. `cache`
 * keeps a layered node's identity while its base node is unchanged, so React
 * Flow doesn't re-adopt every node on each change.
 */
export function layerNodes(nodes: DiagramNode[], cache: WeakMap<DiagramNode, DiagramNode>): DiagramNode[] {
  const groupIds = new Set<string>();
  for (const n of nodes) if (n.parentId) groupIds.add(n.parentId);
  let changed = false;
  const out = nodes.map((n) => {
    if (groupIds.has(n.id) || typeof n.zIndex === 'number') return n;
    changed = true;
    let layered = cache.get(n);
    if (!layered) {
      layered = { ...n, zIndex: LEAF_NODE_Z };
      cache.set(n, layered);
    }
    return layered;
  });
  return changed ? out : nodes;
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

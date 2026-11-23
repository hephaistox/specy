import { groupHeaderOf, groupHintOf, isOverlayEdge, layoutDiagram, type LayoutHint, type Measure } from '../layout';
import { readRecord, writeRecord, type ViewStore } from './view-store';
import type { Diagram, DiagramNode, GroupLevel } from '../types';
import {
  COMPACT_NODE_HEIGHT,
  collectGroups,
  displayStateOf,
  effectiveLevel,
  effectiveSize,
  foldedSize,
  projectNodes,
  withSize,
  type DisplayState,
  type GroupIndex,
  type LevelMap,
} from './group-projection';

/**
 * Auto layout of derived diagrams (a `layout` hint, nodes without positions),
 * the half of it that is pure data; `DiagramRenderer` owns the lifecycle.
 *
 * - `seedLayout` runs before React Flow has measured anything: every group
 *   open (so every node gets a position and every group an open size), then
 *   again at the current fold levels. Leaves keep no height: React Flow
 *   measures them from their content.
 * - `relayoutBase` runs after measurement and on every fold-level change: it
 *   lays out the *projected* graph (folded boxes, compact members, hidden
 *   members skipped) with the measured leaf sizes and writes positions and
 *   open group sizes back into the base nodes. A folded group keeps its open
 *   size in the base state (the projection draws it folded).
 * - `reflowFrozen` is what a fold-level change does once the user has placed
 *   nodes by hand (the layout is *frozen*): it keeps that placement, lays out
 *   again only the inside of the groups whose level changed, and moves the
 *   siblings of every box that changed size so the margins stay what they were.
 */

export function seedLayout(diagram: Diagram, levels: LevelMap): DiagramNode[] {
  const hint: LayoutHint = diagram.layout ?? {};
  const open = layoutDiagram(diagram, hint, undefined, { writeLeafSizes: false }).diagram.nodes;
  const display = displayStateOf(open, levels);
  const allOpen = [...display.values()].every((d) => d === 'full');
  return allOpen ? open : relayoutBase(open, diagram, levels);
}

export function relayoutBase(
  base: DiagramNode[],
  diagram: Diagram,
  levels: LevelMap,
  measure?: Measure,
): DiagramNode[] {
  const hint: LayoutHint = diagram.layout ?? {};
  const projected = projectNodes(base, levels);
  const laid = layoutDiagram(
    { ...diagram, nodes: projected },
    hint,
    measure,
    { writeLeafSizes: false, ignorePositions: true },
  ).diagram.nodes;
  const laidById = new Map(laid.map((n) => [n.id, n]));
  const display = displayStateOf(base, levels);
  const { childrenOf } = collectGroups(base);

  let changed = false;
  const next = base.map((n) => {
    const l = laidById.get(n.id);
    if (!l) return n;
    const d = display.get(n.id);
    if (d === 'hidden') {
      if (n.position) return n;
      changed = true;
      return { ...n, position: l.position };
    }
    let out = n;
    if (!n.position || Math.abs(n.position.x - l.position.x) > 0.5 || Math.abs(n.position.y - l.position.y) > 0.5) {
      out = { ...out, position: l.position };
    }
    if (d === 'full' && childrenOf.has(n.id) && typeof l.width === 'number' && typeof l.height === 'number') {
      const w = typeof n.width === 'number' ? n.width : undefined;
      const h = typeof n.height === 'number' ? n.height : undefined;
      if (w === undefined || h === undefined || Math.abs(w - l.width) > 0.5 || Math.abs(h - l.height) > 0.5) {
        out = withSize(out, l.width, l.height);
      }
    }
    if (out !== n) changed = true;
    return out;
  });
  return changed ? next : base;
}

// -- Frozen layout: adapt to a fold-level change, keep the hand placement ------

/**
 * What the stored interior of a group (its members' positions, its open size)
 * was laid out for: the group's own level (2 = name-only members, 3 = full
 * members) and which of its member groups were drawn folded. An interior laid
 * out for another configuration cannot be drawn as it is: its members would
 * overlap or leave the box.
 */
export type Interior = { level: GroupLevel; forms: string };
export type InteriorMap = Map<string, Interior>;

const isOpen = (index: GroupIndex, display: Map<string, DisplayState>, id: string): boolean =>
  index.childrenOf.has(id) && display.get(id) === 'full';

/** `<member group>:f|o` for every member group, in member order. */
function memberForms(groupId: string, index: GroupIndex, display: Map<string, DisplayState>): string {
  return (index.childrenOf.get(groupId) ?? [])
    .filter((m) => index.childrenOf.has(m))
    .map((m) => `${m}:${display.get(m) === 'folded' ? 'f' : 'o'}`)
    .join(',');
}

/**
 * Note, for every group drawn open at `levels`, that its stored interior is
 * the one of that configuration. Called whenever the geometry is known to
 * match the levels (after an auto layout, after a frozen re-flow, on load).
 */
export function recordInteriors(known: InteriorMap, nodes: DiagramNode[], levels: LevelMap): InteriorMap {
  const index = collectGroups(nodes);
  if (index.groupIds.length === 0) return known;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const display = displayStateOf(nodes, levels);
  const out = new Map(known);
  for (const g of index.groupIds) {
    if (!isOpen(index, display, g)) continue;
    out.set(g, { level: effectiveLevel(byId.get(g), levels), forms: memberForms(g, index, display) });
  }
  return out;
}

type Box = { width: number; height: number };

/** The size a node is drawn at in a given display state (a hidden node: its stored size). */
function drawnSize(node: DiagramNode, state: DisplayState | undefined): Box {
  if (state === 'folded') return foldedSize(node);
  if (state === 'compact') return { width: effectiveSize(node).width, height: COMPACT_NODE_HEIGHT };
  return effectiveSize(node);
}

const differs = (a: Box, b: Box): boolean => Math.abs(a.width - b.width) > 0.5 || Math.abs(a.height - b.height) > 0.5;

/**
 * One axis of the margin rule. `start` / `before` are where each box began and
 * how long it was, `after` how long it is now; `facing(a, b)` says whether the
 * two boxes face each other across this axis (their extents on the other axis
 * meet), which is when one can run into the other.
 *
 * A box that began after the end of a box facing it is *behind* it. What it
 * does depends on what is in front of it:
 *
 * - behind a box that changed length or moved (a *mover*), it keeps the gap it
 *   had to it — pushed away when the mover grows, brought back by as much when
 *   it shrinks. Only the nearest movers count (one behind which another box in
 *   front of `b` already stands is covered by that one) and the largest demand
 *   wins: two boxes side by side that both grow push what is behind them by the
 *   larger growth, not by the sum;
 * - a box that did not move is only an obstacle: nothing is brought closer to
 *   it than `clear` (or than it already was). It never holds a box back from
 *   being pushed away, which is why a gap stretched by an opening closes again
 *   when the box is folded;
 * - with no mover in front of it, a box stays where it is.
 */
function keepGaps(
  members: string[],
  start: (_m: string) => number,
  before: (_m: string) => number,
  after: (_m: string) => number,
  facing: (_a: string, _b: string) => boolean,
  clear: number,
): Map<string, number> {
  const EPS = 0.5;
  const end = (m: string): number => start(m) + before(m);
  const inFront = (a: string, b: string): boolean => a !== b && end(a) <= start(b) + EPS && facing(a, b);
  const out = new Map<string, number>();
  const mover = (a: string): boolean => Math.abs(after(a) - before(a)) > EPS || Math.abs(out.get(a)! - start(a)) > EPS;
  // Sorted by start, every box comes after the boxes in front of it.
  const order = [...members].sort((a, b) => start(a) - start(b));
  for (const b of order) {
    const front = order.filter((a) => out.has(a) && inFront(a, b));
    const nearest = front.filter((a) => !front.some((c) => inFront(a, c)));
    let wanted: number | undefined;
    let floor: number | undefined;
    for (const a of nearest) {
      const gap = start(b) - end(a);
      const edge = out.get(a)! + after(a);
      if (mover(a)) {
        if (wanted === undefined || edge + gap > wanted) wanted = edge + gap;
      } else {
        const least = edge + Math.min(gap, clear);
        if (floor === undefined || least > floor) floor = least;
      }
    }
    if (wanted === undefined) out.set(b, start(b));
    else out.set(b, floor === undefined ? wanted : Math.max(wanted, floor));
  }
  return out;
}

const meet = (a0: number, a1: number, b0: number, b1: number): boolean => a0 < b1 - 0.5 && b0 < a1 - 0.5;

export type FrozenReflow = {
  nodes: DiagramNode[];
  interiors: InteriorMap;
  /** Groups whose interior was laid out again (late measurements re-flow them once more). */
  reflowed: Set<string>;
};

/**
 * A frozen diagram follows a fold-level change (`prevLevels` → `nextLevels`).
 * Nothing the user placed moves more than it has to:
 *
 * 1. A group now drawn open whose stored interior is of another configuration
 *    (its level changed; it was never drawn at this level; a member group was
 *    folded or unfolded while it was itself folded) is *stale*: its members are
 *    laid out again by the auto layout, in its own frame, and it takes the size
 *    that results. Groups that are not stale take part in that layout as boxes
 *    of their stored size and keep their interior. `refresh` forces groups
 *    whose members have just been measured for the first time.
 * 2. Bottom-up, in every frame that is not stale (an open group, then the top
 *    level), the member groups whose drawn size changed — folded, opened, or
 *    re-laid-out in step 1 — grow or shrink from their top-left corner and
 *    the siblings they face keep their distance (`keepGaps`, down then
 *    across): a box below one that changed stays as far below it as it was, so
 *    it is pushed down when that one grows and comes back up when it shrinks;
 *    likewise to the right. Boxes that are not in the way do not move, and
 *    folding back restores the previous arrangement. The frame then grows or
 *    shrinks by the change of its content's extent, which makes it a changed
 *    member of its own parent frame in turn.
 */
export function reflowFrozen(
  base: DiagramNode[],
  diagram: Diagram,
  prevLevels: LevelMap,
  nextLevels: LevelMap,
  interiors: InteriorMap,
  measure?: Measure,
  refresh: ReadonlySet<string> = new Set(),
): FrozenReflow {
  const index = collectGroups(base);
  if (index.groupIds.length === 0) return { nodes: base, interiors, reflowed: new Set() };
  const hint: LayoutHint = diagram.layout ?? {};
  const baseById = new Map(base.map((n) => [n.id, n]));
  const before = displayStateOf(base, prevLevels);
  const after = displayStateOf(base, nextLevels);
  /** Drawn open before and after, at the same level: its members were on screen as stored. */
  const sameFrame = (g: string): boolean =>
    isOpen(index, before, g) &&
    isOpen(index, after, g) &&
    effectiveLevel(baseById.get(g), prevLevels) === effectiveLevel(baseById.get(g), nextLevels);

  // 1. Stale interiors, laid out again in their own frame.
  const stale = new Set<string>();
  for (const g of index.groupIds) {
    if (!isOpen(index, after, g)) continue;
    const known = interiors.get(g);
    const level = effectiveLevel(baseById.get(g), nextLevels);
    if (
      refresh.has(g) ||
      !known ||
      known.level !== level ||
      (!sameFrame(g) && known.forms !== memberForms(g, index, after))
    ) {
      stale.add(g);
    }
  }

  const nextById = new Map(baseById);
  if (stale.size > 0) {
    // Only the members of a stale group lack a position: the layout places
    // them and sizes that group, and keeps every other box as it stands.
    const projected = projectNodes(base, nextLevels).map((n) =>
      n.parentId && stale.has(n.parentId) ? ({ ...n, position: undefined } as unknown as DiagramNode) : n,
    );
    const laid = layoutDiagram({ ...diagram, nodes: projected }, hint, measure, { writeLeafSizes: false }).diagram.nodes;
    for (const l of laid) {
      const n = baseById.get(l.id);
      if (!n) continue;
      let out = n;
      if (n.parentId && stale.has(n.parentId) && l.position) {
        const p = n.position;
        if (!p || Math.abs(p.x - l.position.x) > 0.5 || Math.abs(p.y - l.position.y) > 0.5) {
          out = { ...out, position: l.position };
        }
      }
      if (stale.has(n.id) && typeof l.width === 'number' && typeof l.height === 'number') {
        if (differs(effectiveSize(n), { width: l.width, height: l.height })) out = withSize(out, l.width, l.height);
      }
      if (out !== n) nextById.set(n.id, out);
    }
  }

  // 2. Margins: bottom-up through the frames that keep their interior.
  const depthOf = (id: string): number => {
    let d = 0;
    let cur = index.parentOf.get(id);
    while (cur && d < 64) {
      d += 1;
      cur = index.parentOf.get(cur);
    }
    return d;
  };
  const ROOT = '';
  const frames: string[] = index.groupIds
    .filter((g) => isOpen(index, after, g) && !stale.has(g) && baseById.has(g))
    .sort((a, b) => depthOf(b) - depthOf(a));
  frames.push(ROOT);
  const topLevel = base.filter((n) => !n.parentId || !baseById.has(n.parentId)).map((n) => n.id);

  for (const frame of frames) {
    const members = (frame === ROOT ? topLevel : (index.childrenOf.get(frame) ?? [])).filter(
      (m) => after.get(m) !== 'hidden' && baseById.has(m),
    );
    // A frame that was not on screen as stored holds its members in the forms
    // they have now (its record says so, or it would be stale).
    const steady = frame === ROOT || sameFrame(frame);
    const sizeBefore = new Map<string, Box>();
    const sizeAfter = new Map<string, Box>();
    const changed: string[] = [];
    for (const m of members) {
      const stateAfter = after.get(m);
      const stateBefore = steady && before.get(m) !== 'hidden' ? before.get(m) : stateAfter;
      const b = drawnSize(baseById.get(m)!, stateBefore);
      const a = drawnSize(nextById.get(m)!, stateAfter);
      sizeBefore.set(m, b);
      sizeAfter.set(m, a);
      if (index.childrenOf.has(m) && differs(a, b)) changed.push(m);
    }
    if (changed.length === 0) continue;

    const old = new Map(members.map((m) => [m, nextById.get(m)!.position]));
    const wB = (m: string): number => sizeBefore.get(m)!.width;
    const wA = (m: string): number => sizeAfter.get(m)!.width;
    const hB = (m: string): number => sizeBefore.get(m)!.height;
    const hA = (m: string): number => sizeAfter.get(m)!.height;
    const x0 = (m: string): number => old.get(m)!.x;
    const y0 = (m: string): number => old.get(m)!.y;
    // Down first: two boxes one above the other face each other when their
    // columns meet, taking each at its widest (so a box that widens over the
    // column of a box below it pushes that box down rather than sideways).
    const frameHint: LayoutHint = frame === ROOT ? hint : groupHintOf(hint, baseById.get(frame));
    const clear = Math.min(frameHint.nodesep ?? 26, frameHint.ranksep ?? 80);
    const ys = keepGaps(members, y0, hB, hA, (a, b) =>
      meet(x0(a), x0(a) + Math.max(wB(a), wA(a)), x0(b), x0(b) + Math.max(wB(b), wA(b))),
    clear);
    // Then across: two boxes side by side face each other when their rows
    // met before or meet now that the heights and the vertical moves are known.
    const xs = keepGaps(members, x0, wB, wA, (a, b) =>
      meet(y0(a), y0(a) + hB(a), y0(b), y0(b) + hB(b)) ||
      meet(ys.get(a)!, ys.get(a)! + hA(a), ys.get(b)!, ys.get(b)! + hA(b)),
    clear);
    const extent = (at: (_m: string) => { x: number; y: number }, sizes: Map<string, Box>): Box => {
      let width = 0;
      let height = 0;
      for (const m of members) {
        const p = at(m);
        const s = sizes.get(m)!;
        width = Math.max(width, p.x + s.width);
        height = Math.max(height, p.y + s.height);
      }
      return { width, height };
    };
    const extentBefore = extent((m) => old.get(m)!, sizeBefore);
    const pos = new Map(members.map((m) => [m, { x: xs.get(m)!, y: ys.get(m)! }]));
    for (const m of members) {
      const n = nextById.get(m)!;
      const q = pos.get(m)!;
      if (Math.abs(n.position.x - q.x) > 0.5 || Math.abs(n.position.y - q.y) > 0.5) nextById.set(m, { ...n, position: q });
    }

    if (frame !== ROOT) {
      const extentAfter = extent((m) => pos.get(m)!, sizeAfter);
      const f = nextById.get(frame)!;
      const size = effectiveSize(f);
      const width = Math.max(size.width + extentAfter.width - extentBefore.width, foldedSize(f).width);
      const height = Math.max(size.height + extentAfter.height - extentBefore.height, foldedSize(f).height);
      if (differs(size, { width, height })) nextById.set(frame, withSize(f, width, height));
    }
  }

  let moved = false;
  const nodes = base.map((n) => {
    const out = nextById.get(n.id) ?? n;
    if (out !== n) moved = true;
    return out;
  });
  return { nodes: moved ? nodes : base, interiors: recordInteriors(interiors, base, nextLevels), reflowed: stale };
}

// -- Frozen layout: a new version of the diagram (handle.update, docs §10) ----

type XY = { x: number; y: number };

/**
 * The box a node takes in its group's frame when that group is drawn open,
 * whatever is drawn now: a group folded inside a level-2 parent or at level
 * 1, a leaf name-only inside a level-2 parent, else its own size. Frames not
 * drawn (folded, hidden) are kept consistent with these, for when they open.
 */
function openForm(node: DiagramNode, parent: DiagramNode | undefined, levels: LevelMap, isGroup: boolean): Box {
  const parentLevel = parent ? effectiveLevel(parent, levels) : 3;
  if (parentLevel === 2) return isGroup ? foldedSize(node) : { width: effectiveSize(node).width, height: COMPACT_NODE_HEIGHT };
  if (isGroup && effectiveLevel(node, levels) === 1) return foldedSize(node);
  return effectiveSize(node);
}

const NOTHING: Box = { width: 0, height: 0 };

export type UpdateReflow = {
  nodes: DiagramNode[];
  /** Nodes that got a position (added, or moved to another group). */
  placed: Set<string>;
};

/**
 * A placed (frozen) diagram takes a new version of itself (`handle.update`):
 * `prev` is the base before, `next` the reconciled base — every node that
 * kept its id and parent keeps its position (groups their size, leaves the
 * size of their new content), added nodes (and nodes moved to another group)
 * have no position. Nothing the reader placed moves more than it has to:
 *
 * 1. An added group is laid out inside by the auto layout. If it takes in a
 *    node that stood in the same frame before (a card becoming an aggregate
 *    boundary), it takes that node's place and is that node, grown.
 * 2. Other added nodes are placed next to what they are linked to (after the
 *    last node linked like them to the same neighbour, else one rank after
 *    the neighbour, else after the frame's content), sliding along until they
 *    land on no placed box.
 * 3. Bottom-up, in every frame with a change, the margin rule of a frozen
 *    fold change (`keepGaps`, down then across): a box whose size changed
 *    keeps its top-left corner and the boxes it faces keep their distance; an
 *    added box grows from nothing at its spot, a removed one shrinks to
 *    nothing where it stood. The frame grows or shrinks by the change of its
 *    content's extent and is, in turn, a changed box of its own frame.
 *
 * Sizes are those of the open frame (`openForm`), so folded groups stay
 * consistent for when they are opened. Adding then removing a node gives the
 * arrangement back.
 */
export function reflowUpdate(
  prev: DiagramNode[],
  next: DiagramNode[],
  diagram: Diagram,
  levels: LevelMap,
  measure?: Measure,
): UpdateReflow {
  const hint: LayoutHint = diagram.layout ?? {};
  const index = collectGroups(next);
  const prevIndex = collectGroups(prev);
  const prevById = new Map(prev.map((n) => [n.id, n]));
  const byId = new Map(next.map((n) => [n.id, n]));
  const ROOT = '';
  const frameOf = (id: string): string => index.parentOf.get(id) ?? ROOT;
  const prevFrameOf = (id: string): string => prevIndex.parentOf.get(id) ?? ROOT;
  const isAdded = (id: string): boolean => !prevById.has(id) || prevFrameOf(id) !== frameOf(id);
  const added = new Set(next.filter((n) => isAdded(n.id)).map((n) => n.id));
  const placed = new Set<string>();

  // Removed nodes, in the frame they leave (when that frame is still drawn).
  const ghosts = new Map<string, DiagramNode[]>();
  for (const p of prev) {
    const f = prevFrameOf(p.id);
    if (byId.has(p.id) && frameOf(p.id) === f) continue;
    if (f !== ROOT && (!byId.has(f) || added.has(f))) continue;
    const list = ghosts.get(f);
    if (list) list.push(p);
    else ghosts.set(f, [p]);
  }

  // An added group that takes in a node of its own frame takes its place.
  const absorbed = new Map<string, DiagramNode>(); // group id → the node it grew from
  for (const g of index.groupIds) {
    if (!added.has(g)) continue;
    const f = frameOf(g);
    const from = (index.childrenOf.get(g) ?? []).map((m) => prevById.get(m)).find((p) => p && prevFrameOf(p.id) === f);
    if (!from) continue;
    absorbed.set(g, from);
    const list = ghosts.get(f);
    if (list) ghosts.set(f, list.filter((p) => p.id !== from.id));
  }
  // The reverse: a removed group that gives one of its members back to its own
  // frame (an aggregate boundary dissolving into its card) gives it its place.
  for (const [f, list] of [...ghosts]) {
    for (const g of [...list]) {
      if (!prevIndex.childrenOf.has(g.id) || byId.has(g.id)) continue;
      const back = (prevIndex.childrenOf.get(g.id) ?? []).find((m) => byId.has(m) && frameOf(m) === f && added.has(m));
      if (!back || absorbed.has(back)) continue;
      absorbed.set(back, g);
      ghosts.set(f, ghosts.get(f)!.filter((p) => p.id !== g.id));
    }
  }

  const out = new Map(byId);
  const pos = (id: string): XY | undefined => out.get(id)?.position;
  const setPos = (id: string, p: XY) => { out.set(id, { ...out.get(id)!, position: p }); };

  // 1. Added groups: their inside, by the auto layout. A group drawn open is
  //    laid out at the current levels; one not drawn is given its fully open
  //    form (it has no recorded interior, so it is laid out again when opened).
  const addedGroups = index.groupIds.filter((g) => added.has(g));
  if (addedGroups.length > 0) {
    const display = displayStateOf(next, levels);
    const unplaced = next.map((n) => (added.has(n.id) ? ({ ...n, position: undefined } as unknown as DiagramNode) : n));
    const drawn = new Set(addedGroups.filter((g) => display.get(g) === 'full'));
    const runs: [Set<string>, DiagramNode[]][] = [];
    if (drawn.size > 0) runs.push([drawn, projectNodes(unplaced, levels)]);
    if (drawn.size < addedGroups.length) runs.push([new Set(addedGroups.filter((g) => !drawn.has(g))), unplaced]);
    for (const [inside, nodes] of runs) {
      const laid = layoutDiagram({ ...diagram, nodes }, hint, measure, { writeLeafSizes: false }).diagram.nodes;
      const laidById = new Map(laid.map((n) => [n.id, n]));
      for (const n of next) {
        const l = laidById.get(n.id);
        if (!l) continue;
        const f = frameOf(n.id);
        if (f !== ROOT && inside.has(f) && l.position) { setPos(n.id, l.position); placed.add(n.id); }
        if (inside.has(n.id) && typeof l.width === 'number' && typeof l.height === 'number') {
          out.set(n.id, withSize(out.get(n.id)!, l.width, l.height));
        }
      }
    }
  }

  const depthOf = (id: string): number => {
    let d = 0;
    let cur = index.parentOf.get(id);
    while (cur && d < 64) {
      d += 1;
      cur = index.parentOf.get(cur);
    }
    return d;
  };
  const frames = [...index.groupIds.filter((g) => !added.has(g)).sort((a, b) => depthOf(b) - depthOf(a)), ROOT];
  const topLevel = next.filter((n) => !n.parentId || !byId.has(n.parentId)).map((n) => n.id);

  for (const frame of frames) {
    const members = frame === ROOT ? topLevel : (index.childrenOf.get(frame) ?? []);
    const frameNode = frame === ROOT ? undefined : out.get(frame);
    const frameHint: LayoutHint = frame === ROOT ? hint : groupHintOf(hint, byId.get(frame));
    const rankdir = frameHint.rankdir ?? 'LR';
    const horizontal = rankdir === 'LR' || rankdir === 'RL';
    const nodesep = frameHint.nodesep ?? 26;
    const ranksep = frameHint.ranksep ?? 80;
    const clear = Math.min(nodesep, ranksep);
    const origin: XY = frame === ROOT ? { x: 0, y: 0 } : { x: frameHint.groupPadding ?? 16, y: groupHeaderOf(hint, byId.get(frame)) };
    const gone = ghosts.get(frame) ?? [];
    const after = (id: string): Box => openForm(out.get(id)!, frameNode, levels, index.childrenOf.has(id));
    const fresh = members.filter((m) => added.has(m));
    const resized = members.filter((m) => {
      if (added.has(m)) return false;
      const p = prevById.get(m)!;
      return differs(openForm(p, prevById.get(frame), levels, prevIndex.childrenOf.has(m)), after(m));
    });
    if (fresh.length === 0 && resized.length === 0 && gone.length === 0) continue;

    // 2. Place the added members of this frame.
    const boxes = new Map<string, { x: number; y: number; width: number; height: number }>();
    for (const m of members) {
      const p = pos(m);
      if (!added.has(m) && p) boxes.set(m, { ...p, ...after(m) });
    }
    for (const g of gone) boxes.set(`\u0000${g.id}`, { ...g.position, ...openForm(g, prevById.get(frame), levels, prevIndex.childrenOf.has(g.id)) });
    const memberSet = new Set(members);
    const liftIn = (id: string): string | undefined => {
      let cur: string | undefined = id;
      for (let guard = 0; cur !== undefined && guard < 64; guard++) {
        if (memberSet.has(cur)) return cur;
        cur = index.parentOf.get(cur);
      }
      return undefined;
    };
    const links: [string, string][] = [];
    for (const e of diagram.edges) {
      if (isOverlayEdge(e)) continue;
      const s = liftIn(e.source);
      const t = liftIn(e.target);
      if (s && t && s !== t) links.push([s, t]);
    }
    const overlaps = (a: { x: number; y: number; width: number; height: number }) => {
      const m = clear / 2;
      for (const b of boxes.values()) {
        if (a.x < b.x + b.width + m && b.x < a.x + a.width + m && a.y < b.y + b.height + m && b.y < a.y + a.height + m) return b;
      }
      return undefined;
    };
    const placeAt = (id: string, spot: XY) => {
      const size = after(id);
      let at = { x: frame === ROOT ? spot.x : Math.max(spot.x, origin.x), y: frame === ROOT ? spot.y : Math.max(spot.y, origin.y) };
      for (let i = 0; i <= boxes.size; i++) {
        const hit = overlaps({ ...at, ...size });
        if (!hit) break;
        at = horizontal ? { x: at.x, y: hit.y + hit.height + nodesep } : { x: hit.x + hit.width + nodesep, y: at.y };
      }
      setPos(id, at);
      boxes.set(id, { ...at, ...size });
      placed.add(id);
    };
    const spotFor = (id: string): XY | undefined => {
      const from = absorbed.get(id);
      if (from) return { ...from.position };
      const size = after(id);
      const near = links.flatMap(([s, t]) => (t === id && boxes.has(s) ? [{ anchor: s, into: true }] : s === id && boxes.has(t) ? [{ anchor: t, into: false }] : []));
      if (near.length === 0) return undefined;
      const { anchor, into } = near[0];
      const a = boxes.get(anchor)!;
      const likeIt = links
        .filter(([s, t]) => (into ? s === anchor && t !== id && boxes.has(t) : t === anchor && s !== id && boxes.has(s)))
        .map(([s, t]) => boxes.get(into ? t : s)!);
      if (likeIt.length > 0) {
        if (horizontal) {
          const last = likeIt.reduce((b, c) => (c.y + c.height > b.y + b.height ? c : b));
          return { x: last.x, y: last.y + last.height + nodesep };
        }
        const last = likeIt.reduce((b, c) => (c.x + c.width > b.x + b.width ? c : b));
        return { x: last.x + last.width + nodesep, y: last.y };
      }
      const forward = (rankdir === 'LR' || rankdir === 'TB') === into;
      if (horizontal) return { x: forward ? a.x + a.width + ranksep : a.x - ranksep - size.width, y: a.y };
      return { x: a.x, y: forward ? a.y + a.height + ranksep : a.y - ranksep - size.height };
    };
    let waiting = [...fresh];
    for (let round = 0; waiting.length > 0 && round <= fresh.length; round++) {
      const later: string[] = [];
      for (const m of waiting) {
        const spot = spotFor(m);
        if (spot && absorbed.has(m)) { setPos(m, spot); boxes.set(m, { ...spot, ...after(m) }); placed.add(m); }
        else if (spot) placeAt(m, spot);
        else later.push(m);
      }
      if (later.length === waiting.length) break;
      waiting = later;
    }
    for (const m of waiting) {
      // after the frame's content
      let maxX = -Infinity, maxY = -Infinity, minX = Infinity, minY = Infinity;
      for (const b of boxes.values()) {
        maxX = Math.max(maxX, b.x + b.width); maxY = Math.max(maxY, b.y + b.height);
        minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
      }
      if (boxes.size === 0) placeAt(m, origin);
      else placeAt(m, horizontal ? { x: maxX + nodesep, y: minY } : { x: minX, y: maxY + nodesep });
    }

    // 3. Margins: changed, added and removed boxes, then the frame's size.
    type Item = { id: string; at: XY; before: Box; after: Box };
    const items: Item[] = [];
    for (const m of members) {
      const at = pos(m)!;
      if (added.has(m)) {
        const from = absorbed.get(m);
        items.push({ id: m, at, before: from ? openForm(from, prevById.get(frame), levels, prevIndex.childrenOf.has(from.id)) : NOTHING, after: after(m) });
      } else {
        const p = prevById.get(m)!;
        items.push({ id: m, at, before: openForm(p, prevById.get(frame), levels, prevIndex.childrenOf.has(m)), after: after(m) });
      }
    }
    for (const g of gone) items.push({ id: `\u0000${g.id}`, at: g.position, before: openForm(g, prevById.get(frame), levels, prevIndex.childrenOf.has(g.id)), after: NOTHING });
    const byItem = new Map(items.map((i) => [i.id, i]));
    const ids = items.map((i) => i.id);
    const wB = (m: string) => byItem.get(m)!.before.width;
    const wA = (m: string) => byItem.get(m)!.after.width;
    const hB = (m: string) => byItem.get(m)!.before.height;
    const hA = (m: string) => byItem.get(m)!.after.height;
    const x0 = (m: string) => byItem.get(m)!.at.x;
    const y0 = (m: string) => byItem.get(m)!.at.y;
    const ys = keepGaps(ids, y0, hB, hA, (a, b) =>
      meet(x0(a), x0(a) + Math.max(wB(a), wA(a)), x0(b), x0(b) + Math.max(wB(b), wA(b))),
    clear);
    const xs = keepGaps(ids, x0, wB, wA, (a, b) =>
      meet(y0(a), y0(a) + hB(a), y0(b), y0(b) + hB(b)) ||
      meet(ys.get(a)!, ys.get(a)! + hA(a), ys.get(b)!, ys.get(b)! + hA(b)),
    clear);
    let wBefore = 0, hBefore = 0, wAfter = 0, hAfter = 0;
    for (const i of items) {
      if (i.before.width > 0 || i.before.height > 0) {
        wBefore = Math.max(wBefore, i.at.x + i.before.width);
        hBefore = Math.max(hBefore, i.at.y + i.before.height);
      }
      if (i.after.width > 0 || i.after.height > 0) {
        wAfter = Math.max(wAfter, xs.get(i.id)! + i.after.width);
        hAfter = Math.max(hAfter, ys.get(i.id)! + i.after.height);
      }
    }
    for (const m of members) {
      const q = { x: xs.get(m)!, y: ys.get(m)! };
      const p = pos(m)!;
      if (Math.abs(p.x - q.x) > 0.5 || Math.abs(p.y - q.y) > 0.5) setPos(m, q);
    }
    if (frame !== ROOT && frameNode) {
      const f = out.get(frame)!;
      const size = effectiveSize(f);
      const width = Math.max(size.width + wAfter - wBefore, foldedSize(f).width);
      const height = Math.max(size.height + hAfter - hBefore, foldedSize(f).height);
      if (differs(size, { width, height })) out.set(frame, withSize(f, width, height));
    }
  }

  const nodes = next.map((n) => {
    const o = out.get(n.id)!;
    return o.position ? o : { ...o, position: { x: 0, y: 0 } };
  });
  return { nodes, placed };
}

/** Keys of the user's layout edits (see `DiagramRenderer` persistence). */
export function layoutDeltaKeys(storagePrefix: string): string[] {
  return ['node-positions', 'node-sizes', 'edge-points', 'edge-connections'].map((k) => `${storagePrefix}-${k}`);
}

export function hasSavedPositions(store: ViewStore, storagePrefix: string): boolean {
  return Object.keys(readRecord(store, `${storagePrefix}-node-positions`)).length > 0;
}

/**
 * Freeze an auto-laid-out diagram once the user edits it by hand: persist the
 * position of every node and the size of every group, so a reload reproduces
 * exactly what was on screen (the measured layout is not otherwise stored).
 * A frozen re-flow moves and resizes boxes itself: it passes `overwriteSizes`
 * so the stored group sizes follow. After an update, `prune` drops what is
 * stored for nodes the diagram no longer has.
 */
export function persistLayout(
  store: ViewStore,
  storagePrefix: string,
  nodes: DiagramNode[],
  overwriteSizes = false,
  prune = false,
): void {
  const posKey = `${storagePrefix}-node-positions`;
  const sizeKey = `${storagePrefix}-node-sizes`;
  const present = new Set(nodes.map((n) => n.id));
  const keep = <T>(r: Record<string, T>): Record<string, T> =>
    prune ? Object.fromEntries(Object.entries(r).filter(([id]) => present.has(id))) : r;
  const positions = keep(readRecord<{ x: number; y: number }>(store, posKey));
  const sizes = keep(readRecord<{ width: number; height: number }>(store, sizeKey));
  const { childrenOf } = collectGroups(nodes);
  for (const n of nodes) {
    if (!n.position) continue;
    positions[n.id] = { x: n.position.x, y: n.position.y };
    if (childrenOf.has(n.id) && typeof n.width === 'number' && typeof n.height === 'number' && (overwriteSizes || !sizes[n.id])) {
      sizes[n.id] = { width: n.width, height: n.height };
    }
  }
  writeRecord(store, posKey, positions);
  writeRecord(store, sizeKey, sizes);
}

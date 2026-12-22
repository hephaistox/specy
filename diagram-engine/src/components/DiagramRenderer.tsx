import { useMemo, useCallback, useEffect, useLayoutEffect, useState, useRef } from 'react';
import type { CSSProperties, Dispatch, MouseEvent as ReactMouseEvent, ReactNode, RefObject, SetStateAction } from 'react';
import {
  addEdge,
  reconnectEdge,
  Background,
  Connection,
  EdgeTypes,
  NodeTypes,
  Panel,
  ReactFlow,
  SelectionMode,
  useNodesInitialized,
  useReactFlowStoreApi,
  useReactFlow,
} from '@xyflow/react';
import { EdgeChangeset, NodeChangeset } from '@xyflow/react';
import type { FitViewOptions } from '@xyflow/react';
import { percentOf, ratioPadding } from '../utils/fit-padding';
import type { Diagram, DiagramNode, DiagramEdge, GroupLevel } from '../types';
import { groupHeaderOf, needsLayout, type Size } from '../layout';
import {
  hasSavedPositions,
  layoutDeltaKeys,
  persistLayout,
  recordInteriors,
  reflowFrozen,
  reflowUpdate,
  relayoutBase,
  seedLayout,
  type InteriorMap,
} from '../utils/auto-layout';
import specyLogo from '../assets/logo/specy-ai-logo-blue-on-white.svg';
import SelectionMenu from './SelectionMenu';
import { useEngineOptions, useViewStore, type DiagramView, type FocusTarget, type HostRenderer } from './EngineOptionsContext';
import { readRecord, writeRecord, type ViewStore } from '../utils/view-store';
import { EditContext, type EditContextValue, type RelinkDrag } from './EditContext';
import { acceptsCard, editedInstance, isEditAnswer, type EditAnswer, type EditDraft, type EditOp, type EditRequest } from '../editing';
import { GroupContext, type GroupContextValue } from './GroupContext';
import { BaseGraphContext, type BaseGraph } from './BaseGraphContext';
import { HighlightContext, type HighlightContextValue } from './HighlightContext';
import { NodeActionsContext, type NodeActionsContextValue } from './NodeActionsContext';
import { KEEP_CLEAR, RunContext, type RunAct, type RunContextValue, type RunFormState } from './RunContext';
import { isMenuAnswer, isRunAnswer, readRun, toGive, type MenuAnswer, type RunAnswer, type RunDraft, type RunOp, type RunRequest } from '../running';
import { declaredActionsResolver, type NodeActionsResolver } from '../actions';
import { orderParentsFirst } from '../utils/node-order';
import {
  absolutePosition,
  ancestorsOf,
  applyLevelChanges,
  autoEdgeSides,
  clipOutPath,
  collectGroups,
  descendantsOf,
  displayStateOf,
  effectiveLevel,
  effectiveSize,
  groupHeaderRects,
  isGroupLevel,
  isSyntheticEdgeId,
  layerNodes,
  levelsOf,
  projectEdges,
  projectNodes,
  readGroupLevels,
  synthHandles,
  unprojectNode,
  withSize,
  writeGroupLevels,
  type DisplayState,
  type LevelMap,
} from '../utils/group-projection';
import { applyHighlight, type Highlight } from '../utils/highlight';
import './DiagramRenderer.css';

// -- Undo / Redo --------------------------------------------------------------

type Snapshot = { nodes: DiagramNode[]; edges: DiagramEdge[] };

/** An edit request waiting for the host's answer (docs §11). */
type Waiting = {
  nodeId?: string;
  /** The row it is about (its path), or undefined for the whole card. */
  key?: string;
  /** Drawn as pending (a set, a relink, an add, a duplicate, a remove). */
  mark: boolean;
  /** A refused `set` reopens its row's editor on the value sent. */
  reopen: boolean;
  value?: unknown;
  hasValue: boolean;
};

const refusalKey = (nodeId: string, key?: string) => `${nodeId}\u0000${key ?? ''}`;
/** How long the marks of what an update changed last (docs §11). */
const CHANGED_MARK_MS = 1600;
const MAX_HISTORY = 50;

const LEVELS: GroupLevel[] = [1, 2, 3];
const LEVEL_TITLES: Record<GroupLevel, string> = {
  1: 'All groups: name only',
  2: 'All groups: member names',
  3: 'All groups: full members',
};

// -- Styling ----------------------------------------------------------------

// (Edge styling is now owned by each diagram's edge component.)

// -- Zoom handler (Cmd+scroll / trackpad pinch) -----------------------------

// Scoped to this renderer's own wrapper element (never `window` / a global id
// lookup) so several instances can coexist on one page.
const ZoomKeyHandler = ({ wrapperRef }: { wrapperRef: RefObject<HTMLDivElement | null> }) => {
  const { zoomIn, zoomOut } = useReactFlow();
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.metaKey && !e.ctrlKey) return;
      e.preventDefault();
      if (e.deltaY < 0) zoomIn({ duration: 100 });
      else zoomOut({ duration: 100 });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomIn, zoomOut, wrapperRef]);
  return null;
};

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
}

/** `onViewChange` waits this long after the last change of the view (docs §10). */
const VIEW_REPORT_DELAY_MS = 250;

/** Give up hiding an auto-laid-out diagram if React Flow never reports it measured. */
const MEASURE_TIMEOUT_MS = 1500;

/** Ids of the per-instance edge hit clip (`<clipPath>`): unique across every diagram on the page. */
let hitClipSequence = 0;

/** fitView options framing one node (a group is framed with its members). */
function focusFitOptions(nodeId: string, base?: FitViewOptions): FitViewOptions {
  return { ...(base ?? {}), nodes: [{ id: nodeId }], padding: 0.25, maxZoom: 1 };
}

type SavedConnection = { source: string; target: string; sourceHandle: string | null; targetHandle: string | null };

/**
 * Apply the saved deltas (positions, sizes: the view store, localStorage or
 * memory) to freshly laid-out nodes and make every explicitly sized node
 * dimensioned for React Flow.
 */
function restoreNodes(nodes: DiagramNode[], store: ViewStore, storagePrefix: string, applySaved: boolean): DiagramNode[] {
  const savedPositions = applySaved ? readRecord<{ x: number; y: number }>(store, `${storagePrefix}-node-positions`) : {};
  const savedSizes = applySaved ? readRecord<{ width: number; height: number }>(store, `${storagePrefix}-node-sizes`) : {};
  const restored = nodes.map((node) => {
    let result = node;
    const pos = savedPositions[node.id];
    if (pos) {
      result = { ...result, position: pos };
    }
    const size = savedSizes[node.id];
    if (size) {
      result = { ...result, style: { ...result.style, width: size.width, height: size.height } };
    }
    // Mirror explicit width/height from style onto the node itself so
    // React Flow treats it as dimensioned pre-measurement. Without this,
    // nodes start at `visibility: hidden` until ResizeObserver fires,
    // and in some embeds (e.g. Hugo SSR rehydration) that measurement
    // never completes — which keeps edges unrendered because the edge
    // layer skips nodes that aren't marked as dimensioned. The synthetic
    // `handles` array lets edges attach before measurement for the same reason.
    const rawW = result.style?.width;
    const rawH = result.style?.height;
    const w = typeof rawW === 'number' ? rawW : typeof rawW === 'string' ? parseFloat(rawW) : undefined;
    const h = typeof rawH === 'number' ? rawH : typeof rawH === 'string' ? parseFloat(rawH) : undefined;
    if (typeof w === 'number' && !Number.isNaN(w) && typeof h === 'number' && !Number.isNaN(h)) {
      result = { ...result, width: w, height: h, handles: synthHandles(w, h) };
    }
    return result;
  });
  // React Flow needs a group before its members on every update.
  return orderParentsFirst(restored, (n) => n.parentId);
}

/** The file's edges with the saved reconnections and control points applied. */
function restoreEdges(edges: DiagramEdge[], store: ViewStore, storagePrefix: string): DiagramEdge[] {
  const savedConns = readRecord<SavedConnection>(store, `${storagePrefix}-edge-connections`);
  const savedPoints = readRecord<unknown[]>(store, `${storagePrefix}-edge-points`);
  return edges.map((edge) => {
    let result = edge;
    const conn = savedConns[edge.id];
    if (conn) {
      result = { ...result, source: conn.source, target: conn.target, sourceHandle: conn.sourceHandle, targetHandle: conn.targetHandle };
    }
    const pts = savedPoints[edge.id];
    if (pts) {
      result = { ...result, data: { ...result.data, points: pts } };
    }
    return result;
  });
}

const hasExplicitSize = (n: DiagramNode): boolean =>
  typeof n.width === 'number' && typeof n.height === 'number';

/**
 * `handle.update` (docs §10): the new file's nodes (`fresh`, already restored)
 * matched by id with what is drawn (`prev`). A node that keeps its id keeps its
 * selection; with `keepPlacement` (auto-laid-out diagrams) it also keeps its
 * position and, for a group, its size — unless its parent changed, in which
 * case it is placed again like an added node (no position).
 */
function reconcileNodes(prev: DiagramNode[], fresh: DiagramNode[], keepPlacement: boolean): DiagramNode[] {
  const prevById = new Map(prev.map((n) => [n.id, n]));
  const { childrenOf } = collectGroups(fresh);
  // Every node keeps a measured size: React Flow adopts a new node object
  // without `measured` as unmeasured, and a card whose DOM size does not
  // change is never measured again — fitView then frames nothing and
  // useNodesInitialized stays false (no more pristine re-layout).
  const sized = (n: DiagramNode, p?: DiagramNode): DiagramNode =>
    hasExplicitSize(n) ? { ...n, measured: { width: n.width as number, height: n.height as number } } : p?.measured ? { ...n, measured: p.measured } : n;
  return fresh.map((n) => {
    const p = prevById.get(n.id);
    if (!p) return keepPlacement ? ({ ...sized(n), position: undefined } as unknown as DiagramNode) : sized(n);
    let out: DiagramNode = sized(p.selected ? { ...n, selected: true } : n, p);
    if (!keepPlacement) return out;
    if ((p.parentId ?? '') !== (n.parentId ?? '')) return { ...out, position: undefined } as unknown as DiagramNode;
    out = { ...out, position: p.position };
    if (childrenOf.has(n.id)) {
      const { width, height } = effectiveSize(p);
      out = { ...withSize(out, width, height), measured: p.measured ?? { width, height } };
    }
    return out;
  });
}

/**
 * What the reader acted on, for an update to keep where it was on the screen
 * (docs §10): the first of the changed nodes drawn before and after, else a
 * selected node drawn before and after; with its top-left corner, in flow
 * coordinates, before and after.
 */
function updateAnchor(prev: DiagramNode[], next: DiagramNode[], changed: string[], levels: LevelMap) {
  const prevById = new Map(prev.map((n) => [n.id, n]));
  const nextById = new Map(next.map((n) => [n.id, n]));
  const shownBefore = displayStateOf(prev, levels);
  const shownAfter = displayStateOf(next, levels);
  // A node folded away stands for itself through the box that holds it, on both sides.
  const box = (id: string, byId: Map<string, DiagramNode>, shown: ReturnType<typeof displayStateOf>) => {
    let n = byId.get(id);
    for (let guard = 0; n && shown.get(n.id) === 'hidden' && guard < 64; guard++) n = n.parentId ? byId.get(n.parentId) : undefined;
    return n && shown.get(n.id) !== 'hidden' ? n.id : undefined;
  };
  const drawn = (id: string) => {
    const b = box(id, prevById, shownBefore);
    return b !== undefined && b === box(id, nextById, shownAfter) ? b : undefined;
  };
  let id: string | undefined;
  for (const c of changed) if ((id = drawn(c))) break;
  id ??= prev.find((n) => n.selected && drawn(n.id) === n.id)?.id;
  if (!id) return null;
  return { id, before: absolutePosition(prevById.get(id)!, prevById), after: absolutePosition(nextById.get(id)!, nextById) };
}

/**
 * Stepping through a timeline (docs §12), the viewport is a function of the
 * step, not of the path that led to it: each step puts its card where that
 * card was when the reader last set the view (the reference), so that
 * forward then back, a jump or a long scrub never lets the drawing drift.
 */
type Viewport = { x: number; y: number; zoom: number };
type TimelineReference = {
  /** Where every drawn node was (flow coordinates) when the reference was taken. */
  positions: Map<string, { x: number; y: number }>;
  /** The viewport then. */
  origin: Viewport;
  /** The viewport and the arrangement the last step left: anything else since means the reader (or a fold, a fit) moved something — a new reference. */
  last: Viewport;
  lastKey: string;
};

function drawnPositions(nodes: DiagramNode[], levels: LevelMap): Map<string, { x: number; y: number }> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const shown = displayStateOf(nodes, levels);
  const out = new Map<string, { x: number; y: number }>();
  for (const n of nodes) if (shown.get(n.id) !== 'hidden' && n.position) out.set(n.id, absolutePosition(n, byId));
  return out;
}

const sameViewport = (a: Viewport, b: Viewport) => Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.zoom - b.zoom) < 1e-6;

/**
 * The node a step keeps in place: the first of `wanted` — or the nearest box
 * holding it — that is drawn now and was drawn at the reference, itself or
 * the node that stood for it then (`formerIdOf`: a card that was its ghost
 * before it was created takes the ghost's place); else the first such node of
 * the diagram.
 */
function timelineAnchor(next: DiagramNode[], levels: LevelMap, ref: TimelineReference, wanted: string[], formerIdOf?: (_id: string) => string | undefined) {
  const byId = new Map(next.map((n) => [n.id, n]));
  const shown = displayStateOf(next, levels);
  const thenOf = (id: string) => ref.positions.get(id) ?? (formerIdOf ? ref.positions.get(formerIdOf(id) ?? '') : undefined);
  const usable = (n: DiagramNode | undefined) => !!n && shown.get(n.id) !== 'hidden' && !!thenOf(n.id);
  const lift = (id: string) => {
    let n = byId.get(id);
    for (let guard = 0; n && !usable(n) && guard < 64; guard++) n = n.parentId ? byId.get(n.parentId) : undefined;
    return usable(n) ? n : undefined;
  };
  let n: DiagramNode | undefined;
  for (const id of wanted) if ((n = lift(id))) break;
  n ??= next.find(usable);
  return n ? { id: n.id, at: absolutePosition(n, byId), then: thenOf(n.id)! } : null;
}

/** The request an act makes: an operation invoked (on a card, a creating one) or an event injected. */
const draftOf = (a: RunAct, args: Record<string, unknown>, fork: { at: number; after: number } | undefined): RunDraft =>
  a.kind === 'inject'
    ? { op: 'inject', event: a.event ?? '', ...(a.context ? { context: a.context } : {}), arguments: args, ...(fork ? { fork } : {}) }
    : { op: 'invoke', node: a.node ?? '', operation: a.operation ?? '', ...(a.create ? { create: true } : {}), arguments: args, ...(fork ? { fork } : {}) };

/**
 * Two versions that differ only in `diagram.run` (the host counted what is due after drawing the step,
 * docs §13): the same diagram for whatever the reader has open.
 */
function onlyRunChanged(a: Diagram, b: Diagram): boolean {
  if (!a.run && !b.run) return false;
  if (a.nodes.length !== b.nodes.length || a.edges.length !== b.edges.length) return false;
  // the same file again is an update like any other (it settles what waits on it)
  if (JSON.stringify(a.run) === JSON.stringify(b.run)) return false;
  const rest = (d: Diagram) => JSON.stringify({ ...d, run: undefined });
  return rest(a) === rest(b);
}

/** Room kept above the kept card for the step's callout (docs §12), and around what a step shows. */
const CALLOUT_BAND = 84;
/** The least room kept for the callout on screen, however far the view is zoomed out. */
const MIN_BAND = 24;
const SHOW_MARGIN = 24;
/** What must be seen of a card: its head and first rows (a card's own height never moves the view). */
const CARD_HEAD = 96;
/** A panel over the canvas (run controls, levels, legend…), in the canvas's pixels; `top`: pinned to its top. */
/** A panel over the canvas; `clear`: one no card's `⋯` may lie under (class KEEP_CLEAR, the run controls). */
type PanelBox = { x: number; y: number; w: number; h: number; top: boolean; clear: boolean };
const PANEL_GAP = 8;

/** A card's `⋯` (its menu, over its top-left corner), in the diagram's units: never under a panel (docs §13). */
const MENU_CORNER = 28;

/**
 * The viewport moved down (or up) just enough for the `⋯` of each card named
 * to lie under no panel over the canvas — the run controls over the canvas's
 * top, the legend at its bottom. Only vertically: the panels span across.
 */
function clearOfPanels(vp: Viewport, nodes: DiagramNode[], levels: LevelMap, ids: Iterable<string>, all: PanelBox[], height: number): Viewport {
  const panels = all.filter((p) => p.clear);
  if (!panels.length) return vp;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const shown = displayStateOf(nodes, levels);
  let down = 0;
  let up = 0;
  for (const id of ids) {
    const n = byId.get(id);
    if (!n || shown.get(id) === 'hidden') continue;
    const p = absolutePosition(n, byId);
    const box = { x: p.x * vp.zoom + vp.x, y: p.y * vp.zoom + vp.y, w: MENU_CORNER, h: MENU_CORNER };
    for (const pb of panels) {
      if (box.x >= pb.x + pb.w || box.x + box.w <= pb.x || box.y >= pb.y + pb.h || box.y + box.h <= pb.y) continue;
      if (pb.top) down = Math.max(down, pb.y + pb.h + PANEL_GAP - box.y);
      else up = Math.max(up, box.y + box.h - (pb.y - PANEL_GAP));
    }
  }
  const dy = down > 0 ? down : -up;
  if (!dy) return vp;
  // never push it out of the canvas the other way
  return Math.abs(dy) < height ? { ...vp, y: vp.y + dy } : vp;
}

/** The callout's widest (StepCallout): of a wide box, only its left part needs to be seen with it. */
const CALLOUT_WIDTH = 420;

/**
 * The viewport moved just enough for what the step shows to be on the screen:
 * the head of the card the callout is on (`shown[0]`) with room for the
 * callout above it, then the head of every other card the step names (or of
 * the box holding it), in order, as many as fit with it. Only heads count, so
 * a card a step makes taller or shorter does not move the view. A function of
 * the target and the step alone.
 */
function intoView(
  target: Viewport,
  next: DiagramNode[],
  levels: LevelMap,
  shown: string[],
  pane: { width: number; height: number },
  panels: PanelBox[] = [],
  /** The callout's height with its gap, in the diagram's units (it zooms with the diagram); default a fixed band. */
  band?: number,
): Viewport {
  const { width: W, height: H } = pane;
  if (!W || !H) return target;
  const byId = new Map(next.map((n) => [n.id, n]));
  const display = displayStateOf(next, levels);
  const drawnBox = (id: string) => {
    let n = byId.get(id);
    for (let guard = 0; n && display.get(n.id) === 'hidden' && guard < 64; guard++) n = n.parentId ? byId.get(n.parentId) : undefined;
    if (!n || display.get(n.id) === 'hidden') return null;
    const p = absolutePosition(n, byId);
    const s = effectiveSize(n);
    const z = target.zoom;
    return { x: p.x * z + target.x, y: p.y * z + target.y, w: s.width * z, h: Math.min(s.height, CARD_HEAD) * z };
  };
  type Box = { x: number; y: number; w: number; h: number };
  const union = (a: Box, b: Box): Box => {
    const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
    return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
  };
  const room = { w: W - 2 * SHOW_MARGIN, h: H - 2 * SHOW_MARGIN };
  const fits = (b: Box) => b.w <= room.w && b.h <= room.h;
  const k = shown.length ? drawnBox(shown[0]) : null;
  // The callout sits above its box, at its left — or, on a box holding the next card named (a
  // refresh's group and its first card), above that card's column (StepCallout's rule).
  const cw = CALLOUT_WIDTH * target.zoom;
  const inner = k && shown.length > 1 ? drawnBox(shown[1]) : null;
  const cx = k && inner && inner.x >= k.x && inner.x < k.x + k.w ? Math.max(k.x, Math.min(inner.x, k.x + k.w - Math.min(cw, k.w))) : k?.x ?? 0;
  const room0 = band === undefined ? CALLOUT_BAND : Math.max(MIN_BAND, band * target.zoom);
  let u: Box | null = k ? { x: cx, y: k.y - room0, w: Math.min(k.w - (cx - k.x), cw), h: k.h + room0 } : null;
  for (const id of shown.slice(k ? 1 : 0)) {
    const b = drawnBox(id);
    if (!b) continue;
    const grown = u ? union(u, b) : b;
    if (!u || fits(grown)) u = grown;
  }
  if (!u) return target;
  // Across, within the margins; then down, below the panels over the canvas's top (the run controls,
  // the levels) and above those at its bottom (the legend) that lie across what is shown.
  const shift = (lo: number, size: number, start: number, end: number) =>
    size > end - start || lo < start ? start - lo : lo + size > end ? end - (lo + size) : 0;
  const dx = shift(u.x, u.w, SHOW_MARGIN, W - SHOW_MARGIN);
  const across = (p: PanelBox) => p.x < u.x + dx + u.w && p.x + p.w > u.x + dx;
  let top = SHOW_MARGIN;
  let bottom = H - SHOW_MARGIN;
  for (const p of panels) {
    if (!across(p)) continue;
    if (p.top) top = Math.max(top, p.y + p.h + PANEL_GAP);
    else bottom = Math.min(bottom, p.y - PANEL_GAP);
  }
  // panels leaving no room: the margins alone
  if (bottom - top < Math.min(u.h, room.h)) {
    top = SHOW_MARGIN;
    bottom = H - SHOW_MARGIN;
  }
  return { x: target.x + dx, y: target.y + shift(u.y, u.h, top, bottom), zoom: target.zoom };
}

/**
 * A placed diagram stepping through versions (docs §12): the arrangement each
 * version was left in, by its shape, so that coming back to a version gives
 * back the picture it had. The shape is what the placement depends on — the
 * nodes, their parents, the leaves' own sizes, the fold levels; null when a
 * leaf has no size of its own (it is known only once measured).
 */
type Arrangement = Map<string, { position: { x: number; y: number }; width?: number; height?: number }>;
const MAX_ARRANGEMENTS = 64;

function shapeKey(nodes: DiagramNode[], levels: LevelMap): string | null {
  const { childrenOf } = collectGroups(nodes);
  const parts: string[] = [];
  for (const n of nodes) {
    if (childrenOf.has(n.id)) parts.push(`${n.id}<${n.parentId ?? ''}`);
    else if (hasExplicitSize(n)) parts.push(`${n.id}<${n.parentId ?? ''}:${n.width}x${n.height}`);
    else return null;
  }
  return `${parts.join('\n')}\n${JSON.stringify(levels)}`;
}

/** Where every node is, and every group's size: equal keys, the same picture. */
const arrangementKey = (nodes: DiagramNode[]): string =>
  nodes.map((n) => { const s = effectiveSize(n); return `${n.id}@${n.position?.x},${n.position?.y}:${s.width}x${s.height}`; }).join('\n');

function arrangementOf(nodes: DiagramNode[]): Arrangement {
  const { childrenOf } = collectGroups(nodes);
  return new Map(nodes.map((n) => [n.id, childrenOf.has(n.id) ? { position: n.position, ...effectiveSize(n) } : { position: n.position }]));
}

function arrange(nodes: DiagramNode[], known: Arrangement): DiagramNode[] {
  return nodes.map((n) => {
    const k = known.get(n.id);
    if (!k) return n;
    const placed = { ...n, position: k.position };
    return k.width !== undefined && k.height !== undefined
      ? { ...withSize(placed, k.width, k.height), measured: { width: k.width, height: k.height } }
      : placed;
  });
}

/**
 * The new file's edges matched by id with what is drawn: an edge keeps its
 * selection and, when the host did not change its ends, the reader's
 * reconnection and control points.
 */
function reconcileEdges(prev: DiagramEdge[], before: DiagramEdge[], fresh: DiagramEdge[]): DiagramEdge[] {
  const prevById = new Map(prev.map((e) => [e.id, e]));
  const beforeById = new Map(before.map((e) => [e.id, e]));
  return fresh.map((e) => {
    const p = prevById.get(e.id);
    if (!p) return e;
    const b = beforeById.get(e.id);
    const sameEnds = !!b && b.source === e.source && b.target === e.target
      && (b.sourceHandle ?? null) === (e.sourceHandle ?? null) && (b.targetHandle ?? null) === (e.targetHandle ?? null);
    let out: DiagramEdge = p.selected ? { ...e, selected: true } : e;
    if (sameEnds) {
      out = { ...out, source: p.source, target: p.target, sourceHandle: p.sourceHandle, targetHandle: p.targetHandle };
      if (Array.isArray(p.data?.points)) out = { ...out, data: { ...out.data, points: p.data.points } };
    }
    return out;
  });
}

/**
 * The first state of an auto-laid-out or hand-placed diagram: seeded, then
 * the stored positions and sizes applied. A placed diagram whose store does
 * not name every node (a stored view older than the diagram) places the
 * others as `handle.update` places added nodes.
 */
function initialState(diagram: Diagram, store: ViewStore, storagePrefix: string) {
  const autoLayout = !!diagram.layout && needsLayout(diagram);
  const levels = readGroupLevels(store, storagePrefix);
  const seeded = autoLayout ? seedLayout(diagram, levels) : diagram.nodes;
  let nodes = restoreNodes(seeded, store, storagePrefix, true);
  const placed = autoLayout && hasSavedPositions(store, storagePrefix);
  if (placed) {
    const saved = readRecord(store, `${storagePrefix}-node-positions`);
    const unnamed = new Set(nodes.filter((n) => !saved[n.id]).map((n) => n.id));
    if (unnamed.size > 0 && unnamed.size < nodes.length) {
      const prev = nodes.filter((n) => !unnamed.has(n.id));
      const next = nodes.map((n) => (unnamed.has(n.id) ? ({ ...n, position: undefined } as unknown as DiagramNode) : n));
      nodes = reflowUpdate(prev, next, diagram, levels).nodes;
    }
  }
  return { nodes, edges: restoreEdges(diagram.edges, store, storagePrefix), levels, pristine: autoLayout && !placed };
}

// -- DiagramRenderer --------------------------------------------------------

type DiagramRendererProps = {
  diagram: Diagram;
  /**
   * Id of the host container. Kept for renderers that need to reach their own
   * container (e.g. `autoHeight`); never used to locate this instance's DOM —
   * the renderer uses its own wrapper ref for that.
   */
  containerId?: string;
  /** Explicit override; when omitted, derived from `EngineOptions.wheel`. */
  panOnScroll?: boolean;
  nodeTypes: NodeTypes;
  edgeTypes: EdgeTypes;
  storagePrefix?: string;
  /** Explicit override of `EngineOptions.selectable` (whose default is `interactive`). */
  elementsSelectable?: boolean;
  fitView?: boolean;
  /** Passed to React Flow's fitView; default `{ padding: 0.3 }`. */
  fitViewOptions?: FitViewOptions;
  /** React Flow zoom bounds; defaults 0.1 / 2 (React Flow's own 0.5 floor clips large diagrams). */
  minZoom?: number;
  maxZoom?: number;
  /**
   * Extra node actions appended after the shared built-ins (highlight,
   * isolate, group level). Defaults to the node's declared `data.actions`.
   */
  resolveActions?: NodeActionsResolver;
  /**
   * Local graph edits (default true): connect, reconnect and delete edges
   * and nodes. A renderer whose nodes are data (`domain-instance`) passes
   * false: the reader arranges, and with `edit` asks the host (docs §11).
   */
  graphEdits?: boolean;
  /**
   * With editing on, what the Delete key removes for a selected node (docs
   * §11): its instance, or an element of its owner's collection; undefined
   * leaves the node alone.
   */
  editTargetOf?: (_node: DiagramNode) => { instance: string; path?: string } | undefined;
  /**
   * When an update is a move between two steps of a timeline (docs §12), the
   * nodes it keeps in place, in order (before the ones `opts.changed` names);
   * undefined for any other update (§10). Given the new diagram and the one
   * drawn before.
   */
  anchorOf?: (_diagram: Diagram, _before: Diagram) => { keep: string[]; show: string[]; band?: number } | undefined;
  /** The node that stood for this one at an earlier version (a ghost before its instance was created), docs §12. */
  formerIdOf?: (_id: string) => string | undefined;
  children?: ReactNode;
};

/** Re-fits the viewport when the wrapper is resized after mount — needed when
 *  `autoHeight` grows the container after React Flow's initial fit. */
const RefitOnResize = ({ wrapperRef, enabled, options }: { wrapperRef: RefObject<HTMLDivElement | null>; enabled: boolean; options?: FitViewOptions }) => {
  const { fitView: rfFitView } = useReactFlow();
  useEffect(() => {
    if (!enabled) return;
    const el = wrapperRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let last = `${el.clientWidth}x${el.clientHeight}`;
    const ro = new ResizeObserver(() => {
      const now = `${el.clientWidth}x${el.clientHeight}`;
      if (now === last) return;
      last = now;
      requestAnimationFrame(() => { void rfFitView(ratioPadding(options ?? { padding: 0.1 })); });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [enabled, wrapperRef, rfFitView, options]);
  return null;
};

export default function DiagramRenderer({
  diagram,
  panOnScroll: panOnScrollProp,
  nodeTypes,
  edgeTypes,
  storagePrefix = 'diagram',
  elementsSelectable: elementsSelectableProp,
  fitView = true,
  fitViewOptions,
  minZoom = 0.1,
  maxZoom = 2,
  resolveActions,
  graphEdits = true,
  editTargetOf,
  anchorOf,
  formerIdOf,
  containerId,
  children,
}: DiagramRendererProps) {
  const engineOptions = useEngineOptions();
  const interactive = engineOptions.interactive !== false;
  const wheelPage = engineOptions.wheel === 'page';
  // Explicit renderer props win over the engine-option defaults.
  const panOnScroll = panOnScrollProp ?? !wheelPage;
  const preventScrolling = wheelPage ? false : panOnScroll;
  // Selection is independent of editing: a read-only embed may still select
  // (`selectable: true`) so the host gets `onSelect`; edit gestures stay off
  // and nothing is persisted.
  const elementsSelectable = elementsSelectableProp ?? (engineOptions.selectable ?? interactive);
  const onNavigate = engineOptions.onNavigate;

  const wrapperRef = useRef<HTMLDivElement>(null);

  // Auto layout: a derived diagram ships a `layout` hint and nodes without
  // positions. Renderer Apps that know their node sizes lay out themselves
  // (then every node is positioned and this is off). Otherwise the diagram is
  // seeded here (group-aware, see utils/auto-layout.ts), re-laid-out once
  // React Flow has measured the nodes and again on every fold-level change —
  // while it is *pristine*. The user's first drag / align / resize freezes it:
  // every position is persisted and their placement is kept from then on. A
  // fold-level change still never leaves boxes overlapping: the frozen diagram
  // re-flows just enough (`reflowFrozen`: the inside of the groups whose level
  // changed, and the siblings of every box that changed size).
  const autoLayout = useMemo(() => !!diagram.layout && needsLayout(diagram), [diagram]);
  // Where the reader's edits live: localStorage, or memory (`persist: false`).
  const store = useViewStore();
  // The first diagram only: later versions arrive through `handle.update` and
  // are reconciled with what is drawn (see "Updates" below).
  const [initial] = useState(() => initialState(diagram, store, storagePrefix));
  const [nodes, setNodes] = useState<DiagramNode[]>(initial.nodes);
  const [edges, setEdges] = useState<DiagramEdge[]>(initial.edges);
  // Undo / redo of the reader's edits (positions, sizes, edges); cleared by an update.
  const resizeSnapshotRef = useRef(false);
  const undoStack = useRef<Snapshot[]>([]);
  const redoStack = useRef<Snapshot[]>([]);
  // Latest base arrays for callbacks that must not close over render-time values.
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  useEffect(() => { nodesRef.current = nodes; }, [nodes]);
  useEffect(() => { edgesRef.current = edges; }, [edges]);
  /** Before an arrangement gesture (drag, resize, align): what undo puts back. */
  const takeSnapshot = useCallback(() => {
    undoStack.current = [...undoStack.current.slice(-(MAX_HISTORY - 1)), { nodes: nodesRef.current, edges: edgesRef.current }];
    redoStack.current = [];
  }, []);


  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  // -- Groups: fold levels + projection --
  // The base `nodes`/`edges` above never change when a group folds; what
  // React Flow receives is projected from them (see utils/group-projection.ts).
  const [groupLevels, setGroupLevels] = useState<LevelMap>(initial.levels);
  const levelsDirty = useRef(false);
  useEffect(() => {
    if (interactive && levelsDirty.current) writeGroupLevels(store, storagePrefix, groupLevels);
  }, [groupLevels, interactive, store, storagePrefix]);
  // The latest requested levels, ahead of the render that applies them. Every
  // level change goes through `updateLevels`, so changes made one after
  // another (several controls in one event, a host call) build on each other
  // and land in one state update — one re-layout.
  const levelsRef = useRef(groupLevels);

  // -- Editing state (docs §11; the callbacks are below). Everything a
  // callback reads lives in a ref and the callbacks are stable: a callback
  // re-created now and then would keep old renders alive (see `takeSnapshot`).
  const editing = interactive && engineOptions.edit === true;
  const editingRef = useRef(editing);
  useEffect(() => {
    editingRef.current = editing;
    if (editing) return;
    // Editing turned off (`handle.setEdit(false)`, docs §12): no editor stays
    // open and no request waits.
    waitingRef.current.clear();
    refusalsRef.current.clear();
    setOpenRow(null);
    setRelink(null);
    setEditVersion((v) => v + 1);
  }, [editing]);
  /** Requests waiting for an answer: what they are about, the value sent (for a refusal). */
  const waitingRef = useRef(new Map<string, Waiting>());
  const refusalsRef = useRef(new Map<string, { message: string; value?: unknown }>());
  const changedRef = useRef(new Map<string, true | Set<string>>());
  /** Bumped when the waiting requests, the refusals or the changed marks change: re-renders the cards. */
  const [editVersion, setEditVersion] = useState(0);
  const [changedVersion, setChangedVersion] = useState(0);
  const [openRow, setOpenRow] = useState<{ nodeId: string; key: string } | null>(null);
  const [relink, setRelink] = useState<RelinkDrag | null>(null);
  const updateLevels = useCallback((change: (_prev: LevelMap) => LevelMap): boolean => {
    const prev = levelsRef.current;
    const next = change(prev);
    if (next === prev) return false;
    levelsRef.current = next;
    levelsDirty.current = true;
    setGroupLevels(next);
    return true;
  }, []);

  const groupIndex = useMemo(() => collectGroups(nodes), [nodes]);
  const hasGroups = groupIndex.groupIds.length > 0;
  // How every node is drawn under the current levels (nested groups).
  const displayState = useMemo(() => displayStateOf(nodes, groupLevels), [nodes, groupLevels]);
  const displayStateRef = useRef<Map<string, DisplayState>>(displayState);
  const groupIndexRef = useRef(groupIndex);
  useEffect(() => {
    displayStateRef.current = displayState;
    groupIndexRef.current = groupIndex;
  }, [displayState, groupIndex]);

  // -- Auto layout lifecycle (see the comment on `autoLayout` above) --
  const [pristine, setPristine] = useState(initial.pristine);
  const pristineRef = useRef(pristine);
  const freezePending = useRef(false);
  const [measuring, setMeasuring] = useState(pristine);
  // Leaf sizes React Flow measured while the leaf was drawn in full (a compact
  // or hidden member's measurement would understate its size).
  const fullSizesRef = useRef(new Map<string, Size>());
  const [measureVersion, setMeasureVersion] = useState(0);
  // Re-layouts re-fit the viewport until the user pans or zooms it
  // ("sticky fit"); a fold-level change or an "Auto layout" re-arms it.
  const userMovedRef = useRef(false);
  // A node the host focused (`handle.focus()`): while set, those re-fits
  // frame that node instead of the whole diagram.
  const focusTargetRef = useRef<string | null>(null);
  // The host asked to frame the whole diagram (`handle.fitView()`): a frozen
  // re-flow, which otherwise leaves the viewport alone, fits it again.
  const fitAllRef = useRef(false);
  const { fitView: rfFitView, screenToFlowPosition, getViewport, setViewport } = useReactFlow();
  // Frozen re-flow (utils/auto-layout.ts): the fold levels the base geometry
  // was last arranged for, what each group's stored interior was laid out for,
  // the groups the last re-flow laid out again and, among those, the ones
  // whose members have since been measured for the first time.
  const geometryLevelsRef = useRef<LevelMap>(groupLevels);
  const interiorsRef = useRef<InteriorMap>(new Map());
  const interiorsKnownRef = useRef(false);
  const reflowedRef = useRef<Set<string>>(new Set());
  const remeasuredRef = useRef<Set<string>>(new Set());

  const freezeLayout = useCallback(() => {
    if (!pristineRef.current || !interactive) return;
    pristineRef.current = false;
    freezePending.current = true;
    setPristine(false);
  }, [interactive]);

  useEffect(() => {
    if (!freezePending.current || pristine) return;
    freezePending.current = false;
    persistLayout(store, storagePrefix, nodes);
  }, [nodes, pristine, store, storagePrefix]);

  // Hidden (folded) members would otherwise stay selected and keep feeding
  // the selection menu. Nested groups: every descendant is hidden.
  const deselectMembers = useCallback((groupIds: string[]) => {
    const members = descendantsOf(groupIds, collectGroups(nodesRef.current).childrenOf);
    if (members.size === 0) return;
    setNodes((ns) => {
      let changed = false;
      const out = ns.map((n) => {
        if (!n.selected || !members.has(n.id)) return n;
        changed = true;
        return { ...n, selected: false };
      });
      return changed ? out : ns;
    });
    setEdges((es) => {
      let changed = false;
      const out = es.map((e) => {
        if (!e.selected || !(members.has(e.source) || members.has(e.target))) return e;
        changed = true;
        return { ...e, selected: false };
      });
      return changed ? out : es;
    });
  }, []);

  // A fold change re-arms the sticky fit and forgets a node the host focused
  // or a whole-diagram fit it asked for (the frozen viewport then stays put).
  const startLevelChange = useCallback(() => {
    userMovedRef.current = false;
    focusTargetRef.current = null;
    fitAllRef.current = false;
  }, []);

  // Opening a group (level 2 or 3) opens its enclosing groups fully: inside a
  // folded or level-2 parent it would still be drawn as a folded box.
  const setLevel = useCallback((groupId: string, level: GroupLevel) => {
    startLevelChange();
    updateLevels((prev) => applyLevelChanges(nodesRef.current, prev, [[groupId, level]]));
    if (level === 1) deselectMembers([groupId]);
  }, [deselectMembers, startLevelChange, updateLevels]);

  const setAllLevels = useCallback((level: GroupLevel) => {
    const ids = collectGroups(nodesRef.current).groupIds;
    if (ids.length === 0) return;
    startLevelChange();
    updateLevels((prev) => {
      const next = { ...prev };
      for (const id of ids) next[id] = level;
      return next;
    });
    if (level === 1) deselectMembers(ids);
  }, [deselectMembers, startLevelChange, updateLevels]);

  // `handle.setLevels()`: what each group's control does (the opening of the
  // enclosing groups — unless the call sets their level too —, the
  // deselection, the persistence), as one fold change: one re-layout,
  // pristine or frozen.
  const setLevels = useCallback((request: Record<string, GroupLevel>): boolean => {
    const { childrenOf } = collectGroups(nodesRef.current);
    const entries = Object.entries(request ?? {}).filter(
      (e): e is [string, GroupLevel] => childrenOf.has(e[0]) && isGroupLevel(e[1]),
    );
    if (entries.length === 0) return false;
    startLevelChange();
    updateLevels((prev) => applyLevelChanges(nodesRef.current, prev, entries));
    const folded = entries.filter(([, level]) => level === 1).map(([id]) => id);
    if (folded.length > 0) deselectMembers(folded);
    return true;
  }, [deselectMembers, startLevelChange, updateLevels]);

  const getLevels = useCallback(() => levelsOf(nodesRef.current, levelsRef.current), []);

  // The header band the layout reserves above a group's members (docs §2):
  // GroupNode draws its header that tall, and edges give way over it.
  const layoutHint = diagram.layout;

  const groupContextValue = useMemo<GroupContextValue>(() => ({
    levels: groupLevels,
    groupIds: groupIndex.groupIds,
    isGroup: (id) => groupIndex.childrenOf.has(id),
    getHeaderOf: (id) => {
      const node = nodeById.get(id);
      return layoutHint && node && groupIndex.childrenOf.has(id) ? groupHeaderOf(layoutHint, node) : undefined;
    },
    // A group reports the level it is *drawn* at: a group folded because its
    // parent is at level 2 shows 1.
    getLevelOf: (id) => {
      const node = nodeById.get(id);
      if (!node) return 3;
      if (groupIndex.childrenOf.has(id)) {
        return displayState.get(id) === 'folded' ? 1 : effectiveLevel(node, groupLevels);
      }
      if (node.parentId) return effectiveLevel(nodeById.get(node.parentId), groupLevels);
      return 3;
    },
    getDisplayOf: (id) => displayState.get(id) ?? 'full',
    setLevel,
    setAllLevels,
    interactive,
  }), [groupLevels, groupIndex, nodeById, displayState, setLevel, setAllLevels, interactive, layoutHint]);

  // Fold changes → host (`onLevelsChange` + `specy-diagram:levels`), whoever
  // made them: controls, menus, the panel, `focus()`, `setLevels()`. The
  // initial levels are not reported.
  const onLevelsChange = engineOptions.onLevelsChange;
  const effectiveLevels = useMemo(() => levelsOf(nodes, groupLevels), [nodes, groupLevels]);
  const reportedLevelsRef = useRef<LevelMap | null>(null);
  useEffect(() => {
    const prev = reportedLevelsRef.current;
    reportedLevelsRef.current = effectiveLevels;
    if (!prev) return;
    const changed = Object.keys(effectiveLevels).filter((id) => prev[id] !== effectiveLevels[id]);
    if (changed.length === 0) return;
    onLevelsChange?.({ ...effectiveLevels }, changed);
    wrapperRef.current?.dispatchEvent(
      new CustomEvent('specy-diagram:levels', { detail: { levels: { ...effectiveLevels }, changed }, bubbles: true }),
    );
  }, [effectiveLevels, onLevelsChange]);

  // Edges are stacked above the group boxes; over a group's header band (the
  // whole box of a folded group) their hit areas are clipped away, so an edge
  // crossing a header never takes the clicks meant for the group's menu, its
  // `1 | 2 | 3` control or its title. One clip per instance (unique id),
  // applied to every edge's interaction path by DiagramRenderer.css.
  const [hitClipId] = useState(() => `specy-edge-hit-${++hitClipSequence}`);
  const hitClipPath = useMemo(
    () => clipOutPath(groupHeaderRects(nodes, groupLevels, (group) => groupHeaderOf(layoutHint, group))),
    [nodes, groupLevels, layoutHint],
  );
  const wrapperStyle = useMemo<CSSProperties>(
    () => ({ outline: 'none', ...(hitClipPath ? { '--specy-edge-hit-clip': `url(#${hitClipId})` } : {}) }) as CSSProperties,
    [hitClipPath, hitClipId],
  );

  // -- Highlight (transient view state from the node action menu) --
  const [highlight, setHighlight] = useState<Highlight>(null);
  const clearHighlight = useCallback(() => setHighlight(null), []);
  const highlightValue = useMemo<HighlightContextValue>(
    () => ({ highlight, setHighlight, clearHighlight }),
    [highlight, clearHighlight],
  );

  const autoSides = diagram.layout?.handles === 'auto';
  const projectedNodes = useMemo(() => projectNodes(nodes, groupLevels), [nodes, groupLevels]);
  const projectedEdges = useMemo(() => {
    const projected = projectEdges(edges, nodes, groupLevels);
    return autoSides ? autoEdgeSides(projected, projectedNodes) : projected;
  }, [edges, nodes, groupLevels, autoSides, projectedNodes]);
  const [layerCache] = useState(() => new WeakMap<DiagramNode, DiagramNode>());
  const layeredNodes = useMemo(() => layerNodes(projectedNodes, layerCache), [projectedNodes, layerCache]);
  const display = useMemo(() => {
    const lit = applyHighlight(layeredNodes, projectedEdges, highlight);
    // A reference's end being dragged (docs §11): the cards it accepts light up.
    if (!relink?.targets) return lit;
    const targets = new Set(relink.targets);
    return {
      ...lit,
      nodes: lit.nodes.map((n) =>
        targets.has(n.id)
          ? { ...n, className: `${n.className ?? ''} is-drop-target${relink.over === n.id ? ' is-drop-over' : ''}`.trim() }
          : n,
      ),
    };
  }, [layeredNodes, projectedEdges, highlight, relink]);

  // React Flow takes a node's handles from its synthetic `handles` when it is
  // handed a node object, and measures them in the DOM whenever its
  // ResizeObserver fires — when it first draws the node, and when the node's
  // box changes size (a card a step made taller) — at whatever zoom the view
  // has then: a pixel or two apart, and kept until the next node object. So
  // that the picture depends on what is drawn, not on when each node was last
  // measured (docs §12: forward then back gives the same picture), a node
  // React Flow has just measured is handed back once: its synthetic handles
  // are back. Told apart by the node object React Flow holds: the bounds first
  // seen with a given node object are its synthetic ones.
  const rfStore = useReactFlowStoreApi();
  const adoptedBoundsRef = useRef(new WeakMap<object, unknown>());
  useEffect(
    () =>
      rfStore.nodesStore.subscribe((s) => {
        const adopted = adoptedBoundsRef.current;
        let measured: Set<string> | null = null;
        for (const n of s.nodeLookup.values()) {
          const user = n.internals.userNode as DiagramNode;
          const bounds = n.internals.handleBounds;
          if (!user.handles || !bounds) continue;
          const first = adopted.get(user);
          if (first === undefined) adopted.set(user, bounds);
          else if (first !== bounds) {
            adopted.set(user, bounds); // once per node object
            (measured ??= new Set()).add(n.id);
          }
        }
        if (measured) {
          const ids = measured;
          setNodes((ns) => ns.map((n) => (ids.has(n.id) ? { ...n } : n)));
        }
      }),
    [rfStore],
  );

  // A framing the engine makes at a timeline step (the first fit, a host's
  // focus) leaves the step's callout its room, as a move between steps does
  // (docs §12, `intoView`): a step reached by a link and the same step reached
  // by stepping show the same view. Stable: it reads refs.
  const anchorOfRef = useRef(anchorOf);
  useEffect(() => { anchorOfRef.current = anchorOf; }, [anchorOf]);
  // The panels over the canvas, where a step's card and callout must not go (docs §13).
  const panelBoxes = useCallback((): PanelBox[] => {
    const wrap = wrapperRef.current;
    const flow = wrap?.querySelector('.react-flow');
    if (!wrap || !flow) return [];
    const o = flow.getBoundingClientRect();
    return [...wrap.querySelectorAll<HTMLElement>('.react-flow__panel')]
      .map((p) => ({ r: p.getBoundingClientRect(), top: p.classList.contains('top'), clear: p.classList.contains(KEEP_CLEAR) }))
      .filter(({ r }) => r.width > 0 && r.height > 0)
      .map(({ r, top, clear }) => ({ x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height, top, clear }));
  }, []);
  /**
   * A fit leaving the panels over the canvas's top their room (the run
   * controls, the levels, docs §13): its top padding at least down to the
   * lowest of them, so what it frames is drawn under none of them. A padding
   * the host gave as other than a number stays as it is.
   */
  const roomAtTop = useCallback((base: FitViewOptions): FitViewOptions => {
    const p = base.padding;
    const H = rfStore.viewportStore.getState().height;
    const tops = panelBoxes().filter((b) => b.top && b.clear);
    if (typeof p !== 'number' || !tops.length || !H) return ratioPadding(base);
    const own = Math.floor((H - H / (1 + p)) * 0.5);
    const top = Math.max(own, ...tops.map((b) => Math.ceil(b.y + b.h + PANEL_GAP)));
    return top > own ? { ...base, padding: { top: `${top}px`, right: percentOf(p), bottom: percentOf(p), left: percentOf(p) } } : ratioPadding(base);
  }, [rfStore, panelBoxes]);
  const wholeFitOptions = useCallback(() => roomAtTop(fitViewOptions ?? { padding: 0.3 }), [roomAtTop, fitViewOptions]);
  const focusFit = useCallback((id: string) => roomAtTop(focusFitOptions(id, fitViewOptions)), [roomAtTop, fitViewOptions]);
  /** The cards whose `⋯` no panel may cover: the selected ones, the one the host focused, those a step shows. */
  const menuCardsOf = useCallback((ns: DiagramNode[], show: string[] = []) => {
    const ids = new Set(show);
    for (const n of ns) if (n.selected) ids.add(n.id);
    if (focusTargetRef.current) ids.add(focusTargetRef.current);
    return ids;
  }, []);
  /** After a framing the engine makes (the first fit, a focus): the step's callout its room, then no card's ⋯ under a panel. */
  const makeRoomForStep = useCallback((focused?: string) => {
    const d = appliedDiagramRef.current;
    const asked = anchorOfRef.current?.(d, d);
    const show = asked?.show ?? [];
    const vp = getViewport();
    const panels = panelBoxes();
    const pane = rfStore.viewportStore.getState();
    // A host that framed another node than the step's own (a ghost, a neighbour) gets that framing.
    const roomed = show.length && !(focused && focused !== show[0]) ? intoView(vp, nodesRef.current, levelsRef.current, show, pane, panels, asked?.band) : vp;
    const target = clearOfPanels(roomed, nodesRef.current, levelsRef.current, menuCardsOf(nodesRef.current, show), panels, pane.height);
    if (!sameViewport(target, vp)) void setViewport(target);
  }, [getViewport, setViewport, rfStore, panelBoxes, menuCardsOf]);
  // A panel that grows or shrinks (the run controls gaining a line): no card's ⋯ left under it.
  const panelSizesRef = useRef('');
  useEffect(() => {
    const wrap = wrapperRef.current;
    if (!wrap || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const sizes = panelBoxes().filter((p) => p.clear).map((p) => `${Math.round(p.w)}x${Math.round(p.h)}`).join();
      if (sizes === panelSizesRef.current) return;
      panelSizesRef.current = sizes;
      requestAnimationFrame(() => {
        const vp = getViewport();
        const target = clearOfPanels(vp, nodesRef.current, levelsRef.current, menuCardsOf(nodesRef.current), panelBoxes(), rfStore.viewportStore.getState().height);
        if (!sameViewport(target, vp)) void setViewport(target);
      });
    });
    for (const p of wrap.querySelectorAll(`.react-flow__panel.${KEEP_CLEAR}`)) ro.observe(p);
    return () => ro.disconnect();
  }, [diagram, panelBoxes, getViewport, setViewport, rfStore, menuCardsOf]);

  // React Flow reports changes against the *projected* arrays; route them to
  // the base state. `replace` items are un-projected, changes to synthetic
  // `agg:` edges are dropped, and a resize refreshes the node's synthetic
  // handles (otherwise edges keep attaching at the pre-resize midpoints).
  // Measurements of leaves drawn in full feed the auto layout; a user resize
  // freezes it.
  const handleNodesChange = useCallback((changes: NodeChangeset<DiagramNode>) => {
    let measuredChanged = false;
    let userResized = false;
    let leafResized = false;
    for (const c of changes) {
      if (c.type === 'dimensions' && c.setAttributes) {
        // A resize is one gesture: one undo step, taken before its first change.
        if (c.resizing && !resizeSnapshotRef.current) {
          takeSnapshot();
          resizeSnapshotRef.current = true;
        } else if (c.resizing === false) resizeSnapshotRef.current = false;
      }
      if (c.type !== 'dimensions' || !c.dimensions) continue;
      if (c.setAttributes) {
        userResized = true;
        continue;
      }
      if (displayStateRef.current.get(c.id) !== 'full' || groupIndexRef.current.childrenOf.has(c.id)) continue;
      const prev = fullSizesRef.current.get(c.id);
      const { width, height } = c.dimensions;
      const waited = awaitingMeasureRef.current.get(c.id);
      if (waited) {
        awaitingMeasureRef.current.delete(c.id);
        if (Math.abs(waited.width - width) > 0.5 || Math.abs(waited.height - height) > 0.5) {
          resizedLeavesRef.current.set(c.id, waited);
          leafResized = true;
        }
      }
      if (!prev || Math.abs(prev.width - width) > 0.5 || Math.abs(prev.height - height) > 0.5) {
        fullSizesRef.current.set(c.id, { width, height });
        measuredChanged = true;
        // Frozen: a group that was just laid out again with a member not yet
        // measured is laid out once more with the real size.
        const parentId = groupIndexRef.current.parentOf.get(c.id);
        if (!pristineRef.current && parentId && reflowedRef.current.has(parentId)) remeasuredRef.current.add(parentId);
      }
    }
    if ((measuredChanged && (pristineRef.current || remeasuredRef.current.size > 0)) || leafResized) setMeasureVersion((v) => v + 1);
    if (userResized) freezeLayout();
    setNodes((base) => {
      const byId = new Map(base.map((n) => [n.id, n]));
      const safe = [...changes].map((c) => {
        if (c.type !== 'replace') return c;
        const current = byId.get(c.id);
        return current ? { ...c, item: unprojectNode(c.item, current) } : c;
      });
      let next = new NodeChangeset<DiagramNode>(safe).applyTo(base);
      const resized = new Set<string>();
      for (const c of safe) {
        if (c.type === 'dimensions' && c.setAttributes) resized.add(c.id);
      }
      if (resized.size > 0) {
        next = next.map((n) => {
          if (!resized.has(n.id)) return n;
          const { width, height } = effectiveSize(n);
          return { ...n, style: { ...n.style, width, height }, handles: synthHandles(width, height) };
        });
      }
      return next;
    });
  }, [freezeLayout, takeSnapshot]);

  // -- Updates (`handle.update`, docs §10) --
  // A new version of the same diagram arrives as a new `diagram` prop. It is
  // reconciled with what is drawn, by node and edge id: kept nodes keep their
  // place, selection and level; pristine, the whole diagram is laid out again;
  // placed (frozen), `reflowUpdate` places the added nodes and keeps the
  // margins. The viewport does not move. Declared before the re-layout
  // effects: they run after it in the same commit and see its result.
  const appliedDiagramRef = useRef(diagram);
  // The (diagram, levels, measures) the update already laid out pristine: the
  // re-layout effect of the same commit has nothing left to do.
  const relaidForRef = useRef<{ diagram: Diagram; levels: LevelMap; measureVersion: number } | null>(null);
  // Placed diagram: leaves without a size of their own whose content changed
  // (their size before), until React Flow measures them again — then the ones
  // whose size did change (re-flowed like a changed card).
  const awaitingMeasureRef = useRef(new Map<string, Size>());
  const resizedLeavesRef = useRef(new Map<string, Size>());
  // The nodes the coming update says it changed, in order (`update(file, { changed })`).
  const updateAnchorsRef = useRef<string[]>([]);
  // Placed: the arrangement each version was left in, by shape (`shapeKey`), valid while
  // the base arrangement is the one the last update produced (`lastArrangedRef`) — a hand
  // move, a fold re-flow or a measured leaf since then makes it stale.
  const arrangementsRef = useRef(new Map<string, Arrangement>());
  const lastArrangedRef = useRef<string | null>(null);
  // Stepping a timeline: the view as the reader last set it (`TimelineReference`).
  const timelineRefRef = useRef<TimelineReference | null>(null);
  useLayoutEffect(() => {
    const before = appliedDiagramRef.current;
    if (before === diagram) return;
    appliedDiagramRef.current = diagram;
    const fresh = restoreNodes(diagram.nodes, store, storagePrefix, true);
    const reconciled = reconcileNodes(nodes, fresh, autoLayout);
    const measure = (n: DiagramNode) => fullSizesRef.current.get(n.id);
    let next: DiagramNode[] = reconciled;
    if (autoLayout && pristine) {
      next = relayoutBase(reconciled, diagram, groupLevels, measure);
      relaidForRef.current = { diagram, levels: groupLevels, measureVersion };
    } else if (autoLayout) {
      // Coming back to a version left earlier, with nothing moved since: its picture, as it was
      // (docs §12, stepping back and forth); else the added nodes placed, the margins kept.
      const memory = arrangementsRef.current;
      if (lastArrangedRef.current !== arrangementKey(nodes)) memory.clear();
      const leaving = shapeKey(nodes, groupLevels);
      if (leaving) {
        memory.delete(leaving);
        memory.set(leaving, arrangementOf(nodes));
        if (memory.size > MAX_ARRANGEMENTS) memory.delete(memory.keys().next().value as string);
      }
      const arriving = shapeKey(reconciled, groupLevels);
      const known = arriving !== null && arriving !== leaving ? memory.get(arriving) : undefined;
      next = known ? arrange(reconciled, known) : reflowUpdate(nodes, reconciled, diagram, groupLevels, measure).nodes;
      lastArrangedRef.current = arrangementKey(next);
      const prevById = new Map(nodes.map((n) => [n.id, n]));
      const { childrenOf } = collectGroups(next);
      for (const n of next) {
        const p = prevById.get(n.id);
        if (!p || hasExplicitSize(n) || childrenOf.has(n.id)) continue;
        if (JSON.stringify(p.data) !== JSON.stringify(n.data)) awaitingMeasureRef.current.set(n.id, effectiveSize(p));
      }
    }
    const ids = new Set(next.map((n) => n.id));
    const keepPresent = <T,>(m: Map<string, T>) => { for (const id of [...m.keys()]) if (!ids.has(id)) m.delete(id); };
    keepPresent(fullSizesRef.current);
    keepPresent(awaitingMeasureRef.current);
    keepPresent(interiorsRef.current);
    reflowedRef.current = new Set([...reflowedRef.current].filter((id) => ids.has(id)));
    remeasuredRef.current = new Set([...remeasuredRef.current].filter((id) => ids.has(id)));
    if (autoLayout && !pristine) {
      interiorsRef.current = recordInteriors(interiorsRef.current, next, groupLevels);
      if (interactive) persistLayout(store, storagePrefix, next, true, true);
    }
    if (focusTargetRef.current && !ids.has(focusTargetRef.current)) focusTargetRef.current = null;
    setHighlight((h) => (h && [...h.nodeIds].some((id) => !ids.has(id)) ? null : h));
    // An update closes every editor and settles every request (docs §11); the run's: below (§13).
    // One that only brings the run's count (the same step, `run` alone differs) leaves them as they are.
    if (!onlyRunChanged(before, diagram)) {
      waitingRef.current.clear();
      refusalsRef.current.clear();
      setEditVersion((v) => v + 1);
      setOpenRow(null);
      setRelink(null);
    }
    // The host owns the history of the data: an undo would bring the old data back.
    undoStack.current = [];
    redoStack.current = [];
    // What the reader acted on stays where it was on the screen (docs §10): a
    // re-layout may move it, so the viewport follows it by as much. Without a
    // changed or selected node drawn on both sides, the viewport stays. Either
    // way the sticky fit ends; focus / fitView frame again.
    // Between two timeline steps (docs §12) the card a step is about goes where
    // it was at the reference instead — the view as the reader last set it — so
    // the viewport depends on the step alone.
    const stepAnchors = anchorOf?.(diagram, before);
    const vp = getViewport();
    if (stepAnchors) {
      let ref = timelineRefRef.current;
      const leftKey = arrangementKey(nodes) + JSON.stringify(groupLevels);
      if (!ref || !sameViewport(vp, ref.last) || ref.lastKey !== leftKey) {
        ref = { positions: drawnPositions(nodes, groupLevels), origin: vp, last: vp, lastKey: leftKey };
      }
      const a = timelineAnchor(next, groupLevels, ref, [...stepAnchors.keep, ...updateAnchorsRef.current], formerIdOf);
      const o = ref.origin;
      const kept = a ? { x: o.x - (a.at.x - a.then.x) * o.zoom, y: o.y - (a.at.y - a.then.y) * o.zoom, zoom: o.zoom } : vp;
      // (a version before the first step names nothing: no callout to make room for)
      const panels = panelBoxes();
      const pane = rfStore.viewportStore.getState();
      const roomed = stepAnchors.show.length > 0 ? intoView(kept, next, groupLevels, stepAnchors.show, pane, panels, stepAnchors.band) : kept;
      // no card's ⋯ under a panel: the step's, a selected one, the one the host focused
      const target = clearOfPanels(roomed, next, groupLevels, menuCardsOf(next, stepAnchors.show), panels, pane.height);
      if (!sameViewport(target, vp)) void setViewport(target);
      timelineRefRef.current = { ...ref, last: target, lastKey: arrangementKey(next) + JSON.stringify(groupLevels) };
    } else {
      timelineRefRef.current = null;
      const anchor = updateAnchor(nodes, next, updateAnchorsRef.current, groupLevels);
      let target = vp;
      if (anchor) {
        const dx = anchor.after.x - anchor.before.x;
        const dy = anchor.after.y - anchor.before.y;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) target = { x: vp.x - dx * vp.zoom, y: vp.y - dy * vp.zoom, zoom: vp.zoom };
      }
      target = clearOfPanels(target, next, groupLevels, menuCardsOf(next), panelBoxes(), rfStore.viewportStore.getState().height);
      if (!sameViewport(target, vp)) void setViewport(target);
    }
    updateAnchorsRef.current = [];
    userMovedRef.current = true;
    fitAllRef.current = false;
    setNodes(next);
    setEdges(reconcileEdges(edges, before.edges, diagram.edges));
  }, [diagram, nodes, edges, autoLayout, pristine, groupLevels, measureVersion, store, storagePrefix, interactive, getViewport, setViewport, anchorOf, formerIdOf, rfStore, panelBoxes, menuCardsOf]);

  // Re-layout while pristine: once React Flow has measured every drawn node,
  // after every fold-level change and whenever a drawn leaf's measured size
  // changes (newly unfolded members, web fonts landing). Layout effect: the
  // seed arrangement is replaced before it is painted.
  const nodesInitialized = useNodesInitialized();
  useLayoutEffect(() => {
    if (!autoLayout || !pristine || !nodesInitialized) return;
    const done = relaidForRef.current;
    relaidForRef.current = null;
    const measure = (n: DiagramNode) => fullSizesRef.current.get(n.id);
    if (!done || done.diagram !== diagram || done.levels !== groupLevels || done.measureVersion !== measureVersion) {
      setNodes((base) => relayoutBase(base, diagram, groupLevels, measure));
    }
    // The geometry now matches these levels: what a later freeze starts from.
    geometryLevelsRef.current = groupLevels;
    interiorsRef.current = recordInteriors(interiorsRef.current, nodesRef.current, groupLevels);
    interiorsKnownRef.current = true;
    if (!fitView) {
      if (measuring) requestAnimationFrame(() => setMeasuring(false));
    } else if (!userMovedRef.current || measuring) {
      const focusId = focusTargetRef.current;
      requestAnimationFrame(() => {
        const options = focusId ? focusFit(focusId) : wholeFitOptions();
        void rfFitView(options).then(() => {
          setMeasuring(false);
          makeRoomForStep(focusId ?? undefined);
        });
      });
    }
  }, [autoLayout, pristine, nodesInitialized, groupLevels, measureVersion, diagram, measuring, fitView, rfFitView, makeRoomForStep, wholeFitOptions, focusFit]);

  // Re-flow while frozen: a fold-level change (or the first measurement of the
  // members it revealed) must not leave boxes overlapping, and must not undo
  // what the user placed by hand either. The viewport stays where it is — the
  // box whose level changed keeps its top-left corner, so its control does not
  // jump away from the pointer — unless the host focused a node.
  useLayoutEffect(() => {
    if (!autoLayout || pristine) return;
    if (!interiorsKnownRef.current) {
      // Loaded frozen: the saved geometry is the one of the saved levels.
      interiorsRef.current = recordInteriors(new Map(), nodes, geometryLevelsRef.current);
      interiorsKnownRef.current = true;
    }
    const resizedLeaves = resizedLeavesRef.current;
    if (resizedLeaves.size > 0) {
      // Leaves measured again after an update: a changed card, re-flowed.
      resizedLeavesRef.current = new Map();
      const sized = (n: DiagramNode) => fullSizesRef.current.get(n.id);
      const prev = nodes.map((n) => {
        const b = resizedLeaves.get(n.id);
        return b ? { ...n, width: b.width, height: b.height } : n;
      });
      const result = reflowUpdate(prev, nodes, diagram, groupLevels, sized).nodes;
      setNodes(result);
      if (interactive) persistLayout(store, storagePrefix, result, true);
      return;
    }
    const prevLevels = geometryLevelsRef.current;
    const remeasured = remeasuredRef.current;
    if (prevLevels === groupLevels && remeasured.size === 0) return;
    geometryLevelsRef.current = groupLevels;
    remeasuredRef.current = new Set();
    const measure = (n: DiagramNode) => fullSizesRef.current.get(n.id);
    const result = reflowFrozen(nodes, diagram, prevLevels, groupLevels, interiorsRef.current, measure, remeasured);
    interiorsRef.current = result.interiors;
    reflowedRef.current = result.reflowed;
    if (result.nodes === nodes) return;
    setNodes(result.nodes);
    if (interactive) persistLayout(store, storagePrefix, result.nodes, true);
    const focusId = focusTargetRef.current;
    if (fitView && !userMovedRef.current && (focusId || fitAllRef.current)) {
      const options = focusId ? focusFit(focusId) : wholeFitOptions();
      requestAnimationFrame(() => { void rfFitView(options).then(() => { if (focusId) makeRoomForStep(focusId); }); });
    }
  }, [autoLayout, pristine, groupLevels, measureVersion, nodes, diagram, interactive, store, storagePrefix, fitView, rfFitView, makeRoomForStep, wholeFitOptions, focusFit]);

  // The diagram is kept invisible until its first measured layout is fitted;
  // never longer than MEASURE_TIMEOUT_MS (embeds that never measure).
  useEffect(() => {
    if (!measuring) return;
    const t = window.setTimeout(() => setMeasuring(false), MEASURE_TIMEOUT_MS);
    return () => window.clearTimeout(t);
  }, [measuring]);

  // "Auto layout": drop the user's layout edits (not the fold levels) and go
  // back to the pristine, measured layout.
  const resetLayout = useCallback(() => {
    for (const key of layoutDeltaKeys(storagePrefix)) store.removeItem(key);
    const measuredById = new Map(nodesRef.current.map((n) => [n.id, n.measured]));
    const seeded = restoreNodes(seedLayout(diagram, groupLevels), store, storagePrefix, false);
    setNodes(seeded.map((n) => {
      const measured = measuredById.get(n.id);
      return measured && !n.measured ? { ...n, measured } : n;
    }));
    setEdges(diagram.edges);
    userMovedRef.current = false;
    focusTargetRef.current = null;
    fitAllRef.current = false;
    pristineRef.current = true;
    setPristine(true);
  }, [diagram, groupLevels, store, storagePrefix]);

  // A user pan / zoom (React Flow passes the DOM event; programmatic moves
  // such as fitView pass null) stops re-layouts from re-fitting the viewport.
  const handleMoveStart = useCallback((event: MouseEvent | TouchEvent | null) => {
    if (event) userMovedRef.current = true;
  }, []);

  // The selection menu's align / distribute edits freeze the auto layout too.
  const setNodesFromMenu = useCallback<Dispatch<SetStateAction<DiagramNode[]>>>((update) => {
    freezeLayout();
    setNodes(update);
  }, [freezeLayout]);

  // -- Host focus (`handle.focus()`, see main.jsx / docs §1) --
  // Draw the node (its parent at level 2 at least, every higher group at 3),
  // select it alone and frame it; later re-layouts keep framing it until the
  // user pans / zooms or changes the fold levels.
  const requestFocus = useCallback((target: FocusTarget): boolean => {
    const base = nodesRef.current;
    const node = typeof target === 'string'
      ? base.find((n) => n.id === target)
      : base.find((n) => n.data?.modelRef?.elementId === target?.elementId);
    if (!node) return false;
    const byId = new Map(base.map((n) => [n.id, n]));
    const levels = levelsRef.current;
    const raise: LevelMap = {};
    ancestorsOf(node.id, collectGroups(base).parentOf).forEach((a, i) => {
      const need: GroupLevel = i === 0 ? 2 : 3;
      if (effectiveLevel(byId.get(a), levels) < need) raise[a] = need;
    });
    if (Object.keys(raise).length > 0) updateLevels((prev) => ({ ...prev, ...raise }));
    setNodes((ns) => ns.map((n) => (!!n.selected === (n.id === node.id) ? n : { ...n, selected: n.id === node.id })));
    setEdges((es) => (es.some((e) => e.selected) ? es.map((e) => (e.selected ? { ...e, selected: false } : e)) : es));
    focusTargetRef.current = node.id;
    fitAllRef.current = false;
    userMovedRef.current = false;
    if (fitView) {
      requestAnimationFrame(() => { void rfFitView({ ...focusFit(node.id), duration: 300 }).then(() => makeRoomForStep(node.id)); });
    }
    return true;
  }, [fitView, rfFitView, updateLevels, makeRoomForStep, focusFit]);

  // `handle.fitView()`: frame the whole diagram now, and again after the
  // re-layout a fold change made just before may still be running (frozen
  // re-flows otherwise keep the viewport), until the user moves the view.
  const fitWhole = useCallback(() => {
    focusTargetRef.current = null;
    fitAllRef.current = true;
    userMovedRef.current = false;
    // then no selected card's ⋯ under a panel (docs §13), as after every framing the engine makes
    requestAnimationFrame(() => { void rfFitView({ ...wholeFitOptions(), duration: 300 }).then(() => makeRoomForStep()); });
  }, [rfFitView, makeRoomForStep, wholeFitOptions]);

  // Keep a focused node framed when the canvas is resized (a host side panel
  // opening or closing, a window resize) until the user moves the view.
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el || !fitView || typeof ResizeObserver === 'undefined') return;
    let last = `${el.clientWidth}x${el.clientHeight}`;
    const ro = new ResizeObserver(() => {
      const now = `${el.clientWidth}x${el.clientHeight}`;
      if (now === last) return;
      last = now;
      const focusId = focusTargetRef.current;
      if (!focusId || userMovedRef.current) return;
      requestAnimationFrame(() => { void rfFitView(focusFit(focusId)).then(() => makeRoomForStep(focusId)); });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fitView, rfFitView, makeRoomForStep, focusFit]);

  // -- The view (docs §10): the reader's arrangement, for a host that stores it --
  // Pristine: no position (the layout is automatic). Placed: every node's
  // position and every group's size, from the drawn state, plus the leaves the
  // reader resized. Hand-placed diagrams (no auto layout): what the reader
  // moved or resized. Levels: those chosen, for the groups the diagram has.
  const autoLayoutRef = useRef(autoLayout);
  useEffect(() => { autoLayoutRef.current = autoLayout; }, [autoLayout]);
  const getView = useCallback((): DiagramView => {
    const base = nodesRef.current;
    const ids = new Set(base.map((n) => n.id));
    const { childrenOf } = collectGroups(base);
    const savedSizes = readRecord<{ width: number; height: number }>(store, `${storagePrefix}-node-sizes`);
    const positions: DiagramView['positions'] = {};
    const sizes: DiagramView['sizes'] = {};
    const auto = autoLayoutRef.current;
    if (auto && !pristineRef.current) {
      for (const n of base) {
        if (!n.position) continue;
        positions[n.id] = { x: n.position.x, y: n.position.y };
        if (childrenOf.has(n.id)) {
          const { width, height } = effectiveSize(n);
          sizes[n.id] = { width, height };
        }
      }
    } else if (!auto) {
      const saved = readRecord<{ x: number; y: number }>(store, `${storagePrefix}-node-positions`);
      for (const [id, p] of Object.entries(saved)) if (ids.has(id)) positions[id] = { x: p.x, y: p.y };
    }
    if (!(auto && pristineRef.current)) {
      for (const [id, size] of Object.entries(savedSizes)) {
        if (ids.has(id) && !sizes[id] && (!auto || !childrenOf.has(id))) sizes[id] = { width: size.width, height: size.height };
      }
    }
    const levels: DiagramView['levels'] = {};
    for (const [id, level] of Object.entries(levelsRef.current)) if (childrenOf.has(id)) levels[id] = level;
    return { positions, sizes, levels };
  }, [store, storagePrefix]);

  // `onViewChange`: once the view settles (debounced; never during a drag or a
  // resize, so one gesture gives one call). The initial view is not reported.
  const onViewChange = engineOptions.onViewChange;
  const reportedViewRef = useRef<string | null>(null);
  useEffect(() => {
    if (!onViewChange) return;
    if (reportedViewRef.current === null) reportedViewRef.current = JSON.stringify(getView());
    if (nodes.some((n) => n.dragging || n.resizing)) return;
    const t = window.setTimeout(() => {
      const view = getView();
      const json = JSON.stringify(view);
      if (json === reportedViewRef.current) return;
      reportedViewRef.current = json;
      onViewChange(view);
    }, VIEW_REPORT_DELAY_MS);
    return () => window.clearTimeout(t);
  }, [nodes, groupLevels, pristine, onViewChange, getView]);

  // -- Editing (docs §11): every edit is a request to the host --
  const requestSeqRef = useRef(0);
  const requestPrefixRef = useRef(containerId ?? hitClipId);
  const onEditRef = useRef(engineOptions.onEdit);
  useEffect(() => { onEditRef.current = engineOptions.onEdit; }, [engineOptions.onEdit]);

  /** The host's answer: done (pending until the update), refused (shown in place) or cancelled (back to rest). */
  const answer = useCallback((id: string, result: EditAnswer): boolean => {
    const w = waitingRef.current.get(id);
    if (!w) return false;
    if ('cancelled' in result) {
      waitingRef.current.delete(id);
      if (w.nodeId !== undefined) refusalsRef.current.delete(refusalKey(w.nodeId, w.key));
      setEditVersion((v) => v + 1);
      return true;
    }
    if ('refused' in result) {
      waitingRef.current.delete(id);
      if (w.nodeId !== undefined) {
        refusalsRef.current.set(refusalKey(w.nodeId, w.key), { message: result.refused, ...(w.hasValue ? { value: w.value } : {}) });
        if (w.reopen && w.key !== undefined) setOpenRow({ nodeId: w.nodeId, key: w.key });
      }
      setEditVersion((v) => v + 1);
    }
    return true;
  }, []);

  const request = useCallback((draft: EditDraft): string => {
    if (!editingRef.current) return '';
    const id = `${requestPrefixRef.current}#${++requestSeqRef.current}`;
    const req: EditRequest = { ...draft, id };
    const rowLevel = draft.source === 'row' || draft.source === 'drag';
    waitingRef.current.set(id, {
      nodeId: draft.nodeId,
      key: rowLevel ? (typeof draft.path === 'string' ? draft.path : undefined) : undefined,
      mark: draft.op !== 'pick' && draft.op !== 'undo' && draft.op !== 'redo',
      reopen: draft.source === 'row' && draft.op === 'set',
      value: draft.value,
      hasValue: 'value' in draft,
    });
    if (draft.nodeId !== undefined) refusalsRef.current.delete(refusalKey(draft.nodeId, rowLevel ? draft.path : undefined));
    setEditVersion((v) => v + 1);
    wrapperRef.current?.dispatchEvent(new CustomEvent('specy-diagram:edit', { detail: req, bubbles: true }));
    try {
      const result = onEditRef.current?.(req);
      if (isEditAnswer(result)) answer(id, result);
      else if (result && typeof (result as Promise<unknown>).then === 'function') {
        (result as Promise<unknown>).then(
          (a) => { if (isEditAnswer(a)) answer(id, a); },
          (err: unknown) => { answer(id, { refused: err instanceof Error ? err.message : String(err) }); },
        );
      }
    } catch (err) {
      answer(id, { refused: err instanceof Error ? err.message : String(err) });
    }
    return id;
  }, [answer]);

  // -- Running the model (docs §13): every act is a request to the host, answered
  // as an edit is; what it did comes back through `update`. Stable callbacks on refs.
  const run = useMemo(() => readRun(diagram.run), [diagram]);
  const runRef = useRef(run);
  useEffect(() => { runRef.current = run; }, [run]);
  const runHandlersRef = useRef({ onInvoke: engineOptions.onInvoke, onStep: engineOptions.onStep, onRunUntilQuiet: engineOptions.onRunUntilQuiet, onInject: engineOptions.onInject, onMenu: engineOptions.onMenu, onRunUndone: engineOptions.onRunUndone });
  useEffect(() => {
    runHandlersRef.current = { onInvoke: engineOptions.onInvoke, onStep: engineOptions.onStep, onRunUntilQuiet: engineOptions.onRunUntilQuiet, onInject: engineOptions.onInject, onMenu: engineOptions.onMenu, onRunUndone: engineOptions.onRunUndone };
  }, [engineOptions.onInvoke, engineOptions.onStep, engineOptions.onRunUntilQuiet, engineOptions.onInject, engineOptions.onMenu, engineOptions.onRunUndone]);
  // Operation menus asked of the host when opened (docs §13): what each card's holds, the cards whose menu is open.
  const [menus, setMenusState] = useState<RunContextValue['menus']>({});
  const menusRef = useRef(menus);
  const setMenus = useCallback((next: RunContextValue['menus']) => {
    menusRef.current = next;
    setMenusState(next);
  }, []);
  const openMenusRef = useRef(new Set<string>());
  const [epoch, setEpoch] = useState(0);
  const runWaitingRef = useRef(new Map<string, { op: RunRequest['op']; act?: RunAct }>());
  const [runForm, setRunFormState] = useState<RunFormState | null>(null);
  const runFormRef = useRef<RunFormState | null>(null);
  const setRunForm = useCallback((next: RunFormState | null) => {
    runFormRef.current = next;
    setRunFormState(next);
  }, []);
  const [runBusy, setRunBusyState] = useState({ step: false, 'run-until-quiet': false, 'run-undone': false });
  const runBusyRef = useRef(runBusy);
  const setRunBusy = useCallback((next: Record<RunOp, boolean>) => {
    runBusyRef.current = next;
    setRunBusyState(next);
  }, []);
  const [runMessage, setRunMessage] = useState<string | undefined>(undefined);
  const [pendingNode, setPendingNode] = useState<string | undefined>(undefined);

  /** The host's menu for a card: drawn while that menu is open, dropped when it came after it closed. */
  const menuAnswer = useCallback((id: string, result: MenuAnswer): boolean => {
    const w = runWaitingRef.current.get(id);
    if (!w || w.op !== 'menu' || !w.act?.node) return false;
    runWaitingRef.current.delete(id);
    const node = w.act.node;
    const next = { ...menusRef.current };
    if ('cancelled' in result || !openMenusRef.current.has(node)) delete next[node];
    else next[node] = result;
    setMenus(next);
    return true;
  }, [setMenus]);

  /** The host's answer to a run request: done (busy until the update), refused (shown), cancelled (back to rest). */
  const runAnswer = useCallback((id: string, result: RunAnswer): boolean => {
    const w = runWaitingRef.current.get(id);
    if (!w) return false;
    if (w.op === 'menu') return false;
    if ('done' in result) return true;
    runWaitingRef.current.delete(id);
    if (w.op === 'invoke' || w.op === 'inject') {
      setPendingNode(undefined);
      // a refusal comes back on the form (opened for an act asked at once), what was typed kept
      if ('refused' in result && w.act) setRunForm({ act: w.act, busy: false, refused: result.refused, fieldMessages: result.fields });
      else setRunForm(null);
    } else {
      setRunBusy({ ...runBusyRef.current, [w.op]: false });
      setRunMessage('refused' in result ? result.refused : undefined);
    }
    return true;
  }, [setRunForm, setRunBusy]);

  const sendRun = useCallback((draft: RunDraft, act?: RunAct): string => {
    const id = `${requestPrefixRef.current}#${++requestSeqRef.current}`;
    const req = { ...draft, id } as RunRequest;
    runWaitingRef.current.set(id, { op: req.op, act });
    wrapperRef.current?.dispatchEvent(new CustomEvent(`specy-diagram:${req.op}`, { detail: req, bubbles: true }));
    const h = runHandlersRef.current;
    const handler = (
      req.op === 'invoke' ? h.onInvoke : req.op === 'inject' ? h.onInject : req.op === 'menu' ? h.onMenu : req.op === 'step' ? h.onStep : req.op === 'run-undone' ? h.onRunUndone : h.onRunUntilQuiet
    ) as ((_r: RunRequest) => unknown) | undefined;
    const isMenu = req.op === 'menu';
    const settle = (a: unknown) => {
      if (isMenu && isMenuAnswer(a)) menuAnswer(id, a);
      else if (!isMenu && isRunAnswer(a)) runAnswer(id, a);
    };
    const fail = (err: unknown) => (isMenu ? menuAnswer(id, { cancelled: true }) : runAnswer(id, { refused: err instanceof Error ? err.message : String(err) }));
    try {
      const result = handler?.(req);
      if (result && typeof (result as Promise<unknown>).then === 'function') (result as Promise<unknown>).then(settle, fail);
      else settle(result);
    } catch (err) {
      fail(err);
    }
    return id;
  }, [runAnswer, menuAnswer]);
  /** A card's operation menu opened: ask the host for it, once per version of the diagram. */
  const menuOpened = useCallback((node: string) => {
    openMenusRef.current.add(node);
    if (!runRef.current || menusRef.current[node]) return;
    setMenus({ ...menusRef.current, [node]: 'waiting' });
    sendRun({ op: 'menu', node }, { node, label: '', fields: [] });
  }, [sendRun, setMenus]);
  const menuClosed = useCallback((node: string) => {
    openMenusRef.current.delete(node);
    if (menusRef.current[node] !== 'waiting') return;
    // its answer, when it comes, is dropped
    const next = { ...menusRef.current };
    delete next[node];
    setMenus(next);
  }, [setMenus]);

  /** An act: at once when nothing is to give and nothing forks, else the form (which also asks before forking). */
  const actRun = useCallback((a: RunAct) => {
    const r = runRef.current;
    if (!r) return;
    if (toGive(a.fields).length === 0 && !r.fork) {
      if (a.kind !== 'inject') setPendingNode(a.node);
      sendRun(draftOf(a, {}, undefined), a);
      return;
    }
    setRunForm({ act: a, busy: false });
  }, [sendRun, setRunForm]);
  const closeRunForm = useCallback(() => {
    if (!runFormRef.current?.busy) setRunForm(null);
  }, [setRunForm]);
  const submitRun = useCallback((args: Record<string, unknown>) => {
    const f = runFormRef.current;
    const r = runRef.current;
    if (!f || f.busy || !r) return;
    setRunForm({ act: f.act, busy: true });
    if (f.act.kind !== 'inject') setPendingNode(f.act.node);
    sendRun(draftOf(f.act, args, r.fork), f.act);
  }, [sendRun, setRunForm]);
  const stepRun = useCallback((op: RunOp) => {
    const r = runRef.current;
    if (!r || runBusyRef.current[op]) return;
    setRunBusy({ ...runBusyRef.current, [op]: true });
    setRunMessage(undefined);
    // what the generator left undone runs one item at a time, the next one, never all (D26)
    if (op === 'run-undone' && r.undoneNext === undefined) return setRunBusy({ ...runBusyRef.current, [op]: false });
    sendRun({ op, ...(op === 'run-undone' ? { item: r.undoneNext?.item } : {}), ...(r.fork ? { fork: r.fork } : {}) });
  }, [sendRun, setRunBusy]);
  // An update settles every run request and closes the form (docs §13), as it does editors (§11) —
  // except one that only brings the run's count: what is open stays open.
  const runDiagramRef = useRef(diagram);
  useLayoutEffect(() => {
    if (runDiagramRef.current === diagram) return;
    const before = runDiagramRef.current;
    runDiagramRef.current = diagram;
    if (onlyRunChanged(before, diagram)) return;
    runWaitingRef.current.clear();
    setRunForm(null);
    setRunBusy({ step: false, 'run-until-quiet': false, 'run-undone': false });
    setRunMessage(undefined);
    setPendingNode(undefined);
    // the menus asked are of the state before: forgotten, and an open one closes
    setMenus({});
    openMenusRef.current.clear();
    setEpoch((e) => e + 1);
  }, [diagram, setRunForm, setRunBusy, setMenus]);
  const runValue = useMemo<RunContextValue>(
    () => ({ run, act: actRun, form: runForm, closeForm: closeRunForm, submit: submitRun, step: stepRun, busy: runBusy, message: runMessage, pendingNode, menus, menuOpened, menuClosed, epoch }),
    [run, actRun, runForm, closeRunForm, submitRun, stepRun, runBusy, runMessage, pendingNode, menus, menuOpened, menuClosed, epoch],
  );

  const isPending = useCallback((nodeId: string, key?: string): boolean => {
    for (const w of waitingRef.current.values()) if (w.mark && w.nodeId === nodeId && w.key === key) return true;
    return false;
  }, []);
  const refusalOf = useCallback((nodeId: string, key?: string) => refusalsRef.current.get(refusalKey(nodeId, key)), []);
  const clearRefusal = useCallback((nodeId: string, key?: string) => {
    if (refusalsRef.current.delete(refusalKey(nodeId, key))) setEditVersion((v) => v + 1);
  }, []);
  const isChanged = useCallback((nodeId: string, key?: string): boolean => {
    const m = changedRef.current.get(nodeId);
    if (!m) return false;
    return key === undefined ? m === true : m !== true && m.has(key);
  }, []);
  /**
   * `update(file, { changed })`, called before the update renders: what the
   * new version changed — kept on screen first (§10) and, unless `flash` is
   * false (the file carries a timeline step with its own lasting marks, §12),
   * marked for a moment.
   */
  const markChanged = useCallback((changed: Record<string, true | string[]>, flash = true) => {
    const marks = new Map<string, true | Set<string>>();
    for (const [id, v] of Object.entries(changed ?? {})) {
      if (v === true) marks.set(id, true);
      else if (Array.isArray(v)) marks.set(id, new Set(v.map(String)));
    }
    // Called by `update` before it renders: these are what the update keeps on screen.
    updateAnchorsRef.current = [...marks.keys()];
    if (marks.size === 0 || !flash) return;
    changedRef.current = marks;
    setChangedVersion((v) => v + 1);
  }, []);
  useEffect(() => {
    if (changedRef.current.size === 0) return;
    const t = window.setTimeout(() => {
      changedRef.current = new Map();
      setEditVersion((v) => v + 1);
    }, CHANGED_MARK_MS);
    return () => window.clearTimeout(t);
  }, [changedVersion]);

  /** A declared edit action (docs §11): its `edit` copied into the request. */
  const requestEdit = useCallback((nodeId: string, edit: { op: string; [key: string]: unknown }) => {
    const node = nodesRef.current.find((n) => n.id === nodeId);
    request({ instance: editedInstance(node?.data as Record<string, unknown> | undefined), ...edit, op: edit.op as EditOp, source: 'action', nodeId });
  }, [request]);

  // Dragging a reference's end onto another card (docs §11). The knob that
  // was pressed keeps the pointer (capture) until it is released.
  const startRelink = useCallback((drag: Omit<RelinkDrag, 'over'>, pointerId: number, el: Element) => {
    const wrapper = wrapperRef.current;
    if (!editingRef.current || !wrapper) return;
    const display = displayStateRef.current;
    const targets = new Set(
      nodesRef.current
        .filter((n) => !groupIndexRef.current.childrenOf.has(n.id) && display.get(n.id) !== 'hidden')
        .filter((n) => n.data?.inert !== true && acceptsCard(drag.accepts, n.data as Record<string, unknown>))
        .map((n) => n.id),
    );
    const nodeUnder = (x: number, y: number): string | null => {
      for (const hit of document.elementsFromPoint(x, y)) {
        if (!wrapper.contains(hit) || hit.closest('.specy-relink-knob')) continue;
        const n = hit.closest('.react-flow__node');
        if (n) return n.getAttribute('data-id');
      }
      return null;
    };
    let over: string | null = null;
    setRelink({ ...drag, over: null, targets: [...targets] });
    try { (el as HTMLElement).setPointerCapture(pointerId); } catch { /* the element is gone */ }
    const move = (e: Event) => {
      const p = e as PointerEvent;
      const at = screenToFlowPosition({ x: p.clientX, y: p.clientY });
      const under = nodeUnder(p.clientX, p.clientY);
      over = under && targets.has(under) ? under : null;
      setRelink((r) => (r ? { ...r, x: at.x, y: at.y, over } : r));
    };
    const end = (commit: boolean) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
      wrapper.removeEventListener('keydown', key, true);
      setRelink(null);
      if (!commit || !over) return;
      const target = nodesRef.current.find((n) => n.id === over);
      const instance = (target?.data?.modelRef as { elementId?: string } | undefined)?.elementId;
      if (!instance) return;
      request({ op: 'relink', source: 'drag', nodeId: drag.sourceId, edgeId: drag.edgeId, instance: drag.instance, path: drag.path, target: instance });
    };
    const up = (e: Event) => { move(e); end(true); };
    const cancel = () => end(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      end(false);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel);
    wrapper.addEventListener('keydown', key, true);
    wrapper.focus({ preventScroll: true });
  }, [request, screenToFlowPosition]);

  const editValue = useMemo<EditContextValue>(() => ({
    enabled: editing,
    request,
    isPending,
    refusalOf,
    clearRefusal,
    isChanged,
    changedVersion,
    openRow,
    setOpenRow,
    relink,
    startRelink,
    // re-rendered on every change of the waiting requests, refusals and marks
    version: editVersion,
  }), [editing, request, isPending, refusalOf, clearRefusal, isChanged, changedVersion, openRow, relink, startRelink, editVersion]);

  // The mount handle (main.jsx): calls made before this renderer mounted are
  // replayed, in order, on attach.
  const hostChannel = engineOptions.hostChannel;
  const hostRenderer = useMemo<HostRenderer>(
    () => ({
      focus: requestFocus,
      setLevels,
      getLevels,
      fitView: fitWhole,
      getView,
      // an edit's answer (§11) or a run request's (§13): the ids share one sequence
      answer: (id: string, result: EditAnswer | RunAnswer | MenuAnswer) =>
        (isMenuAnswer(result) && menuAnswer(id, result)) || runAnswer(id, result as RunAnswer) || answer(id, result as EditAnswer),
      markChanged,
    }),
    [requestFocus, setLevels, getLevels, fitWhole, getView, answer, runAnswer, menuAnswer, markChanged],
  );
  useEffect(() => (hostChannel ? hostChannel.attach(hostRenderer) : undefined), [hostChannel, hostRenderer]);

  const handleEdgesChange = useCallback((changes: EdgeChangeset<DiagramEdge>) => {
    const real = [...changes].filter((c) => c.type === 'add' || !isSyntheticEdgeId(c.id));
    if (real.length > 0) setEdges((base) => new EdgeChangeset<DiagramEdge>(real).applyTo(base));
  }, []);

  // -- Undo / Redo (the stacks are declared with the base state above) --

  // Stable callbacks reading the latest state through refs: a callback that
  // closes over `nodes` / `edges` is re-created on every change, and each
  // render's closure scope would keep the previous one's alive — with every
  // version of the diagram an update ever brought (see `headerOf` below).

  // An arrangement put back by undo / redo is persisted as the gesture was.
  const persistArrangement = useCallback((ns: DiagramNode[]) => {
    if (!interactive) return;
    if (autoLayoutRef.current) {
      if (!pristineRef.current) persistLayout(store, storagePrefix, ns, true);
      return;
    }
    const posKey = `${storagePrefix}-node-positions`;
    const sizeKey = `${storagePrefix}-node-sizes`;
    const positions = readRecord(store, posKey);
    const sizes = readRecord(store, sizeKey);
    for (const n of ns) {
      if (positions[n.id]) positions[n.id] = n.position;
      if (sizes[n.id]) sizes[n.id] = effectiveSize(n);
    }
    writeRecord(store, posKey, positions);
    writeRecord(store, sizeKey, sizes);
  }, [interactive, store, storagePrefix]);

  /** Undo what the reader arranged since the last update; false when there is nothing left. */
  const undo = useCallback((): boolean => {
    const prev = undoStack.current.pop();
    if (!prev) return false;
    redoStack.current.push({ nodes: nodesRef.current, edges: edgesRef.current });
    setNodes(prev.nodes);
    setEdges(prev.edges);
    persistArrangement(prev.nodes);
    return true;
  }, [persistArrangement]);

  const redo = useCallback((): boolean => {
    const next = redoStack.current.pop();
    if (!next) return false;
    undoStack.current.push({ nodes: nodesRef.current, edges: edgesRef.current });
    setNodes(next.nodes);
    setEdges(next.edges);
    persistArrangement(next.nodes);
    return true;
  }, [persistArrangement]);

  // Undo / redo keys are scoped to this instance's wrapper (focusable via
  // tabIndex) so several diagrams on one page don't all react to one keystroke.
  useEffect(() => {
    if (!interactive) return;
    const el = wrapperRef.current;
    if (!el) return;
    // One chronological history (docs §11): what the reader arranged since
    // the last update first, then — with editing on — the host's own edits.
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (isEditableTarget(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        if (!undo() && editingRef.current) request({ op: 'undo', source: 'key' });
      } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
        e.preventDefault();
        if (!redo() && editingRef.current) request({ op: 'redo', source: 'key' });
      }
    };
    el.addEventListener('keydown', onKeyDown);
    return () => el.removeEventListener('keydown', onKeyDown);
  }, [undo, redo, interactive, request]);

  // Escape clears the highlight (also in read-only embeds). Capture phase:
  // React Flow's node wrapper handles Escape itself (unselect + blur) and the
  // key must still reach us when focus sits on a node or its menu trigger.
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') clearHighlight();
    };
    el.addEventListener('keydown', onKeyDown, true);
    return () => el.removeEventListener('keydown', onKeyDown, true);
  }, [clearHighlight]);

  const memoizedNodeTypes = useMemo(() => nodeTypes, [nodeTypes]);
  const memoizedEdgeTypes = useMemo(() => edgeTypes, [edgeTypes]);

  const [orderedSelectedIds, setOrderedSelectedIds] = useState<string[]>([]);
  const handleSelectionChange = useCallback(
    ({ nodes: sel }: { nodes: DiagramNode[] }) =>
      setOrderedSelectedIds((prev) => {
        const newIds = new Set(sel.map((n) => n.id));
        // Keep previous order for nodes still selected, append newly added ones
        const kept = prev.filter((id) => newIds.has(id));
        const added = sel.filter((n) => !prev.includes(n.id)).map((n) => n.id);
        return [...kept, ...added];
      }),
    [],
  );
  const selectedNodes = useMemo(() => {
    const idSet = new Set(orderedSelectedIds);
    const byId = new Map(nodes.filter((n) => idSet.has(n.id)).map((n) => [n.id, n]));
    return orderedSelectedIds.map((id) => byId.get(id)).filter(Boolean) as DiagramNode[];
  }, [nodes, orderedSelectedIds]);

  // Selection → host (`onSelect` + `specy-diagram:select`): the most recently
  // selected node, or undefined once the selection is empty. Nothing is
  // reported for the initial, empty selection.
  const onSelect = engineOptions.onSelect;
  const lastSelectedRef = useRef<string | null>(null);
  useEffect(() => {
    const last = orderedSelectedIds.length > 0 ? orderedSelectedIds[orderedSelectedIds.length - 1] : null;
    if (last === lastSelectedRef.current) return;
    lastSelectedRef.current = last;
    const node = last ? nodesRef.current.find((n) => n.id === last) : undefined;
    const modelRef = node?.data?.modelRef;
    onSelect?.(modelRef, node);
    wrapperRef.current?.dispatchEvent(
      new CustomEvent('specy-diagram:select', { detail: { modelRef, nodeId: node?.id }, bubbles: true }),
    );
  }, [orderedSelectedIds, onSelect]);

  // Where the selection menu sits: right of the selection's bounding box, in
  // flow coordinates (member positions are parent-relative, hence absolute()).
  const selectionAnchor = useMemo(() => {
    if (selectedNodes.length === 0) return null;
    let minY = Infinity;
    let maxX = -Infinity;
    for (const n of selectedNodes) {
      const p = absolutePosition(n, nodeById);
      const s = effectiveSize(n);
      maxX = Math.max(maxX, p.x + s.width);
      minY = Math.min(minY, p.y);
    }
    return { x: maxX + 8, y: minY };
  }, [selectedNodes, nodeById]);

  const applyEdgeSelection = useCallback(
    (edgeId?: string) =>
      setEdges((currentEdges) =>
        currentEdges.map((edge) => {
          const isSelected = edge.id === edgeId;
          if (edge.selected === isSelected) return edge;
          return { ...edge, selected: isSelected };
        }),
      ),
    [],
  );

  const clearEdgeSelection = useCallback(() => applyEdgeSelection(undefined), [applyEdgeSelection]);

  const handleEdgeClick = useCallback(
    (event: ReactMouseEvent, edge: DiagramEdge) => {
      if (isSyntheticEdgeId(edge.id)) return;
      event.stopPropagation();
      applyEdgeSelection(edge.id);
    },
    [applyEdgeSelection],
  );

  const handleCanvasClick = useCallback(() => {
    clearEdgeSelection();
    clearHighlight();
  }, [clearEdgeSelection, clearHighlight]);
  const handleNodeClick = useCallback(() => clearEdgeSelection(), [clearEdgeSelection]);

  // Navigation: host callback + a bubbling DOM event on the wrapper (reaches
  // the mount container), for hosts that prefer listening to the DOM. Shared
  // by node double-click and the `navigate: true` declared actions.
  const navigateTo = useCallback(
    (nodeId: string) => {
      const node = nodesRef.current.find((n) => n.id === nodeId);
      if (!node) return;
      const modelRef = node.data?.modelRef;
      onNavigate?.(modelRef, node);
      wrapperRef.current?.dispatchEvent(
        new CustomEvent('specy-diagram:navigate', { detail: { modelRef, nodeId }, bubbles: true }),
      );
    },
    [onNavigate],
  );
  const handleNodeDoubleClick = useCallback(
    (_: ReactMouseEvent, node: DiagramNode) => navigateTo(node.id),
    [navigateTo],
  );

  const nodeActionsValue = useMemo<NodeActionsContextValue>(
    () => ({ resolveExtra: resolveActions ?? declaredActionsResolver, navigate: navigateTo, editing, requestEdit, running: !!run, act: actRun, menus }),
    [resolveActions, navigateTo, editing, requestEdit, run, actRun, menus],
  );

  const baseGraph = useMemo<BaseGraph>(
    () => ({ getNodes: () => nodesRef.current, getEdges: () => edgesRef.current }),
    [],
  );

  const handleNodeDragStart = useCallback(() => takeSnapshot(), [takeSnapshot]);

  const handleNodeDragStop = useCallback((_: MouseEvent | TouchEvent, node: DiagramNode) => {
    if (!interactive) return;
    const key = `${storagePrefix}-node-positions`;
    const saved = readRecord(store, key);
    saved[node.id] = node.position;
    writeRecord(store, key, saved);
    // The user has taken over: late measurements no longer re-flow a group.
    reflowedRef.current = new Set();
    freezeLayout();
  }, [store, storagePrefix, interactive, freezeLayout]);

  const handleConnect = useCallback(
    (connection: Connection) =>
      setEdges((currentEdges) =>
        addEdge(
          {
            ...connection,
            selected: false,
          },
          currentEdges,
        ),
      ),
    [],
  );

  const handleReconnect = useCallback(
    (oldEdge: DiagramEdge, newConnection: Connection) => {
      if (isSyntheticEdgeId(oldEdge.id)) return;
      takeSnapshot();
      setEdges((edges) => {
        const updated = reconnectEdge(oldEdge, newConnection, edges);
        const key = `${storagePrefix}-edge-connections`;
        const saved = readRecord(store, key);
        saved[oldEdge.id] = {
          source: newConnection.source,
          target: newConnection.target,
          sourceHandle: newConnection.sourceHandle,
          targetHandle: newConnection.targetHandle,
        };
        writeRecord(store, key, saved);
        return updated;
      });
    },
    [takeSnapshot, store, storagePrefix],
  );

  // Edge click workaround: SVG edges inside pointer-events:none viewport
  // containers don't receive native clicks.  We listen on this instance's
  // wrapper and use elementFromPoint to detect edge interaction paths, then
  // programmatically select the edge and suppress the pane click that
  // would otherwise immediately clear the selection.
  useEffect(() => {
    if (!elementsSelectable) return;
    const container = wrapperRef.current;
    if (!container) return;

    let edgeHitId: string | null = null;
    let forwarding = false;

    const onPointerDown = (e: PointerEvent) => {
      if (forwarding) return;           // guard against re-entry
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      if (!hit) return;
      const edgeG = hit.closest('.react-flow__edge') as SVGGElement | null;
      if (!edgeG) { edgeHitId = null; return; }
      const hitId = edgeG.getAttribute('data-id');
      // Aggregated (synthetic) edges are not selectable.
      edgeHitId = hitId && !isSyntheticEdgeId(hitId) ? hitId : null;
      if (edgeHitId) {
        e.stopPropagation();
        applyEdgeSelection(edgeHitId);
        // Forward the event to the actual hit element so control-point
        // handlers (drag, activate) receive it.
        forwarding = true;
        hit.dispatchEvent(new PointerEvent('pointerdown', {
          clientX: e.clientX, clientY: e.clientY,
          bubbles: true, composed: true,
        }));
        forwarding = false;
      }
    };

    const onClick = (e: MouseEvent) => {
      if (edgeHitId) {
        // Suppress the click so onPaneClick doesn't clear the selection
        e.stopPropagation();
        edgeHitId = null;
      }
    };

    container.addEventListener('pointerdown', onPointerDown, true);
    container.addEventListener('click', onClick, true);
    return () => {
      container.removeEventListener('pointerdown', onPointerDown, true);
      container.removeEventListener('click', onClick, true);
    };
  }, [elementsSelectable, applyEdgeSelection]);

  useEffect(() => {
    if (!interactive) return;
    const el = wrapperRef.current;
    if (!el) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      if (isEditableTarget(event.target)) return;
      if (!graphEdits) {
        // Nodes that are data: Delete asks the host (docs §11), and only with editing on.
        if (!editingRef.current || !editTargetOf) return;
        let sent = false;
        for (const n of nodesRef.current) {
          if (!n.selected) continue;
          const t = editTargetOf(n);
          if (!t) continue;
          request({ op: 'remove', source: 'key', nodeId: n.id, instance: t.instance, ...(t.path ? { path: t.path } : {}) });
          sent = true;
        }
        if (sent) event.preventDefault();
        return;
      }

      const hasSelected = edges.some((edge) => edge.selected);
      if (hasSelected) {
        takeSnapshot();
        setEdges((currentEdges) => currentEdges.filter((edge) => !edge.selected));
        event.preventDefault();
      }
    };
    el.addEventListener('keydown', handleKeyDown);
    return () => el.removeEventListener('keydown', handleKeyDown);
  }, [edges, takeSnapshot, interactive, graphEdits, editTargetOf, request]);

  const showRelayout = autoLayout && !pristine && interactive;
  // The level every group is at, when they all agree (lights the panel button).
  const uniformLevel = useMemo<GroupLevel | null>(() => {
    const levels = new Set(groupIndex.groupIds.map((id) => effectiveLevel(nodeById.get(id), groupLevels)));
    return levels.size === 1 ? [...levels][0] : null;
  }, [groupIndex, nodeById, groupLevels]);

  return (
    <GroupContext.Provider value={groupContextValue}>
      <BaseGraphContext.Provider value={baseGraph}>
        <HighlightContext.Provider value={highlightValue}>
          <NodeActionsContext.Provider value={nodeActionsValue}>
          <EditContext.Provider value={editValue}>
          <RunContext.Provider value={runValue}>
            <div className={`diagram-wrapper${measuring ? ' is-measuring' : ''}`} ref={wrapperRef} tabIndex={0} style={wrapperStyle}>
              {hitClipPath && (
                <svg className="diagram-wrapper__defs" width="0" height="0" aria-hidden="true">
                  <defs>
                    <clipPath id={hitClipId} clipPathUnits="userSpaceOnUse">
                      <path d={hitClipPath} clipRule="evenodd" />
                    </clipPath>
                  </defs>
                </svg>
              )}
              <ReactFlow<DiagramNode, DiagramEdge>
                nodes={display.nodes}
                edges={display.edges}
                nodeTypes={memoizedNodeTypes}
                edgeTypes={memoizedEdgeTypes}
                onNodesChange={handleNodesChange}
                onEdgesChange={handleEdgesChange}
                onConnect={interactive && graphEdits ? handleConnect : undefined}
                onReconnect={interactive && graphEdits ? handleReconnect : undefined}
                reconnectRadius={40}
                onEdgeClick={handleEdgeClick}
                onPaneClick={handleCanvasClick}
                onNodeClick={handleNodeClick}
                onNodeDoubleClick={handleNodeDoubleClick}
                onNodeDragStart={interactive ? handleNodeDragStart : undefined}
                onNodeDragStop={handleNodeDragStop}
                onMoveStart={handleMoveStart}
                onSelectionChange={handleSelectionChange}
                fitView={fitView}
                fitViewOptions={ratioPadding(fitViewOptions ?? { padding: 0.3 })}
                // The diagrams are drawn for a light canvas, whatever the host page's theme.
                forceColorMode="light"
                elevateEdgesOnSelect={false}
                nodesDraggable={interactive}
                nodesConnectable={interactive && graphEdits}
                edgesReconnectable={interactive && graphEdits}
                elementsSelectable={elementsSelectable}
                deleteKeyCode={interactive && graphEdits ? 'Backspace' : null}
                zoomOnScroll={false}
                // Double-click means "navigate" (onNodeDoubleClick). Left on, d3-zoom's
                // own dblclick handler swallows the event on non-draggable nodes
                // (read-only embeds) before React sees it, and zooms instead.
                zoomOnDoubleClick={false}
                panOnScroll={panOnScroll}
                preventScrolling={preventScrolling}
                // Read-only embeds can't move nodes, so plain drag pans the canvas there.
                panOnDrag={!interactive}
                panActivationKeyCode="Space"
                selectionOnDrag={interactive}
                selectionMode={SelectionMode.Full}
                multiSelectionKeyCode={['Control', 'Meta']}
                minZoom={minZoom}
                maxZoom={maxZoom}
                proOptions={{ hideAttribution: true }}>
                <ZoomKeyHandler wrapperRef={wrapperRef} />
                <RefitOnResize wrapperRef={wrapperRef} enabled={fitView && engineOptions.autoHeight === true} options={fitViewOptions} />
                <Background color="#d3d3d3" gap={30} />
                {interactive && selectionAnchor && (
                  <SelectionMenu
                    nodes={selectedNodes}
                    anchor={selectionAnchor}
                    setNodes={setNodesFromMenu}
                    storagePrefix={storagePrefix}
                    takeSnapshot={takeSnapshot}
                  />
                )}
                {(hasGroups || showRelayout) && (
                  <Panel position="top-right" className="group-level-panel">
                    {hasGroups && <span className="group-level-panel__label">Groups</span>}
                    {hasGroups && LEVELS.map((level) => (
                      <button
                        key={level}
                        type="button"
                        className={`group-level-panel__button${uniformLevel === level ? ' is-active' : ''}`}
                        aria-pressed={uniformLevel === level}
                        title={LEVEL_TITLES[level]}
                        onClick={() => setAllLevels(level)}>
                        {level}
                      </button>
                    ))}
                    {showRelayout && (
                      <button
                        type="button"
                        className="group-level-panel__button group-level-panel__button--wide"
                        title="Discard moved and resized nodes and lay the diagram out again (fold levels are kept)"
                        onClick={resetLayout}>
                        Auto layout
                      </button>
                    )}
                  </Panel>
                )}
                {engineOptions.logo !== false && (
                  <Panel position="bottom-left">
                    <img src={specyLogo} alt="Specy" style={{ height: '40px', display: 'block', margin: '8px 12px' }} />
                  </Panel>
                )}
                {children}
              </ReactFlow>
            </div>
          </RunContext.Provider>
          </EditContext.Provider>
          </NodeActionsContext.Provider>
        </HighlightContext.Provider>
      </BaseGraphContext.Provider>
    </GroupContext.Provider>
  );
}

import { useMemo, useCallback, useEffect, useLayoutEffect, useState, useRef } from 'react';
import type { Dispatch, MouseEvent as ReactMouseEvent, ReactNode, RefObject, SetStateAction } from 'react';
import {
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  reconnectEdge,
  Background,
  Connection,
  EdgeTypes,
  NodeTypes,
  Panel,
  ReactFlow,
  SelectionMode,
  useNodesInitialized,
  useReactFlow,
} from '@xyflow/react';
import type { EdgeChange, FitViewOptions, NodeChange } from '@xyflow/react';
import type { Diagram, DiagramNode, DiagramEdge, GroupLevel } from '../types';
import { needsLayout, type Size } from '../layout';
import { hasSavedPositions, layoutDeltaKeys, persistLayout, relayoutBase, seedLayout } from '../utils/auto-layout';
import specyLogo from '../assets/logo/specy-ai-logo-blue-on-white.svg';
import SelectionMenu from './SelectionMenu';
import { useEngineOptions, type FocusTarget } from './EngineOptionsContext';
import { GroupContext, type GroupContextValue } from './GroupContext';
import { BaseGraphContext, type BaseGraph } from './BaseGraphContext';
import { HighlightContext, type HighlightContextValue } from './HighlightContext';
import { NodeActionsContext, type NodeActionsContextValue } from './NodeActionsContext';
import { declaredActionsResolver, type NodeActionsResolver } from '../actions';
import { orderParentsFirst } from '../utils/node-order';
import {
  absolutePosition,
  ancestorsOf,
  autoEdgeSides,
  collectGroups,
  descendantsOf,
  displayStateOf,
  effectiveLevel,
  effectiveSize,
  isSyntheticEdgeId,
  layerNodes,
  projectEdges,
  projectNodes,
  readGroupLevels,
  synthHandles,
  unprojectNode,
  writeGroupLevels,
  type DisplayState,
  type LevelMap,
} from '../utils/group-projection';
import { applyHighlight, type Highlight } from '../utils/highlight';
import './DiagramRenderer.css';

// -- Undo / Redo --------------------------------------------------------------

type Snapshot = { nodes: DiagramNode[]; edges: DiagramEdge[] };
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

/** Give up hiding an auto-laid-out diagram if React Flow never reports it measured. */
const MEASURE_TIMEOUT_MS = 1500;

/** fitView options framing one node (a group is framed with its members). */
function focusFitOptions(nodeId: string, base?: FitViewOptions): FitViewOptions {
  return { ...(base ?? {}), nodes: [{ id: nodeId }], padding: 0.25, maxZoom: 1 };
}

/**
 * Apply the saved localStorage deltas (positions, sizes) to freshly laid-out
 * nodes and make every explicitly sized node dimensioned for React Flow.
 */
function restoreNodes(nodes: DiagramNode[], storagePrefix: string, applySaved: boolean): DiagramNode[] {
  const savedPositions = applySaved
    ? (JSON.parse(localStorage.getItem(`${storagePrefix}-node-positions`) || '{}') as Record<string, { x: number; y: number }>)
    : {};
  const savedSizes = applySaved
    ? (JSON.parse(localStorage.getItem(`${storagePrefix}-node-sizes`) || '{}') as Record<string, { width: number; height: number }>)
    : {};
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
  /** Explicit override; forced to false when `EngineOptions.interactive` is false. */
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
      requestAnimationFrame(() => { void rfFitView(options); });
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
  children,
}: DiagramRendererProps) {
  const engineOptions = useEngineOptions();
  const interactive = engineOptions.interactive !== false;
  const wheelPage = engineOptions.wheel === 'page';
  // Explicit renderer props win over the engine-option defaults.
  const panOnScroll = panOnScrollProp ?? !wheelPage;
  const preventScrolling = wheelPage ? false : panOnScroll;
  const elementsSelectable = interactive && (elementsSelectableProp ?? false);
  const onNavigate = engineOptions.onNavigate;

  const wrapperRef = useRef<HTMLDivElement>(null);

  // Auto layout: a derived diagram ships a `layout` hint and nodes without
  // positions. Renderer Apps that know their node sizes lay out themselves
  // (then every node is positioned and this is off). Otherwise the diagram is
  // seeded here (group-aware, see utils/auto-layout.ts), re-laid-out once
  // React Flow has measured the nodes and again on every fold-level change —
  // while it is *pristine*. The user's first drag / align / resize freezes it:
  // every position is persisted and the diagram behaves like an authored one.
  const autoLayout = useMemo(() => !!diagram.layout && needsLayout(diagram), [diagram]);
  const laidOutNodes = useMemo(
    () => (autoLayout ? seedLayout(diagram, readGroupLevels(storagePrefix)) : diagram.nodes),
    [autoLayout, diagram, storagePrefix],
  );

  // Apply any saved node positions and sizes from localStorage
  const initialNodes = useMemo(() => restoreNodes(laidOutNodes, storagePrefix, true), [laidOutNodes, storagePrefix]);

  const [nodes, setNodes] = useState<DiagramNode[]>(initialNodes);

  // Apply any saved edge connections and control points from localStorage
  const initialEdges = useMemo(() => {
    const connKey = `${storagePrefix}-edge-connections`;
    const savedConns = JSON.parse(localStorage.getItem(connKey) || '{}') as Record<
      string,
      { source: string; target: string; sourceHandle: string | null; targetHandle: string | null }
    >;
    const pointsKey = `${storagePrefix}-edge-points`;
    const savedPoints = JSON.parse(localStorage.getItem(pointsKey) || '{}') as Record<string, unknown[]>;
    return diagram.edges.map((edge) => {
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
  }, [diagram.edges, storagePrefix]);

  const [edges, setEdges] = useState<DiagramEdge[]>(initialEdges);

  // Latest base arrays for callbacks that must not close over render-time values.
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  useEffect(() => { nodesRef.current = nodes; }, [nodes]);
  useEffect(() => { edgesRef.current = edges; }, [edges]);

  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  // -- Groups: fold levels + projection --
  // The base `nodes`/`edges` above never change when a group folds; what
  // React Flow receives is projected from them (see utils/group-projection.ts).
  const [groupLevels, setGroupLevels] = useState<LevelMap>(() => readGroupLevels(storagePrefix));
  const levelsDirty = useRef(false);
  useEffect(() => {
    if (interactive && levelsDirty.current) writeGroupLevels(storagePrefix, groupLevels);
  }, [groupLevels, interactive, storagePrefix]);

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
  const [pristine, setPristine] = useState(() => autoLayout && !hasSavedPositions(storagePrefix));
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
  const { fitView: rfFitView } = useReactFlow();

  const freezeLayout = useCallback(() => {
    if (!pristineRef.current || !interactive) return;
    pristineRef.current = false;
    freezePending.current = true;
    setPristine(false);
  }, [interactive]);

  useEffect(() => {
    if (!freezePending.current || pristine) return;
    freezePending.current = false;
    persistLayout(storagePrefix, nodes);
  }, [nodes, pristine, storagePrefix]);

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

  // Opening a group (level 2 or 3) opens its enclosing groups fully: inside a
  // folded or level-2 parent it would still be drawn as a folded box.
  const setLevel = useCallback((groupId: string, level: GroupLevel) => {
    levelsDirty.current = true;
    userMovedRef.current = false;
    focusTargetRef.current = null;
    setGroupLevels((prev) => {
      const next: LevelMap = { ...prev, [groupId]: level };
      if (level > 1) {
        const base = nodesRef.current;
        const byId = new Map(base.map((n) => [n.id, n]));
        for (const a of ancestorsOf(groupId, collectGroups(base).parentOf)) {
          if (effectiveLevel(byId.get(a), prev) < 3) next[a] = 3;
        }
      }
      const same = Object.keys(next).every((k) => prev[k] === next[k]);
      return same ? prev : next;
    });
    if (level === 1) deselectMembers([groupId]);
  }, [deselectMembers]);

  const setAllLevels = useCallback((level: GroupLevel) => {
    const ids = collectGroups(nodesRef.current).groupIds;
    if (ids.length === 0) return;
    levelsDirty.current = true;
    userMovedRef.current = false;
    focusTargetRef.current = null;
    setGroupLevels((prev) => {
      const next = { ...prev };
      for (const id of ids) next[id] = level;
      return next;
    });
    if (level === 1) deselectMembers(ids);
  }, [deselectMembers]);

  const groupContextValue = useMemo<GroupContextValue>(() => ({
    levels: groupLevels,
    groupIds: groupIndex.groupIds,
    isGroup: (id) => groupIndex.childrenOf.has(id),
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
  }), [groupLevels, groupIndex, nodeById, displayState, setLevel, setAllLevels, interactive]);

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
  const display = useMemo(
    () => applyHighlight(layeredNodes, projectedEdges, highlight),
    [layeredNodes, projectedEdges, highlight],
  );

  // React Flow reports changes against the *projected* arrays; route them to
  // the base state. `replace` items are un-projected, changes to synthetic
  // `agg:` edges are dropped, and a resize refreshes the node's synthetic
  // handles (otherwise edges keep attaching at the pre-resize midpoints).
  // Measurements of leaves drawn in full feed the auto layout; a user resize
  // freezes it.
  const handleNodesChange = useCallback((changes: NodeChange<DiagramNode>[]) => {
    let measuredChanged = false;
    let userResized = false;
    for (const c of changes) {
      if (c.type !== 'dimensions' || !c.dimensions) continue;
      if (c.setAttributes) {
        userResized = true;
        continue;
      }
      if (displayStateRef.current.get(c.id) !== 'full' || groupIndexRef.current.childrenOf.has(c.id)) continue;
      const prev = fullSizesRef.current.get(c.id);
      const { width, height } = c.dimensions;
      if (!prev || Math.abs(prev.width - width) > 0.5 || Math.abs(prev.height - height) > 0.5) {
        fullSizesRef.current.set(c.id, { width, height });
        measuredChanged = true;
      }
    }
    if (measuredChanged && pristineRef.current) setMeasureVersion((v) => v + 1);
    if (userResized) freezeLayout();
    setNodes((base) => {
      const byId = new Map(base.map((n) => [n.id, n]));
      const safe = changes.map((c) => {
        if (c.type !== 'replace') return c;
        const current = byId.get(c.id);
        return current ? { ...c, item: unprojectNode(c.item, current) } : c;
      });
      let next = applyNodeChanges(safe, base);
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
  }, [freezeLayout]);

  // Re-layout while pristine: once React Flow has measured every drawn node,
  // after every fold-level change and whenever a drawn leaf's measured size
  // changes (newly unfolded members, web fonts landing). Layout effect: the
  // seed arrangement is replaced before it is painted.
  const nodesInitialized = useNodesInitialized();
  useLayoutEffect(() => {
    if (!autoLayout || !pristine || !nodesInitialized) return;
    const measure = (n: DiagramNode) => fullSizesRef.current.get(n.id);
    setNodes((base) => relayoutBase(base, diagram, groupLevels, measure));
    if (!fitView) {
      if (measuring) requestAnimationFrame(() => setMeasuring(false));
    } else if (!userMovedRef.current || measuring) {
      const focusId = focusTargetRef.current;
      requestAnimationFrame(() => {
        const options = focusId ? focusFitOptions(focusId, fitViewOptions) : (fitViewOptions ?? { padding: 0.3 });
        void rfFitView(options).then(() => setMeasuring(false));
      });
    }
  }, [autoLayout, pristine, nodesInitialized, groupLevels, measureVersion, diagram, measuring, fitView, rfFitView, fitViewOptions]);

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
    for (const key of layoutDeltaKeys(storagePrefix)) localStorage.removeItem(key);
    const measuredById = new Map(nodesRef.current.map((n) => [n.id, n.measured]));
    const seeded = restoreNodes(seedLayout(diagram, groupLevels), storagePrefix, false);
    setNodes(seeded.map((n) => {
      const measured = measuredById.get(n.id);
      return measured && !n.measured ? { ...n, measured } : n;
    }));
    setEdges(diagram.edges);
    userMovedRef.current = false;
    focusTargetRef.current = null;
    pristineRef.current = true;
    setPristine(true);
  }, [diagram, groupLevels, storagePrefix]);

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
  const groupLevelsRef = useRef(groupLevels);
  useEffect(() => { groupLevelsRef.current = groupLevels; }, [groupLevels]);
  const requestFocus = useCallback((target: FocusTarget): boolean => {
    const base = nodesRef.current;
    const node = typeof target === 'string'
      ? base.find((n) => n.id === target)
      : base.find((n) => n.data?.modelRef?.elementId === target.elementId);
    if (!node) return false;
    const byId = new Map(base.map((n) => [n.id, n]));
    const levels = groupLevelsRef.current;
    const raise: LevelMap = {};
    ancestorsOf(node.id, collectGroups(base).parentOf).forEach((a, i) => {
      const need: GroupLevel = i === 0 ? 2 : 3;
      if (effectiveLevel(byId.get(a), levels) < need) raise[a] = need;
    });
    if (Object.keys(raise).length > 0) {
      levelsDirty.current = true;
      setGroupLevels((prev) => ({ ...prev, ...raise }));
    }
    setNodes((ns) => ns.map((n) => (!!n.selected === (n.id === node.id) ? n : { ...n, selected: n.id === node.id })));
    setEdges((es) => (es.some((e) => e.selected) ? es.map((e) => (e.selected ? { ...e, selected: false } : e)) : es));
    focusTargetRef.current = node.id;
    userMovedRef.current = false;
    if (fitView) {
      requestAnimationFrame(() => { void rfFitView({ ...focusFitOptions(node.id, fitViewOptions), duration: 300 }); });
    }
    return true;
  }, [fitView, fitViewOptions, rfFitView]);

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
      requestAnimationFrame(() => { void rfFitView(focusFitOptions(focusId, fitViewOptions)); });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fitView, fitViewOptions, rfFitView]);

  const focusChannel = engineOptions.focusChannel;
  useEffect(() => (focusChannel ? focusChannel.attach(requestFocus) : undefined), [focusChannel, requestFocus]);

  const handleEdgesChange = useCallback((changes: EdgeChange<DiagramEdge>[]) => {
    const real = changes.filter((c) => c.type === 'add' || !isSyntheticEdgeId(c.id));
    if (real.length > 0) setEdges((base) => applyEdgeChanges(real, base));
  }, []);

  // -- Undo / Redo stacks --
  const undoStack = useRef<Snapshot[]>([]);
  const redoStack = useRef<Snapshot[]>([]);

  const takeSnapshot = useCallback(() => {
    undoStack.current = [...undoStack.current.slice(-(MAX_HISTORY - 1)), { nodes, edges }];
    redoStack.current = [];
  }, [nodes, edges]);

  const undo = useCallback(() => {
    const prev = undoStack.current.pop();
    if (!prev) return;
    redoStack.current.push({ nodes, edges });
    setNodes(prev.nodes);
    setEdges(prev.edges);
  }, [nodes, edges]);

  const redo = useCallback(() => {
    const next = redoStack.current.pop();
    if (!next) return;
    undoStack.current.push({ nodes, edges });
    setNodes(next.nodes);
    setEdges(next.edges);
  }, [nodes, edges]);

  // Undo / redo keys are scoped to this instance's wrapper (focusable via
  // tabIndex) so several diagrams on one page don't all react to one keystroke.
  useEffect(() => {
    if (!interactive) return;
    const el = wrapperRef.current;
    if (!el) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (isEditableTarget(e.target)) return;
      if (e.key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (e.key === 'y' || (e.key === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
    };
    el.addEventListener('keydown', onKeyDown);
    return () => el.removeEventListener('keydown', onKeyDown);
  }, [undo, redo, interactive]);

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
    () => ({ resolveExtra: resolveActions ?? declaredActionsResolver, navigate: navigateTo }),
    [resolveActions, navigateTo],
  );

  const baseGraph = useMemo<BaseGraph>(
    () => ({ getNodes: () => nodesRef.current, getEdges: () => edgesRef.current }),
    [],
  );

  const handleNodeDragStop = useCallback((_: ReactMouseEvent, node: DiagramNode) => {
    if (!interactive) return;
    const key = `${storagePrefix}-node-positions`;
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    saved[node.id] = node.position;
    localStorage.setItem(key, JSON.stringify(saved));
    freezeLayout();
  }, [storagePrefix, interactive, freezeLayout]);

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
        const saved = JSON.parse(localStorage.getItem(key) || '{}');
        saved[oldEdge.id] = {
          source: newConnection.source,
          target: newConnection.target,
          sourceHandle: newConnection.sourceHandle,
          targetHandle: newConnection.targetHandle,
        };
        localStorage.setItem(key, JSON.stringify(saved));
        return updated;
      });
    },
    [takeSnapshot, storagePrefix],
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

      const hasSelected = edges.some((edge) => edge.selected);
      if (hasSelected) {
        takeSnapshot();
        setEdges((currentEdges) => currentEdges.filter((edge) => !edge.selected));
        event.preventDefault();
      }
    };
    el.addEventListener('keydown', handleKeyDown);
    return () => el.removeEventListener('keydown', handleKeyDown);
  }, [edges, takeSnapshot, interactive]);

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
            <div className={`diagram-wrapper${measuring ? ' is-measuring' : ''}`} ref={wrapperRef} tabIndex={0} style={{ outline: 'none' }}>
              <ReactFlow<DiagramNode, DiagramEdge>
                nodes={display.nodes}
                edges={display.edges}
                nodeTypes={memoizedNodeTypes}
                edgeTypes={memoizedEdgeTypes}
                onNodesChange={handleNodesChange}
                onEdgesChange={handleEdgesChange}
                onConnect={interactive ? handleConnect : undefined}
                onReconnect={interactive ? handleReconnect : undefined}
                reconnectRadius={40}
                onEdgeClick={handleEdgeClick}
                onPaneClick={handleCanvasClick}
                onNodeClick={handleNodeClick}
                onNodeDoubleClick={handleNodeDoubleClick}
                onNodeDragStop={handleNodeDragStop}
                onMoveStart={handleMoveStart}
                onSelectionChange={handleSelectionChange}
                fitView={fitView}
                fitViewOptions={fitViewOptions ?? { padding: 0.3 }}
                nodesDraggable={interactive}
                nodesConnectable={interactive}
                edgesReconnectable={interactive}
                elementsSelectable={elementsSelectable}
                deleteKeyCode={interactive ? 'Backspace' : null}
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
          </NodeActionsContext.Provider>
        </HighlightContext.Provider>
      </BaseGraphContext.Provider>
    </GroupContext.Provider>
  );
}

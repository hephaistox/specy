import { useMemo, useCallback, useEffect, useState, useRef } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactNode, RefObject } from 'react';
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
  useReactFlow,
} from '@xyflow/react';
import type { EdgeChange, FitViewOptions, NodeChange } from '@xyflow/react';
import type { Diagram, DiagramNode, DiagramEdge, GroupLevel } from '../types';
import { layoutDiagram, needsLayout } from '../layout';
import specyLogo from '../assets/logo/specy-ai-logo-blue-on-white.svg';
import SelectionMenu from './SelectionMenu';
import { useEngineOptions } from './EngineOptionsContext';
import { GroupContext, type GroupContextValue } from './GroupContext';
import { BaseGraphContext, type BaseGraph } from './BaseGraphContext';
import { HighlightContext, type HighlightContextValue } from './HighlightContext';
import { NodeActionsContext, type NodeActionsContextValue } from './NodeActionsContext';
import { declaredActionsResolver, type NodeActionsResolver } from '../actions';
import { orderParentsFirst } from '../utils/node-order';
import {
  absolutePosition,
  collectGroups,
  effectiveLevel,
  effectiveSize,
  isSyntheticEdgeId,
  projectEdges,
  projectNodes,
  readGroupLevels,
  synthHandles,
  unprojectNode,
  writeGroupLevels,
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

  // Generic layout fallback: a derived diagram may ship a `layout` hint and
  // nodes without positions. Renderer Apps usually lay out themselves (they
  // know their node sizes); when every node already has a position this is a
  // no-op. Saved localStorage positions still override computed ones below.
  const laidOutDiagram = useMemo(
    () => (diagram.layout && needsLayout(diagram) ? layoutDiagram(diagram, diagram.layout).diagram : diagram),
    [diagram],
  );

  // Apply any saved node positions and sizes from localStorage
  const initialNodes = useMemo(() => {
    const posKey = `${storagePrefix}-node-positions`;
    const savedPositions = JSON.parse(localStorage.getItem(posKey) || '{}') as Record<
      string,
      { x: number; y: number }
    >;
    const sizeKey = `${storagePrefix}-node-sizes`;
    const savedSizes = JSON.parse(localStorage.getItem(sizeKey) || '{}') as Record<
      string,
      { width: number; height: number }
    >;
    const restored = laidOutDiagram.nodes.map((node) => {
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
  }, [laidOutDiagram.nodes, storagePrefix]);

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

  // Hidden (folded) members would otherwise stay selected and keep feeding
  // the selection menu.
  const deselectMembers = useCallback((groupIds: string[]) => {
    const members = new Set<string>();
    for (const n of nodesRef.current) {
      if (n.parentId && groupIds.includes(n.parentId)) members.add(n.id);
    }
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

  const setLevel = useCallback((groupId: string, level: GroupLevel) => {
    levelsDirty.current = true;
    setGroupLevels((prev) => (prev[groupId] === level ? prev : { ...prev, [groupId]: level }));
    if (level === 1) deselectMembers([groupId]);
  }, [deselectMembers]);

  const setAllLevels = useCallback((level: GroupLevel) => {
    const ids = collectGroups(nodesRef.current).groupIds;
    if (ids.length === 0) return;
    levelsDirty.current = true;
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
    getLevelOf: (id) => {
      const node = nodeById.get(id);
      if (!node) return 3;
      if (groupIndex.childrenOf.has(id)) return effectiveLevel(node, groupLevels);
      if (node.parentId) return effectiveLevel(nodeById.get(node.parentId), groupLevels);
      return 3;
    },
    setLevel,
    setAllLevels,
    interactive,
  }), [groupLevels, groupIndex, nodeById, setLevel, setAllLevels, interactive]);

  // -- Highlight (transient view state from the node action menu) --
  const [highlight, setHighlight] = useState<Highlight>(null);
  const clearHighlight = useCallback(() => setHighlight(null), []);
  const highlightValue = useMemo<HighlightContextValue>(
    () => ({ highlight, setHighlight, clearHighlight }),
    [highlight, clearHighlight],
  );

  const projectedNodes = useMemo(() => projectNodes(nodes, groupLevels), [nodes, groupLevels]);
  const projectedEdges = useMemo(() => projectEdges(edges, nodes, groupLevels), [edges, nodes, groupLevels]);
  const display = useMemo(
    () => applyHighlight(projectedNodes, projectedEdges, highlight),
    [projectedNodes, projectedEdges, highlight],
  );

  // React Flow reports changes against the *projected* arrays; route them to
  // the base state. `replace` items are un-projected, changes to synthetic
  // `agg:` edges are dropped, and a resize refreshes the node's synthetic
  // handles (otherwise edges keep attaching at the pre-resize midpoints).
  const handleNodesChange = useCallback((changes: NodeChange<DiagramNode>[]) => {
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
  }, []);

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
  }, [storagePrefix, interactive]);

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

  return (
    <GroupContext.Provider value={groupContextValue}>
      <BaseGraphContext.Provider value={baseGraph}>
        <HighlightContext.Provider value={highlightValue}>
          <NodeActionsContext.Provider value={nodeActionsValue}>
            <div className="diagram-wrapper" ref={wrapperRef} tabIndex={0} style={{ outline: 'none' }}>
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
                    setNodes={setNodes}
                    storagePrefix={storagePrefix}
                    takeSnapshot={takeSnapshot}
                  />
                )}
                {hasGroups && (
                  <Panel position="top-right" className="group-level-panel">
                    <span className="group-level-panel__label">Groups</span>
                    {LEVELS.map((level) => (
                      <button
                        key={level}
                        type="button"
                        className="group-level-panel__button"
                        title={LEVEL_TITLES[level]}
                        onClick={() => setAllLevels(level)}>
                        {level}
                      </button>
                    ))}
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

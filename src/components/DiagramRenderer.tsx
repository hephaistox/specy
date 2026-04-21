import { useMemo, useCallback, useEffect, useState, useRef } from 'react';
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import {
  addEdge,
  reconnectEdge,
  Background,
  Connection,
  EdgeTypes,
  NodeTypes,
  Panel,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  useReactFlow,
} from '@xyflow/react';
import type { Diagram, DiagramNode, DiagramEdge } from '../types';
import specyLogo from '../assets/logo/specy-ai-logo-blue-on-white.svg';
import SelectionMenu from './SelectionMenu';

// -- Undo / Redo --------------------------------------------------------------

type Snapshot = { nodes: DiagramNode[]; edges: DiagramEdge[] };
const MAX_HISTORY = 50;

// -- Styling ----------------------------------------------------------------

// (Edge styling is now owned by each diagram's edge component.)

// -- Zoom handler (Cmd+scroll / trackpad pinch) -----------------------------

const ZoomKeyHandler = ({ containerId }: { containerId: string }) => {
  const { zoomIn, zoomOut } = useReactFlow();
  useEffect(() => {
    const el = document.getElementById(containerId);
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.metaKey && !e.ctrlKey) return;
      e.preventDefault();
      if (e.deltaY < 0) zoomIn({ duration: 100 });
      else zoomOut({ duration: 100 });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomIn, zoomOut, containerId]);
  return null;
};

// -- DiagramRenderer --------------------------------------------------------

type DiagramRendererProps = {
  diagram: Diagram;
  containerId?: string;
  panOnScroll?: boolean;
  nodeTypes: NodeTypes;
  edgeTypes: EdgeTypes;
  storagePrefix?: string;
  elementsSelectable?: boolean;
  fitView?: boolean;
  children?: ReactNode;
};

export default function DiagramRenderer({
  diagram,
  containerId = 'root',
  panOnScroll = true,
  nodeTypes,
  edgeTypes,
  storagePrefix = 'diagram',
  elementsSelectable = false,
  fitView = true,
  children,
}: DiagramRendererProps) {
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
    return diagram.nodes.map((node) => {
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
      // layer skips nodes that aren't marked as dimensioned.
      const rawW = result.style?.width;
      const rawH = result.style?.height;
      const w = typeof rawW === 'number' ? rawW : typeof rawW === 'string' ? parseFloat(rawW) : undefined;
      const h = typeof rawH === 'number' ? rawH : typeof rawH === 'string' ? parseFloat(rawH) : undefined;
      if (typeof w === 'number' && !Number.isNaN(w) && typeof h === 'number' && !Number.isNaN(h)) {
        // Pre-populate handles array so edges can render before the per-node
        // ResizeObserver measures handle positions. Without a `handles` prop,
        // React Flow's edge renderer skips edges until `internals.handleBounds`
        // is populated by measurement — which doesn't reliably happen in all
        // embed contexts (e.g. Hugo SSR rehydration).
        const makeHandle = (id: string, type: 'source' | 'target', pos: Position, x: number, y: number) => ({
          id, type, position: pos, x, y, width: 1, height: 1,
        });
        const handles = [
          makeHandle('source-top',    'source', Position.Top,    w / 2, 0),
          makeHandle('source-right',  'source', Position.Right,  w,     h / 2),
          makeHandle('source-bottom', 'source', Position.Bottom, w / 2, h),
          makeHandle('source-left',   'source', Position.Left,   0,     h / 2),
          makeHandle('target-top',    'target', Position.Top,    w / 2, 0),
          makeHandle('target-right',  'target', Position.Right,  w,     h / 2),
          makeHandle('target-bottom', 'target', Position.Bottom, w / 2, h),
          makeHandle('target-left',   'target', Position.Left,   0,     h / 2),
        ];
        result = { ...result, width: w, height: h, handles };
      }
      return result;
    });
  }, [diagram.nodes, storagePrefix]);

  const [nodes, setNodes, onNodesChange] = useNodesState<DiagramNode>(initialNodes);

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

  const [edges, setEdges, onEdgesChange] = useEdgesState<DiagramEdge>(initialEdges);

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
  }, [nodes, edges, setNodes, setEdges]);

  const redo = useCallback(() => {
    const next = redoStack.current.pop();
    if (!next) return;
    undoStack.current.push({ nodes, edges });
    setNodes(next.nodes);
    setEdges(next.edges);
  }, [nodes, edges, setNodes, setEdges]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (e.key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (e.key === 'y' || (e.key === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [undo, redo]);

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

  const applyEdgeSelection = useCallback(
    (edgeId?: string) =>
      setEdges((currentEdges) =>
        currentEdges.map((edge) => {
          const isSelected = edge.id === edgeId;
          if (edge.selected === isSelected) return edge;
          return { ...edge, selected: isSelected };
        }),
      ),
    [setEdges],
  );

  const clearEdgeSelection = useCallback(() => applyEdgeSelection(undefined), [applyEdgeSelection]);

  const handleEdgeClick = useCallback(
    (event: ReactMouseEvent, edge: DiagramEdge) => {
      event.stopPropagation();
      applyEdgeSelection(edge.id);
    },
    [applyEdgeSelection],
  );

  const handleCanvasClick = useCallback(() => clearEdgeSelection(), [clearEdgeSelection]);
  const handleNodeClick = useCallback(() => clearEdgeSelection(), [clearEdgeSelection]);


  const handleNodeDragStop = useCallback((_: ReactMouseEvent, node: DiagramNode) => {
    const key = `${storagePrefix}-node-positions`;
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    saved[node.id] = node.position;
    localStorage.setItem(key, JSON.stringify(saved));
  }, [storagePrefix]);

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
    [setEdges],
  );

  const handleReconnect = useCallback(
    (oldEdge: DiagramEdge, newConnection: Connection) => {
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
    [takeSnapshot, setEdges, storagePrefix],
  );

  // Edge click workaround: SVG edges inside pointer-events:none viewport
  // containers don't receive native clicks.  We listen on the container
  // and use elementFromPoint to detect edge interaction paths, then
  // programmatically select the edge and suppress the pane click that
  // would otherwise immediately clear the selection.
  useEffect(() => {
    if (!elementsSelectable) return;
    const container = document.getElementById(containerId);
    if (!container) return;

    let edgeHitId: string | null = null;
    let forwarding = false;

    const onPointerDown = (e: PointerEvent) => {
      if (forwarding) return;           // guard against re-entry
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      if (!hit) return;
      const edgeG = hit.closest('.react-flow__edge') as SVGGElement | null;
      if (!edgeG) { edgeHitId = null; return; }
      edgeHitId = edgeG.getAttribute('data-id');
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
  }, [elementsSelectable, containerId, applyEdgeSelection]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;

      const hasSelected = edges.some((edge) => edge.selected);
      if (hasSelected) {
        takeSnapshot();
        setEdges((currentEdges) => currentEdges.filter((edge) => !edge.selected));
        event.preventDefault();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [edges, setEdges, takeSnapshot]);

  return (
    <div className="diagram-wrapper">
      <ReactFlow<DiagramNode, DiagramEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={memoizedNodeTypes}
        edgeTypes={memoizedEdgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={handleConnect}
        onReconnect={handleReconnect}
        reconnectRadius={40}
        onEdgeClick={handleEdgeClick}
        onPaneClick={handleCanvasClick}
        onNodeClick={handleNodeClick}
        onNodeDragStop={handleNodeDragStop}
        onSelectionChange={handleSelectionChange}
        fitView={fitView}
        fitViewOptions={{ padding: 0.3 }}
        nodesDraggable
        elementsSelectable={elementsSelectable}
        zoomOnScroll={false}
        panOnScroll={panOnScroll}
        preventScrolling={panOnScroll}
        panOnDrag={false}
        panActivationKeyCode="Space"
        selectionOnDrag={true}
        selectionMode="full"
        multiSelectionKeyCode={['Control', 'Meta']}
        proOptions={{ hideAttribution: true }}>
        <ZoomKeyHandler containerId={containerId} />
        <Background color="#d3d3d3" gap={30} />
        <SelectionMenu nodes={selectedNodes} storagePrefix={storagePrefix} takeSnapshot={takeSnapshot} />
        <Panel position="bottom-left">
          <img src={specyLogo} alt="Specy" style={{ height: '40px', display: 'block', margin: '8px 12px' }} />
        </Panel>
        {children}
      </ReactFlow>
    </div>
  );
}

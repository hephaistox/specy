import { useMemo, useCallback, useState, useEffect, useRef, type ChangeEvent } from 'react';
import { NodeResizer, useReactFlow, type NodeTypes, type EdgeTypes, type NodeProps, type ResizeDragEvent, type ResizeParams } from '@xyflow/react';
import DiagramRenderer from './components/DiagramRenderer';
import EntityRelationNode from './components/EntityRelationNode';
import EntityRelationEdge from './components/EntityRelationEdge';
import Toast from './components/Toast';
import { entityRelationAppState } from './entity-relation-data';
import type { Diagram, Model } from './types';
import './EntityRelationApp.css';

const STORAGE_PREFIX = 'entity-relation';
const MODEL_KEY = `${STORAGE_PREFIX}-model`;
const DIAGRAM_KEY = `${STORAGE_PREFIX}-diagram`;
const DELTA_KEYS = [
  `${STORAGE_PREFIX}-node-positions`,
  `${STORAGE_PREFIX}-node-sizes`,
  `${STORAGE_PREFIX}-edge-connections`,
  `${STORAGE_PREFIX}-edge-points`,
];
const IMPORTED_EVENT = 'entity-relation:imported';
const RESET_EVENT = 'entity-relation:reset';

const ACCENT = '#F65D60';

function FrameNode({ data, id }: NodeProps) {
  const name = (data?.name as string) ?? '';
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const { getNodes, getEdges } = useReactFlow();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, { capture: true });
    return () => window.removeEventListener('pointerdown', onPointerDown, { capture: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const handleResizeEnd = useCallback(
    (_: ResizeDragEvent, { width, height }: ResizeParams) => {
      const key = 'entity-relation-node-sizes';
      const saved = JSON.parse(localStorage.getItem(key) || '{}');
      saved[id] = { width, height };
      localStorage.setItem(key, JSON.stringify(saved));
    },
    [id],
  );

  const handleExport = useCallback(() => {
    const storedModel = localStorage.getItem(MODEL_KEY);
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      model: storedModel ? JSON.parse(storedModel) : entityRelationAppState.models[0],
      diagram: { nodes: getNodes(), edges: getEdges() },
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'diagram-export.json';
    a.click();
    URL.revokeObjectURL(url);
    setOpen(false);
  }, [getNodes, getEdges]);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleImportClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleClearModifications = useCallback(() => {
    [MODEL_KEY, DIAGRAM_KEY, ...DELTA_KEYS].forEach((k) => localStorage.removeItem(k));
    window.dispatchEvent(new CustomEvent(RESET_EVENT, { detail: { success: true } }));
    setOpen(false);
  }, []);

  const handleFileChange = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const payload = JSON.parse(text);
      const model = payload?.model;
      const diagram = payload?.diagram;
      if (
        !model || !Array.isArray(model.elements) || !Array.isArray(model.relations) ||
        !diagram || !Array.isArray(diagram.nodes) || !Array.isArray(diagram.edges)
      ) {
        throw new Error('missing model/diagram fields');
      }
      localStorage.setItem(MODEL_KEY, JSON.stringify(model));
      localStorage.setItem(DIAGRAM_KEY, JSON.stringify(diagram));
      DELTA_KEYS.forEach((k) => localStorage.removeItem(k));
      window.dispatchEvent(
        new CustomEvent(IMPORTED_EVENT, { detail: { filename: file.name, success: true } }),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown error';
      window.dispatchEvent(
        new CustomEvent(IMPORTED_EVENT, {
          detail: { filename: file.name, success: false, error: message },
        }),
      );
    } finally {
      setOpen(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }, []);

  return (
    <>
      <NodeResizer
        lineClassName="node-shell__resize-line"
        handleClassName="node-shell__resize-handle"
        onResizeEnd={handleResizeEnd}
        isVisible={true}
        minWidth={200}
        minHeight={100}
      />
      <div className="er-frame">
        <div className="er-frame__header">
          <div className="er-frame__title">{name}</div>
          <div
            ref={menuRef}
            className="nodrag nopan er-frame__menu"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}>
            <button
              className="er-frame__menu-trigger"
              title="Diagram actions"
              onClick={() => setOpen((o) => !o)}>
              ···
            </button>
            {open && (
              <div className="er-frame__dropdown">
                <button className="er-frame__dropdown-item" onClick={handleImportClick}>
                  Import from JSON
                </button>
                <button className="er-frame__dropdown-item" onClick={handleExport}>
                  Export as JSON
                </button>
                <button className="er-frame__dropdown-item" onClick={handleClearModifications}>
                  Clear modifications
                </button>
              </div>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              style={{ display: 'none' }}
              onChange={handleFileChange}
            />
          </div>
        </div>
      </div>
    </>
  );
}

function loadDiagramFromStorageOr(fallback: Diagram): Diagram {
  const raw = localStorage.getItem(DIAGRAM_KEY);
  if (raw) {
    try {
      return JSON.parse(raw) as Diagram;
    } catch {
      // fall through to fallback
    }
  }
  return fallback;
}

type EntityRelationAppProps = {
  /** When provided, seeds the initial diagram state (overriding the hardcoded fallback). */
  diagram?: Diagram;
  /** Part of the uniform renderer prop contract; currently unused beyond provenance. */
  model?: Model;
  containerId?: string;
  fitView?: boolean;
};

export default function EntityRelationApp({
  diagram: diagramProp,
  containerId = 'er-root',
  fitView = true,
}: EntityRelationAppProps = {}) {
  const initialDiagram = diagramProp ?? entityRelationAppState.diagrams[0];
  const [diagram, setDiagram] = useState<Diagram>(() =>
    loadDiagramFromStorageOr(initialDiagram),
  );
  const [reloadKey, setReloadKey] = useState(0);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  useEffect(() => {
    const onImported = (e: Event) => {
      const { filename, success, error } = (e as CustomEvent<{
        filename: string;
        success: boolean;
        error?: string;
      }>).detail;
      if (success) {
        setDiagram(loadDiagramFromStorageOr(initialDiagram));
        setReloadKey((k) => k + 1);
        setToastMsg(`File ${filename} imported`);
      } else {
        setToastMsg(`Import failed for ${filename}: ${error ?? 'unknown error'}`);
      }
    };
    window.addEventListener(IMPORTED_EVENT, onImported);
    return () => window.removeEventListener(IMPORTED_EVENT, onImported);
  }, [initialDiagram]);

  useEffect(() => {
    const onReset = () => {
      setDiagram(initialDiagram);
      setReloadKey((k) => k + 1);
      setToastMsg('Modifications cleared');
    };
    window.addEventListener(RESET_EVENT, onReset);
    return () => window.removeEventListener(RESET_EVENT, onReset);
  }, [initialDiagram]);

  const dismissToast = useCallback(() => setToastMsg(null), []);

  const nodeTypes: NodeTypes = useMemo(
    () => ({ 'er-concept': EntityRelationNode, 'er-frame': FrameNode }),
    [],
  );
  const edgeTypes: EdgeTypes = useMemo(
    () => ({ 'er-edge': EntityRelationEdge }),
    [],
  );

  return (
    <>
      {/* Standalone SVG for marker defs — ReactFlow children land in a div, not the SVG */}
      <svg width="0" height="0" style={{ position: 'absolute', overflow: 'hidden' }}>
        <defs>
          <marker
            id="er-arrow"
            viewBox="0 0 10 10"
            refX="10"
            refY="5"
            markerWidth="3"
            markerHeight="3"
            orient="auto">
            <path d="M 0 0 L 10 5 L 0 10 z" fill={ACCENT} />
          </marker>
          <marker
            id="er-open-arrow"
            viewBox="0 0 10 10"
            refX="10"
            refY="5"
            markerWidth="3"
            markerHeight="3"
            orient="auto">
            <path d="M 0 0 L 10 5 L 0 10" fill="none" stroke={ACCENT} strokeWidth="1.5" />
          </marker>
        </defs>
      </svg>
      <DiagramRenderer
        key={reloadKey}
        diagram={diagram}
        containerId={containerId}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        storagePrefix={STORAGE_PREFIX}
        fitView={fitView}
        elementsSelectable
        panOnScroll={false}
      />
      <Toast message={toastMsg} onDismiss={dismissToast} />
    </>
  );
}

import { createContext, useContext, useMemo, useCallback, useState, useEffect, useRef, type ChangeEvent } from 'react';
import { NodeResizer, useReactFlow, type NodeTypes, type EdgeTypes, type NodeProps, type ResizeDragEvent, type ResizeParams } from '@xyflow/react';
import DiagramRenderer from './components/DiagramRenderer';
import EntityRelationNode from './components/EntityRelationNode';
import EntityRelationEdge from './components/EntityRelationEdge';
import Toast from './components/Toast';
import { entityRelationAppState } from './entity-relation-data';
import type { Diagram, Model } from './types';
import {
  DEFAULT_STORAGE_PREFIX,
  StoragePrefixContext,
  useStoragePrefix,
} from './components/StoragePrefixContext';
import './EntityRelationApp.css';

const ACCENT = '#F65D60';

type StorageKeys = {
  modelKey: string;
  diagramKey: string;
  deltaKeys: string[];
  importedEvent: string;
  resetEvent: string;
};

function buildStorageKeys(prefix: string): StorageKeys {
  return {
    modelKey: `${prefix}-model`,
    diagramKey: `${prefix}-diagram`,
    deltaKeys: [
      `${prefix}-node-positions`,
      `${prefix}-node-sizes`,
      `${prefix}-edge-connections`,
      `${prefix}-edge-points`,
    ],
    importedEvent: `${prefix}:imported`,
    resetEvent: `${prefix}:reset`,
  };
}

// Model the app was seeded with — export fallback when nothing has been imported yet.
const SeedModelContext = createContext<Model>(entityRelationAppState.models[0]);

function FrameNode({ data, id }: NodeProps) {
  const name = (data?.name as string) ?? '';
  const seedModel = useContext(SeedModelContext);
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const { getNodes, getEdges } = useReactFlow();
  const storagePrefix = useStoragePrefix();
  const keys = useMemo(() => buildStorageKeys(storagePrefix), [storagePrefix]);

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
      const key = `${storagePrefix}-node-sizes`;
      const saved = JSON.parse(localStorage.getItem(key) || '{}');
      saved[id] = { width, height };
      localStorage.setItem(key, JSON.stringify(saved));
    },
    [id, storagePrefix],
  );

  const handleExport = useCallback(() => {
    const storedModel = localStorage.getItem(keys.modelKey);
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      model: storedModel ? JSON.parse(storedModel) : seedModel,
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
  }, [getNodes, getEdges, keys.modelKey, seedModel]);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleImportClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleClearModifications = useCallback(() => {
    [keys.modelKey, keys.diagramKey, ...keys.deltaKeys].forEach((k) => localStorage.removeItem(k));
    window.dispatchEvent(new CustomEvent(keys.resetEvent, { detail: { success: true } }));
    setOpen(false);
  }, [keys]);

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
      localStorage.setItem(keys.modelKey, JSON.stringify(model));
      localStorage.setItem(keys.diagramKey, JSON.stringify(diagram));
      keys.deltaKeys.forEach((k) => localStorage.removeItem(k));
      window.dispatchEvent(
        new CustomEvent(keys.importedEvent, { detail: { filename: file.name, success: true } }),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'unknown error';
      window.dispatchEvent(
        new CustomEvent(keys.importedEvent, {
          detail: { filename: file.name, success: false, error: message },
        }),
      );
    } finally {
      setOpen(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }, [keys]);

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

function loadDiagramFromStorageOr(diagramKey: string, fallback: Diagram): Diagram {
  const raw = localStorage.getItem(diagramKey);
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
  /** Model behind the diagram; exported as-is until an import replaces it in localStorage. */
  model?: Model;
  containerId?: string;
  fitView?: boolean;
  /** localStorage namespace for diagram persistence + custom event names. Defaults to 'entity-relation'. */
  storagePrefix?: string;
};

export default function EntityRelationApp({
  diagram: diagramProp,
  model = entityRelationAppState.models[0],
  containerId = 'er-root',
  fitView = true,
  storagePrefix = DEFAULT_STORAGE_PREFIX,
}: EntityRelationAppProps = {}) {
  const keys = useMemo(() => buildStorageKeys(storagePrefix), [storagePrefix]);
  const initialDiagram = diagramProp ?? entityRelationAppState.diagrams[0];
  const [diagram, setDiagram] = useState<Diagram>(() =>
    loadDiagramFromStorageOr(keys.diagramKey, initialDiagram),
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
        setDiagram(loadDiagramFromStorageOr(keys.diagramKey, initialDiagram));
        setReloadKey((k) => k + 1);
        setToastMsg(`File ${filename} imported`);
      } else {
        setToastMsg(`Import failed for ${filename}: ${error ?? 'unknown error'}`);
      }
    };
    window.addEventListener(keys.importedEvent, onImported);
    return () => window.removeEventListener(keys.importedEvent, onImported);
  }, [initialDiagram, keys]);

  useEffect(() => {
    const onReset = () => {
      setDiagram(initialDiagram);
      setReloadKey((k) => k + 1);
      setToastMsg('Modifications cleared');
    };
    window.addEventListener(keys.resetEvent, onReset);
    return () => window.removeEventListener(keys.resetEvent, onReset);
  }, [initialDiagram, keys]);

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
    <StoragePrefixContext.Provider value={storagePrefix}>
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
      <SeedModelContext.Provider value={model}>
        <DiagramRenderer
          key={reloadKey}
          diagram={diagram}
          containerId={containerId}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          storagePrefix={storagePrefix}
          fitView={fitView}
          elementsSelectable
          panOnScroll={false}
        />
      </SeedModelContext.Provider>
      <Toast message={toastMsg} onDismiss={dismissToast} />
    </StoragePrefixContext.Provider>
  );
}

import { createContext, useContext, useMemo, useCallback, useState, useEffect, useRef, type ChangeEvent } from 'react';
import { Controls, NodeResizer, Panel, useReactFlow, type NodeTypes, type EdgeTypes, type NodeProps, type ResizeDragEvent, type ResizeParams } from '@xyflow/react';
import DiagramRenderer from './components/DiagramRenderer';
import EntityRelationNode from './components/EntityRelationNode';
import EntityRelationEdge from './components/EntityRelationEdge';
import GroupNode from './components/GroupNode';
import NodeActionMenu from './components/NodeActionMenu';
import Toast from './components/Toast';
import { useBaseGraph } from './components/BaseGraphContext';
import { groupLevelsKey } from './utils/group-projection';
import { useViewStore } from './components/EngineOptionsContext';
import { readRecord, writeRecord, type ViewStore } from './utils/view-store';
import { entityRelationAppState } from './entity-relation-data';
import type { NodeAction } from './actions';
import type { Diagram, Model } from './types';
import {
  DEFAULT_STORAGE_PREFIX,
  StoragePrefixContext,
  useStoragePrefix,
} from './components/StoragePrefixContext';
import './EntityRelationApp.css';

const ACCENT = '#F65D60';
const DERIVED_FIT = { padding: 0.06 };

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
      groupLevelsKey(prefix),
    ],
    importedEvent: `${prefix}:imported`,
    resetEvent: `${prefix}:reset`,
  };
}

// Model the app was seeded with — export fallback when nothing has been imported yet.
const SeedModelContext = createContext<Model>(entityRelationAppState.models[0]);

/**
 * Diagram-level actions (not node actions): Import / Export / Clear
 * modifications. Rendered in the decorative frame's header, or — for a
 * diagram without an `er-frame` (e.g. a derived software-architecture
 * diagram whose system is a foldable group) — in a top-left panel.
 */
function DiagramActionsMenu({ align }: { align: 'left' | 'right' }) {
  const seedModel = useContext(SeedModelContext);
  // Export the *base* graph: what React Flow holds is the group projection
  // (hidden members, synthetic `agg:` edges).
  const baseGraph = useBaseGraph();
  const { getNodes, getEdges } = useReactFlow();
  const storagePrefix = useStoragePrefix();
  const store = useViewStore();
  const keys = useMemo(() => buildStorageKeys(storagePrefix), [storagePrefix]);

  const handleExport = useCallback(() => {
    const storedModel = store.getItem(keys.modelKey);
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      model: storedModel ? JSON.parse(storedModel) : seedModel,
      diagram: {
        nodes: baseGraph ? baseGraph.getNodes() : getNodes(),
        edges: baseGraph ? baseGraph.getEdges() : getEdges(),
      },
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'diagram-export.json';
    a.click();
    URL.revokeObjectURL(url);
  }, [baseGraph, getNodes, getEdges, keys.modelKey, seedModel, store]);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleImportClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleClearModifications = useCallback(() => {
    [keys.modelKey, keys.diagramKey, ...keys.deltaKeys].forEach((k) => store.removeItem(k));
    window.dispatchEvent(new CustomEvent(keys.resetEvent, { detail: { success: true } }));
  }, [keys, store]);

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
      store.setItem(keys.modelKey, JSON.stringify(model));
      store.setItem(keys.diagramKey, JSON.stringify(diagram));
      keys.deltaKeys.forEach((k) => store.removeItem(k));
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
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }, [keys, store]);

  const actions = useMemo<NodeAction[]>(
    () => [
      { id: 'import', label: 'Import from JSON', run: handleImportClick },
      { id: 'export', label: 'Export as JSON', run: handleExport },
      { id: 'clear', label: 'Clear modifications', run: handleClearModifications },
    ],
    [handleImportClick, handleExport, handleClearModifications],
  );

  return (
    <div className="er-frame__menu">
      <NodeActionMenu placement="inline" align={align} title="Diagram actions" actions={actions} />
      <input
        ref={fileInputRef}
        type="file"
        accept="application/json,.json"
        style={{ display: 'none' }}
        onChange={handleFileChange}
      />
    </div>
  );
}

function FrameNode({ data, id }: NodeProps) {
  const name = (data?.name as string) ?? '';
  const storagePrefix = useStoragePrefix();
  const store = useViewStore();

  const handleResizeEnd = useCallback(
    (_: ResizeDragEvent, { width, height }: ResizeParams) => {
      const key = `${storagePrefix}-node-sizes`;
      const saved = readRecord(store, key);
      saved[id] = { width, height };
      writeRecord(store, key, saved);
    },
    [id, store, storagePrefix],
  );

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
          <DiagramActionsMenu align="right" />
        </div>
      </div>
    </>
  );
}

function loadDiagramFromStorageOr(store: ViewStore, diagramKey: string, fallback: Diagram): Diagram {
  const raw = store.getItem(diagramKey);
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
  const store = useViewStore();
  const initialDiagram = diagramProp ?? entityRelationAppState.diagrams[0];
  const [diagram, setDiagram] = useState<Diagram>(() =>
    loadDiagramFromStorageOr(store, keys.diagramKey, initialDiagram),
  );
  // `handle.update` (docs §10): a new version of the diagram replaces the one
  // drawn, an imported one included; DiagramRenderer reconciles it by id.
  const [seenProp, setSeenProp] = useState(diagramProp);
  if (diagramProp !== seenProp) {
    setSeenProp(diagramProp);
    if (diagramProp) setDiagram(diagramProp);
  }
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
        setDiagram(loadDiagramFromStorageOr(store, keys.diagramKey, initialDiagram));
        setReloadKey((k) => k + 1);
        setToastMsg(`File ${filename} imported`);
      } else {
        setToastMsg(`Import failed for ${filename}: ${error ?? 'unknown error'}`);
      }
    };
    window.addEventListener(keys.importedEvent, onImported);
    return () => window.removeEventListener(keys.importedEvent, onImported);
  }, [initialDiagram, keys, store]);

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
  const hasFrame = useMemo(() => diagram.nodes.some((n) => n.type === 'er-frame'), [diagram]);

  const nodeTypes: NodeTypes = useMemo(
    () => ({ 'er-concept': EntityRelationNode, 'er-frame': FrameNode, 'er-group': GroupNode }),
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
          // Frame-less (derived) diagrams are wide and dense: fit them tighter
          // than the hand-placed ones, which carry their own frame margin.
          fitViewOptions={hasFrame ? undefined : DERIVED_FIT}
          minZoom={0.05}>
          <Controls showInteractive={false} position="bottom-right" />
          {!hasFrame && (
            <Panel position="top-left" className="er-diagram-actions">
              <DiagramActionsMenu align="left" />
            </Panel>
          )}
        </DiagramRenderer>
      </SeedModelContext.Provider>
      <Toast message={toastMsg} onDismiss={dismissToast} />
    </StoragePrefixContext.Provider>
  );
}

import { useLayoutEffect, useMemo } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Panel,
  type EdgeTypes,
  type NodeTypes,
} from '@xyflow/react';
import DiagramRenderer from './components/DiagramRenderer';
import ClassCardNode from './components/ClassCardNode';
import GhostCardNode from './components/GhostCardNode';
import ClassEdge from './components/ClassEdge';
import { StoragePrefixContext } from './components/StoragePrefixContext';
import { useEngineOptions } from './components/EngineOptionsContext';
import { layoutDiagram, type LayoutHint } from './layout';
import { measureDomainClassNode } from './domain-class-geometry';
import type { Diagram, DiagramNode, Model } from './types';
import './DomainClassApp.css';

/** A constant: a new object on every render would re-create the renderer's framing callbacks. */
const FIT_VIEW_OPTIONS = { padding: 0.1, maxZoom: 1 };

/** Default layout hint of the contract (docs/DERIVED-DIAGRAMS.md §3). */
const DEFAULT_LAYOUT: LayoutHint = { rankdir: 'LR', nodesep: 26, ranksep: 80 };

/** Extra vertical room for the legend / controls chrome when `autoHeight` is on. */
const AUTO_HEIGHT_CHROME = 40;

const nodeTypes: NodeTypes = {
  'class-card': ClassCardNode,
  'ghost-card': GhostCardNode,
};

const edgeTypes: EdgeTypes = {
  'class-edge': ClassEdge,
};

type DomainClassAppProps = {
  diagram: Diagram;
  /** Model behind the diagram; unused for rendering today (the diagram carries everything). */
  model?: Model;
  containerId: string;
  fitView?: boolean;
  /** localStorage namespace — the Navigator passes `model.id` so edits never bleed across modules. */
  storagePrefix: string;
};

/**
 * Measure every card from its precomputed compartments, then lay out the
 * nodes that have no position. Edges default to the right→left handles the
 * card components expose, so converters need not set `sourceHandle` /
 * `targetHandle`.
 */
function prepareDiagram(diagram: Diagram): { diagram: Diagram; height: number; width: number } {
  const measured: DiagramNode[] = diagram.nodes.map((n) => {
    const size = measureDomainClassNode(n);
    return {
      ...n,
      width: size.width,
      height: size.height,
      // Mirrored on `style` so DiagramRenderer treats the node as dimensioned
      // before measurement (edges render on first paint, even in SSR embeds).
      style: { ...n.style, width: size.width, height: size.height },
    };
  });
  const result = layoutDiagram({ ...diagram, nodes: measured }, diagram.layout ?? DEFAULT_LAYOUT);
  const edges = diagram.edges.map((e) => ({
    ...e,
    type: e.type ?? 'class-edge',
    sourceHandle: e.sourceHandle ?? 'source-right',
    targetHandle: e.targetHandle ?? 'target-left',
  }));
  return { diagram: { ...result.diagram, edges }, height: result.height, width: result.width };
}

export default function DomainClassApp({
  diagram,
  containerId,
  fitView = true,
  storagePrefix,
}: DomainClassAppProps) {
  const { autoHeight = false, minimap = true, legend = true } = useEngineOptions();
  const prepared = useMemo(() => prepareDiagram(diagram), [diagram]);

  useLayoutEffect(() => {
    if (!autoHeight) return;
    const el = document.getElementById(containerId);
    if (el) el.style.height = `${Math.ceil(prepared.height) + AUTO_HEIGHT_CHROME}px`;
  }, [autoHeight, containerId, prepared.height]);

  return (
    <StoragePrefixContext.Provider value={storagePrefix}>
      <div className="specy-domain-class">
        {/* Standalone SVG for the arrow-head marker — ReactFlow children land in a div, not the SVG */}
        <svg width="0" height="0" style={{ position: 'absolute', overflow: 'hidden' }} aria-hidden="true">
          <defs>
            <marker
              id="class-arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="11"
              markerHeight="11"
              markerUnits="userSpaceOnUse"
              orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--ds-blue-700, #172741)" />
            </marker>
          </defs>
        </svg>
        <DiagramRenderer
          diagram={prepared.diagram}
          containerId={containerId}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          storagePrefix={storagePrefix}
          fitView={fitView}
          fitViewOptions={FIT_VIEW_OPTIONS}
          minZoom={0.12}
          maxZoom={1.75}>
          <Background
            className="specy-class-bg"
            variant={BackgroundVariant.Dots}
            gap={18}
            size={1.1}
            color="#d5d9dd"
          />
          <Controls showInteractive={false} position="bottom-right" />
          {minimap && (
            <MiniMap
              pannable
              position="top-right"
              nodeColor={(n) => (n.data?.color as string | undefined) ?? '#c4c4c4'}
              nodeStrokeWidth={0}
              maskColor="rgba(246,247,248,.75)"
            />
          )}
          {legend && (
            <Panel position="bottom-center" className="specy-legend">
              <span className="specy-legend-item">
                <span className="specy-legend-line strong" />
                contains
              </span>
              <span className="specy-legend-item">
                <span className="specy-legend-line solid" />
                relation
              </span>
              <span className="specy-legend-item">
                <span className="specy-legend-line quiet" />
                attribute type
              </span>
              <span className="specy-legend-hint">double-click an element to open it</span>
            </Panel>
          )}
        </DiagramRenderer>
      </div>
    </StoragePrefixContext.Provider>
  );
}

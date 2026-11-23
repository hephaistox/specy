import { useLayoutEffect, useMemo } from 'react';
import { Background, BackgroundVariant, Controls, type EdgeTypes, type NodeTypes } from '@xyflow/react';
import DiagramRenderer from './components/DiagramRenderer';
import { StoragePrefixContext } from './components/StoragePrefixContext';
import { useEngineOptions } from './components/EngineOptionsContext';
import { StateNode, InitialNode } from './components/StateChartNodes';
import { TransitionEdge } from './components/StateChartEdges';
import { buildStateChart, SM_INITIAL_NODE, SM_STATE_NODE, SM_TRANSITION_EDGE } from './statechart-geometry';
import type { RendererProps } from './renderer-registry';
import './StateChartApp.css';

/** A constant: a new object on every render would re-create the renderer's framing callbacks. */
const FIT_VIEW_OPTIONS = { padding: 0.12, maxZoom: 1 };

/**
 * `state-machine` renderer: a UML statechart (initial bullet, rounded states
 * with `{ invariant }` compartments, double-bordered final states,
 * `operation [guard]` transitions). Layout and edge routing live in
 * `statechart-geometry.ts`; see docs/DERIVED-DIAGRAMS.md §4.
 */

const nodeTypes: NodeTypes = { [SM_STATE_NODE]: StateNode, [SM_INITIAL_NODE]: InitialNode };
const edgeTypes: EdgeTypes = { [SM_TRANSITION_EDGE]: TransitionEdge };

/** Closed arrowhead shared by every transition; 0×0 so it takes no space in the flow. */
function ArrowDefs() {
  return (
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
      <defs>
        <marker id="sm-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="12" markerHeight="12" orient="auto-start-reverse" markerUnits="userSpaceOnUse">
          <path d="M 0 0 L 10 5 L 0 10 z" className="specy-sm-arrow" />
        </marker>
      </defs>
    </svg>
  );
}

export default function StateChartApp({ diagram, containerId, fitView, storagePrefix }: RendererProps) {
  const options = useEngineOptions();
  const laid = useMemo(() => buildStateChart(diagram), [diagram]);

  useLayoutEffect(() => {
    if (!options.autoHeight) return;
    const el = document.getElementById(containerId);
    if (el) el.style.height = Math.max(180, laid.height + 40) + 'px';
  }, [options.autoHeight, containerId, laid.height]);

  return (
    <StoragePrefixContext.Provider value={storagePrefix}>
      <div className="specy-statechart">
        <ArrowDefs />
        <DiagramRenderer
          diagram={laid.diagram}
          containerId={containerId}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          storagePrefix={storagePrefix}
          fitView={fitView}
          fitViewOptions={FIT_VIEW_OPTIONS}
          minZoom={0.3}
          maxZoom={1.5}
          panOnScroll={options.wheel !== 'page'}>
          <Background id="sm-dots" variant={BackgroundVariant.Dots} gap={18} size={1.1} color="#d5d9dd" />
          <Controls showInteractive={false} position="bottom-right" />
        </DiagramRenderer>
      </div>
    </StoragePrefixContext.Provider>
  );
}

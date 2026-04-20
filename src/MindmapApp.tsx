import { useMemo } from 'react';
import type { NodeTypes, EdgeTypes } from '@xyflow/react';
import DiagramRenderer from './components/DiagramRenderer';
import ConceptNode from './components/ConceptNode';
import MindmapEdge from './components/MindmapEdge';
import { mindmapAppState } from './mindmap-data';
import './MindmapApp.css';

const ACCENT = '#F65D60';

type MindmapAppProps = {
  containerId?: string;
  fitView?: boolean;
};

export default function MindmapApp({ containerId = 'mindmap', fitView = true }: MindmapAppProps) {
  const diagram = mindmapAppState.diagrams[0];

  const nodeTypes: NodeTypes = useMemo(
    () => ({ concept: ConceptNode }),
    [],
  );
  const edgeTypes: EdgeTypes = useMemo(
    () => ({ bezier: MindmapEdge }),
    [],
  );

  return (
    <DiagramRenderer
      diagram={diagram}
      containerId={containerId}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      storagePrefix="mindmap"
      fitView={fitView}
      elementsSelectable>
      <defs>
        <marker
          id="concept-edge-arrow"
          markerWidth="16"
          markerHeight="16"
          viewBox="0 0 16 16"
          refX="12"
          refY="8"
          orient="auto"
          markerUnits="strokeWidth">
          <path d="M 0 0 L 16 8 L 0 16 z" fill={ACCENT} />
        </marker>
      </defs>
    </DiagramRenderer>
  );
}

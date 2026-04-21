import { useMemo, type ComponentType } from 'react';
import type { Diagram, Model } from './types';
import {
  Background,
  BaseEdge,
  EdgeLabelRenderer,
  EdgeTypes,
  getBezierPath,
  Handle,
  Node,
  NodeProps,
  NodeTypes,
  Panel,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
} from '@xyflow/react';
import type { EdgeProps } from '@xyflow/react';

import './StateMachineApp.css';

// ─── Types ────────────────────────────────────────────────────────────────────

type StateNodeData = {
  properties: string[];
  stateName: string;
};

type TransitionEdgeData = {
  command: string;
  operation: string;
  routeType: 'top' | 'bottom';
};

type StateFlowNode = Node<StateNodeData, 'state'>;
type InitialFlowNode = Node<Record<string, never>, 'initial'>;
type AnyFlowNode = StateFlowNode | InitialFlowNode;

type TransitionFlowEdge = {
  id: string;
  source: string;
  target: string;
  type: 'transition';
  data: TransitionEdgeData;
  sourceHandle?: string;
  targetHandle?: string;
};

declare global {
  interface Window {
    STATEMACHINE: {
      title: string;
      accentColor: string;
      states: { id: string; event: string; properties: string[]; stateName: string }[];
      transitions: { id: string; from: string; to: string; command: string; operation: string }[];
    };
  }
}

// ─── Constants ────────────────────────────────────────────────────────────────

const NODE_WIDTH = 280;
const NODE_X_GAP = 400;
const NODE_Y = 80;
const NODE_MIN_HEIGHT = 200;
const PROP_LINE_HEIGHT = 22;
const NODE_HEADER_HEIGHT = 80;
const NODE_PADDING = 32;

const accentColor = window.STATEMACHINE?.accentColor ?? '#F65D60';

// ─── Layout builder ───────────────────────────────────────────────────────────

function buildNodesAndEdges(config: Window['STATEMACHINE']): {
  nodes: AnyFlowNode[];
  edges: TransitionFlowEdge[];
} {
  const stateNodes: StateFlowNode[] = config.states.map((s, i) => {
    const height = Math.max(
      NODE_MIN_HEIGHT,
      NODE_HEADER_HEIGHT + s.properties.length * PROP_LINE_HEIGHT + NODE_PADDING,
    );
    return {
      id: s.id,
      type: 'state' as const,
      position: { x: i * NODE_X_GAP, y: NODE_Y },
      data: { properties: s.properties, stateName: s.stateName },
      style: { width: NODE_WIDTH, height },
    };
  });

  const firstNodeHeight = stateNodes[0]
    ? (stateNodes[0].style?.height as number) ?? NODE_MIN_HEIGHT
    : NODE_MIN_HEIGHT;

  const initialNode: InitialFlowNode = {
    id: 'initial',
    type: 'initial' as const,
    position: { x: -160, y: NODE_Y + firstNodeHeight / 2 - 20 },
    data: {},
  };

  const nodes: AnyFlowNode[] = [initialNode, ...stateNodes];

  const initialEdge: TransitionFlowEdge = {
    id: 'initial-to-first',
    source: 'initial',
    target: config.states[0]?.id ?? '',
    type: 'transition' as const,
    data: { command: '', operation: '', routeType: 'top' },
    sourceHandle: 'source-right',
    targetHandle: 'target-left',
  };

  const transitionEdges: TransitionFlowEdge[] = config.transitions.flatMap((t) => [
    {
      id: t.id + '-top',
      source: t.from,
      target: t.to,
      type: 'transition' as const,
      data: { command: t.command, operation: t.operation, routeType: 'top' as const },
      sourceHandle: 'source-top',
      targetHandle: 'target-top',
    },
    {
      id: t.id + '-bot',
      source: t.from,
      target: t.to,
      type: 'transition' as const,
      data: { command: t.command, operation: t.operation, routeType: 'bottom' as const },
      sourceHandle: 'source-bottom',
      targetHandle: 'target-bottom',
    },
  ]);

  return { nodes, edges: [initialEdge, ...transitionEdges] };
}

// ─── StateNode ────────────────────────────────────────────────────────────────

const StateNode = ({ data }: NodeProps<StateFlowNode>) => {
  return (
    <div className="state-node">
      <div className="state-node__title">{data.stateName}</div>

      <ul className="state-node__properties">
        {data.properties.map((p, i) => (
          <li key={i}>{p}</li>
        ))}
      </ul>

      <Handle id="target-top" type="target" position={Position.Top} className="sm-handle" />
      <Handle id="source-top" type="source" position={Position.Top} className="sm-handle" />
      <Handle id="target-bottom" type="target" position={Position.Bottom} className="sm-handle" />
      <Handle id="source-bottom" type="source" position={Position.Bottom} className="sm-handle" />
      <Handle id="target-left" type="target" position={Position.Left} className="sm-handle" />
      <Handle id="source-right" type="source" position={Position.Right} className="sm-handle" />
    </div>
  );
};

// ─── InitialStateNode ─────────────────────────────────────────────────────────

const InitialStateNode = (_props: NodeProps<InitialFlowNode>) => {
  return (
    <div className="sm-initial-node">
      <Handle id="source-right" type="source" position={Position.Right} className="sm-handle" />
    </div>
  );
};

// ─── TransitionEdge ───────────────────────────────────────────────────────────

const TransitionEdge = ({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  data,
}: EdgeProps & { data?: TransitionEdgeData }) => {
  const routeType = data?.routeType ?? 'top';
  const isTop = routeType === 'top';

  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition: isTop ? Position.Top : Position.Bottom,
    targetX,
    targetY,
    targetPosition: isTop ? Position.Top : Position.Bottom,
    curvature: 0.5,
  });

  const showLabel = isTop && data?.command;

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        style={{ stroke: accentColor, strokeWidth: 2 }}
        markerEnd="url(#sm-edge-arrow)"
      />
      {showLabel && (
        <EdgeLabelRenderer>
          <div
            className="sm-edge-label nodrag nopan"
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            }}>
            <strong>{data?.command}</strong>
            {' triggers '}
            <strong>{data?.operation}</strong>
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
};

// ─── Node / Edge type maps ─────────────────────────────────────────────────────

const nodeTypes: NodeTypes = {
  state: StateNode as ComponentType<NodeProps>,
  initial: InitialStateNode as ComponentType<NodeProps>,
};
const edgeTypes: EdgeTypes = { transition: TransitionEdge as ComponentType<EdgeProps> };

// ─── Main App ─────────────────────────────────────────────────────────────────

type StateMachineAppProps = {
  /** Reserved for future dispatch from a generic Model/Diagram; currently unused. */
  diagram?: Diagram;
  model?: Model;
  containerId?: string;
  fitView?: boolean;
};

// NOTE: StateMachineApp still reads its configuration from `window.STATEMACHINE`
// for backwards compatibility. The uniform renderer props are accepted so this
// component fits the registry contract, but deriving config from Model/Diagram
// is a follow-up (see plan file: "Out of scope").
export default function StateMachineApp(_props: StateMachineAppProps = {}) {
  const config = window.STATEMACHINE;
  if (!config) {
    return (
      <div style={{ padding: '1rem', color: '#c0392b', fontFamily: 'ui-monospace, monospace' }}>
        [specy-diagram-engine] state-machine renderer requires <code>window.STATEMACHINE</code> to be set before the bundle loads.
      </div>
    );
  }
  const { nodes: initialNodes, edges: initialEdges } = useMemo(() => buildNodesAndEdges(config), [config]);

  const [nodes, , onNodesChange] = useNodesState(initialNodes);
  const [edges, , onEdgesChange] = useEdgesState(initialEdges as any[]);

  const memoizedNodeTypes = useMemo(() => nodeTypes, []);
  const memoizedEdgeTypes = useMemo(() => edgeTypes, []);

  return (
    <div className="sm-wrapper">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={memoizedNodeTypes}
        edgeTypes={memoizedEdgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        fitView
        fitViewOptions={{ padding: 0.25 }}
        nodesDraggable
        elementsSelectable={false}
        zoomOnScroll={false}
        panOnScroll
        panOnDrag
        proOptions={{ hideAttribution: true }}>
        {/* Arrow marker */}
        <defs>
          <marker
            id="sm-edge-arrow"
            markerWidth="14"
            markerHeight="14"
            viewBox="0 0 16 16"
            refX="12"
            refY="8"
            orient="auto"
            markerUnits="strokeWidth">
            <path d="M 0 0 L 16 8 L 0 16 z" fill={accentColor} />
          </marker>
        </defs>

        <Background color="#c8c6c0" gap={28} />

        {/* Title panel */}
        <Panel position="top-left">
          <h1 className="sm-title">{config.title}</h1>
        </Panel>

        {/* Timeline arrow panel */}
        <Panel position="bottom-center">
          <div className="sm-timeline">
            <span className="sm-timeline__label">timeline</span>
          </div>
        </Panel>
      </ReactFlow>
    </div>
  );
}

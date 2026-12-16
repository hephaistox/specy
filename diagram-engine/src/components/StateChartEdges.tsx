import { BaseEdge, EdgeLabelRenderer, type EdgeProps } from '@xyflow/react';
import type { DiagramEdge } from '../types';
import { smLabel, type TransitionEdgeData } from '../statechart-geometry';

/**
 * `sm-transition`: the single edge component of the statechart renderer.
 * `buildStateChart` decides the routing kind and stores it in `data.route`
 * ('fan' | 'bow' | 'selfloop') with its parameters; the three path builders
 * below are ported verbatim from the Navigator's SelfLoopEdge / BowEdge /
 * FanEdge (app/diagram.js, deleted in app commit 021b22d).
 */

type Geometry = { sourceX: number; sourceY: number; targetX: number; targetY: number };
type Routed = { path: string; labelX: number; labelY: number };

/** bottom-centre → arc around the right side → top-centre of the same state;
 *  the label sits right of the arc, clear of the node (d.w = node width).
 *  d.n nests several loops on the same state outward with stepped labels. */
function selfLoop(g: Geometry, d: TransitionEdgeData, label: string): Routed {
  const { sourceX, sourceY, targetX, targetY } = g;
  const halfW = (d.w || 140) / 2;
  const n = d.n || 0;
  const cx = sourceX + halfW + 62 + n * 34;
  const path = `M ${sourceX},${sourceY} C ${cx},${sourceY + 40 + n * 10} ${cx},${targetY - 40 - n * 10} ${targetX},${targetY}`;
  const labelX = sourceX + halfW + 14 + n * 34 + (label ? label.length * 2.8 : 0);
  return { path, labelX, labelY: (sourceY + targetY) / 2 + n * 16 };
}

/** transition rerouted sideways: either a long edge whose straight line would
 *  cross other states (d.k = signed bow offset), or a back-transition
 *  (target above source, d.back — arcs around the side, label outside). */
function bow(g: Geometry, d: TransitionEdgeData, label: string): Routed {
  const { sourceX, sourceY, targetX, targetY } = g;
  let path: string;
  let labelX: number;
  if (d.back) {
    const side = d.side || -1;
    const bx = (side < 0 ? Math.min(sourceX, targetX) : Math.max(sourceX, targetX)) + side * 110;
    path = `M ${sourceX},${sourceY} C ${bx},${sourceY + 50} ${bx},${targetY - 50} ${targetX},${targetY}`;
    labelX = bx + side * ((label ? label.length * 2.8 : 0) + 8);
  } else {
    const k = d.k || -110;
    const dy = (targetY - sourceY) / 3;
    path = `M ${sourceX},${sourceY} C ${sourceX + k},${sourceY + dy} ${targetX + k},${targetY - dy} ${targetX},${targetY}`;
    labelX = (sourceX + targetX) / 2 + k * 0.75;
  }
  return { path, labelX, labelY: (sourceY + targetY) / 2 };
}

/** plain downward transition with fanned endpoints (d.so / d.to are horizontal
 *  offsets from the source-bottom / target-top handle centres; d.li staggers
 *  sibling labels vertically). */
function fan(g: Geometry, d: TransitionEdgeData): Routed {
  const sx = g.sourceX + (d.so || 0);
  const sy = g.sourceY;
  const tx = g.targetX + (d.to || 0);
  const ty = g.targetY;
  const pull = Math.max(28, (ty - sy) * 0.38);
  const path = `M ${sx},${sy} C ${sx},${sy + pull} ${tx},${ty - pull} ${tx},${ty}`;
  return { path, labelX: (sx + tx) / 2, labelY: (sy + ty) / 2 + (d.li || 0) * 14 };
}

export function TransitionEdge(props: EdgeProps<DiagramEdge>) {
  const { id, sourceX, sourceY, targetX, targetY, selected } = props;
  const d = (props.data ?? {}) as TransitionEdgeData;
  const label = smLabel(d);
  const g: Geometry = { sourceX, sourceY, targetX, targetY };

  let routed: Routed;
  switch (d.route) {
    case 'selfloop':
      routed = selfLoop(g, d, label);
      break;
    case 'bow':
      routed = bow(g, d, label);
      break;
    case 'fan':
    default:
      routed = fan(g, d);
  }

  return (
    <>
      <BaseEdge
        id={id}
        path={routed.path}
        className={'specy-sm-edge' + (selected ? ' selected' : '')}
        markerEnd="url(#sm-arrow)"
        interactionWidth={14}
      />
      {label && (
        <EdgeLabelRenderer>
          <div
            className="specy-sm-label nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${routed.labelX}px, ${routed.labelY}px)` }}>
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

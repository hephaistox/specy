import type { CSSProperties } from 'react';
import { BaseEdge, EdgeLabelRenderer, type EdgeProps } from '@xyflow/react';
import type { DiagramEdge } from '../types';
import { ControlPoint, type ControlPointData } from '../edges/EditableEdge/ControlPoint';
import { useEditableBezier } from '../hooks/useEditableBezier';
import { useStoragePrefix } from './StoragePrefixContext';
import type { AggregatedMember } from '../utils/group-projection';

// -- Label styles -----------------------------------------------------------

const labelBase: CSSProperties = {
  fontSize: 10,
  fontWeight: 500,
  fontFamily: "'IBM Plex Sans Condensed', 'Inter', 'Segoe UI', system-ui, sans-serif",
  pointerEvents: 'none',
  position: 'absolute',
};

const cardinalityStyle: CSSProperties = {
  ...labelBase,
  color: '#F65D60',
  fontWeight: 600,
};

const relationLabelStyle: CSSProperties = {
  ...labelBase,
  color: '#F65D60',
  fontStyle: 'italic',
  background: '#ece9e4',
  padding: '1px 4px',
  borderRadius: 2,
};

const EDGE_COLOR = '#F65D60';

/** Labels live outside the edge's SVG `<g>`, so they can't inherit `.is-dimmed`. */
const DIMMED_OPACITY = 0.12;

// -- Edge component ---------------------------------------------------------

export default function EntityRelationEdge(props: EdgeProps<DiagramEdge>) {
  const {
    id,
    selected,
    source,
    target,
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    data = {},
    style,
    markerEnd,
  } = props;

  const storagePrefix = useStoragePrefix();
  const dim: CSSProperties | undefined = data.dimmed === true ? { opacity: DIMMED_OPACITY } : undefined;

  // An aggregated edge stands for several edges folded into a group (see
  // utils/group-projection.ts): plain bezier, no control points, a count badge.
  const aggregated = data.aggregated === true;
  const points = aggregated ? [] : ((data.points as ControlPointData[] | undefined) ?? []);

  // Called before any early return so the hook order is stable.
  const { path, setControlPoints, controlPointsWithIds } =
    useEditableBezier({
      id, selected, source, target,
      sourceX, sourceY, sourcePosition,
      targetX, targetY, targetPosition,
      points,
      storageKey: aggregated ? undefined : `${storagePrefix}-edge-points`,
    });

  // ── Self-loop (non-editable) ────────────────────────────────────────────
  const isSelfLoop =
    Math.abs(sourceX - targetX) < 5 && Math.abs(sourceY - targetY) < 5;

  if (isSelfLoop) {
    const loopSize = 22;
    const loopPath = `M ${sourceX},${sourceY} C ${sourceX + loopSize},${sourceY - loopSize} ${targetX + loopSize},${targetY + loopSize} ${targetX},${targetY}`;
    const lx = sourceX + loopSize + 8;
    const ly = (sourceY + targetY) / 2;
    const srcCard = data?.sourceCardinality as string | undefined;
    const lbl = data?.label as string | undefined;

    return (
      <>
        <path id={id} d={loopPath} fill="none" style={style} markerEnd={markerEnd as string} />
        <EdgeLabelRenderer>
          {(srcCard || lbl) && (
            <div
              style={{ ...relationLabelStyle, ...dim, transform: `translate(-50%, -50%) translate(${lx}px,${ly}px)` }}
              className="nodrag nopan">
              {srcCard && <span>{srcCard} </span>}
              {lbl}
            </div>
          )}
        </EdgeLabelRenderer>
      </>
    );
  }

  // ── Editable bezier path ────────────────────────────────────────────────

  const midLabelX = (sourceX + targetX) / 2;
  const midLabelY = (sourceY + targetY) / 2;

  if (aggregated) {
    const members = (data.members as AggregatedMember[] | undefined) ?? [];
    const count = typeof data.count === 'number' ? data.count : members.length;
    const summary = members.map((m) => `${m.sourceName} → ${m.targetName}${m.label ? ` (${m.label})` : ''}`);
    return (
      <>
        <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />
        <EdgeLabelRenderer>
          <div
            className="er-edge__badge nodrag nopan"
            style={{ ...dim, transform: `translate(-50%, -50%) translate(${midLabelX}px,${midLabelY}px)` }}
            title={summary.join('\n')}>
            <span className="er-edge__badge-count">{count}</span>
            <div className="er-edge__badge-list" role="tooltip">
              {members.map((m, i) => (
                <div key={m.id}>{summary[i]}</div>
              ))}
            </div>
          </div>
        </EdgeLabelRenderer>
      </>
    );
  }

  // ── Cardinality & relation labels ───────────────────────────────────────

  const sourceCardinality = data?.sourceCardinality as string | undefined;
  const targetCardinality = data?.targetCardinality as string | undefined;
  const label = data?.label as string | undefined;

  const t1 = 0.15;
  const t2 = 0.85;
  const srcLabelX = sourceX + (targetX - sourceX) * t1;
  const srcLabelY = sourceY + (targetY - sourceY) * t1;
  const tgtLabelX = sourceX + (targetX - sourceX) * t2;
  const tgtLabelY = sourceY + (targetY - sourceY) * t2;

  return (
    <>
      <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />

      <EdgeLabelRenderer>
        {sourceCardinality && (
          <div
            style={{ ...cardinalityStyle, ...dim, transform: `translate(-50%, -100%) translate(${srcLabelX}px,${srcLabelY - 4}px)` }}
            className="nodrag nopan">
            {sourceCardinality}
          </div>
        )}
        {label && (
          <div
            style={{ ...relationLabelStyle, ...dim, transform: `translate(-50%, -50%) translate(${midLabelX}px,${midLabelY}px)` }}
            className="nodrag nopan">
            {label}
          </div>
        )}
        {targetCardinality && (
          <div
            style={{ ...cardinalityStyle, ...dim, transform: `translate(-50%, 0%) translate(${tgtLabelX}px,${tgtLabelY + 4}px)` }}
            className="nodrag nopan">
            {targetCardinality}
          </div>
        )}
      </EdgeLabelRenderer>

      {controlPointsWithIds.map((point, index) => (
        <ControlPoint
          key={point.id}
          index={index}
          setControlPoints={setControlPoints}
          color={EDGE_COLOR}
          {...point}
        />
      ))}
    </>
  );
}

import { BaseEdge, type EdgeProps } from '@xyflow/react';
import type { DiagramEdge } from '../types';
import { ControlPoint, type ControlPointData } from '../edges/EditableEdge/ControlPoint';
import { useEditableBezier } from '../hooks/useEditableBezier';

const EDGE_COLOR = '#F65D60';

export default function MindmapEdge(props: EdgeProps<DiagramEdge>) {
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

  const points = (data.points as ControlPointData[] | undefined) ?? [];

  const { path, setControlPoints, controlPointsWithIds } =
    useEditableBezier({
      id, selected, source, target,
      sourceX, sourceY, sourcePosition,
      targetX, targetY, targetPosition,
      points,
    });

  return (
    <>
      <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} />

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

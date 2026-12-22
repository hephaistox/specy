import { useCallback, useRef } from 'react';
import { useReactFlow, useNodesStore, type XYPosition, type Position } from '@xyflow/react';
import { type ControlPointData } from '../edges/EditableEdge/ControlPoint';
import { getPath, getControlPoints } from '../edges/EditableEdge/path';
import { Algorithm } from '../edges/EditableEdge/constants';
import { useViewStore } from '../components/EngineOptionsContext';
import { readRecord, writeRecord } from '../utils/view-store';

// -- Stable IDs for inactive (computed) control points ----------------------

// crypto.randomUUID is only available in secure contexts (HTTPS / localhost).
// Fall back to a Math.random-based id for plain-HTTP dev (e.g. tailnet hosts).
function generateId(): string {
  if (typeof window !== 'undefined' && window.crypto?.randomUUID) {
    return window.crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export const useIdsForInactiveControlPoints = (points: ControlPointData[]) => {
  const ids = useRef<string[]>([]);

  if (ids.current.length === points.length) {
    return points.map((point, i) =>
      point.id ? point : { ...point, id: ids.current[i] },
    );
  } else {
    ids.current = [];
    return points.map((point, i) => {
      if (!point.id) {
        const id = generateId();
        ids.current[i] = id;
        return { ...point, id };
      } else {
        ids.current[i] = point.id;
        return point;
      }
    });
  }
};

// -- Hook -------------------------------------------------------------------

type UseEditableBezierArgs = {
  id: string;
  selected?: boolean;
  source: string;
  target: string;
  sourceX: number;
  sourceY: number;
  sourcePosition: Position;
  targetX: number;
  targetY: number;
  targetPosition: Position;
  points: ControlPointData[];
  storageKey?: string;
};

export function useEditableBezier({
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
  points,
  storageKey,
}: UseEditableBezierArgs) {
  const { setEdges } = useReactFlow();
  const viewStore = useViewStore();

  const shouldShowPoints = useNodesStore((store) => {
    const sourceNode = store.nodeLookup.get(source);
    const targetNode = store.nodeLookup.get(target);
    return !!(selected || sourceNode?.selected || targetNode?.selected);
  });

  const setControlPoints = useCallback(
    (update: (pts: ControlPointData[]) => ControlPointData[]) => {
      setEdges((edges) =>
        edges.map((e) => {
          if (e.id !== id) return e;
          const current = (e.data?.points as ControlPointData[] | undefined) ?? [];
          const updated = update(current);
          if (storageKey) {
            const saved = readRecord(viewStore, storageKey);
            saved[id] = updated;
            writeRecord(viewStore, storageKey, saved);
          }
          return { ...e, data: { ...e.data, points: updated } };
        }),
      );
    },
    [setEdges, id, storageKey, viewStore],
  );

  const sourceOrigin: XYPosition = { x: sourceX, y: sourceY };
  const targetOrigin: XYPosition = { x: targetX, y: targetY };
  const pathPoints = [sourceOrigin, ...points, targetOrigin];
  const emptyStepPoints: ControlPointData[] = [];

  const path = getPath({
    points: pathPoints,
    algorithm: Algorithm.BezierCatmullRom,
    sides: { fromSide: sourcePosition, toSide: targetPosition },
    initialStepPoints: emptyStepPoints,
  });

  const controlPointsRaw = getControlPoints({
    points: pathPoints,
    algorithm: Algorithm.BezierCatmullRom,
    sides: { fromSide: sourcePosition, toSide: targetPosition },
    initialStepPoints: emptyStepPoints,
  });

  const controlPointsWithIds = useIdsForInactiveControlPoints(controlPointsRaw);

  return { path, shouldShowPoints, setControlPoints, controlPointsWithIds };
}

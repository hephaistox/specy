import type { CSSProperties } from 'react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps, type Edge } from '@xyflow/react';
import type { ClassEdgeData } from '../domain-class-geometry';

const STROKE = 'var(--ds-blue-700, #172741)';

const labelStyle: CSSProperties = {
  position: 'absolute',
  pointerEvents: 'none',
  fontFamily: "'Fira Code', 'SF Mono', Menlo, Consolas, monospace",
  fontSize: 9,
  letterSpacing: '0.05em',
  color: 'var(--fg-muted, #4b5d6c)',
  background: 'rgba(246, 247, 248, 0.92)',
  padding: '2px 4px',
  borderRadius: 2,
  whiteSpace: 'nowrap',
};

/**
 * `class-edge` of the `domain-class` metamodel: a bezier between the source
 * card's right handle and the target card's left handle, navy stroke,
 * `strong` → 1.8 px, `quiet` → opacity .55, closed arrow head (marker
 * `#class-arrow` defined once by DomainClassApp), Fira Code 9 px label chip.
 */
export default function ClassEdge(props: EdgeProps<Edge<ClassEdgeData>>) {
  const {
    id,
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    data,
    style,
    markerEnd,
    selected,
  } = props;

  const [path, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  });

  const strong = !!data?.strong;
  const quiet = !!data?.quiet;
  const label = data?.label;
  // Highlight (a card's ⋯ menu): the label lives outside the edge's SVG `<g>`
  // and cannot inherit `.is-dimmed`; the projection flags it in `data.dimmed`.
  const dimmed = data?.dimmed === true;

  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd ?? 'url(#class-arrow)'}
        style={{
          stroke: STROKE,
          strokeWidth: selected ? (strong ? 2.4 : 1.8) : strong ? 1.8 : 1.2,
          opacity: quiet ? 0.55 : 1,
          ...style,
        }}
      />
      {label && (
        <EdgeLabelRenderer>
          <div
            className="nodrag nopan specy-class-edge-label"
            style={{
              ...labelStyle,
              opacity: dimmed ? 0.12 : quiet ? 0.8 : 1,
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            }}>
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

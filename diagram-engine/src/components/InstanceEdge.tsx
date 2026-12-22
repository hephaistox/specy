import type { CSSProperties } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { BaseEdge, EdgeLabelRenderer, Position, getBezierPath, useNodesData, useNodesStore, useViewportStore, type EdgeProps, type Edge } from '@xyflow/react';
import { editedInstance, readSlot, rowOps, type RowSlot } from '../editing';
import { useEditing } from './EditContext';
import type { InstanceEdgeData, InstanceRel } from '../domain-instance-geometry';
import type { AggregatedMember } from '../utils/group-projection';

const NAVY = 'var(--ds-blue-700, #172741)';
const RED = 'var(--ds-red-350, #bf3d5e)';
/** A timeline step's cause (docs §12): never mistaken for a reference, an ownership or a same value. */
const AMBER = '#b86e00';

/** Labels live outside the edge's SVG `<g>`, so they can't inherit `.is-dimmed`. */
const DIMMED_OPACITY = 0.12;

/**
 * A `same-value` edge usually runs beside the `references` edge between the
 * same two cards (a payment references its order *and* holds the same Money);
 * it is drawn this far off the handle centre so the two never overlap.
 */
const SAME_VALUE_OFFSET = 22;
/**
 * A timeline step's cause (docs §12) often joins two cards a reference
 * already joins: it runs this far off the handle centre, on the other side
 * from a same value, and its `⚡ event` chip sits this far out of the causing
 * card, beside the line on that same side (clear of the chips centred on
 * their lines), above the cards (a mid-way chip is easily under one).
 */
const CAUSE_OFFSET = 12;
const CAUSE_LABEL_OUT = 26;
const CAUSE_LABEL_Z = 3400;

type RelStyle = { width: number; opacity: number; stroke: string; dash?: string; arrow: boolean };

/** docs/DERIVED-DIAGRAMS.md §9 — Edges. */
const REL_STYLES: Record<InstanceRel, RelStyle> = {
  'owns': { width: 1.8, opacity: 1, stroke: NAVY, arrow: true },
  'references': { width: 1.2, opacity: 1, stroke: NAVY, arrow: true },
  'value-of': { width: 1.2, opacity: 0.55, stroke: NAVY, arrow: true },
  'same-value': { width: 1.2, opacity: 1, stroke: RED, dash: '4 3', arrow: false },
  'caused-by': { width: 1.8, opacity: 1, stroke: AMBER, dash: '7 5', arrow: true },
};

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
 * `instance-link` edge of the `domain-instance` metamodel: a bezier between
 * two instance cards styled by `data.rel` — `owns` 1.8 px navy, `references`
 * 1.2 px navy, `value-of` 1.2 px at opacity .55, `same-value` dashed `4 3` in
 * red with no arrow head (it reads both ways). Closed arrow head from the
 * `#instance-arrow` marker DomainInstanceApp defines once; Fira Code 9 px
 * label chip. An aggregated edge (a folded boundary, §7) is a plain line
 * whose native tooltip lists the edges it stands for.
 */
/** The slot of the source card's row at `path`, when it can be relinked (docs §11). */
function relinkableSlot(data: Record<string, unknown> | undefined, path: string): RowSlot | undefined {
  const secs = (data?.compartments as { rows?: { path?: unknown; slot?: unknown }[] }[] | undefined) ?? [];
  for (const sec of secs) {
    for (const row of sec.rows ?? []) {
      if (row.path !== path) continue;
      const slot = readSlot(row.slot);
      return rowOps(slot).relink && slot?.reference ? slot : undefined;
    }
  }
  return undefined;
}

/** Where the knob of a reference's end sits: just outside the card, along the side the edge enters. */
const KNOB_OFFSET = 16;

export default function InstanceEdge(props: EdgeProps<Edge<InstanceEdgeData>>) {
  const { id, source, sourceX, sourceY, sourcePosition, targetPosition, data, style, markerEnd, selected } = props;
  const editing = useEditing();
  const aggregated = data?.aggregated === true;
  const rel = data?.rel;
  const path = typeof data?.path === 'string' ? data.path : undefined;
  const watchesSource = editing.enabled && rel === 'references' && !!path && !aggregated;
  const sourceNode = useNodesData(watchesSource ? source : '');
  const sourceSelected = useNodesStore((st) => watchesSource && !!st.nodeLookup.get(source)?.selected);
  // The knob keeps at least its size on screen when the view is zoomed out.
  const knobScale = useViewportStore((st) => (watchesSource ? Math.max(1, 1 / (st.transform[2] || 1)) : 1));
  // A card a timeline step removed (docs §12) takes no request: its references keep their end.
  const sourceData = sourceNode?.data as Record<string, unknown> | undefined;
  const slot = watchesSource && path && sourceData?.inert !== true ? relinkableSlot(sourceData, path) : undefined;
  // While its end is dragged, the edge runs to the pointer.
  const drag = editing.relink?.edgeId === id ? editing.relink : null;
  const targetX = drag ? drag.x : props.targetX;
  const targetY = drag ? drag.y : props.targetY;
  const rs: RelStyle = (rel && REL_STYLES[rel]) || REL_STYLES.references;

  // Offset a same-value edge perpendicular to its direction of travel so it
  // runs beside the reference edge between the same cards.
  let dx = 0;
  let dy = 0;
  if ((rel === 'same-value' || rel === 'caused-by') && !aggregated) {
    const horizontal = sourcePosition === Position.Left || sourcePosition === Position.Right;
    const off = rel === 'same-value' ? SAME_VALUE_OFFSET : -CAUSE_OFFSET;
    dx = horizontal ? 0 : off;
    dy = horizontal ? off : 0;
  }

  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX: sourceX + dx,
    sourceY: sourceY + dy,
    sourcePosition,
    targetX: targetX + dx,
    targetY: targetY + dy,
    targetPosition,
  });

  const pathStyle: CSSProperties = {
    stroke: rs.stroke,
    strokeWidth: selected ? rs.width + 0.6 : rs.width,
    strokeDasharray: rs.dash,
    opacity: rs.opacity,
    ...style,
  };
  const cause = rel === 'caused-by';
  const arrow = cause ? 'url(#instance-cause-arrow)' : rs.arrow ? (markerEnd ?? 'url(#instance-arrow)') : undefined;

  if (aggregated) {
    const members = (data?.members as AggregatedMember[] | undefined) ?? [];
    const summary = members.map((m) => `${m.sourceName} → ${m.targetName}${m.label ? ` (${m.label})` : ''}`);
    return (
      <g className="specy-instance-edge--aggregated">
        <title>{summary.join('\n')}</title>
        <BaseEdge id={id} path={edgePath} markerEnd={markerEnd ?? 'url(#instance-arrow)'} style={{ stroke: NAVY, strokeWidth: 1.2, ...style }} />
      </g>
    );
  }

  const label = data?.label;
  const dimmed = data?.dimmed === true;
  // A same-value label sits beside its line, on the side away from the
  // reference edge it runs along, so the two chips never cover each other.
  const out = (p: Position) => (p === Position.Left ? [-1, 0] : p === Position.Right ? [1, 0] : p === Position.Top ? [0, -1] : [0, 1]);
  const [ox, oy] = out(sourcePosition);
  const anchor = cause
    ? ox === 0
      ? `translate(-100%, -50%) translate(${sourceX + dx - 8}px, ${sourceY + oy * CAUSE_LABEL_OUT}px)`
      : `translate(-50%, -100%) translate(${sourceX + ox * CAUSE_LABEL_OUT}px, ${sourceY + dy - 6}px)`
    : rel === 'same-value'
      ? dx !== 0
        ? `translate(0, -50%) translate(${labelX + 4}px, ${labelY}px)`
        : `translate(-50%, 0) translate(${labelX}px, ${labelY + 4}px)`
      : `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`;

  const knob =
    // Kept while its drag lasts: it holds the pointer (capture) until the release.
    slot && path && (selected || sourceSelected || drag) ? (
      <EdgeLabelRenderer>
        <div
          className={`specy-relink-knob nodrag nopan${drag ? ' is-dragging' : ''}`}
          role="button"
          tabIndex={-1}
          title={`Drag onto another card to point ${path} at it`}
          style={{
            transform: `translate(-50%, -50%) translate(${props.targetX + (targetPosition === Position.Left ? -KNOB_OFFSET * knobScale : targetPosition === Position.Right ? KNOB_OFFSET * knobScale : 0)}px, ${props.targetY + (targetPosition === Position.Top ? -KNOB_OFFSET * knobScale : targetPosition === Position.Bottom ? KNOB_OFFSET * knobScale : 0)}px) scale(${knobScale})`,
          }}
          onPointerDown={(e: ReactPointerEvent<HTMLDivElement>) => {
            if (e.button !== 0) return;
            e.stopPropagation();
            e.preventDefault();
            const instance = editedInstance(sourceNode?.data as Record<string, unknown> | undefined);
            if (!instance) return;
            editing.startRelink(
              { edgeId: id, sourceId: source, instance, path, accepts: slot.reference?.accepts ?? [], x: props.targetX, y: props.targetY },
              e.pointerId,
              e.currentTarget,
            );
          }}
        />
      </EdgeLabelRenderer>
    ) : null;

  return (
    <>
      {knob}
      {cause ? (
        <g className="specy-cause-edge">
          <BaseEdge id={id} path={edgePath} markerEnd={arrow} style={pathStyle} interactionWidth={0} />
        </g>
      ) : (
        <BaseEdge id={id} path={edgePath} markerEnd={arrow} style={drag ? { ...pathStyle, strokeDasharray: '5 4' } : pathStyle} />
      )}
      {label && (
        <EdgeLabelRenderer>
          <div
            className={`nodrag nopan specy-instance-edge-label rel-${rel ?? 'references'}`}
            style={{
              ...labelStyle,
              opacity: dimmed ? DIMMED_OPACITY : rs.opacity < 1 ? 0.8 : 1,
              color: rel === 'same-value' ? RED : cause ? AMBER : labelStyle.color,
              ...(cause ? { border: `1px solid ${AMBER}`, background: '#fff8ec', fontWeight: 600, zIndex: CAUSE_LABEL_Z } : {}),
              transform: anchor,
            }}>
            {cause ? `⚡ ${label}` : label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

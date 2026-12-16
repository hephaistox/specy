import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import type { ClassCardData } from '../domain-class-geometry';
import { KIND_SHORT, classCardWidth } from '../domain-class-geometry';
import NodeActionMenu from './NodeActionMenu';
import { useNodeActions } from './NodeActionsContext';

/**
 * `class-card` node of the `domain-class` metamodel — UML-style class card:
 * head (kind badge · name · kind eyebrow) then one compartment per
 * `data.compartments` entry (identity/fields, enum literals, operations,
 * {invariants}). Compartments are precomputed by the converter; this
 * component only draws them. Handles: target on the left (`target-left`),
 * source on the right (`source-right`), both invisible. The `⋯` action menu
 * (built-in highlight actions + declared `data.actions`, docs §7) sits over
 * the top-left corner, outside the card's box, so it changes no geometry.
 */
export default function ClassCardNode({ id, type, data, width }: NodeProps<Node<ClassCardData>>) {
  const actions = useNodeActions(id, data, { type });
  const kind = data.kind ?? 'entity';
  const cardWidth = typeof data.width === 'number' ? data.width : width ?? classCardWidth(kind);
  const eyebrow = data.kindShort ?? KIND_SHORT[kind] ?? data.kindTitle;
  const compartments = data.compartments ?? [];

  return (
    <>
      <NodeActionMenu actions={actions} title="Node actions" />
      <div className={`specy-node card kind-${kind}`} style={{ width: cardWidth }}>
        <Handle id="target-left" type="target" position={Position.Left} className="specy-handle" />
        <Handle id="source-right" type="source" position={Position.Right} className="specy-handle" />
        <div className="specy-node-head" title={data.description || data.name}>
          <span className="badge" style={{ background: data.color }} title={data.kindTitle}>
            {data.kindLabel}
          </span>
          <span className="specy-node-name">{data.name}</span>
          <span className="specy-node-kind" title={data.kindTitle}>
            {eyebrow}
          </span>
        </div>
        {compartments.map((sec, i) => (
          <div className="cc-sec" key={i}>
            {sec.rows.map((r, j) => (
              <div className={`cc-row ${r.cls ?? ''}`} key={j} title={r.title ?? r.left}>
                <span className="cc-name">{r.left}</span>
                {r.right ? <span className="cc-type">{`: ${r.right}`}</span> : null}
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import type { GhostCardData } from '../domain-class-geometry';

/**
 * `ghost-card` node of the `domain-class` metamodel — a dashed placeholder
 * for an element that lives in another module (badge · name · home module).
 * Its `data.modelRef` points at the element's home module model, so
 * double-click navigates there. Same invisible left/right handles as
 * ClassCardNode.
 */
export default function GhostCardNode({ data }: NodeProps<Node<GhostCardData>>) {
  return (
    <div className="specy-ghost" title={`Defined in module ${data.module}`}>
      <Handle id="target-left" type="target" position={Position.Left} className="specy-handle" />
      <Handle id="source-right" type="source" position={Position.Right} className="specy-handle" />
      <span className="badge" style={{ background: data.color }} title={data.kindTitle}>
        {data.kindLabel}
      </span>
      <div className="specy-ghost-text">
        <span className="specy-ghost-name">{data.name}</span>
        <span className="specy-ghost-mod">{data.module}</span>
      </div>
    </div>
  );
}

import { Handle, Position, type NodeProps, type Node } from '@xyflow/react';
import type { GhostCardData } from '../domain-class-geometry';
import NodeActionMenu from './NodeActionMenu';
import { useNodeActions } from './NodeActionsContext';

/**
 * `ghost-card` node of the `domain-class` metamodel — a dashed placeholder
 * for an element that lives in another module (badge · name · home module).
 * Its `data.modelRef` points at the element's home module model, so
 * double-click navigates there. Also used by `domain-instance` for the
 * instances past the lens depth (§9), where `module` is the entity name and
 * `data.title` replaces the module tooltip. Invisible handles on every side: class edges name the left / right ones,
 * auto-laid-out instance diagrams and aggregated edges may use any side.
 * The `⋯` action menu (built-in highlight actions + declared `data.actions`,
 * docs §7) sits over the top-left corner, outside the card's box.
 * At a timeline step (docs §12) an instance ghost may stand for an instance
 * not created yet (`data.notYet`) or already removed (`data.gone`): a corner
 * tag says which, over the card, without changing its size.
 */
export default function GhostCardNode({ id, type, data }: NodeProps<Node<GhostCardData>>) {
  const actions = useNodeActions(id, data, { type });
  const when = data.notYet === true ? 'not-yet' : data.gone === true ? 'gone' : undefined;
  return (
    <>
      <NodeActionMenu actions={actions} title="Node actions" />
      <div className={`specy-ghost${when ? ` is-${when}` : ''}`} title={data.title ?? `Defined in module ${data.module}`}>
        <Handle id="target-left" type="target" position={Position.Left} className="specy-handle" />
        <Handle id="target-top" type="target" position={Position.Top} className="specy-handle" />
        <Handle id="target-bottom" type="target" position={Position.Bottom} className="specy-handle" />
        <Handle id="target-right" type="target" position={Position.Right} className="specy-handle" />
        <Handle id="source-right" type="source" position={Position.Right} className="specy-handle" />
        <Handle id="source-top" type="source" position={Position.Top} className="specy-handle" />
        <Handle id="source-bottom" type="source" position={Position.Bottom} className="specy-handle" />
        <Handle id="source-left" type="source" position={Position.Left} className="specy-handle" />
        <span className="badge" style={{ background: data.color }} title={data.kindTitle}>
          {data.kindLabel}
        </span>
        <div className="specy-ghost-text">
          <span className="specy-ghost-name">{data.name}</span>
          <span className="specy-ghost-mod">{data.module}</span>
        </div>
        {when && (
          <span className="specy-ghost-when">
            {typeof data.whenTag === 'string' ? data.whenTag : when === 'not-yet' ? 'not yet' : 'removed'}
          </span>
        )}
      </div>
    </>
  );
}

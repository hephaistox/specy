import { Handle, Position, type NodeProps } from '@xyflow/react';
import type { DiagramNode } from '../types';
import { SM_SOURCE_HANDLE, SM_TARGET_HANDLE, type StateNodeData } from '../statechart-geometry';

/**
 * Node components of the `state-machine` renderer (UML statechart).
 * Every state exposes exactly two handles — `target-top` and `source-bottom`;
 * the initial pseudo-state only `source-bottom`. Handles are invisible 1×1.
 */

function TargetTop() {
  return <Handle id={SM_TARGET_HANDLE} type="target" position={Position.Top} className="specy-handle" />;
}

function SourceBottom() {
  return <Handle id={SM_SOURCE_HANDLE} type="source" position={Position.Bottom} className="specy-handle" />;
}

/** `sm-state`: rounded box, name row, optional `{ invariant }` compartment; final states double-bordered. */
export function StateNode({ data }: NodeProps<DiagramNode>) {
  const s = (data ?? {}) as StateNodeData;
  const name = s.name ?? '';
  const invariants = s.invariants ?? [];
  return (
    <div
      className={'specy-state' + (s.final ? ' final' : '')}
      title={s.description ? `${name} — ${s.description}` : name}>
      <TargetTop />
      <SourceBottom />
      <div className="specy-state-name">{name}</div>
      {invariants.length > 0 && (
        <div className="specy-state-invs">
          {invariants.map((inv, i) => (
            <div className="specy-state-inv" key={i} title={'invariant ' + inv}>
              {`{ ${inv} }`}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** `sm-initial`: the filled bullet of the initial pseudo-state. */
export function InitialNode() {
  return (
    <div className="specy-sm-initial" title="initial">
      <SourceBottom />
    </div>
  );
}

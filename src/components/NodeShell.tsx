import { useCallback, type ReactNode } from 'react';
import { Handle, NodeResizer, Position } from '@xyflow/react';
import type { ResizeDragEvent, ResizeParams } from '@xyflow/react';
import type { NodeAction } from '../actions';
import NodeActionMenu from './NodeActionMenu';
import { useEngineOptions, useViewStore } from './EngineOptionsContext';
import { readRecord, writeRecord } from '../utils/view-store';
import './NodeShell.css';

type HandleDirection = 'top' | 'right' | 'bottom' | 'left';

const handleDirections: { direction: HandleDirection; position: Position }[] = [
  { direction: 'top', position: Position.Top },
  { direction: 'right', position: Position.Right },
  { direction: 'bottom', position: Position.Bottom },
  { direction: 'left', position: Position.Left },
];

type NodeShellProps = {
  id: string;
  storagePrefix: string;
  children: ReactNode;
  resizable?: boolean;
  minWidth?: number;
  minHeight?: number;
  className?: string;
  /** When non-empty, a ⋯ action menu is rendered in the node's top-left corner. */
  actions?: NodeAction[];
};

export default function NodeShell({
  id,
  storagePrefix,
  children,
  resizable = true,
  minWidth,
  minHeight,
  className,
  actions,
}: NodeShellProps) {
  // Read-only embeds (`interactive: false`) show no resizer and never persist sizes.
  const { interactive } = useEngineOptions();
  const store = useViewStore();
  const canResize = resizable && interactive !== false;
  const hasMenu = !!actions && actions.length > 0;
  const handleResizeEnd = useCallback(
    (_: ResizeDragEvent, { width, height }: ResizeParams) => {
      const key = `${storagePrefix}-node-sizes`;
      const saved = readRecord(store, key);
      saved[id] = { width, height };
      writeRecord(store, key, saved);
    },
    [id, store, storagePrefix],
  );

  return (
    <>
      {canResize && (
        <NodeResizer
          lineClassName="node-shell__resize-line"
          handleClassName="node-shell__resize-handle"
          minWidth={minWidth}
          minHeight={minHeight}
          onResizeEnd={handleResizeEnd}
        />
      )}
      <div className={`node-shell ${className ?? ''}${hasMenu ? ' node-shell--has-menu' : ''}`}>
        {hasMenu && <NodeActionMenu actions={actions} title="Node actions" />}
        {children}
        {handleDirections.map(({ direction, position }) => (
          <Handle
            key={`target-${direction}`}
            id={`target-${direction}`}
            type="target"
            position={position}
            className="node-shell__handle"
          />
        ))}
        {handleDirections.map(({ direction, position }) => (
          <Handle
            key={`source-${direction}`}
            id={`source-${direction}`}
            type="source"
            position={position}
            className="node-shell__handle"
          />
        ))}
      </div>
    </>
  );
}

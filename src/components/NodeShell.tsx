import { useCallback, type ReactNode } from 'react';
import { Handle, NodeResizer, Position } from '@xyflow/react';
import type { ResizeDragEvent, ResizeParams } from '@xyflow/react';
import { useEngineOptions } from './EngineOptionsContext';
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
  className?: string;
};

export default function NodeShell({
  id,
  storagePrefix,
  children,
  resizable = true,
  className,
}: NodeShellProps) {
  // Read-only embeds (`interactive: false`) show no resizer and never persist sizes.
  const { interactive } = useEngineOptions();
  const canResize = resizable && interactive !== false;
  const handleResizeEnd = useCallback(
    (_: ResizeDragEvent, { width, height }: ResizeParams) => {
      const key = `${storagePrefix}-node-sizes`;
      const saved = JSON.parse(localStorage.getItem(key) || '{}');
      saved[id] = { width, height };
      localStorage.setItem(key, JSON.stringify(saved));
    },
    [id, storagePrefix],
  );

  return (
    <>
      {canResize && (
        <NodeResizer
          lineClassName="node-shell__resize-line"
          handleClassName="node-shell__resize-handle"
          onResizeEnd={handleResizeEnd}
        />
      )}
      <div className={`node-shell ${className ?? ''}`}>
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

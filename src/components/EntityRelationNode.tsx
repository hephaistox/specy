import { NodeProps } from '@xyflow/react';
import type { DiagramNode } from '../types';
import NodeShell from './NodeShell';

const EntityRelationNode = ({ data, id }: NodeProps<DiagramNode>) => {
  if (!data) return null;

  const name = data.name as string;
  const subtitle = data.subtitle as string | undefined;
  const emphasis = data.emphasis as boolean | undefined;
  const titleFontSize = (data.titleFontSize as string | undefined) ?? '11pt';
  const url = data.url as string | undefined;

  return (
    <NodeShell
      id={id}
      storagePrefix="entity-relation"
      className={`er-node ${emphasis ? 'er-node--emphasis' : ''}`}>
      <div className="er-node__name" style={{ fontSize: titleFontSize }}>
        {url ? (
          <a href={url} target="_blank" rel="noreferrer" className="er-node__link">
            {name}
          </a>
        ) : (
          name
        )}
      </div>
      {subtitle && <div className="er-node__subtitle">{subtitle}</div>}
    </NodeShell>
  );
};

export default EntityRelationNode;

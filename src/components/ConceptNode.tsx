import { NodeProps } from '@xyflow/react';
import ReactMarkdown from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import type { DiagramNode } from '../types';
import NodeShell from './NodeShell';

const ConceptNode = ({ data, id }: NodeProps<DiagramNode>) => {
  if (!data) return null;

  const points = data.points as string[] | undefined;
  const description = data.description as string | undefined;
  const title = data.title as string;
  const icon = data.icon as string | undefined;
  const iconAlt = data.iconAlt as string | undefined;
  const variant = data.variant as string | undefined;
  const href = data.href as string | undefined;

  const paragraphs: string[] = Array.isArray(points)
    ? points
    : description
      ? [description]
      : [];

  const headerClass = `concept-node__header ${icon ? 'concept-node__header--with-icon' : ''}`;

  return (
    <NodeShell
      id={id}
      storagePrefix="mindmap"
      resizable={variant !== 'center'}
      className={`concept-node ${variant === 'center' ? 'concept-node--center root-node' : ''}`}>
      <div className={headerClass}>
        {icon && (
          <div className="concept-node__icon">
            <img src={icon} className="concept-node__icon__img" alt={iconAlt ?? `${title} icon`} />
          </div>
        )}
        {variant === 'center'
          ? <h1>{title}</h1>
          : <h3>{href ? <a href={href}>{title}</a> : title}</h3>}
      </div>
      <div className="concept-node__body">
        <ReactMarkdown rehypePlugins={[rehypeRaw]}>
          {paragraphs.join('\n\n')}
        </ReactMarkdown>
      </div>
    </NodeShell>
  );
};

export default ConceptNode;

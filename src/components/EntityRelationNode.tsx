import { NodeProps } from '@xyflow/react';
import type { DiagramNode } from '../types';
import NodeShell from './NodeShell';
import { useStoragePrefix } from './StoragePrefixContext';

type NodeBody =
  | { kind: 'list'; items: string[] }
  | { kind: 'paragraph'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'kv'; rows: { key: string; value: string }[] };

const EntityRelationNode = ({ data, id }: NodeProps<DiagramNode>) => {
  const storagePrefix = useStoragePrefix();
  if (!data) return null;

  const name = data.name as string;
  const subtitle = data.subtitle as string | undefined;
  const emphasis = data.emphasis as boolean | undefined;
  const titleFontSize = (data.titleFontSize as string | undefined) ?? '11pt';
  const url = data.url as string | undefined;
  const attributes = data.attributes as string[] | undefined;
  const body = data.body as NodeBody | undefined;
  const variant = data.variant as 'concept' | 'annotation' | undefined;
  const align = data.align as 'center' | 'left' | undefined;

  const classes = [
    'er-node',
    emphasis ? 'er-node--emphasis' : '',
    variant === 'annotation' ? 'er-node--annotation' : '',
    align === 'left' ? 'er-node--align-left' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <NodeShell id={id} storagePrefix={storagePrefix} className={classes}>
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
      {attributes && attributes.length > 0 && (
        <div className="er-node__attributes">{attributes.join(', ')}</div>
      )}
      {body?.kind === 'list' && (
        <ul className="er-node__body er-node__body--list">
          {body.items.map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ul>
      )}
      {body?.kind === 'paragraph' && (
        <div className="er-node__body er-node__body--paragraph">{body.text}</div>
      )}
      {body?.kind === 'code' && (
        <code className="er-node__body er-node__body--code">{body.text}</code>
      )}
      {body?.kind === 'kv' && (
        <dl className="er-node__body er-node__body--kv">
          {body.rows.map((row, i) => (
            <div key={i} className="er-node__body--kv-row">
              <dt>{row.key}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </NodeShell>
  );
};

export default EntityRelationNode;

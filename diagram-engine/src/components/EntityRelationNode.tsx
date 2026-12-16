import { NodeProps } from '@xyflow/react';
import type { DiagramNode } from '../types';
import NodeShell from './NodeShell';
import { useStoragePrefix } from './StoragePrefixContext';
import { useNodeActions } from './NodeActionsContext';

type NodeBody =
  | { kind: 'list'; items: string[] }
  | { kind: 'paragraph'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'kv'; rows: { key: string; value: string }[] };

const EntityRelationNode = ({ data, id, type }: NodeProps<DiagramNode>) => {
  const storagePrefix = useStoragePrefix();
  const actions = useNodeActions(id, data, { type });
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
  // `kind` colours the node per element type (e.g. software-architecture:
  // person / externalSystem / container / component / channel).
  const kind = data.kind as string | undefined;
  const kindLabel = (data.kindLabel as string | undefined) ?? kind;
  // Members of a level-2 group render name-only (set by the group projection).
  const compact = data.compact === true;

  const classes = [
    'er-node',
    emphasis ? 'er-node--emphasis' : '',
    variant === 'annotation' ? 'er-node--annotation' : '',
    align === 'left' ? 'er-node--align-left' : '',
    kind ? `er-node--kind-${kind}` : '',
    compact ? 'er-node--compact' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <NodeShell id={id} storagePrefix={storagePrefix} className={classes} resizable={!compact} actions={actions}>
      {kind && !compact && <div className="er-node__kind">{kindLabel}</div>}
      <div className="er-node__name" style={{ fontSize: compact ? '9pt' : titleFontSize }}>
        {url ? (
          <a href={url} target="_blank" rel="noreferrer" className="er-node__link">
            {name}
          </a>
        ) : (
          name
        )}
      </div>
      {!compact && subtitle && <div className="er-node__subtitle">{subtitle}</div>}
      {!compact && attributes && attributes.length > 0 && (
        <div className="er-node__attributes">{attributes.join(', ')}</div>
      )}
      {!compact && body?.kind === 'list' && (
        <ul className="er-node__body er-node__body--list">
          {body.items.map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ul>
      )}
      {!compact && body?.kind === 'paragraph' && (
        <div className="er-node__body er-node__body--paragraph">{body.text}</div>
      )}
      {!compact && body?.kind === 'code' && (
        <code className="er-node__body er-node__body--code">{body.text}</code>
      )}
      {!compact && body?.kind === 'kv' && (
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

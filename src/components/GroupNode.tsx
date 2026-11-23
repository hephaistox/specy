import { useCallback } from 'react';
import type { CSSProperties, MouseEvent as ReactMouseEvent, SyntheticEvent } from 'react';
import type { NodeProps } from '@xyflow/react';
import type { DiagramNode, GroupLevel } from '../types';
import NodeShell from './NodeShell';
import NodeActionMenu from './NodeActionMenu';
import { useStoragePrefix } from './StoragePrefixContext';
import { useGroups } from './GroupContext';
import { useNodeActions } from './NodeActionsContext';
import { GROUP_FOLDED_WIDTH } from '../utils/group-projection';
import './GroupNode.css';

const LEVELS: GroupLevel[] = [1, 2, 3];
const LEVEL_TITLES: Record<GroupLevel, string> = {
  1: 'Level 1 — name only',
  2: 'Level 2 — member names',
  3: 'Level 3 — full members',
};

const stop = (e: SyntheticEvent) => e.stopPropagation();

/**
 * A foldable group (`er-group`): a transparent box whose members are the
 * nodes with `parentId === id`. The header carries the action menu, the
 * name and a 1|2|3 level control; double-clicking the header cycles the
 * level (the body still navigates on double-click). Built on `NodeShell` so
 * aggregated edges find the same `source-*`/`target-*` handles as any node.
 * The body must stay transparent: edges render below every node box.
 */
export default function GroupNode({ id, data, type }: NodeProps<DiagramNode>) {
  const storagePrefix = useStoragePrefix();
  const { getLevelOf, getHeaderOf, setLevel } = useGroups();
  const actions = useNodeActions(id, data, { type, isGroup: true });
  const level = getLevelOf(id);
  // The header band the layout reserved above the members (docs §2), for the
  // renderer's CSS to draw the header exactly that tall: `--specy-group-header`.
  const header = level > 1 ? getHeaderOf(id) : undefined;
  const headerStyle = header !== undefined ? ({ '--specy-group-header': `${header}px` } as CSSProperties) : undefined;

  const name = typeof data?.name === 'string' ? data.name : '';
  const subtitle = typeof data?.subtitle === 'string' ? data.subtitle : undefined;
  const kind = typeof data?.kind === 'string' ? data.kind : undefined;
  const kindLabel = typeof data?.kindLabel === 'string' ? data.kindLabel : kind;

  const cycle = useCallback(
    (e: ReactMouseEvent) => {
      e.stopPropagation();
      setLevel(id, ((level % 3) + 1) as GroupLevel);
    },
    [id, level, setLevel],
  );

  const classes = ['group-node', `group-node--l${level}`, kind ? `group-node--kind-${kind}` : '']
    .filter(Boolean)
    .join(' ');

  return (
    <NodeShell
      id={id}
      storagePrefix={storagePrefix}
      className={classes}
      resizable={level > 1}
      minWidth={GROUP_FOLDED_WIDTH}
      minHeight={80}>
      <div className="group-node__header" style={headerStyle} onDoubleClick={cycle}>
        <NodeActionMenu actions={actions} placement="inline" title="Group actions" />
        <div className="group-node__title-block">
          {kindLabel && level > 1 && <div className="group-node__kind">{kindLabel}</div>}
          <div className="group-node__title" title={name}>
            {name}
          </div>
          {subtitle && level > 1 && <div className="group-node__subtitle">{subtitle}</div>}
        </div>
        <div
          className="group-node__levels nodrag nopan"
          role="group"
          aria-label="Detail level"
          onPointerDown={stop}
          onClick={stop}
          onDoubleClick={stop}>
          {LEVELS.map((l) => (
            <button
              key={l}
              type="button"
              className={`group-node__level${l === level ? ' is-active' : ''}`}
              aria-pressed={l === level}
              title={LEVEL_TITLES[l]}
              onClick={() => setLevel(id, l)}>
              {l}
            </button>
          ))}
        </div>
      </div>
    </NodeShell>
  );
}

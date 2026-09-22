import { createContext, useContext, useMemo } from 'react';
import { useReactFlow } from '@xyflow/react';
import type { DiagramNodeData } from '../types';
import { declaredActionsResolver, type NodeAction, type NodeActionsResolver } from '../actions';
import { buildBuiltinActions } from './builtinActions';
import { useGroups } from './GroupContext';
import { useHighlight } from './HighlightContext';

export type NodeActionsContextValue = {
  /** Metamodel-specific and host-declared actions, appended after the built-ins. */
  resolveExtra: NodeActionsResolver;
  navigate: (_nodeId: string) => void;
};

export const NodeActionsContext = createContext<NodeActionsContextValue>({
  resolveExtra: declaredActionsResolver,
  navigate: () => {},
});

/**
 * The actions a node component offers in its menu: the shared built-ins
 * (highlight, isolate, group level) followed by whatever the App's resolver
 * returns (by default the node's `data.actions`).
 */
export function useNodeActions(
  id: string,
  data: DiagramNodeData | undefined,
  opts: { type?: string; isGroup?: boolean } = {},
): NodeAction[] {
  const { highlight, setHighlight, clearHighlight } = useHighlight();
  const groups = useGroups();
  const { resolveExtra, navigate } = useContext(NodeActionsContext);
  const { getEdges } = useReactFlow();

  const isGroup = opts.isGroup ?? groups.isGroup(id);
  const groupLevel = isGroup ? groups.getLevelOf(id) : undefined;
  const hasHighlight = highlight !== null;
  const { setLevel } = groups;
  const type = opts.type;

  return useMemo(
    () => [
      ...buildBuiltinActions({ nodeId: id, isGroup, groupLevel, hasHighlight, getEdges, setHighlight, clearHighlight, setLevel }),
      ...resolveExtra({ id, type, data: data ?? {} }, { navigate }),
    ],
    [id, data, type, isGroup, groupLevel, hasHighlight, getEdges, setHighlight, clearHighlight, setLevel, resolveExtra, navigate],
  );
}

import { createContext, useContext, useMemo } from 'react';
import { useReactFlow, useEdgesStore } from '@xyflow/react';
import type { DiagramNodeData } from '../types';
import { declaredActionsResolver, type NodeAction, type NodeActionsResolver } from '../actions';
import { edgeDirections, HAS_INCOMING, HAS_OUTGOING } from '../utils/highlight';
import { buildBuiltinActions } from './builtinActions';
import { useGroups } from './GroupContext';
import { useHighlight } from './HighlightContext';
import type { RunAct, RunContextValue } from './RunContext';

export type NodeActionsContextValue = {
  /** Metamodel-specific and host-declared actions, appended after the built-ins. */
  resolveExtra: NodeActionsResolver;
  navigate: (_nodeId: string) => void;
  /** Editing is on (docs §11): declared `edit` actions are offered and sent through `requestEdit`. */
  editing?: boolean;
  requestEdit?: (_nodeId: string, _edit: { op: string; [key: string]: unknown }) => void;
  /** Running the model (docs §13): operation entries ask for their act. */
  running?: boolean;
  act?: (_act: RunAct) => void;
  menus?: RunContextValue['menus'];
};

export const NodeActionsContext = createContext<NodeActionsContextValue>({
  resolveExtra: declaredActionsResolver,
  navigate: () => {},
});

/**
 * The actions a node component offers in its menu: the shared built-ins
 * (highlight, isolate, group level) followed by whatever the App's resolver
 * returns (by default the node's `data.actions`). Built-ins that would do
 * nothing are left out, so an unconnected node without declared actions gets
 * an empty list and no `⋯` menu.
 */
export function useNodeActions(
  id: string,
  data: DiagramNodeData | undefined,
  opts: { type?: string; isGroup?: boolean } = {},
): NodeAction[] {
  const { highlight, setHighlight, clearHighlight } = useHighlight();
  const groups = useGroups();
  const { resolveExtra, navigate, editing, requestEdit, running, act, menus } = useContext(NodeActionsContext);
  // only this card's asked menu: other cards' answers do not re-resolve its actions
  const menu = menus?.[id];
  const { getEdges } = useReactFlow();
  // A primitive selector, so the node only re-renders when its edge directions change.
  const directions = useEdgesStore((s) => edgeDirections(id, s.edges));
  const hasIncoming = (directions & HAS_INCOMING) !== 0;
  const hasOutgoing = (directions & HAS_OUTGOING) !== 0;

  const isGroup = opts.isGroup ?? groups.isGroup(id);
  const groupLevel = isGroup ? groups.getLevelOf(id) : undefined;
  const hasHighlight = highlight !== null;
  const { setLevel } = groups;
  const type = opts.type;

  return useMemo(
    () => [
      ...buildBuiltinActions({ nodeId: id, isGroup, groupLevel, hasHighlight, hasIncoming, hasOutgoing, getEdges, setHighlight, clearHighlight, setLevel }),
      ...resolveExtra({ id, type, data: data ?? {} }, { navigate, editing, requestEdit, running, act, menus: menu ? { [id]: menu } : undefined }),
    ],
    [id, data, type, isGroup, groupLevel, hasHighlight, hasIncoming, hasOutgoing, getEdges, setHighlight, clearHighlight, setLevel, resolveExtra, navigate, editing, requestEdit, running, act, menu],
  );
}

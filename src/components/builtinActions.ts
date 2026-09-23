import type { DiagramEdge, GroupLevel } from '../types';
import type { NodeAction } from '../actions';
import { incomingOf, neighbourhoodOf, outgoingOf, type Highlight } from '../utils/highlight';

export type BuiltinActionParams = {
  nodeId: string;
  isGroup: boolean;
  groupLevel?: GroupLevel;
  hasHighlight: boolean;
  /** Whether the node has visible incoming / outgoing edges; the graph actions are only offered when they would light something. */
  hasIncoming: boolean;
  hasOutgoing: boolean;
  /** The *display* edges (React Flow store), read at click time so nothing goes stale. */
  getEdges: () => DiagramEdge[];
  setHighlight: (_highlight: Highlight) => void;
  clearHighlight: () => void;
  setLevel?: (_groupId: string, _level: GroupLevel) => void;
};

const LEVEL_LABELS: Record<GroupLevel, string> = {
  1: 'Collapse (level 1)',
  2: 'Compact (level 2)',
  3: 'Expand (level 3)',
};

/** Actions every node gets from the shared layer, independent of the metamodel. */
export function buildBuiltinActions(p: BuiltinActionParams): NodeAction[] {
  const actions: NodeAction[] = [];
  if (p.hasIncoming) {
    actions.push({ id: 'highlight-incoming', label: 'Highlight incoming', group: 'graph', run: () => p.setHighlight(incomingOf(p.nodeId, p.getEdges())) });
  }
  if (p.hasOutgoing) {
    actions.push({ id: 'highlight-outgoing', label: 'Highlight outgoing', group: 'graph', run: () => p.setHighlight(outgoingOf(p.nodeId, p.getEdges())) });
  }
  if (p.hasIncoming || p.hasOutgoing) {
    actions.push({ id: 'isolate', label: 'Isolate neighbourhood', group: 'graph', run: () => p.setHighlight(neighbourhoodOf(p.nodeId, p.getEdges())) });
  }
  if (p.hasHighlight) {
    actions.push({ id: 'clear-highlight', label: 'Clear highlight', group: 'graph', run: p.clearHighlight });
  }
  if (p.isGroup && p.setLevel) {
    const setLevel = p.setLevel;
    for (const level of [1, 2, 3] as GroupLevel[]) {
      const current = p.groupLevel === level;
      actions.push({
        id: `level-${level}`,
        label: LEVEL_LABELS[level],
        group: 'level',
        checked: current,
        disabled: current,
        run: () => setLevel(p.nodeId, level),
      });
    }
  }
  return actions;
}

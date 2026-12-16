import { createContext, useContext } from 'react';
import type { DiagramEdge, DiagramNode } from '../types';

/**
 * Read access to the *base* nodes/edges `DiagramRenderer` owns — what
 * `useReactFlow().getNodes()/getEdges()` return is the group *projection*
 * (hidden members, synthetic `agg:` edges, dropped internal edges), which must
 * never end up in an export.
 */
export type BaseGraph = {
  getNodes: () => DiagramNode[];
  getEdges: () => DiagramEdge[];
};

export const BaseGraphContext = createContext<BaseGraph | null>(null);

export function useBaseGraph(): BaseGraph | null {
  return useContext(BaseGraphContext);
}

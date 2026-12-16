import { createContext, useContext } from 'react';
import type { GroupLevel } from '../types';
import type { DisplayState, LevelMap } from '../utils/group-projection';

/**
 * Group folding state, provided by `DiagramRenderer` to node components
 * (which React Flow instantiates and cannot receive props). The default value
 * is a no-op so nodes of renderers without groups keep working.
 */
export type GroupContextValue = {
  levels: LevelMap;
  groupIds: string[];
  isGroup: (_nodeId: string) => boolean;
  /**
   * The level a group is drawn at (1 when folded — also when folded because
   * its parent is at level 2), the parent's level for a member, 3 otherwise.
   */
  getLevelOf: (_nodeId: string) => GroupLevel;
  /** How the node is drawn under every enclosing group's level. */
  getDisplayOf: (_nodeId: string) => DisplayState;
  /**
   * Height of the header band the layout reserves above a group's members
   * (`groupHeader` of the hint that applies to the group, docs §2), or
   * undefined when the diagram has no layout hint (hand-placed groups).
   */
  getHeaderOf: (_groupId: string) => number | undefined;
  setLevel: (_groupId: string, _level: GroupLevel) => void;
  setAllLevels: (_level: GroupLevel) => void;
  /** Mirrors `EngineOptions.interactive`: levels are persisted only when true. */
  interactive: boolean;
};

export const NO_GROUPS: GroupContextValue = {
  levels: {},
  groupIds: [],
  isGroup: () => false,
  getLevelOf: () => 3,
  getDisplayOf: () => 'full',
  getHeaderOf: () => undefined,
  setLevel: () => {},
  setAllLevels: () => {},
  interactive: true,
};

export const GroupContext = createContext<GroupContextValue>(NO_GROUPS);

export function useGroups(): GroupContextValue {
  return useContext(GroupContext);
}

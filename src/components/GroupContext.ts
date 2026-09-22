import { createContext, useContext } from 'react';
import type { GroupLevel } from '../types';
import type { LevelMap } from '../utils/group-projection';

/**
 * Group folding state, provided by `DiagramRenderer` to node components
 * (which React Flow instantiates and cannot receive props). The default value
 * is a no-op so nodes of renderers without groups keep working.
 */
export type GroupContextValue = {
  levels: LevelMap;
  groupIds: string[];
  isGroup: (_nodeId: string) => boolean;
  /** Own level for a group, the parent's level for a member, 3 otherwise. */
  getLevelOf: (_nodeId: string) => GroupLevel;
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
  setLevel: () => {},
  setAllLevels: () => {},
  interactive: true,
};

export const GroupContext = createContext<GroupContextValue>(NO_GROUPS);

export function useGroups(): GroupContextValue {
  return useContext(GroupContext);
}

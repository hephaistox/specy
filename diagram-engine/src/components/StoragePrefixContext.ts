import { createContext, useContext } from 'react';

export const DEFAULT_STORAGE_PREFIX = 'entity-relation';

export const StoragePrefixContext = createContext<string>(DEFAULT_STORAGE_PREFIX);

export function useStoragePrefix(): string {
  return useContext(StoragePrefixContext);
}

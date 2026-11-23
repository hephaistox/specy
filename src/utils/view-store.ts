/**
 * Where the engine keeps the reader's edits (positions, sizes, fold levels,
 * edge edits, an imported diagram) under `<storagePrefix>-…` keys. `mount()`
 * gives every mount its own store (docs/DERIVED-DIAGRAMS.md §10): the
 * browser's localStorage by default, or memory for the life of the mount with
 * `persist: false`, so a host that stores the view itself is the one source
 * of truth. Every read and write of those keys goes through a store; nothing
 * in the engine touches `localStorage` directly.
 */
export type ViewStore = {
  getItem: (_key: string) => string | null;
  setItem: (_key: string, _value: string) => void;
  removeItem: (_key: string) => void;
};

/** The browser's localStorage; unavailable storage (private mode, sandbox) reads as empty. */
export const browserStore: ViewStore = {
  getItem: (key) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem: (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* storage full or unavailable: the edit lives as long as the page */
    }
  },
  removeItem: (key) => {
    try {
      localStorage.removeItem(key);
    } catch {
      /* unavailable */
    }
  },
};

/** A store that never leaves memory (`persist: false`). */
export function memoryStore(): ViewStore {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => { items.set(key, value); },
    removeItem: (key) => { items.delete(key); },
  };
}

/** A JSON object stored under `key`, or `{}` when absent or unreadable. */
export function readRecord<T>(store: ViewStore, key: string): Record<string, T> {
  try {
    const raw = JSON.parse(store.getItem(key) || '{}') as unknown;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, T>) : {};
  } catch {
    return {};
  }
}

export function writeRecord(store: ViewStore, key: string, value: Record<string, unknown>): void {
  store.setItem(key, JSON.stringify(value));
}

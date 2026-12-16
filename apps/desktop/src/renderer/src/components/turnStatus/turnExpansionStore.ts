import { useSyncExternalStore } from "react";

export interface ExpansionStore {
  isOpen(key: string): boolean;
  setOpen(key: string, next: boolean): void;
  subscribe(key: string, listener: () => void): () => void;
  clearSession(sessionId: string): void;
  reset(): void;
}

export function createExpansionStore(): ExpansionStore {
  const openMap = new Map<string, boolean>();
  const listeners = new Map<string, Set<() => void>>();

  const notify = (key: string) => {
    const set = listeners.get(key);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn();
    }
  };

  return {
    isOpen: (key) => openMap.get(key) === true,
    setOpen: (key, next) => {
      const prev = openMap.get(key) === true;
      if (prev === next) return;
      if (next) {
        openMap.set(key, true);
      } else {
        openMap.delete(key);
      }
      notify(key);
    },
    subscribe: (key, listener) => {
      let set = listeners.get(key);
      if (!set) {
        set = new Set();
        listeners.set(key, set);
      }
      set.add(listener);
      return () => {
        const cur = listeners.get(key);
        if (!cur) return;
        cur.delete(listener);
        if (cur.size === 0) listeners.delete(key);
      };
    },
    clearSession: (sessionId) => {
      const prefix = `${sessionId}:`;
      for (const k of Array.from(openMap.keys())) {
        if (k.startsWith(prefix)) {
          openMap.delete(k);
          notify(k);
        }
      }
    },
    reset: () => {
      const keys = Array.from(openMap.keys());
      openMap.clear();
      for (const k of keys) notify(k);
    },
  };
}

export const turnExpansionStore = createExpansionStore();

export function useExpansionOpen(
  scopeKey: string,
  store: ExpansionStore = turnExpansionStore,
): [boolean, (next: boolean) => void] {
  const open = useSyncExternalStore(
    (cb) => store.subscribe(scopeKey, cb),
    () => store.isOpen(scopeKey),
    () => false,
  );
  const setOpen = (next: boolean) => store.setOpen(scopeKey, next);
  return [open, setOpen];
}

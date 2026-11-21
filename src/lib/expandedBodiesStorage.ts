import { useEffect, useState } from 'react';

const EXPANDED_BODIES_STORAGE_PREFIX = 'simpleteam.expandedBodies.';
export const EXPANDED_BODIES_CHANGE_EVENT = 'simpleteam:expanded-bodies-changed';

export function getExpandedBodiesStorageKey(userId?: string | null): string {
  return `${EXPANDED_BODIES_STORAGE_PREFIX}${userId || 'anon'}`;
}

export function loadExpandedBodiesMap(userId?: string | null): Record<string, true> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(getExpandedBodiesStorageKey(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    const clean: Record<string, true> = {};
    if (Array.isArray(parsed)) {
      for (const id of parsed) {
        if (typeof id === 'string' && id) clean[id] = true;
      }
      return clean;
    }
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (v === true) clean[k] = true;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveExpandedBodiesMap(
  userId: string | null | undefined,
  map: Record<string, true>
): void {
  if (typeof window === 'undefined') return;
  try {
    const ids = Object.keys(map).filter((k) => map[k] === true);
    window.localStorage.setItem(getExpandedBodiesStorageKey(userId), JSON.stringify(ids));
  } catch {
    // ignore storage errors
  }
}

export function setBodyExpandedLocal(
  userId: string | null | undefined,
  cardId: string,
  expanded: boolean
): Record<string, true> {
  const current = loadExpandedBodiesMap(userId);
  if (expanded) {
    current[cardId] = true;
  } else {
    delete current[cardId];
  }
  saveExpandedBodiesMap(userId, current);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(EXPANDED_BODIES_CHANGE_EVENT, {
        detail: { userId: userId || 'anon', map: current },
      })
    );
  }
  return current;
}

export function useExpandedBodiesMap(userId?: string | null): Record<string, true> {
  const [map, setMap] = useState<Record<string, true>>(() => loadExpandedBodiesMap(userId));

  useEffect(() => {
    setMap(loadExpandedBodiesMap(userId));
    const expectedUserKey = userId || 'anon';
    const expectedStorageKey = getExpandedBodiesStorageKey(userId);

    const handleExpandedChange = (
      e: CustomEvent<{ userId: string; map: Record<string, true> }>
    ) => {
      if (e.detail?.userId === expectedUserKey && e.detail.map) {
        setMap(e.detail.map);
      }
    };

    const handleStorage = (e: StorageEvent) => {
      if (e.key === expectedStorageKey) {
        setMap(loadExpandedBodiesMap(userId));
      }
    };

    window.addEventListener(EXPANDED_BODIES_CHANGE_EVENT as any, handleExpandedChange);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(EXPANDED_BODIES_CHANGE_EVENT as any, handleExpandedChange);
      window.removeEventListener('storage', handleStorage);
    };
  }, [userId]);

  return map;
}

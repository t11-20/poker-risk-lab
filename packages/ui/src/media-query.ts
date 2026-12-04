'use client';

import { useSyncExternalStore } from 'react';

/** Structural, so a test needs no EventTarget. The listeners are optional for very old implementations. */
export interface MediaQueryState {
  readonly matches: boolean;
  addEventListener?(type: 'change', listener: () => void): void;
  removeEventListener?(type: 'change', listener: () => void): void;
}

/** `matchMedia` is optional because the server has none. */
export interface MediaQueryHost {
  matchMedia?(query: string): MediaQueryState;
}

export interface MediaQueryStore {
  readonly subscribe: (onStoreChange: () => void) => () => void;
  readonly getSnapshot: () => boolean;
}

/**
 * The query is looked up once, including a missing one. A host that gains `matchMedia` later is not
 * picked up, because that would change the answer under React without notifying it.
 */
export function createMediaQueryStore(host: MediaQueryHost | undefined, query: string): MediaQueryStore {
  let list: MediaQueryState | null = null;
  let resolved = false;

  const mediaQuery = (): MediaQueryState | null => {
    if (resolved) return list;
    resolved = true;
    if (host === undefined || typeof host.matchMedia !== 'function') return null;
    list = host.matchMedia(query);
    return list;
  };

  return {
    subscribe(onStoreChange: () => void): () => void {
      const current = mediaQuery();
      // Nothing to listen to, so the snapshot never changes. A no-op unsubscribe keeps React's contract.
      if (current === null || current.addEventListener === undefined) return () => undefined;
      current.addEventListener('change', onStoreChange);
      return () => current.removeEventListener?.('change', onStoreChange);
    },
    getSnapshot(): boolean {
      return mediaQuery()?.matches ?? false;
    },
  };
}

// One store per query, so `subscribe` keeps its identity across renders and N components share one listener.
const stores = new Map<string, MediaQueryStore>();

function sharedStore(query: string): MediaQueryStore {
  let store = stores.get(query);
  if (store === undefined) {
    store = createMediaQueryStore(typeof window === 'undefined' ? undefined : window, query);
    stores.set(query, store);
  }
  return store;
}

/** False on the server and at hydration, because a guessed `true` would change markup the server sent. */
const getServerSnapshot = (): boolean => false;

export function useMediaQuery(query: string): boolean {
  const { subscribe, getSnapshot } = sharedStore(query);
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

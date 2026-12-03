/** 320px at the default 16px text, so it holds at 200% text on a 360px phone and never at default size. */
export const NARROW_TEXT_QUERY = '(width < 20em)';

export interface NarrowTextQuery {
  readonly matches: boolean;
  addEventListener?(type: 'change', listener: () => void): void;
  removeEventListener?(type: 'change', listener: () => void): void;
}

export interface NarrowTextHost {
  matchMedia?(query: string): NarrowTextQuery;
}

export interface NarrowTextStore {
  readonly subscribe: (onStoreChange: () => void) => () => void;
  readonly getSnapshot: () => boolean;
}

/** The query is looked up once, as in `createReducedMotionStore`. */
export function createNarrowTextStore(host: NarrowTextHost | undefined): NarrowTextStore {
  let query: NarrowTextQuery | null = null;
  let resolved = false;

  const mediaQuery = (): NarrowTextQuery | null => {
    if (resolved) return query;
    resolved = true;
    if (host === undefined || typeof host.matchMedia !== 'function') return null;
    query = host.matchMedia(NARROW_TEXT_QUERY);
    return query;
  };

  return {
    subscribe(onStoreChange: () => void): () => void {
      const list = mediaQuery();
      if (list === null || list.addEventListener === undefined) return () => undefined;
      list.addEventListener('change', onStoreChange);
      return () => list.removeEventListener?.('change', onStoreChange);
    },
    getSnapshot(): boolean {
      return mediaQuery()?.matches ?? false;
    },
  };
}

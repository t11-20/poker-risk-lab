/** The part of `window` read here, so a test can stand in for it. */
export interface PageEvents extends EventTarget {
  readonly navigator: { readonly onLine: boolean };
  readonly document: EventTarget & { readonly visibilityState: string };
}

/** Runs now, or once when the connection returns. The caller must use the cancel it gives back. */
export function whenOnline(run: () => void, page: PageEvents = window): () => void {
  if (page.navigator.onLine) {
    run();
    return () => undefined;
  }
  const once = (): void => run();
  page.addEventListener('online', once, { once: true });
  return () => page.removeEventListener('online', once);
}

const SESSION_READ_LASTS_MS = 60 * 60 * 1_000;

export interface SessionKeeper {
  /** For a tab that never leaves the screen, so has no return. The first page is not a move. */
  readonly arrivedAt: (pathname: string) => void;
  /** A failed read counts as old, so the next return or move tries again. */
  readonly settled: (ok: boolean) => void;
  readonly stop: () => void;
}

/**
 * Calls `read` on a return to the tab, or a move between pages, once the last good read is an hour old.
 * Only a read the browser makes itself renews the session cookie, and a server render makes none.
 */
export function keepSession(read: () => void, page: PageEvents = window): SessionKeeper {
  let goodAt = Number.NEGATIVE_INFINITY;
  let at: string | null = null;
  let cancelWait = (): void => undefined;
  const readIfOld = (): void => {
    if (Date.now() - goodAt >= SESSION_READ_LASTS_MS) read();
  };
  const check = (): void => {
    cancelWait();
    cancelWait = whenOnline(readIfOld, page);
  };
  const onVisibility = (): void => {
    if (page.document.visibilityState === 'visible') check();
  };
  page.document.addEventListener('visibilitychange', onVisibility);
  return {
    arrivedAt: (pathname) => {
      const moved = at !== null && at !== pathname;
      at = pathname;
      if (moved) check();
    },
    settled: (ok) => {
      goodAt = ok ? Date.now() : Number.NEGATIVE_INFINITY;
    },
    stop: () => {
      cancelWait();
      page.document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}

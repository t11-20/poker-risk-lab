/**
 * `useMediaQuery` and the store under it. There is no client renderer here, so a query change is
 * tested as the notification and the new snapshot that React re-renders on.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createMediaQueryStore, type MediaQueryHost, useMediaQuery } from '../src/media-query.ts';

interface FakeWindow {
  readonly host: MediaQueryHost;
  readonly asked: string[];
  set(query: string, matches: boolean): void;
  listeners(query: string): number;
}

function fakeWindow(initial: Record<string, boolean>): FakeWindow {
  const matches = new Map(Object.entries(initial));
  const listeners = new Map<string, Set<() => void>>();
  const asked: string[] = [];
  const of = (query: string): Set<() => void> => {
    let set = listeners.get(query);
    if (set === undefined) {
      set = new Set();
      listeners.set(query, set);
    }
    return set;
  };
  return {
    asked,
    host: {
      matchMedia(query: string) {
        asked.push(query);
        return {
          get matches() {
            return matches.get(query) ?? false;
          },
          addEventListener: (_type: 'change', listener: () => void) => of(query).add(listener),
          removeEventListener: (_type: 'change', listener: () => void) => of(query).delete(listener),
        };
      },
    },
    set(query: string, next: boolean): void {
      matches.set(query, next);
      for (const listener of of(query)) listener();
    },
    listeners: (query: string) => of(query).size,
  };
}

const NARROW = '(width < 20em)';
const PHONE = '(width < 24em)';

test('a query change notifies the subscriber, and the snapshot follows it', () => {
  const media = fakeWindow({ [NARROW]: false });
  const store = createMediaQueryStore(media.host, NARROW);
  let notified = 0;
  const unsubscribe = store.subscribe(() => {
    notified += 1;
  });
  assert.equal(store.getSnapshot(), false);
  media.set(NARROW, true);
  assert.equal(notified, 1);
  assert.equal(store.getSnapshot(), true);

  unsubscribe();
  assert.equal(media.listeners(NARROW), 0, 'unsubscribing must remove the listener');
  media.set(NARROW, false);
  assert.equal(notified, 1, 'an unsubscribed store is not notified');
});

test('each store asks for its own query, and a change to one does not notify the other', () => {
  const media = fakeWindow({ [NARROW]: true, [PHONE]: false });
  const narrow = createMediaQueryStore(media.host, NARROW);
  const phone = createMediaQueryStore(media.host, PHONE);
  let narrowNotified = 0;
  narrow.subscribe(() => {
    narrowNotified += 1;
  });
  phone.subscribe(() => undefined);
  assert.deepEqual([narrow.getSnapshot(), phone.getSnapshot()], [true, false]);
  media.set(PHONE, true);
  assert.equal(narrowNotified, 0);
  assert.deepEqual(media.asked, [NARROW, PHONE]);
});

test('with no matchMedia the snapshot is false and subscribing is a no-op', () => {
  const store = createMediaQueryStore({}, NARROW);
  assert.equal(store.getSnapshot(), false);
  assert.doesNotThrow(() => store.subscribe(() => undefined)());
});

function Probe({ query }: { readonly query: string }): ReactElement {
  return createElement('output', null, String(useMediaQuery(query)));
}

const hadWindow = 'window' in globalThis;
after(() => {
  if (!hadWindow) Reflect.deleteProperty(globalThis, 'window');
});

test('the server render is false even where the query matches, so hydration sees the same markup', () => {
  const media = fakeWindow({ [NARROW]: true });
  Reflect.set(globalThis, 'window', media.host);
  assert.equal(renderToStaticMarkup(createElement(Probe, { query: NARROW })), '<output>false</output>');
});

test('each caller keeps its own breakpoint', () => {
  const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
  assert.match(read('../src/narrow-text.ts'), /NARROW_TEXT_QUERY = '\(width < 20em\)';/u);
  assert.match(read('../src/components/NarrowText.tsx'), /useMediaQuery\(NARROW_TEXT_QUERY\)/u);
  assert.match(
    read('../src/motion/usePrefersReducedMotion.ts'),
    /return useMediaQuery\(REDUCED_MOTION_QUERY\);/u,
  );
});

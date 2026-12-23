/** Coming back to a page: what waits for the connection, and when the header reads the session again. */

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { describe, it, type TestContext } from 'node:test';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { notifySessionChanged } from '../src/lib/api.ts';
import { keepSession, whenOnline } from '../src/lib/page-return.ts';
import { ClientHooks, importWithClientHooks, stubBrowserGlobal } from './client-hooks.ts';
import { json, outage } from './page-render.ts';

const HOUR = 60 * 60 * 1_000;

function fakePage() {
  const navigator = { onLine: true };
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const page = Object.assign(new EventTarget(), { navigator, document });
  return {
    page,
    offline: () => {
      navigator.onLine = false;
    },
    online: () => {
      navigator.onLine = true;
      page.dispatchEvent(new Event('online'));
    },
    show: (visibilityState: 'visible' | 'hidden') => {
      document.visibilityState = visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
    },
  };
}

describe('waiting for the connection', () => {
  it('runs at once online, and exactly once after coming back online', () => {
    const { page, offline, online } = fakePage();
    let runs = 0;
    const run = () => {
      runs += 1;
    };
    whenOnline(run, page);
    assert.equal(runs, 1);
    offline();
    whenOnline(run, page);
    assert.equal(runs, 1);
    online();
    online();
    assert.equal(runs, 2);
  });

  it('never runs once cancelled', () => {
    const { page, offline, online } = fakePage();
    offline();
    whenOnline(() => assert.fail('ran for a page that is gone'), page)();
    online();
  });
});

describe('reading the session again', () => {
  function kept(t: TestContext) {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const fake = fakePage();
    const seen = { reads: 0 };
    const keeper = keepSession(() => {
      seen.reads += 1;
    }, fake.page);
    keeper.arrivedAt('/');
    keeper.settled(true);
    assert.equal(seen.reads, 0, 'the first page is the header’s own read');
    return { ...fake, keeper, seen, wait: (ms: number) => t.mock.timers.tick(ms) };
  }

  it('happens on a return to the tab, or a move, an hour after the last good read', (t) => {
    const { keeper, seen, wait, show } = kept(t);
    wait(HOUR - 1);
    show('hidden');
    show('visible');
    keeper.arrivedAt('/learn');
    assert.equal(seen.reads, 0);
    wait(1);
    show('hidden');
    assert.equal(seen.reads, 0, 'read for a tab nobody can see');
    show('visible');
    assert.equal(seen.reads, 1);
    keeper.settled(true);
    keeper.arrivedAt('/lab');
    assert.equal(seen.reads, 1);
    wait(HOUR);
    keeper.arrivedAt('/lab');
    assert.equal(seen.reads, 1, 'the same page is not a move');
    keeper.arrivedAt('/record');
    assert.equal(seen.reads, 2);
  });

  it('is tried again at the next chance after a failure', (t) => {
    const { keeper, seen, show } = kept(t);
    keeper.settled(false);
    show('visible');
    assert.equal(seen.reads, 1);
  });

  it('waits for the connection, and asks once however often the tab was shown meanwhile', (t) => {
    const { seen, wait, show, offline, online } = kept(t);
    wait(HOUR);
    offline();
    show('visible');
    show('visible');
    assert.equal(seen.reads, 0);
    online();
    assert.equal(seen.reads, 1);
  });

  it('stops with the header', (t) => {
    const { keeper, seen, wait, show, offline, online } = kept(t);
    wait(HOUR);
    offline();
    show('visible');
    keeper.stop();
    online();
    show('visible');
    assert.equal(seen.reads, 0);
  });
});

const navigationUrl = `data:text/javascript,${encodeURIComponent(`
  let at = '/';
  export function goTo(pathname) { at = pathname; }
  export function usePathname() { return at; }
  // page-return.test
`)}`;
const { goTo } = (await import(navigationUrl)) as { goTo(pathname: string): void };
const headerPath = '../src/components/SiteHeader.tsx';
const headerUrl = new URL(headerPath, import.meta.url).href;
const navigationHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/navigation' && context.parentURL === headerUrl) {
      return { url: navigationUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { SiteHeader } = await importWithClientHooks<{
  SiteHeader(props: { fallbackUnits: number }): ReactElement;
}>(headerPath).finally(() => navigationHook.deregister());

/** The figure in the units badge, or null when the header says it has none. */
function shownUnits(node: ReactNode): number | null {
  if (Array.isArray(node)) return node.map(shownUnits).find((units) => units !== null) ?? null;
  if (!isValidElement<{ units?: number; children?: ReactNode }>(node)) return null;
  return node.props.units ?? shownUnits(node.props.children);
}

describe('the header', () => {
  async function openHeader(t: TestContext, up = true) {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const fake = fakePage();
    stubBrowserGlobal(t, 'window', fake.page);
    const api = { reads: 0, up };
    t.mock.method(globalThis, 'fetch', () => {
      api.reads += 1;
      const user = { id: 'usr_reader', displayName: 'Guest', kind: 'guest', units: 4_321 };
      return api.up ? json(200, { user, csrfToken: 'guest' }) : Promise.reject(outage());
    });
    const hooks = new ClientHooks();
    const show = async (pathname: string) => {
      goTo(pathname);
      const tree = hooks.render(() => SiteHeader({ fallbackUnits: 1_000 }));
      hooks.commit();
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      return tree;
    };
    await show('/');
    assert.equal(shownUnits(await show('/')), up ? 4_321 : null);
    assert.equal(api.reads, 1);
    return {
      api,
      show,
      returnToTab: () => fake.show('visible'),
      close: () => hooks.unmount(),
      wait: (ms: number) => t.mock.timers.tick(ms),
    };
  }

  it('reads the session again on a move an hour later, and never once it is gone', async (t) => {
    const { api, show, wait, returnToTab, close } = await openHeader(t);
    await show('/learn');
    assert.equal(api.reads, 1);
    wait(HOUR);
    await show('/lab');
    assert.equal(api.reads, 2);
    wait(HOUR);
    close();
    returnToTab();
    assert.equal(api.reads, 2);
  });

  it('keeps the balance it confirmed when that later read fails, and tries again', async (t) => {
    const { api, show, wait } = await openHeader(t);
    wait(HOUR);
    api.up = false;
    await show('/learn');
    assert.equal(api.reads, 2);
    assert.equal(shownUnits(await show('/learn')), 4_321);
    api.up = true;
    await show('/lab');
    assert.equal(api.reads, 3);
  });

  it('gives no figure when the first read fails', async (t) => {
    const { api } = await openHeader(t, false);
    assert.equal(api.up, false);
  });

  it('gives no figure when the read after a mutation fails', async (t) => {
    const { api, show } = await openHeader(t);
    api.up = false;
    notifySessionChanged();
    await show('/');
    assert.equal(shownUnits(await show('/')), null);
  });
});

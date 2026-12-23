/** Coming back to a page: what waits for the connection, and when the header reads the session again. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, type TestContext } from 'node:test';
import { keepSession, whenOnline } from '../src/lib/page-return.ts';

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

  it('is wired to the header’s own read', () => {
    const header = readFileSync(new URL('../src/components/SiteHeader.tsx', import.meta.url), 'utf8');
    assert.match(header, /keepSession\(\(\) => \{\s*if \(inFlight === 0\) readSession\(\);/u);
    assert.match(header, /keeper\.settled\(result\.ok\);/u);
    assert.match(header, /keeper\.stop\(\);/u);
    assert.match(header, /useEffect\(\(\) => keeperRef\.current\?\.arrivedAt\(pathname\), \[pathname\]\);/u);
  });
});

/**
 * A new decision pulled the page back down while the reader was scrolling up to look at the table
 * (390x844: 1171 to 582 under the wheel, then 582 to 1227 against it). The follow now keeps out of the
 * way of a reader who has scrolled away since they last acted. Positions are measured scrollY values.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type * as LiveTableModule from '../src/app/play/LiveTable.tsx';
import {
  anchorAfterFollow,
  readerScrolledAway,
  stillGliding,
  watchDelta,
} from '../src/lib/follow-the-table.ts';
import { stubBrowserGlobal } from './client-hooks.ts';
import { importPage } from './page-render.ts';

const { actedAt, scrollFollowing, stopGlide } = await importPage<
  Pick<typeof LiveTableModule, 'actedAt' | 'scrollFollowing' | 'stopGlide'>
>('../src/app/play/LiveTable.tsx');

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const live = (): string => readFileSync(join(SRC, 'app', 'play', 'LiveTable.tsx'), 'utf8');

const PHONE = { maxScroll: 2400, viewHeight: 844 } as const;

describe('whether the reader has scrolled away from the band since they last acted', () => {
  it('says yes for the traces where the page was pulled against the reader', () => {
    assert.equal(readerScrolledAway({ ...PHONE, anchor: 1171, scrollY: 582 }), true);
    assert.equal(readerScrolledAway({ ...PHONE, anchor: 1248, scrollY: 0 }), true);
    assert.equal(readerScrolledAway({ maxScroll: 1900, viewHeight: 1112, anchor: 554, scrollY: 0 }), true);
  });

  it('says no for a reader who stayed put or only nudged the page', () => {
    assert.equal(readerScrolledAway({ ...PHONE, anchor: 1283, scrollY: 1283 }), false);
    assert.equal(readerScrolledAway({ ...PHONE, anchor: 1283, scrollY: 1203 }), false);
    assert.equal(readerScrolledAway({ ...PHONE, anchor: 1283, scrollY: 1363 }), false);
  });

  it('leaves the page in place at hand end after the reader scrolls above or below the band', () => {
    const complete = {
      bandTop: 240,
      bandBottom: 630,
      tableBottom: 50,
      viewTop: 90,
      viewBottom: 780,
      edge: 'complete',
    } as const;
    assert.equal(watchDelta(complete), -150);
    for (const scrollY of [866, 1700]) {
      const readerAway = readerScrolledAway({ ...PHONE, anchor: 1283, scrollY });
      assert.equal(readerAway, true, String(scrollY));
      assert.equal(watchDelta({ ...complete, readerAway }), 0);
    }
  });

  it('says no before the reader has acted at all, so the first decision is still followed', () => {
    assert.equal(readerScrolledAway({ ...PHONE, anchor: null, scrollY: 0 }), false);
  });

  it('does not read a page that shrank under the anchor as the reader scrolling up', () => {
    assert.equal(readerScrolledAway({ ...PHONE, maxScroll: 565, anchor: 1283, scrollY: 565 }), false);
    assert.equal(readerScrolledAway({ ...PHONE, maxScroll: 565, anchor: 1283, scrollY: 0 }), true);
  });
});

/** The decision follow asks before it scrolls, and both its own scrolls and the reader's acts re-anchor. */
const keyedOnIntent = (source: string): boolean => {
  const hook = /function useFollowTheTable\([\s\S]*?\n\}\n/u.exec(source)?.[0] ?? '';
  const turn = /useEffect\(\(\) => \{\s*if \(turnEdge === ''\) return;[\s\S]*?\}, \[/u.exec(hook)?.[0] ?? '';
  return (
    /const away = readerScrolledAway\(/u.test(turn) &&
    /if \(sized !== 0 && !away\) follow\(sized\);/u.test(turn) &&
    /if \(by !== 0 && !away\) follow\(by\);/u.test(turn) &&
    /acted: \(\) => \{\s*anchor\.current = actedAt\(glide\.current\);\s*\}/u.test(hook) &&
    /const act = \(action: TableAction\): void => \{\s*follow\.acted\(\);/u.test(source) &&
    /function scrollFollowing[^{]*\{\s*const from = window\.scrollY;\s*const to = anchorAfterFollow\(from, by, [^;]*;\s*anchor\.current = to;/u.test(
      source,
    )
  );
};

/**
 * Pressing Deal is an act, and a hand's first frame can already be the reader's turn. The card's Deal
 * pressed from the top left the buttons off screen at 834 and 1440 while the anchor was the last fold's.
 */
const anchorsEachHand = (source: string): boolean => {
  const hook = /function useFollowTheTable\([\s\S]*?\n\}\n/u.exec(source)?.[0] ?? '';
  const reset =
    /useEffect\(\(\) => \{\s*if \(handId === null \|\| handId === anchoredHand\.current\) return;\s*anchoredHand\.current = handId;\s*stopGlide\(anchor, glide\);\s*anchor\.current = window\.scrollY;\s*\}, \[handId\]\);/u.exec(
      hook,
    );
  const turn = hook.indexOf('const away = readerScrolledAway(');
  return reset !== null && turn > reset.index;
};

describe('the follow’s own scroll moves the anchor to where it ends', () => {
  it('so a follow that scrolled the page up is not then read as the reader scrolling away', () => {
    assert.equal(anchorAfterFollow(1248, -700, 2400), 548);
    assert.equal(
      readerScrolledAway({ ...PHONE, anchor: anchorAfterFollow(1248, -700, 2400), scrollY: 548 }),
      false,
    );
    assert.equal(anchorAfterFollow(100, -400, 2400), 0);
    assert.equal(anchorAfterFollow(2300, 400, 2400), 2400);
  });
});

/** Every effect that measures the page stops the follow's own scroll first. */
const measuresAtRest = (source: string): boolean => {
  const hook = /function useFollowTheTable\([\s\S]*?\n\}\n/u.exec(source)?.[0] ?? '';
  const measures = [...hook.matchAll(/const away = readerScrolledAway\(/gu)].map(({ index }) => index);
  const stops = [...hook.matchAll(/stopGlide\(anchor, glide\);/gu)].map(({ index }) => index);
  return (
    measures.length === 2 && measures.every((at) => stops.some((stop) => at - stop > 0 && at - stop < 200))
  );
};

describe('a turn that arrives while the follow is still scrolling', () => {
  // 844x390: the scroll from 1016 to 788 at a hand's end took the next hand's buttons off the screen.
  const glide = { from: 1016, to: 788, startedAt: 5_000 };

  it('stops that scroll, and no other', () => {
    assert.equal(stillGliding(glide, 1_013, 5_020), true);
    assert.equal(stillGliding(glide, 1_100, 5_020), false, 'the reader went the other way');
    assert.equal(stillGliding(glide, 900, 6_500), false, 'that scroll is long over');
  });

  it('moves the real page only while its own scroll runs', (t) => {
    const calls: ScrollToOptions[] = [];
    const page = {
      scrollY: 1_016,
      innerHeight: 390,
      scrollTo: (to: ScrollToOptions) => calls.push(to),
      scrollBy: (by: ScrollToOptions) => calls.push(by),
    };
    stubBrowserGlobal(t, 'window', page);
    stubBrowserGlobal(t, 'document', { documentElement: { scrollHeight: 4_192 } });
    let now = 5_000;
    t.mock.method(performance, 'now', () => now);
    const anchor = { current: null as number | null };
    const moving: Parameters<typeof stopGlide>[1] = { current: null };

    scrollFollowing(anchor, moving, -228, false);
    assert.deepEqual([anchor.current, calls.pop()], [788, { top: -228, behavior: 'smooth' }]);
    page.scrollY = 1_013;
    now += 20;
    assert.equal(actedAt(moving.current), 788, 'an act mid-scroll is where the scroll ends');
    stopGlide(anchor, moving);
    assert.deepEqual(calls.splice(0), [{ top: 1_013, behavior: 'instant' }]);
    assert.deepEqual([anchor.current, moving.current], [1_013, null]);

    // The scroll was forgotten when it ended, so 300px back up is the reader's own.
    anchor.current = 788;
    page.scrollY = 488;
    stopGlide(anchor, moving);
    assert.deepEqual([calls.length, anchor.current, actedAt(moving.current)], [0, 788, 488]);
    assert.equal(readerScrolledAway({ anchor: 788, scrollY: 488, maxScroll: 3_802, viewHeight: 390 }), true);

    scrollFollowing(anchor, moving, 100, true);
    assert.equal(moving.current, null, 'a reader with reduced motion has no scroll to stop');
  });

  it('is forgotten at its end, and when the reader scrolls', () => {
    const hook = /function useForgottenGlide\([\s\S]*?\n\}\n/u.exec(live())?.[0] ?? '';
    for (const event of ['scrollend', 'wheel', 'touchmove', 'keydown']) {
      assert.equal(hook.split(`EventListener('${event}'`).length, 3, `${event} is added and removed`);
    }
    assert.match(live(), /const glide = useRef<Glide \| null>\(null\);\s*useForgottenGlide\(glide\);/u);
  });

  it('is measured only after the scroll has stopped', () => {
    const source = live();
    assert.ok(measuresAtRest(source));
    assert.equal(
      measuresAtRest(source.replaceAll('stopGlide(anchor, glide);', '')),
      false,
      'NEGATIVE CONTROL',
    );
  });
});

describe('a new hand starts the reader afresh', () => {
  it('re-anchors on the hand id before the turn effect reads the anchor', () => {
    assert.ok(anchorsEachHand(live()), 'a hand whose first frame is the reader’s turn keeps the old anchor');
  });

  it('NEGATIVE CONTROL: the reset inside the watch, which a turn skips, fails the predicate', () => {
    const old = `function useFollowTheTable(live: LiveTableModel, band: Band): void {
  useEffect(() => {
    if (turnEdge === '') return;
    const away = readerScrolledAway({ anchor: anchor.current });
  }, [turnEdge]);
  useEffect(() => {
    if (watchEdge === null) return;
    if (dealt) anchor.current = window.scrollY;
  }, [watchEdge]);
}
`;
    assert.equal(anchorsEachHand(old), false);
  });
});

describe('the live table keys its decision follow on that', () => {
  it('skips the scroll for a reader who scrolled away, and anchors on each act', () => {
    assert.ok(keyedOnIntent(live()), 'useFollowTheTable scrolls on every turn edge again');
  });

  it('NEGATIVE CONTROL: the follow before, which scrolled on every turn edge, fails the predicate', () => {
    const old = `function useFollowTheTable(live: LiveTableModel, band: Band): void {
  useEffect(() => {
    if (turnEdge === '') return;
    const element = band.current;
    if (element === null || typingElsewhere(element)) return;
    const sized = stuckRowScroll(element);
    if (sized !== null) {
      if (sized !== 0) window.scrollBy({ top: sized, behavior: reduced ? 'auto' : 'smooth' });
      return;
    }
    const by = inFlowRowScroll(element);
    if (by !== 0) window.scrollBy({ top: by, behavior: reduced ? 'auto' : 'smooth' });
  }, [turnEdge, handEdge, band, reduced]);
}
const act = (action: TableAction): void => live.act(action);
`;
    assert.equal(keyedOnIntent(old), false);
  });
});

describe('the header rows the follow rounds to', () => {
  it('are read from the class the table header renders, so the rounding cannot turn off quietly', () => {
    assert.match(live(), /document\.querySelector\('\.prl-table__header'\)/u);
    const table = readFileSync(
      join(SRC, '..', '..', '..', 'packages', 'ui', 'src', 'components', 'PokerTable.tsx'),
      'utf8',
    );
    assert.match(table, /className="prl-table__header"/u);
  });
});

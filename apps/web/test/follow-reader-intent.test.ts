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
import {
  anchorAfterFollow,
  glideAfterScroll,
  glideAhead,
  glideIsLive,
  glideOffCourse,
  readerScrolledAway,
  watchDelta,
} from '../src/lib/follow-the-table.ts';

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

describe('a notice above the table moves the page, not the reader', () => {
  // 844x390: the notice took scrollY from 910 to 1028 between the reader's fold and their next turn.
  const SIDEWAYS = { maxScroll: 1789, viewHeight: 390 } as const;

  it('says no whether or not the browser scrolled along with the table', () => {
    assert.equal(readerScrolledAway({ ...SIDEWAYS, anchor: 910, shifted: 118, scrollY: 1028 }), false);
    assert.equal(readerScrolledAway({ ...SIDEWAYS, anchor: 1043, shifted: -118, scrollY: 925 }), false);
    assert.equal(readerScrolledAway({ ...SIDEWAYS, anchor: 0, shifted: 118, scrollY: 0 }), false);
  });

  it('says yes for a reader who scrolled as well', () => {
    assert.equal(readerScrolledAway({ ...SIDEWAYS, anchor: 910, shifted: 118, scrollY: 728 }), true);
    assert.equal(readerScrolledAway({ ...SIDEWAYS, anchor: 910, shifted: 0, scrollY: 1028 }), true);
  });
});

/** The decision follow asks before it scrolls, and both its own scrolls and the reader's acts re-anchor. */
const keyedOnIntent = (source: string): boolean => {
  const hook = /function useFollowTheTable\([\s\S]*?\n\}\n/u.exec(source)?.[0] ?? '';
  const turn = /useEffect\(\(\) => \{\s*if \(turnEdge === ''\) return;[\s\S]*?\}, \[/u.exec(hook)?.[0] ?? '';
  return (
    /return anchor\.readerIsAway\(\);/u.test(turn) &&
    /const away = readerIsAway\(\);/u.test(turn) &&
    /if \(sized !== 0 && !away\) follow\(sized\);/u.test(turn) &&
    /if \(by !== 0 && !away\) follow\(by\);/u.test(turn) &&
    /acted: \(\) => \{\s*anchor\.mark\(\);\s*\}/u.test(hook) &&
    /const act = \(action: TableAction\): void => \{\s*follow\.acted\(\);/u.test(source)
  );
};

/**
 * Pressing Deal is an act, and a hand's first frame can already be the reader's turn. The card's Deal
 * pressed from the top left the buttons off screen at 834 and 1440 while the anchor was the last fold's.
 */
const anchorsEachHand = (source: string): boolean => {
  const hook = /function useFollowTheTable\([\s\S]*?\n\}\n/u.exec(source)?.[0] ?? '';
  const reset =
    /useEffect\(\(\) => \{\s*if \(handId === null \|\| handId === anchoredHand\.current\) return;\s*anchoredHand\.current = handId;\s*anchor\.mark\(\);\s*\}, \[handId, anchor\]\);/u.exec(
      hook,
    );
  const turn = hook.indexOf('anchor.readerIsAway()');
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

describe('who moved the page while the follow scrolls it', () => {
  // 844x390: the scroll from 1016 to 788 at a hand's end took the next hand's buttons off the screen.
  const glide = { from: 1016, to: 788, reached: 900, movedAt: 5_100, startedAt: 5_000 };

  it('is something else when the page moves back or past the end', () => {
    assert.equal(glideOffCourse(glide, 860), false);
    assert.equal(glideOffCourse(glide, 788), false);
    assert.equal(glideOffCourse(glide, 920), true);
    assert.equal(glideOffCourse(glide, 700), true);
  });

  it('keeps the furthest point through small moves back, so a slow drag still adds up', () => {
    const nudged = glideAfterScroll(glide, 905, 5_120);
    assert.equal(nudged.reached, 900);
    assert.equal(glideOffCourse(nudged, 910), true);
    assert.equal(glideAfterScroll(glide, 920, 5_120).reached, 920, 'the scroll runs on from there');
  });

  it('expects more movement only while the page is moving and short of the end', () => {
    assert.equal(glideAhead(glide, 900, 3_802, 5_150), -112);
    assert.equal(glideAhead(glide, 900, 3_802, 5_250), 0, 'the page has stopped');
    assert.equal(glideAhead(glide, 780, 3_802, 5_150), 0, 'the page is past the end');
    assert.equal(glideAhead(null, 900, 3_802, 5_150), 0);
    assert.equal(glideIsLive(glide, 6_001), false);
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
    const away = anchor.readerIsAway();
  }, [turnEdge]);
  useEffect(() => {
    if (watchEdge === null) return;
    if (dealt) anchor.mark();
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

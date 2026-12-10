/**
 * A new decision pulled the page back down while the reader was scrolling up to look at the table
 * (390x844: 1171 to 582 under the wheel, then 582 to 1227 against it). The follow now keeps out of the
 * way of a reader who has scrolled well up since they last acted. Positions are measured scrollY values.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readerScrolledAway } from '../src/lib/follow-the-table.ts';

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
    assert.equal(readerScrolledAway({ ...PHONE, anchor: 1283, scrollY: 1700 }), false);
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
    /anchor\.current = window\.scrollY;/u.test(hook) &&
    /const act = \(action: TableAction\): void => \{\s*follow\.acted\(\);/u.test(source)
  );
};

describe('the live table keys its decision follow on that', () => {
  it('skips the scroll for a reader who scrolled away, and anchors on each act', () => {
    assert.ok(keyedOnIntent(live()), 'useFollowTheTable scrolls on every turn edge again');
  });

  it('NEGATIVE CONTROL: the follow before, which scrolled on every turn edge, fails the predicate', () => {
    const old = `function useFollowTheTable(live: LiveTableModel, band: RefObject<HTMLDivElement | null>): void {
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

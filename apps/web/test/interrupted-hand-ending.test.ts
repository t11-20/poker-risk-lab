/**
 * A hand closed by a server restart reaches the web with `interrupted: true` and `endedByFold: false`.
 * The history row and the review header name its ending through `endingChipFor`, tested here by
 * behaviour. The pages are `.tsx` that import `@prl/ui`, which this runner cannot load, so the one
 * call each makes is read from source and pinned to its exact argument.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { HandSummary } from '@prl/contracts';
import {
  HAND_PAGE_SIZE,
  REVIEW_HAND_FOLDED,
  REVIEW_HAND_SHOWDOWN,
  REVIEW_HAND_SUMMARIES,
} from '../src/fixtures/review.ts';
import { ENDING_CHIP, endingChipFor, handEnding } from '../src/lib/hand-ending.ts';

/** How the API sends one. */
const INTERRUPTED: HandSummary = { ...REVIEW_HAND_FOLDED.hand, endedByFold: false, interrupted: true };

describe('the ending of an interrupted hand', () => {
  it('wins over the fold flag in either state', () => {
    assert.equal(handEnding({ endedByFold: false, interrupted: true }), 'interrupted');
    assert.equal(handEnding({ endedByFold: true, interrupted: true }), 'interrupted');
    assert.equal(handEnding({ endedByFold: true }), 'no-showdown');
    assert.equal(handEnding({ endedByFold: false }), 'showdown');
  });

  it('gives an interrupted summary the interrupted chip, never a fold or a showdown', () => {
    assert.deepEqual(endingChipFor(INTERRUPTED), { tone: 'caution', glyph: '‖', label: 'interrupted' });
    assert.notDeepEqual(endingChipFor(INTERRUPTED), ENDING_CHIP.showdown);
    assert.notDeepEqual(endingChipFor(INTERRUPTED), ENDING_CHIP['no-showdown']);
  });

  it('keeps the chip of every other ending', () => {
    assert.deepEqual(endingChipFor(REVIEW_HAND_FOLDED.hand), {
      tone: 'neutral',
      glyph: '⤶',
      label: 'no showdown',
    });
    assert.deepEqual(endingChipFor(REVIEW_HAND_SHOWDOWN.hand), {
      tone: 'info',
      glyph: '⇄',
      label: 'showdown',
    });
  });

  it('shows an unfinished hand as in progress when the result flag has its default value', () => {
    const hand = { ...REVIEW_HAND_SHOWDOWN.hand, completedAt: null };
    assert.equal(endingChipFor(hand).label, 'in progress');
  });

  it('is painted by the history fixture on its first page, so the layout and contrast gates see it', () => {
    const newestFirst = [...REVIEW_HAND_SUMMARIES].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    const firstPage = newestFirst.slice(0, HAND_PAGE_SIZE);
    const shown = firstPage.filter((hand) => endingChipFor(hand).label === 'interrupted');
    assert.equal(shown.length, 1, 'no interrupted row on the first page of /review');
    assert.equal(shown[0]?.endedByFold, false, 'the fixture row is not shaped the way the API sends one');
  });
});

/** Each page that shows an ending chip, and the one call it must make. */
const SITES = [
  { file: 'src/app/review/page.tsx', call: 'endingChipFor(hand)' },
  { file: 'src/app/review/[handId]/page.tsx', call: 'endingChipFor(review.hand)' },
] as const;

describe('every page that names an ending', () => {
  for (const { file, call } of SITES) {
    it(`${file} hands the whole summary to endingChipFor and decides nothing itself`, () => {
      const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
      const calls = [...source.matchAll(/endingChipFor\(([^)]*)\)/gu)].map(
        (match) => `endingChipFor(${match[1]})`,
      );
      assert.deepEqual(calls, [call]);
      for (const banned of [/handEnding\(/u, /ENDING_CHIP/u, /\bendedByFold\b/u, /\binterrupted\b/u]) {
        assert.doesNotMatch(source, banned, `${file} decides the ending itself: ${banned}`);
      }
    });
  }

  it('reaches the history row through the summary it renders', () => {
    const source = readFileSync(new URL('../src/app/review/page.tsx', import.meta.url), 'utf8');
    assert.match(source, /function EndingChip\(\{ hand \}: \{ readonly hand: HandSummary \}\)/u);
    assert.equal([...source.matchAll(/<EndingChip hand=\{hand\} \/>/gu)].length, 1);
  });
});

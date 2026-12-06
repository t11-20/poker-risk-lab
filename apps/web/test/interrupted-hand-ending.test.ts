/**
 * A hand closed by a server restart reaches the web with `interrupted: true` and `endedByFold: false`.
 * Every place that names how a hand ended must say it was interrupted, never that everybody folded and
 * never that it went to a showdown. The wiring of the chips and the caption is read as text.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { HandReviewResponse } from '@prl/contracts';
import { REVIEW_HAND_FOLDED, REVIEW_HAND_SHOWDOWN } from '../src/fixtures/review.ts';
import { ENDING_CAPTION, ENDING_CHIP, ENDING_STREET_LABEL, handEnding } from '../src/lib/hand-ending.ts';
import { buildHandReplay } from '../src/lib/hand-replay.ts';

const interrupted: HandReviewResponse = {
  ...REVIEW_HAND_FOLDED,
  hand: { ...REVIEW_HAND_FOLDED.hand, endedByFold: false, interrupted: true },
};

const terminalLabel = (review: HandReviewResponse): string | undefined =>
  buildHandReplay(review).streets.at(-1)?.label;

describe('the ending of an interrupted hand', () => {
  it('is labelled interrupted on the replay timeline', () => {
    assert.equal(terminalLabel(interrupted), 'INTERRUPTED');
    assert.equal(terminalLabel(REVIEW_HAND_FOLDED), 'FOLDED OUT');
    assert.equal(terminalLabel(REVIEW_HAND_SHOWDOWN), 'SHOWDOWN');
  });

  it('wins over a stored fold flag', () => {
    assert.equal(handEnding({ endedByFold: true, interrupted: true }), 'interrupted');
    assert.equal(handEnding({ endedByFold: false, interrupted: true }), 'interrupted');
    assert.equal(handEnding({ endedByFold: true }), 'no-showdown');
    assert.equal(handEnding({ endedByFold: false }), 'showdown');
  });

  it('says interrupted, and claims neither a fold nor a showdown', () => {
    assert.equal(ENDING_CHIP.interrupted.label, 'interrupted');
    const caption = ENDING_CAPTION.interrupted;
    assert.match(caption, /interrupted/u);
    assert.doesNotMatch(caption, /fold/iu);
    assert.doesNotMatch(caption, /went to a showdown/iu);
  });

  it('keeps the wording of every other ending', () => {
    assert.deepEqual(
      [ENDING_CHIP['no-showdown'].label, ENDING_CHIP.showdown.label],
      ['no showdown', 'showdown'],
    );
    assert.equal(ENDING_CAPTION['no-showdown'], 'It ended with everybody folding, so no cards were shown.');
    assert.equal(
      ENDING_CAPTION.showdown,
      'It went to a showdown, so the hands that were shown are visible above.',
    );
    assert.deepEqual(
      [ENDING_STREET_LABEL['no-showdown'], ENDING_STREET_LABEL.showdown],
      ['FOLDED OUT', 'SHOWDOWN'],
    );
  });
});

const SITES = [
  'src/app/review/page.tsx',
  'src/app/review/[handId]/page.tsx',
  'src/components/HandReplay.tsx',
  'src/lib/hand-replay.ts',
] as const;

describe('every place that names an ending', () => {
  for (const site of SITES) {
    it(`${site} asks handEnding rather than reading endedByFold`, () => {
      const source = readFileSync(new URL(`../${site}`, import.meta.url), 'utf8');
      assert.match(source, /handEnding\(/u, `${site} does not call handEnding`);
      assert.doesNotMatch(source, /\.endedByFold\b/u, `${site} still branches on endedByFold`);
    });
  }

  it('tells the deal verifier the hand was interrupted', () => {
    const replay = readFileSync(new URL('../src/components/HandReplay.tsx', import.meta.url), 'utf8');
    assert.match(replay, /interrupted=\{review\.hand\.interrupted === true\}/u);
    const verifier = readFileSync(
      new URL('../src/components/CommitmentVerifier.tsx', import.meta.url),
      'utf8',
    );
    assert.match(
      verifier,
      /if \(interrupted\) \{\n\s*return \(\n\s*<Callout tone="note" title="This hand was interrupted/u,
      'the fold callout is not guarded',
    );
  });
});

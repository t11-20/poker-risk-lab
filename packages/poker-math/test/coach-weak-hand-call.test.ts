/**
 * A call read on price before the flop. The price can favour any two cards, so a hand in the weaker half
 * says what its share leaves out and claims no more than low confidence.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Action } from '@prl/poker-engine';
import { buildCoachReport } from '../src/coach.ts';
import { type CoachSpot, coachInputFor } from '../src/coach-view.ts';
import { strengthOf } from '../src/hand-ranking.ts';
import { call, cardsOf, fold, HANDS, raiseTo, spotOf, viewAfter } from './support/live-preflop.ts';

const CAUTION = 'A weak hand often folds to a later bet, so it wins less than this share suggests.';

/** The button raises to 20 and the small blind folds, so the big blind closes the action. */
const BUTTON_RAISES: readonly Action[] = [fold, fold, fold, raiseTo(20), fold];
const SPOT = spotOf(viewAfter(BUTTON_RAISES));

const read = (label: string, spot: CoachSpot = SPOT) =>
  buildCoachReport(coachInputFor({ ...spot, heroCards: cardsOf(label) }));

describe('a weak hand calling before the flop', () => {
  it('72o still reads call, at low confidence, with the caution second', () => {
    const { suggestion, candidates } = read('72o');
    assert.equal(suggestion.action, 'call');
    assert.equal(suggestion.confidence, 'low');
    assert.equal(suggestion.reason.split(/(?<=\.)\s/u)[1], CAUTION);
    assert.equal(suggestion.whatWouldChangeIt.at(-1), CAUTION);
    assert.equal(suggestion.basis, undefined, 'it is still a units reading');
    assert.equal(candidates.find((row) => row.action === 'call')?.ev.toFixed(1), '2.9', 'the figure stays');
  });

  it('T9s, inside the stronger half, does not get it', () => {
    const { suggestion } = read('T9s');
    assert.equal(suggestion.action, 'call');
    assert.ok(!JSON.stringify(suggestion).includes(CAUTION));
  });

  it('marks exactly the calls in the weaker half', () => {
    let weak = 0;
    for (const { label } of HANDS) {
      const { suggestion } = read(label);
      const cautioned = suggestion.reason.includes(CAUTION);
      const percent = strengthOf(label)?.cumulativePercent ?? 0;
      assert.equal(cautioned, suggestion.action === 'call' && percent > 50, label);
      if (cautioned) {
        weak += 1;
        assert.equal(suggestion.confidence, 'low', label);
      }
    }
    assert.ok(weak >= 50, `${weak} weak calls`);
  });

  it('follows the whole claim about the call, not the first half of a near tie', () => {
    const { reason } = read('J4s').suggestion;
    assert.ok(
      reason.startsWith(
        'Calling is ahead of raising to 30 (if always called) by only 2.5 units. That is a near tie, under ' +
          `a quarter of a big blind. ${CAUTION} Raising to 30 `,
      ),
      reason,
    );
  });

  it('rides on a cheap call behind three limpers, and only on the weaker half', () => {
    const limped = spotOf(viewAfter([fold, call, call, call]));
    for (const label of ['JTs', '33', '76s', '72o', '32o']) {
      const { suggestion } = read(label, limped);
      const weak = !['JTs', '33'].includes(label);
      assert.equal(suggestion.confidence, weak ? 'low' : 'moderate', label);
      assert.equal(suggestion.reason.includes(CAUTION), weak, label);
    }
  });

  it('leaves a call no bet can follow, where the share is the whole story', () => {
    const allIn = viewAfter(BUTTON_RAISES, [20, 1_000, 1_000, 1_000, 1_000, 1_000]);
    const report = read('72o', spotOf(allIn));
    assert.equal(report.suggestion.action, 'call');
    assert.ok(!report.suggestion.reason.includes(CAUTION));
  });

  it('needs no guide, so the Lab and the spot editor say it too', () => {
    const { preflopGuide: _asked, ...described } = SPOT;
    assert.ok(read('72o', described).suggestion.reason.includes(CAUTION));
  });
});

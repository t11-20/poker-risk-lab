/** The starting guide's rule and its printed percents, swept over every hand and every count of opponents. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CoachInput } from '../src/coach.ts';
import { coachInputFor } from '../src/coach-view.ts';
import { guidePlaysPercent, guideSuggestion, startingGuideFor } from '../src/starting-guide.ts';
import { HANDS, spotOf, viewAfter } from './support/live-preflop.ts';

/** Every table of one to five opponents, `strong` of them in for a raise. */
const TABLES = [1, 2, 3, 4, 5].flatMap((opponents) =>
  Array.from({ length: opponents + 1 }, (_, strong) => ({ strong, others: opponents - strong })),
);

const BASE: CoachInput = coachInputFor(spotOf(viewAfter([])));
const [anyone] = BASE.opponents;
assert.ok(anyone !== undefined);

function guideAt(cards: (typeof HANDS)[number]['cards'], strong: number, others: number) {
  const stacks = (count: number, committedThisStreet: number) =>
    Array.from({ length: count }, () => ({ behind: 900, committedThisStreet }));
  return startingGuideFor({
    ...BASE,
    heroCards: cards,
    // Above what the raisers put in, so a table of only raisers still has somebody to act.
    toCall: strong === 0 ? 10 : 90,
    opponents: Array(strong + others).fill(anyone),
    opponentStacks: [...stacks(strong, 30), ...stacks(others, 0)],
  });
}

describe('the rule', () => {
  it('plays these shares of hands', () => {
    const shown = (strong: number, others: readonly number[]) =>
      others.map((count) => guidePlaysPercent(strong, count).toFixed(1));
    assert.deepEqual(shown(0, [1, 2, 3, 4, 5]), ['50.0', '29.3', '20.6', '15.9', '12.9']);
    assert.deepEqual(shown(1, [0, 1, 2, 3, 4]), ['20.0', '16.1', '13.4', '11.3', '9.8']);
  });

  it('never widens when a player joins, or when a player still in raises', () => {
    for (const { strong, others } of TABLES) {
      const here = guidePlaysPercent(strong, others);
      assert.ok(guidePlaysPercent(strong + 1, others) < here, `a raiser joins ${strong}/${others}`);
      assert.ok(guidePlaysPercent(strong, others + 1) < here, `a caller joins ${strong}/${others}`);
      if (others > 0) assert.ok(guidePlaysPercent(strong + 1, others - 1) < here, `${strong}/${others}`);
    }
  });

  it('decides as the share it prints, and folds the weakest hands to two raisers', () => {
    assert.equal(TABLES.length, 20);
    for (const { strong, others } of TABLES) {
      let played = 0;
      for (const { cards, label } of HANDS) {
        const guide = guideAt(cards, strong, others);
        assert.ok(guide !== null, `${label} at ${strong}/${others}`);
        assert.deepEqual([guide.strong, guide.others], [strong, others]);
        assert.equal(
          guide.plays,
          guide.handPercent <= guide.playedPercent,
          `${label} at ${strong}/${others}`,
        );
        if (guide.plays) played += 1;
        if (label === '72o') assert.equal(guide.plays, false, `72o at ${strong}/${others}`);
      }
      assert.ok(played > 0 && played < 169, `${played} hands played at ${strong}/${others}`);
    }
  });
});

describe('the words', () => {
  const SPOT = { callTo: 90, raiseSizes: { min: 100, max: 200 }, tableRaises: true };

  it('never prints 0%, or figures that disagree with the action', () => {
    let decimals = 0;
    for (const { strong, others } of TABLES) {
      for (const { cards, label } of HANDS) {
        const guide = guideAt(cards, strong, others);
        assert.ok(guide !== null);
        const { action, reason } = guideSuggestion(guide, SPOT);
        const [hand, played] = [...reason.matchAll(/the top ([\d.]+)%/gu)].map((match) => match[1] ?? '');
        assert.ok(hand !== undefined && played !== undefined, reason);
        assert.ok(Number(hand) >= 1, reason);
        assert.equal(action === 'fold', Number(hand) > Number(played), `${label}: ${reason}`);
        if (hand.includes('.')) decimals += 1;
        assert.equal(hand.split('.')[1]?.length, played.split('.')[1]?.length, reason);
      }
    }
    assert.ok(decimals > 0, 'some hand sits close enough to need decimals');
  });

  it('keeps every sentence to 25 words and inside the guardrail', () => {
    const banned = /\b(?:correct|optimal|gto|solved|always|never|best|money|chips)\b/iu;
    for (const { strong, others } of TABLES) {
      for (const { cards } of HANDS) {
        const guide = guideAt(cards, strong, others);
        assert.ok(guide !== null);
        for (const tableRaises of [true, false]) {
          const { reason, whatWouldChangeIt } = guideSuggestion(guide, { ...SPOT, tableRaises });
          for (const text of [reason, ...whatWouldChangeIt]) {
            assert.doesNotMatch(text, banned);
            for (const sentence of text.split(/(?<=\.)\s/u))
              assert.ok(sentence.split(/\s+/u).length <= 25, sentence);
          }
        }
      }
    }
  });
});

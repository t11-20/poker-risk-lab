/** The starting guide's rule and its printed percents, swept over every hand and every count of opponents. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CoachInput } from '../src/coach.ts';
import { coachInputFor } from '../src/coach-view.ts';
import { strengthTable } from '../src/hand-ranking.ts';
import {
  GUIDE_PRICE_NOTE,
  guideAssumptions,
  guidePlaysPercent,
  guideSuggestion,
  raiserPercentAt,
  startingGuideFor,
} from '../src/starting-guide.ts';
import { cardsOf, fold, HANDS, raiseTo, spotOf, viewAfter } from './support/live-preflop.ts';

/** Every table of one to five opponents, `strong` of them in for a raise. */
const TABLES = [1, 2, 3, 4, 5].flatMap((opponents) =>
  Array.from({ length: opponents + 1 }, (_, strong) => ({ strong, others: opponents - strong })),
);

const BASE: CoachInput = coachInputFor(spotOf(viewAfter([])));
const [anyone] = BASE.opponents;
assert.ok(anyone !== undefined);

/** Bets at the full range, on the way down and at the floor. */
const BETS = [30, 90, 1_000];

function guideAt(cards: (typeof HANDS)[number]['cards'], strong: number, others: number, bet = 30) {
  const stacks = (count: number, committedThisStreet: number) =>
    Array.from({ length: count }, () => ({ behind: 5_000, committedThisStreet }));
  return startingGuideFor({
    ...BASE,
    heroCards: cards,
    toCall: strong === 0 ? 10 : bet,
    heroStack: 5_000,
    // No more than the call, so the price is never cheap enough to pass a fold to the units table.
    pot: strong === 0 ? 10 : bet,
    contestablePot: strong === 0 ? 10 : bet,
    opponents: Array(strong + others).fill(anyone),
    // Short of the bet, so a table of only raisers still has somebody to act.
    opponentStacks: [...stacks(strong, 20), ...stacks(others, 0)],
  });
}

describe('the rule', () => {
  it('plays these shares of hands', () => {
    const shown = (strong: number, others: readonly number[]) =>
      others.map((count) => guidePlaysPercent(strong, count).toFixed(1));
    assert.deepEqual(shown(0, [1, 2, 3, 4, 5]), ['50.0', '29.3', '20.6', '15.9', '12.9']);
    assert.deepEqual(shown(1, [0, 1, 2, 3, 4]), ['20.0', '16.1', '13.4', '11.3', '9.8']);
  });

  it('narrows a raiser from 40% at 4 big blinds to 5%, and never past either', () => {
    const at = [10, 40, 41, 60, 90, 100, 200, 250, 320, 321, 1_000];
    assert.deepEqual(
      at.map((bet) => raiserPercentAt(bet, 10).toFixed(1)),
      ['40.0', '40.0', '39.0', '26.7', '17.8', '16.0', '8.0', '6.4', '5.0', '5.0', '5.0'],
    );
    const plays = (bet: number, strong: number, others: number) =>
      guidePlaysPercent(strong, others, raiserPercentAt(bet, 10)).toFixed(2);
    assert.deepEqual(
      [
        plays(900, 1, 4),
        plays(60, 1, 4),
        plays(400, 1, 1),
        plays(90, 2, 3),
        plays(250, 2, 0),
        plays(1_000, 4, 1),
      ],
      ['2.26', '8.03', '2.44', '4.34', '1.87', '1.00'],
    );
  });

  it('plays no more hands as the bet grows, in any seat', () => {
    const SEATS = [[], [fold], [fold, fold], [fold, fold, fold]].map((before) => ({ before }));
    let steps = 0;
    for (const { before } of SEATS) {
      let last = 100;
      for (let bet = 20; bet <= 1_000; bet += 1) {
        const spot = coachInputFor({
          ...spotOf(viewAfter([raiseTo(bet), ...before])),
          heroCards: cardsOf('AA'),
        });
        const guide = startingGuideFor(spot);
        assert.ok(guide !== null && guide.playedPercent <= last, `${before.length} folds, a raise to ${bet}`);
        last = guide.playedPercent;
        steps += 1;
      }
    }
    assert.equal(steps, 4 * 981);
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
  const SPOT = { callTo: 90, raiseSizes: { min: 100, max: 200 }, canWinAtOnce: true };
  const EVERY = BETS.flatMap((bet) => TABLES.map((table) => ({ ...table, bet })));

  /** Counted from the measured equities, so a hand that only ties is not called stronger. */
  const shareWhere = (keeps: (equity: number) => boolean) =>
    strengthTable()
      .entries.filter((entry) => keeps(entry.equityVsRandom))
      .reduce((sum, { label }) => sum + (label.length === 2 ? 6 : label.endsWith('s') ? 4 : 12), 0) / 13.26;

  it('places every hand truthfully, and never prints figures that disagree with the action', () => {
    assert.equal(shareWhere(() => true).toFixed(6), '100.000000');
    const said = { top: new Set<string>(), stronger: new Set<string>() };
    let decimals = 0;
    for (const { strong, others, bet } of EVERY) {
      for (const { cards, label } of HANDS) {
        const guide = guideAt(cards, strong, others, bet);
        assert.ok(guide !== null);
        const { action, plain } = guideSuggestion(guide, SPOT);
        const where = `${label}: ${plain}`;
        const played = /the guide plays the top ([\d.]+)%\.$/u.exec(plain)?.[1];
        assert.ok(played !== undefined, where);
        const own = strengthTable().entries.find((entry) => entry.label === label)?.equityVsRandom;
        assert.ok(own !== undefined, where);
        const stronger = /\. About (\d+)% of starting hands are stronger\./u.exec(plain)?.[1];
        const top = /\. Your hand is in the top ([\d.]+)%/u.exec(plain)?.[1];
        assert.equal((stronger === undefined) !== (top === undefined), true, where);
        if (stronger !== undefined) {
          said.stronger.add(label);
          assert.ok(Math.abs(Number(stronger) - shareWhere((equity) => equity > own)) <= 0.5, where);
          assert.equal(action, 'fold', where);
          assert.ok(Number(stronger) > 50 && Number(stronger) > Number(played), where);
          continue;
        }
        assert.ok(top !== undefined);
        said.top.add(label);
        assert.ok(shareWhere((equity) => equity > own) <= 50.5, where);
        assert.ok(Number(top) >= 1, where);
        assert.ok(Number(top) === 1 || Math.abs(Number(top) - guide.handPercent) <= 0.5, where);
        assert.equal(action === 'fold', Number(top) > Number(played), where);
        if (top.includes('.')) decimals += 1;
        assert.equal(top.split('.')[1]?.length, played.split('.')[1]?.length, where);
      }
    }
    assert.ok(decimals > 0, 'some hand sits close enough to need decimals');
    assert.ok(said.stronger.size > 60 && said.top.size > 60, `${said.stronger.size} and ${said.top.size}`);
    assert.equal(said.stronger.size + said.top.size, 169, 'each hand reads one way at every table');
  });

  it('says how many hands beat a weak one, and what a strong one is in the top of', () => {
    const plainOf = (label: string) => {
      const guide = guideAt(cardsOf(label), 0, 5);
      assert.ok(guide !== null, label);
      return guideSuggestion(guide, SPOT).plain;
    };
    const REST = 'With 5 other players still in, the guide plays the top 13%.';
    assert.equal(plainOf('54o'), `Starting guide: fold. About 86% of starting hands are stronger. ${REST}`);
    assert.equal(plainOf('32o'), `Starting guide: fold. About 99% of starting hands are stronger. ${REST}`);
    assert.equal(
      plainOf('AKo'),
      `Starting guide: raise. Your hand is in the top 5% of starting hands. ${REST}`,
    );
  });

  it('keeps every sentence to 25 words and inside the guardrail', () => {
    const banned = /\b(?:correct|optimal|gto|solved|always|never|best|money|chips|units table)\b/iu;
    for (const { strong, others, bet } of EVERY) {
      for (const { cards } of HANDS) {
        const guide = guideAt(cards, strong, others, bet);
        assert.ok(guide !== null);
        const readings = [true, false].map((canWinAtOnce) =>
          guideSuggestion(guide, { ...SPOT, canWinAtOnce }),
        );
        const said = readings.flatMap(({ plain, reason, whatWouldChangeIt }) => [
          plain,
          reason,
          ...whatWouldChangeIt,
        ]);
        for (const text of [...said, ...guideAssumptions(guide), GUIDE_PRICE_NOTE]) {
          assert.doesNotMatch(text, banned);
          for (const sentence of text.split(/(?<=\.)\s/u))
            assert.ok(sentence.split(/\s+/u).length <= 25, sentence);
        }
      }
    }
  });
});

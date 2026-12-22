/**
 * What the live Coach says about paying to play before the flop. It imports only modules older than the
 * guide, so it can be run against the Coach that folded JJ and AK first to act.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { CoachReport } from '@prl/contracts';
import type { Action, PlayerView } from '@prl/poker-engine';
import { buildCoachReport, maximumTo, minimumAggressiveTo } from '../src/coach.ts';
import { type CoachSpot, coachInputFor } from '../src/coach-view.ts';
import { offeredSizes } from '../src/table-sizing.ts';
import { call, cardsOf, fold, HANDS, raiseTo, spotOf, viewAfter } from './support/live-preflop.ts';

const read = (spot: CoachSpot, samples = spot.samples): CoachReport =>
  buildCoachReport(coachInputFor({ ...spot, samples }));

const readHand = (label: string, actions: readonly Action[], stacks?: readonly number[]): CoachReport =>
  read({ ...spotOf(viewAfter(actions, stacks)), heroCards: cardsOf(label) });

const folds = (count: number): Action[] => Array(count).fill(fold);

/** Percent of deals the reading plays. The guide reads no equity, so the fewest samples will do for it. */
function playedPercent(spot: CoachSpot, samples?: number): string {
  let played = 0;
  for (const { cards, weight } of HANDS) {
    if (read({ ...spot, heroCards: cards }, samples).suggestion.action !== 'fold') played += weight;
  }
  return played.toFixed(1);
}

/** The accepted table, with "behind" counting the seats after hero. */
const ROWS: readonly { name: string; actions: readonly Action[]; percent: string }[] = [
  { name: 'first in, 4 behind', actions: folds(1), percent: '15.7' },
  { name: 'first in, 3 behind', actions: folds(2), percent: '20.5' },
  { name: 'first in, 2 behind', actions: folds(3), percent: '29.1' },
  { name: 'small blind first in', actions: folds(4), percent: '49.6' },
  { name: 'one limper, 4 behind', actions: [call], percent: '12.1' },
  { name: 'one limper, 3 behind', actions: [call, fold], percent: '15.7' },
  { name: 'one limper, 2 behind', actions: [call, fold, fold], percent: '20.5' },
  { name: 'small blind, limper and big blind in', actions: [...folds(3), call], percent: '29.1' },
  { name: 'raise to 20, 4 behind', actions: [raiseTo(20)], percent: '9.5' },
  { name: 'raise to 20, 3 behind', actions: [raiseTo(20), fold], percent: '11.3' },
  { name: 'raise to 20, 2 behind', actions: [raiseTo(20), fold, fold], percent: '13.0' },
  { name: 'raise to 20, big blind behind', actions: [...folds(3), raiseTo(20)], percent: '16.0' },
];

describe('the share of starting hands the live Coach plays', () => {
  it('sweeps every starting hand', () => {
    assert.equal(HANDS.length, 169);
    assert.equal(HANDS.reduce((sum, hand) => sum + hand.weight, 0).toFixed(6), '100.000000');
  });

  it('first in, 5 behind: 12.1%', () => {
    assert.equal(playedPercent(spotOf(viewAfter([]))), '12.1');
  });

  for (const { name, actions, percent } of ROWS) {
    it(`${name}: ${percent}%`, () => {
      assert.equal(playedPercent(spotOf(viewAfter(actions)), 100), percent);
    });
  }
});

describe('named hands', () => {
  it('raises the strong hands it used to fold, first in with 5 and 4 behind', () => {
    for (const label of ['QQ', 'JJ', 'TT', 'AKo']) {
      for (const before of [0, 1]) {
        const { action } = readHand(label, folds(before)).suggestion;
        assert.equal(action, 'raise', `${label} after ${before} folds`);
      }
    }
  });

  it('folds 72o wherever the guide applies', () => {
    for (const { name, actions } of [{ name: 'first in, 5 behind', actions: [] }, ...ROWS]) {
      const { suggestion } = readHand('72o', actions);
      assert.equal(suggestion.action, 'fold', name);
      assert.equal(suggestion.basis, 'starting-guide', name);
    }
  });

  it('raises AA against a raise and calls JJ', () => {
    for (const between of [0, 1, 2]) {
      const { suggestion } = readHand('AA', [raiseTo(20), ...folds(between)]);
      assert.equal(suggestion.action, 'raise', `AA, ${4 - between} behind`);
      assert.ok(
        suggestion.reason.endsWith(
          "By the guide's count your hand is the strongest at least 9 times in 10, so it raises again.",
        ),
        suggestion.reason,
      );
    }
    const jacks = readHand('JJ', [raiseTo(20)]);
    assert.equal(jacks.suggestion.action, 'call');
    assert.deepEqual(jacks.suggestion.sizeRange, { min: 20, max: 20 });
    assert.doesNotMatch(jacks.suggestion.reason, /raises again/u);
  });
});

describe('what a guide reading carries', () => {
  it('says the raise in the accepted words', () => {
    const { suggestion } = readHand('JJ', []);
    assert.deepEqual(suggestion, {
      action: 'raise',
      sizeRange: { min: 23, max: 35 },
      confidence: 'low',
      basis: 'starting-guide',
      reason:
        'Starting guide: raise. Your hand is in the top 2% of starting hands. With 5 players still in, the ' +
        'guide plays the top 13%. This is a rule of thumb, not a calculation. It plays a hand that is more ' +
        'likely than not the strongest among the players still in. The guide raises when it enters. A ' +
        'raise can win the pot at once, and a call cannot.',
      whatWouldChangeIt: [
        'Fewer players still in means the guide plays more hands.',
        'The ranking is all-in strength against a random hand. It undervalues small pairs and suited ' +
          'connected cards.',
        'The guide does not know how these players play.',
      ],
    });
    assert.deepEqual(readHand('JJ', [call]).suggestion.sizeRange, { min: 28, max: 45 }, 'after one limper');
  });

  it('says a better price would decide on a fold only', () => {
    const PRICE = 'If the break-even share were 15% or less, the price would decide and not the guide.';
    const changes = (label: string, actions: readonly Action[]) => {
      const { suggestion } = readHand(label, actions);
      assert.equal(suggestion.basis, 'starting-guide', label);
      return suggestion.whatWouldChangeIt.includes(PRICE);
    };
    assert.equal(changes('72o', []), true);
    assert.equal(changes('ATo', [raiseTo(900)]), true);
    assert.equal(changes('JJ', [raiseTo(20)]), false);
    assert.equal(changes('AA', [raiseTo(20), call, call, call]), false, 'a guide raise at 13.6%');
  });

  it('says a fold, a call against a raise and a call among several raisers', () => {
    const opening = (label: string, actions: readonly Action[]) =>
      readHand(label, actions).suggestion.reason.split(' This is a rule of thumb')[0];
    assert.equal(
      opening('T9s', []),
      'Starting guide: fold. Your hand is in the top 36% of starting hands. With 5 players still in, the ' +
        'guide plays the top 13%.',
    );
    assert.equal(
      opening('JJ', [raiseTo(20)]),
      'Starting guide: call. Your hand is in the top 2%. Against a raise with 4 other players still in, ' +
        'the guide plays the top 10%.',
    );
    assert.equal(
      opening('JJ', [raiseTo(20), call]),
      'Starting guide: call. Your hand is in the top 2%. Against 2 players who raised or called a raise ' +
        'with 3 other players still in, the guide plays the top 8%.',
    );
    assert.equal(
      opening('K8o', folds(4)),
      'Starting guide: raise. Your hand is in the top 29% of starting hands. With 1 player still in, the ' +
        'guide plays the top 50%.',
    );
  });

  it('does not say a raise can win at once where a player is all in', () => {
    const enter = 'The guide raises when it enters.';
    const reason = (stacks?: readonly number[]) => readHand('A9o', folds(3), stacks).suggestion.reason;
    assert.ok(reason().endsWith(`${enter} A raise can win the pot at once, and a call cannot.`), reason());
    const allIn = reason([1_000, 1_000, 10, 1_000, 1_000, 1_000]);
    assert.ok(allIn.endsWith(enter), allIn);
  });

  it('says what a raiser holds in the reason, and who holds what in the assumptions', () => {
    const words = (label: string, actions: readonly Action[]) => {
      const { suggestion, assumptions } = readHand(label, actions);
      const [, holds] = suggestion.reason.split(
        ' more likely than not the strongest among the players still in. ',
      );
      const ends = assumptions.indexOf('The rest of this list is for your share and the units figures.');
      return [holds, assumptions.slice(0, ends).join(' ')];
    };
    assert.deepEqual(words('ATo', [raiseTo(900)]), [
      'It assumes the player who raised holds one of the strongest 5% of hands.',
      'The starting guide assumes the player who raised holds one of the strongest 5% of hands. It assumes ' +
        'each of the 4 other players holds any two cards.',
    ]);
    assert.match(
      String(words('ATo', [raiseTo(80)])[0]),
      /^It assumes the player who raised holds one of the strongest (?!40|5%)\d+% of hands\. A bigger bet means fewer hands, down to 5%\.$/u,
    );
    assert.deepEqual(words('JJ', [raiseTo(20), call]), [
      'It assumes each player who raised or called a raise holds one of the strongest 40% of hands.',
      'The starting guide assumes each of the 2 players who raised or called a raise holds one of the ' +
        'strongest 40% of hands. It assumes each of the 3 other players holds any two cards.',
    ]);
    assert.deepEqual(words('72o', folds(4)), [
      undefined,
      'The starting guide assumes the other player holds any two cards.',
    ]);
    const [kings] = words('KK', [raiseTo(1_000), call, call, call]);
    assert.ok(kings?.endsWith('The guide plays aces and kings against any bet.'), kings);
  });

  it('sets no share against the price, in the short form, the long form or the notes', () => {
    const NOTE =
      'The starting guide does not set your share against this price, because the share assumes every ' +
      'opponent stays in with a top 40% hand.';
    const { potOdds } = readHand('ATo', [raiseTo(900)]);
    assert.equal(
      potOdds.summary,
      'Calling costs 900 to win the 915 in the pot. You break even with an average share of 49.6% of the ' +
        `pot after your call. ${NOTE}`,
    );
    assert.ok(potOdds.explanation.endsWith(` ${NOTE}`), potOdds.explanation);
    let checked = 0;
    for (const { cards } of HANDS) {
      const report = read({ ...spotOf(viewAfter(folds(4))), heroCards: cards }, 100);
      const said = [report.potOdds.summary, report.potOdds.explanation, ...report.teachingNotes].join(' ');
      assert.doesNotMatch(said, /Yours is|clears it|short of it|a call gains|A profitable call/u);
      checked += report.potOdds.equitySurplus > 0 ? 1 : 0;
    }
    assert.ok(checked > 50, `${checked} hands whose share is over the price`);
  });

  describe('a cheap call that ends the betting against one player', () => {
    const reraised = (to: number): Action[] => [...folds(3), raiseTo(30), fold, raiseTo(to)];
    const ENDS =
      'Your call ends the betting, and its break-even share is 25% or less. So the guide also calls with ' +
      'any hand the player who raised could hold.';
    const FOLDS_ABOVE = 'If the break-even share were more than 25%, the guide would fold this hand.';

    it('says why it calls, in the accepted words', () => {
      const { suggestion } = readHand('QJo', reraised(50));
      assert.equal(
        suggestion.reason,
        'Starting guide: call. Your hand is in the top 19%. Against a raise, the guide plays the top 32%. ' +
          'This is a rule of thumb, not a calculation. It plays a hand that is more likely than not the ' +
          'strongest among the players still in. It assumes the player who raised holds one of the ' +
          `strongest 32% of hands. A bigger bet means fewer hands, down to 5%. ${ENDS}`,
      );
      assert.deepEqual(suggestion.whatWouldChangeIt, [
        'Fewer players still in means the guide plays more hands.',
        'The ranking is all-in strength against a random hand. It undervalues small pairs and suited ' +
          'connected cards.',
        FOLDS_ABOVE,
        'The guide does not know how these players play.',
      ]);
    });

    it('says the same of a fold and a raise, and nothing of it above the line', () => {
      const weak = readHand('T9s', reraised(50)).suggestion;
      assert.equal(weak.action, 'fold');
      assert.ok(weak.reason.endsWith(ENDS), weak.reason);
      const changes = weak.whatWouldChangeIt.join(' ');
      assert.match(changes, /share were 15% or less/u);
      assert.doesNotMatch(changes, /more than 25%/u);
      assert.ok(readHand('AA', reraised(50)).suggestion.reason.endsWith('so it raises again.'));
      assert.doesNotMatch(readHand('ATo', reraised(63)).suggestion.reason, /break-even share/u);
    });

    it('keeps every hand to short sentences, and calls with a wide range', () => {
      let calls = 0;
      for (const { label } of HANDS) {
        const { action, reason } = readHand(label, reraised(50)).suggestion;
        calls += action === 'call' ? 1 : 0;
        for (const sentence of reason.split(/(?<=[.!?])\s+/u)) {
          assert.ok(sentence.split(' ').length <= 25, `${label}: ${sentence}`);
        }
        assert.doesNotMatch(reason, /aces and kings against any bet/u, label);
      }
      assert.ok(calls >= 40, `${calls} classes call`);
    });
  });

  it('offers only sizes the bar has', () => {
    let checked = 0;
    for (const { actions } of [{ actions: [] }, ...ROWS]) {
      for (const stack of [1_000, 100, 45]) {
        const view = viewAfter(actions, Array(6).fill(stack));
        const spot = { ...spotOf(view), heroCards: cardsOf('AA') };
        const { sizeRange, action } = read(spot, 100).suggestion;
        const sizes = offeredSizes({
          bounds: { min: minimumAggressiveTo(spot), max: maximumTo(spot) },
          pot: spot.contestablePot,
          toCall: spot.toCall,
          committedThisStreet: spot.heroCommittedThisStreet,
        }).map((size) => size.to);
        if (action !== 'raise') continue;
        assert.ok(sizeRange !== undefined);
        assert.ok(sizes.includes(sizeRange.min) && sizes.includes(sizeRange.max), JSON.stringify(sizeRange));
        checked += 1;
      }
    }
    assert.ok(checked >= 20, `${checked} raises checked`);
  });

  it('names a call where the table withholds the raise', () => {
    const spot = { ...spotOf(viewAfter([])), heroCards: cardsOf('JJ') };
    const legalActions = ['fold', 'call'] as const;
    const { suggestion } = read({ ...spot, legalActions }, 100);
    assert.equal(suggestion.action, 'call');
    assert.doesNotMatch(suggestion.reason, /raises when it enters/u);
  });
});

describe('an all-in does not switch the guide off', () => {
  const stackOf = (seat: number, stack: number) =>
    Array.from({ length: 6 }, (_, at) => (at === seat ? stack : 1_000));

  it('reads an all-in opponent, and a call for the whole stack', () => {
    for (const seat of [3, 4]) {
      const { suggestion } = readHand('AKo', [raiseTo(60)], stackOf(seat, 60));
      assert.equal(suggestion.basis, 'starting-guide', `seat ${seat} has 60`);
      assert.equal(suggestion.action, 'call');
      assert.deepEqual(suggestion.sizeRange, { min: 60, max: 60 });
    }
  });
});

describe('where the units table stays the reading', () => {
  const unitsAt = (name: string, spot: CoachSpot): CoachReport => {
    const report = read(spot, 100);
    assert.equal(report.suggestion.basis, undefined, name);
    return report;
  };

  it('a free check never reads fold', () => {
    const option = viewAfter([call, ...folds(4)]);
    assert.equal(option.amountToCall, 0, 'the big blind has the option');
    for (const { cards, label } of HANDS) {
      const { suggestion } = unitsAt(label, { ...spotOf(option), heroCards: cards });
      assert.notEqual(suggestion.action, 'fold', label);
    }
  });

  it('a normal bet nobody can raise after hero, and the flop', () => {
    unitsAt('closes the action', spotOf(viewAfter([...folds(3), raiseTo(20), fold])));
    const flop = viewAfter([...Array<Action>(5).fill(call), { type: 'check' }, { type: 'bet', to: 20 }]);
    assert.equal(flop.street, 'flop');
    assert.ok(flop.seats.filter((seat) => seat.status === 'active').length > 2, 'somebody acts after hero');
    unitsAt('a flop bet with players behind', spotOf(flop));
    const pinned = JSON.parse(
      readFileSync(new URL('./fixtures/coach-views.json', import.meta.url), 'utf8'),
    ) as readonly { readonly view: PlayerView }[];
    let owed = 0;
    for (const { view } of pinned) {
      if (view.street === 'preflop') continue;
      unitsAt(view.street, spotOf(view));
      owed += view.amountToCall > 0 ? 1 : 0;
    }
    assert.ok(owed >= 2, 'later streets with a price were read');
  });

  it('a spot that does not ask for the guide, as the Lab does not', () => {
    const { preflopGuide, ...unasked } = spotOf(viewAfter([]));
    assert.equal(preflopGuide, true, 'the live policy asks');
    unitsAt('not asked', unasked);
  });
});

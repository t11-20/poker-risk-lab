/**
 * What the live Coach says about paying to play before the flop with players still to act. It imports only
 * modules older than the guide, so it can be run against the Coach that folded JJ and AK first to act.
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
      assert.match(suggestion.reason, /The units table puts a raise ahead of a call here/u);
    }
    const jacks = readHand('JJ', [raiseTo(20)]);
    assert.equal(jacks.suggestion.action, 'call');
    assert.deepEqual(jacks.suggestion.sizeRange, { min: 20, max: 20 });
    assert.doesNotMatch(jacks.suggestion.reason, /units table/u);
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
        'likely than not the strongest among the players still in. The guide raises when it enters. A raise ' +
        'can win the pot at once, and a call cannot.',
      whatWouldChangeIt: [
        'Fewer players still in means the guide plays more hands.',
        'The ranking is all-in strength against a random hand. It undervalues small pairs and suited ' +
          'connected cards.',
        'The guide ignores the price, the stacks and how these players play.',
      ],
    });
    assert.deepEqual(readHand('JJ', [call]).suggestion.sizeRange, { min: 28, max: 45 }, 'after one limper');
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
    const treated = readHand('JJ', [raiseTo(20)]).suggestion.reason;
    assert.match(treated, /It treats a player who raised as holding one of the strongest 40% of hands\./u);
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

  it('a call that closes the action, an all-in opponent, a call for the whole stack and the flop', () => {
    unitsAt('closes the action', spotOf(viewAfter([...folds(3), raiseTo(20), fold])));
    const flop = viewAfter([...Array<Action>(5).fill(call), { type: 'check' }, { type: 'bet', to: 20 }]);
    assert.equal(flop.street, 'flop');
    assert.ok(flop.seats.filter((seat) => seat.status === 'active').length > 2, 'somebody acts after hero');
    unitsAt('a flop bet with players behind', spotOf(flop));
    const shortFirst = [1_000, 1_000, 1_000, 60, 1_000, 1_000];
    unitsAt('an opponent all in', spotOf(viewAfter([raiseTo(60)], shortFirst)));
    const shortHero = [1_000, 1_000, 1_000, 1_000, 60, 1_000];
    unitsAt('hero cannot cover', spotOf(viewAfter([raiseTo(60)], shortHero)));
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

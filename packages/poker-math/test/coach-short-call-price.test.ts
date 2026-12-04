import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCards } from '@prl/poker-engine';
import { buildCoachReport, CoachError, type CoachInput, deriveContestablePot } from '../src/coach.ts';
import { exactRange } from '../src/ranges.ts';

/** Heads-up river, aces against threes, hero facing a bet bigger than the stack behind. */
function shortRiver(pot: number, toCall: number, heroStack: number): CoachInput {
  const spot = { pot, toCall, heroCommittedThisStreet: 0, heroStack, opponentStacks: [] };
  return {
    heroCards: parseCards('Ac Ad'),
    board: parseCards('2c 7d 9h Js Kc'),
    street: 'river',
    opponents: [{ label: 'villain', range: exactRange(parseCards('3c 3d')) }],
    pot,
    contestablePot: deriveContestablePot(spot),
    toCall,
    heroCommittedThisStreet: 0,
    heroStack,
    opponentStacks: [{ behind: 0, committedThisStreet: toCall }],
    bigBlind: 2,
  };
}

test('a call all in for less is priced as the chips it puts in, as the call row is (REGRESSION)', () => {
  // 1 behind facing 2 into nothing else: calling 1 to win the 1 hero can reach is 1 / (1 + 1).
  const report = buildCoachReport(shortRiver(2, 2, 1));
  assert.equal(report.potOdds.pot, 1);
  assert.equal(report.potOdds.toCall, 1);
  assert.equal(report.potOdds.breakEvenEquity, 0.5);
  assert.equal(report.potOdds.oddsRatio, 1);
  assert.match(report.potOdds.explanation, /= 50\.0% equity/);
  assert.match(report.potOdds.explanation, /because your 1 does not reach that far/);
  assert.ok(report.teachingNotes.some((note) => note.includes('you need 50.0% to break even on a call')));
});

test('the price line and the call row name one cost when the bet is out of reach', () => {
  // 200 behind facing 370 into 56: 170 goes back, and 200 / (256 + 200) is what a call needs.
  const report = buildCoachReport(shortRiver(426, 370, 200));
  const call = report.candidates.find((candidate) => candidate.action === 'call');
  assert.equal(call?.cost, 200);
  assert.equal(report.potOdds.toCall, call.cost);
  assert.equal(report.potOdds.breakEvenEquity, 200 / (256 + 200));
});

test('a stack of 0 facing a bet is refused, because an all-in hero has no call to price (REGRESSION)', () => {
  // It printed "You risk 40 to win the 100" over a call row costing 0.
  for (const [pot, toCall] of [
    [140, 40],
    [2, 2],
  ] as const) {
    assert.throws(
      () => buildCoachReport(shortRiver(pot, toCall, 0)),
      (error: unknown) =>
        error instanceof CoachError &&
        /heroStack is 0/.test(error.message) &&
        /toCall is/.test(error.message),
    );
  }
});

test('a stack of 0 with nothing to call, and a stack of 1 facing a bet, are still priced', () => {
  assert.equal(buildCoachReport(shortRiver(100, 0, 0)).potOdds.toCall, 0);
  assert.equal(buildCoachReport(shortRiver(140, 40, 1)).potOdds.toCall, 1);
});

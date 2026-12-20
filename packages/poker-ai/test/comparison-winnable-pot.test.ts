import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAction, createDeterministicRandomForTests, redactFor, startHand } from '@prl/poker-engine';
import { buildHandComparison } from '../src/comparison.ts';
import { profileDisclosure } from '../src/labelling.ts';
import { requireProfile } from '../src/profiles.ts';

test('a hand comparison prices an all-in call against the pot the acting seat can win', () => {
  // 300 behind against a raise to 820: the call is 280, and only 320 of the 840 in the middle is winnable.
  let { state } = startHand({
    handId: 'h',
    roomId: 'r',
    handNumber: 1,
    config: { smallBlind: 10, bigBlind: 20, ante: 0, maxSeats: 2, actionTimeoutSeconds: 30 },
    buttonSeat: 0,
    seats: [
      { seat: 0, playerId: 'p0', stack: 300 },
      { seat: 1, playerId: 'p1', stack: 2000 },
    ],
    random: createDeterministicRandomForTests(3),
  });
  state = applyAction(state, 0, { type: 'call' }).state;
  state = applyAction(state, 1, { type: 'raise', to: 820 }).state;
  const view = redactFor(state, { viewerSeat: 0 });
  const profile = requireProfile('calling-station');
  const comparison = buildHandComparison({
    handId: 'h',
    handNumber: 1,
    holeCards: null,
    board: [],
    decisions: [{ sequence: 3, seat: 0, action: { type: 'call' }, view, decision: null }],
    userSeat: 0,
    profile,
    disclosure: profileDisclosure(profile.naming, 'archetype'),
    chipResult: 0,
    analyse: () => null,
  });
  assert.match(
    comparison.decisions[0]?.commentary ?? '',
    /280 to call to win 320 of it, 46\.7% needed to break even/,
  );
});

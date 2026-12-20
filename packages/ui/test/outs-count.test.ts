/**
 * The render boundary's "may this be called an outs count?" guard. It reads `standing`, which the
 * producer decides by comparing hands on the board, because equity cannot: jack high against aces is 56%.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCoachReport, exactRange, type Street } from '@prl/poker-math';
import { parseCardText } from '../src/cards.ts';
import { countsAsOuts, outsStandingOf, outsWithheldBecause } from '../src/outs-count.ts';

test('a hand behind or level on the board has outs; a hand ahead does not', () => {
  assert.equal(countsAsOuts({ standing: 'behind' }), true);
  assert.equal(countsAsOuts({ standing: 'level' }), true);
  assert.equal(countsAsOuts({ standing: 'ahead' }), false);
  assert.equal(outsStandingOf({ standing: 'ahead' }), 'ahead');
});

test('a report without the field is unknown, which counts no outs and claims no standing', () => {
  for (const stale of [{}, { behindNow: true }, { standing: 'yes' }, { standing: null }, { standing: 0 }]) {
    assert.equal(outsStandingOf(stale), 'unknown', JSON.stringify(stale));
    assert.equal(countsAsOuts(stale), false, JSON.stringify(stale));
  }
});

test('the producer decides behind by the board: jack high against aces is a favourite and still behind', () => {
  const report = buildCoachReport({
    heroCards: cards('Jh Th'),
    board: cards('9h 8c 3h'),
    street: 'flop',
    opponents: [{ label: 'seat 2', range: exactRange(cards('Ad Ac')) }],
    pot: 120,
    contestablePot: 120,
    toCall: 40,
    heroCommittedThisStreet: 0,
    heroStack: 900,
    opponentStacks: [{ behind: 860, committedThisStreet: 40 }],
    bigBlind: 10,
  });
  assert.ok(report.equity.heroEquity > 0.5, `the favourite at ${report.equity.heroEquity}`);
  assert.ok(report.outs !== null && countsAsOuts(report.outs), 'and its count is outs');
});

function cards(text: string): number[] {
  return text.split(' ').map((card) => {
    const value = parseCardText(card);
    assert.notEqual(value, null, card);
    return value ?? -1;
  });
}

test('the panel withholds outs for a reason exactly when the producer withholds them', () => {
  const villains = ['Qs Qd', 'Jc Jd', 'Tc Td', '9c 9d', '8c 8d'];
  const boards: Record<Street, string> = {
    preflop: '',
    flop: 'Kh 7h 2c',
    turn: 'Kh 7h 2c 3s',
    river: 'Kh 7h 2c 3s 4d',
  };
  let withheld = 0;
  let counted = 0;
  for (const [street, board] of Object.entries(boards) as [Street, string][]) {
    for (let opponents = 1; opponents <= villains.length; opponents += 1) {
      const report = buildCoachReport({
        heroCards: cards('Ah Kd'),
        board: board === '' ? [] : cards(board),
        street,
        opponents: villains
          .slice(0, opponents)
          .map((hand, seat) => ({ label: `villain ${seat}`, range: exactRange(cards(hand)) })),
        pot: 100,
        contestablePot: 100,
        toCall: 50,
        heroCommittedThisStreet: 0,
        heroStack: 400,
        opponentStacks: villains.slice(0, opponents).map(() => ({ behind: 400, committedThisStreet: 50 })),
        bigBlind: 10,
        samples: 200,
        seed: 1,
      });
      const reason = outsWithheldBecause(report.street, report.equity.perPlayer.length - 1);
      assert.equal(reason !== null, report.outs === null, `${street} against ${opponents}: ${reason}`);
      if (reason === null) counted += 1;
      else withheld += 1;
    }
  }
  assert.ok(counted > 0 && withheld > 0, 'the sweep reaches both answers');
});

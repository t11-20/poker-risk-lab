/** The verdict's own figures are grouped as the analysis sentences inside it are. Needs no database. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CoachReport } from '@prl/contracts';
import { parseCards } from '@prl/poker-engine';
import { buildCoachReport, deriveContestablePot, deriveLegalActions, exactRange } from '@prl/poker-math';
import { consistencyOf } from '../src/routes/content.ts';

const STAKES = { bigBlind: 200 };
const BARE = /(?<![\d.,])\d{4,}/u;

/** The river against one known hand, 2,000 to call into 4,000 with 9,000 behind. */
function riverAgainst(hero: string, theirs: string): CoachReport {
  const spot = {
    toCall: 2_000,
    heroCommittedThisStreet: 0,
    heroStack: 9_000,
    opponentStacks: [{ behind: 9_000, committedThisStreet: 2_000 }],
  };
  return buildCoachReport({
    ...spot,
    heroCards: parseCards(hero),
    board: parseCards('Ah 9d 7c 4s 2h'),
    street: 'river',
    opponents: [{ label: 'opponent', range: exactRange(parseCards(theirs)) }],
    pot: 4_000,
    contestablePot: deriveContestablePot({ ...spot, pot: 4_000 }),
    bigBlind: STAKES.bigBlind,
    legalActions: deriveLegalActions(spot),
  });
}

test('a verdict prints no chip figure of four digits without its comma', () => {
  const ahead = riverAgainst('As Ad', 'Kc Kd');
  const behind = riverAgainst('Kc Kd', 'As Ad');
  const size = behind.candidates.find((row) => row.action === 'raise')?.to;
  assert.ok(size !== undefined && size >= 1_000, 'a raise of four digits is priced');

  const said: readonly (readonly [string, RegExp])[] = [
    [
      consistencyOf(ahead, 'fold', undefined, STAKES).reasoning,
      /gives up about 11,000\.0 chips against raise to 9,000,/u,
    ],
    [consistencyOf(behind, 'call', undefined, STAKES).reasoning, /it comes out about 2,000\.0 chips behind/u],
    [
      consistencyOf(behind, 'raise', size, STAKES).reasoning,
      /You sized it to \d,\d{3}; .* priced \d,\d{3}\./u,
    ],
    [consistencyOf(behind, 'raise', size + 1, STAKES).reasoning, /did not price raise to \d,\d{3}, so/u],
  ];
  for (const [reasoning, figure] of said) {
    assert.match(reasoning, figure);
    assert.doesNotMatch(reasoning, BARE);
  }
});

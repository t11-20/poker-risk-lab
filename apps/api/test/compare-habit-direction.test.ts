/**
 * `/legends/compare` says a style is set for or against the action it chose most ("Yet it is set
 * to…"). The page reads that from one setting per action, so the policy must move with that setting.
 */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { LegendTraits } from '@prl/contracts';
import { DIFFICULTY_SETTINGS, decide, OpponentModel, PROFILES } from '@prl/poker-ai';
import { parseCards, redactFor } from '@prl/poker-engine';
import {
  buildHypotheticalState,
  buildPolicyInput,
  createSeededRandom,
  type HypotheticalSpot,
} from '../src/rooms/bots.ts';

const { styleHabit } = (await import(
  new URL('../../web/src/lib/compare-summary.ts', import.meta.url).href
)) as {
  // Written out, because a type import would pull web files into this package's typecheck.
  styleHabit(
    traits: LegendTraits,
    others: readonly LegendTraits[],
    action: string,
    street: string,
  ): { readonly fits: boolean; readonly words: string } | null;
};

const STACKS = { heroStack: 900, opponentStack: 900, bigBlind: 10 } as const;
const FLOP = { board: parseCards('Kd 7h 2h'), street: 'flop', pot: 210, ...STACKS } as const;
const SPOTS: readonly HypotheticalSpot[] = [
  { ...FLOP, heroCards: parseCards('5s 4c'), toCall: 180 },
  { ...FLOP, heroCards: parseCards('9s 9c'), toCall: 0 },
  { ...STACKS, heroCards: parseCards('Ah 9d'), board: [], street: 'preflop', pot: 15, toCall: 5 },
];
const SETTINGS = ['aggressionFrequency', 'foldToPressure', 'vpip', 'pfrShareOfVpip'] as const;

it('a setting the page calls "for" an action makes the policy choose it more, and "against" less', () => {
  const profile = PROFILES.find((entry) => entry.naming.id === 'mixed-game-generalist');
  assert.ok(profile !== undefined);
  const checked: string[] = [];
  for (const spot of SPOTS) {
    const view = redactFor(buildHypotheticalState(spot), { viewerSeat: 0 });
    const chances = (setting: (typeof SETTINGS)[number], value: number) =>
      decide(
        buildPolicyInput({
          view,
          seat: 0,
          traits: { ...profile.traits, [setting]: value },
          difficulty: DIFFICULTY_SETTINGS.realistic,
          observations: new OpponentModel(0),
          random: createSeededRandom(7),
        }),
      ).distribution;
    for (const setting of SETTINGS) {
      const low = chances(setting, 0.2);
      const high = chances(setting, 0.8);
      for (const [index, entry] of high.entries()) {
        const action = entry.action.type;
        const others = [{ ...profile.traits, [setting]: 0.2 }];
        const habit = styleHabit({ ...profile.traits, [setting]: 0.8 }, others, action, spot.street);
        // Null when the page reads another setting for this action. Zero is a fold with nothing to call.
        if (habit === null || entry.probability === 0) continue;
        const moved = entry.probability - (low[index]?.probability ?? Number.NaN);
        assert.ok(
          habit.fits ? moved > 0 : moved < 0,
          `${spot.street} ${action} moved ${moved.toFixed(3)} with ${setting}: ${habit.words}`,
        );
        checked.push(`${spot.street} ${action} ${String(spot.toCall > 0)}`);
      }
    }
  }
  assert.deepEqual(checked.toSorted(), [
    'flop bet false',
    'flop call true',
    'flop check false',
    'flop fold true',
    'flop raise true',
    'preflop call true',
    'preflop fold true',
    'preflop raise true',
  ]);
});

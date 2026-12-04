/**
 * Property P19: what the Legends summary says about a trait's agreement with play moves only with a wire
 * statistic that measures that trait. The table below is what each `ProfileObservedStats` field counts,
 * read from its definition in `stats.ts`; changing any field must leave every line about a trait it does
 * not measure exactly as it was.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ProfileObservedStats } from '@prl/contracts';
import { learnFromSummary } from '../../src/commentary.ts';
import { profileDisclosure } from '../../src/labelling.ts';
import { PROFILES } from '../../src/profiles.ts';
import { TRAIT_LABELS, type TraitKey } from '../../src/traits.ts';

type Field = Exclude<keyof ProfileObservedStats, 'handsObserved' | 'confidenceHalfWidth'>;

/**
 * The traits a field is a measurement of. Fold-to-bet counts the preflop entry decision, which vpip
 * decides; aggression and three-bets are unconditional where the traits are conditional; showdowns are
 * no trait at all.
 */
const MEASURES: Readonly<Record<Field, readonly TraitKey[]>> = {
  vpip: ['vpip', 'pfrShareOfVpip'],
  pfr: ['pfrShareOfVpip'],
  threeBetFrequency: [],
  aggressionFrequency: [],
  bluffFrequency: ['bluffFrequency'],
  wentToShowdown: [],
  foldToBetFrequency: [],
  averageBetSizeAsPotFraction: ['betSizingPreference'],
};
const FIELDS = Object.keys(MEASURES) as Field[];
const ROUNDS = 25;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function drawn(next: () => number): ProfileObservedStats {
  const vpip = 0.05 + 0.9 * next();
  return {
    handsObserved: 200 + Math.floor(next() * 8000),
    vpip,
    pfr: vpip * next(),
    threeBetFrequency: 0.2 * next(),
    aggressionFrequency: next(),
    bluffFrequency: 0.5 * next(),
    wentToShowdown: next(),
    foldToBetFrequency: next(),
    averageBetSizeAsPotFraction: 0.2 + 1.3 * next(),
    confidenceHalfWidth: 0.005 + 0.05 * next(),
  };
}

const LABELS = Object.entries(TRAIT_LABELS) as [TraitKey, string][];

/** Each generated line keyed by the trait it opens on; the profile's authored lines are left out. */
function linesByTrait(profileIndex: number, observed: ProfileObservedStats): Map<TraitKey, string> {
  const profile = PROFILES[profileIndex];
  assert.ok(profile);
  const summary = learnFromSummary({
    profile,
    disclosure: profileDisclosure(profile.naming, 'archetype'),
    observed,
    others: [],
  });
  const lines = new Map<TraitKey, string>();
  for (const line of summary.learnFrom.slice(profile.learnFrom.length)) {
    const opened = /^Observed: the card declares (.+?) at /u.exec(line)?.[1];
    if (opened === undefined) continue;
    const key = LABELS.find(([, label]) => label === opened)?.[0];
    assert.ok(key, `an observed line about no known trait: ${line}`);
    lines.set(key, line);
  }
  return lines;
}

test(`P19: changing one observed statistic changes only the lines about traits it measures (property-tested, 12 profiles x ${ROUNDS} draws x ${FIELDS.length} fields, seeds 71001..)`, () => {
  const reach = { compared: 0, unrelatedHeld: 0, relatedMoved: 0 };
  for (const [profileIndex] of PROFILES.entries()) {
    for (let round = 0; round < ROUNDS; round += 1) {
      const seed = 71001 + profileIndex * ROUNDS + round;
      const next = mulberry32(seed);
      const base = drawn(next);
      const before = linesByTrait(profileIndex, base);
      for (const field of FIELDS) {
        const changed = { ...base, [field]: field === 'pfr' ? base.vpip * next() : drawn(next)[field] };
        const after = linesByTrait(profileIndex, changed);
        for (const [key, line] of before) {
          const again = after.get(key);
          if (again === undefined) continue;
          reach.compared += 1;
          if (MEASURES[field].includes(key)) {
            if (again !== line) reach.relatedMoved += 1;
            continue;
          }
          assert.equal(again, line, `seed ${seed}: ${field} changed the line about ${key}`);
          reach.unrelatedHeld += 1;
        }
      }
    }
  }
  assert.ok(reach.unrelatedHeld >= 3000, `unrelated lines held: ${reach.unrelatedHeld}, floor 3000`);
  assert.ok(reach.relatedMoved >= 500, `related lines that moved: ${reach.relatedMoved}, floor 500`);
});

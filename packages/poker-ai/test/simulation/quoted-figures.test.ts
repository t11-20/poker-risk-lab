/**
 * Replays the run `STORED_RUNS` in `apps/api/src/routes/legends.ts` was made from, with a recorder
 * wrapped round the real `decide`, and checks every measured figure the profile copy quotes. It also
 * checks the widest interval the profile page quotes. About 45 seconds, so it lives here.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { LegalAction } from '@prl/poker-engine';
import { decide, type PolicyInput } from '../../src/policy.ts';
import { PROFILES } from '../../src/profiles.ts';
import { seatStats, simulate } from '../../src/simulate.ts';
import { holdingIsAir, normalTwoSidedCriticalValue, type SeatSimulationCounts } from '../../src/stats.ts';
import { type MeasuredProfile, type MeasuredRun, QUOTED_FIGURES, type Rates } from '../quoted-figures.ts';

// `PROFILE_SIMULATION` in `apps/api/src/routes/legends.ts`, which the fidelity test below holds to.
const REFERENCE = 'reading-pressure-specialist';
const HANDS = 4_000;
const SEED = 20_260_818;
const BIG_BLIND = 100;

const REPO = new URL('../../../../', import.meta.url);
const STORED_RUNS_SOURCE = readFileSync(new URL('apps/api/src/routes/legends.ts', REPO), 'utf8');
const PROFILE_PAGE_SOURCE = readFileSync(
  new URL('apps/web/src/app/legends/[profileId]/page.tsx', REPO),
  'utf8',
);

interface Turn {
  readonly street: string;
  readonly toCall: number;
  readonly pot: number;
  readonly type: string;
  readonly size: number;
  readonly strength: number;
  readonly noPair: boolean;
  readonly entry: boolean;
  readonly actsLast: boolean;
  readonly afterOwnBet: boolean;
  readonly aggressionAvailable: boolean;
}

function boundedTo(to: number, legal: readonly LegalAction[], type: string): number {
  const entry = legal.find((candidate) => candidate.type === type);
  const minTo = entry?.minTo ?? 0;
  return Math.min(Math.max(Math.round(to), minTo), entry?.maxTo ?? minTo);
}

function record(input: PolicyInput, turns: Turn[], allIn: Set<string>, referenceBets: number[]) {
  const decision = decide(input);
  const { view, seat } = input;
  const me = view.seats.find((entry) => entry.seat === seat);
  if (me === undefined) throw new Error('the acting seat is not in its own view');
  const action = decision.action;
  const to = 'to' in action ? boundedTo(action.to, view.legalActions, action.type) : 0;
  const added = 'to' in action ? to - me.committedThisStreet : action.type === 'call' ? view.amountToCall : 0;
  if (seat !== 0) {
    if (view.street !== 'preflop' && action.type === 'bet' && view.potTotal > 0) {
      referenceBets.push(added / view.potTotal);
    }
    return decision;
  }
  if (added >= me.stack && added > 0) allIn.add(view.handId);
  const own = view.actions.filter((logged) => logged.seat === seat);
  turns.push({
    street: view.street,
    toCall: view.amountToCall,
    pot: view.potTotal,
    type: action.type,
    size: view.potTotal > 0 ? added / view.potTotal : 0,
    strength: decision.strength.relativeStrength,
    noPair: view.street !== 'preflop' && holdingIsAir(input.holeCards, view.board),
    entry: view.street === 'preflop' && !own.some((logged) => logged.action.type !== 'fold'),
    actsLast: view.buttonSeat === seat,
    afterOwnBet: own.some(
      (logged) =>
        logged.street === view.street && (logged.action.type === 'bet' || logged.action.type === 'raise'),
    ),
    aggressionAvailable: view.legalActions.some((legal) => legal.type === 'bet' || legal.type === 'raise'),
  });
  return decision;
}

function ratesOf(turns: readonly Turn[]): Rates {
  const share = (type: string) => turns.filter((turn) => turn.type === type).length / turns.length;
  return { n: turns.length, fold: share('fold'), call: share('call'), raise: share('raise') };
}

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

function measure(profileId: string): { readonly profile: MeasuredProfile; readonly reference: number[] } {
  const turns: Turn[] = [];
  const allIn = new Set<string>();
  const reference: number[] = [];
  const result = simulate(
    {
      profileIds: [profileId, REFERENCE],
      difficulty: 'realistic',
      hands: HANDS,
      seed: SEED,
      startingStack: BIG_BLIND * 100,
      smallBlind: BIG_BLIND / 2,
      bigBlind: BIG_BLIND,
      resetStacksEachHand: true,
    },
    { decide: (input) => record(input, turns, allIn, reference) },
  );
  assert.equal(result.handsCompleted, HANDS);
  const postflop = turns.filter((turn) => turn.street !== 'preflop');
  const facing = postflop.filter((turn) => turn.toCall > 0);
  const free = postflop.filter((turn) => turn.toCall === 0 && turn.aggressionAvailable);
  const aggressive = postflop.filter((turn) => turn.type === 'bet' || turn.type === 'raise');
  const bets = postflop.filter((turn) => turn.type === 'bet' && turn.pot > 0);
  const median = [...bets.map((bet) => bet.size)].sort((a, b) => a - b)[Math.floor(bets.length / 2)] ?? 0;
  const bigger = bets.filter((bet) => bet.size > median);
  const entries = turns.filter((turn) => turn.entry);
  const enters = (group: readonly Turn[]) =>
    group.filter((turn) => turn.type === 'call' || turn.type === 'raise' || turn.type === 'bet').length /
    group.length;
  const profile: MeasuredProfile = {
    stats: seatStats(result, 0),
    facing: ratesOf(facing),
    facingPairOrBetter: ratesOf(facing.filter((turn) => !turn.noPair)),
    facingNoPair: ratesOf(facing.filter((turn) => turn.noPair)),
    facingLater: ratesOf(facing.filter((turn) => turn.street !== 'flop')),
    facingRaiseOfOwnBet: ratesOf(facing.filter((turn) => turn.afterOwnBet)),
    noPairShareOfAggression: aggressive.filter((turn) => turn.noPair).length / aggressive.length,
    betRateWhenFree: free.filter((turn) => turn.type === 'bet').length / free.length,
    openingBetMean: mean(bets.map((bet) => bet.size)),
    strongOpeningBetMean: mean(bets.filter((bet) => bet.strength > 0.55).map((bet) => bet.size)),
    weakOpeningBetMean: mean(bets.filter((bet) => bet.strength < 0.45).map((bet) => bet.size)),
    strongShareOfBiggerBets: bigger.filter((bet) => bet.strength > 0.55).length / bigger.length,
    entryActingLast: enters(entries.filter((turn) => turn.actsLast)),
    entryActingFirst: enters(entries.filter((turn) => !turn.actsLast)),
    allInHandsPer100: (allIn.size / HANDS) * 100,
  };
  return { profile, reference };
}

function measureAll(): MeasuredRun {
  const byProfile = new Map<string, MeasuredProfile>();
  const referenceBets: number[] = [];
  for (const profile of PROFILES) {
    const measured = measure(profile.naming.id);
    byProfile.set(profile.naming.id, measured.profile);
    referenceBets.push(...measured.reference);
  }
  return { byProfile, referenceOpeningBetMean: mean(referenceBets) };
}

const RUN = measureAll();

function storedRate(profileId: string, field: string): number {
  const block = STORED_RUNS_SOURCE.split(`'${profileId}': {`)[1];
  const match = block?.match(new RegExp(`${field}: ([0-9.e-]+),`));
  if (match?.[1] === undefined) throw new Error(`STORED_RUNS has no ${field} for ${profileId}`);
  return Number(match[1]);
}

test('the replay is the run STORED_RUNS holds, number for number', () => {
  assert.equal(RUN.byProfile.size, 12);
  assert.match(STORED_RUNS_SOURCE, /referenceProfileId: 'reading-pressure-specialist'/);
  assert.match(STORED_RUNS_SOURCE, /hands: 4_000,\s+seed: 20_260_818,/);
  for (const [id, profile] of RUN.byProfile) {
    assert.ok(profile.facing.n > 300, `${id}: only ${profile.facing.n} postflop turns facing a bet`);
    const fields = [
      'vpip',
      'pfr',
      'aggressionFrequency',
      'wentToShowdown',
      'averageBetSizeAsPotFraction',
    ] as const;
    for (const field of fields) {
      assert.equal(profile.stats[field], storedRate(id, field), `${id} ${field}`);
    }
  }
});

test('every measured figure in the profile copy holds in the stored run', () => {
  const measured = QUOTED_FIGURES.filter((figure) => figure.kind === 'measured');
  assert.ok(measured.length >= 20, `${measured.length} measured figures`);
  for (const figure of measured) figure.check(RUN);
});

/** Each frequency row of the profile page and the count it is a share of. */
const ROW_TRIALS: Readonly<Record<string, (counts: SeatSimulationCounts) => number>> = {
  vpip: (counts) => counts.preflopOpportunities,
  pfr: (counts) => counts.preflopOpportunities,
  threeBetFrequency: (counts) => counts.threeBetOpportunities,
  aggressionFrequency: (counts) => counts.aggressionOpportunities,
  bluffFrequency: (counts) => counts.airAggressionOpportunities,
  wentToShowdown: (counts) => counts.flopsSeen,
  foldToBetFrequency: (counts) => counts.facingBetDecisions,
};

test('the profile page quotes the widest row interval, and most rows are wider than shown', () => {
  const z = normalTwoSidedCriticalValue(0.05);
  let widest = 0;
  for (const [id, profile] of RUN.byProfile) {
    const rows = Object.values(ROW_TRIALS).map((trialsOf) => trialsOf(profile.stats.counts));
    const fewer = rows.filter((trials) => trials < profile.stats.handsDealt).length;
    assert.ok(
      fewer > rows.length / 2,
      `${id}: only ${fewer} of ${rows.length} rows count fewer than every hand`,
    );
    for (const trials of rows) widest = Math.max(widest, ((z * 0.5) / Math.sqrt(trials)) * 100);
  }
  const quoted = PROFILE_PAGE_SOURCE.match(/up to ±([0-9.]+) points across the twelve styles/);
  assert.ok(quoted?.[1] !== undefined, 'the profile page no longer quotes the widest interval');
  const claimed = Number(quoted[1]);
  assert.ok(Math.abs(widest - claimed) <= 0.005, `the page says ±${claimed}, the widest row is ±${widest}`);
});

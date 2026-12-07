/**
 * A Lab scenario sent to `POST /legends/compare` is priced at the Lab's own amounts: the actions the
 * profiles choose between, their "to" totals, and the Coach's action names. The Lab's table is loaded
 * by URL, as `lab-spot-conversion.test.ts` loads the editor, because `apps/web` is not a dependency.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scenarios } from '@prl/content';
import type { Scenario } from '@prl/contracts';
import { type LegalAction, type PlayerView, redactFor } from '@prl/poker-engine';
import { buildHypotheticalState, type CompareRequest, compareCoachInput } from '../src/rooms/bots.ts';
import { coachTaskFor } from '../src/routes/content.ts';
import { spotFromScenario } from '../src/routes/rooms.ts';

interface LabTable {
  readonly view: PlayerView;
  readonly heroSeat: number;
  readonly legalActions: readonly LegalAction[];
}
const { scenarioToPlayerView } = (await import(
  new URL('../../web/src/lib/scenario-view.ts', import.meta.url).href
)) as { readonly scenarioToPlayerView: (scenario: Scenario) => LabTable | null };

/** The scenarios whose hero already has chips in this street, which the comparison once priced at 0. */
const HERO_IN = [
  'fl-big-blind-option-limped-pot',
  'fl-heads-up-blind-reversal',
  'rk-high-spr-same-top-pair',
  'rk-nine-big-blinds-call-or-fold',
  'rk-when-survival-outweighs-chip-ev',
];

interface Priced {
  readonly kind: string;
  readonly minTo: number | null;
  readonly maxTo: number | null;
}

function priced(actions: readonly LegalAction[]): readonly Priced[] {
  return actions.map((action) => ({
    kind: action.type,
    minTo: action.minTo ?? null,
    maxTo: action.type === 'call' ? null : (action.maxTo ?? null),
  }));
}

function requestFor(scenario: Scenario): CompareRequest {
  return {
    spot: spotFromScenario(scenario.id),
    profileIds: [],
    difficulty: 'realistic',
    trials: 1,
    namingMode: 'archetype',
  };
}

test('every catalogue scenario is compared at the Lab table and Coach amounts', () => {
  const all = scenarios();
  assert.ok(all.length > 30, 'a sweep of nothing is not a pass');
  const reached = { heroIn: [] as string[], freeFolds: 0, headsUpHeroIn: 0 };
  const unequal: string[] = [];
  for (const scenario of all) {
    try {
      compareOne(scenario, reached);
    } catch (error) {
      const line = error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error);
      unequal.push(line.startsWith(scenario.id) ? line : `${scenario.id}: ${line}`);
    }
  }
  assert.deepEqual(unequal, [], 'priced unlike the Lab');
  assert.deepEqual(reached.heroIn.sort(), [...HERO_IN].sort(), 'the scenarios with hero chips in moved');
  assert.ok(reached.freeFolds >= 1, 'no check spot was reached, so the free-fold rule is untested');
  assert.ok(reached.headsUpHeroIn >= 5, `heads-up with hero in: ${reached.headsUpHeroIn}, floor 5`);
});

interface Reached {
  readonly heroIn: string[];
  freeFolds: number;
  headsUpHeroIn: number;
}

/** Throws at the first difference. */
function compareOne(scenario: Scenario, reached: Reached): void {
  const lab = scenarioToPlayerView(scenario);
  assert.ok(lab !== null, `${scenario.id} has no Lab table`);
  const labHero = lab.view.seats.find((seat) => seat.seat === lab.heroSeat);
  assert.ok(labHero !== undefined);
  if (labHero.committedThisStreet > 0) reached.heroIn.push(scenario.id);

  const view = redactFor(buildHypotheticalState(spotFromScenario(scenario.id)), { viewerSeat: 0 });
  const hero = view.seats.find((seat) => seat.seat === 0);
  assert.ok(hero !== undefined);
  assert.deepEqual(
    {
      potTotal: view.potTotal,
      amountToCall: view.amountToCall,
      betLevel: view.betLevel,
      heroCommitted: hero.committedThisStreet,
      heroStack: hero.stack,
    },
    {
      potTotal: lab.view.potTotal,
      amountToCall: lab.view.amountToCall,
      betLevel: lab.view.betLevel,
      heroCommitted: labHero.committedThisStreet,
      heroStack: labHero.stack,
    },
    `${scenario.id}: the street`,
  );

  // The one difference by design: the engine offers a free fold with a note, and the Lab hides it.
  let offered = view.legalActions;
  if (view.amountToCall === 0 && !lab.legalActions.some((action) => action.type === 'fold')) {
    assert.equal(offered[0]?.type, 'fold', `${scenario.id}: the engine stopped offering a free fold`);
    offered = offered.slice(1);
    reached.freeFolds += 1;
  }
  assert.deepEqual(priced(offered), priced(lab.legalActions), `${scenario.id}: the table's actions`);

  const coach = compareCoachInput(requestFor(scenario));
  const labCoach = coachTaskFor(scenario);
  assert.deepEqual(
    {
      legalActions: coach.legalActions,
      pot: coach.pot,
      contestablePot: coach.contestablePot,
      toCall: coach.toCall,
      heroCommittedThisStreet: coach.heroCommittedThisStreet,
      heroStack: coach.heroStack,
    },
    {
      legalActions: labCoach.legalActions,
      pot: labCoach.pot,
      contestablePot: labCoach.contestablePot,
      toCall: labCoach.toCall,
      heroCommittedThisStreet: labCoach.heroCommittedThisStreet,
      heroStack: labCoach.heroStack,
    },
    `${scenario.id}: the Coach`,
  );
  // The comparison is heads-up by design, so only a heads-up scenario has the same opponents.
  if (labCoach.opponentStacks.length === 1) {
    assert.deepEqual(coach.opponentStacks, labCoach.opponentStacks, `${scenario.id}: the opponent`);
    if (labHero.committedThisStreet > 0) reached.headsUpHeroIn += 1;
  }
}

test('the big-blind option is a check or a raise from the blind, not a bet from nothing', () => {
  const view = redactFor(buildHypotheticalState(spotFromScenario('fl-big-blind-option-limped-pot')), {
    viewerSeat: 0,
  });
  assert.deepEqual(priced(view.legalActions), [
    { kind: 'fold', minTo: null, maxTo: null },
    { kind: 'check', minTo: null, maxTo: null },
    { kind: 'raise', minTo: 20, maxTo: 1000 },
  ]);
});

test('the profiles face the action that put the chips in: a bet raised, a shove, or only a blind', () => {
  const logged = (id: string) =>
    redactFor(buildHypotheticalState(spotFromScenario(id)), { viewerSeat: 0 }).actions.map((entry) => ({
      seat: entry.seat,
      type: entry.action.type,
      to: 'to' in entry.action ? entry.action.to : null,
    }));
  assert.deepEqual(logged('rk-high-spr-same-top-pair'), [
    { seat: 0, type: 'bet', to: 55 },
    { seat: 1, type: 'raise', to: 190 },
  ]);
  assert.deepEqual(logged('rk-nine-big-blinds-call-or-fold'), [{ seat: 1, type: 'raise', to: 7200 }]);
  assert.deepEqual(logged('rk-when-survival-outweighs-chip-ev'), [{ seat: 1, type: 'raise', to: 24000 }]);
  // A posted blind is not a raise, so the small blind completing faces nothing voluntary.
  assert.deepEqual(logged('fl-heads-up-blind-reversal'), []);
  assert.deepEqual(logged('fl-big-blind-option-limped-pot'), []);
});

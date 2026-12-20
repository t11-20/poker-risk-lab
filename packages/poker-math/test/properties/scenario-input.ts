/** The request `coachTaskFor` in `apps/api/src/routes/content.ts` sends for a bundled scenario. */

import { parseCards } from '@prl/poker-engine';
import { type CoachInput, deriveContestablePot, deriveLegalActions } from '../../src/coach.ts';
import { exactRange, type ParsedRange, parseRange } from '../../src/ranges.ts';
import type { ScenarioData } from './coach-grade-oracle.ts';

/** `SCENARIO_ANALYSIS_SAMPLES` and `_SEED` in `@prl/content`, which `routes/content.ts` serves. */
export const SCENARIO_SAMPLES = 40_000;
export const SCENARIO_SEED = 20_260_817;

function rangeOf(scenario: ScenarioData, blockers: ReturnType<typeof parseCards>): ParsedRange {
  const spec = scenario.opponentRange;
  if (spec.kind === 'exact') return exactRange(parseCards(spec.cards));
  if (spec.kind === 'notation') return parseRange(spec.notation, blockers);
  throw new Error(
    `${scenario.id}: a ${spec.kind} range is not handled here; add it before trusting the sweep`,
  );
}

export function scenarioInput(scenario: ScenarioData): CoachInput {
  const hero = scenario.seats.find((seat) => seat.isHero === true);
  if (hero?.holeCards === undefined) throw new Error(`${scenario.id} has no hero cards`);
  const street = scenario.committedThisStreet ?? {};
  const heroCards = parseCards(hero.holeCards);
  const board = parseCards(scenario.board);
  const range = rangeOf(scenario, [...heroCards, ...board]);
  const opponentStacks = scenario.seats
    .filter((seat) => seat.isHero !== true && seat.folded !== true)
    .map((seat) => ({ behind: seat.stack, committedThisStreet: street[String(seat.seat)] ?? 0 }));
  const spot = {
    toCall: scenario.toCall,
    heroCommittedThisStreet: street[String(hero.seat)] ?? 0,
    heroStack: hero.stack,
    opponentStacks,
  };
  const pot = scenario.potBeforeStreet + Object.values(street).reduce((sum, chips) => sum + chips, 0);
  const anyAllIn = opponentStacks.some((opponent) => opponent.behind === 0);
  return {
    ...spot,
    heroCards,
    board,
    street: scenario.street,
    opponents: (anyAllIn ? opponentStacks : [0]).map(() => ({ label: 'opponent', range })),
    pot,
    contestablePot: deriveContestablePot({ ...spot, pot }),
    bigBlind: scenario.bigBlind,
    legalActions: deriveLegalActions(spot),
    ...(scenario.wholeRangeContinues === true ? { wholeRangeContinues: true } : {}),
    ...(scenario.assumedFoldEquity === undefined ? {} : { assumedFoldEquity: scenario.assumedFoldEquity }),
    samples: SCENARIO_SAMPLES,
    seed: SCENARIO_SEED,
  };
}

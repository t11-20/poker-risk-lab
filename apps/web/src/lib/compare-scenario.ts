/**
 * Which Lab scenario `/legends/compare?scenario=` names, and what the page shows for it. Server-only:
 * `@prl/content` reads its bundle from disk.
 */

import { scenarioById } from '@prl/content';
import type { CompareProfilesResponse, Scenario } from '@prl/contracts';
import { PATTERNS } from '@prl/contracts';
import { isMissingResource } from './api.ts';
import type { CompareSituation, ComparisonOutcome } from './legends-data.ts';
import { scenarioToPlayerView } from './scenario-view.ts';

const CONTENT_ID = new RegExp(PATTERNS.CONTENT_ID);

export type CompareTarget =
  /** No parameter: the bundled sample spot. */
  | { readonly kind: 'sample' }
  /** Malformed, repeated or not in the catalogue. Nothing is fetched for it. */
  | { readonly kind: 'missing' }
  | { readonly kind: 'scenario'; readonly scenario: Scenario };

/** A repeated parameter is refused rather than guessed: either guess compares a spot nobody asked for. */
export function parseCompareTarget(raw: string | string[] | undefined): CompareTarget {
  if (raw === undefined) return { kind: 'sample' };
  if (typeof raw !== 'string' || !CONTENT_ID.test(raw)) return { kind: 'missing' };
  const scenario = scenarioById(raw);
  if (scenario === null) return { kind: 'missing' };
  return { kind: 'scenario', scenario };
}

export type ScenarioComparisonCause = 'busy' | 'unreachable' | 'unechoed';

export type ScenarioComparisonState =
  | {
      readonly state: 'live';
      readonly comparison: CompareProfilesResponse;
      readonly spot: CompareSituation;
    }
  /** The service's 404: this build's catalogue knows the id and the API's does not. */
  | { readonly state: 'missing' }
  | {
      readonly state: 'unavailable';
      readonly cause: ScenarioComparisonCause;
    };

/**
 * Never the sample spot: a reader who asked for a scenario would read the sample's figures as theirs.
 * A live answer that does not say which spot it priced is treated as no answer.
 */
export async function decideScenarioComparison(
  scenarioId: string,
  fetchComparison: (scenarioId: string) => Promise<ComparisonOutcome>,
): Promise<ScenarioComparisonState> {
  const outcome = await fetchComparison(scenarioId);
  if (outcome.kind === 'ok') {
    const spot = outcome.data.spot;
    if (spot === undefined) {
      return {
        state: 'unavailable',
        cause: 'unechoed',
      };
    }
    return { state: 'live', comparison: outcome.data, spot };
  }
  if (outcome.kind === 'busy' || outcome.kind === 'unreachable') {
    return { state: 'unavailable', cause: outcome.kind };
  }
  if (isMissingResource(outcome.error)) return { state: 'missing' };
  throw outcome.error;
}

export const SCENARIO_UNAVAILABLE_SENTENCES: Readonly<Record<ScenarioComparisonCause, string>> = {
  busy: 'This scenario could not be compared now, because the comparison service is busy. Try again in about a minute.',
  unreachable: 'This scenario could not be compared now, because the comparison service is not reachable.',
  unechoed: 'This scenario could not be compared now, because the answer did not say which spot it priced.',
};

const POSITION_WORDS: Readonly<Record<string, string>> = {
  SB: 'the small blind',
  BB: 'the big blind',
  UTG: 'under the gun',
  'UTG+1': 'under the gun plus one',
  MP: 'middle position',
  HJ: 'the hijack',
  CO: 'the cutoff',
};

/**
 * What the comparison changes about the scenario, one sentence each. The route plays every spot heads-up
 * with hero on the button and prices it against a range of its own, never the scenario's stated range or
 * known hand.
 */
export function scenarioCaveats(scenario: Scenario): readonly string[] {
  const caveats: string[] = [];
  const hero = scenario.seats.find((seat) => seat.isHero === true);
  // Named as the Lab's seat plate names it, so the two pages never give one seat two names.
  const plate = scenarioToPlayerView(scenario)?.view.seats.find((seat) => seat.isSelf)?.position ?? null;
  if (hero !== undefined && hero.seat !== scenario.buttonSeat) {
    const where =
      (plate === null ? undefined : POSITION_WORDS[plate]) ?? `this scenario's seat (${plate ?? hero.label})`;
    caveats.push(
      `The comparison plays this from the button, not from ${where}, so it cannot show what position ` +
        'changes here.',
    );
  }
  const stillIn = scenario.seats.filter((seat) => seat.isHero !== true && seat.folded !== true).length;
  if (stillIn > 1) {
    caveats.push(
      `This scenario has ${stillIn} opponents still in the hand, but the comparison plays it heads-up ` +
        'against one of them.',
    );
  }
  const range = scenario.opponentRange;
  caveats.push(
    range.kind === 'exact'
      ? 'The maths below assumes a range for the opponent, not the known hand this scenario gives them ' +
          `(${range.cards}), so its figures can differ from the Lab's.`
      : `The maths below assumes its own range for the opponent, not this scenario's (${range.label}), ` +
          `so its figures can differ from the Lab's.`,
  );
  if (scenario.wholeRangeContinues === true) {
    caveats.push(
      'In this scenario the opponent never folds. In the maths below they can, so the bet and raise ' +
        "figures here can differ from the Lab's.",
    );
  }
  if (scenario.actionsSetAside?.includes('raise') === true) {
    caveats.push('This scenario leaves raising out. The maths below counts it, so it can suggest a raise.');
  }
  return caveats;
}

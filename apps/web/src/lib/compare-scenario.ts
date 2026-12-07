/**
 * Which Lab scenario `/legends/compare?scenario=` names, and what the page shows for it. Server-only:
 * `@prl/content` reads its bundle from disk, so this stays out of `legends-data.ts`, which a client imports.
 */

import { scenarioById } from '@prl/content';
import type { CompareProfilesRequest, CompareProfilesResponse, Scenario } from '@prl/contracts';
import { PATTERNS } from '@prl/contracts';
import { isMissingResource, isSignedOut } from './api.ts';
import type { ComparisonOutcome } from './legends-data.ts';

export const COMPARE_SCENARIO_PARAM = 'scenario';

const CONTENT_ID = new RegExp(PATTERNS.CONTENT_ID);

export type ComparedSpot = NonNullable<CompareProfilesRequest['situation']>;

export type CompareTarget =
  /** No parameter: the bundled sample spot, as the page has always compared. */
  | { readonly kind: 'sample' }
  /** Malformed, repeated or not in the catalogue. Nothing is fetched for it. */
  | { readonly kind: 'missing' }
  | { readonly kind: 'scenario'; readonly scenario: Scenario };

/** A repeated parameter is refused rather than guessed, because either guess compares a spot not asked for. */
export function parseCompareTarget(raw: string | string[] | undefined): CompareTarget {
  if (raw === undefined) return { kind: 'sample' };
  if (typeof raw !== 'string' || !CONTENT_ID.test(raw)) return { kind: 'missing' };
  const scenario = scenarioById(raw);
  return scenario === null ? { kind: 'missing' } : { kind: 'scenario', scenario };
}

export type ScenarioComparisonCause = 'busy' | 'unreachable' | 'signedOut' | 'unechoed';

export type ScenarioComparisonState =
  | {
      readonly state: 'live';
      readonly comparison: CompareProfilesResponse;
      readonly spot: ComparedSpot;
    }
  /** The service's 404: this build's catalogue knows the id and the API's does not. */
  | { readonly state: 'missing' }
  | {
      readonly state: 'unavailable';
      readonly cause: ScenarioComparisonCause;
      readonly detail: string;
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
        detail: 'the comparison did not say which spot it priced',
      };
    }
    return { state: 'live', comparison: outcome.data, spot };
  }
  if (outcome.kind === 'busy' || outcome.kind === 'unreachable') {
    return { state: 'unavailable', cause: outcome.kind, detail: outcome.detail };
  }
  if (isMissingResource(outcome.error)) return { state: 'missing' };
  if (isSignedOut(outcome.error)) {
    return { state: 'unavailable', cause: 'signedOut', detail: outcome.error.message };
  }
  throw outcome.error;
}

export const SCENARIO_UNAVAILABLE_SENTENCES: Readonly<Record<ScenarioComparisonCause, string>> = {
  busy: 'This scenario could not be compared now, because the comparison service is busy. Try again in about a minute.',
  unreachable: 'This scenario could not be compared now, because the comparison service is not reachable.',
  signedOut:
    'This scenario could not be compared now, because the comparison service did not accept the request.',
  unechoed: 'This scenario could not be compared now, because the answer did not say which spot it priced.',
};

/**
 * What the comparison changes about the scenario, one sentence each. The route plays every spot heads-up
 * and prices it against a range of its own, never the scenario's stated range or known hand.
 */
export function scenarioCaveats(scenario: Scenario): readonly string[] {
  const caveats: string[] = [];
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
  return caveats;
}

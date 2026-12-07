import type { Scenario } from '@prl/contracts';
import { LEGENDS_COMPARE_PATH } from './legend-links.ts';

export const COMPARE_SCENARIO_PARAM = 'scenario';

/**
 * The comparison prices a spot in which hero has put nothing in this street, so for these its call and
 * raise totals, and a blind's check-or-raise, would contradict the Lab's.
 */
export function heroHasChipsInThisStreet(scenario: Scenario): boolean {
  const hero = scenario.seats.find((seat) => seat.isHero === true);
  return hero !== undefined && (scenario.committedThisStreet?.[hero.seat] ?? 0) > 0;
}

/**
 * The Lab offers a comparison only of a spot the API can price as the Lab shows it. A bundled copy is
 * what the Lab serves while the API is down, so a comparison of it could not be priced either.
 */
export function labCompareHref(scenario: Scenario, presentation: 'live' | 'sampled'): string | undefined {
  if (presentation === 'sampled' || heroHasChipsInThisStreet(scenario)) return undefined;
  return `${LEGENDS_COMPARE_PATH}?${COMPARE_SCENARIO_PARAM}=${encodeURIComponent(scenario.id)}`;
}

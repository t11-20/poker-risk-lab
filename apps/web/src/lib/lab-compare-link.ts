import type { Scenario } from '@prl/contracts';
import { LEGENDS_COMPARE_PATH } from './legend-links.ts';

export const COMPARE_SCENARIO_PARAM = 'scenario';

/** A bundled copy is what the Lab serves while the API is down, so no comparison of it can be priced. */
export function labCompareHref(scenario: Scenario, presentation: 'live' | 'sampled'): string | undefined {
  if (presentation === 'sampled') return undefined;
  return `${LEGENDS_COMPARE_PATH}?${COMPARE_SCENARIO_PARAM}=${encodeURIComponent(scenario.id)}`;
}

/**
 * `POST /legends/compare` off the request thread. A comparison holds a core for up to seconds, and this
 * process also runs every live table.
 */

import type { CompareProfilesResponse } from '@prl/contracts';
import type { AppConfig } from '../config.ts';
import { type CompareRequest, validateCompareRequest } from '../rooms/bots.ts';
import { getSharedPool } from './pool.ts';

/**
 * Not `coachTimeoutMs` (3 s by default): the slowest legal request, five profiles at forty expert trials
 * on a flop, took 0.94 to 1.25 s on a warm thread at load 7 on ten cores, and a loaded host doubles that.
 */
export const COMPARE_TIMEOUT_MS = 10_000;

export function compareProfilesOffTheLoop(
  request: CompareRequest,
  config: AppConfig,
): Promise<CompareProfilesResponse> {
  validateCompareRequest(request);
  return getSharedPool(config).runCompare({ kind: 'compare', request }, COMPARE_TIMEOUT_MS);
}

/**
 * `POST /legends/compare` off the request thread. A comparison holds a core for up to seconds, and this
 * process also runs every live table. The page sends one of a few identical requests on every render,
 * and a response is fixed by its request, so answers are kept.
 */

import type { CompareProfilesResponse } from '@prl/contracts';
import type { AppConfig } from '../config.ts';
import { type CompareRequest, compareRequestKey, validateCompareRequest } from '../rooms/bots.ts';
import { getSharedPool } from './pool.ts';

/** The page asks for three difficulties of each profile selection. */
const COMPARE_MEMO_ENTRIES = 128;

/**
 * Not `coachTimeoutMs` (3 s by default): the slowest legal request, five profiles at forty expert trials
 * on a flop, took 0.94 to 1.25 s on a warm thread at load 7 on ten cores. The rest is for a busier host.
 */
export const COMPARE_TIMEOUT_MS = 10_000;

type CompareCompute = (request: CompareRequest) => Promise<CompareProfilesResponse>;

export interface CompareMemo {
  readonly get: (request: CompareRequest, compute: CompareCompute) => Promise<CompareProfilesResponse>;
  readonly size: () => number;
}

/**
 * Least recently used goes first. The promise is kept, so identical requests in flight share one
 * thread. A held response is frozen, because every later caller is handed the same object.
 */
export function createCompareMemo(limit: number): CompareMemo {
  const entries = new Map<string, Promise<CompareProfilesResponse>>();
  return {
    get(request, compute) {
      const key = compareRequestKey(request);
      const held = entries.get(key);
      if (held !== undefined) {
        entries.delete(key);
        entries.set(key, held);
        return held;
      }
      // Through `then`, so a compute that throws rejects like one that refuses.
      const pending = Promise.resolve(request).then(compute).then(deepFreeze);
      entries.set(key, pending);
      pending.then(
        // Trimmed only when an answer arrives, so a burst of refusals cannot push held answers out.
        () => {
          for (const oldest of entries.keys()) {
            if (entries.size <= limit) break;
            entries.delete(oldest);
          }
        },
        // A refusal or a timeout is not an answer; held, it would refuse every later identical request.
        () => {
          if (entries.get(key) === pending) entries.delete(key);
        },
      );
      return pending;
    },
    size: () => entries.size,
  };
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

const memo = createCompareMemo(COMPARE_MEMO_ENTRIES);

export function compareProfilesOffTheLoop(
  request: CompareRequest,
  config: AppConfig,
): Promise<CompareProfilesResponse> {
  validateCompareRequest(request);
  return memo.get(request, (valid) =>
    getSharedPool(config).runCompare({ kind: 'compare', request: valid }, COMPARE_TIMEOUT_MS),
  );
}

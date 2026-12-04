'use client';

/**
 * `prefers-reduced-motion` as a boolean, for what CSS cannot reach (rAF loops, reveal on mount).
 * A store rather than `useState` plus an effect, because that animates one frame before correcting.
 */

import { useMediaQuery } from '../media-query.ts';
import { REDUCED_MOTION_QUERY } from './reduced-motion.ts';

export function usePrefersReducedMotion(): boolean {
  return useMediaQuery(REDUCED_MOTION_QUERY);
}

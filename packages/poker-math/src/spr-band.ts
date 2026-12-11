/**
 * SPR bands, edges 1, 3, 6, 13: lower-inclusive and upper-exclusive, with the top band strictly above
 * 13. The shared layout formats SPR, so this module depends only on pure number formatting.
 */

import { placesInside } from './format.ts';

export type SprBand = 'very-low' | 'low' | 'medium' | 'high' | 'very-high';

/** The band for a ratio, and the only classifier, so no panel can show two bands for one SPR. */
export function sprBandFor(spr: number): SprBand {
  if (spr < 1) return 'very-low';
  if (spr < 3) return 'low';
  if (spr < 6) return 'medium';
  if (spr <= 13) return 'high';
  return 'very-high';
}

// Precise figures near a band edge must agree across the tile, note and working.
export function sprPlaces(
  spr: number,
  decimals: number,
  round?: (value: number, places: number) => number,
): number {
  const band = sprBandFor(spr);
  return placesInside(spr, decimals, (shown) => sprBandFor(shown) === band, round);
}

/**
 * SPR bands, edges 1, 3, 6, 13: lower-inclusive and upper-exclusive, with the top band strictly above
 * 13. A leaf with no imports, because `@prl/ui` formats the band in the layout every route loads, and
 * anything this module imported would load there too.
 */

export type SprBand = 'very-low' | 'low' | 'medium' | 'high' | 'very-high';

/** The band for a ratio, and the only classifier, so no panel can show two bands for one SPR. */
export function sprBandFor(spr: number): SprBand {
  if (spr < 1) return 'very-low';
  if (spr < 3) return 'low';
  if (spr < 6) return 'medium';
  if (spr <= 13) return 'high';
  return 'very-high';
}

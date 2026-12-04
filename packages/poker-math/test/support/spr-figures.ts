/**
 * An oracle for printed SPRs, in exact integer arithmetic rather than `toFixed`: the bands as the lesson
 * states them, and which figures a reader would accept for a ratio s/p printed at a site's own places.
 */

/** below 1, 1 to under 3, 3 to under 6, 6 to 13, above 13. Each site names them its own way. */
const BANDS: readonly {
  readonly names: readonly string[];
  readonly holds: (n: bigint, d: bigint) => boolean;
}[] = [
  { names: ['very-low', 'very low', 'committed'], holds: (n, d) => n >= 0n && n < d },
  { names: ['low'], holds: (n, d) => n >= d && n < 3n * d },
  { names: ['medium'], holds: (n, d) => n >= 3n * d && n < 6n * d },
  { names: ['high'], holds: (n, d) => n >= 6n * d && n <= 13n * d },
  { names: ['very-high', 'very high', 'deep'], holds: (n, d) => n > 13n * d },
];

export interface Ratio {
  readonly num: number;
  readonly den: number;
}

export function bandIndex(n: bigint, d: bigint): number {
  const found = BANDS.findIndex((band) => band.holds(n, d));
  if (found < 0) throw new Error(`${n}/${d} is in no band`);
  return found;
}

export function bandIndexByName(name: string): number {
  const found = BANDS.findIndex((band) => band.names.includes(name));
  if (found < 0) throw new Error(`no band is called "${name}"`);
  return found;
}

/** The q-place figures nearest s/p, as integers in units of 10^-q: one, or both at an exact tie. */
function nearest(ratio: Ratio, q: number): bigint[] {
  const scaled = BigInt(ratio.num) * 10n ** BigInt(q);
  const den = BigInt(ratio.den);
  const below = scaled / den;
  const twiceRemainder = 2n * (scaled - below * den);
  if (twiceRemainder < den) return [below];
  if (twiceRemainder > den) return [below + 1n];
  return [below, below + 1n];
}

export interface Accepted {
  /** Each figure a correct printing may show, as `n` units of 10^-places. */
  readonly figures: readonly { readonly n: bigint; readonly places: number }[];
  /** True when some nearest figure at the site's own places lies outside the ratio's band. */
  readonly nearEdge: boolean;
}

/**
 * From the site's own places up: a nearest figure in the ratio's band (or `classify`'s class) is acceptable
 * at that precision. A nearest figure outside it means the site must print more places, so the search goes on.
 */
export function accepted(
  ratio: Ratio,
  base: number,
  classify: (n: bigint, d: bigint) => number = bandIndex,
): Accepted {
  const own = classify(BigInt(ratio.num), BigInt(ratio.den));
  const figures: { n: bigint; places: number }[] = [];
  let nearEdge = false;
  for (let q = base; q <= base + 12; q += 1) {
    const unit = 10n ** BigInt(q);
    const candidates = nearest(ratio, q);
    const outside = candidates.filter((n) => classify(n, unit) !== own);
    for (const n of candidates) if (classify(n, unit) === own) figures.push({ n, places: q });
    if (outside.length === 0) return { figures, nearEdge };
    nearEdge = true;
  }
  throw new Error(`${ratio.num}/${ratio.den} found no figure inside its band`);
}

/** A printed decimal as an exact figure: "13.04" is 1304 at 2 places. Grouping commas are dropped. */
export function parseFigure(text: string): { readonly n: bigint; readonly places: number } {
  const match = /^(\d+)(?:\.(\d+))?$/u.exec(text.replaceAll(',', ''));
  if (match === null) throw new Error(`"${text}" is not a plain decimal`);
  const fraction = match[2] ?? '';
  return { n: BigInt(`${match[1]}${fraction}`), places: fraction.length };
}

/**
 * Whether a printed figure is one of the accepted ones, a trimmed "13" standing for "13.0". A figure with
 * more places than needed, "0.960" for 0.96, is refused.
 */
export function isAccepted(text: string, ok: Accepted): boolean {
  const printed = parseFigure(text);
  return ok.figures.some(({ n, places }) => {
    const shift = places - printed.places;
    return shift >= 0 && printed.n * 10n ** BigInt(shift) === n;
  });
}

/** The places a printed figure carries, read as the site's own when its trailing zeros were trimmed. */
export function placesOf(text: string, base: number): number {
  return Math.max(base, parseFigure(text).places);
}

/** |a - b| in units of 10^-places, exactly, for two printed figures. */
export function gapIn(a: string, b: string, places: number): bigint {
  const x = parseFigure(a);
  const y = parseFigure(b);
  const scale = (f: { n: bigint; places: number }) => f.n * 10n ** BigInt(places + 6 - f.places);
  const gap = scale(x) - scale(y);
  return (gap < 0n ? -gap : gap) / 10n ** 6n;
}

const EDGES = [1, 3, 6, 10, 13];

/**
 * Every integer stack 0..600 into every pot 1..300, then 1e-4 steps within 0.1 either side of 1, 3, 6,
 * 10 and 13, then k/100 for k = 0..2000. The first set holds duplicates of one ratio; that is the point.
 */
export function* sprRatios(): Generator<Ratio> {
  for (let den = 1; den <= 300; den += 1) for (let num = 0; num <= 600; num += 1) yield { num, den };
  yield* nearEdgeRatios();
  for (let num = 0; num <= 2000; num += 1) yield { num, den: 100 };
}

/** 1e-4 steps within `steps` of them either side of 1, 3, 6, 10 and 13. */
export function* nearEdgeRatios(steps = 1000): Generator<Ratio> {
  for (const edge of EDGES) {
    for (let step = -steps; step <= steps; step += 1) yield { num: edge * 10_000 + step, den: 10_000 };
  }
}

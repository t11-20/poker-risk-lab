/**
 * Number formatting for explanation strings. Not re-exported from `index.ts`.
 *
 * `odds.ts`, `outs.ts`, `variance.ts` and `icm.ts` keep their own formatting on purpose, because
 * they round differently and the tests pin their output. Every helper here maps -0 to 0, since
 * "-0 chips" reads as an arithmetic bug.
 */

function trimZeros(text: string): string {
  if (!text.includes('.')) return text;
  return text.replace(/0+$/, '').replace(/\.$/, '');
}

/** `toFixed` with no sign on a value that rounds to zero. */
function fixedText(value: number, places: number): string {
  const text = value.toFixed(places);
  return Number(text) === 0 ? text.replace('-', '') : text;
}

function atMostTwoDecimals(value: number): string {
  return trimZeros(fixedText(value, 2));
}

/** Digits grouped in thousands, as `formatUnits` groups the figures shown beside this text. */
export function grouped(text: string): string {
  return text.replace(/^(-?)(\d+)/, (_, sign: string, whole: string) => {
    return `${sign}${whole.replace(/\B(?=(\d{3})+$)/g, ',')}`;
  });
}

/** Chips, to at most 2 decimal places. Bets are whole chips, but an EV or an average is not. */
export function chips(value: number): string {
  return grouped(atMostTwoDecimals(value));
}

/** A gap or a worth in chips, always to one decimal place. */
export function chipsToOne(value: number): string {
  return grouped(fixedText(value, 1));
}

export function capitalised(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** Chips, bracketed when negative, so a written-out sum reads "50 + (-25)", not "50 + -25". */
export function signedChips(value: number): string {
  return value < 0 ? `(${chips(value)})` : chips(value);
}

/**
 * A ratio to at most 2 decimal places, so an SPR of 13/4 prints as "3.25". Separate from `chips`
 * because an SPR or an M is not a chip figure.
 */
export function ratio(value: number): string {
  return atMostTwoDecimals(value);
}

/** A ratio to `places` decimal places with trailing zeros dropped: `ratio` when `places` is 2. */
export function ratioAt(value: number, places: number): string {
  const safe = value === 0 ? 0 : value;
  return trimZeros(safe.toFixed(places));
}

/** A probability as a decimal fraction, to at most 4 places: 1/3 becomes "0.3333". */
export function frac(value: number): string {
  const safe = value === 0 ? 0 : value;
  return trimZeros(safe.toFixed(4));
}

/** A probability as a percentage. Below a tenth of a point it widens to 3 decimals, not "0%". */
export function percent(value: number): string {
  const points = value === 0 ? 0 : value * 100;
  const digits = points !== 0 && Math.abs(points) < 0.1 ? 3 : 1;
  return `${trimZeros(points.toFixed(digits))}%`;
}

export function placesInside(
  value: number,
  decimals: number,
  holds: (shown: number) => boolean,
  round: (value: number, places: number) => number = fixed,
): number {
  // Try both sides of a decimal tie within the band so binary rounding cannot make two readouts disagree.
  const hair = Math.abs(value) * 1e-12;
  const near = [value - hair, value, value + hair].filter(holds);
  // 20 places resolve every double below 1e5 from a whole-number edge.
  for (let places = decimals; places <= 20; places += 1) {
    if (near.every((candidate) => holds(round(candidate, places)))) return places;
  }
  throw new RangeError(`${value} has no figure inside its own band`);
}

function fixed(value: number, places: number): number {
  return Number(value.toFixed(places));
}

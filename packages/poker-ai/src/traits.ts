/**
 * The trait vector. One shared decision engine reads it, so profiles are comparable, tests can check
 * observed frequencies against declared traits, and the card shows the whole model.
 * Every trait is 0..1. The values are design parameters chosen for contrast, not measurements of anyone.
 */

export class TraitError extends Error {
  override readonly name = 'TraitError';
}

/** All fields are 0..1 inclusive, read as "how far towards the second option". */
export interface Traits {
  /** Share of hands entered when folding is free. Roughly VPIP. 0.15 is very tight, 0.5 very loose. */
  readonly vpip: number;

  /** Preflop raise as a share of `vpip`, so PFR above VPIP cannot be represented. */
  readonly pfrShareOfVpip: number;

  /**
   * Bet-or-raise rate on a hand the model reads as neutral. It reads higher than the overall rate,
   * because hopeless hands bet at the lower `bluffFrequency`. `stats.ts` measures it over
   * `NEUTRAL_ASSESSMENT_BAND` and reports the unconditional rate separately.
   */
  readonly aggressionFrequency: number;

  /** Bet-or-raise rate with a hand that rarely wins at showdown. */
  readonly bluffFrequency: number;

  /** 0 plays a hand the same from every seat; 1 opens much wider late and folds more early. */
  readonly positionSensitivity: number;

  /**
   * A multiplier on the preflop calling range, not a 3-bet frequency. Re-raising needs entering the pot,
   * so the realised rate is capped by `vpip`. Its one frequency is `threeBetRaiseShare` in `policy.ts`,
   * which is what `stats.ts` compares against.
   */
  readonly threeBetTendency: number;

  /** Preferred bet size. 0 is a quarter pot, 1 is one and a half pots. */
  readonly betSizingPreference: number;

  /** 0 uses one size for everything; 1 scales size with its own hand strength, plus a random jitter. */
  readonly sizingVariance: number;

  /** Value-to-bluff mix. 0.5 is roughly balanced; below bluffs more, above value-bets more. */
  readonly valueBluffBalance: number;

  /** Mostly scales how often it bets or raises, and its size a little. `aggressionFrequency` is the base. */
  readonly pressureTendency: number;

  /** 0 plays 15bb like 150bb; 1 shifts sharply towards push-or-fold as stacks shorten. */
  readonly stackDepthAdjustment: number;

  /** 0 is pure chip-EV cash thinking; 1 weights survival and ladder position heavily. */
  readonly tournamentOrientation: number;

  /** Divides the fold weight, so a high value folds less when the price is close. Not aggression. */
  readonly riskTolerance: number;

  /** 0 ignores opponents; 1 adapts hard to what it has seen, from public information only. */
  readonly exploitativeAdaptation: number;

  /** A weight on folding facing any bet after the entry decision, whatever the hand. Not a frequency. */
  readonly foldToPressure: number;

  /** How often it keeps betting on later streets after taking the lead. */
  readonly barrelPersistence: number;
}

export const TRAIT_KEYS = [
  'vpip',
  'pfrShareOfVpip',
  'aggressionFrequency',
  'bluffFrequency',
  'positionSensitivity',
  'threeBetTendency',
  'betSizingPreference',
  'sizingVariance',
  'valueBluffBalance',
  'pressureTendency',
  'stackDepthAdjustment',
  'tournamentOrientation',
  'riskTolerance',
  'exploitativeAdaptation',
  'foldToPressure',
  'barrelPersistence',
] as const;

export type TraitKey = (typeof TRAIT_KEYS)[number];

export const TRAIT_LABELS: Readonly<Record<TraitKey, string>> = {
  vpip: 'Hands played',
  pfrShareOfVpip: 'Raises rather than calls',
  aggressionFrequency: 'Aggression',
  bluffFrequency: 'Bluffing',
  positionSensitivity: 'Position awareness',
  threeBetTendency: 'Re-raises preflop',
  betSizingPreference: 'Bet size',
  sizingVariance: 'Varies bet size',
  valueBluffBalance: 'Value-heavy vs bluff-heavy',
  pressureTendency: 'Applies pressure',
  stackDepthAdjustment: 'Adjusts to stack depth',
  tournamentOrientation: 'Tournament instincts',
  riskTolerance: 'Risk appetite',
  exploitativeAdaptation: 'Adapts to opponents',
  foldToPressure: 'Folds under pressure',
  barrelPersistence: 'Keeps betting',
};

/** Learner copy. Each says what a high value costs, so no trait reads as "better". */
export const TRAIT_DESCRIPTIONS: Readonly<Record<TraitKey, string>> = {
  vpip: 'How many hands it plays. More hands win more small pots and lose more big ones.',
  pfrShareOfVpip:
    'When it plays a hand, how often it raises rather than calls. Raising takes the lead but costs more chips.',
  aggressionFrequency:
    'How often it bets or raises with a middling hand. It bets less with nothing and more with a strong hand, so its overall rate is lower than this. Aggression wins pots nobody fights for, and loses more against a strong hand.',
  bluffFrequency:
    'How often it bets a hand that rarely wins at showdown. Too few bluffs is readable; too many is expensive.',
  positionSensitivity:
    'How much it cares about acting last. Acting last is a real edge, and ignoring it is a common, costly habit.',
  threeBetTendency:
    'How readily it re-raises a raise, instead of calling, with a hand it plays. A tight style still re-raises rarely, however high this reads. Re-raising takes control but builds a bigger pot with less information.',
  betSizingPreference:
    'How big it bets, from a quarter pot to 1.5 pots. Big bets charge draws but risk more.',
  sizingVariance:
    'One bet size or many. High values bet bigger with stronger hands, winning more but making the size a clue.',
  valueBluffBalance:
    'Whether it bets strong hands or bluffs. Higher means more strong hands, so fold more to its bets.',
  pressureTendency:
    'How willing it is to make you decide for a lot of chips. Pressure causes mistakes, including its own.',
  stackDepthAdjustment:
    'How much it changes when stacks get short. Short stacks leave little to win later; a style that ignores that is beatable.',
  tournamentOrientation:
    'How much it avoids risking its whole stack. In a tournament, going broke ends your game. Folding too much gives chips away.',
  riskTolerance: 'How readily it calls a close price. High values fold less, including some losing calls.',
  exploitativeAdaptation:
    'How much it targets what it has seen you do. Adapting punishes a predictable opponent, and can be turned against it.',
  foldToPressure:
    'How easily it folds when facing a bet. Folding too little pays off strong hands; too much invites bluffs.',
  barrelPersistence:
    'Whether it keeps betting on later cards after taking the lead. Following through wins more pots and costs more when called.',
};

const DEFAULT_TRAITS: Traits = {
  vpip: 0.25,
  pfrShareOfVpip: 0.7,
  aggressionFrequency: 0.5,
  bluffFrequency: 0.3,
  positionSensitivity: 0.5,
  threeBetTendency: 0.4,
  betSizingPreference: 0.5,
  sizingVariance: 0.4,
  valueBluffBalance: 0.55,
  pressureTendency: 0.5,
  stackDepthAdjustment: 0.5,
  tournamentOrientation: 0.4,
  riskTolerance: 0.5,
  exploitativeAdaptation: 0.4,
  foldToPressure: 0.5,
  barrelPersistence: 0.5,
};

/** A baseline vector, for building a profile by stating only what differs. */
export function baselineTraits(): Traits {
  return { ...DEFAULT_TRAITS };
}

/** Rejects rather than clamps, so a profile never behaves differently from what its card claims. */
export function assertValidTraits(traits: Traits, where: string): void {
  for (const key of TRAIT_KEYS) {
    const value = traits[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new TraitError(`${where}: trait "${key}" must be a finite number, received ${String(value)}`);
    }
    if (value < 0 || value > 1) {
      throw new TraitError(`${where}: trait "${key}" must be between 0 and 1, received ${value}`);
    }
  }
}

export function makeTraits(overrides: Partial<Traits>, where = 'traits'): Traits {
  const traits: Traits = { ...DEFAULT_TRAITS, ...overrides };
  assertValidTraits(traits, where);
  return traits;
}

/** Mean absolute difference across all axes. Tests use it to assert the profile set is diverse. */
export function traitDistance(a: Traits, b: Traits): number {
  let total = 0;
  for (const key of TRAIT_KEYS) total += Math.abs(a[key] - b[key]);
  return total / TRAIT_KEYS.length;
}

/** The axes on which two profiles differ most, for "how does this compare?" copy. */
export function biggestTraitDifferences(
  a: Traits,
  b: Traits,
  count = 3,
): readonly { readonly key: TraitKey; readonly label: string; readonly delta: number }[] {
  return TRAIT_KEYS.map((key) => ({ key, label: TRAIT_LABELS[key], delta: a[key] - b[key] }))
    .sort((left, right) => Math.abs(right.delta) - Math.abs(left.delta))
    .slice(0, count);
}

/** Cannot exceed VPIP by construction. */
export function preflopRaiseFrequency(traits: Traits): number {
  return traits.vpip * traits.pfrShareOfVpip;
}

/** 0 maps to 0.25 pot, 1 to 1.5 pot. */
export function preferredPotFraction(traits: Traits): number {
  return 0.25 + traits.betSizingPreference * 1.25;
}

/** A multiplier on VPIP. `relativePosition` is 0 for first to act and 1 for last. */
export function positionalVpipMultiplier(traits: Traits, relativePosition: number): number {
  if (relativePosition < 0 || relativePosition > 1) {
    throw new TraitError(`relativePosition must be between 0 and 1, received ${relativePosition}`);
  }
  // Spans 0.55x to 1.45x at full sensitivity.
  const swing = 0.45 * traits.positionSensitivity;
  return 1 - swing + relativePosition * 2 * swing;
}

/** 1 means no adjustment; larger is more willing to get all-in. Ramps in below 40bb. */
export function stackDepthCommitmentMultiplier(traits: Traits, stackInBigBlinds: number): number {
  if (!Number.isFinite(stackInBigBlinds) || stackInBigBlinds < 0) {
    throw new TraitError(
      `stackInBigBlinds must be a non-negative finite number, received ${stackInBigBlinds}`,
    );
  }
  if (stackInBigBlinds >= 40) return 1;
  // Ramps from 1 at 40bb to 1 + adjustment at 5bb and below.
  const shortness = Math.min(1, (40 - Math.max(5, stackInBigBlinds)) / 35);
  return 1 + shortness * traits.stackDepthAdjustment;
}

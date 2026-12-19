/**
 * Typed fixtures for the AI Legends screens, rendered whenever the profile service is unreachable.
 * Every value is typed against `@prl/contracts`, so a wire change stops this file compiling.
 *
 * 1. `namingMode` is `archetype` and no attributed name exists in this file. The naming mode is a
 *    deployment decision (`PRL_LEGEND_NAMING`, default `archetype`), and a fallback in attributed
 *    mode would ship real people's names for every operator who never set it.
 * 2. `disclaimers` is written out per profile, copied verbatim from `@prl/poker-ai/labelling`. They
 *    are wire strings the API serialises, and that package must not become a dependency of `apps/web`.
 * 3. No figure is invented where it can be derived, so the numbers on screen agree with each other.
 *
 * `TRAIT_LABELS` and `TRAIT_DESCRIPTIONS` are copied from `packages/poker-ai/src/traits.ts`. Each
 * description is written so a HIGH value never reads as "better", so the screens must not rank them.
 * The trait vectors, from `packages/poker-ai/src/profiles.ts`, are design parameters chosen to
 * produce contrasting teaching styles, not measurements of anyone.
 */

import {
  type ActionCandidate,
  type CoachReport,
  type CompareProfilesRequest,
  type CompareProfilesResponse,
  type HandComparison,
  LEGEND_TRAIT_KEYS,
  type LearnFromProfileResponse,
  type LegendDifficultyDto,
  type LegendProfileCardDto,
  type LegendProfilesResponse,
  type LegendTraitAxis,
  type LegendTraitKey,
  type LegendTraits,
  MAX_COMPARE_TRIALS,
  type PotOddsSummary,
  type ProfileComparisonEntry,
  type ProfileDisclosureDto,
} from '@prl/contracts';
import { evOfCall, evOfRaise } from '@prl/poker-math';

export const UNIVERSAL_DISCLAIMER =
  'These opponents are educational strategy simulations. Each one is a configurable set of ' +
  'tendencies — how often it enters a pot, how aggressively it bets, how much it adjusts to ' +
  'position and stack depth — chosen to contrast with the others so you can feel the difference ' +
  'between styles. They are not real people, not digital copies of anyone, and not endorsed by ' +
  'anyone.';

// `ATTRIBUTION_DISCLAIMER` is deliberately absent: nothing in this file is in attributed mode (rule 1).
const COURSE_PROFILE_DISCLAIMER =
  'This profile represents general educational concepts about disciplined, fundamentals-first play. ' +
  'It does not reproduce, summarise or substitute for any particular course, book or its proprietary ' +
  'material, and is not affiliated with any course provider.';

// Trait labels and descriptions

const TRAIT_LABELS: Readonly<Record<LegendTraitKey, string>> = {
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

const TRAIT_DESCRIPTIONS: Readonly<Record<LegendTraitKey, string>> = {
  vpip: 'How many hands it plays. Playing more hands wins more small pots and loses more big ones.',
  pfrShareOfVpip:
    'When it plays a hand, how often it raises rather than calls. Raising takes the initiative but ' +
    'commits more chips.',
  aggressionFrequency:
    'How often it bets and raises on a hand it reads as neither strong nor hopeless. With nothing it ' +
    'bets less often than this, and with a real hand more, so its overall bet-and-raise rate sits ' +
    'below this number. Aggression wins pots nobody contests, and loses more when it runs into a ' +
    'real hand.',
  bluffFrequency:
    'How often it bets with a hand that cannot win at showdown. Bluffing too little is readable; too ' +
    'much is expensive.',
  positionSensitivity:
    'How much it cares about acting last. Acting last is a genuine edge, and ignoring it is one of the ' +
    'most common leaks.',
  threeBetTendency:
    'How much of the range it would have called an opening raise with it re-raises instead. It only ' +
    'applies to the hands it plays at all, so a tight profile still re-raises rarely however high ' +
    'this reads. Re-raising isolates and takes control, at the cost of a bigger pot with less ' +
    'information.',
  betSizingPreference:
    'How big it likes to bet. Bigger bets charge draws more but risk more to win the same pot.',
  sizingVariance:
    'Whether it uses one size for everything or changes it. One size is simple and readable; varying it ' +
    'hides information.',
  valueBluffBalance:
    'Whether its bets are mostly strong hands or mostly bluffs. Knowing which tells you whether to call ' +
    'or fold more.',
  pressureTendency:
    'How willing it is to make you decide for a lot of chips. Pressure creates mistakes, including its own.',
  stackDepthAdjustment:
    'How much it changes when stacks get short. Short stacks make implied odds vanish, and a profile that ' +
    'ignores that is beatable.',
  tournamentOrientation:
    'How much it values survival over chips. In a tournament, busting costs more than the chips say — but ' +
    'over-folding gives the edge away.',
  riskTolerance:
    'Whether it takes thin edges. Taking every small edge is correct for chips and brutal for the swings.',
  exploitativeAdaptation:
    'How much it targets what it has seen you do. Adapting wins more against a predictable opponent and ' +
    'can be turned against it.',
  foldToPressure:
    'How easily it gives up a made hand. Folding too little pays off every bluff; folding too much invites them.',
  barrelPersistence:
    'Whether it keeps betting on later streets after taking the lead. Following through wins more pots and ' +
    'costs more when called.',
};

/**
 * In the contract's key order, which both the radar's spokes and the numbered markers `01…16` follow,
 * so a chart and its legend cannot disagree.
 */
export function axesFor(traits: LegendTraits): readonly LegendTraitAxis[] {
  return LEGEND_TRAIT_KEYS.map((key) => ({
    key,
    label: TRAIT_LABELS[key],
    value: traits[key],
    description: TRAIT_DESCRIPTIONS[key],
  }));
}

/**
 * `modelBasis` for a profile informed by publicly discussed tendencies. On the server it belongs to the
 * profile, not the naming mode, so archetype mode sends it too; it names no one.
 */
const LOOSELY_INFORMED_BASIS =
  'Design parameters chosen to produce a recognisable style, loosely informed by tendencies widely ' +
  'discussed in public poker commentary. Not measured from anyone’s hand histories, and not a ' +
  'reproduction of any individual’s play.';

const ARCHETYPE_BASIS =
  'Design parameters chosen to produce a specific, contrasting teaching style. Not modelled on any ' +
  'individual.';

/** Builds a disclosure as `profileDisclosure()` does on the server, in archetype mode only (rule 1). */
function archetypeDisclosure(input: {
  readonly archetypeName: string;
  readonly tagline: string;
  readonly courseDerived?: boolean;
}): ProfileDisclosureDto {
  return {
    displayName: input.archetypeName,
    archetypeName: input.archetypeName,
    tagline: input.tagline,
    attributed: false,
    disclaimers:
      input.courseDerived === true
        ? [UNIVERSAL_DISCLAIMER, COURSE_PROFILE_DISCLAIMER]
        : [UNIVERSAL_DISCLAIMER],
    shortLabel: input.archetypeName,
  };
}

// The profiles

const VOCAL_AGGRESSOR_TRAITS: LegendTraits = {
  vpip: 0.32,
  pfrShareOfVpip: 0.72,
  aggressionFrequency: 0.66,
  bluffFrequency: 0.34,
  positionSensitivity: 0.52,
  threeBetTendency: 0.48,
  betSizingPreference: 0.42,
  sizingVariance: 0.35,
  valueBluffBalance: 0.62,
  pressureTendency: 0.6,
  stackDepthAdjustment: 0.55,
  tournamentOrientation: 0.78,
  riskTolerance: 0.4,
  exploitativeAdaptation: 0.62,
  foldToPressure: 0.3,
  barrelPersistence: 0.58,
};

const ADAPTIVE_EXPLOITER_TRAITS: LegendTraits = {
  vpip: 0.28,
  pfrShareOfVpip: 0.82,
  aggressionFrequency: 0.68,
  bluffFrequency: 0.42,
  positionSensitivity: 0.88,
  threeBetTendency: 0.66,
  betSizingPreference: 0.58,
  sizingVariance: 0.86,
  valueBluffBalance: 0.52,
  pressureTendency: 0.78,
  stackDepthAdjustment: 0.82,
  tournamentOrientation: 0.42,
  riskTolerance: 0.72,
  exploitativeAdaptation: 0.95,
  foldToPressure: 0.48,
  barrelPersistence: 0.76,
};

const PATIENT_TECHNICIAN_TRAITS: LegendTraits = {
  vpip: 0.25,
  pfrShareOfVpip: 0.86,
  aggressionFrequency: 0.64,
  bluffFrequency: 0.36,
  positionSensitivity: 0.92,
  threeBetTendency: 0.56,
  betSizingPreference: 0.5,
  sizingVariance: 0.62,
  valueBluffBalance: 0.6,
  pressureTendency: 0.66,
  stackDepthAdjustment: 0.78,
  tournamentOrientation: 0.84,
  riskTolerance: 0.46,
  exploitativeAdaptation: 0.64,
  foldToPressure: 0.62,
  barrelPersistence: 0.58,
};

const PRESSURE_EXPERT_TRAITS: LegendTraits = {
  vpip: 0.42,
  pfrShareOfVpip: 0.8,
  aggressionFrequency: 0.74,
  bluffFrequency: 0.46,
  positionSensitivity: 0.7,
  threeBetTendency: 0.7,
  betSizingPreference: 0.62,
  sizingVariance: 0.66,
  valueBluffBalance: 0.5,
  pressureTendency: 0.84,
  stackDepthAdjustment: 0.66,
  tournamentOrientation: 0.5,
  riskTolerance: 0.7,
  exploitativeAdaptation: 0.72,
  foldToPressure: 0.42,
  barrelPersistence: 0.82,
};

const VOLUME_GRINDER_TRAITS: LegendTraits = {
  vpip: 0.36,
  pfrShareOfVpip: 0.84,
  aggressionFrequency: 0.7,
  bluffFrequency: 0.48,
  positionSensitivity: 0.8,
  threeBetTendency: 0.78,
  betSizingPreference: 0.54,
  sizingVariance: 0.72,
  valueBluffBalance: 0.5,
  pressureTendency: 0.72,
  stackDepthAdjustment: 0.85,
  tournamentOrientation: 0.7,
  riskTolerance: 0.9,
  exploitativeAdaptation: 0.78,
  foldToPressure: 0.55,
  barrelPersistence: 0.7,
};

const DISCIPLINED_SPECIALIST_TRAITS: LegendTraits = {
  vpip: 0.15,
  pfrShareOfVpip: 0.9,
  aggressionFrequency: 0.52,
  bluffFrequency: 0.18,
  positionSensitivity: 0.8,
  threeBetTendency: 0.44,
  betSizingPreference: 0.4,
  sizingVariance: 0.74,
  valueBluffBalance: 0.84,
  pressureTendency: 0.38,
  stackDepthAdjustment: 0.72,
  tournamentOrientation: 0.48,
  riskTolerance: 0.2,
  exploitativeAdaptation: 0.5,
  foldToPressure: 0.76,
  barrelPersistence: 0.38,
};

const FUNDAMENTALS_COACH_TRAITS: LegendTraits = {
  vpip: 0.23,
  pfrShareOfVpip: 0.8,
  aggressionFrequency: 0.55,
  bluffFrequency: 0.28,
  positionSensitivity: 0.78,
  threeBetTendency: 0.45,
  betSizingPreference: 0.5,
  sizingVariance: 0.25,
  valueBluffBalance: 0.62,
  pressureTendency: 0.48,
  stackDepthAdjustment: 0.7,
  tournamentOrientation: 0.5,
  riskTolerance: 0.35,
  exploitativeAdaptation: 0.3,
  foldToPressure: 0.62,
  barrelPersistence: 0.45,
};

const OLD_SCHOOL_PRESSURE_TRAITS: LegendTraits = {
  vpip: 0.38,
  pfrShareOfVpip: 0.78,
  aggressionFrequency: 0.72,
  bluffFrequency: 0.4,
  positionSensitivity: 0.6,
  threeBetTendency: 0.55,
  betSizingPreference: 0.68,
  sizingVariance: 0.3,
  valueBluffBalance: 0.55,
  pressureTendency: 0.8,
  stackDepthAdjustment: 0.45,
  tournamentOrientation: 0.45,
  riskTolerance: 0.68,
  exploitativeAdaptation: 0.5,
  foldToPressure: 0.38,
  barrelPersistence: 0.7,
};

const MIXED_GAME_GENERALIST_TRAITS: LegendTraits = {
  vpip: 0.34,
  pfrShareOfVpip: 0.7,
  aggressionFrequency: 0.62,
  bluffFrequency: 0.44,
  positionSensitivity: 0.76,
  threeBetTendency: 0.58,
  betSizingPreference: 0.5,
  sizingVariance: 0.78,
  valueBluffBalance: 0.5,
  pressureTendency: 0.66,
  stackDepthAdjustment: 0.9,
  tournamentOrientation: 0.62,
  riskTolerance: 0.62,
  exploitativeAdaptation: 0.7,
  foldToPressure: 0.5,
  barrelPersistence: 0.62,
};

const FOUNDATIONAL_READER_TRAITS: LegendTraits = {
  vpip: 0.3,
  pfrShareOfVpip: 0.62,
  aggressionFrequency: 0.56,
  bluffFrequency: 0.36,
  positionSensitivity: 0.45,
  threeBetTendency: 0.4,
  betSizingPreference: 0.55,
  sizingVariance: 0.28,
  valueBluffBalance: 0.58,
  pressureTendency: 0.6,
  stackDepthAdjustment: 0.35,
  tournamentOrientation: 0.4,
  riskTolerance: 0.55,
  exploitativeAdaptation: 0.8,
  foldToPressure: 0.35,
  barrelPersistence: 0.55,
};

const RANGE_NARRATOR_TRAITS: LegendTraits = {
  vpip: 0.4,
  pfrShareOfVpip: 0.66,
  aggressionFrequency: 0.6,
  bluffFrequency: 0.38,
  positionSensitivity: 0.82,
  threeBetTendency: 0.5,
  betSizingPreference: 0.4,
  sizingVariance: 0.6,
  valueBluffBalance: 0.56,
  pressureTendency: 0.54,
  stackDepthAdjustment: 0.7,
  tournamentOrientation: 0.68,
  riskTolerance: 0.5,
  exploitativeAdaptation: 0.88,
  foldToPressure: 0.6,
  barrelPersistence: 0.52,
};

const CALLING_STATION_TRAITS: LegendTraits = {
  vpip: 0.52,
  pfrShareOfVpip: 0.14,
  aggressionFrequency: 0.16,
  bluffFrequency: 0.08,
  positionSensitivity: 0.12,
  threeBetTendency: 0.08,
  betSizingPreference: 0.35,
  sizingVariance: 0.15,
  valueBluffBalance: 0.85,
  pressureTendency: 0.15,
  stackDepthAdjustment: 0.15,
  tournamentOrientation: 0.3,
  riskTolerance: 0.35,
  exploitativeAdaptation: 0.1,
  foldToPressure: 0.14,
  barrelPersistence: 0.2,
};

/**
 * All twelve profiles the server ships, in `PROFILE_LIST` order: the screens fall back to this whenever
 * the profile service is unreachable, so a partial roster would be a different product.
 * `apps/api/test/legend-fixture-figures.test.ts` asserts the same ids in the same order.
 */
export const LEGEND_PROFILE_FIXTURES: readonly LegendProfileCardDto[] = [
  {
    id: 'vocal-aggressor',
    disclosure: archetypeDisclosure({
      archetypeName: 'High-Variance Tournament Aggressor',
      tagline: 'Plays a lot of hands and applies constant pressure.',
    }),
    traits: VOCAL_AGGRESSOR_TRAITS,
    axes: axesFor(VOCAL_AGGRESSOR_TRAITS),
    learnFrom: [
      'How much value there is in reading an opponent and playing against *them* rather than playing a fixed strategy.',
      'What it costs to be reluctant to fold a made hand: this model pays off value bets that a more disciplined style would escape.',
      'Why a tournament style can rationally decline thin edges that a cash-game style would take — survival has value once a prize structure exists.',
    ],
    styleNotes: [
      'Enters a lot of pots and takes the betting lead in most of them.',
      'Rarely folds a hand it has already invested in, so bluffing it is expensive.',
      'Sizes bets modestly and fairly consistently, which makes it more readable than its aggression suggests.',
    ],
    counterStrategy: [
      'Value-bet thinly and often. A style that will not fold pays for it.',
      'Bluff less than you would against a disciplined opponent — this model calls.',
      'Do not try to out-aggress it early in a hand; let it commit chips and then charge it.',
    ],
    modelBasis: LOOSELY_INFORMED_BASIS,
    signatureTraits: ['aggressionFrequency', 'foldToPressure', 'tournamentOrientation'],
    bestFor: 'six-max',
  },
  {
    id: 'adaptive-exploiter',
    disclosure: archetypeDisclosure({
      archetypeName: 'Adaptive Exploitative Pro',
      tagline: 'Reads what you do and attacks it. Changes gears without warning.',
    }),
    traits: ADAPTIVE_EXPLOITER_TRAITS,
    axes: axesFor(ADAPTIVE_EXPLOITER_TRAITS),
    learnFrom: [
      'What adaptation actually looks like: the same hand played three different ways depending on what you did in the previous ten.',
      'How varying bet sizes removes information. Against a single-size opponent you can read strength from the size; against this one you cannot.',
      'How much position is worth to someone who uses it fully — compare its decisions from the button and from the blinds with identical cards.',
    ],
    styleNotes: [
      'Sizing changes with board texture and with what you have shown, so bet size tells you little.',
      'Applies pressure on later streets, not just the flop.',
      'Adjusts noticeably once it has seen you fold too often or call too often.',
    ],
    counterStrategy: [
      'Vary your own play. Any consistent habit is what this model is built to punish.',
      'Do not read strength from bet size; read it from the whole line and the board.',
      'Reduce the number of hands you play out of position against it — that is where it makes its money.',
    ],
    modelBasis: LOOSELY_INFORMED_BASIS,
    signatureTraits: ['exploitativeAdaptation', 'sizingVariance', 'positionSensitivity'],
    bestFor: 'both',
  },
  {
    id: 'patient-technician',
    disclosure: archetypeDisclosure({
      archetypeName: 'Patient Positional Technician',
      tagline: 'Waits, then applies pressure precisely where position gives it an edge.',
    }),
    traits: PATIENT_TECHNICIAN_TRAITS,
    axes: axesFor(PATIENT_TECHNICIAN_TRAITS),
    learnFrom: [
      'That patience is an active strategy, not passivity. This model folds a great deal and then commits decisively.',
      'How position and stack depth together decide whether a marginal hand is playable at all.',
      'Why folding a made hand can be correct: this model gives up hands that a stubborn style would lose a stack with.',
    ],
    styleNotes: [
      'Plays few hands, and almost always raises rather than calls when it does.',
      'Very reluctant to enter pots out of position.',
      'Will fold to sustained aggression when the situation says its hand is beaten.',
    ],
    counterStrategy: [
      'Attack its blinds — it is folding a lot, and that is exploitable.',
      'When it commits chips voluntarily, believe it. Its range is narrow.',
      'Apply pressure on later streets; this model folds more than a stubborn one.',
    ],
    modelBasis: LOOSELY_INFORMED_BASIS,
    signatureTraits: ['positionSensitivity', 'vpip', 'foldToPressure'],
    bestFor: 'both',
  },
  {
    id: 'reading-pressure-specialist',
    disclosure: archetypeDisclosure({
      archetypeName: 'Heads-Up Pressure Expert',
      tagline: 'Relentless in short-handed pots, and hard to put on a hand.',
    }),
    traits: PRESSURE_EXPERT_TRAITS,
    axes: axesFor(PRESSURE_EXPERT_TRAITS),
    learnFrom: [
      'Why heads-up and short-handed play requires a far wider range than a full table — folding too much is the losing strategy.',
      'What sustained pressure across three streets does to your decisions, and how to keep making them on the merits.',
      'How a roughly balanced value-to-bluff mix stops you being able to simply call more or fold more against it.',
    ],
    styleNotes: [
      'Plays a wide range and re-raises frequently.',
      'Keeps betting on the turn and river after taking the lead on the flop.',
      'Uses large bets to force a hard decision.',
    ],
    counterStrategy: [
      'Widen your continuing range. Folding to a wide aggressor is how you lose slowly.',
      'Pick a street to make your stand and hold it, rather than folding a street late every time.',
      'Use its persistence: check-raising a barrel is far more effective against a model that keeps firing.',
    ],
    modelBasis: LOOSELY_INFORMED_BASIS,
    signatureTraits: ['pressureTendency', 'barrelPersistence', 'vpip'],
    bestFor: 'heads-up',
  },
  {
    id: 'old-school-pressure',
    disclosure: archetypeDisclosure({
      archetypeName: 'Classic Aggressive Fundamentalist',
      tagline: 'Plays a wide, connected range and bets it hard. Simple, and heavy.',
    }),
    traits: OLD_SCHOOL_PRESSURE_TRAITS,
    axes: axesFor(OLD_SCHOOL_PRESSURE_TRAITS),
    learnFrom: [
      'That a simple strategy played forcefully beats a complicated one played timidly.',
      'How hands that can make straights and flushes gain value when stacks are deep and the betting is heavy.',
      'What a single consistent large bet size gives away — and how you can use that against it.',
    ],
    styleNotes: [
      'Wide range, mostly raised rather than called.',
      'Large bets, and almost always the same fraction of the pot.',
      'Does not adjust much to what you are doing.',
    ],
    counterStrategy: [
      'Its uniform sizing is the leak. The same size with strong and weak hands means the size tells you nothing — but its *frequency* does.',
      'Play hands that flop well against a wide range rather than high-card hands that make one pair.',
      'It folds rarely, so value-bet more and bluff less.',
    ],
    modelBasis: LOOSELY_INFORMED_BASIS,
    signatureTraits: ['betSizingPreference', 'sizingVariance', 'aggressionFrequency'],
    bestFor: 'six-max',
  },
  {
    id: 'mixed-game-generalist',
    disclosure: archetypeDisclosure({
      archetypeName: 'Mixed-Game Structural Generalist',
      tagline: 'Thinks in terms of structure and stack depth rather than fixed ranges.',
    }),
    traits: MIXED_GAME_GENERALIST_TRAITS,
    axes: axesFor(MIXED_GAME_GENERALIST_TRAITS),
    learnFrom: [
      'How completely stack depth changes a hand. Watch this model play the same holding differently at 12, 40 and 120 big blinds.',
      'Why stack-to-pot ratio decides *when* the commitment decision happens, which is more useful than knowing whether a hand is "good".',
      'How a player who thinks structurally rather than in memorised ranges handles unfamiliar situations.',
    ],
    styleNotes: [
      'Its behaviour changes sharply as stacks shorten — more so than any other profile here.',
      'Varies bet size a lot, often to set up the next street rather than for this one.',
      'Comfortable in awkward, unfamiliar spots.',
    ],
    counterStrategy: [
      'Track the effective stack, not your own. Its decisions are driven by that number.',
      'At deep stacks it plays more carefully; at short stacks it commits fast. Adjust in the same direction it does.',
      'Watch for sizes that only make sense as preparation for a later street.',
    ],
    modelBasis: LOOSELY_INFORMED_BASIS,
    signatureTraits: ['stackDepthAdjustment', 'sizingVariance', 'positionSensitivity'],
    bestFor: 'both',
  },
  {
    id: 'volume-grinder',
    disclosure: archetypeDisclosure({
      archetypeName: 'High-Volume Analytical Grinder',
      tagline: 'Takes every small edge and accepts the swings that come with it.',
    }),
    traits: VOLUME_GRINDER_TRAITS,
    axes: axesFor(VOLUME_GRINDER_TRAITS),
    learnFrom: [
      'What a high risk tolerance actually means: this model takes edges of a fraction of a big blind, and the swings are large.',
      'Why variance is the price of an edge rather than evidence against one. Compare its results over 200 hands with its results over 5,000.',
      'How often re-raising preflop is available, and how much pressure that puts on someone who only raises with strong hands.',
    ],
    styleNotes: [
      'Re-raises a larger share of the openings it plays back at than any other profile here — ' +
        'which is not the same as making the most 3-bets, since looser profiles get more openings ' +
        'to answer.',
      'Takes marginal all-in spots that other profiles decline.',
      'Its short-run results swing hard in both directions.',
    ],
    counterStrategy: [
      'Do not interpret its willingness to gamble as weakness — the thin edges it takes are usually real.',
      'Tighten your opening range slightly, since it will re-raise you often.',
      'When it takes a marginal spot against you, work out the price rather than reacting to the aggression.',
    ],
    modelBasis: LOOSELY_INFORMED_BASIS,
    signatureTraits: ['riskTolerance', 'threeBetTendency', 'stackDepthAdjustment'],
    bestFor: 'six-max',
  },
  {
    id: 'disciplined-specialist',
    disclosure: archetypeDisclosure({
      archetypeName: 'Disciplined Mixed-Format Specialist',
      tagline: 'Extremely selective, extremely precise. Gives away almost nothing.',
    }),
    traits: DISCIPLINED_SPECIALIST_TRAITS,
    axes: axesFor(DISCIPLINED_SPECIALIST_TRAITS),
    learnFrom: [
      'What genuine selectivity costs and buys. This model folds far more than feels comfortable and is very hard to trap.',
      'Why a value-heavy betting range means you should fold more against it — and how to tell that from watching, not from being told.',
      'How a low risk tolerance shows up: it passes up edges that the grinder profile takes, and its results swing much less.',
    ],
    styleNotes: [
      'Plays the fewest hands of any profile here, and raises almost all of them.',
      'Bets are mostly for value, so a big bet usually means a big hand.',
      'Folds correctly to pressure rather than defending out of stubbornness.',
    ],
    counterStrategy: [
      'Steal from it relentlessly. A profile this tight is folding a lot of blinds.',
      'Believe its value bets — the balance is deliberately value-heavy.',
      'Bluff it more than you would bluff a calling station, but pick spots where its range is genuinely weak.',
    ],
    modelBasis: LOOSELY_INFORMED_BASIS,
    signatureTraits: ['vpip', 'valueBluffBalance', 'riskTolerance'],
    bestFor: 'both',
  },
  {
    id: 'foundational-reader',
    disclosure: archetypeDisclosure({
      archetypeName: 'Foundational Read-Based Player',
      tagline: 'Plays the opponent more than the cards. Straightforward, and stubborn.',
    }),
    traits: FOUNDATIONAL_READER_TRAITS,
    axes: axesFor(FOUNDATIONAL_READER_TRAITS),
    learnFrom: [
      'How far you can get on reads alone — and where that stops being enough against someone who varies their play.',
      'What low position-sensitivity costs. This model plays similar hands from every seat, and you can exploit that directly.',
      'Why a strategy built before modern range theory still wins pots: pressure and observation are timeless, precision is the addition.',
    ],
    styleNotes: [
      'Adapts strongly to what it has seen you do, but pays little attention to its own position.',
      'Uses one bet size for almost everything.',
      'Slow to fold a hand it likes.',
    ],
    counterStrategy: [
      'Attack it from position. It does not adjust for being out of position, and that is a persistent edge.',
      'Change your patterns — it is reading you, so give it the wrong read and then use it.',
      'Value-bet more than usual; it does not fold easily.',
    ],
    modelBasis: LOOSELY_INFORMED_BASIS,
    signatureTraits: ['exploitativeAdaptation', 'positionSensitivity', 'sizingVariance'],
    bestFor: 'six-max',
  },
  {
    id: 'range-narrator',
    disclosure: archetypeDisclosure({
      archetypeName: 'Range-Reading Communicator',
      tagline: 'Plays a wide range and narrows yours street by street.',
    }),
    traits: RANGE_NARRATOR_TRAITS,
    axes: axesFor(RANGE_NARRATOR_TRAITS),
    learnFrom: [
      'How to narrow an opponent’s range across streets. This is the profile whose replay commentary is most worth reading line by line.',
      'Why playing many hands can work when combined with genuine positional discipline and a willingness to fold later.',
      'How small bet sizes keep a pot controlled while still gathering information.',
    ],
    styleNotes: [
      'Enters many pots, but folds them readily when later streets go badly.',
      'Prefers smaller bets that keep the pot manageable.',
      'Its decisions visibly reflect what your earlier actions ruled out.',
    ],
    counterStrategy: [
      'Be aware that your line, not just your last action, is what it is reading. Consistency across streets is what it uses.',
      'Its small sizing means calling is cheap — take the price when your hand can improve.',
      'It folds later streets more than most, so a well-timed second or third barrel works.',
    ],
    modelBasis: LOOSELY_INFORMED_BASIS,
    signatureTraits: ['exploitativeAdaptation', 'vpip', 'betSizingPreference'],
    bestFor: 'both',
  },
  {
    id: 'fundamentals-coach',
    disclosure: archetypeDisclosure({
      archetypeName: 'Fundamentals-First Study Model',
      tagline: 'Plays textbook, explains itself clearly, and never takes a thin gamble.',
      courseDerived: true,
    }),
    traits: FUNDAMENTALS_COACH_TRAITS,
    axes: axesFor(FUNDAMENTALS_COACH_TRAITS),
    learnFrom: [
      'What a disciplined, fundamentals-first strategy looks like when played without deviation — the baseline every other style is a departure from.',
      'How position, pot odds and stack depth alone, applied consistently, produce a solid strategy that leans on reads barely at all.',
      'Why a consistent, readable strategy is a reasonable place to start: it is exploitable, but it is also correct often enough to learn from.',
    ],
    styleNotes: [
      'Tight, position-aware, and highly consistent — the easiest profile here to predict.',
      'One bet size for almost everything, chosen by pot fraction rather than by hand.',
      'Barely adapts to you: 0.30 on that axis, and nothing at all at the Educational setting.',
    ],
    counterStrategy: [
      'Its consistency is the weakness. Once you know its opening range you know its continuing range.',
      'Steal position and blinds; it will fold correctly and often.',
      'Do not expect it to bluff much — when it bets big on the river, fold your marginal hands.',
    ],
    modelBasis:
      'Design parameters representing general, widely taught fundamentals — position, pot odds, stack ' +
      'depth, disciplined ranges. It does not reproduce or summarise any particular course, book or ' +
      'proprietary material.',
    signatureTraits: ['sizingVariance', 'exploitativeAdaptation', 'positionSensitivity'],
    bestFor: 'both',
  },
  {
    id: 'calling-station',
    disclosure: archetypeDisclosure({
      archetypeName: 'Passive Calling Station',
      tagline: 'Calls far too much and almost never raises. Beatable, and instructive.',
    }),
    traits: CALLING_STATION_TRAITS,
    axes: axesFor(CALLING_STATION_TRAITS),
    learnFrom: [
      'That the adjustment against a wide, passive caller is to value-bet thinner than usual, because far more of what calls you is worse.',
      'How to recognise a passive opponent from their actions within a handful of hands.',
      'Why fold equity is worth naming as a separate concept: it is the half of a bluff that has nothing to do with your cards, and it is worth measuring rather than assuming. This profile calls more than any other here, and it still folds its weakest hands to a bet about as often as the rest of the field does.',
    ],
    styleNotes: [
      'Calls with almost anything and rarely raises.',
      'Plays the same way from every position.',
      'When it does bet big, its range is genuinely strong — it is not bluffing.',
    ],
    counterStrategy: [
      'Bet your good hands, every street, and size up. It will pay.',
      'Bluff less, and stop bluffing into the hands it will not fold. Its calling range is wide enough that a bluff runs into a caller far more often than the board suggests.',
      'Believe its rare aggression.',
    ],
    modelBasis: ARCHETYPE_BASIS,
    signatureTraits: ['aggressionFrequency', 'foldToPressure', 'pfrShareOfVpip'],
    bestFor: 'both',
  },
];

/**
 * The three difficulty settings. `educational` is more legible, not worse, which is why
 * `coachAvailable` is part of the wire type.
 */
export const LEGEND_DIFFICULTY_FIXTURES: readonly LegendDifficultyDto[] = [
  {
    id: 'educational',
    label: 'Educational',
    description:
      'The style is muted and consistent, so you can see its shape. Bet sizes are uniform, it does not ' +
      'adapt to you, and the Coach stays available while you play.',
    coachAvailable: true,
  },
  {
    id: 'realistic',
    label: 'Realistic',
    description:
      'The style is expressed as designed, with the sizing variation and inconsistency a real opponent ' +
      'shows. It adapts a little to what you have been doing.',
    coachAvailable: true,
  },
  {
    id: 'expert',
    label: 'Expert',
    description:
      'The style is fully expressed, adapts hard to what it has seen you do, and varies its sizing enough ' +
      'to be genuinely difficult to read. The Coach is available afterwards in review, not during the hand.',
    coachAvailable: false,
  },
];

export const LEGEND_PROFILES_FIXTURE: LegendProfilesResponse = {
  // The server's default. The mode is a deployer's decision (`PRL_LEGEND_NAMING`) and an offline render
  // path must not make it; `apps/api/test/legends-naming-fallback.test.ts` asserts this.
  namingMode: 'archetype',
  profiles: LEGEND_PROFILE_FIXTURES,
  difficulties: LEGEND_DIFFICULTY_FIXTURES,
  universalDisclaimer: UNIVERSAL_DISCLAIMER,
};

export function profileFixtureById(profileId: string): LegendProfileCardDto | null {
  return LEGEND_PROFILE_FIXTURES.find((profile) => profile.id === profileId) ?? null;
}

// Contrasts, derived from the trait vectors

/** How many other profiles a contrast section shows, and how many axes each lists, as the API sends. */
const CONTRAST_PROFILES = 3;
const CONTRAST_AXES = 3;

/** Mean absolute difference across all sixteen axes: how far apart two styles actually are. */
function traitDistance(left: LegendTraits, right: LegendTraits): number {
  let total = 0;
  for (const key of LEGEND_TRAIT_KEYS) total += Math.abs(left[key] - right[key]);
  return total / LEGEND_TRAIT_KEYS.length;
}

/**
 * The axes where this profile differs most from the others, derived so it cannot go stale against the
 * trait vectors and says what the server's `biggestTraitDifferences` would. `delta` keeps its sign:
 * the direction a style leans is the whole content of the comparison.
 */
export function contrastsFor(profileId: string): LearnFromProfileResponse['contrasts'] {
  const subject = profileFixtureById(profileId);
  if (subject === null) return [];
  return LEGEND_PROFILE_FIXTURES.filter((other) => other.id !== profileId)
    .map((other) => ({ other, distance: traitDistance(subject.traits, other.traits) }))
    .sort((left, right) => right.distance - left.distance || left.other.id.localeCompare(right.other.id))
    .slice(0, CONTRAST_PROFILES)
    .map(({ other }) => ({
      otherProfileId: other.id,
      otherDisplayName: other.disclosure.displayName,
      differences: LEGEND_TRAIT_KEYS.map((key) => ({
        key,
        label: TRAIT_LABELS[key],
        delta: subject.traits[key] - other.traits[key],
      }))
        // A stable sort, so tied axes keep the trait order, as the server's `biggestTraitDifferences` does.
        .sort((left, right) => Math.abs(right.delta) - Math.abs(left.delta))
        .slice(0, CONTRAST_AXES),
    }));
}

/** The "what can I learn from this style" payload, assembled from the card plus the contrasts. */
export function learnFromFixture(profileId: string): LearnFromProfileResponse | null {
  const profile = profileFixtureById(profileId);
  if (profile === null) return null;
  return {
    profileId: profile.id,
    disclosure: profile.disclosure,
    learnFrom: profile.learnFrom,
    counterStrategy: profile.counterStrategy,
    // `observed` means hands the reader played, and an offline fixture has observed nothing. A
    // simulation's stats are served live by `GET /legends/profiles/:id/stats`, labelled as such.
    observed: null,
    observedBasis: null,
    contrasts: contrastsFor(profile.id),
  };
}

/**
 * Pot odds, derived from the pot and the price. `oddsRatio` is `null` when there is nothing to call,
 * not `Infinity`, because `JSON.stringify(Infinity)` is `null` and the wire cannot carry it. Nothing is
 * rounded here: the components format.
 */
function potOdds(input: {
  readonly pot: number;
  readonly toCall: number;
  readonly heroEquity: number;
  readonly explanation: string;
}): PotOddsSummary {
  const breakEvenEquity = input.toCall === 0 ? 0 : input.toCall / (input.pot + input.toCall);
  return {
    pot: input.pot,
    toCall: input.toCall,
    breakEvenEquity,
    oddsRatio: input.toCall === 0 ? null : input.pot / input.toCall,
    equitySurplus: input.heroEquity - breakEvenEquity,
    explanation: input.explanation,
  };
}

/**
 * Facing a pot-sized bet, a caller needs a third of the final pot: `P / (2P + P)`. Written as the
 * division so the figure on screen is the arithmetic.
 */
const POT_ODDS_OF_POT_SIZED_BET = 1 / 3;

const FOLD_CANDIDATE: ActionCandidate = {
  action: 'fold',
  cost: 0,
  ev: 0,
  derivation: 'Folding is the zero point every other expected value here is measured against.',
};

// Expected values

/**
 * `evOfCall` and `evOfRaise` are the functions `buildCoachReport` uses, so these candidates
 * are the API's own arithmetic. The conventions, from `@prl/poker-math/ev`:
 *
 *     EV(call)  = e x (pot + toCall) - toCall
 *     EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ]
 *
 * `pot` is what is in the middle BEFORE the action, including the bet being called: what a fold wins.
 * `r` is the raise ON TOP of the call, so the raiser risks `c + r`.
 * `apps/api/test/legend-fixture-figures.test.ts` recomputes every candidate from the figures stated here.
 */

/** One decimal place, the resolution every EV in this file is quoted at. */
function units(value: number): string {
  return value.toFixed(1);
}

/** A signed figure, because "+8.2" and "-8.2" are opposite claims. */
function signedUnits(value: number): string {
  return `${value >= 0 ? '+' : '-'}${Math.abs(value).toFixed(1)}`;
}

/** `EV(call) = e x (pot + toCall) - toCall`, from the shared model. */
function callEv(pot: number, toCall: number, equity: number): number {
  return evOfCall({ pot, toCall, equity }).ev;
}

/**
 * `EV(raise)`, keyed on the candidate's `cost` rather than its `to`. `to` is the street total once the
 * action lands and `cost` is what leaves the stack now; they differ by what was already in. From the
 * small blind (10 in, facing 20) a raise to 60 costs 50, 40 of it on top of the call, and
 * `raiseBy = to - toCall` would report 30.5 instead of 28.7.
 */
function raiseEv(input: {
  readonly pot: number;
  readonly toCall: number;
  /** Chips this action moves from the stack now, which is `to` minus anything already committed. */
  readonly cost: number;
  readonly foldProbability: number;
  readonly equity: number;
}): number {
  return evOfRaise({
    pot: input.pot,
    toCall: input.toCall,
    raiseBy: input.cost - input.toCall,
    foldProbability: input.foldProbability,
    equityWhenCalled: input.equity,
  }).ev;
}

/**
 * How often they must fold for a raise to break even, as a percentage: `f x pot + (1 - f) x S = 0`
 * for the called branch `S`, so `f* = -S / (pot - S)`.
 */
function breakEvenFoldPercent(input: {
  readonly pot: number;
  readonly toCall: number;
  /** Chips the raise moves now, as on the candidate. See `raiseEv` for why this is not `to`. */
  readonly cost: number;
  readonly equity: number;
}): number {
  const raiseBy = input.cost - input.toCall;
  const called = input.equity * (input.pot + input.toCall + 2 * raiseBy) - (input.toCall + raiseBy);
  if (called >= 0) return 0;
  return (-called / (input.pot - called)) * 100;
}

// The hand comparison

// Regenerated from the learner’s cards and the actions in scripts/legends-demo-hand.mjs.
export const HAND_COMPARISON_FIXTURE: HandComparison = {
  handId: 'hand_9f4c2ab7',
  handNumber: 12,
  holeCards: ['Ah', 'Kh'],
  board: ['Kd', '7h', '2h', 'Ts', '3d'],
  decisions: [
    {
      sequence: 1,
      street: 'preflop',
      potBefore: 30,
      toCall: 10,
      userAction: {
        action: 'raise',
        to: 60,
      },
      modelAction: null,
      modelReasoning: null,
      analysis: {
        street: 'preflop',
        potTotal: 30,
        toCall: 10,
        outs: null,
        equity: {
          heroEquity: 0.6664375,
          method: 'monte-carlo',
          trials: 8000,
          confidenceHalfWidthPoints: 1.0092247310123241,
          ruleOfThumb: null,
          perPlayer: [
            {
              label: 'you',
              equity: 0.6664375,
              win: 0.646,
              tie: 0.040875,
            },
            {
              label: 'opponent 1',
              equity: 0.3335625,
              win: 0.313125,
              tie: 0.040875,
            },
          ],
        },
        potOdds: {
          pot: 30,
          toCall: 10,
          breakEvenEquity: 0.25,
          oddsRatio: 3,
          equitySurplus: 0.4164375,
          summary:
            'Calling costs 10 to win the 30 in the pot, so you need a 25.0% share to break even. Yours is 66.6%, 41.6 points more.',
          explanation:
            'You risk 10 to win the 30 already in the middle, a price of 3 to 1. Calling breaks even at 10 / (30 + 10) = 25.0% equity: with less than that, calling loses units over many repetitions of this spot; with more, it gains them. The 30 is what is in the middle before your own 10 goes in — counting the call inside the pot understates the equity a call needs. You clear that with 66.6% equity, a 41.6 point surplus.',
        },
        candidates: [
          {
            action: 'fold',
            cost: 0,
            ev: 0,
            derivation:
              'EV(fold) = 0 chips. Folding is the baseline every other action is measured against: it costs nothing further and risks nothing further. Everything already in the pot is spent either way, so folding is the zero point every other action is measured against.',
          },
          {
            action: 'call',
            to: 20,
            cost: 10,
            ev: 16.6575,
            derivation: 'EV(call) = equity x (pot + call) - call = 0.6664 x (30 + 10) - 10 = 16.66 chips.',
            potShareIfCalled: 0.6664375,
          },
          {
            action: 'raise',
            to: 40,
            cost: 30,
            ev: 25.65475,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.35 x 30 + 0.65 x [ 0.6664 x (30 + 10 + 2 x 20) - 30 ] = 10.5 + 15.15 = 25.65 chips. Risks 30 to win 30. Raising by 20 is the smallest raise the rules allow here: 50% of the 40 that would be in the middle once you call. A caller needs 25% equity to break even on the extra 20, and has to continue with 50% of their range for a raise of this size not to print automatically.',
            foldEquityAssumed: 0.35,
            potShareIfCalled: 0.6664375,
          },
          {
            action: 'raise',
            to: 47,
            cost: 37,
            ev: 27.16933125,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.35 x 30 + 0.65 x [ 0.6664 x (30 + 10 + 2 x 27) - 37 ] = 10.5 + 16.67 = 27.17 chips. Risks 37 to win 30. Raising by 27 is the ⅔-pot size: 67.5% of the 40 that would be in the middle once you call. A caller needs 28.7% equity to break even on the extra 27, and has to continue with 44.8% of their range for a raise of this size not to print automatically.',
            foldEquityAssumed: 0.35,
            potShareIfCalled: 0.6664375,
          },
          {
            action: 'raise',
            to: 60,
            cost: 50,
            ev: 29.982125,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.35 x 30 + 0.65 x [ 0.6664 x (30 + 10 + 2 x 40) - 50 ] = 10.5 + 19.48 = 29.98 chips. Risks 50 to win 30. Raising by 40 is the pot-sized size: 100% of the 40 that would be in the middle once you call. A caller needs 33.3% equity to break even on the extra 40, and has to continue with 37.5% of their range for a raise of this size not to print automatically.',
            foldEquityAssumed: 0.35,
            potShareIfCalled: 0.6664375,
          },
          {
            action: 'raise',
            to: 400,
            cost: 390,
            ev: 103.54749999999999,
            derivation:
              'EV(raise) = f x pot + (1 - f) x [ e x (pot + c + 2r) - (c + r) ] = 0.35 x 30 + 0.65 x [ 0.6664 x (30 + 10 + 2 x 380) - 390 ] = 10.5 + 93.05 = 103.55 chips. Risks 390 to win 30. Raising by 380 puts your whole remaining stack in. A caller needs 47.5% equity to break even on the extra 380, and has to continue with 7.1% of their range for a raise of this size not to print automatically.',
            foldEquityAssumed: 0.35,
            potShareIfCalled: 0.6664375,
            allIn: true,
          },
        ],
        suggestion: {
          action: 'raise',
          sizeRange: {
            min: 40,
            max: 60,
          },
          confidence: 'moderate',
          reason:
            'Raise has the highest expected value against the stated range, by 13.3 units over calling. Raising to 400 shows a higher figure only because every figure here assumes the whole range calls any size, so past a pot-sized raise each extra unit reads as profit. A real opponent folds more of the hands you beat as the size grows, so the reading goes no higher than a pot-sized raise, or all in when that is at most twice the pot.',
          whatWouldChangeIt: [
            'This assumes the line wins uncontested 35% of the time. An opponent who folds less often makes it worse.',
            'Being raised is not modelled here, so treat the figure as optimistic.',
            'The equity figure is sampled, ±1.01 points at 95% confidence. A close decision could sit either side of that.',
            'The gap to calling is only 13.3 units, well under a big blind — this is close to indifferent.',
          ],
        },
        stackContext: {
          effectiveStack: 390,
          spr: 13,
          potOddsOfferedByPotSizedBet: 0.3333333333333333,
          explanation:
            'Chips already bet this street are still in play: the deepest opponent has 380 behind and 10 more than you in front of them, so 390 can still come against you. Yours is the shorter stack: you have 390 and the deepest opponent has 390, so at most 390 can change hands. You can neither win nor lose more than you brought to the hand. SPR = effective stack / pot = 390 / 30 = 13. There are 13 pots behind, which is the "high" band. Several streets of betting fit before the stacks are in, so this decision mostly sets up the next one rather than settling the hand. SPR describes the shape of the decision, not the answer to it: your hand, their range and position all still apply.',
        },
        assumptions: [
          'The hand is played to the river with no further betting — this is raw equity, not the value of the spot.',
          'You hold exactly AhKh.',
          'Opponent 1 holds any of 380 combinations from "the top 35% of hands, as ordered by the measured strength table", each equally likely.',
          'Every hand in a range is weighted equally. Real opponents do not play every hand in a range the same way, so treat this as the range assumption, not a prediction.',
          'Estimated by sampling 8,000 random run-outs, not by exhaustive enumeration.',
          'No community cards are known yet, so five more cards are still to come.',
          'Bet and raise figures assume the line wins uncontested 35% of the time. That is an assumption, not something measured: the Scenario Lab lets you change it and watch these figures move.',
          'The ½-pot raise to 40 risks 30 to win 30. It is already break-even or better purely on the equity you have when called — it does not need to win uncontested at all.',
          'Expected values are measured against folding, which is treated as zero. Chips already in the pot are spent either way.',
        ],
        uncertainty: {
          method: 'monte-carlo',
          summary:
            'Estimated by sampling 8,000 run-outs. The 95% confidence interval is ±1.01 percentage points.',
          confidenceInterval: {
            level: 0.95,
            halfWidthPoints: 1.0092247310123241,
          },
          limitations: [
            'This is raw equity: the hand is treated as running to the river with no further betting. Real hands have more streets and more decisions.',
            'Every hand in the opponent range is weighted equally. Real opponents do not play every hand in a range the same way.',
            'Equity was estimated from 8,000 sampled run-outs, not enumerated exhaustively.',
            'No implied odds, reverse implied odds or future-street play are modelled.',
          ],
        },
        teachingNotes: [
          'The pot is laying you 3.0 to 1, so you need 25.0% to break even on a call. That number depends only on the price — not on your cards.',
          'At an SPR of 13.0 there is a lot of money left behind, so hands that can keep improving are worth more than their current strength suggests.',
        ],
      },
      alternatives: [
        {
          action: 'fold',
          to: null,
          ev: 0,
          note: 'Folding: +0.0 units. 30.0 units behind the action taken, on the same assumptions. Folding is the zero point every other figure here is measured against.',
        },
        {
          action: 'call',
          to: 20,
          ev: 16.6575,
          note: 'Calling: +16.7 units. 13.3 units behind the action taken, on the same assumptions.',
        },
        {
          action: 'raise',
          to: 40,
          ev: 25.65475,
          note: 'Raising to 40: +25.7 units. 4.3 units behind the action taken, on the same assumptions.',
        },
        {
          action: 'raise',
          to: 47,
          ev: 27.16933125,
          note: 'Raising to 47: +27.2 units. 2.8 units behind the action taken, on the same assumptions.',
        },
        {
          action: 'raise',
          to: 400,
          ev: 103.54749999999999,
          note: 'Raising to 400: +103.5 units. 73.6 units ahead of the action taken, on the same assumptions.',
        },
      ],
      userDecisionQuality: {
        bestAvailableEv: 29.982125,
        chosenEv: 29.982125,
        evGivenUp: 0,
        band: 'consistent-with-analysis',
        note: 'Raising to 60 was the row the Coach’s reading stands on, giving up nothing against it, on the range and fold-equity assumptions stated in that report. That is inside the 0.5 big blinds this band allows, which is the analysis’s own resolution — the two are not distinguishable here.',
      },
      commentary:
        'Preflop, pot 30, 10 to call, 25.0% needed on price alone: you raised to 60. The review analysis put its highest expected value on raise to 400 at +103.5 units against folding at zero, with raise to 60 at +30.0 units on the same range and fold-equity assumptions, at moderate confidence.',
    },
    {
      sequence: 2,
      street: 'preflop',
      potBefore: 80,
      toCall: 40,
      userAction: null,
      modelAction: {
        action: 'call',
        to: null,
      },
      modelReasoning: {
        modelPreference:
          'Price: this model prefers to call rather than re-raise here. 40 units to call into 80 needs 33.3% to break even, and with re-raises preflop set at 0.56 the weight sits on continuing rather than on contesting the pot from out of position.',
        drivingTraits: [
          {
            key: 'positionSensitivity',
            label: 'Position awareness',
            value: 0.92,
          },
          {
            key: 'threeBetTendency',
            label: 'Re-raises preflop',
            value: 0.56,
          },
          {
            key: 'vpip',
            label: 'Hands played',
            value: 0.25,
          },
        ],
        whatChangedIt: [
          'Position: this model is out of position for the rest of the hand, and at 0.92 on position awareness that is what keeps the re-raise weight low.',
          'Stack depth: at twenty big blinds each, adjusts-to-stack-depth of 0.78 pulls towards a decision now rather than a plan for three streets.',
          'Price: 40 into 80 is 33.3% to break even, which its assumed continuing range clears comfortably.',
          'Mix: this action was sampled from 3 weighted options rather than applied as a rule, and position awareness is the axis that sets how much of that weight sat here — the same spot can come out differently next time.',
        ],
        actionProbabilities: [
          {
            action: 'call',
            probability: 0.58,
          },
          {
            action: 'raise to 180',
            probability: 0.24,
          },
          {
            action: 'fold',
            probability: 0.18,
          },
        ],
      },
      analysis: null,
      alternatives: [],
      userDecisionQuality: null,
      commentary: 'Preflop, pot 80, 40 to call, 33.3% needed on price alone: this model called.',
    },
    {
      sequence: 3,
      street: 'flop',
      potBefore: 120,
      toCall: 0,
      userAction: null,
      modelAction: {
        action: 'check',
        to: null,
      },
      modelReasoning: {
        modelPreference:
          'Board: this model prefers to check here. Keeps-betting sits at 0.58 and applies-pressure at 0.66, and out of position on a king-high two-tone board the weight moves to seeing what the opener does.',
        drivingTraits: [
          {
            key: 'barrelPersistence',
            label: 'Keeps betting',
            value: 0.58,
          },
          {
            key: 'pressureTendency',
            label: 'Applies pressure',
            value: 0.66,
          },
          {
            key: 'positionSensitivity',
            label: 'Position awareness',
            value: 0.92,
          },
        ],
        whatChangedIt: [
          'Position: acting first with 0.92 on position awareness is the single largest reason the betting weight is low here.',
          'Stack depth: a stack-to-pot ratio near 2.8 means a bet now is the first half of a commitment decision, and 0.78 on adjusts-to-stack-depth registers that.',
          'Sizing: bet size sits at 0.50 and varies-bet-size at 0.62, so when this model does lead it is usually around two thirds of the pot.',
          'Mix: this action was sampled from 3 weighted options rather than applied as a rule, and keeps betting is the axis that sets how much of that weight sat here — the same spot can come out differently next time.',
        ],
        actionProbabilities: [
          {
            action: 'check',
            probability: 0.62,
          },
          {
            action: 'bet 60',
            probability: 0.27,
          },
          {
            action: 'bet 90',
            probability: 0.11,
          },
        ],
      },
      analysis: null,
      alternatives: [],
      userDecisionQuality: null,
      commentary: 'Flop, pot 120, nothing to call: this model checked.',
    },
    {
      sequence: 4,
      street: 'flop',
      potBefore: 120,
      toCall: 0,
      userAction: {
        action: 'bet',
        to: 90,
      },
      modelAction: null,
      modelReasoning: null,
      analysis: {
        street: 'flop',
        potTotal: 120,
        toCall: 0,
        outs: {
          clean: 12,
          dirty: 35,
          total: 47,
          cleanCards: ['3h', '4h', '5h', '6h', 'Jh', '8h', '9h', 'Th', 'Qh', 'Ac', 'As', 'Ad'],
          dirtyCards: [
            'Kc',
            'Ks',
            '3c',
            '3s',
            '4c',
            '4s',
            '5c',
            '5s',
            '3d',
            '4d',
            '5d',
            '6c',
            '6s',
            '7c',
            '7s',
            '7d',
            '8c',
            '8s',
            '2c',
            '2s',
            '6d',
            '9c',
            '9s',
            'Tc',
            'Ts',
            'Jc',
            'Js',
            '2d',
            '8d',
            '9d',
            'Td',
            'Jd',
            'Qc',
            'Qs',
            'Qd',
          ],
          explanation:
            'On Kd 7h 2h you hold Ah Kh — a pair of kings, ace kicker — for 88% equity against "pairs and heart flush draws from the top 35% of hands" (155 combinations still possible). Of the 47 cards that can come next, 12 are clean and 35 are dirty — but none of them is an out and there is no outs count here, deliberately: an out is a card that rescues a hand that is behind, and yours is not behind. Clean means your equity after that card is at least 90%; dirty means above 50% but below 90%, so a card that only splits the pot is not an out. You are already in front before any card arrives — your equity now is above the same threshold a card has to clear to count as an out — so read the counts as cards that keep you ahead rather than as the size of a draw.',
        },
        equity: {
          heroEquity: 0.8777321603128054,
          method: 'exact-enumeration',
          trials: 153450,
          confidenceHalfWidthPoints: null,
          ruleOfThumb: null,
          perPlayer: [
            {
              label: 'you',
              equity: 0.8777321603128054,
              win: 0.8632062561094819,
              tie: 0.029051808406647117,
            },
            {
              label: 'opponent 1',
              equity: 0.12226783968719453,
              win: 0.10774193548387097,
              tie: 0.029051808406647117,
            },
          ],
        },
        potOdds: {
          pot: 120,
          toCall: 0,
          breakEvenEquity: 0,
          oddsRatio: null,
          equitySurplus: 0.8777321603128054,
          summary: 'Nothing to call, so checking is free.',
          explanation: 'Nothing to call, so there is no price to beat — checking keeps you in for free.',
        },
        candidates: [
          {
            action: 'check',
            cost: 0,
            ev: 105.32785923753666,
            derivation:
              'EV(check) = equity x pot = 0.8777 x 120 = 105.33 chips. Checking costs nothing and keeps the hand, so it is a call priced at zero: it risks nothing and still holds a share of what is already in the middle. That share is what folding gives up, which is why a free check is never worse than a fold.',
          },
          {
            action: 'fold',
            cost: 0,
            ev: 0,
            derivation:
              'EV(fold) = 0 chips. Folding is the baseline every other action is measured against: it costs nothing further and risks nothing further. Everything already in the pot is spent either way, so folding is the zero point every other action is measured against.',
          },
          {
            action: 'bet',
            to: 20,
            cost: 20,
            ev: 119.74975562072335,
            derivation:
              'EV(bet) = f x pot + (1 - f) x [ e x (pot + 2b) - b ] = 0.0452 x 120 + 0.9548 x [ 0.8734 x (120 + 2 x 20) - 20 ] = 5.42 + 114.33 = 119.75 chips. This is the smallest bet the rules allow here. Risks 20 to win 120. A caller needs 12.5% equity to break even, and as a pure bluff it would have to work 14.3% of the time. For bluffs of this size not to print automatically, the player facing it has to continue with 85.7% of their range.',
            foldEquityAssumed: 0.04516129032258065,
            potShareIfCalled: 0.8733619983619983,
            continuingShare: 0.9548387096774194,
          },
          {
            action: 'bet',
            to: 40,
            cost: 40,
            ev: 131.40957966764418,
            derivation:
              'EV(bet) = f x pot + (1 - f) x [ e x (pot + 2b) - b ] = 0.1419 x 120 + 0.8581 x [ 0.8665 x (120 + 2 x 40) - 40 ] = 17.03 + 114.38 = 131.41 chips. This is the ⅓-pot size. Risks 40 to win 120. A caller needs 20% equity to break even, and as a pure bluff it would have to work 25% of the time. For bluffs of this size not to print automatically, the player facing it has to continue with 75% of their range.',
            foldEquityAssumed: 0.14193548387096777,
            potShareIfCalled: 0.8664843928001822,
            continuingShare: 0.8580645161290322,
          },
          {
            action: 'bet',
            to: 60,
            cost: 60,
            ev: 142.20527859237535,
            derivation:
              'EV(bet) = f x pot + (1 - f) x [ e x (pot + 2b) - b ] = 0.1806 x 120 + 0.8194 x [ 0.8629 x (120 + 2 x 60) - 60 ] = 21.68 + 120.53 = 142.21 chips. This is the ½-pot size. Risks 60 to win 120. A caller needs 25% equity to break even, and as a pure bluff it would have to work 33.3% of the time. For bluffs of this size not to print automatically, the player facing it has to continue with 66.7% of their range.',
            foldEquityAssumed: 0.1806451612903226,
            potShareIfCalled: 0.8629205440229062,
            continuingShare: 0.8193548387096774,
          },
          {
            action: 'bet',
            to: 80,
            cost: 80,
            ev: 151.63245356793743,
            derivation:
              'EV(bet) = f x pot + (1 - f) x [ e x (pot + 2b) - b ] = 0.2194 x 120 + 0.7806 x [ 0.859 x (120 + 2 x 80) - 80 ] = 26.32 + 125.31 = 151.63 chips. This is the ⅔-pot size. Risks 80 to win 120. A caller needs 28.6% equity to break even, and as a pure bluff it would have to work 40% of the time. For bluffs of this size not to print automatically, the player facing it has to continue with 60% of their range.',
            foldEquityAssumed: 0.21935483870967742,
            potShareIfCalled: 0.8590032556974705,
            continuingShare: 0.7806451612903226,
          },
          {
            action: 'bet',
            to: 120,
            cost: 120,
            ev: 168.83049853372432,
            derivation:
              'EV(bet) = f x pot + (1 - f) x [ e x (pot + 2b) - b ] = 0.2774 x 120 + 0.7226 x [ 0.8544 x (120 + 2 x 120) - 120 ] = 33.29 + 135.54 = 168.83 chips. This is the pot-sized size. Risks 120 to win 120. A caller needs 33.3% equity to break even, and as a pure bluff it would have to work 50% of the time. For bluffs of this size not to print automatically, the player facing it has to continue with 50% of their range.',
            foldEquityAssumed: 0.2774193548387097,
            potShareIfCalled: 0.8543831168831167,
            continuingShare: 0.7225806451612903,
          },
          {
            action: 'bet',
            to: 340,
            cost: 340,
            ev: 197.13391984359717,
            derivation:
              'EV(bet) = f x pot + (1 - f) x [ e x (pot + 2b) - b ] = 0.5677 x 120 + 0.4323 x [ 0.7981 x (120 + 2 x 340) - 340 ] = 68.13 + 129 = 197.13 chips. Risks 340 to win 120. A caller needs 42.5% equity to break even, and as a pure bluff it would have to work 73.9% of the time. For bluffs of this size not to print automatically, the player facing it has to continue with 26.1% of their range. Betting this is your whole stack, so it is also an all-in.',
            foldEquityAssumed: 0.567741935483871,
            potShareIfCalled: 0.7980551786521933,
            continuingShare: 0.432258064516129,
            allIn: true,
          },
        ],
        suggestion: {
          action: 'bet',
          sizeRange: {
            min: 80,
            max: 120,
          },
          confidence: 'reasonable',
          reason:
            'Bet has the highest expected value against the stated range, by 63.5 units over checking. Called only by the strongest 72% of the range, betting 120 is still worth 82.3 units more than checking. Betting 340 shows a higher figure, but it rests on how often a bet that large is assumed to be called, so the reading goes no higher than a pot-sized bet, or all in when that is at most twice the pot.',
          whatWouldChangeIt: [
            'This assumes a bet of 120 is called by the strongest 72% of the stated range as the board stands and the rest fold. If the whole range called, it would be worth 196.0 units instead of 168.8.',
            'Being raised is not modelled here, so treat the figure as optimistic.',
            '35 of the 47 cards that keep you in front leave a way to lose or split — they are not outs, because you are not drawing, but they are the cards a river can still take the pot back with.',
          ],
        },
        stackContext: {
          effectiveStack: 340,
          spr: 2.8333333333333335,
          potOddsOfferedByPotSizedBet: 0.3333333333333333,
          explanation:
            'Yours is the shorter stack: you have 340 and the deepest opponent has 340, so at most 340 can change hands. You can neither win nor lose more than you brought to the hand. SPR = effective stack / pot = 340 / 120 = 2.83. There are 2.83 pots behind, which is the "low" band. One or two called bets put the stacks in when each bet is pot-sized or an all-in for less. The live question on this street is whether you are committing, not what happens on the next one. SPR describes the shape of the decision, not the answer to it: your hand, their range and position all still apply.',
        },
        assumptions: [
          'The hand is played to the river with no further betting — this is raw equity, not the value of the spot.',
          'You hold exactly AhKh.',
          'Opponent 1 holds any of 155 combinations from "pairs and heart flush draws from the top 35% of hands", each equally likely.',
          'Every hand in a range is weighted equally. Real opponents do not play every hand in a range the same way, so treat this as the range assumption, not a prediction.',
          'Computed by enumerating every showdown the ranges allow — there is no sampling error.',
          'Bet and raise figures assume a call comes from the strongest hands in the stated range as the board stands and that the rest fold, more of them the larger the size. Those are assumptions, not something measured.',
          'The ½-pot bet of 60 risks 60 to win 120. It is already break-even or better purely on the equity you have when called — it does not need to win uncontested at all.',
          'Expected values are measured against folding, which is treated as zero. Chips already in the pot are spent either way.',
        ],
        uncertainty: {
          method: 'exact-enumeration',
          summary:
            'Computed exactly over every hand the opponent range allows and every board still to come (153,450 showdowns). There is no sampling error.',
          confidenceInterval: null,
          limitations: [
            'This is raw equity: the hand is treated as running to the river with no further betting. Real hands have more streets and more decisions.',
            'Every hand in the opponent range is weighted equally. Real opponents do not play every hand in a range the same way.',
            'The clean/dirty split uses documented equity thresholds, and here it is not a count of outs at all — you are already in front of the same bar a card would have to clear. The thresholds are a modelling choice, not a law of the game.',
            'No implied odds, reverse implied odds or future-street play are modelled.',
          ],
        },
        teachingNotes: [
          'Notice the split: 12 clean and 35 dirty — and notice that neither figure is a number of outs. You are in front already at 87.8%, so no card here rescues anything: these are the cards that keep you in front, and the 35 dirty ones leave the river a way to take it back.',
          'No rule-of-2-and-4 figure here, deliberately: at 87.8% you are already ahead, so you are not drawing to anything. The shortcut counts the cards that rescue a hand that is behind; applied to a hand that is already winning it counts cards that change nothing and returns a number that is not a probability of anything.',
          'At an SPR of 2.8 the stacks are shallow enough that a called pot-sized bet leaves less behind than the pot then holds, so the decision to commit is effectively made now rather than later.',
        ],
      },
      alternatives: [
        {
          action: 'check',
          to: null,
          ev: 105.32785923753666,
          note: 'Checking: +105.3 units. 46.3 units behind the action taken, on the same assumptions.',
        },
        {
          action: 'fold',
          to: null,
          ev: 0,
          note: 'Folding: +0.0 units. 151.6 units behind the action taken, on the same assumptions. Folding is the zero point every other figure here is measured against.',
        },
        {
          action: 'bet',
          to: 20,
          ev: 119.74975562072335,
          note: 'Betting 20: +119.7 units. 31.9 units behind the action taken, on the same assumptions.',
        },
        {
          action: 'bet',
          to: 40,
          ev: 131.40957966764418,
          note: 'Betting 40: +131.4 units. 20.2 units behind the action taken, on the same assumptions.',
        },
        {
          action: 'bet',
          to: 60,
          ev: 142.20527859237535,
          note: 'Betting 60: +142.2 units. 9.4 units behind the action taken, on the same assumptions.',
        },
        {
          action: 'bet',
          to: 120,
          ev: 168.83049853372432,
          note: 'Betting 120: +168.8 units. 17.2 units ahead of the action taken, on the same assumptions.',
        },
        {
          action: 'bet',
          to: 340,
          ev: 197.13391984359717,
          note: 'Betting 340: +197.1 units. 45.5 units ahead of the action taken, on the same assumptions.',
        },
      ],
      userDecisionQuality: {
        bestAvailableEv: 168.83049853372432,
        chosenEv: 151.63245356793743,
        evGivenUp: -17.19804496578689,
        band: 'slightly-off',
        note: "Betting 90 was priced 17.2 units behind betting 120, the row the Coach’s reading stands on — 0.86 big blinds, on the range and fold-equity assumptions stated in that report. The analysis priced the sizes the table's sizing buttons offer rather than every size, and the nearest to the 90 taken was 80, so that is the figure used. That is past the 0.5 big blinds the closest band allows and inside 2 — worth working through, and small enough that a different range assumption could account for it.",
      },
      commentary:
        'Flop, pot 120, nothing to call: you bet 90. The review analysis put its highest expected value on bet 340 at +197.1 units against folding at zero, with bet 90 at +151.6 units on the same range and fold-equity assumptions, at reasonable confidence. The nearest size the analysis priced was 80.',
    },
    {
      sequence: 5,
      street: 'flop',
      potBefore: 210,
      toCall: 90,
      userAction: null,
      modelAction: {
        action: 'call',
        to: null,
      },
      modelReasoning: {
        modelPreference:
          'Price: this model prefers to call. 90 into 210 needs 30.0% to break even, and with folds-under-pressure at 0.62 the weight is split between continuing and giving the hand up, with continuing slightly ahead.',
        drivingTraits: [
          {
            key: 'foldToPressure',
            label: 'Folds under pressure',
            value: 0.62,
          },
          {
            key: 'stackDepthAdjustment',
            label: 'Adjusts to stack depth',
            value: 0.78,
          },
          {
            key: 'riskTolerance',
            label: 'Risk appetite',
            value: 0.46,
          },
        ],
        whatChangedIt: [
          'Price: 90 into 210 is 30.0% to break even. A larger bet would move weight onto folding, because 0.62 on folds-under-pressure is a real fold frequency rather than a token one.',
          'Stack depth: with 250 behind into a 300-unit pot, the next street is all-in or nothing, and 0.78 on adjusts-to-stack-depth prices that in now.',
          'Position: out of position with 0.92 on position awareness, this model discounts hands that need three streets to realise their value.',
          'Mix: this action was sampled from 3 weighted options rather than applied as a rule, and folds under pressure is the axis that sets how much of that weight sat here — the same spot can come out differently next time.',
        ],
        actionProbabilities: [
          {
            action: 'call',
            probability: 0.54,
          },
          {
            action: 'fold',
            probability: 0.29,
          },
          {
            action: 'raise to 300',
            probability: 0.17,
          },
        ],
      },
      analysis: null,
      alternatives: [],
      userDecisionQuality: null,
      commentary: 'Flop, pot 210, 90 to call, 30.0% needed on price alone: this model called.',
    },
    {
      sequence: 6,
      street: 'turn',
      potBefore: 300,
      toCall: 0,
      userAction: null,
      modelAction: {
        action: 'bet',
        to: 250,
      },
      modelReasoning: {
        modelPreference:
          'Commitment: this model prefers to bet its whole remaining 250 here. Adjusts-to-stack-depth is 0.78 and the stack-to-pot ratio has fallen below 1, so the weight collapses onto committing rather than sizing.',
        drivingTraits: [
          {
            key: 'stackDepthAdjustment',
            label: 'Adjusts to stack depth',
            value: 0.78,
          },
          {
            key: 'pressureTendency',
            label: 'Applies pressure',
            value: 0.66,
          },
          {
            key: 'barrelPersistence',
            label: 'Keeps betting',
            value: 0.58,
          },
        ],
        whatChangedIt: [
          'Stack depth: 250 behind into a 300-unit pot. Above about forty big blinds this model would size to keep betting; below one stack-to-pot ratio there is nothing to plan for.',
          'Position: out of position, so betting is how it stops the river being checked back and decided by the last card.',
          'Sizing: with only 250 left there is no size to choose. Bet size of 0.50 and varies-bet-size of 0.62 have nothing to act on once the stack is smaller than the pot.',
          'Mix: this action was sampled from 3 weighted options rather than applied as a rule, and adjusts to stack depth is the axis that sets how much of that weight sat here — the same spot can come out differently next time.',
        ],
        actionProbabilities: [
          {
            action: 'bet 250',
            probability: 0.41,
          },
          {
            action: 'check',
            probability: 0.38,
          },
          {
            action: 'bet 120',
            probability: 0.21,
          },
        ],
      },
      analysis: null,
      alternatives: [],
      userDecisionQuality: null,
      commentary: 'Turn, pot 300, nothing to call: this model bet 250.',
    },
    {
      sequence: 7,
      street: 'turn',
      potBefore: 550,
      toCall: 250,
      userAction: {
        action: 'call',
        to: null,
      },
      modelAction: null,
      modelReasoning: null,
      analysis: {
        street: 'turn',
        potTotal: 550,
        toCall: 250,
        outs: {
          clean: 8,
          dirty: 4,
          total: 12,
          cleanCards: ['3h', '4h', '5h', '6h', '8h', '9h', 'Jh', 'Qh'],
          dirtyCards: ['Ac', 'Ad', 'As', 'Th'],
          explanation:
            'On Kd 7h 2h Ts you hold Ah Kh — a pair of kings, ace kicker — for 42% equity against "sets, two pair and heart flush draws from the flop-continuing range" (26 combinations still possible). Of the 46 cards that can come next, 8 are clean and 4 are dirty, which is 12 outs in total. Clean means your equity after that card is at least 90%; dirty means above 50% but below 90%, so a card that only splits the pot is not an out.',
        },
        equity: {
          heroEquity: 0.42482517482517484,
          method: 'exact-enumeration',
          trials: 1144,
          confidenceHalfWidthPoints: null,
          ruleOfThumb: {
            estimate: 0.16,
            errorPoints: -1.391304347826086,
            note: '8 outs with one card to come, times 2, is roughly 16% — the rule of 2 and 4. It works because one card out of the 46 or so you have not seen is worth a little over 2%, so 2% per out per card is close enough to do in your head. Count clean outs only: a card that improves your hand but hands an opponent a better one at the same time is not an out, and counting it is a bigger error than anything the shortcut itself does. The shortcut understates by 1.4 points here — 16% against an exact 17.4%. Fine as a rough read, but do not hang a marginal call on it. The comparison is against the exact chance of one of those 8 clean cards arriving (One card to come. 8 of the 46 unseen cards win the hand, so the chance is 8/46 = 17.4%. With a single card there is nothing to correct for: the count of outs over the count of unseen cards is the probability.), not against your equity: hitting and winning are different questions, and the 4 dirty outs are exactly the gap between them. The shortcut is an approximation and this is its error, stated rather than hidden.',
          },
          perPlayer: [
            {
              label: 'you',
              equity: 0.42482517482517484,
              win: 0.42482517482517484,
              tie: 0,
            },
            {
              label: 'opponent 1',
              equity: 0.5751748251748252,
              win: 0.5751748251748252,
              tie: 0,
            },
          ],
        },
        potOdds: {
          pot: 550,
          toCall: 250,
          breakEvenEquity: 0.3125,
          oddsRatio: 2.2,
          equitySurplus: 0.11232517482517484,
          summary:
            'Calling costs 250 to win the 550 in the pot, so you need a 31.3% share to break even. Yours is 42.5%, 11.2 points more.',
          explanation:
            'You risk 250 to win the 550 already in the middle, a price of 2.20 to 1. Calling breaks even at 250 / (550 + 250) = 31.3% equity: with less than that, calling loses units over many repetitions of this spot; with more, it gains them. The 550 is what is in the middle before your own 250 goes in — counting the call inside the pot understates the equity a call needs. You clear that with 42.5% equity, a 11.2 point surplus.',
        },
        candidates: [
          {
            action: 'fold',
            cost: 0,
            ev: 0,
            derivation:
              'EV(fold) = 0 chips. Folding is the baseline every other action is measured against: it costs nothing further and risks nothing further. Everything already in the pot is spent either way, so folding is the zero point every other action is measured against.',
          },
          {
            action: 'call',
            to: 250,
            cost: 250,
            ev: 89.8601398601399,
            derivation: 'EV(call) = equity x (pot + call) - call = 0.4248 x (550 + 250) - 250 = 89.86 chips.',
            potShareIfCalled: 0.42482517482517484,
            allIn: true,
          },
        ],
        suggestion: {
          action: 'call',
          sizeRange: {
            min: 250,
            max: 250,
          },
          confidence: 'reasonable',
          reason: 'Call has the highest expected value against the stated range, by 89.9 units over folding.',
          whatWouldChangeIt: [
            'A wider opponent range would raise your equity and can flip a fold into a call.',
            'A narrower, stronger range does the opposite.',
            '4 of your 12 outs are dirty — they improve you without making you safe, so counting all of them would overstate your chances.',
          ],
        },
        stackContext: {
          effectiveStack: 0,
          spr: 0,
          potOddsOfferedByPotSizedBet: 0.3333333333333333,
          explanation:
            'Every opponent is already all in, so there is no more betting: the only chips that can still move are the ones in front of you now. Your remaining 250 is not a betting stack this hand, it is what you would call from.',
        },
        assumptions: [
          'The hand is played to the river with no further betting — this is raw equity, not the value of the spot.',
          'You hold exactly AhKh.',
          'Opponent 1 holds any of 26 combinations from "sets, two pair and heart flush draws from the flop-continuing range", each equally likely.',
          'Every hand in a range is weighted equally. Real opponents do not play every hand in a range the same way, so treat this as the range assumption, not a prediction.',
          'Computed by enumerating every showdown the ranges allow — there is no sampling error.',
          'Expected values are measured against folding, which is treated as zero. Chips already in the pot are spent either way.',
        ],
        uncertainty: {
          method: 'exact-enumeration',
          summary:
            'Computed exactly over every hand the opponent range allows and every board still to come (1,144 showdowns). There is no sampling error.',
          confidenceInterval: null,
          limitations: [
            'This is raw equity: the hand is treated as running to the river with no further betting. Real hands have more streets and more decisions.',
            'Every hand in the opponent range is weighted equally. Real opponents do not play every hand in a range the same way.',
            'The clean/dirty split for outs uses documented equity thresholds. They are a modelling choice, not a law of the game.',
            'No implied odds, reverse implied odds or future-street play are modelled.',
          ],
        },
        teachingNotes: [
          'The pot is laying you 2.2 to 1, so you need 31.3% to break even on a call. That number depends only on the price — not on your cards.',
          'Notice the split: 8 clean and 4 dirty, out of 12 outs in total. A card that improves you is not the same as a card that wins you the hand — the next card is the river, and on a dirty one a hand the opponent can hold still beats or ties you.',
          'The rule of 2 and 4 gives 16% on your 8 cards of clean outs, understating the exact chance of hitting one of them by 1.4 points. Your equity here is 42.5%, which is a different question again: hitting is not the same as winning.',
          'A profitable call can still lose more often than it wins: you are under 50% here and the price is lower than that. Losing this hand would not make the call wrong.',
        ],
      },
      alternatives: [
        {
          action: 'fold',
          to: null,
          ev: 0,
          note: 'Folding: +0.0 units. 89.9 units behind the action taken, on the same assumptions. Folding is the zero point every other figure here is measured against.',
        },
      ],
      userDecisionQuality: {
        bestAvailableEv: 89.8601398601399,
        chosenEv: 89.8601398601399,
        evGivenUp: 0,
        band: 'consistent-with-analysis',
        note: 'Calling was the row the Coach’s reading stands on, giving up nothing against it, on the range and fold-equity assumptions stated in that report. That is inside the 0.5 big blinds this band allows, which is the analysis’s own resolution — the two are not distinguishable here.',
      },
      commentary:
        'Turn, pot 550, 250 to call, 31.3% needed on price alone: you called. The review analysis put its highest expected value on call at +89.9 units against folding at zero, with call at +89.9 units on the same range and fold-equity assumptions, at reasonable confidence.',
    },
  ],
  chipResult: -400,
  decisionQuality: {
    bestAvailableEv: 288.6727633938642,
    chosenEv: 271.4747184280773,
    evGivenUp: -17.19804496578689,
    band: 'slightly-off',
    note: 'Across 3 scored decisions this hand, the actions taken gave up 17.2 units against the Coach’s reading, decision by decision — 0.86 big blinds in total, summed rather than averaged, because a cost paid on three streets is paid three times. Every figure here comes from the analysis at each decision and none of it comes from how the hand ended.',
  },
  outcomeVersusQualityNote: null,
  profileId: 'patient-technician',
  disclosure: {
    displayName: 'Patient Positional Technician',
    archetypeName: 'Patient Positional Technician',
    tagline: 'Waits, then applies pressure precisely where position gives it an edge.',
    attributed: false,
    disclaimers: [
      'These opponents are educational strategy simulations. Each one is a configurable set of tendencies — how often it enters a pot, how aggressively it bets, how much it adjusts to position and stack depth — chosen to contrast with the others so you can feel the difference between styles. They are not real people, not digital copies of anyone, and not endorsed by anyone.',
    ],
    shortLabel: 'Patient Positional Technician',
  },
};

/** The blind level the bands above are scaled by. Exported so a screen can state it. */
export const HAND_COMPARISON_BIG_BLIND = 20;

// The same spot, played by several styles

export const COMPARE_SITUATION_FIXTURE: NonNullable<CompareProfilesRequest['situation']> = {
  heroCards: 'AhJh',
  board: 'Kd 7h 2h',
  pot: 210,
  toCall: 180,
  heroStack: 700,
  opponentStack: 700,
  bigBlind: 20,
  street: 'flop',
};

// The compare spot

const COMPARE_POT = 210;
const COMPARE_TO_CALL = 180;
const COMPARE_EQUITY = 0.418;
const COMPARE_CALL_EV = callEv(COMPARE_POT, COMPARE_TO_CALL, COMPARE_EQUITY);
const COMPARE_RAISE_520_FOLD = 0.42;
const COMPARE_RAISE_520_EV = raiseEv({
  pot: COMPARE_POT,
  toCall: COMPARE_TO_CALL,
  // Nothing committed on this street yet, so the whole 520 leaves the stack now.
  cost: 520,
  foldProbability: COMPARE_RAISE_520_FOLD,
  equity: COMPARE_EQUITY,
});
const COMPARE_RAISE_700_FOLD = 0.48;
const COMPARE_RAISE_700_EV = raiseEv({
  pot: COMPARE_POT,
  toCall: COMPARE_TO_CALL,
  cost: 700,
  foldProbability: COMPARE_RAISE_700_FOLD,
  equity: COMPARE_EQUITY,
});
/** The fold frequency at which raising to 520 stops being worth more than folding. */
const COMPARE_RAISE_520_BREAK_EVEN = breakEvenFoldPercent({
  pot: COMPARE_POT,
  toCall: COMPARE_TO_CALL,
  cost: 520,
  equity: COMPARE_EQUITY,
});

/**
 * The maths for that spot, identical for every profile. Raising is priced about forty-six units above
 * folding at either size, and three of the four styles below still do not take it: these are
 * tendencies sampled from a distribution, not solvers. The raise rests on an assumed 42% fold
 * frequency from a profile card and stops beating a fold below about 26%, hence `low` confidence.
 */
const COMPARE_ANALYSIS: CoachReport = {
  street: 'flop',
  potTotal: 210,
  toCall: 180,
  outs: {
    clean: 9,
    dirty: 3,
    total: 12,
    cleanCards: ['3h', '4h', '5h', '6h', '8h', '9h', 'Th', 'Qh', 'Kh'],
    dirtyCards: ['As', 'Ad', 'Ac'],
    explanation:
      'Nine hearts complete the best possible flush and win against everything in the assumed range. The three ' +
      'remaining aces make a pair of aces, which is an improvement that still loses to two pair or a set — ' +
      'counted separately for exactly that reason.',
  },
  equity: {
    heroEquity: 0.418,
    method: 'monte-carlo',
    trials: 12_000,
    confidenceHalfWidthPoints: 1,
    ruleOfThumb: {
      estimate: 0.48,
      errorPoints: 6.2,
      note:
        'Twelve outs with two cards to come gives 48% on the rule of 4. The sampled figure is 41.8%, so the ' +
        'shortcut overstates by 6.2 points: the rule assumes both cards will be seen, and facing a bet of this ' +
        'size they often will not be.',
    },
    perPlayer: [
      { label: 'You, the best flush draw with an overcard', equity: 0.418, win: 0.411, tie: 0.014 },
      { label: 'Opponent, assumed betting range', equity: 0.582, win: 0.575, tie: 0.014 },
    ],
  },
  potOdds: potOdds({
    pot: 210,
    toCall: 180,
    heroEquity: 0.418,
    explanation:
      'Calling 180 into 210 needs 46.2% to break even — 180 divided by the 390-unit pot the call creates. The ' +
      'sampled equity is 41.8%, which is 4.4 points short, so a call is priced below folding on these ' +
      'assumptions. That is what makes this spot worth comparing styles on.',
  }),
  candidates: [
    FOLD_CANDIDATE,
    {
      action: 'call',
      cost: 180,
      ev: COMPARE_CALL_EV,
      derivation:
        `41.8% of the 390-unit pot the call creates is ${units(COMPARE_EQUITY * (COMPARE_POT + COMPARE_TO_CALL))} ` +
        `units returned on average, against 180 units to call, so ${signedUnits(COMPARE_CALL_EV)} units against ` +
        'folding at zero. Implied odds are not modelled here.',
      potShareIfCalled: COMPARE_EQUITY,
    },
    {
      action: 'raise',
      to: 520,
      cost: 520,
      ev: COMPARE_RAISE_520_EV,
      derivation:
        `Raising to 520 risks 520 — the 180 owed plus 340 on top — to win the ${COMPARE_POT} in the middle. It ` +
        'takes that 210 outright 42% of the time, and the other 58% it takes 41.8% of a 1,070-unit pot: ' +
        `${signedUnits(COMPARE_RAISE_520_EV)} units. A fold wins the 210 that is there, not the 390 a call ` +
        'would have built — the two are different pots and pricing a raise against the second is the error ' +
        'this row used to make.',
      foldEquityAssumed: COMPARE_RAISE_520_FOLD,
      potShareIfCalled: COMPARE_EQUITY,
    },
    {
      action: 'raise',
      to: 700,
      cost: 700,
      ev: COMPARE_RAISE_700_EV,
      derivation:
        'Moving in for 700 risks the whole stack and folds out more (48% assumed). Both effects are larger and ' +
        `they almost cancel: ${signedUnits(COMPARE_RAISE_700_EV)} units, ` +
        `${units(Math.abs(COMPARE_RAISE_700_EV - COMPARE_RAISE_520_EV))} apart from the smaller raise, which ` +
        'is far inside a big blind. The table cannot separate these two sizes.',
      foldEquityAssumed: COMPARE_RAISE_700_FOLD,
      potShareIfCalled: COMPARE_EQUITY,
    },
  ],
  suggestion: {
    action: 'raise',
    // Both priced sizes. They are 1.6 units apart at a big blind of 20, so a narrower range would
    // claim a distinction the arithmetic does not support.
    sizeRange: { min: 520, max: 700 },
    confidence: 'low',
    reason:
      `Calling is priced ${units(Math.abs(COMPARE_CALL_EV))} units below folding, so the draw does not justify ` +
      `the price on its own. Raising is priced about ${units(COMPARE_RAISE_520_EV)} units above folding — but ` +
      'only because the opponent is assumed to fold 42% of the time, and that number came off a profile card ' +
      'rather than out of this session. Low confidence is about the assumption, not about the arithmetic.',
    whatWouldChangeIt: [
      `A fold frequency below about ${units(COMPARE_RAISE_520_BREAK_EVEN)}% makes folding the best-priced action instead. Everything above that is the raise's whole case.`,
      'Deeper stacks give the draw implied odds that this table does not model, which moves value towards calling.',
      'An opponent who re-raises rather than folding removes the entire basis for the raise, and no row here charges for that.',
    ],
  },
  stackContext: {
    effectiveStack: 700,
    spr: 700 / 210,
    potOddsOfferedByPotSizedBet: POT_ODDS_OF_POT_SIZED_BET,
    explanation:
      'A stack-to-pot ratio of 3.3 leaves room for one more decision after this street, which is exactly why ' +
      'the raise has anything to work with.',
  },
  assumptions: [
    'The opponent bets 180 into 210 with sets, two pair, top pair and roughly a third of their missed hands.',
    'The 42% fold frequency assumed for the raise comes from the profile card, not from this session.',
    'Implied odds are not modelled: the expected values assume the hand ends after the action being priced.',
  ],
  uncertainty: {
    method: 'monte-carlo',
    summary:
      'Equity is sampled over 12,000 run-outs against the assumed betting range, with an interval of ± 1.00 points. The ' +
      'fold-equity assumption is not sampled at all — it is an assumption, and it moves the raise more than the ' +
      'sampling error moves anything.',
    confidenceInterval: { level: 0.95, halfWidthPoints: 1 },
    limitations: [
      'Fold equity is assumed rather than measured, and the raise is priced almost entirely on it.',
      'Implied odds from a completed flush on a later street are not in these figures.',
      'The two raise sizes priced here are representative, not exhaustive.',
    ],
  },
  teachingNotes: [
    'A draw with twelve outs is not automatically a call. 46.2% is what this price needs and 41.8% is what the hand has.',
    'The rule of 4 says 48% here. It assumes both cards get dealt, and a bet this size is what stops that being true.',
    `Where a decision rests on a single assumption, the assumption is the decision. Here it is the 42% fold frequency, and the raise stops being worth more than folding below about ${units(COMPARE_RAISE_520_BREAK_EVEN)}%.`,
    'The same draw is priced below folding as a call and well above it as a raise. Nothing about the cards changed between those two rows — only who is choosing whether the hand goes to showdown.',
  ],
};

function comparisonEntry(input: {
  readonly profileId: string;
  readonly modalAction: string;
  readonly distribution: ProfileComparisonEntry['actionDistribution'];
  readonly reasoning: ProfileComparisonEntry['reasoning'];
}): ProfileComparisonEntry {
  const profile = profileFixtureById(input.profileId);
  if (profile === null) {
    // A comparison entry for a profile this fixture does not define would render a column with
    // no name and no disclaimers. Failing at module load is the only safe answer.
    throw new Error(`compare fixture references unknown profile "${input.profileId}"`);
  }
  return {
    profileId: profile.id,
    disclosure: profile.disclosure,
    actionDistribution: input.distribution,
    modalAction: input.modalAction,
    reasoning: input.reasoning,
  };
}

/**
 * Trials per profile: `MAX_COMPARE_TRIALS`, the endpoint's cap of 40. Weights are whole counts over 40
 * (`18 / 40`, not `0.46`), because a frequency over forty trials is a multiple of 1/40. The widest 95%
 * interval over forty trials is about 15 points, wider than most gaps between columns.
 */
const COMPARE_TRIALS = MAX_COMPARE_TRIALS;

export const COMPARE_FIXTURE: CompareProfilesResponse = {
  analysis: COMPARE_ANALYSIS,
  trials: COMPARE_TRIALS,
  entries: [
    comparisonEntry({
      profileId: 'reading-pressure-specialist',
      modalAction: 'raise to 520',
      distribution: [
        { action: 'raise to 520', probability: 18 / COMPARE_TRIALS, medianSizeToPotFraction: 1.33 },
        { action: 'call', probability: 12 / COMPARE_TRIALS, medianSizeToPotFraction: null },
        { action: 'fold', probability: 10 / COMPARE_TRIALS, medianSizeToPotFraction: null },
      ],
      reasoning: {
        modelPreference:
          'Pressure: this model prefers to raise here. Applies-pressure sits at 0.84 and keeps-betting at 0.82, ' +
          'so a draw with a card to come is played as a reason to bet rather than a reason to call.',
        drivingTraits: [
          { key: 'pressureTendency', label: 'Applies pressure', value: 0.84 },
          { key: 'barrelPersistence', label: 'Keeps betting', value: 0.82 },
          { key: 'bluffFrequency', label: 'Bluffing', value: 0.46 },
        ],
        whatChangedIt: [
          'Price: 180 into 210 is 46.2% to break even, and this model reads that as a reason to take the lead rather than to pay it.',
          'Stack depth: with 700 behind, a raise to 520 leaves a threat for the river. At a shorter stack this becomes an all-in or a fold.',
          'Sizing: bet size of 0.62 and varies-bet-size of 0.66 put the raise a little over the pot rather than at a minimum.',
          'Mix: this action was sampled from 3 weighted options rather than applied as a rule, and applies pressure is the axis that sets how much of that weight sat here — the same spot can come out differently next time.',
        ],
        actionProbabilities: [
          { action: 'raise to 520', probability: 18 / COMPARE_TRIALS },
          { action: 'call', probability: 12 / COMPARE_TRIALS },
          { action: 'fold', probability: 10 / COMPARE_TRIALS },
        ],
      },
    }),
    comparisonEntry({
      profileId: 'patient-technician',
      modalAction: 'fold',
      distribution: [
        { action: 'fold', probability: 18 / COMPARE_TRIALS, medianSizeToPotFraction: null },
        { action: 'call', probability: 13 / COMPARE_TRIALS, medianSizeToPotFraction: null },
        { action: 'raise to 520', probability: 9 / COMPARE_TRIALS, medianSizeToPotFraction: 1.2 },
      ],
      reasoning: {
        modelPreference:
          'Price: this model prefers to fold, narrowly. Folds-under-pressure sits at 0.62 and risk appetite at ' +
          '0.46, and a draw that is 4.4 points short of its price out of position is where those two agree.',
        drivingTraits: [
          { key: 'foldToPressure', label: 'Folds under pressure', value: 0.62 },
          { key: 'riskTolerance', label: 'Risk appetite', value: 0.46 },
          { key: 'positionSensitivity', label: 'Position awareness', value: 0.92 },
        ],
        whatChangedIt: [
          'Position: in position this becomes a call more often than a fold. At 0.92 on position awareness, that one fact moves more weight than the price does.',
          'Price: a smaller bet clears its threshold and the fold weight collapses. This model is not folding the draw, it is folding this price.',
          'Stack depth: deeper stacks give the draw implied odds, and 0.78 on adjusts-to-stack-depth moves weight towards continuing when they exist.',
          'Mix: this action was sampled from 3 weighted options rather than applied as a rule, and folds under pressure is the axis that sets how much of that weight sat here — the same spot can come out differently next time.',
        ],
        actionProbabilities: [
          { action: 'fold', probability: 18 / COMPARE_TRIALS },
          { action: 'call', probability: 13 / COMPARE_TRIALS },
          { action: 'raise to 520', probability: 9 / COMPARE_TRIALS },
        ],
      },
    }),
    comparisonEntry({
      profileId: 'disciplined-specialist',
      modalAction: 'fold',
      distribution: [
        { action: 'fold', probability: 28 / COMPARE_TRIALS, medianSizeToPotFraction: null },
        { action: 'call', probability: 9 / COMPARE_TRIALS, medianSizeToPotFraction: null },
        { action: 'raise to 520', probability: 3 / COMPARE_TRIALS, medianSizeToPotFraction: 1.2 },
      ],
      reasoning: {
        modelPreference:
          'Selectivity: this model prefers to fold. Risk appetite of 0.20 is the lowest in this set and ' +
          'folds-under-pressure is 0.76, so a draw priced below its break-even point is released rather than ' +
          'defended.',
        drivingTraits: [
          { key: 'riskTolerance', label: 'Risk appetite', value: 0.2 },
          { key: 'foldToPressure', label: 'Folds under pressure', value: 0.76 },
          { key: 'valueBluffBalance', label: 'Value-heavy vs bluff-heavy', value: 0.84 },
        ],
        whatChangedIt: [
          'Price: this model needs the price to clear on its own. Implied odds are discounted heavily at 0.20 risk appetite.',
          'Position: out of position it folds more still. The 8% raise weight is almost entirely the in-position version of this spot.',
          'Value balance: at 0.84 value-heavy, raising as a semi-bluff is the line this model uses least.',
          'Mix: this action was sampled from 3 weighted options rather than applied as a rule, and risk appetite is the axis that sets how much of that weight sat here — the same spot can come out differently next time.',
        ],
        actionProbabilities: [
          { action: 'fold', probability: 28 / COMPARE_TRIALS },
          { action: 'call', probability: 9 / COMPARE_TRIALS },
          { action: 'raise to 520', probability: 3 / COMPARE_TRIALS },
        ],
      },
    }),
    comparisonEntry({
      profileId: 'calling-station',
      modalAction: 'call',
      distribution: [
        { action: 'call', probability: 35 / COMPARE_TRIALS, medianSizeToPotFraction: null },
        { action: 'fold', probability: 4 / COMPARE_TRIALS, medianSizeToPotFraction: null },
        { action: 'raise to 520', probability: 1 / COMPARE_TRIALS, medianSizeToPotFraction: 1.2 },
      ],
      reasoning: {
        modelPreference:
          'Passivity: this model prefers to call almost regardless of the price. Folds-under-pressure sits at ' +
          '0.14 and aggression at 0.16, so a draw is called with and the raise weight is close to nothing.',
        drivingTraits: [
          { key: 'foldToPressure', label: 'Folds under pressure', value: 0.14 },
          { key: 'aggressionFrequency', label: 'Aggression', value: 0.16 },
          { key: 'vpip', label: 'Hands played', value: 0.52 },
        ],
        whatChangedIt: [
          'Price: almost nothing. That is the point of this profile — the call weight barely moves as the price gets worse, which is what makes it beatable.',
          'Position: nothing. At 0.12 on position awareness this model plays the same spot the same way from either seat.',
          'Stack depth: nothing much. At 0.15 on adjusts-to-stack-depth it plays a short stack like a deep one.',
          'Mix: this action was sampled from 3 weighted options rather than applied as a rule, and folds under pressure is the axis that sets how much of that weight sat here — the same spot can come out differently next time.',
        ],
        actionProbabilities: [
          { action: 'call', probability: 35 / COMPARE_TRIALS },
          { action: 'fold', probability: 4 / COMPARE_TRIALS },
          { action: 'raise to 520', probability: 1 / COMPARE_TRIALS },
        ],
      },
    }),
  ],
  takeaway:
    'Four styles, one spot, and no agreement — including with the table above them. The analysis prices raising ' +
    `about ${units(COMPARE_RAISE_520_EV)} units above folding and calling ${units(Math.abs(COMPARE_CALL_EV))} ` +
    'units below it, and three of these four styles still take a different line: the disciplined model folds 28 ' +
    'times in 40, the passive model calls 35 times in 40, and only the pressure model raises more often than ' +
    'not. That is the lesson, and it is sharper than a disagreement about a close spot would be. These are ' +
    'tendencies sampled from a distribution, not solvers — a style is a set of habits with costs, and here the ' +
    'cost is visible. The other half of it is the assumption: the raise is worth what it is worth because the ' +
    `opponent is assumed to fold 42% of the time, and below about ${units(COMPARE_RAISE_520_BREAK_EVEN)}% ` +
    'folding prices best instead. Which column you would copy depends on whether you believe that number.',
};

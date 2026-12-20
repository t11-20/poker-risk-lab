/**
 * The opponent profiles. Read `labelling.ts` first. The archetype name is the default and an
 * attributed name is opt-in. The teaching content is identical either way.
 * The traits are design parameters chosen for contrast, not measurements. No hand histories or real
 * statistics were used. The two profiles attributed to players who have died get the same treatment.
 */

import { learnerLanguageViolations } from '@prl/contracts';
import {
  ATTRIBUTION_DISCLAIMER,
  assertNoImpersonation,
  COURSE_PROFILE_DISCLAIMER,
  type NamingMode,
  type ProfileDisclosure,
  type ProfileNaming,
  profileDisclosure,
  UNIVERSAL_DISCLAIMER,
} from './labelling.ts';
import {
  baselineTraits,
  makeTraits,
  TRAIT_DESCRIPTIONS,
  TRAIT_KEYS,
  TRAIT_LABELS,
  type TraitKey,
  type Traits,
  traitDistance,
} from './traits.ts';

export class ProfileError extends Error {
  override readonly name = 'ProfileError';
}

/** How hard the profile plays, chosen by the learner. */
export type Difficulty = 'educational' | 'realistic' | 'expert';

export const DIFFICULTIES: readonly Difficulty[] = ['educational', 'realistic', 'expert'];

export interface DifficultySettings {
  readonly id: Difficulty;
  readonly label: string;
  readonly description: string;
  /** How strongly the traits are expressed. Below 1 the style is muted towards the baseline. */
  readonly traitExpression: number;
  /** Extra randomness added to every decision. */
  readonly noise: number;
  /** Whether the profile adapts to observed opponent tendencies at all. */
  readonly adaptationEnabled: boolean;
  /** Monte Carlo samples the profile may use to assess its own hand. */
  readonly equitySamples: number;
  /** Whether the Coach panel is available while playing this difficulty. */
  readonly coachAvailable: boolean;
}

/** `educational` mutes the traits towards the baseline, adds noise, drops adaptation and keeps the Coach. */
export const DIFFICULTY_SETTINGS: Readonly<Record<Difficulty, DifficultySettings>> = {
  educational: {
    id: 'educational',
    label: 'Educational',
    description:
      'The style toned down towards an average player, with more random moves. It ignores your habits; the Coach helps while you play.',
    traitExpression: 0.6,
    noise: 0.18,
    adaptationEnabled: false,
    equitySamples: 4_000,
    coachAvailable: true,
  },
  realistic: {
    id: 'realistic',
    label: 'Realistic',
    description:
      'The full style, with about 1 random move in 10. After 40 of your hands, it adapts to you as its traits allow.',
    traitExpression: 1,
    noise: 0.1,
    adaptationEnabled: true,
    equitySamples: 8_000,
    coachAvailable: true,
  },
  expert: {
    id: 'expert',
    label: 'Expert',
    description:
      'The full style, with about 1 random move in 20 and a slightly sharper read of its hand. It adapts to you as Realistic does. The Coach helps afterwards in review, not during the hand.',
    traitExpression: 1,
    noise: 0.05,
    adaptationEnabled: true,
    equitySamples: 12_000,
    coachAvailable: false,
  },
};

export interface StrategyProfile {
  readonly naming: ProfileNaming;
  readonly traits: Traits;
  /** What a learner should take away from playing against this style. 2–4 sentences. */
  readonly learnFrom: readonly string[];
  /** How the style shows up at the table, behaviourally. */
  readonly styleNotes: readonly string[];
  /** How to play against it. An opponent you cannot plan against teaches nothing. */
  readonly counterStrategy: readonly string[];
  /** An honest sentence about where these parameters came from. */
  readonly modelBasis: string;
  /** The trait axes this profile is most defined by, for the profile card. */
  readonly signatureTraits: readonly TraitKey[];
  /** Best format to meet this style in, for the mode selector. */
  readonly bestFor: 'heads-up' | 'six-max' | 'both';
}

const ATTRIBUTED_BASIS =
  'Design parameters chosen to produce a recognisable style, loosely informed by tendencies widely discussed in public poker commentary. Not measured from anyone’s hand histories, and not a reproduction of any individual’s play.';

const ARCHETYPE_BASIS =
  'Design parameters chosen to produce a specific, contrasting teaching style. Not modelled on any individual.';

const PROFILE_LIST: readonly StrategyProfile[] = [
  {
    naming: {
      id: 'vocal-aggressor',
      archetypeName: 'High-Variance Tournament Aggressor',
      archetypeTagline: 'Plays a lot of hands and applies constant pressure.',
      attributedName: 'Phil Hellmuth',
    },
    traits: makeTraits({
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
    }),
    learnFrom: [
      'How much there is to gain from playing the opponent in front of you, not a fixed plan.',
      'What it costs to hate folding a made hand. This style pays off strong hands that a careful player would escape.',
      'Why a style built to survive folds some close calls others make.',
    ],
    styleNotes: [
      'Plays plenty of hands and takes the lead in the betting in most of them.',
      'Seldom folds a pair or better: in the lab’s test run, about 1 time in 10 facing a pot-sized bet.',
      'Bets modest sizes that barely change, but a slightly bigger bet usually means a stronger hand.',
    ],
    counterStrategy: [
      'Bet your good hands often, even fairly good ones. It pays you off.',
      'Bluff it rarely. In the lab’s test run it raised a bet more often than it called or folded.',
      'Do not try to out-bet it early in a hand. Let it put chips in, then make it pay.',
    ],
    modelBasis: ATTRIBUTED_BASIS,
    signatureTraits: ['aggressionFrequency', 'foldToPressure', 'tournamentOrientation'],
    bestFor: 'six-max',
  },

  {
    naming: {
      id: 'adaptive-exploiter',
      archetypeName: 'Adaptive Exploitative Pro',
      archetypeTagline: 'Reads what you do and attacks it. Changes gears without warning.',
      attributedName: 'Phil Ivey',
    },
    traits: makeTraits({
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
    }),
    learnFrom: [
      'What adapting looks like: the same hand played three ways, depending on what you have done.',
      'How bet size gives a hand away: this style bets bigger with stronger hands.',
      'How much acting last is worth to a style that uses it fully. Compare its play on the button and in the blinds with the same cards.',
    ],
    styleNotes: [
      'Its bet size moves with its hand: a bigger bet usually means a stronger hand.',
      'Keeps up the pressure on the later cards, not just the flop.',
      'Changes its play once it sees you fold too often or call too often.',
    ],
    counterStrategy: [
      'Mix up your own play. Any habit you repeat is what this style is built to punish.',
      'Watch its bet size. In the lab’s test run, hands it rated strong bet about a pot; weak ones about three quarters.',
      'Play fewer hands against it when you must act first. That is where it wins most.',
    ],
    modelBasis: ATTRIBUTED_BASIS,
    signatureTraits: ['exploitativeAdaptation', 'sizingVariance', 'positionSensitivity'],
    bestFor: 'both',
  },

  {
    naming: {
      id: 'patient-technician',
      archetypeName: 'Patient Positional Technician',
      archetypeTagline: 'Waits, then applies pressure precisely where position gives it an edge.',
      attributedName: 'Erik Seidel',
    },
    traits: makeTraits({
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
    }),
    learnFrom: [
      'Patience is a plan, not passivity. This style folds a lot, then bets firmly when it plays.',
      'How your seat decides whether a borderline hand is worth playing. It plays over twice as many hands acting last as acting first.',
      'Why folding a made hand can be right: it gives up hands a stubborn player loses a stack with.',
    ],
    styleNotes: [
      'Plays few hands, and nearly always raises rather than calls when it does.',
      'Very reluctant to join a pot from an early seat.',
      'Folds to bets more readily than most styles.',
    ],
    counterStrategy: [
      'Raise its blinds often; it folds a lot.',
      'When it puts chips in by choice, believe it: it plays few hands.',
      'Bet later cards only with good hands. In the lab’s test run it folded to about 1 in 3 pot-sized bets there.',
    ],
    modelBasis: ATTRIBUTED_BASIS,
    signatureTraits: ['positionSensitivity', 'vpip', 'foldToPressure'],
    bestFor: 'both',
  },

  {
    naming: {
      id: 'reading-pressure-specialist',
      archetypeName: 'Heads-Up Pressure Expert',
      archetypeTagline: 'Relentless in short-handed pots, and hard to put on a hand.',
      attributedName: 'Johnny Chan',
    },
    traits: makeTraits({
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
    }),
    learnFrom: [
      'Why games with few players need far more hands played than a full table. Folding too much loses.',
      'What steady pressure over three betting rounds does to you, and how to judge each bet on its own.',
      'How a near-even mix of strong hands and bluffs stops you simply calling or folding more.',
    ],
    styleNotes: [
      'Plays many hands and re-raises often.',
      'Keeps betting on the turn and river after leading on the flop.',
      'Uses large bets to force a hard decision.',
    ],
    counterStrategy: [
      'Continue with more of your hands. Folding too often to a wide, aggressive player loses slowly.',
      'Pick one round to make your stand, rather than folding one round later each time.',
      'With a strong hand, check and let it keep betting, then raise. Do not bluff this way.',
    ],
    modelBasis: ATTRIBUTED_BASIS,
    signatureTraits: ['pressureTendency', 'barrelPersistence', 'vpip'],
    bestFor: 'heads-up',
  },

  {
    naming: {
      id: 'old-school-pressure',
      archetypeName: 'Classic Aggressive Fundamentalist',
      archetypeTagline: 'Plays a wide, connected range and bets it hard. Simple, and heavy.',
      attributedName: 'Doyle Brunson',
    },
    traits: makeTraits({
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
    }),
    learnFrom: [
      'That a simple plan played with force can beat a complicated one played timidly.',
      'Why hands that can make straights and flushes gain value when stacks are deep and bets are big.',
      'What one big bet size, used every time, gives away, and how to use that against it.',
    ],
    styleNotes: [
      'Plays many hands and mostly raises.',
      'Bets big, and nearly always the same share of the pot.',
      'Adjusts to you less than most styles here.',
    ],
    counterStrategy: [
      'Its bet size barely changes, so look for small differences: a slightly bigger bet usually means a stronger hand.',
      'Against its many hands, play cards that hit the flop well, not high cards that make one pair.',
      'It folds less than most, so bet your good hands more and bluff less.',
    ],
    modelBasis: ATTRIBUTED_BASIS,
    signatureTraits: ['betSizingPreference', 'sizingVariance', 'aggressionFrequency'],
    bestFor: 'six-max',
  },

  {
    naming: {
      id: 'mixed-game-generalist',
      archetypeName: 'Mixed-Game Structural Generalist',
      archetypeTagline: 'Thinks in terms of structure and stack depth rather than fixed ranges.',
      attributedName: 'Michael Mizrachi',
    },
    traits: makeTraits({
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
    }),
    learnFrom: [
      'How much stack size changes a hand. Watch it play the same cards at 12 and at 40 big blinds.',
      'Compare the stacks with the pot. When the stacks are only a few pots deep, one more bet commits you.',
      'How a player who thinks about stack sizes, not memorised lists of hands, handles new situations.',
    ],
    styleNotes: [
      'Its play changes sharply as stacks get shorter, more than any other style here.',
      'Varies its bet size a lot, and bets bigger with its stronger hands.',
      'Comfortable in awkward, unfamiliar situations.',
    ],
    counterStrategy: [
      'Watch the smaller of the two stacks, not just your own. Its choices follow that number.',
      'As stacks shrink below 40 big blinds, it commits faster. Shift the same way.',
      'Read its bet size: a bigger bet from it usually means a stronger hand.',
    ],
    modelBasis: ATTRIBUTED_BASIS,
    signatureTraits: ['stackDepthAdjustment', 'sizingVariance', 'positionSensitivity'],
    bestFor: 'both',
  },

  {
    naming: {
      id: 'volume-grinder',
      archetypeName: 'High-Volume Analytical Grinder',
      archetypeTagline: 'Takes every small edge and accepts the swings that come with it.',
      attributedName: 'Shaun Deeb',
    },
    traits: makeTraits({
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
    }),
    learnFrom: [
      'What a high risk appetite does: it folds less when a call is close. It also plays many hands hard, so its results swing.',
      'Why swings are the price of an edge, not proof against one. Compare its results over 200 hands and over 5,000.',
      'How often it re-raises before the flop, and what that costs you when you open hands that cannot stand a re-raise.',
    ],
    styleNotes: [
      // The denominator is `threeBetShareOfEntries`. `quoted-figures.ts` pins both sentences to the run.
      'When it plays on against a raise before the flop, it re-raises about 9 times in 10 in the lab’s test run. Styles that play more hands can still re-raise more often overall.',
      'Gets all-in more often than most styles here.',
      'Its short-run results swing hard both ways.',
    ],
    counterStrategy: [
      'Do not read its risk-taking as weakness. The small edges it takes are usually real.',
      'Open with slightly fewer hands, since it will re-raise you often.',
      'When it takes a close spot against you, work out the price instead of reacting.',
    ],
    modelBasis: ATTRIBUTED_BASIS,
    signatureTraits: ['riskTolerance', 'threeBetTendency', 'stackDepthAdjustment'],
    bestFor: 'six-max',
  },

  {
    naming: {
      id: 'disciplined-specialist',
      archetypeName: 'Disciplined Mixed-Format Specialist',
      archetypeTagline: 'Extremely selective, extremely precise. Gives away almost nothing.',
      attributedName: 'Benny Glaser',
    },
    traits: makeTraits({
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
    }),
    learnFrom: [
      'What being very selective costs and buys. This style folds far more than feels comfortable and is hard to trap.',
      'Why you should fold more against bets that are mostly strong hands, and how to spot that by watching.',
      'How a small appetite for risk shows: it folds more when a call is close and passes up calls the grinder makes.',
    ],
    styleNotes: [
      'Plays the fewest hands of any style here, and raises almost all of them.',
      'Bets mostly with strong hands, so a big bet usually means a big hand.',
      'Gives up when pressed, rather than calling out of stubbornness.',
    ],
    counterStrategy: [
      'Raise its blinds often. A style this tight folds them a lot.',
      'Believe its big bets. It is built to bet mostly with strong hands.',
      'Bluff it more than you would a calling station, but choose spots where its hand is likely weak.',
    ],
    modelBasis: ATTRIBUTED_BASIS,
    signatureTraits: ['vpip', 'valueBluffBalance', 'riskTolerance'],
    bestFor: 'both',
  },

  {
    naming: {
      id: 'foundational-reader',
      archetypeName: 'Foundational Read-Based Player',
      archetypeTagline: 'Plays the opponent more than the cards. Straightforward, and stubborn.',
      attributedName: 'Johnny Moss',
    },
    traits: makeTraits({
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
    }),
    learnFrom: [
      'How far reading the opponent alone can take you, and where it fails against someone who mixes up their play.',
      'What it costs to adjust little for position. This style changes its hands by seat less than most.',
      'Why a style built on pressure and watching still wins pots without modern precision.',
    ],
    styleNotes: [
      'Adapts strongly to you, but adjusts for its seat less than most styles.',
      'Uses one bet size for almost everything, though a slightly bigger bet usually means a stronger hand.',
      'Slow to fold a hand it likes.',
    ],
    counterStrategy: [
      'Play more hands against it when you act after it. It adjusts for its seat less than most, and that edge lasts.',
      'Change your patterns. It is reading you, so give it a wrong read and then use it.',
      'Bet your good hands more than usual. It folds little.',
    ],
    modelBasis: ATTRIBUTED_BASIS,
    signatureTraits: ['exploitativeAdaptation', 'positionSensitivity', 'sizingVariance'],
    bestFor: 'six-max',
  },

  {
    naming: {
      id: 'range-narrator',
      archetypeName: 'Range-Reading Communicator',
      archetypeTagline: 'Plays a wide range and narrows yours street by street.',
      attributedName: 'Daniel Negreanu',
    },
    traits: makeTraits({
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
    }),
    learnFrom: [
      'How reading habits works: it guesses your hand from how often you play and fold.',
      'Why playing many hands can work alongside strict use of position.',
      'How small bets keep the pot small while still learning about the other hand.',
    ],
    styleNotes: [
      'Plays many hands, far more when it acts last after the flop.',
      'Its bets and raises after the flop are among the smallest here, about 0.8 of the pot.',
      'Its guesses come from your habits, once it has seen enough of your hands.',
    ],
    counterStrategy: [
      'Change your habits now and then, and its guesses go stale.',
      'Its bets are small, but a call still needs to win about 3 times in 10.',
      'Bet later cards only with good hands. In the lab’s test run it folded to about 3 in 10 pot-sized bets there, and raised about as often.',
    ],
    modelBasis: ATTRIBUTED_BASIS,
    signatureTraits: ['exploitativeAdaptation', 'vpip', 'betSizingPreference'],
    bestFor: 'both',
  },

  {
    naming: {
      id: 'fundamentals-coach',
      archetypeName: 'Fundamentals-First Study Model',
      archetypeTagline: 'Plays textbook, explains itself clearly, and never takes a thin gamble.',
      isCourseDerived: true,
    },
    traits: makeTraits({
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
    }),
    learnFrom: [
      'A disciplined, fundamentals-first style. Every other style here departs from it.',
      'How seat, price and stack size, used consistently, make a solid strategy with few reads.',
      'Why a steady, readable style is a fair place to start. It can be exploited, but it is sound often enough to learn from.',
    ],
    styleNotes: [
      // `exploitativeAdaptation` is 0.30, so the note may not say it never adapts.
      // `assertStyleNotesMatchTraits` refuses that wording.
      'Tight and aware of position.',
      'Bets one size almost always, but a slightly bigger bet usually means a stronger hand.',
      'Barely adapts to you: 0.30 on that trait, and not at all at the Educational setting.',
    ],
    counterStrategy: [
      'Learn its habits early. It barely adapts, so what you learn keeps working.',
      'Raise its blinds, and play more hands when you act after it. It folds often.',
      'Do not expect many bluffs. When it bets big on the river, fold your middling hands.',
    ],
    modelBasis:
      'Design parameters representing general, widely taught fundamentals — position, pot odds, stack depth, disciplined ranges. It does not reproduce or summarise any particular course, book or proprietary material.',
    signatureTraits: ['sizingVariance', 'exploitativeAdaptation', 'positionSensitivity'],
    bestFor: 'both',
  },

  // A pure archetype with no attribution, showing that the traits do the teaching, not the names.
  {
    naming: {
      id: 'calling-station',
      archetypeName: 'Passive Calling Station',
      archetypeTagline: 'Calls far too much and almost never raises. Beatable, and instructive.',
    },
    traits: makeTraits({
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
    }),
    // Measured on five flop spots, 30 seeds. Lowest raw fold weight of the twelve and the most
    // calls (32-81% against 13-39%). It still folds as often as mid-field, because `continueAppetite` in
    // `policy.ts` is the same for every profile and aggressive profiles raise instead of folding. On
    // `pricedFoldToBetFrequency` it folds second-most, 0.275 over 8,000 hands. Letting the trait move the
    // continue threshold would fit a number to the answer. The strings claim only what the model does.
    learnFrom: [
      'Against a wide, passive caller, bet more of your good hands: much of what calls you is worse.',
      'How to spot a passive opponent from its actions within a few hands.',
      'Fold equity is the value a bluff gets from folds alone. Measure it rather than assume it.',
    ],
    styleNotes: [
      'Calls about 6 bets in 10 after the flop, more than any style here, and rarely raises.',
      'Barely changes its play from seat to seat.',
      'Its rare bets are not always strong: about 1 in 3 had no pair in the lab’s test run.',
    ],
    counterStrategy: [
      'Bet your good hands on every round, and bet bigger. It will pay.',
      'A pot-sized bluff needs it to fold 5 times in 10. In the lab’s test run it folded to about 3 in 10 pot-sized bets after the flop.',
      'Do not fold a good hand just because it bet.',
    ],
    modelBasis: ARCHETYPE_BASIS,
    signatureTraits: ['aggressionFrequency', 'foldToPressure', 'pfrShareOfVpip'],
    bestFor: 'both',
  },
];

/**
 * Wordings that claim a profile ignores what it has seen. Matched case-insensitively against every
 * learner-facing string. A phrasing backstop, not a proof.
 */
const NO_ADAPTATION_CLAIMS: readonly string[] = [
  'does not adapt',
  'never adapts',
  'no reads at all',
  'does not adjust to you',
  'ignores what you',
];

/**
 * A note may not claim the model ignores you unless `exploitativeAdaptation` is 0. `profileCard` renders
 * the sentence beside the axis, so the card must not contradict itself. Runs at load time.
 * The trait is the subject, not the difficulty. Every profile ignores you at `educational`.
 */
function assertStyleNotesMatchTraits(profile: StrategyProfile): void {
  if (profile.traits.exploitativeAdaptation === 0) return;
  for (const [field, strings] of [
    ['learnFrom', profile.learnFrom],
    ['styleNotes', profile.styleNotes],
    ['counterStrategy', profile.counterStrategy],
  ] as const) {
    for (const text of strings) {
      const lowered = text.toLowerCase();
      for (const claim of NO_ADAPTATION_CLAIMS) {
        if (lowered.includes(claim)) {
          throw new ProfileError(
            `profile "${profile.naming.id}" ${field} claims "${claim}", but its ` +
              `exploitativeAdaptation trait is ${profile.traits.exploitativeAdaptation} and ` +
              'profileCard renders the sentence and the axis in the same object. Set the trait to 0 ' +
              'or say what the number actually means.',
          );
        }
      }
    }
  }
}

/**
 * The card, the trait captions and the difficulty descriptions are what a learner reads. They use
 * the same phrase list as the lessons, so one surface cannot say what another refuses.
 */
function refuseLearnerLanguage(where: string, text: string): void {
  const violations = learnerLanguageViolations(text);
  if (violations.length === 0) return;
  const why = violations.map((violation) => violation.why).join(', ');
  throw new ProfileError(`${where}: ${why} — ${JSON.stringify(text.slice(0, 160))}`);
}

/** Every string `profileCard` can put in front of a learner for this profile. */
export function profileReaderTexts(profile: StrategyProfile): readonly string[] {
  const texts = [
    profile.naming.archetypeName,
    profile.naming.archetypeTagline,
    profile.modelBasis,
    ...profile.learnFrom,
    ...profile.styleNotes,
    ...profile.counterStrategy,
  ];
  if (profile.naming.attributedName !== undefined) texts.push(profile.naming.attributedName);
  return texts;
}

/**
 * Trait captions, difficulty descriptions and the disclaimers render on the same screens as the
 * profile. They are not fields of `StrategyProfile`, and they are scanned with it.
 */
export function sharedProfileReaderTexts(): readonly string[] {
  const texts: string[] = [];
  for (const key of TRAIT_KEYS) texts.push(TRAIT_LABELS[key], TRAIT_DESCRIPTIONS[key]);
  for (const id of DIFFICULTIES) {
    texts.push(DIFFICULTY_SETTINGS[id].label, DIFFICULTY_SETTINGS[id].description);
  }
  texts.push(UNIVERSAL_DISCLAIMER, ATTRIBUTION_DISCLAIMER, COURSE_PROFILE_DISCLAIMER);
  return texts;
}

function assertSharedProfileCopy(): void {
  const texts = sharedProfileReaderTexts();
  if (texts.length === 0) throw new ProfileError('shared profile copy is empty');
  for (const text of texts) refuseLearnerLanguage('shared profile copy', text);
}

/**
 * Validates the profile set at module load. Exported so a test can run the real guard on a broken
 * profile. Not re-exported from `index.ts`.
 */
export function validateProfiles(profiles: readonly StrategyProfile[]): readonly StrategyProfile[] {
  const ids = new Set<string>();
  for (const profile of profiles) {
    if (ids.has(profile.naming.id)) throw new ProfileError(`duplicate profile id "${profile.naming.id}"`);
    ids.add(profile.naming.id);

    if (profile.learnFrom.length < 2) {
      throw new ProfileError(`profile "${profile.naming.id}" needs at least 2 learnFrom entries`);
    }
    if (profile.counterStrategy.length < 2) {
      throw new ProfileError(`profile "${profile.naming.id}" needs at least 2 counterStrategy entries`);
    }
    if (profile.modelBasis === '') {
      throw new ProfileError(`profile "${profile.naming.id}" must state where its parameters came from`);
    }

    // The impersonation guard runs at load time, so a profile that impersonates cannot be imported.
    for (const [field, strings] of [
      ['learnFrom', profile.learnFrom],
      ['styleNotes', profile.styleNotes],
      ['counterStrategy', profile.counterStrategy],
      ['modelBasis', [profile.modelBasis]],
      ['archetypeTagline', [profile.naming.archetypeTagline]],
    ] as const) {
      for (const text of strings) {
        assertNoImpersonation(text, `profile "${profile.naming.id}" ${field}`);
      }
    }

    assertStyleNotesMatchTraits(profile);
    const readerTexts = profileReaderTexts(profile);
    if (readerTexts.length === 0) {
      throw new ProfileError(`profile "${profile.naming.id}" has no reader-facing text`);
    }
    for (const text of readerTexts) refuseLearnerLanguage(`profile "${profile.naming.id}"`, text);
  }
  return profiles;
}

export const PROFILES: readonly StrategyProfile[] = validateProfiles(PROFILE_LIST);

assertSharedProfileCopy();

export function profileById(id: string): StrategyProfile | null {
  return PROFILES.find((profile) => profile.naming.id === id) ?? null;
}

export function requireProfile(id: string): StrategyProfile {
  const profile = profileById(id);
  if (profile === null) {
    throw new ProfileError(`unknown profile "${id}". Known: ${PROFILES.map((p) => p.naming.id).join(', ')}`);
  }
  return profile;
}

export interface ProfileCard {
  readonly id: string;
  readonly disclosure: ProfileDisclosure;
  readonly traits: Traits;
  readonly learnFrom: readonly string[];
  readonly styleNotes: readonly string[];
  readonly counterStrategy: readonly string[];
  readonly modelBasis: string;
  readonly signatureTraits: readonly TraitKey[];
  readonly bestFor: StrategyProfile['bestFor'];
}

/** Everything the selector needs to render one profile, disclaimers included. */
export function profileCard(profile: StrategyProfile, mode: NamingMode): ProfileCard {
  return {
    id: profile.naming.id,
    disclosure: profileDisclosure(profile.naming, mode),
    traits: profile.traits,
    learnFrom: profile.learnFrom,
    styleNotes: profile.styleNotes,
    counterStrategy: profile.counterStrategy,
    modelBasis: profile.modelBasis,
    signatureTraits: profile.signatureTraits,
    bestFor: profile.bestFor,
  };
}

/** Muting pulls each trait towards the baseline, not 0.5, so a muted profile still leans its own way. */
export function expressTraits(profile: StrategyProfile, difficulty: Difficulty): Traits {
  const settings = DIFFICULTY_SETTINGS[difficulty];
  const baseline = baselineTraits();
  const expression = settings.traitExpression;
  const out: Record<string, number> = {};
  for (const key of Object.keys(profile.traits) as TraitKey[]) {
    const target = profile.traits[key];
    const base = baseline[key];
    out[key] = base + (target - base) * expression;
  }
  if (!settings.adaptationEnabled) out['exploitativeAdaptation'] = 0;
  return makeTraits(out as Partial<Traits>, `${profile.naming.id} @ ${difficulty}`);
}

/** Pairwise trait distance. Tests use it to assert the set spans a real range of styles. */
export function profileDiversity(): {
  readonly pairs: number;
  readonly minDistance: number;
  readonly meanDistance: number;
  readonly closestPair: readonly [string, string];
} {
  let min = Number.POSITIVE_INFINITY;
  let total = 0;
  let pairs = 0;
  let closest: [string, string] = ['', ''];
  for (let i = 0; i < PROFILES.length; i++) {
    for (let j = i + 1; j < PROFILES.length; j++) {
      const left = PROFILES[i];
      const right = PROFILES[j];
      if (left === undefined || right === undefined) continue;
      const distance = traitDistance(left.traits, right.traits);
      total += distance;
      pairs += 1;
      if (distance < min) {
        min = distance;
        closest = [left.naming.id, right.naming.id];
      }
    }
  }
  return { pairs, minDistance: min, meanDistance: total / pairs, closestPair: closest };
}

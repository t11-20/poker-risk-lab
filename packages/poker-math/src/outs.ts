/**
 * Classifies every card that can come next as a clean out, a dirty out or neither, against the
 * opponent's range, with hero's equity once it lands and a sentence saying why.
 * clean is equityAfter >= cleanThreshold (0.90), dirty is > aheadThreshold (0.50), neutral is the rest;
 * for a hand not ahead, a card is neutral too unless it raises equity.
 * The thresholds are a modelling choice, so they are parameters and every result names them.
 * Only the next card counts as an out. Equity is exact, from one enumeration of every run-out.
 * A hand ahead on the board as it stands has no outs count, so the result carries `refusal` and its
 * sentences stop saying "outs". `totalOuts` stays clean + dirty, because zero would read as drawing dead.
 */

import {
  type Card,
  cardsToString,
  cardToString,
  categoryOf,
  DECK_SIZE,
  describeAmong,
  evaluate,
  HAND_CATEGORY,
  HAND_CATEGORY_NAMES,
  type HandCategory,
  type HandScore,
  isCard,
  remainingDeck,
} from '@prl/poker-engine';
import { type Combo, comboCountOf, comboToString, type ParsedRange } from './ranges.ts';

export class OutsError extends Error {
  override readonly name = 'OutsError';
}

export type OutClassification = 'clean' | 'dirty' | 'neutral';

/**
 * Hero's made hand against the opponent's combinations on the board as it stands: ahead when it beats
 * more than it loses to, behind when it loses to more, level otherwise. Equity cannot decide it, because
 * jack high against aces is 56%.
 */
export type OutsStanding = 'ahead' | 'level' | 'behind';

export function outsStandingFor(beaten: number, lost: number): OutsStanding {
  if (beaten > lost) return 'ahead';
  return lost > beaten ? 'behind' : 'level';
}

/** Why this result carries no outs count: only a hand ahead now has none. */
export type OutsCountRefusal = {
  readonly kind: 'already-ahead';
  /** Hero's equity before any card arrives. Not the test: a hand can be ahead now and still the underdog. */
  readonly equityNow: number;
  /** The opponent's combinations hero's made hand beats, and ties, on the board as it stands. */
  readonly beaten: number;
  readonly tied: number;
  readonly combos: number;
};

export function outsCountRefusalFor(
  beaten: number,
  tied: number,
  combos: number,
  equityNow: number,
): OutsCountRefusal | null {
  if (outsStandingFor(beaten, combos - beaten - tied) !== 'ahead') return null;
  return { kind: 'already-ahead', equityNow, beaten, tied, combos };
}

export interface CardOutcome {
  readonly card: Card;
  /** The card as a player would write it, e.g. "Th". */
  readonly label: string;
  readonly classification: OutClassification;
  /** Hero's equity once this card lands, 0..1. */
  readonly equityAfter: number;
  /** Hero's equity on the current board. The same for every card in one result. */
  readonly equityBefore: number;
  /** Why it is clean, dirty or neutral, in plain language. */
  readonly note: string;
}

export interface OutsResult {
  readonly clean: readonly CardOutcome[];
  readonly dirty: readonly CardOutcome[];
  readonly neutral: readonly CardOutcome[];
  readonly cleanCount: number;
  readonly dirtyCount: number;
  /** `cleanCount + dirtyCount`. A number of outs only while `refusal` is null. */
  readonly totalOuts: number;
  /** Why the counts above are not outs, or `null` when they are. */
  readonly refusal: OutsCountRefusal | null;
  /** `refusal` is set exactly when this is `'ahead'`. */
  readonly standing: OutsStanding;
  /** The opponent's combinations hero's made hand beats, ties and loses to now, which decide `standing`. */
  readonly versusNow: {
    readonly beaten: number;
    readonly tied: number;
    readonly lost: number;
    readonly combos: number;
  };
  readonly equityNow: number;
  /** Candidate cards actually evaluated. */
  readonly cardsConsidered: number;
  readonly explanation: string;
  readonly assumptions: readonly string[];
  readonly method: 'exact-per-card';
}

export interface OutsInput {
  /** Exactly 2 cards. */
  readonly heroCards: readonly Card[];
  /** 3 cards (flop) or 4 cards (turn). */
  readonly board: readonly Card[];
  /** A single known hand or a whole range. The counts depend on which. */
  readonly opponent: ParsedRange;
  /** A short name for the range, said in place of its notation where a caller already lists that. */
  readonly opponentName?: string;
  readonly deadCards?: readonly Card[];
  /** Equity at or above this makes a card clean. Default 0.90. */
  readonly cleanThreshold?: number;
  /**
   * Equity above this makes a card an out at all, so a heads-up split at 0.50 is not one. Default 0.50.
   * A hand not ahead also needs the card to raise its equity, or a favourite counts the cards that hurt it.
   */
  readonly aheadThreshold?: number;
}

export const DEFAULT_CLEAN_THRESHOLD = 0.9;
export const DEFAULT_AHEAD_THRESHOLD = 0.5;

/** Tolerance for the "did this card help the range" comparison of two fractions. */
const SHARE_EPSILON = 1e-9;

function formatPercent(value: number): string {
  // One decimal below 10% so a 4-out draw does not render as a flat "9%".
  const digits = value > 0 && value < 0.1 ? 1 : 0;
  return `${(value * 100).toFixed(digits)}%`;
}

function pluralCombos(count: number): string {
  return count === 1 ? '1 combination' : `${count} combinations`;
}

/** True for the categories English wants an article in front of, "a flush" but "two pair". */
function takesArticle(category: HandCategory): boolean {
  switch (category) {
    case HAND_CATEGORY.pair:
    case HAND_CATEGORY.straight:
    case HAND_CATEGORY.flush:
    case HAND_CATEGORY.fullHouse:
    case HAND_CATEGORY.straightFlush:
      return true;
    default:
      return false;
  }
}

function categoryLabel(category: HandCategory): string {
  const name = HAND_CATEGORY_NAMES[category];
  if (name === undefined) throw new OutsError(`unknown hand category ${category}`);
  return takesArticle(category) ? `a ${name}` : name;
}

/** "a flush, ace high" or "two pair, sixes and fives"; deeper where a hand in `shown` shares that text. */
function handPhrase(score: HandScore, shown: readonly HandScore[] = []): string {
  const text = describeAmong(score, shown);
  return takesArticle(categoryOf(score)) ? `a ${text}` : text;
}

/** What can still beat a made hand of this category, for the run-down warning on a flop card. */
function whatStillBeats(category: HandCategory): string {
  switch (category) {
    case HAND_CATEGORY.highCard:
      return 'any pair and up';
    case HAND_CATEGORY.pair:
      return 'a bigger pair, two pair and up';
    case HAND_CATEGORY.twoPair:
      return 'a bigger two pair, a set and up';
    case HAND_CATEGORY.threeOfAKind:
      return 'a bigger set, a straight and up';
    case HAND_CATEGORY.straight:
      return 'a bigger straight, a flush and up';
    case HAND_CATEGORY.flush:
      return 'a bigger flush, a full house and up';
    case HAND_CATEGORY.fullHouse:
      return 'a bigger full house, four of a kind and up';
    case HAND_CATEGORY.fourOfAKind:
      return 'a bigger four of a kind or a straight flush';
    default:
      return 'a bigger straight flush';
  }
}

function capitalise(text: string): string {
  const first = text.slice(0, 1);
  return `${first.toUpperCase()}${text.slice(1)}`;
}

/** The combinations of `combos` that none of `blocked` makes impossible. */
function legalCombos(combos: readonly Combo[], blocked: readonly Card[]): Combo[] {
  const seen = new Set<Card>(blocked);
  return combos.filter((combo) => !seen.has(combo[0]) && !seen.has(combo[1]));
}

interface CategoryCount {
  readonly category: HandCategory;
  readonly combos: number;
}

/**
 * How the opponent's possible hands compare to hero's on one board at that moment. On four cards
 * this differs from equity, which is what makes a dirty out dirty.
 */
interface Standing {
  readonly combos: number;
  readonly heroScore: HandScore;
  readonly heroCategory: HandCategory;
  readonly heroPhrase: string;
  readonly ahead: number;
  readonly tied: number;
  readonly behind: number;
  /** The categories those beating combinations make, strongest first. */
  readonly beaters: readonly CategoryCount[];
  /** Set only when the range has collapsed to one combination. */
  readonly soleOpponent: { readonly label: string; readonly score: HandScore } | null;
}

function standingAt(heroCards: readonly Card[], board: readonly Card[], combos: readonly Combo[]): Standing {
  const heroScore = evaluate([...heroCards, ...board]);
  const byCategory = new Map<HandCategory, number>();
  let ahead = 0;
  let tied = 0;
  let behind = 0;
  let soleOpponent: Standing['soleOpponent'] = null;

  for (const combo of combos) {
    const score = evaluate([combo[0], combo[1], ...board]);
    if (combos.length === 1) {
      soleOpponent = { label: comboToString(combo), score };
    }
    if (score > heroScore) {
      behind += 1;
      const category = categoryOf(score);
      byCategory.set(category, (byCategory.get(category) ?? 0) + 1);
    } else if (score === heroScore) {
      tied += 1;
    } else {
      ahead += 1;
    }
  }

  const beaters = [...byCategory.entries()]
    .map(([category, count]): CategoryCount => ({ category, combos: count }))
    .sort((left, right) => right.category - left.category);

  return {
    combos: combos.length,
    heroScore,
    heroCategory: categoryOf(heroScore),
    heroPhrase: handPhrase(heroScore),
    ahead,
    tied,
    behind,
    beaters,
    soleOpponent,
  };
}

/** "2 make a full house, 1 makes a flush". */
function describeBeaters(beaters: readonly CategoryCount[]): string {
  return beaters
    .map(
      (entry) => `${entry.combos} ${entry.combos === 1 ? 'makes' : 'make'} ${categoryLabel(entry.category)}`,
    )
    .join(', ');
}

/** Only a category change gets "gives you", so a kicker upgrade does not make a dead card sound useful. */
function heroHandClause(before: Standing, after: Standing, heroPhrase: string): string {
  if (after.heroCategory > before.heroCategory) return `gives you ${heroPhrase}`;
  return `leaves you with ${heroPhrase}`;
}

function soleOpponentClause(after: Standing, sole: NonNullable<Standing['soleOpponent']>): string {
  const phrase = handPhrase(sole.score, [after.heroScore]);
  if (after.behind > 0) return `but ${sole.label} has ${phrase}, which is better`;
  if (after.tied > 0) return `and ${sole.label} has the same hand, so you split the pot`;
  return `and beats ${sole.label}, which has ${phrase}`;
}

function rangeClause(after: Standing): string {
  if (after.behind === after.combos) {
    return `but all ${after.combos} combinations left in their range beat it (${describeBeaters(after.beaters)})`;
  }
  if (after.behind > 0) {
    return (
      `but ${after.behind} of the ${after.combos} combinations left in their range ` +
      `${after.behind === 1 ? 'beats' : 'beat'} it (${describeBeaters(after.beaters)})`
    );
  }
  if (after.tied > 0) {
    return `and beats ${after.ahead} of the ${after.combos} combinations, splitting with the other ${after.tied}`;
  }
  return `and beats all ${pluralCombos(after.combos)} left in their range`;
}

function riskSentence(after: Standing, equityAfter: number, boardComplete: boolean): string | null {
  if (boardComplete) return null;
  if (equityAfter >= 1) return 'No river card can change that';
  if (after.behind > 0) return null;
  return `With the river to come, ${whatStillBeats(after.heroCategory)} can still beat you`;
}

/** Stated only when the card raised the share of the range that beats hero, the counterfeit case. */
function rangeHelpSentence(before: Standing, after: Standing): string | null {
  const shareBefore = before.combos === 0 ? 0 : before.behind / before.combos;
  const shareAfter = after.combos === 0 ? 0 : after.behind / after.combos;
  if (shareAfter <= shareBefore + SHARE_EPSILON) return null;
  if (after.combos === 1 && before.combos === 1) {
    return 'They were behind before this card, so this card flipped it';
  }
  return (
    'This card helps them too: the combinations that beat you go from ' +
    `${before.behind} of ${before.combos} to ${after.behind} of ${after.combos}`
  );
}

function buildNote(args: {
  readonly before: Standing;
  readonly after: Standing;
  readonly equityAfter: number;
  readonly boardComplete: boolean;
}): string {
  const { before, after, equityAfter, boardComplete } = args;
  const sole = after.soleOpponent;
  const comparison = sole === null ? rangeClause(after) : soleOpponentClause(after, sole);
  // Described against the rival's hand too, so the two halves of one sentence never read the same.
  const heroPhrase = sole === null ? after.heroPhrase : handPhrase(after.heroScore, [sole.score]);
  const sentences = [capitalise(`${heroHandClause(before, after, heroPhrase)}, ${comparison}`)];

  const help = rangeHelpSentence(before, after);
  if (help !== null) sentences.push(help);
  const risk = riskSentence(after, equityAfter, boardComplete);
  if (risk !== null) sentences.push(risk);
  sentences.push(`Your equity after this card is ${formatPercent(equityAfter)}`);

  return `${sentences.join('. ')}.`;
}

interface ValidatedInput {
  readonly heroCards: readonly Card[];
  readonly board: readonly Card[];
  readonly deadCards: readonly Card[];
  readonly opponent: ParsedRange;
  readonly cleanThreshold: number;
  readonly aheadThreshold: number;
}

function assertCards(cards: readonly Card[], what: string): void {
  for (const card of cards) {
    if (!isCard(card)) {
      throw new OutsError(
        `${what} contains ${String(card)}, which is not a card id (expected an integer 0..51)`,
      );
    }
  }
}

function assertThreshold(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new OutsError(`${name} must be a fraction between 0 and 1, received ${String(value)}`);
  }
}

function validateInput(input: OutsInput): ValidatedInput {
  if (input.heroCards.length !== 2) {
    throw new OutsError(`computeOuts needs exactly 2 hero cards, received ${input.heroCards.length}`);
  }
  if (input.board.length !== 3 && input.board.length !== 4) {
    throw new OutsError(
      `computeOuts needs a flop (3 cards) or a turn (4 cards), received ${input.board.length}: ` +
        'with 5 cards there is no card left to come and no out to count, and with fewer than 3 ' +
        'there is no made hand to compare against',
    );
  }
  const deadCards = input.deadCards ?? [];
  assertCards(input.heroCards, "hero's hand");
  assertCards(input.board, 'the board');
  assertCards(deadCards, 'the dead cards');

  const seen = new Set<Card>();
  for (const card of [...input.heroCards, ...input.board, ...deadCards]) {
    if (seen.has(card)) {
      throw new OutsError(
        `${cardToString(card)} appears twice across hero's hand, the board and the dead cards`,
      );
    }
    seen.add(card);
  }

  const cleanThreshold = input.cleanThreshold ?? DEFAULT_CLEAN_THRESHOLD;
  const aheadThreshold = input.aheadThreshold ?? DEFAULT_AHEAD_THRESHOLD;
  assertThreshold(cleanThreshold, 'cleanThreshold');
  assertThreshold(aheadThreshold, 'aheadThreshold');
  if (aheadThreshold > cleanThreshold) {
    throw new OutsError(
      `aheadThreshold (${aheadThreshold}) must not exceed cleanThreshold (${cleanThreshold}): ` +
        'a card cannot need more equity to be an out than it needs to be a clean one',
    );
  }

  if (input.opponent.combos.length === 0) {
    throw new OutsError(
      `the opponent range "${input.opponent.notation}" holds no combinations, so there is nothing to ` +
        'compute outs against',
    );
  }

  // Reachable only with absurd dead cards, but it keeps the failure an OutsError, not an EquityError.
  const unseen = DECK_SIZE - input.heroCards.length - input.board.length - deadCards.length;
  if (unseen < 4) {
    throw new OutsError(
      `only ${unseen} cards are unseen after hero's hand, the board and ${deadCards.length} dead cards, ` +
        'which is not enough for a card to come, an opponent hand and a run-out (at least 4 are needed)',
    );
  }

  return {
    heroCards: input.heroCards,
    board: input.board,
    deadCards,
    opponent: input.opponent,
    cleanThreshold,
    aheadThreshold,
  };
}

interface EquityByNextCard {
  readonly now: number;
  /** Indexed by card id; NaN for a card no legal combination leaves room for. */
  readonly after: Float64Array;
  /** Indexed by card id: equity after it is above equity now, compared on the exact sums. */
  readonly raises: Uint8Array;
}

/**
 * Hero's equity now and after each next card, from one pass over every run-out. A two-card run-out is
 * the same board whichever card comes first, so on the flop it counts towards both. Heads-up a showdown
 * is worth 0, 1/2 or 1, so every sum is exact and divides to the figure `equity()` gives for that board.
 */
function equityByNextCard(
  heroCards: readonly Card[],
  board: readonly Card[],
  deadCards: readonly Card[],
  legal: readonly Combo[],
): EquityByNextCard {
  const deck = remainingDeck([...heroCards, ...board, ...deadCards]);
  const n = deck.length;
  const twoToCome = board.length === 3;
  const toCome: Card[] = twoToCome ? [0, 0] : [0];
  const mine: Card[] = [...heroCards, ...board, ...toCome];
  const theirs: Card[] = [0, 0, ...board, ...toCome];
  const first = mine.length - toCome.length;
  // Hero's score depends only on the run-out, so it is evaluated once per run-out, not once per combo.
  const heroScore = new Float64Array(twoToCome ? n * n : n);
  for (let i = 0; i < n; i++) {
    mine[first] = deck[i] ?? 0;
    if (!twoToCome) {
      heroScore[i] = evaluate(mine);
      continue;
    }
    for (let j = i + 1; j < n; j++) {
      mine[first + 1] = deck[j] ?? 0;
      heroScore[i * n + j] = evaluate(mine);
    }
  }

  const share = new Float64Array(DECK_SIZE);
  const trials = new Float64Array(DECK_SIZE);
  let shareNow = 0;
  let trialsNow = 0;
  for (const [a, b] of legal) {
    theirs[0] = a;
    theirs[1] = b;
    for (let i = 0; i < n; i++) {
      const turn = deck[i] ?? 0;
      if (turn === a || turn === b) continue;
      theirs[first] = turn;
      if (!twoToCome) {
        const score = evaluate(theirs);
        const won = (heroScore[i] ?? 0) > score ? 1 : heroScore[i] === score ? 0.5 : 0;
        share[turn] = (share[turn] ?? 0) + won;
        trials[turn] = (trials[turn] ?? 0) + 1;
        shareNow += won;
        trialsNow += 1;
        continue;
      }
      for (let j = i + 1; j < n; j++) {
        const river = deck[j] ?? 0;
        if (river === a || river === b) continue;
        theirs[first + 1] = river;
        const score = evaluate(theirs);
        const hero = heroScore[i * n + j] ?? 0;
        const won = hero > score ? 1 : hero === score ? 0.5 : 0;
        share[turn] = (share[turn] ?? 0) + won;
        share[river] = (share[river] ?? 0) + won;
        trials[turn] = (trials[turn] ?? 0) + 1;
        trials[river] = (trials[river] ?? 0) + 1;
        shareNow += won;
        trialsNow += 1;
      }
    }
  }
  const after = new Float64Array(DECK_SIZE);
  for (let card = 0; card < DECK_SIZE; card++) after[card] = (share[card] ?? 0) / (trials[card] ?? 0);
  return { now: shareNow / trialsNow, after, raises: raisesOf(share, trials, shareNow, trialsNow) };
}

/** Every sum is a multiple of a half, so the cross-multiplied comparison is exact where a quotient is not. */
function raisesOf(
  share: Float64Array,
  trials: Float64Array,
  shareNow: number,
  trialsNow: number,
): Uint8Array {
  const raises = new Uint8Array(DECK_SIZE);
  for (let card = 0; card < DECK_SIZE; card++) {
    raises[card] = (share[card] ?? 0) * trialsNow > shareNow * (trials[card] ?? 0) ? 1 : 0;
  }
  return raises;
}

function classify(
  equityAfter: number,
  cleanThreshold: number,
  aheadThreshold: number,
  counts: boolean,
): OutClassification {
  if (!counts) return 'neutral';
  if (equityAfter >= cleanThreshold) return 'clean';
  // Strict, because a card that only splits the pot leaves hero at exactly 0.5 and not in front.
  if (equityAfter > aheadThreshold) return 'dirty';
  return 'neutral';
}

/** Best cards first, then by card id, so a result is stable. */
function byStrengthThenCard(left: CardOutcome, right: CardOutcome): number {
  if (right.equityAfter !== left.equityAfter) return right.equityAfter - left.equityAfter;
  return left.card - right.card;
}

function describeOpponent(opponent: ParsedRange, legal: readonly Combo[], name?: string): string {
  const sole = legal.length === 1 ? legal[0] : undefined;
  if (sole !== undefined) return `exactly ${comboToString(sole)}`;
  return `${name ?? `"${opponent.notation}"`} (${pluralCombos(legal.length)} still possible)`;
}

/** "theirs" against one hand, else "6 of the 12 combinations". */
function ofTheirs(count: number, combos: number): string {
  return combos === 1 ? 'theirs' : `${count} of the ${combos} combinations`;
}

/** Hero's standing now in the words every sentence about it uses: "behind now", "tied now". */
export function standingPhraseOf(result: Pick<OutsResult, 'standing' | 'versusNow'>): string {
  return standingPhrase(result.standing, result.versusNow.tied, result.versusNow.combos);
}

function standingPhrase(standing: OutsStanding, tied: number, combos: number): string {
  if (standing === 'ahead') return 'already ahead';
  if (standing === 'behind') return 'behind now';
  return tied === combos ? 'tied now' : 'level with their range now';
}

/** Set wherever the standing needs saying: ahead, level, or behind but the favourite. */
function standingNote(args: {
  readonly standing: Standing;
  readonly outsStanding: OutsStanding;
  readonly equityNow: number;
  readonly aheadThreshold: number;
}): string | null {
  const { standing, outsStanding, equityNow, aheadThreshold } = args;
  const phrase = standingPhrase(outsStanding, standing.tied, standing.combos);
  const beats = ofTheirs(standing.ahead, standing.combos);
  if (outsStanding === 'ahead') {
    const loses =
      standing.combos === 1 ? '' : ` and loses to ${standing.behind === 0 ? 'none' : standing.behind}`;
    // Ahead is by the board as it stands, so a hand can be ahead and still the underdog.
    const odds =
      equityNow > 0.5
        ? ''
        : equityNow === 0.5
          ? ', at an even chance'
          : ', but the underdog with cards to come';
    const counted = aheadThreshold >= 0.5 ? 'after which you are the favourite' : 'that clear the bars above';
    return `Your hand beats ${beats} now${loses}, so it is ahead${odds}. The counts are cards ${counted}, not outs`;
  }
  // Strictly over a half, since "favourite" is false at an even chance.
  const favourite = equityNow > 0.5 ? ', but the favourite with cards to come' : '';
  if (outsStanding === 'behind') return favourite === '' ? null : `You are ${phrase}${favourite}`;
  if (standing.tied === standing.combos) return `You are ${phrase}${favourite}`;
  return `Your hand beats ${beats} now and loses to as many, so you are ${phrase}${favourite}`;
}

/** Refused, it still states both counts and says in the same sentence that neither is a number of outs. */
function countSentence(args: {
  readonly cleanCount: number;
  readonly dirtyCount: number;
  readonly cardsConsidered: number;
  readonly refusal: OutsCountRefusal | null;
  readonly aheadThreshold: number;
}): string {
  // Verbs and nouns agree with their counts. "1 are clean ... 1 outs" reached 9 of 36 Lab scenarios.
  const total = args.cleanCount + args.dirtyCount;
  const preamble =
    `Of the ${args.cardsConsidered} cards that can come next, ${args.cleanCount} ` +
    `${args.cleanCount === 1 ? 'is' : 'are'} clean and ${args.dirtyCount} ` +
    `${args.dirtyCount === 1 ? 'is' : 'are'} dirty`;
  if (args.refusal === null) return `${preamble}: ${total} ${total === 1 ? 'out' : 'outs'} in total`;
  const meaning =
    args.aheadThreshold === DEFAULT_AHEAD_THRESHOLD
      ? '. An out is a card that makes a hand not yet ahead the favourite, or more of one'
      : '';
  return `${preamble}. None of them is an out, because your hand is already ahead${meaning}`;
}

function buildExplanation(args: {
  readonly heroCards: readonly Card[];
  readonly board: readonly Card[];
  readonly opponentText: string;
  readonly standingNow: Standing;
  readonly note: string | null;
  readonly raises: string | null;
  readonly equityNow: number;
  readonly cleanCount: number;
  readonly dirtyCount: number;
  readonly cardsConsidered: number;
  readonly cleanThreshold: number;
  readonly aheadThreshold: number;
  readonly refusal: OutsCountRefusal | null;
}): string {
  const sentences = [
    `On ${cardsToString(args.board)} you hold ${cardsToString(args.heroCards)}: ${args.standingNow.heroPhrase}`,
    `That is ${formatPercent(args.equityNow)} equity against ${args.opponentText}`,
    countSentence({
      cleanCount: args.cleanCount,
      dirtyCount: args.dirtyCount,
      cardsConsidered: args.cardsConsidered,
      refusal: args.refusal,
      aheadThreshold: args.aheadThreshold,
    }),
    `Clean means at least ${formatPercent(args.cleanThreshold)} equity after the card. Dirty means ` +
      `above ${formatPercent(args.aheadThreshold)} but below ${formatPercent(args.cleanThreshold)}` +
      (args.aheadThreshold >= 0.5 ? ', so a card that only splits the pot is not an out' : ''),
  ];
  if (args.raises !== null) sentences.push(args.raises);
  if (args.note !== null) sentences.push(args.note);
  return `${sentences.join('. ')}.`;
}

function soleComboLabel(legal: readonly Combo[]): string {
  const sole = legal[0];
  if (sole === undefined) throw new OutsError('expected one remaining combination');
  return comboToString(sole);
}

function buildAssumptions(args: {
  readonly opponent: ParsedRange;
  readonly legalNow: readonly Combo[];
  readonly opponentHeld: readonly Card[];
  readonly cardsConsidered: number;
  readonly cleanThreshold: number;
  readonly aheadThreshold: number;
  readonly note: string | null;
  readonly raises: string | null;
  readonly skipped: readonly string[];
}): string[] {
  const notes: string[] = [];
  notes.push(
    args.legalNow.length === 1
      ? `The opponent is taken to hold exactly ${soleComboLabel(args.legalNow)}, a known hand rather than a range.`
      : `Each of the ${args.legalNow.length} combinations in "${args.opponent.notation}" counts as equally likely. A real opponent does not play every hand the same way, so this is an assumption, not a prediction.`,
  );
  notes.push(
    `"Clean" means at least ${formatPercent(args.cleanThreshold)} equity after the card, and "dirty" above ${formatPercent(args.aheadThreshold)} but below that. Both bars are a choice, not a rule of poker: move them and the counts move too.`,
  );
  if (args.raises !== null) notes.push(`${args.raises}.`);
  notes.push(
    'Equity after each card counts every remaining board exactly, so these figures have no sampling error.',
  );
  notes.push(
    'The hand is assumed to run to the river with no more betting. These are facts about cards, not the value of the spot.',
  );
  notes.push(
    'Only the next card counts as an out. A draw that needs both the turn and the river is not counted, though the equity figures include the river.',
  );
  // Counted from the notation's classes, because `parseRange` may already have removed blockers.
  const declared = comboCountOf(args.opponent);
  const blocked = declared - args.legalNow.length;
  if (args.legalNow.length > 1 && blocked > 0) {
    notes.push(
      `The opponent cannot hold a card you can see, so ${blocked} of the ${declared} combinations in "${args.opponent.notation}" are removed, leaving ${args.legalNow.length}.`,
    );
  }
  if (args.opponentHeld.length > 0) {
    notes.push(
      `The opponent's two known cards cannot come off the deck either, so ${args.cardsConsidered} cards are counted, not ${args.cardsConsidered + 2}.`,
    );
  }
  if (args.skipped.length > 0) {
    const cards = args.skipped.length === 1 ? 'card' : 'cards';
    notes.push(
      `${args.skipped.length} ${cards} (${args.skipped.join(', ')}) ${args.skipped.length === 1 ? 'is' : 'are'} left out of the count: every combination left in the range uses ${args.skipped.length === 1 ? 'it' : 'each of them'}.`,
    );
  }
  if (args.note !== null) notes.push(`${args.note}.`);
  return notes;
}

/** Pure and deterministic. Every figure comes from full enumeration. */
export function computeOuts(input: OutsInput): OutsResult {
  const checked = validateInput(input);
  const { heroCards, board, deadCards, opponent, cleanThreshold, aheadThreshold } = checked;

  const known: Card[] = [...heroCards, ...board, ...deadCards];
  const legalNow = legalCombos(opponent.combos, known);
  if (legalNow.length === 0) {
    throw new OutsError(
      `every combination in the opponent range "${opponent.notation}" uses a card hero can see, so the ` +
        'opponent cannot hold any hand in it — widen the range or check the dead cards',
    );
  }

  // A range down to one combination is a known hand, so its two cards cannot come off the deck.
  const sole = legalNow.length === 1 ? legalNow[0] : undefined;
  const opponentHeld: Card[] = sole === undefined ? [] : [sole[0], sole[1]];

  const equities = equityByNextCard(heroCards, board, deadCards, legalNow);
  const standingNow = standingAt(heroCards, board, legalNow);
  const standing = outsStandingFor(standingNow.ahead, standingNow.behind);
  const boardCompleteAfter = board.length === 4;

  const outcomes: CardOutcome[] = [];
  const skipped: string[] = [];

  for (const card of remainingDeck([...known, ...opponentHeld])) {
    const legalAfter = legalCombos(opponent.combos, [...known, card]);
    if (legalAfter.length === 0) {
      // Every hand the range can hold uses this card, so the card and the range cannot both be true.
      skipped.push(cardToString(card));
      continue;
    }
    const boardAfter = [...board, card];
    const equityAfter = equities.after[card] ?? Number.NaN;
    const standingAfter = standingAt(heroCards, boardAfter, legalAfter);
    outcomes.push({
      card,
      label: cardToString(card),
      classification: classify(
        equityAfter,
        cleanThreshold,
        aheadThreshold,
        standing === 'ahead' || equities.raises[card] === 1,
      ),
      equityAfter,
      equityBefore: equities.now,
      note: buildNote({
        before: standingNow,
        after: standingAfter,
        equityAfter,
        boardComplete: boardCompleteAfter,
      }),
    });
  }

  const sorted = [...outcomes].sort(byStrengthThenCard);
  const clean = sorted.filter((outcome) => outcome.classification === 'clean');
  const dirty = sorted.filter((outcome) => outcome.classification === 'dirty');
  const neutral = sorted.filter((outcome) => outcome.classification === 'neutral');

  // Decided once and carried on the result, so no consumer re-decides "ahead" from the equity.
  const refusal = outsCountRefusalFor(standingNow.ahead, standingNow.tied, standingNow.combos, equities.now);
  const note = standingNote({
    standing: standingNow,
    outsStanding: standing,
    equityNow: equities.now,
    aheadThreshold,
  });
  // Said only where it bites: below the bar, any card above the bar already raises equity.
  const raises =
    standing !== 'ahead' && equities.now > aheadThreshold
      ? `A card counts only if it also raises your equity above the ${formatPercent(equities.now)} it is now`
      : null;

  const explanation = buildExplanation({
    heroCards,
    board,
    opponentText: describeOpponent(opponent, legalNow, input.opponentName),
    standingNow,
    note,
    raises,
    equityNow: equities.now,
    cleanCount: clean.length,
    dirtyCount: dirty.length,
    cardsConsidered: outcomes.length,
    cleanThreshold,
    aheadThreshold,
    refusal,
  });

  return {
    clean,
    dirty,
    neutral,
    cleanCount: clean.length,
    dirtyCount: dirty.length,
    totalOuts: clean.length + dirty.length,
    refusal,
    standing,
    versusNow: {
      beaten: standingNow.ahead,
      tied: standingNow.tied,
      lost: standingNow.behind,
      combos: standingNow.combos,
    },
    equityNow: equities.now,
    cardsConsidered: outcomes.length,
    explanation,
    assumptions: buildAssumptions({
      opponent,
      legalNow,
      opponentHeld,
      cardsConsidered: outcomes.length,
      cleanThreshold,
      aheadThreshold,
      note,
      raises,
      skipped,
    }),
    method: 'exact-per-card',
  };
}

/**
 * The flat shape the Coach renders. `refusal` travels with the counts because flattening is where
 * "these are not outs" gets lost, so check it before printing `total` beside the word "outs".
 */
export function outsSummaryFor(result: OutsResult): {
  clean: number;
  dirty: number;
  total: number;
  refusal: OutsCountRefusal | null;
  standing: OutsStanding;
  cleanCards: string[];
  dirtyCards: string[];
  explanation: string;
} {
  return {
    clean: result.cleanCount,
    dirty: result.dirtyCount,
    total: result.totalOuts,
    refusal: result.refusal,
    standing: result.standing,
    cleanCards: result.clean.map((outcome) => outcome.label),
    dirtyCards: result.dirty.map((outcome) => outcome.label),
    explanation: result.explanation,
  };
}

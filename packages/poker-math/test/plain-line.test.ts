/**
 * The Coach's plain line: one hand-worked spot for each template with its exact words, then every line the
 * live table would show over random hands played in the engine. The river and flop sweep, where each row
 * can be paid out without the Coach, is in `properties/coach-grade.test.ts`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { learnerLanguageViolations } from '@prl/contracts';
import {
  type Action,
  applyAction,
  createDeterministicRandomForTests,
  type LegalAction,
  parseCards,
  redactFor,
  startHand,
} from '@prl/poker-engine';
import { buildCoachReport, type CoachAction, type CoachInput } from '../src/coach.ts';
import { coachInputFor } from '../src/coach-view.ts';
import { exactRange, parseRange } from '../src/ranges.ts';
import { intBetween, pick, sameHandsGapOf, seeded } from './properties/coach-grade-oracle.ts';
import {
  longestSentence,
  NEVER_SAID,
  PLAIN_TEMPLATES,
  type PlainFacts,
  readPlain,
} from './properties/plain-line-oracle.ts';
import { call, cardsOf, fold, HANDS, raiseTo, spotOf, viewAfter } from './support/live-preflop.ts';

const BOARD = '2c 7d 9h Js Kc';

interface Spot {
  readonly hero: string;
  /** Each opponent's known hand, chips in front and chips behind. */
  readonly villains: readonly (readonly [cards: string, committed: number, behind: number])[];
  readonly pot: number;
  readonly toCall: number;
  readonly stack: number;
  readonly board?: string;
  readonly more?: Partial<CoachInput>;
}

/** A river decision at a big blind of 10 where every hand is known, so each share is 0, 1 or a split. */
function riverInput({ hero, villains, pot, toCall, stack, board = BOARD, more = {} }: Spot): CoachInput {
  return {
    heroCards: parseCards(hero),
    board: parseCards(board),
    street: 'river',
    opponents: villains.map(([cards], seat) => ({
      label: `seat ${seat + 1}`,
      range: exactRange(parseCards(cards)),
    })),
    pot,
    contestablePot: pot,
    toCall,
    heroCommittedThisStreet: 0,
    heroStack: stack,
    opponentStacks: villains.map(([, committed, behind]) => ({ committedThisStreet: committed, behind })),
    bigBlind: 10,
    assumedFoldEquity: 0.35,
    ...more,
  };
}

const plainOf = (input: CoachInput): string => buildCoachReport(input).suggestion.plain;
const river = (spot: Spot): string => plainOf(riverInput(spot));
/** The villain holds one of these hands and calls with some of them, rather than folding at a stated rate. */
function ranged(spot: Spot, hands: readonly string[], more: Partial<CoachInput> = {}): CoachInput {
  const { assumedFoldEquity: _rate, ...input } = riverInput(spot);
  const combos = hands.flatMap((hand) => exactRange(parseCards(hand)).combos);
  const range = { notation: 'a short list', classes: [], combos, fractionOfAllHands: combos.length / 1326 };
  return { ...input, opponents: [{ label: 'villain', range }], ...more };
}

const ACES = 'Ah Ad';
const QUEENS = 'Qh Qd';
const THREES = '3c 3d';
const FOURS = '4c 4d';

describe('each template says its exact words where it holds', () => {
  it('folds: you win too rarely, or the pots together pay back too little', () => {
    // Threes never beat queens, so the 40 is lost.
    const spot = { hero: THREES, villains: [[QUEENS, 40, 0]], pot: 100, toCall: 40, stack: 40 } as const;
    assert.equal(river(spot), 'Fold. Calling costs 40 units and you win too rarely to pay for it.');
    assert.equal(
      river({ ...spot, villains: [[QUEENS, 1, 0]], pot: 21, toCall: 1, stack: 1, more: { bigBlind: 2 } }),
      'Fold. Calling costs 1 unit and you win too rarely to pay for it.',
    );
    // Queens win the 60 main pot from the short stack, and aces take the other 200: 60 back for 100.
    assert.equal(
      river({
        hero: QUEENS,
        villains: [
          [ACES, 100, 500],
          [THREES, 20, 0],
        ],
        pot: 120,
        toCall: 100,
        stack: 100,
      }),
      'Fold. Calling costs 100 units and wins back less than that on average.',
    );
  });

  it('folds a board that plays itself without saying you win too rarely, because you split every time', () => {
    // Three hands share the straight on the board: 100 for a third of the 240 pot is 80 back.
    const spot = riverInput({
      hero: THREES,
      villains: [
        [FOURS, 100, 0],
        ['5c 5d', 20, 1],
      ],
      pot: 140,
      toCall: 100,
      stack: 100,
      board: '8h 9c Td Jd Qs',
      more: {
        opponentStacks: [
          { committedThisStreet: 100, behind: 9 },
          { committedThisStreet: 100, behind: 9 },
        ],
      },
    });
    assert.equal(plainOf(spot), 'Fold. Calling costs 100 units and wins back less than that on average.');
  });

  it('calls: you win often enough, or the pots together pay back enough', () => {
    const spot = { hero: ACES, villains: [[QUEENS, 40, 0]], pot: 100, toCall: 40, stack: 400 } as const;
    assert.equal(river(spot), 'Call. It costs 40 units and you win often enough to pay for it.');
    assert.equal(
      river({ ...spot, stack: 40 }),
      'Call all in. It costs 40 units and you win often enough to pay for it.',
    );
    // The straight on the board splits the 140, so 40 gets 70 back and nobody wins.
    assert.equal(
      river({ ...spot, hero: THREES, villains: [[FOURS, 40, 0]], board: '8h 9c Td Jd Qs' }),
      'Call. It costs 40 units and wins back more than that on average.',
    );
  });

  it('checks: nothing else offered, a bet not worth more, a bet ahead on the fold guess alone', () => {
    const free = { villains: [[QUEENS, 0, 500]], pot: 100, toCall: 0, stack: 500 } as const;
    assert.equal(river({ ...free, hero: ACES, villains: [[QUEENS, 0, 0]] }), 'Check. It is free.');
    // Threes never win. A bet wins only when it folds out queens: 0.35 x 100 less 0.65 x the bet.
    assert.equal(
      river({ ...free, hero: THREES }),
      'Check. It is free. A bet does better only on a guess about how often they fold.',
    );
    assert.equal(
      river({ ...free, hero: THREES, more: { assumedFoldEquity: 0 } }),
      'Check. It is free, and a bet is not worth more here.',
    );
    assert.equal(
      river({
        ...free,
        hero: THREES,
        villains: [[QUEENS, 10, 500]],
        more: { assumedFoldEquity: 0, heroCommittedThisStreet: 10 },
      }),
      'Check. It is free, and a raise is not worth more here.',
    );
  });

  it('bets and raises: against a check, a call or a fold, and never against another size', () => {
    const free = { hero: ACES, villains: [[QUEENS, 0, 500]], pot: 100, toCall: 0, stack: 500 } as const;
    assert.equal(river(free), 'Bet 100. It is worth more than checking, even if you are called.');
    // Nobody folds, so every size carries no fold rate. The bar was once the larger bet the pot limit set aside.
    assert.equal(
      plainOf(ranged(free, [QUEENS], { wholeRangeContinues: true })),
      'Bet 100. It is worth more than checking, even if you are called.',
    );
    assert.equal(
      river({ ...free, villains: [[QUEENS, 40, 460]], toCall: 40, pot: 140 }),
      'Raise to 220. It is worth more than calling, even if you are called.',
    );
    // Sixes win half the time, so a called bet of any size is worth the same 50 as a check.
    assert.equal(
      plainOf(ranged({ ...free, hero: '6c 6d' }, [QUEENS, THREES], { assumedFoldEquity: 0.35 })),
      'Bet 10 to 100. It is worth no less than checking, even if you are called.',
    );
  });

  it('names no comparison where the table offers no check or call', () => {
    const spot = riverInput({
      hero: THREES,
      villains: [[QUEENS, 40, 500]],
      pot: 100,
      toCall: 40,
      stack: 500,
    });
    const only = (...legalActions: CoachAction[]) => plainOf({ ...spot, assumedFoldEquity: 0, legalActions });
    assert.equal(only('fold'), 'Fold. The table offers no check or call to compare it with.');
    assert.equal(only('fold', 'raise'), 'Fold. The table offers no check or call to compare it with.');
    assert.match(only('raise'), /^Raise to .+\. The table offers no check or call to compare it with\.$/u);
  });

  it('calls it close where two choices are under a quarter of a big blind apart, and says on what terms', () => {
    // Sixes beat one hand of two, so 38 for a 78 pot gets 39 back.
    const sixes = { hero: '6c 6d', villains: [[QUEENS, 38, 0]], pot: 40, toCall: 38, stack: 100 } as const;
    assert.equal(
      plainOf(ranged(sixes, [QUEENS, THREES])),
      'Close. Calling and folding are worth almost the same here. The reading leans to calling by 1.0 units.',
    );
    // Sixes beat two hands of five: 40 of the 100 for a check, and 0.4 x 120 less 10 for a bet of 10.
    const five = [QUEENS, ACES, 'Tc Td', THREES, FOURS];
    const free = { hero: '6c 6d', villains: [[QUEENS, 0, 500]], pot: 100, toCall: 0, stack: 500 } as const;
    assert.equal(
      plainOf(ranged(free, five, { assumedFoldEquity: 0.35 })),
      'Close. Checking and betting 10 are worth almost the same if the bet is called. ' +
        'The reading leans to checking by 2.0 units.',
    );
    // Threes fold to 30, so eights beat two of the four left: 30 for a check, and 0.5 x 120 less 30 for the bet.
    assert.equal(
      plainOf(
        ranged({ ...free, hero: '8c 8d', pot: 60 }, [QUEENS, ACES, '6c 6d', THREES, FOURS], { bigBlind: 30 }),
      ),
      'Close. Checking and betting 30 are worth almost the same against the hands that call the bet. ' +
        'The reading leans to checking by under 0.05 units.',
    );
  });

  it('says another choice could be worth more where it is ahead and rests on who calls', () => {
    // Aces win every showdown, but the smallest bet is twice the pot.
    const spot = { hero: ACES, villains: [[QUEENS, 0, 500]], pot: 5, toCall: 0, stack: 500 } as const;
    assert.equal(river(spot), 'Check. Betting 500 could be worth more, but that depends on who calls.');
  });

  it('says a sampled share leaves the reading open', () => {
    // As in `coach-confidence-cause.test.ts`: 300 x 0.3435 - 100 = 3.05, and folding is ahead at the low end.
    const short = riverInput({ hero: '7c 2d', villains: [], pot: 1_100, toCall: 1_000, stack: 100 });
    assert.equal(
      plainOf({
        ...short,
        board: [],
        street: 'preflop',
        opponents: [{ label: 'any hand', range: parseRange('random') }],
        contestablePot: 200,
        opponentStacks: [{ behind: 0, committedThisStreet: 1_000 }],
        bigBlind: 1,
        samples: 1_000,
        seed: 1,
      }),
      'Call all in, but it is not clear-cut. Your share is an estimate, and folding could be ahead.',
    );
  });

  it('says a fold turns on the players who have yet to match the bet', () => {
    // The board splits. Three ways, 40 buys 33.3 of the 100, or 46.7 of 140 if the last player pays 40 too.
    const spot = { hero: THREES, pot: 60, toCall: 40, stack: 500, board: '8h 9c Td Jd Qs' } as const;
    const bettor = [FOURS, 40, 500] as const;
    assert.equal(
      river({ ...spot, villains: [bettor, ['5c 5d', 0, 500]] }),
      'Folding is ahead if you count only the pot now. ' +
        'If the player yet to match the bet calls too, calling could pay.',
    );
    assert.equal(
      river({ ...spot, villains: [bettor, ['5c 5d', 0, 500], ['6c 6d', 0, 500]] }),
      'Folding is ahead if you count only the pot now. ' +
        'If the 2 players yet to match the bet call too, calling could pay.',
    );
  });

  it('limits a fold to the pot now where a short stack behind leaves the larger pot unpriced', () => {
    const spot = { hero: THREES, pot: 60, toCall: 40, stack: 500 } as const;
    const short = ['5c 5d', 0, 20] as const;
    assert.equal(
      river({ ...spot, villains: [[FOURS, 40, 500], short] }),
      'Fold. Calling costs 40 units. Counting only the pot now, you win too rarely to pay for it.',
    );
    assert.equal(
      river({ ...spot, villains: [[FOURS, 40, 500], short], board: '8h 9c Td Jd Qs' }),
      'Fold. Calling costs 40 units. Counting only the pot now, it wins back less than that on average.',
    );
    // Tens lose to the kings behind, and beat one of the bettor's two hands if the kings fold: a call then
    // gains 0.5 x 140 less 40. So the line may not say what happens when nobody else calls.
    const tens = riverInput({
      ...spot,
      hero: 'Th Ts',
      pot: 100,
      villains: [
        [ACES, 40, 500],
        ['Kh Ks', 0, 20],
      ],
    });
    const range = ranged({ ...spot, villains: [] }, ['9h 9d', ACES]).opponents[0]?.range;
    assert.ok(range !== undefined);
    assert.equal(
      plainOf({
        ...tens,
        board: parseCards('2c 5d 8h Jc Kd'),
        opponents: [{ label: 'bettor', range }, ...tens.opponents.slice(1)],
      }),
      'Fold. Calling costs 40 units. Counting only the pot now, you win too rarely to pay for it.',
    );
    // The same seat all in for less has nothing left to call with.
    assert.equal(
      river({
        ...spot,
        villains: [
          [FOURS, 40, 500],
          ['5c 5d', 20, 0],
        ],
      }),
      'Fold. Calling costs 40 units and wins back less than that on average.',
    );
  });

  it('names a later bet for a weak hand only while an opponent has units left to make one', () => {
    const spot = spotOf(viewAfter([call, call, call, raiseTo(20), fold]));
    // The limpers have 5 behind and owe 10, so whoever calls is all in, as the raiser is.
    const nobodyLeft = spot.opponentStacks.map((seat) => ({
      ...seat,
      behind: seat.committedThisStreet < 20 ? 5 : 0,
    }));
    let warned = 0;
    for (const { cards, label } of HANDS) {
      const input = coachInputFor({ ...spot, heroCards: cards, samples: 400 });
      if (/a later bet/u.test(plainOf(input))) warned += 1;
      assert.doesNotMatch(plainOf({ ...input, opponentStacks: nobodyLeft }), /a later bet/u, label);
    }
    assert.ok(warned > 0, 'no hand was warned with units behind');
  });

  it('never sets a line in doubt beside the highest confidence, however many big blinds ahead it is', () => {
    // 2,900 x 0.3476 less 1,000 is 8 big blinds of 1, and the 0.45 points of error are worth 13.
    const spot = riverInput({ hero: '7c 2d', villains: [], pot: 1_900, toCall: 1_000, stack: 1_000 });
    const { suggestion, equity } = buildCoachReport({
      ...spot,
      board: [],
      street: 'preflop',
      opponents: [{ label: 'any hand', range: parseRange('random') }],
      opponentStacks: [{ behind: 0, committedThisStreet: 1_000 }],
      bigBlind: 1,
      samples: 40_000,
      seed: 1,
    });
    assert.ok((equity.confidenceHalfWidthPoints ?? 9) < 0.75, 'a small sampling error');
    assert.match(suggestion.plain, /but it is not clear-cut/u);
    assert.equal(suggestion.confidence, 'moderate');
  });

  it('says a call is not clear-cut wherever the sampling error reaches the price, at any confidence', () => {
    const spot = spotOf(viewAfter([raiseTo(50), call, call, call, call]));
    const input = coachInputFor({ ...spot, heroCards: cardsOf('J5s'), samples: 2_000 });
    const { suggestion, equity, potOdds } = buildCoachReport(input);
    const reach = (equity.confidenceHalfWidthPoints ?? 0) / 100;
    assert.ok(Math.abs(equity.heroEquity - potOdds.breakEvenEquity) < reach, 'the price is inside the error');
    assert.equal(suggestion.confidence, 'moderate');
    assert.equal(
      suggestion.plain,
      'Call, but it is not clear-cut. Your share is an estimate, and folding could be ahead.',
    );
    assert.match(suggestion.reason, /At the low end of your share, .+ folding is ahead by/u);
  });

  it('says what the price leaves out for a weak hand before the flop', () => {
    const spot = spotOf(viewAfter([fold, fold, fold, raiseTo(20), fold]));
    assert.equal(
      plainOf(coachInputFor({ ...spot, heroCards: cardsOf('72o') })),
      'Call. The price is good, but a weak hand often folds to a later bet and wins less than your ' +
        'share suggests.',
    );
  });
});

const REACHED = new Map<string, number>();

/** What any line must hold to, and that its words are true of the report. */
function check(input: CoachInput, label: string): void {
  const report = buildCoachReport(input);
  const { plain } = report.suggestion;
  const [only] = input.opponentStacks;
  const ledger = {
    heroCommitted: input.heroCommittedThisStreet,
    heroStack: input.heroStack,
    toCall: input.toCall,
    bigBlind: input.bigBlind,
    winnablePot: input.contestablePot,
    opponents: input.opponentStacks.map(({ committedThisStreet, behind }) => ({
      committed: committedThisStreet,
      behind,
    })),
  };
  const headsUp = input.opponentStacks.length === 1 && only !== undefined && only.behind > 0;
  const { heroEquity } = report.equity;
  const facts: PlainFacts = {
    report,
    ledger,
    calledValue: (row) => {
      if (!headsUp) return null;
      const final = ledger.winnablePot + ledger.toCall + 2 * (row.cost - ledger.toCall);
      return Math.min(heroEquity, row.potShareIfCalled ?? heroEquity) * final - row.cost;
    },
    ...(headsUp ? { sameHandsGap: (reading, row) => sameHandsGapOf(ledger, heroEquity, reading, row) } : {}),
  };
  const { template, problem } = readPlain(facts);
  assert.equal(problem, null, label);
  assert.ok(longestSentence(plain) <= 25, `${label}: "${plain}"`);
  assert.doesNotMatch(plain, NEVER_SAID, label);
  assert.deepEqual(learnerLanguageViolations(plain), [], label);
  REACHED.set(template, (REACHED.get(template) ?? 0) + 1);
}

function randomAction(random: () => number, legal: readonly LegalAction[]): Action {
  const live = legal.filter(({ type }) => type !== 'fold' || random() < 0.35);
  const { type, minTo = 0, maxTo = 0 } = pick(random, live.length > 0 ? live : legal);
  if (type !== 'bet' && type !== 'raise') return { type };
  const cap = random() < 0.1 ? maxTo : Math.min(maxTo, minTo * 4);
  return { type, to: random() < 0.4 ? minTo : intBetween(random, minTo, cap) };
}

/** Plays one hand out with random stacks and actions, and hands over the input for each decision in it. */
function playHand(seed: number, visit: (input: CoachInput, label: string) => void): void {
  const random = seeded(seed);
  const seats = Array.from({ length: intBetween(random, 2, 6) }, (_, seat) => ({
    seat,
    playerId: `p${seat}`,
    stack: random() < 0.4 ? intBetween(random, 10, 150) : intBetween(random, 150, 2_000),
  }));
  let { state } = startHand({
    handId: `hand_${seed}`,
    roomId: 'room_plain',
    handNumber: 1,
    config: { smallBlind: 5, bigBlind: 10, ante: 0, maxSeats: 6, actionTimeoutSeconds: 30 },
    buttonSeat: 0,
    seats,
    random: createDeterministicRandomForTests(seed),
  });
  for (let step = 0; state.toAct !== null; step += 1) {
    const view = redactFor(state, { viewerSeat: state.toAct });
    const spot = { ...spotOf(view), samples: 400 };
    // The live 40% each takes over a second a decision to count on the river against three players.
    const percent = spot.street === 'river' && spot.opponents.length > 1 ? 5 : 40;
    const range = { kind: 'topPercent', percent } as const;
    const opponents = spot.opponents.map((opponent) => ({ ...opponent, range }));
    visit(coachInputFor({ ...spot, opponents }), `seed ${seed}, decision ${step}`);
    state = applyAction(state, state.toAct, randomAction(random, view.legalActions)).state;
  }
}

const HANDS_PLAYED = 100;
/** The engine deals the board out once nobody can bet, and always offers a check or a call. An exact tie is rare. */
const OFF_THE_TABLE = ['nothing to compare', 'check, nothing else offered', 'sized, worth no less'];
const PREFLOP_LINES: readonly (readonly Action[])[] = [
  [],
  [fold, call, call, call],
  [fold, fold, fold, raiseTo(20)],
  [fold, fold, fold, raiseTo(20), fold],
  [fold, raiseTo(30), raiseTo(90), fold],
  [fold, fold, fold, fold, raiseTo(30)],
];

describe('every line the live table can show is true, short and claims nothing', () => {
  it('before the flop, with every starting hand', () => {
    for (const actions of PREFLOP_LINES) {
      const spot = spotOf(viewAfter(actions));
      for (const { label, cards } of HANDS) {
        check(coachInputFor({ ...spot, heroCards: cards, samples: 400 }), `${label} after ${actions.length}`);
      }
    }
  });

  it(`at every decision of ${HANDS_PLAYED} random hands (seeds 1..${HANDS_PLAYED})`, () => {
    let decisions = 0;
    for (let seed = 1; seed <= HANDS_PLAYED; seed += 1) {
      playHand(seed, (input, label) => {
        check(input, label);
        decisions += 1;
      });
    }
    assert.ok(decisions >= HANDS_PLAYED * 3, `${decisions} decisions`);
  });

  it('reached every template the engine can lead to', (t) => {
    t.diagnostic(JSON.stringify(Object.fromEntries(REACHED)));
    for (const template of PLAIN_TEMPLATES) {
      if (OFF_THE_TABLE.includes(template)) continue;
      assert.ok((REACHED.get(template) ?? 0) >= 1, `${template} was never reached`);
    }
  });
});

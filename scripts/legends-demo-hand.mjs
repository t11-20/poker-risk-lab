import { parseCard, rankIndexOf, suitIndexOf } from '../packages/poker-engine/src/index.ts';
import { classOfCombo, parseRange, topPercentRange } from '../packages/poker-math/src/index.ts';

const HEART_SUIT = suitIndexOf(parseCard('Ah'));
const TOP_35 = topPercentRange(35).notation;

// Each category in the published label must contribute at least one live combination.
export function namedDemoRange(liveCombos, categories, source) {
  const matching = new Set();
  const names = Object.keys(categories);
  for (const [name, includes] of Object.entries(categories)) {
    const matches = liveCombos.filter(includes);
    if (matches.length === 0) throw new Error(`demo range category "${name}" is empty in ${source}`);
    for (const combo of matches) matching.add(combo);
  }
  const combos = liveCombos.filter((combo) => matching.has(combo));
  const label = new Intl.ListFormat('en-GB', { type: 'conjunction' }).format(names);
  return {
    notation: `${label} from ${source}`,
    classes: [...new Map(combos.map((combo) => [classOfCombo(combo).label, classOfCombo(combo)])).values()],
    combos,
    fractionOfAllHands: combos.length / 1326,
  };
}

function pairOrBetter(combo, board) {
  const boardRanks = new Set(board.map((card) => rankIndexOf(card)));
  return (
    rankIndexOf(combo[0]) === rankIndexOf(combo[1]) ||
    boardRanks.has(rankIndexOf(combo[0])) ||
    boardRanks.has(rankIndexOf(combo[1]))
  );
}

function flushDraw(combo) {
  return suitIndexOf(combo[0]) === HEART_SUIT && suitIndexOf(combo[1]) === HEART_SUIT;
}

function setOnBoard(combo, board) {
  return (
    rankIndexOf(combo[0]) === rankIndexOf(combo[1]) &&
    board.some((card) => rankIndexOf(card) === rankIndexOf(combo[0]))
  );
}

function twoPairOnBoard(combo, board) {
  const boardRanks = new Set(board.map((card) => rankIndexOf(card)));
  const [first, second] = combo.map(rankIndexOf);
  return first !== second && boardRanks.has(first) && boardRanks.has(second);
}

export function demoOpponentRange(street, heroCards, board) {
  if (street === 'preflop') {
    return {
      ...parseRange(TOP_35, [...heroCards, ...board]),
      notation: 'the top 35% of hands, as ordered by the measured strength table',
    };
  }
  if (street === 'flop') {
    return namedDemoRange(
      parseRange(TOP_35, [...heroCards, ...board]).combos,
      { pairs: (combo) => pairOrBetter(combo, board), 'heart flush draws': flushDraw },
      'the top 35% of hands',
    );
  }
  if (street === 'turn') {
    const flopRange = demoOpponentRange('flop', heroCards, board.slice(0, 3));
    const boardCards = new Set(board);
    return namedDemoRange(
      flopRange.combos.filter((combo) => combo.every((card) => !boardCards.has(card))),
      {
        sets: (combo) => setOnBoard(combo, board),
        'two pair': (combo) => twoPairOnBoard(combo, board),
        'heart flush draws': flushDraw,
      },
      'the flop-continuing range',
    );
  }
  throw new Error(`the demo comparison has no ${street} decision to analyse`);
}

export function demoStoredHand() {
  // Written as rows rather than replayed here, so the comparison builder's own pot cross-check is
  // part of the control. The fixed deck's proof is irrelevant to a post-hand comparison.
  return {
    hand: {
      id: 'hand_9f4c2ab7',
      room_id: 'room_legend_demo',
      hand_number: 12,
      board: ['Kd', '7h', '2h', 'Ts', '3d'],
      result: {
        endedByFold: false,
        pots: [{ index: 0, amount: 800, eligibleSeats: [0, 1] }],
        awards: [{ potIndex: 0, seat: 1 }],
      },
      started_at: '2026-08-17T14:26:23.974Z',
      completed_at: '2026-08-17T14:27:23.974Z',
      button_seat: 0,
      config: { smallBlind: 10, bigBlind: 20, ante: 0, maxSeats: 2, actionTimeoutSeconds: 30 },
      commitment_root: '0'.repeat(64),
      commitment_context: 'room_legend_demo:12:hand_9f4c2ab7',
      street: 'complete',
      reveal: null,
      random_source_kind: 'fixed-deck-scenario',
    },
    seats: [
      {
        seat: 0,
        user_id: 'usr-demo-learner',
        display_name: 'You',
        is_bot: false,
        starting_stack: 400,
        hole_cards: ['Ah', 'Kh'],
        net_result: -400,
        status: 'allIn',
        showed_down: true,
      },
      {
        seat: 1,
        user_id: 'usr-demo-legend',
        display_name: 'Patient Positional Technician',
        is_bot: true,
        starting_stack: 400,
        hole_cards: ['7c', '7d'],
        net_result: 400,
        status: 'allIn',
        showed_down: true,
      },
    ],
    actions: [
      {
        sequence: 1,
        street: 'preflop',
        seat: 0,
        action_type: 'raise',
        action_to: 60,
        amount_paid: 50,
        bet_level_after: 60,
        pot_after: 80,
        was_automatic: false,
        automatic_reason: null,
      },
      {
        sequence: 2,
        street: 'preflop',
        seat: 1,
        action_type: 'call',
        action_to: null,
        amount_paid: 40,
        bet_level_after: 60,
        pot_after: 120,
        was_automatic: false,
        automatic_reason: null,
      },
      {
        sequence: 3,
        street: 'flop',
        seat: 1,
        action_type: 'check',
        action_to: null,
        amount_paid: 0,
        bet_level_after: 0,
        pot_after: 120,
        was_automatic: false,
        automatic_reason: null,
      },
      {
        sequence: 4,
        street: 'flop',
        seat: 0,
        action_type: 'bet',
        action_to: 90,
        amount_paid: 90,
        bet_level_after: 90,
        pot_after: 210,
        was_automatic: false,
        automatic_reason: null,
      },
      {
        sequence: 5,
        street: 'flop',
        seat: 1,
        action_type: 'call',
        action_to: null,
        amount_paid: 90,
        bet_level_after: 90,
        pot_after: 300,
        was_automatic: false,
        automatic_reason: null,
      },
      {
        sequence: 6,
        street: 'turn',
        seat: 1,
        action_type: 'bet',
        action_to: 250,
        amount_paid: 250,
        bet_level_after: 250,
        pot_after: 550,
        was_automatic: false,
        automatic_reason: null,
      },
      {
        sequence: 7,
        street: 'turn',
        seat: 0,
        action_type: 'call',
        action_to: null,
        amount_paid: 250,
        bet_level_after: 250,
        pot_after: 800,
        was_automatic: false,
        automatic_reason: null,
      },
    ],
  };
}

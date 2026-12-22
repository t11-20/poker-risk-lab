/**
 * The hand on the home page, priced from the deck on every render, never from a literal.
 * The opponent's hand is face up, so the equity is exact with no interval to explain.
 */

import { compareHands, evaluate, parseCards } from '@prl/poker-engine';
import { exactEquity, exactRange, potOdds } from '@prl/poker-math';
import { plainHandName } from './hand-name.ts';

export interface HomeEnding {
  /** The turn and the river. */
  readonly cards: readonly number[];
  /** Whether the call wins. */
  readonly wins: boolean;
  /** The winning hand, whoever holds it. */
  readonly name: string;
}

export interface HomeSpot {
  readonly yours: readonly number[];
  readonly theirs: readonly number[];
  readonly board: readonly number[];
  readonly pot: number;
  readonly toCall: number;
  /** Break-even share of the pot, 0..1. */
  readonly need: number;
  /** Exact equity, ties counted as half, 0..1. */
  readonly have: number;
  readonly runouts: number;
  /** The winning one first. */
  readonly endings: readonly HomeEnding[];
}

const YOURS = 'As Js';
const THEIRS = 'Kh Qc';
const BOARD = 'Ks 7d 2s';
const POT = 120;
const TO_CALL = 40;
const ENDINGS = ['9s 4d', '8h 3c'];

/** Refuses any set but one win and one loss, because the page says both can follow the same call. */
export function homeEndings(
  yours: readonly number[],
  theirs: readonly number[],
  board: readonly number[],
  runouts: readonly (readonly number[])[],
): HomeEnding[] {
  const dealt = new Set([...yours, ...theirs, ...board]);
  const endings = runouts.map((cards) => {
    if (cards.some((card) => dealt.has(card)))
      throw new Error('home spot: an ending reuses a card already dealt');
    const mine = evaluate([...yours, ...board, ...cards]);
    const rival = evaluate([...theirs, ...board, ...cards]);
    const order = compareHands(mine, rival);
    return { cards, order, name: plainHandName(order > 0 ? mine : rival) };
  });
  if (endings.map(({ order }) => Math.sign(order)).join() !== '1,-1') {
    throw new Error('home spot: the endings must be one win and one loss, in that order');
  }
  return endings.map(({ cards, order, name }) => ({ cards, wins: order > 0, name }));
}

export function homeSpot(): HomeSpot {
  const yours = parseCards(YOURS);
  const theirs = parseCards(THEIRS);
  const board = parseCards(BOARD);
  const result = exactEquity({
    players: [
      { label: 'you', range: exactRange(yours) },
      { label: 'them', range: exactRange(theirs) },
    ],
    board,
  });
  const you = result.players[0];
  if (you === undefined) throw new Error('home spot: the equity result has no first player');
  return {
    yours,
    theirs,
    board,
    pot: POT,
    toCall: TO_CALL,
    need: potOdds(POT, TO_CALL).breakEvenEquity,
    have: you.equity,
    runouts: result.trials,
    endings: homeEndings(yours, theirs, board, ENDINGS.map(parseCards)),
  };
}

/**
 * The equity loops as they were before they kept per-hand rank lanes: every hand re-read through
 * `evaluate()` on a fresh array, blockers in a `Set`. Test-only, so the fast loops can be held to it
 * figure for figure.
 */

import { type Card, createSamplingRandom, DECK_SIZE, evaluate, remainingDeck } from '@prl/poker-engine';
import type { EquitySpec } from '../src/equity.ts';
import type { Combo } from '../src/ranges.ts';

export interface ReferenceTally {
  readonly trials: number;
  readonly matchups: number;
  readonly wins: readonly number[];
  readonly ties: readonly number[];
  readonly share: readonly number[];
  readonly firstShareSquaredSum: number;
  readonly contestShare: readonly number[];
}

class Tally {
  readonly wins: number[];
  readonly ties: number[];
  readonly share: number[];
  readonly contestShare: number[];
  firstShareSquaredSum = 0;
  trials = 0;
  readonly contests: readonly (readonly number[])[];

  constructor(players: number, contests: readonly (readonly number[])[]) {
    this.wins = new Array<number>(players).fill(0);
    this.ties = new Array<number>(players).fill(0);
    this.share = new Array<number>(players).fill(0);
    this.contests = contests;
    this.contestShare = new Array<number>(contests.length).fill(0);
  }

  record(scores: readonly number[]): void {
    const best = Math.max(...scores);
    const winners = scores.filter((score) => score === best).length;
    const perWinner = 1 / winners;
    scores.forEach((score, i) => {
      if (score !== best) return;
      if (winners === 1) this.wins[i] = (this.wins[i] ?? 0) + 1;
      else this.ties[i] = (this.ties[i] ?? 0) + 1;
      this.share[i] = (this.share[i] ?? 0) + perWinner;
      if (i === 0) this.firstShareSquaredSum += perWinner * perWinner;
    });
    const first = scores[0] ?? -1;
    this.contests.forEach((group, index) => {
      const beaten = group.some((player) => (scores[player] ?? -1) > first);
      const tied = 1 + group.filter((player) => scores[player] === first).length;
      if (!beaten) this.contestShare[index] = (this.contestShare[index] ?? 0) + 1 / tied;
    });
    this.trials += 1;
  }

  done(matchups: number): ReferenceTally {
    return { ...this, matchups };
  }
}

function matchupsOf(spec: EquitySpec, blocked: ReadonlySet<Card>): Combo[][] {
  const out: Combo[][] = [];
  const walk = (index: number, used: ReadonlySet<Card>, chosen: Combo[]): void => {
    const player = spec.players[index];
    if (player === undefined) {
      out.push(chosen);
      return;
    }
    for (const combo of player.range.combos) {
      if (used.has(combo[0]) || used.has(combo[1])) continue;
      walk(index + 1, new Set([...used, ...combo]), [...chosen, combo]);
    }
  };
  walk(0, blocked, []);
  return out;
}

function runOutsOf(deck: readonly Card[], needed: number): Card[][] {
  if (needed === 0) return [[]];
  const out: Card[][] = [];
  deck.forEach((card, index) => {
    for (const rest of runOutsOf(deck.slice(index + 1), needed - 1)) out.push([card, ...rest]);
  });
  return out;
}

export function referenceExact(spec: EquitySpec): ReferenceTally {
  const tally = new Tally(spec.players.length, spec.contests ?? []);
  const blocked = new Set<Card>([...spec.board, ...(spec.deadCards ?? [])]);
  const matchups = matchupsOf(spec, blocked);
  for (const matchup of matchups) {
    const taken = new Set<Card>([...blocked, ...matchup.flat()]);
    const deck: Card[] = [];
    for (let card = 0; card < DECK_SIZE; card++) if (!taken.has(card)) deck.push(card);
    for (const runOut of runOutsOf(deck, 5 - spec.board.length)) {
      tally.record(matchup.map((combo) => evaluate([...combo, ...spec.board, ...runOut])));
    }
  }
  return tally.done(matchups.length);
}

export function referenceMonteCarlo(spec: EquitySpec, samples: number, seed: number): ReferenceTally {
  const random = createSamplingRandom(seed);
  const tally = new Tally(spec.players.length, spec.contests ?? []);
  const staticBlocked = new Set<Card>([...spec.board, ...(spec.deadCards ?? [])]);
  const pool = remainingDeck([...staticBlocked]);
  for (let trial = 0; trial < samples; trial++) {
    let assignment: Combo[] = [];
    for (let accepted = false; !accepted; ) {
      const used = new Set(staticBlocked);
      assignment = [];
      accepted = true;
      for (const player of spec.players) {
        const combo = player.range.combos[random.nextInt(player.range.combos.length)];
        if (combo === undefined || used.has(combo[0]) || used.has(combo[1])) {
          accepted = false;
          break;
        }
        used.add(combo[0]);
        used.add(combo[1]);
        assignment.push(combo);
      }
    }
    const inHands = new Set(assignment.flat());
    const deck = pool.filter((card) => !inHands.has(card));
    for (let i = 0; i < 5 - spec.board.length; i++) {
      const j = i + random.nextInt(deck.length - i);
      [deck[i], deck[j]] = [deck[j] ?? 0, deck[i] ?? 0];
    }
    const runOut = deck.slice(0, 5 - spec.board.length);
    tally.record(assignment.map((combo) => evaluate([...combo, ...spec.board, ...runOut])));
  }
  return tally.done(0);
}

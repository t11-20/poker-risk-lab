/**
 * The accepted results of the starting guide, row by row, read through `buildCoachReport` from hands dealt
 * and played in the engine. It imports only modules older than the guide, so any version can be run on it.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CoachSuggestion } from '@prl/contracts';
import type { Action } from '@prl/poker-engine';
import { buildCoachReport } from '../src/coach.ts';
import { type CoachSpot, coachInputFor } from '../src/coach-view.ts';
import { call, cardsOf, fold, HANDS, raiseTo, spotOf, viewAfter } from './support/live-preflop.ts';

const CAUTION = 'A weak hand often folds to a later bet, so it wins less than this share suggests.';

/** The guide reads no equity, so only a price reading needs the live policy's samples. */
function read(spot: CoachSpot, label: string): CoachSuggestion {
  const at = (samples: number) =>
    buildCoachReport(coachInputFor({ ...spot, heroCards: cardsOf(label), samples })).suggestion;
  const quick = at(100);
  return quick.basis === 'starting-guide' ? quick : at(spot.samples);
}

/** Which reading it is and what it says: "guide raise", "price call (low, cautioned)". */
function said(suggestion: CoachSuggestion): string {
  if (suggestion.basis === 'starting-guide') return `guide ${suggestion.action}`;
  const cautioned = suggestion.whatWouldChangeIt.includes(CAUTION);
  return `price ${suggestion.action}${cautioned ? ` (${suggestion.confidence}, cautioned)` : ''}`;
}

const WEAK = 'price call (low, cautioned)';
const folds = (count: number): Action[] => Array(count).fill(fold);
const calls = (count: number): Action[] => Array(count).fill(call);
const each = (count: number, stack: number): number[] => Array(count).fill(stack);
/** Six stacks of 1,000 but for the seats named. The button is seat 0, and seat 3 acts first. */
const but = (stacks: Readonly<Record<number, number>>): number[] =>
  each(6, 1_000).map((stack, seat) => stacks[seat] ?? stack);

interface Row {
  readonly name: string;
  readonly actions: readonly Action[];
  readonly stacks?: readonly number[];
  readonly smallBlind?: number;
  readonly ante?: number;
  /** Percent of deals the row does not fold. */
  readonly percent?: string;
  /** Percent of hands a raiser is said to hold. */
  readonly raiser?: string;
  /** Hands by what the row must say of them. */
  readonly reads?: Readonly<Record<string, string>>;
}

const OPENED = [raiseTo(30), ...folds(2)];
const OPENED_30 = [...folds(3), raiseTo(30), fold];
const OPENED_20 = [...folds(3), raiseTo(20), fold];
const FOUR_BET = [raiseTo(30), raiseTo(90), ...folds(4)];

const ROWS: readonly Row[] = [
  {
    name: 'raise to 20, 4 behind',
    actions: [raiseTo(20)],
    raiser: '40',
    reads: { 'guide raise': 'AA KK QQ', 'guide call': 'JJ' },
  },
  {
    name: 'raise to 20, 3 behind',
    actions: [raiseTo(20), fold],
    reads: { 'guide raise': 'AA KK QQ JJ', 'guide call': 'TT' },
  },
  {
    name: 'raise to 20, 2 behind',
    actions: [raiseTo(20), ...folds(2)],
    reads: { 'guide raise': 'AA KK QQ JJ TT', 'guide call': '99' },
  },
  {
    name: 'raise to 20, small blind, big blind behind',
    actions: [...folds(3), raiseTo(20)],
    reads: { 'guide raise': 'AA KK QQ JJ TT 99', 'guide call': '88' },
  },
  {
    name: 'A1 raise to 900, hero next',
    actions: [raiseTo(900)],
    percent: '1.8',
    raiser: '5',
    reads: { 'guide fold': 'ATo AJo 77 TT AKs AKo', 'guide call': 'JJ QQ KK AA' },
  },
  {
    name: 'A2 all have 100, raise to 60',
    actions: [raiseTo(60)],
    stacks: each(6, 100),
    raiser: '27',
    reads: { 'guide fold': 'ATo KQs', 'guide call': '77 AJs AKo TT QQ', 'guide raise': 'KK AA' },
  },
  {
    name: 'A3 button raises to 400, small blind had 410',
    actions: [...folds(3), raiseTo(400)],
    stacks: but({ 1: 410 }),
    raiser: '5',
    reads: { 'guide fold': 'K9s KTo A6s 55 AKs AKo', 'guide call': 'TT JJ QQ KK', 'guide raise': 'AA' },
  },
  {
    name: 'A4 raise to 30, re-raise to 90, hero next',
    actions: [raiseTo(30), raiseTo(90)],
    raiser: '18',
    reads: { 'guide fold': 'AJs AKo', 'guide call': '77 AQs AKs 99 TT JJ QQ KK', 'guide raise': 'AA' },
  },
  {
    name: 'B5 small blind owes 15 into 95',
    actions: [raiseTo(20), ...calls(3)],
    percent: '52.3',
    reads: {
      'guide raise': 'AA KK',
      'guide call': 'QQ JJ TT AQs AJs ATs',
      'price call': 'AQo KQs 66 22 JTs',
      'price fold': 'A8o 72o 32o',
    },
  },
  {
    name: 'B6 small blind owes 5 into 45',
    actions: [fold, ...calls(3)],
    percent: '100.0',
    reads: { 'guide raise': 'AA KK QQ AKo', 'price call': 'JTs 33', [WEAK]: '76s 72o 32o' },
  },
  {
    name: 'B7 hero opened 20, faces a raise to 30 and owes 10 into 110',
    actions: [raiseTo(20), call, fold, raiseTo(30), call, fold],
    percent: '100.0',
    reads: { 'guide raise': 'AA KK QQ', 'guide call': 'JJ', 'price call': '55 T9s', [WEAK]: '72o' },
  },
  {
    name: 'B8 blinds 9/10, small blind owes 1 into 49',
    actions: [fold, ...calls(3)],
    smallBlind: 9,
    percent: '100.0',
    reads: { 'price call': 'A8o T9s', [WEAK]: '72o 32o' },
  },
  {
    name: 'C1 big blind all in for 10, hero first to act',
    actions: [],
    stacks: but({ 2: 10 }),
    percent: '12.1',
    reads: { 'guide raise': 'QQ JJ AKo AA', 'guide fold': '72o' },
  },
  {
    name: 'C2 first player all in for 60, hero next',
    actions: [raiseTo(60)],
    stacks: but({ 3: 60 }),
    raiser: '27',
    reads: { 'guide raise': 'KK AA', 'guide call': 'QQ AKo 77', 'guide fold': 'ATo' },
  },
  {
    name: 'C3 first player all in for 1,000, hero next',
    actions: [raiseTo(1_000)],
    percent: '1.8',
    raiser: '5',
    reads: { 'guide call': 'JJ QQ KK AA', 'guide fold': 'TT AKs AKo' },
  },
  {
    name: 'C4 hero has exactly 10, first to act',
    actions: [],
    stacks: but({ 3: 10 }),
    percent: '12.1',
    reads: { 'guide call': 'JJ AKo AA', 'guide fold': 'KTo 72o' },
  },
  {
    name: 'D hero opened 30, then 90, then 250',
    actions: [raiseTo(30), raiseTo(90), raiseTo(250), ...folds(3)],
    raiser: '6',
    reads: { 'guide call': 'JJ QQ KK AA', 'guide fold': 'TT AKs AKo' },
  },
  {
    name: 'hero opened 30, button re-raises to 90, blinds fold',
    actions: [...OPENED, raiseTo(90), ...folds(2)],
    percent: '8.3',
    reads: { 'guide raise': 'AA KK QQ', 'guide call': 'JJ AKo 77 KQs', 'guide fold': 'ATo 32o' },
  },
  {
    name: 'the same, re-raise to 300',
    actions: [...OPENED, raiseTo(300), ...folds(2)],
    percent: '2.3',
    reads: { 'guide raise': 'AA', 'guide call': 'TT JJ QQ KK', 'guide fold': '99 AKs AKo' },
  },
  {
    name: 'the same, all in for 1,000',
    actions: [...OPENED, raiseTo(1_000), ...folds(2)],
    percent: '2.3',
    reads: { 'guide call': 'TT JJ QQ KK AA', 'guide fold': '99' },
  },
  {
    name: 'heads-up, button all in for 1,000, big blind',
    actions: [raiseTo(1_000)],
    stacks: each(2, 1_000),
    percent: '2.3',
    reads: { 'guide call': 'TT', 'guide fold': '99 AKs ATo A9o 55' },
  },
  {
    name: 'four all in for 1,000, hero in the small blind',
    actions: [raiseTo(1_000), ...calls(3)],
    percent: '0.9',
    reads: { 'guide call': 'AA KK', 'guide fold': 'QQ' },
  },
  {
    name: 'four all in for 1,000, the big blind closes',
    actions: [raiseTo(1_000), ...calls(3), fold],
    percent: '0.9',
    reads: { 'guide call': 'AA KK', 'guide fold': 'QQ T9s' },
  },
  {
    name: 'two all in for 1,000, hero on the button',
    actions: [fold, raiseTo(1_000), call],
    percent: '1.4',
    reads: { 'guide call': 'AA KK QQ', 'guide fold': 'JJ' },
  },
  {
    name: 'small blind, 1 limper',
    actions: [...folds(3), call],
    reads: { 'guide raise': 'AA K8o', 'guide fold': '72o' },
  },
  {
    name: 'small blind, 2 limpers',
    actions: [...folds(2), ...calls(2)],
    percent: '100.0',
    reads: { 'guide raise': 'AA AKo', [WEAK]: '72o' },
  },
  { name: 'raise to 25, 3 callers, small blind', actions: [raiseTo(25), ...calls(3)], percent: '39.4' },
  { name: 'raise to 30, 3 callers, small blind', actions: [raiseTo(30), ...calls(3)], percent: '5.7' },
  {
    name: 'button raises to 40, the big blind closes',
    actions: [...folds(3), raiseTo(40), fold],
    percent: '58.1',
    reads: { 'price call': 'T9s' },
  },
  {
    name: 'button raises to 41, the big blind closes',
    actions: [...folds(3), raiseTo(41), fold],
    percent: '19.3',
    reads: { 'guide fold': 'T9s' },
  },
  {
    name: 'every stack 40, button all in, the big blind closes',
    actions: [...folds(3), raiseTo(40), fold],
    stacks: each(6, 40),
    percent: '58.1',
    reads: { 'price call': 'T9s' },
  },
  {
    name: 'every stack 100, small blind all in, big blind',
    actions: [...folds(4), raiseTo(100)],
    stacks: each(6, 100),
    percent: '8.0',
    reads: { 'guide call': 'AJo', 'guide fold': 'KQs' },
  },
  {
    name: 'small blind first in, big blind all in for 10',
    actions: folds(4),
    stacks: but({ 2: 10 }),
    reads: { 'price call': 'AA J4o' },
  },
  {
    name: 'hero opened 30 on the button, big blind re-raises to 50',
    actions: [...OPENED_30, raiseTo(50)],
    percent: '31.8',
    raiser: '32',
    reads: {
      'guide raise': 'AA 99',
      'guide call': '77 AKo QJo JTs 44 A8o K8o',
      'guide fold': 'T9s 22 Q5o 72o',
    },
  },
  {
    name: 'the same, re-raise to 56: the range the rule uses is the range the reason prints',
    actions: [...OPENED_30, raiseTo(56)],
    percent: '28.8',
    raiser: '29',
    reads: { 'guide call': 'K8o' },
  },
  {
    name: 'the same, re-raise to 62',
    actions: [...OPENED_30, raiseTo(62)],
    percent: '25.5',
    reads: { 'guide call': 'QJo JTs 44 A8o', 'guide fold': 'K8o A4o T9s 72o' },
  },
  {
    name: 'the same, re-raise to 63',
    actions: [...OPENED_30, raiseTo(63)],
    percent: '12.1',
    reads: { 'guide call': '55 ATo', 'guide fold': 'QJo JTs 44 A8o' },
  },
  {
    name: 'the same, big blind all in for 50',
    actions: [...OPENED_30, raiseTo(50)],
    stacks: but({ 2: 50 }),
    percent: '31.8',
    reads: { 'guide call': 'AA QJo 44', 'guide fold': 'T9s' },
  },
  {
    name: 'hero opened 20 on the button, big blind re-raises to 41',
    actions: [...OPENED_20, raiseTo(41)],
    percent: '38.3',
    reads: { 'guide call': 'QJo T9s', 'guide fold': '22 98s 72o' },
  },
  {
    name: 'the same, re-raise to 43',
    actions: [...OPENED_20, raiseTo(43)],
    percent: '18.4',
    reads: { 'guide fold': 'QJo JTs 44' },
  },
  {
    name: 'heads-up, hero opened 30, big blind re-raises to 60',
    actions: [raiseTo(30), raiseTo(60)],
    stacks: each(2, 1_000),
    percent: '26.7',
    reads: { 'guide call': 'QJo 44', 'guide fold': 'K8o' },
  },
  {
    name: 'the same, re-raise to 61',
    actions: [raiseTo(30), raiseTo(61)],
    stacks: each(2, 1_000),
    percent: '13.0',
    reads: { 'guide fold': 'QJo 44' },
  },
  {
    name: 'hero opened 45 after a limper, big blind re-raises to 80, limper folds',
    actions: [call, raiseTo(45), ...folds(3), raiseTo(80), fold],
    percent: '19.9',
    reads: { 'guide call': 'QJo JTs A8o', 'guide fold': '44 72o' },
  },
  {
    name: 'first player opens 30, hero re-raises to 90, opener makes it 150',
    actions: [...FOUR_BET, raiseTo(150)],
    percent: '10.4',
    reads: { 'guide raise': 'AA KK', 'guide call': 'QQ 77 AKo ATo KQs', 'guide fold': '55 A8o QJo 72o' },
  },
  {
    name: 'hero opened 30, then 90, hero 250, then 500',
    actions: [...FOUR_BET, raiseTo(250), raiseTo(500)],
    percent: '4.2',
    reads: { 'guide call': '99 77 AKs', 'guide fold': 'AKo QJo Q5o 72o' },
  },
  // Accepted, not wanted: with two opponents left the wider call does not apply.
  {
    name: 'hero opened 30, a re-raise to 70 and a call, hero closes against two',
    actions: [raiseTo(30), raiseTo(70), call, ...folds(3)],
    percent: '6.6',
    reads: { 'guide fold': 'ATo KQs QJo' },
  },
  {
    name: 'heads-up, hero opened 300, big blind re-raises to 601, which shows as 25.0%',
    actions: [raiseTo(300), raiseTo(601)],
    stacks: each(2, 1_000),
    percent: '4.2',
    reads: { 'guide call': '99 77', 'guide fold': 'AKo' },
  },
  {
    name: 'the same, re-raise to 602, which shows as 25.1%',
    actions: [raiseTo(300), raiseTo(602)],
    stacks: each(2, 1_000),
    percent: '2.3',
    reads: { 'guide fold': '99 77' },
  },
  {
    name: 'raise to 42, re-raise to 109, two calls, the big blind closes at 15.02%, which shows as 15.0%',
    actions: [fold, raiseTo(42), raiseTo(109), call, call, fold],
    percent: '95.5',
    reads: { 'price call': 'QJo 22', 'price fold': '72o' },
  },
  // Accepted, not wanted: three short-stack spots the guide still reads.
  {
    name: 'small blind has 10 in all, button raises to 30',
    actions: [...folds(3), raiseTo(30)],
    stacks: but({ 1: 10 }),
    reads: { 'guide fold': '98s' },
  },
  {
    name: 'one limper, big blind all in for 10, hero in the small blind',
    actions: [call, ...folds(3)],
    stacks: but({ 2: 10 }),
    reads: { 'guide fold': '98s' },
  },
  {
    name: 'small blind first in, big blind has 11',
    actions: folds(4),
    stacks: but({ 2: 11 }),
    reads: { 'guide fold': 'J4o' },
  },
  // Accepted, not wanted: large antes alone make a call cheap, so the price reads weak hands first to act.
  { name: 'every ante 10, first to act', actions: [], ante: 10, percent: '72.9' },
  { name: 'every ante 10, button', actions: folds(3), ante: 10, percent: '100.0' },
  {
    name: 'every ante 2, small blind first in',
    actions: folds(4),
    ante: 2,
    reads: { 'guide raise': 'AA', 'guide fold': '72o' },
  },
  { name: 'every ante 5, small blind first in', actions: folds(4), ante: 5, percent: '100.0' },
  { name: 'raise to 20, the big blind closes', actions: [...folds(3), raiseTo(20), fold], percent: '100.0' },
  { name: 'raise to 30, the big blind closes', actions: [...folds(3), raiseTo(30), fold], percent: '91.9' },
];

describe('what the Coach reads before the flop', () => {
  for (const { name, actions, stacks, smallBlind, ante, percent, raiser, reads = {} } of ROWS) {
    it(`${name}${percent === undefined ? '' : `: ${percent}%`}`, () => {
      const spot = spotOf(viewAfter(actions, stacks, smallBlind, ante));
      const expected = Object.entries(reads).flatMap(([reading, labels]) =>
        labels.split(' ').map((label) => `${label}: ${reading}`),
      );
      const found = expected.map((line) => {
        const label = line.split(':')[0] ?? '';
        return `${label}: ${said(read(spot, label))}`;
      });
      if (raiser !== undefined) {
        assert.match(
          read(spot, 'AA').reason,
          new RegExp(` holds one of the strongest ${raiser}% of hands\\.`, 'u'),
        );
      }
      let played = 0;
      for (const { label, weight } of percent === undefined ? [] : HANDS) {
        if (read(spot, label).action !== 'fold') played += weight;
      }
      assert.deepEqual([...found, played.toFixed(1)], [...expected, percent ?? '0.0']);
    });
  }
});

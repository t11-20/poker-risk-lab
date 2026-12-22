/** The sentence the table says when a hand ends, read off hands the real engine settled. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluate, type HandState, parseCards, redactFor } from '@prl/poker-engine';
import { createElement, type ReactElement } from 'react';
import { eachPlayedHand } from '../../../packages/poker-engine/test/properties/generate.ts';
import { handStory, settledStory } from '../src/lib/hand-story.ts';
import { tableStory } from '../src/lib/table-story.ts';
import type { TableState } from '../src/lib/use-live-table.ts';
import {
  bet,
  call,
  check,
  dealAndAct,
  fold,
  type PlayedHand,
  playHand,
  raise,
  settledReview,
} from './engine-review.ts';
import { importPage, markup } from './page-render.ts';

const { TableStage } = await importPage<{
  TableStage: (props: {
    status: 'complete';
    view: TableState['view'];
    report: null;
    seatNames: Readonly<Record<number, string>>;
  }) => ReactElement;
}>('../src/components/TableStage.tsx');

const NAMES = Object.fromEntries(Array.from({ length: 6 }, (_, seat) => [seat, `Bot ${seat}`]));
const render = (view: TableState['view']): string =>
  markup(createElement(TableStage, { status: 'complete', view, report: null, seatNames: NAMES }));
const idleLine = (html: string): string =>
  (/<p class="prl-action-bar__idle[^>]*>([^<]*)<\/p>/u.exec(html)?.[1] ?? '').replaceAll('&#x27;', "'");
const viewOf = (state: HandState, viewerSeat: number): TableState['view'] => redactFor(state, { viewerSeat });

const HAND: Omit<PlayedHand, 'actions'> = {
  stacks: [1_000, 1_000, 1_000],
  blinds: [5, 10],
  buttonSeat: 0,
  hole: { 0: '7c 7d', 1: '3c 4d', 2: 'Ah Qd' },
  board: 'Ks 9h 4s 2c 3h',
  viewerSeat: 0,
};
const DOWN = [1, 2, 3].flatMap(() => [[2, check] as const, [0, check] as const]);
const CHECKED_DOWN: PlayedHand['actions'] = [[0, call], [1, fold], [2, check], ...DOWN];
const ALL_IN: PlayedHand['actions'] = [
  [0, raise(50)],
  [1, raise(100)],
  [2, call],
];
const SHORT = { ...HAND, stacks: [50, 100, 100], board: '7h 2c 9s 4d 3h', actions: ALL_IN };

describe('what the band says when a hand ends', () => {
  const cases: readonly (readonly [string, PlayedHand, string])[] = [
    [
      'a win',
      { ...HAND, actions: CHECKED_DOWN },
      'You won 15 units. You had a pair of sevens. Bot 2 had no pair, ace high.',
    ],
    [
      'a loss',
      { ...HAND, board: 'As 9h 4s 2c 3h', actions: CHECKED_DOWN },
      'You lost 10 units. You had a pair of sevens. Bot 2 had a pair of aces.',
    ],
    [
      'a loss between two hands with one name',
      { ...HAND, hole: { 0: 'Kc Jd', 1: '3c 4d', 2: 'Kh Qd' }, actions: CHECKED_DOWN },
      "You lost 10 units. You both had a pair of kings. Bot 2's other cards were higher.",
    ],
    [
      'a fold that cost units',
      { ...HAND, viewerSeat: 1, actions: CHECKED_DOWN },
      'You folded before the flop. This hand cost you 5 units.',
    ],
    [
      'a fold that cost nothing',
      {
        ...HAND,
        actions: [
          [0, fold],
          [1, call],
          [2, check],
          [1, bet(10)],
          [2, fold],
        ],
      },
      'You folded before the flop. It cost you nothing.',
    ],
    [
      'everyone else folding',
      {
        ...HAND,
        actions: [
          [0, raise(30)],
          [1, fold],
          [2, fold],
        ],
      },
      'Everyone else folded, so you won 15 units.',
    ],
    [
      'a split that gained',
      { ...HAND, hole: { 0: 'Kc Jd', 1: '3c 4d', 2: 'Kh Jh' }, actions: CHECKED_DOWN },
      'The pot was split. You got 2 units more than you put in.',
    ],
    [
      'a split that came out even',
      {
        ...HAND,
        hole: { 0: 'Kc Jd', 1: 'Kd Jc', 2: 'Kh Jh' },
        actions: [
          [0, call],
          [1, call],
          [2, check],
          ...[1, 2, 3].flatMap(() => [[1, check] as const, [2, check] as const, [0, check] as const]),
        ],
      },
      'The pot was split. You got your units back.',
    ],
    [
      'a split side pot under a lost main pot',
      { ...SHORT, viewerSeat: 2, hole: { 0: 'Ah Ad', 1: 'Ks Qs', 2: 'Kc Qd' } },
      'Bot 0 had the better hand: a pair of aces. You split part of the pot. You got 50 units less than you put in.',
    ],
    [
      'a profit from a fold, not from the better hand',
      {
        ...HAND,
        stacks: [300, 50, 300],
        hole: { 0: '7c 7d', 1: 'Ah Ad', 2: 'Qh Jd' },
        actions: [
          [0, raise(50)],
          [1, call],
          [2, call],
          [2, bet(60)],
          [0, call],
          [2, check],
          [0, bet(80)],
          [2, fold],
        ],
      },
      'Bot 1 had the better hand: a pair of aces. You still won 10 units, because another player folded.',
    ],
    [
      'units back from a side pot, under a better hand',
      { ...SHORT, viewerSeat: 1, hole: { 0: 'Ah Ad', 1: 'Ks Kc', 2: 'Qs Qc' } },
      'Bot 0 had the better hand: a pair of aces. You still got your units back, from a side pot.',
    ],
    [
      'two pots won by two other seats',
      { ...SHORT, viewerSeat: 2, hole: { 0: 'Ah Ad', 1: 'Ks Kc', 2: 'Qs Qc' } },
      'You lost 100 units. You had a pair of queens.',
    ],
    [
      'the main pot won and the side pot lost',
      { ...SHORT, viewerSeat: 0, hole: { 0: 'Ah Ad', 1: 'Ks Kc', 2: 'Qs Qc' } },
      'You won 100 units. You had a pair of aces.',
    ],
  ];
  for (const [name, hand, sentence] of cases) {
    it(name, () => {
      const { state, review } = playHand(hand);
      const html = render(viewOf(state, hand.viewerSeat));
      assert.equal(idleLine(html), sentence);
      assert.equal(handStory(review, hand.viewerSeat), sentence, 'the review says it another way');
    });
  }

  it('names no one player when two had better hands, and says a fold paid the units back', () => {
    const [low, high] = ['7h 7s', 'Ah As'].map((hole) => evaluate(parseCards(`${hole} Ks 9h 4s 2c 3d`)));
    assert.ok(low !== undefined && high !== undefined);
    const rivals = [1, 2].map((seat) => ({ seat, name: `Bot ${seat}`, score: high }));
    const hand = { seat: 0, net: 0, foldedOn: null, endedByFold: false, winners: [1, 2], own: low, rivals };
    assert.equal(
      settledStory(hand),
      'Other players had better hands. You still got your units back, because another player folded.',
    );
  });

  it('gives a big blind its units back when everyone folds and no small blind was posted', () => {
    const { state } = playHand({
      ...HAND,
      viewerSeat: 2,
      actions: [
        [0, fold],
        [1, fold],
      ],
    });
    const view = viewOf(state, 2);
    assert.ok(view?.result != null);
    const result = { ...view.result, netBySeat: { ...view.result.netBySeat, 2: 0 } };
    assert.equal(idleLine(render({ ...view, result })), 'Everyone else folded. You got your units back.');
  });

  it('stops naming the hand of a reader who folded', () => {
    const flop: PlayedHand = {
      ...HAND,
      actions: [
        [0, call],
        [1, call],
        [2, check],
      ],
    };
    const live = (hand: PlayedHand): string => render(viewOf(dealAndAct(hand), 0));
    assert.match(live(flop), /You have a pair of sevens\./u);
    const folded = live({ ...flop, actions: [...flop.actions, [1, bet(10)], [2, call], [0, fold]] });
    assert.doesNotMatch(folded, /You have /u);
  });

  it('is said once, in a live region, and not again on the Coach card', () => {
    const html = render(viewOf(playHand({ ...HAND, actions: CHECKED_DOWN }).state, 0));
    const sentence = 'You won 15 units. You had a pair of sevens.';
    assert.equal(html.split(sentence).length - 1, 1);
    const live = [...html.matchAll(/<(p|div)[^>]*\srole="status"[^>]*>([\s\S]*?)<\/\1>/gu)];
    assert.ok(live.length >= 3, 'the regions were not found');
    assert.equal(live.filter(([, , text = '']) => text.includes(sentence)).length, 1);
    assert.match(html, /Hand over<\/p><p>Nothing left to decide/u, 'the Coach card was not found');
  });

  it('says only that the hand is over to a reader with no result in it', () => {
    const { state } = playHand({ ...HAND, actions: CHECKED_DOWN });
    const seated = viewOf(state, 0);
    assert.ok(seated !== null);
    const seats = seated.seats.map((seat) =>
      seat.isSelf ? { ...seat, status: 'sittingOut' as const } : seat,
    );
    for (const view of [
      redactFor(state, { viewerSeat: null }),
      { ...seated, seats },
      { ...seated, result: null },
    ]) {
      assert.equal(idleLine(render(view)), 'Hand over.');
    }
  });
});

it('tells every seat of every seeded hand exactly what its review tells it', () => {
  const kinds: Record<string, number> = {};
  const KINDS = [
    ['fold', /^You folded/u],
    ['fold-out', /^Everyone else folded/u],
    ['split', /^The pot was split/u],
    ['one name', /^You (?:won|lost) .* You both had /u],
    ['a fold paid', /had (?:the )?better hands?.*because another player folded\.$/u],
    ['a side pot paid', /had (?:the )?better hands?.*from a side pot\.$/u],
    ['a side pot split', /had (?:the )?better hands?.*You split part of the pot\./u],
    ['showdown', /^You (?:won|lost) .* You had .* had /u],
  ] as const;
  let severalPots = 0;
  eachPlayedHand(({ seed, states, draw }) => {
    const state = states.at(-1);
    if (state === undefined) return;
    const contested = (state.result?.pots ?? []).filter((pot) => pot.eligibleSeats.length > 1);
    for (const { seat, status } of state.seats) {
      if (status === 'sittingOut') continue;
      const told = tableStory(viewOf(state, seat), NAMES);
      const review = settledReview(
        state,
        seat,
        draw.seats.map((entry) => entry.stack),
      );
      assert.equal(told, handStory(review, seat), `seed ${seed}, seat ${seat}`);
      assert.ok(told !== null && !/\b0 units/u.test(told), `seed ${seed}, seat ${seat}: ${String(told)}`);
      const kind = KINDS.find(([, pattern]) => pattern.test(told))?.[0] ?? 'other';
      kinds[kind] = (kinds[kind] ?? 0) + 1;
      if (contested.length > 1) severalPots += 1;
    }
  });
  for (const [kind] of KINDS) assert.ok((kinds[kind] ?? 0) > 0, `no ${kind}: ${JSON.stringify(kinds)}`);
  assert.ok(severalPots > 20, `${severalPots} seats saw several pots`);
});

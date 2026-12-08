/**
 * What each plate says once a hand has settled: the seat's net, in `netWord`'s words. The hands are played
 * on the real engine and rendered through `PokerTable`, because an award counts a raiser's own uncalled
 * chips and only the engine decides which pot they land in.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { type HandState, redactFor } from '../../poker-engine/src/index.ts';
import {
  call,
  check,
  deal,
  fold,
  play,
  raise,
  type Step,
  stackedDeck,
} from '../../poker-engine/test/helpers.ts';
import { netText, netWord } from '../src/net-words.ts';
import type { PlayerView } from '../src/view-types.ts';
import { loadComponent } from './support/render-component.ts';

const NAMES: Readonly<Record<number, string>> = { 0: 'Ann', 1: 'Ben', 2: 'Cy' };

/** Plays the steps, then checks the hand down to the end. */
function settle(stacks: number[], steps: readonly Step[], fixedDeck?: number[]): HandState {
  const dealt = deal({
    stacks,
    config: { smallBlind: 5, bigBlind: 10 },
    ...(fixedDeck ? { fixedDeck } : {}),
  });
  let state = play(dealt.state, steps);
  while (state.street !== 'complete') {
    if (state.toAct === null) throw new Error(`the hand stopped on ${state.street} with nobody to act`);
    state = play(state, [check(state.toAct)]);
  }
  return state;
}

/** Three seats, button 0, so the deal goes 1, 2, 0. */
const deck = (hole: Record<number, string>, board: string): number[] =>
  stackedDeck(hole, Object.keys(hole).length === 2 ? [1, 0] : [1, 2, 0], board);
const ANN_BEST = { 0: 'AhAd', 1: '7c2d', 2: '8s3h' };
const DRY = 'KcQd4s5c9h';

interface TableProps {
  readonly view: PlayerView;
  readonly seatNames?: Readonly<Record<number, string>>;
  readonly netBySeat?: Readonly<Record<number, number>>;
  readonly terminalOutcome?: string;
}

/** Each plate's name with its status line, in DOM order. */
async function plates(props: TableProps): Promise<Readonly<Record<string, string>>> {
  const PokerTable = await loadComponent<TableProps>('components/PokerTable', 'PokerTable');
  const markup = renderToStaticMarkup(createElement(PokerTable, { seatNames: NAMES, ...props }));
  const names = [...markup.matchAll(/<p class="prl-seat__name">([^<]*)/gu)].map((m) => m[1] ?? '');
  const lines = [...markup.matchAll(/<p class="prl-seat__status"[^>]*>([^<]*)<\/p>/gu)].map((m) => m[1]);
  assert.equal(names.length, lines.length, 'every plate has one name and one status line');
  return Object.fromEntries(names.map((name, index) => [name, lines[index] ?? '']));
}

const live = (state: HandState): Promise<Readonly<Record<string, string>>> =>
  plates({ view: redactFor(state, { viewerSeat: 0 }) as unknown as PlayerView });

describe('a live settled table says each seat still in its net', () => {
  it('a raise that takes the blinds gained 15, not the 115 it was handed back', async () => {
    const state = settle([1000, 1000, 1000], [raise(0, 100), fold(1), fold(2)]);
    assert.deepEqual(
      state.result?.awards.map((award) => [award.potIndex, award.seat, award.amount]),
      [[0, 0, 115]],
    );
    assert.deepEqual(await live(state), { Ben: 'folded', Cy: 'folded', Ann: 'gained 15' });
  });

  it('the same raise half-called by a short all-in gained 35, the better result', async () => {
    const state = settle([1000, 1000, 30], [raise(0, 100), fold(1), call(2)], deck(ANN_BEST, DRY));
    assert.equal(state.result?.pots.length, 2, 'the uncalled 70 is a pot of its own');
    assert.deepEqual(await live(state), { Ben: 'folded', Cy: 'lost 30', Ann: 'gained 35' });
  });

  it('a split pot gives each its own share, odd chip and all', async () => {
    const state = settle([1000, 1000, 1000], [raise(0, 100), fold(1), call(2)], deck(ANN_BEST, 'AsKsQsJsTs'));
    assert.deepEqual(
      state.result?.awards.map((award) => award.potIndex),
      [0, 0],
      'two winners of one pot',
    );
    assert.deepEqual(await live(state), { Ben: 'folded', Cy: 'gained 3', Ann: 'gained 2' });
  });

  it('a scoop of the main and the side pot is one net, not the last pot taken', async () => {
    const state = settle([1000, 1000, 300], [raise(0, 600), call(1), call(2)], deck(ANN_BEST, DRY));
    assert.deepEqual(
      state.result?.awards.map((award) => [award.potIndex, award.seat]),
      [
        [0, 0],
        [1, 0],
      ],
      'one seat takes two pots',
    );
    assert.deepEqual(await live(state), { Ben: 'lost 600', Cy: 'lost 300', Ann: 'gained 900' });
  });

  it('a shove called all in for less lost the call, though its excess came back as an award', async () => {
    const hole = { 0: '7c2d', 1: '8s3h', 2: 'AhAd' };
    const state = settle([1000, 1000, 300], [raise(0, 1000), fold(1), call(2)], deck(hole, DRY));
    assert.ok(state.result?.awards.some((award) => award.seat === 0 && award.amount === 700));
    assert.deepEqual(await live(state), { Ben: 'folded', Cy: 'gained 305', Ann: 'lost 300' });
  });

  it('a chop with no dead money broke even, with no figure', async () => {
    const state = settle([1000, 1000], [call(0), check(1)], deck({ 0: '7c2d', 1: '8s3h' }, 'AsKsQsJsTs'));
    assert.deepEqual(state.result?.netBySeat, { 0: 0, 1: 0 });
    assert.deepEqual(await live(state), { Ben: 'broke even', Ann: 'broke even' });
  });

  it('a pot winner whose net is a loss says lost, because the plate reads nets alone', async () => {
    // Nested eligibility means the engine never makes this, so it is built by hand.
    const state = settle([1000, 1000, 300], [raise(0, 600), call(1), call(2)], deck(ANN_BEST, DRY));
    const view = redactFor(state, { viewerSeat: 0 }) as unknown as PlayerView;
    const result = { ...view.result, netBySeat: { 0: -400, 1: 200, 2: 200 } } as PlayerView['result'];
    assert.deepEqual(await plates({ view: { ...view, result } }), {
      Ben: 'gained 200',
      Cy: 'gained 200',
      Ann: 'lost 400',
    });
  });
});

describe('the nets a replay or fixture passes', () => {
  const state = settle([1000, 1000, 300], [raise(0, 600), call(1), call(2)], deck(ANN_BEST, DRY));
  const view = redactFor(state, { viewerSeat: 0 }) as unknown as PlayerView;
  const recorded = { ...view, result: null };

  it('are worded the same way when the view carries no result', async () => {
    const lines = await plates({
      view: recorded,
      netBySeat: { 0: 900, 1: -600, 2: 0 },
      terminalOutcome: 'showdown',
    });
    assert.deepEqual(lines, { Ben: 'lost 600', Cy: 'broke even', Ann: 'gained 900' });
  });

  it('take the place of the view’s own result', async () => {
    assert.deepEqual(await plates({ view, netBySeat: { 0: 1, 1: -1, 2: 0 } }), {
      Ben: 'lost 1',
      Cy: 'broke even',
      Ann: 'gained 1',
    });
  });

  it('leave the past-tense status when there are none', async () => {
    assert.deepEqual(await plates({ view: recorded }), {
      Ben: 'stayed in',
      Cy: 'went all in',
      Ann: 'stayed in',
    });
  });

  it('say nothing of a result before the pot is awarded', async () => {
    const lines = await plates({
      view: { ...recorded, street: 'showdown' },
      netBySeat: { 0: 900, 1: -600, 2: 0 },
    });
    assert.equal(Object.keys(lines).length, 3, 'every seat has a plate');
    assert.ok(
      !Object.values(lines).some((line) => /gained|lost|even/u.test(line)),
      Object.values(lines).join(' | '),
    );
  });
});

describe('a folded seat', () => {
  it('says folded, not the blind it lost: folding is what it did, and the chips went with it', async () => {
    const state = settle([1000, 1000, 1000], [raise(0, 100), fold(1), fold(2)]);
    assert.equal(state.result?.netBySeat[1], -5);
    assert.equal((await live(state)).Ben, 'folded');
  });
});

describe('netText', () => {
  it('is netWord with the size, and no size for zero', () => {
    assert.equal(netText(1505), `${netWord(1505)} 1,505`);
    assert.equal(netText(-600), `${netWord(-600)} 600`);
    assert.equal(netText(0), netWord(0));
    assert.deepEqual([netWord(120), netWord(-40), netWord(0)], ['gained', 'lost', 'broke even']);
  });
});

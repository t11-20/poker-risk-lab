/**
 * What each plate says once a hand has settled: the seat's net, labelled and signed. The hands are played
 * on the real engine and rendered through `PokerTable`, because an award counts a raiser's own uncalled
 * chips and only the engine decides which pot they land in.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
import { plateNet } from '../src/net-words.ts';
import type { PlayerView } from '../src/view-types.ts';
import { atRuleBodies, ruleValue } from './support/css-math.ts';
import { plateStatuses, shownByName } from './support/plate-status.ts';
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

async function render(props: TableProps): Promise<string> {
  const PokerTable = await loadComponent<TableProps>('components/PokerTable', 'PokerTable');
  const markup = renderToStaticMarkup(createElement(PokerTable, { seatNames: NAMES, ...props }));
  const names = [...markup.matchAll(/<p class="prl-seat__name">/gu)].length;
  assert.equal(plateStatuses(markup).size, names, 'every plate has one name and one status line');
  return markup;
}

/** Each plate's name with its drawn status line. */
async function plates(props: TableProps): Promise<Readonly<Record<string, string>>> {
  return shownByName(await render(props));
}

const live = (state: HandState): Promise<Readonly<Record<string, string>>> =>
  plates({ view: redactFor(state, { viewerSeat: 0 }) as unknown as PlayerView });

describe('a live settled table says each seat still in its net', () => {
  it('marks the seat that wins by folds without marking any cards', async () => {
    const state = settle([1000, 1000, 1000], [raise(0, 100), fold(1), fold(2)]);
    const html = await render({ view: redactFor(state, { viewerSeat: 0 }) as unknown as PlayerView });
    const plates = [...html.matchAll(/class="(prl-seat [^"]+)"/gu)].map((match) => match[1] ?? '');
    assert.equal(plates.length, 3);
    const winners = plates.filter((classes) => classes.includes('prl-seat--won'));
    assert.equal(winners.length, 1);
    assert.match(winners[0] ?? '', /prl-seat--self/u);
    assert.doesNotMatch(html, /prl-seat--marked/u);
  });

  it('outlines the bot that wins at showdown and leaves both losing plates unmarked', async () => {
    const hole = { 0: '7c2d', 1: 'AhAd', 2: '8s3h' };
    const state = settle([1000, 1000, 1000], [raise(0, 100), call(1), call(2)], deck(hole, DRY));
    const view = redactFor(state, { viewerSeat: 0 }) as unknown as PlayerView;
    const html = await render({ view });
    const seatTags = [
      ...html.matchAll(/class="(prl-seat(?: [^"]+)?)"[^>]*>[\s\S]*?<p class="prl-seat__name">([^<]+)/gu),
    ];
    assert.equal(seatTags.length, 3);
    assert.deepEqual(shownByName(html), { Ben: 'net +200', Cy: 'net -100', Ann: 'net -100' });
    const winners = seatTags.filter(([, classes]) => classes?.includes('prl-seat--won'));
    assert.deepEqual(
      winners.map(([, , name]) => name),
      ['Ben'],
    );
  });

  it('outlines the winner in regular and forced colours', () => {
    const css = readFileSync(new URL('../src/styles/components.css', import.meta.url), 'utf8').replace(
      /\/\*[\s\S]*?\*\//gu,
      '',
    );
    const winner = '.prl-seat--won .prl-seat__plate';
    assert.match(ruleValue(css, winner, 'outline') ?? '', /solid var\(--prl-favourable\)/u);
    const forced = atRuleBodies(css, '@media (forced-colors: active)');
    assert.match(ruleValue(forced, winner, 'outline') ?? '', /solid Highlight/u);
  });

  it('a raise that takes the blinds gained 15, not the 115 it was handed back', async () => {
    const state = settle([1000, 1000, 1000], [raise(0, 100), fold(1), fold(2)]);
    assert.deepEqual(
      state.result?.awards.map((award) => [award.potIndex, award.seat, award.amount]),
      [[0, 0, 115]],
    );
    assert.deepEqual(await live(state), { Ben: 'folded', Cy: 'folded', Ann: 'net +15' });
  });

  it('the same raise half-called by a short all-in gained 35, the better result', async () => {
    const state = settle([1000, 1000, 30], [raise(0, 100), fold(1), call(2)], deck(ANN_BEST, DRY));
    assert.equal(state.result?.pots.length, 2, 'the uncalled 70 is a pot of its own');
    assert.deepEqual(await live(state), { Ben: 'folded', Cy: 'net -30', Ann: 'net +35' });
  });

  it('a split pot gives each its own share, odd chip and all', async () => {
    const state = settle([1000, 1000, 1000], [raise(0, 100), fold(1), call(2)], deck(ANN_BEST, 'AsKsQsJsTs'));
    assert.deepEqual(
      state.result?.awards.map((award) => award.potIndex),
      [0, 0],
      'two winners of one pot',
    );
    assert.deepEqual(await live(state), { Ben: 'folded', Cy: 'net +3', Ann: 'net +2' });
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
    assert.deepEqual(await live(state), { Ben: 'net -600', Cy: 'net -300', Ann: 'net +900' });
  });

  it('a shove called all in for less lost the call, though its excess came back as an award', async () => {
    const hole = { 0: '7c2d', 1: '8s3h', 2: 'AhAd' };
    const state = settle([1000, 1000, 300], [raise(0, 1000), fold(1), call(2)], deck(hole, DRY));
    assert.ok(state.result?.awards.some((award) => award.seat === 0 && award.amount === 700));
    assert.deepEqual(await live(state), { Ben: 'folded', Cy: 'net +305', Ann: 'net -300' });
  });

  it('a chop with no dead money nets 0, unsigned, because +0 reads as a win', async () => {
    const state = settle([1000, 1000], [call(0), check(1)], deck({ 0: '7c2d', 1: '8s3h' }, 'AsKsQsJsTs'));
    assert.deepEqual(state.result?.netBySeat, { 0: 0, 1: 0 });
    assert.deepEqual(await live(state), { Ben: 'net 0', Ann: 'net 0' });
    const html = await render({ view: redactFor(state, { viewerSeat: 0 }) as unknown as PlayerView });
    assert.doesNotMatch(html, /prl-seat--won/u, 'a chop wins nothing, so no seat is outlined');
  });

  it('a pot winner whose net is a loss says a negative net, because the plate reads nets alone', async () => {
    // Nested eligibility means the engine never makes this, so it is built by hand.
    const state = settle([1000, 1000, 300], [raise(0, 600), call(1), call(2)], deck(ANN_BEST, DRY));
    const view = redactFor(state, { viewerSeat: 0 }) as unknown as PlayerView;
    const result = { ...view.result, netBySeat: { 0: -400, 1: 200, 2: 200 } } as PlayerView['result'];
    assert.deepEqual(await plates({ view: { ...view, result } }), {
      Ben: 'net +200',
      Cy: 'net +200',
      Ann: 'net -400',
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
    assert.deepEqual(lines, { Ben: 'net -600', Cy: 'net 0', Ann: 'net +900' });
  });

  it('take the place of the view’s own result', async () => {
    assert.deepEqual(await plates({ view, netBySeat: { 0: 1, 1: -1, 2: 0 } }), {
      Ben: 'net -1',
      Cy: 'net 0',
      Ann: 'net +1',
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
      !Object.values(lines).some((line) => /\bnet\b|gained|lost|even/u.test(line)),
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

describe('a net plate', () => {
  it('draws the signed figure and says it in units, for this hand, once', async () => {
    const state = settle([1000, 1000, 300], [raise(0, 600), call(1), call(2)], deck(ANN_BEST, DRY));
    const view = { ...(redactFor(state, { viewerSeat: 0 }) as unknown as PlayerView), result: null };
    const lines = plateStatuses(await render({ view, netBySeat: { 0: 1505, 1: -1, 2: 0 } }));
    assert.deepEqual(Object.fromEntries([...lines].map(([name, line]) => [name, line.spoken])), {
      Ben: 'net -1 unit, this hand',
      Cy: 'net 0 units, this hand',
      Ann: 'net +1,505 units, this hand',
    });
    assert.equal(lines.get('Ann')?.shown, 'net +1,505');
  });

  it('is refused by the plate reader when hidden from a screen reader or put in a live region', () => {
    const plate = (attributes: string): string =>
      `<p class="prl-seat__name">Ann</p><p class="prl-seat__status"${attributes}>net +5` +
      '<span class="prl-visually-hidden"> units, this hand</span></p>';
    assert.equal(plateStatuses(plate('')).get('Ann')?.spoken, 'net +5 units, this hand');
    assert.throws(() => plateStatuses(plate(' aria-hidden="true"')), /aria-hidden/u);
    assert.throws(() => plateStatuses(plate(' role="status" aria-live="polite"')), /aria-live/u);
  });

  it('comes from plateNet, signed by the format module, so +0 never reads as a win', () => {
    assert.deepEqual(plateNet(-600), { shown: 'net -600', heard: ' units, this hand' });
    assert.equal(plateNet(-0).shown, 'net 0');
  });
});

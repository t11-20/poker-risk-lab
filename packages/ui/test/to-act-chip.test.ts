/**
 * The table header names the seat to act. The view lists only dealt-in seats, so `toAct` is a chair
 * number and can sit above an empty chair.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { redactFor } from '../../poker-engine/src/index.ts';
import { deal } from '../../poker-engine/test/helpers.ts';
import type { PlayerView } from '../src/view-types.ts';
import { declarationsOf, withoutAtRules } from './support/css-math.ts';
import { loadComponent } from './support/render-component.ts';

type View = { toAct: number | null; viewerSeat: number; seats: unknown };
const toActText = (await loadComponent('components/PokerTable', 'toActText')) as unknown as (
  view: View,
  history?: boolean,
) => string;

const seats = [
  { seat: 0, position: 'BTN' },
  { seat: 2, position: 'SB' },
  { seat: 3, position: 'BB' },
  { seat: 5, position: 'CO' },
];

describe('toActText', () => {
  it('names the seat in that chair, past an empty chair below it (REGRESSION)', () => {
    assert.equal(toActText({ toAct: 2, viewerSeat: 0, seats }), 'SB to act');
    assert.equal(toActText({ toAct: 3, viewerSeat: 0, seats }), 'BB to act');
    assert.equal(toActText({ toAct: 5, viewerSeat: 0, seats }), 'CO to act');
  });

  it("says it is the reader's turn, and says nothing when nobody is to act", () => {
    assert.equal(toActText({ toAct: 0, viewerSeat: 0, seats }), 'Your turn');
    assert.equal(toActText({ toAct: null, viewerSeat: 0, seats }), '');
  });
});

describe('a recorded table', () => {
  it('names the reader as to act, not "Your turn", when it is history', () => {
    assert.equal(toActText({ toAct: 0, viewerSeat: 0, seats }, true), 'You to act');
    assert.equal(toActText({ toAct: 2, viewerSeat: 0, seats }, true), 'SB to act');
  });

  /** The header badges of a fresh three-seat deal, where the button (the viewer) acts first. */
  async function badges(history: boolean | undefined): Promise<readonly string[]> {
    const PokerTable = await loadComponent<{ view: PlayerView; history?: boolean }>(
      'components/PokerTable',
      'PokerTable',
    );
    const { state } = deal({ stacks: [1000, 1000, 1000], config: { smallBlind: 5, bigBlind: 10 } });
    const view = redactFor(state, { viewerSeat: 0 }) as unknown as PlayerView;
    assert.equal(view.toAct, 0, 'the viewer is to act');
    const html = renderToStaticMarkup(
      createElement(PokerTable, { view, ...(history === undefined ? {} : { history }) }),
    );
    const meta = /<ul class="prl-table__meta">([\s\S]*?)<\/ul>/u.exec(html)?.[1] ?? '';
    return [...meta.matchAll(/<li class="([^"]*)">([^<]*)<\/li>/gu)].map((m) => `${m[1]}: ${m[2]}`);
  }

  it('keeps the live prompt and its caution tone when the prop is omitted', async () => {
    assert.deepEqual(await badges(undefined), [
      'prl-badge: Blinds 5/10',
      'prl-badge: Your turn',
      'prl-badge prl-badge--caution: 10 units to call',
    ]);
  });

  it('states the past turn plainly when the prop is set', async () => {
    assert.deepEqual(await badges(true), [
      'prl-badge: Blinds 5/10',
      'prl-badge: You to act',
      'prl-badge: 10 units to call',
    ]);
  });
});

describe('the rim of a past turn', () => {
  const sheet = (path: string): string =>
    withoutAtRules(readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, ''));
  const components = sheet('../src/styles/components.css');
  const rim = (selector: string): string | undefined =>
    declarationsOf(components, selector).get('border-color');

  it('drops the caution rim of a live prompt, beside the rules that draw it (REGRESSION)', () => {
    // A decision already taken looked like one waiting for input. The rule ships with the class that
    // `history` sets, so any page that passes the prop gets it.
    assert.equal(rim('.prl-seat--to-act .prl-seat__plate'), 'var(--prl-caution)');
    assert.equal(rim('.prl-table--history .prl-seat.prl-seat--to-act .prl-seat__plate'), 'var(--prl-line)');
    assert.equal(
      rim('.prl-table--history .prl-seat.prl-seat--self.prl-seat--to-act .prl-seat__plate'),
      'var(--prl-line-strong)',
    );
  });
});

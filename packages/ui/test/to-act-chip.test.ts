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

type View = { toAct: number | null; viewerSeat: number };
const toActText = (await loadComponent('components/PokerTable', 'toActText')) as unknown as (
  view: View,
  history?: boolean,
  names?: Readonly<Record<number, string>>,
) => string;

const names = { 0: 'Ada', 2: 'Quartile', 3: 'Ledger', 5: 'Calling Station' };

describe('toActText', () => {
  it('names the player in that chair, past an empty chair below it (REGRESSION)', () => {
    assert.equal(toActText({ toAct: 2, viewerSeat: 0 }, false, names), 'Quartile to act');
    assert.equal(toActText({ toAct: 3, viewerSeat: 0 }, false, names), 'Ledger to act');
    assert.equal(toActText({ toAct: 5, viewerSeat: 0 }, false, names), 'Calling Station to act');
  });

  it('falls back to the chair number the plate shows for a seat with no name', () => {
    assert.equal(toActText({ toAct: 4, viewerSeat: 0 }, false, names), 'Seat 5 to act');
  });

  it("says it is the reader's turn, and says nothing when nobody is to act", () => {
    assert.equal(toActText({ toAct: 0, viewerSeat: 0 }, false, names), 'Your turn');
    assert.equal(toActText({ toAct: null, viewerSeat: 0 }, false, names), '');
  });

  it('uses the name on the plate, never a position code no plate shows', async () => {
    const PokerTable = await loadComponent<{ view: PlayerView; seatNames: Record<number, string> }>(
      'components/PokerTable',
      'PokerTable',
    );
    const { state } = deal({ stacks: [1000, 1000, 1000], config: { smallBlind: 5, bigBlind: 10 } });
    const view = redactFor(state, { viewerSeat: 1 }) as unknown as PlayerView;
    assert.equal(view.toAct, 0, 'the button acts first three-handed');
    const html = renderToStaticMarkup(
      createElement(PokerTable, { view, seatNames: { 0: 'Quartile', 2: 'Ledger' } }),
    );
    assert.match(html, /<li class="prl-badge">Quartile to act<\/li>/u);
    assert.match(html, /<p class="prl-seat__name">Quartile<\/p>/u);
    assert.doesNotMatch(html, /<li class="prl-badge">(BTN|SB|BB|UTG|HJ|CO) to act<\/li>/u);
  });

  /** A live table names plates from the seat or the roster; `seatNames` is a decoy those paths ignore. */
  async function liveBadge(props: { roster?: unknown; displayName?: string }): Promise<string> {
    const PokerTable = await loadComponent<Record<string, unknown>>('components/PokerTable', 'PokerTable');
    const { state } = deal({ stacks: [1000, 1000, 1000], config: { smallBlind: 5, bigBlind: 10 } });
    const dealt = redactFor(state, { viewerSeat: 1 }) as unknown as PlayerView;
    const view = {
      ...dealt,
      seats: dealt.seats.map((seat) =>
        seat.seat === 0 && props.displayName !== undefined
          ? { ...seat, displayName: props.displayName }
          : seat,
      ),
    };
    const html = renderToStaticMarkup(
      createElement(PokerTable, { view, seatNames: { 0: 'Decoy' }, roster: props.roster }),
    );
    return /<li class="prl-badge">([^<]*) to act<\/li>/u.exec(html)?.[1] ?? '';
  }

  it("names the seat to act from the seat's own display name, as its plate does (REGRESSION)", async () => {
    assert.equal(await liveBadge({ displayName: 'Quartile' }), 'Quartile');
  });

  it('names the seat to act from the roster, as its plate does (REGRESSION)', async () => {
    const member = (seat: number, displayName: string) => ({
      userId: `p${seat}`,
      displayName,
      seat,
      stack: 1000,
      isBot: true,
      botProfile: null,
      botDifficulty: null,
      connected: true,
      owesBlind: false,
    });
    const room = { maxSeats: 3, members: [member(0, 'Ledger'), member(1, 'Reader'), member(2, 'Third')] };
    assert.equal(await liveBadge({ roster: { room, viewerId: 'p1' } }), 'Ledger');
  });
});

describe('a recorded table', () => {
  it('names the reader as to act, not "Your turn", when it is history', () => {
    assert.equal(toActText({ toAct: 0, viewerSeat: 0 }, true, names), 'You to act');
    assert.equal(toActText({ toAct: 2, viewerSeat: 0 }, true, names), 'Quartile to act');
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

describe('a long name in the header', () => {
  it('wraps inside the column instead of running past it (REGRESSION)', () => {
    const components = withoutAtRules(
      readFileSync(new URL('../src/styles/components.css', import.meta.url), 'utf8').replace(
        /\/\*[\s\S]*?\*\//gu,
        '',
      ),
    );
    const badge = declarationsOf(components, '.prl-table__meta > .prl-badge');
    assert.equal(badge.get('white-space'), 'normal');
    assert.equal(badge.get('max-inline-size'), '100%');
    assert.equal(badge.get('border-radius'), 'calc(var(--prl-space-7) / 2)');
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

/**
 * The active plate read "to act / You / 970", a lowercase caption stacked above the name, in reverse
 * order to every other plate (name, stack, status). The cue is now the plate's status line, in the
 * caution ink of the rim and the ring, and still the words, so the turn is never colour alone.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SeatView } from '../src/view-types.ts';
import { ruleValue } from './support/css-math.ts';
import { loadComponent } from './support/render-component.ts';

interface SeatProps {
  readonly seat: SeatView;
  readonly street: 'flop';
  readonly name: string;
  readonly ringIndex: number;
  readonly ringCount: number;
  readonly lastAction?: string | null;
  readonly as?: 'li' | 'div';
}

const SEAT: SeatView = {
  seat: 0,
  playerId: 'fixture-user',
  stack: 970,
  committedThisStreet: 0,
  committedTotal: 30,
  status: 'active',
  position: 'BB',
  holeCards: null,
  isSelf: true,
  isButton: false,
  isToAct: true,
};

async function plate(seat: Partial<SeatView>, lastAction: string | null = null): Promise<string> {
  const Seat = await loadComponent<SeatProps>('components/Seat', 'Seat');
  const markup = renderToStaticMarkup(
    createElement(Seat, {
      seat: { ...SEAT, ...seat },
      street: 'flop',
      name: 'Ada',
      ringIndex: 0,
      ringCount: 6,
      lastAction,
      as: 'div',
    }),
  );
  const found = /<div class="prl-seat__plate">([\s\S]*?)<\/div><(?:figure|\/div)/u.exec(markup);
  assert.ok(found !== null, `no plate in the rendered seat:\n${markup}`);
  return found[1] ?? '';
}

/** The plate's drawn parts, in document order, by class. */
const lines = (markup: string): string[] =>
  [...markup.matchAll(/<(?:p|dl|span) class="(prl-seat__(?:name|stats|status|turn))"/gu)].map(
    (match) => match[1] ?? '',
  );

describe('the turn cue is the plate’s status line', () => {
  it('comes after the name and the stack, in the status slot', async () => {
    const markup = await plate({});
    assert.deepEqual(lines(markup), [
      'prl-seat__name',
      'prl-seat__stats',
      'prl-seat__status',
      'prl-seat__turn',
    ]);
    assert.match(markup, /<p class="prl-seat__status"><span class="prl-seat__turn">to act<\/span><\/p>/u);
  });

  it('shares the line with what the seat has in, as "to act · 10 in"', async () => {
    const markup = await plate({ committedThisStreet: 10 });
    assert.match(
      markup,
      /<p class="prl-seat__status"><span class="prl-seat__turn">to act<\/span><span aria-hidden="true"> · <\/span><span class="prl-visually-hidden">, <\/span>10 in<\/p>/u,
    );
  });

  it('leaves a seat that is not to act with its own status line and no cue', async () => {
    const markup = await plate({ isToAct: false }, 'called 10');
    assert.ok(!markup.includes('prl-seat__turn'), markup);
    assert.match(markup, /<p class="prl-seat__status">called 10<\/p>/u);
  });

  it('drops an earlier action when the seat is to act again, retaining its commitment', async () => {
    const markup = await plate({ committedThisStreet: 10 }, 'checked');
    assert.doesNotMatch(markup, /checked/u);
    const line =
      '<p class="prl-seat__status"><span class="prl-seat__turn">to act</span>' +
      '<span aria-hidden="true"> · </span><span class="prl-visually-hidden">, </span>10 in</p>';
    assert.ok(markup.includes(line), markup);
  });
});

const css = readFileSync(new URL('../src/styles/components.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//gu,
  '',
);

describe('its ink', () => {
  it('is the caution ink of the rim and the ring on a live table', () => {
    assert.equal(ruleValue(css, '.prl-seat__turn', 'color'), 'var(--prl-caution)');
  });

  it('is the line’s own ink on a history table, which drops the live prompt’s caution', () => {
    const history = ruleValue(css, '.prl-table--history .prl-seat--to-act .prl-seat__turn', 'color');
    assert.ok(history !== undefined && history !== 'var(--prl-caution)', String(history));
  });
});

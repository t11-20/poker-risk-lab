/**
 * The home page's hand is computed, not written down. The product's first claim is that nothing is
 * looked up, so no literal percentage may sit in the markup that shows the first figure.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareHands, evaluate, parseCards } from '@prl/poker-engine';
import { exactEquity, exactRange, potOdds } from '@prl/poker-math';
import { createElement, type ReactElement } from 'react';
import {
  findAll,
  hasClass,
  type MarkupElement,
  markupTree,
} from '../../../packages/ui/test/support/markup-tree.ts';
import { plainHandName } from '../src/lib/hand-name.ts';
import { type HomeSpot, homeEndings, homeSpot } from '../src/lib/home-spot.ts';
import { importPage, markup } from './page-render.ts';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

describe('the home page hand', () => {
  const spot = homeSpot();

  it('prices the call from the pot and the bet', () => {
    assert.equal(spot.need, potOdds(spot.pot, spot.toCall).breakEvenEquity);
    assert.equal(spot.need, spot.toCall / (spot.pot + spot.toCall));
  });

  it('takes its equity from an exact enumeration of the runouts still to come', () => {
    const result = exactEquity({
      players: [
        { label: 'you', range: exactRange(spot.yours) },
        { label: 'them', range: exactRange(spot.theirs) },
      ],
      board: spot.board,
    });
    assert.equal(result.method, 'exact-enumeration');
    assert.equal(spot.have, result.players[0]?.equity);
    // A flop leaves 45 unseen cards for the turn and river: C(45, 2) runouts.
    assert.equal(spot.runouts, (45 * 44) / 2);
  });

  it('one ending wins, one loses, by the engine', () => {
    assert.deepEqual(
      spot.endings.map(({ wins }) => wins),
      [true, false],
    );
    for (const { cards, wins, name } of spot.endings) {
      const mine = evaluate([...spot.yours, ...spot.board, ...cards]);
      const rival = evaluate([...spot.theirs, ...spot.board, ...cards]);
      assert.equal(compareHands(mine, rival) > 0, wins);
      assert.equal(name, plainHandName(wins ? mine : rival), 'the sentence names the hand that won');
    }
  });

  it('refuses endings that do not split into one win and one loss, or that reuse a card', () => {
    const { yours, theirs, board } = spot;
    const of = (...runouts: string[]) => homeEndings(yours, theirs, board, runouts.map(parseCards));
    assert.equal(of('9s 4d', '8h 3c').length, 2);
    assert.throws(() => of('9s 4d', '9s 4c'), /one win and one loss/u);
    assert.throws(() => of('8h 3c', '8h 3d'), /one win and one loss/u);
    assert.throws(() => of('9s 4d', 'Kh 3c'), /already dealt/u);
  });

  it('writes no percentage into the markup that shows it', () => {
    for (const file of [join('components', 'HomeSpot.tsx'), join('app', 'page.tsx')]) {
      const source = readFileSync(join(SRC, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gmu, '');
      assert.doesNotMatch(source, /\d+(?:\.\d+)?\s*%/u, `${file} carries a literal percentage`);
    }
  });

  it('states the assumption its conclusion rests on (PR #40 review)', () => {
    // Equity is computed to the river with no more betting, so the conclusion must carry that condition.
    const source = readFileSync(join(SRC, 'components', 'HomeSpot.tsx'), 'utf8');
    assert.match(source, /If nobody bets again before the river/u);
  });
});

const { HomeSpot: Section } = await importPage<{ HomeSpot(props: { spot: HomeSpot }): ReactElement }>(
  '../src/components/HomeSpot.tsx',
);

describe('the choice on the home page', () => {
  const spot = homeSpot();
  const html = markup(createElement(Section, { spot }));
  const root = markupTree(html);
  const one = (name: string): MarkupElement => {
    const found = findAll(root, (element) => hasClass(element, name));
    assert.equal(found.length, 1, `${found.length} elements have the class ${name}`);
    return found[0] as MarkupElement;
  };
  const css = readFileSync(join(SRC, 'styles', 'home.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');

  it('offers two native radios in one named group, with neither picked for the reader', () => {
    const radios = findAll(one('prl-spot__choice'), ({ tag }) => tag === 'input');
    assert.deepEqual(
      radios.map(({ attributes }) => [
        attributes.get('type'),
        attributes.get('name'),
        attributes.get('value'),
      ]),
      [
        ['radio', 'home-spot', 'fold'],
        ['radio', 'home-spot', 'call'],
      ],
    );
    assert.ok(radios.every(({ attributes }) => !attributes.has('checked')));
    assert.match(html, /<legend[^>]*>They bet 40\. The pot is now 120\. What do you do\?<\/legend>/u);
  });

  it('keeps the answer out of the page until a radio is checked, with no script', () => {
    const unchecked = '.prl-spot:not(:has(.prl-spot__radio:checked)) .prl-spot__answer';
    const rule = (selector: string): string =>
      css.split('}').find((block) => block.split('{')[0]?.trim().split(/,\s+/u).includes(selector)) ?? '';
    assert.match(rule(unchecked), /display: none;/u);
    for (const value of ['fold', 'call']) {
      const line = `.prl-spot:not(:has(.prl-spot__radio[value="${value}"]:checked)) .prl-spot__line--${value}`;
      assert.match(rule(line), /display: none;/u, value);
    }
    assert.doesNotMatch(readFileSync(join(SRC, 'components', 'HomeSpot.tsx'), 'utf8'), /'use client'/u);
  });

  it('lets nothing outside the answer name or describe itself with text inside it', () => {
    // An idref into a `display: none` element is still read out, which would give the answer early.
    const inside = new Set(
      findAll(one('prl-spot__answer'), () => true).flatMap(({ attributes }) => attributes.get('id') ?? []),
    );
    const refs = findAll(root, () => true).flatMap(({ attributes }) =>
      ['aria-labelledby', 'aria-describedby', 'aria-details', 'aria-controls'].flatMap(
        (name) => attributes.get(name)?.split(/\s+/u) ?? [],
      ),
    );
    assert.deepEqual(
      refs.filter((id) => inside.has(id)),
      [],
    );
  });

  it('puts the answer next after the choice, under a heading, with the lesson link inside', () => {
    const order = ['</fieldset>', 'role="status"', 'prl-spot__answer', '<h2', 'href="/learn/pot-odds"'];
    const at = order.map((part) => html.indexOf(part));
    assert.ok(at.every((place) => place > 0));
    assert.deepEqual(
      at,
      [...at].sort((a, b) => a - b),
    );
  });

  it('says how the call ends both ways in the words the plan gives', () => {
    const text = html.replace(/<\/?strong>/gu, '').replace(/<[^>]+>/gu, '|');
    assert.match(text, /The call wins with a flush[^|]*\./u);
    assert.match(text, /The call loses to a pair of kings\./u);
    assert.match(text, /You need 25\.0% of the pot to break even\./u);
    assert.match(text, /You have 45\.6%, counted over all 990 ways the last two cards can fall\./u);
  });
});

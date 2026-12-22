/** Each drawn example has to be the hand its row names, as the real evaluator scores it. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { categoryName, categoryOf, evaluate, parseCards } from '../../poker-engine/src/index.ts';
import { HAND_RANKINGS } from '../src/hand-rankings.ts';
import type { HandRankingsProps } from '../src/index.ts';
import { loadComponent } from './support/render-component.ts';

const HandRankings = await loadComponent<HandRankingsProps>('components/HandRankings', 'HandRankings');

describe('the hand ranking chart', () => {
  it('lists all nine kinds, strongest first, each with an example that scores as it says', () => {
    assert.deepEqual(
      HAND_RANKINGS.map((row) => row.category),
      [8, 7, 6, 5, 4, 3, 2, 1, 0],
    );
    const scores = HAND_RANKINGS.map((row) => {
      const score = evaluate(parseCards(row.example.join(' ')));
      assert.equal(categoryOf(score), row.category, row.name);
      assert.equal(categoryName(score), row.name.toLowerCase().replace('one pair', 'pair'));
      return score;
    });
    for (const [index, score] of scores.slice(1).entries()) assert.ok((scores[index] ?? 0) > score);
  });

  it('says the order in words and numbers every row, so two columns cannot be misread', () => {
    const html = renderToStaticMarkup(createElement(HandRankings, {}));
    assert.match(html, /Strongest first\./u);
    const names = [...html.matchAll(/<strong>([^<]+)<\/strong>/gu)].map((match) => match[1]);
    assert.deepEqual(
      names,
      HAND_RANKINGS.map((row, index) => `${index + 1}. ${row.name}`),
    );
  });

  it('says which row the reader holds, once, and nothing before there is a hand', () => {
    const held = renderToStaticMarkup(createElement(HandRankings, { current: 1 }));
    assert.equal(held.match(/Your hand now/gu)?.length, 1);
    assert.match(held, /<strong>8\. One pair<\/strong><span[^>]*>Your hand now/u);
    assert.doesNotMatch(renderToStaticMarkup(createElement(HandRankings, {})), /Your hand now/u);
  });

  it('fetches no card image until it is opened', () => {
    const closed = renderToStaticMarkup(createElement(HandRankings, {}));
    assert.match(closed, /What beats what/u);
    assert.doesNotMatch(closed, /<img/u);
  });
});

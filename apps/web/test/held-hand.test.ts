import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { HAND_CATEGORY, parseCards } from '@prl/poker-engine';
import { heldHand } from '../src/lib/held-hand.ts';

const held = (hole: string, board = '') => heldHand(parseCards(hole), board === '' ? [] : parseCards(board));

test('names the best hand the reader can make on every street from the flop', () => {
  assert.deepEqual(held('7h 7d', 'As Kc 2d'), { category: HAND_CATEGORY.pair, name: 'a pair of sevens' });
  assert.equal(held('Ah 9d', 'As 9c 2d 5h')?.name, 'two pair, aces and nines');
  assert.equal(held('Kh 9d', '4s 7c 2d')?.name, 'no pair, king high');
  assert.equal(held('Ah Kh', 'Qh 9h 2h 3c 3d')?.category, HAND_CATEGORY.flush);
});

test('before the flop names a pair and nothing else', () => {
  assert.deepEqual(held('6h 6d'), { category: HAND_CATEGORY.pair, name: 'a pair of sixes' });
  assert.equal(held('Ah Kd'), null);
});

test('the table passes it to the line by the buttons and to the hand chart, and not once the hand is over', () => {
  const stage = readFileSync(new URL('../src/components/TableStage.tsx', import.meta.url), 'utf8');
  assert.match(stage, /className="prl-play__held">\{`You have \$\{held\.name\}\.`\}/u);
  assert.match(stage, /<HandRankings current=\{held\?\.category \?\? null\} \/>/u);
  assert.match(stage, /view\.street === 'complete' \? null : heldHand\(/u);
});

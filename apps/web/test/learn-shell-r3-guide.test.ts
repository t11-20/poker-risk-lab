import assert from 'node:assert/strict';
import { it } from 'node:test';
import { read } from './learn-shell-r3-support.ts';

it('names Poker Risk Lab in the site-wide guide', () => {
  assert.match(read('../src/components/GuidedTour.tsx'), /prl-tour__title">How to use Poker Risk Lab</u);
});

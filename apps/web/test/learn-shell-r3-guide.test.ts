import assert from 'node:assert/strict';
import { it } from 'node:test';
import { TOUR_GUIDE_TITLES } from '../src/lib/tour.ts';
import { read } from './learn-shell-r3-support.ts';

it('names Poker Risk Lab in the site-wide guide', () => {
  assert.equal(TOUR_GUIDE_TITLES.path, 'How to use Poker Risk Lab');
  assert.match(
    read('../src/components/GuidedTour.tsx'),
    /prl-tour__title">\{TOUR_GUIDE_TITLES\[state\.guide\]\}</u,
  );
});

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createElement, type ReactElement } from 'react';
import { type HomeSpot, homeSpot } from '../src/lib/home-spot.ts';
import { importPage, markup } from './page-render.ts';

it('renders the opposing hand with cards as large as those on the board', async () => {
  const { HomeSpot: Section } = await importPage<{ HomeSpot(props: { spot: HomeSpot }): ReactElement }>(
    '../src/components/HomeSpot.tsx',
  );
  const html = markup(createElement(Section, { spot: homeSpot() }));
  const hand = html.match(/prl-spot__hand--theirs">([\s\S]*?)<\/div><\/div>/u)?.[1] ?? '';
  assert.equal((hand.match(/prl-card--md\b/gu) ?? []).length, 2);
});

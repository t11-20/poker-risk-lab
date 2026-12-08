import assert from 'node:assert/strict';
import { it } from 'node:test';
import { lessonById } from '@prl/content';
import { createElement, type ReactElement } from 'react';
import { declarationsOf } from '../../../packages/ui/test/support/css-math.ts';
import { importPage, markup } from './page-render.ts';
import { styles } from './learn-shell-r3-support.ts';

it('shows outs figures once while keeping the cards and card-by-card notes', async () => {
  const { LiveCalculation } = await importPage<{
    LiveCalculation(props: Record<string, unknown>): ReactElement;
  }>('../src/components/LiveCalculation.tsx');
  const block = lessonById('counting-outs')?.blocks.find(
    (block) => block.kind === 'liveCalculation' && block.calculation.kind === 'outs',
  );
  assert.ok(block?.kind === 'liveCalculation');
  const html = markup(
    createElement(LiveCalculation, { calculation: block.calculation, caption: 'Outs example' }),
  );
  assert.match(html, /Clean outs/u);
  assert.match(html, /Dirty outs/u);
  assert.match(html, /prl-outs__bucket--clean/u);
  assert.match(html, /prl-outs__bucket--dirty/u);
  assert.match(html, /Card by card/u);
  assert.doesNotMatch(html, /prl-outs__(?:count|meaning)/u);
  assert.equal(
    declarationsOf(styles('learn'), '.prl-learn-calc .prl-outs__buckets').get('align-items'),
    'start',
  );
});

/**
 * The callout that says the clock ran out came after the band's "Hand over." and Deal, so a reader
 * working down the page dealt again before reading why they folded (834x1112). It now sits above the
 * band for its whole life: under the table, before the result card.
 */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createElement, type ReactElement } from 'react';
import type { TableState } from '../src/lib/use-live-table.ts';
import { importPage, markup } from './page-render.ts';

const { COMPLETED_HAND_VIEW } = await import('../src/fixtures/table.ts');
const { TableStage } = await importPage<{
  TableStage: (props: {
    status: 'complete' | 'ready';
    view: TableState['view'];
    report: null;
    autoActed?: string | null;
    summary?: readonly string[];
    dealNext?: { onDeal: () => void; disabled: boolean };
  }) => ReactElement;
}>('../src/components/TableStage.tsx');

const NOTICE = 'Your clock ran out, so the server folded for you.';
const at = (html: string, needle: string): number => {
  const index = html.indexOf(needle);
  assert.ok(index >= 0, `"${needle}" is not on the page`);
  return index;
};

it('puts the clock callout above the band, and above the result card, once the hand is over', () => {
  const html = markup(
    createElement(TableStage, {
      status: 'complete',
      view: COMPLETED_HAND_VIEW,
      report: null,
      autoActed: NOTICE,
      summary: ['Ada won 120 units with two pair.'],
      dealNext: { onDeal: () => undefined, disabled: false },
    }),
  );
  const clock = at(html, 'The clock ran out');
  assert.ok(clock < at(html, 'class="prl-play__decision"'), 'the callout comes after the band');
  assert.ok(clock < at(html, 'How the hand ended'), 'the reason comes after the result');
  assert.equal(html.split('The clock ran out').length, 2, 'drawn once');
});

it('keeps the same place while the hand runs on after the server checked for the reader', () => {
  const html = markup(
    createElement(TableStage, {
      status: 'ready',
      view: COMPLETED_HAND_VIEW,
      report: null,
      autoActed: NOTICE,
    }),
  );
  assert.ok(at(html, 'The clock ran out') < at(html, 'class="prl-play__decision"'));
});

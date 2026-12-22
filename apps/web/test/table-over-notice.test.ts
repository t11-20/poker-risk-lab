/**
 * The band's notice once the reader has won every bot's last unit: who won, and the one way on. Rendered
 * through Next's SWC like the other page tests, because it imports `@prl/ui`.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createElement, type ReactElement } from 'react';
import type { TableOverNoticeProps } from '../src/components/TableOverNotice.tsx';
import { importPage, markup } from './page-render.ts';

const { TableOverNotice } = await importPage<{
  TableOverNotice: (props: TableOverNoticeProps) => ReactElement | null;
}>('../src/components/TableOverNotice.tsx');

const noop = (): undefined => undefined;
const render = (props: Omit<TableOverNoticeProps, 'onStartFresh' | 'ready'>, ready = true): string =>
  markup(createElement(TableOverNotice, { ...props, ready, onStartFresh: noop }));
const text = (html: string): string =>
  html
    .replace(/<[^>]+>/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();

describe('the table says who won and what to do next', () => {
  it('names the beaten Legend and offers a new match or another opponent', () => {
    const html = render({ over: { kind: 'won', opponents: ['The Rock'] }, inLegendMatch: true });
    assert.match(text(html), /You won the match/u);
    assert.match(text(html), /The Rock is out of units, so the match is over\./u);
    assert.match(html, /<button[^>]*>Start a new match<\/button>/u);
    assert.match(html, /<a[^>]*href="\/legends"[^>]*>Choose another opponent<\/a>/u);
    assert.doesNotMatch(html, /Deal the next hand/u);
  });

  it('offers a fresh bot table once every bot is out', () => {
    const html = render({ over: { kind: 'won', opponents: ['A', 'B'] }, inLegendMatch: false });
    assert.match(text(html), /You won the table/u);
    assert.match(text(html), /Every bot is out of units, so no more hands can be dealt here\./u);
    assert.match(text(html), /A fresh table starts everyone at 1,000 units\./u);
    assert.match(html, /<button[^>]*>Start a fresh table<\/button>/u);
  });

  it('offers no second press while the new table is being set up', () => {
    for (const inLegendMatch of [true, false]) {
      const html = render({ over: { kind: 'won', opponents: ['The Rock'] }, inLegendMatch }, false);
      assert.match(text(html), /out of units/u);
      assert.doesNotMatch(html, /<button/u);
    }
  });

  it('says nothing while somebody can still play, or when the reader only waits for a person', () => {
    for (const html of [
      render({ over: null, inLegendMatch: true }),
      render({ over: { kind: 'alone' }, inLegendMatch: false }),
    ]) {
      assert.equal(text(html), '');
      assert.doesNotMatch(html, /<button|prl-callout/u);
    }
  });

  it('keeps a polite region mounted empty, so the win is announced when it arrives', () => {
    const region = /<p aria-live="polite" class="prl-visually-hidden" role="status">([^<]*)<\/p>/u;
    assert.equal(region.exec(render({ over: null, inLegendMatch: true }))?.[1], '');
    const won = { kind: 'won', opponents: ['The Rock'] } as const;
    assert.equal(region.exec(render({ over: won, inLegendMatch: true }))?.[1], 'You won the match');
    assert.equal(region.exec(render({ over: won, inLegendMatch: false }))?.[1], 'You won the table');
    // The button leaving while a new match is set up must not change what was announced.
    assert.equal(region.exec(render({ over: won, inLegendMatch: true }, false))?.[1], 'You won the match');
  });

  it('keeps every sentence short', () => {
    for (const inLegendMatch of [true, false]) {
      const words = text(render({ over: { kind: 'won', opponents: ['The Rock'] }, inLegendMatch }));
      for (const sentence of words.split(/(?<=\.)\s/u)) {
        assert.ok(sentence.split(' ').length <= 25, `"${sentence}" is over 25 words`);
      }
    }
  });
});

describe('the live table puts it in the band and wires the way on', () => {
  const live = readFileSync(new URL('../src/app/play/LiveTable.tsx', import.meta.url), 'utf8');

  it('renders the notice with the press that builds a new table or match', () => {
    assert.match(
      live,
      /<TableOverNotice\s+over=\{live\.tableOver\}\s+inLegendMatch=\{legendMatch !== undefined\}\s+ready=\{live\.phase === 'ready'\}\s+onStartFresh=\{startFresh\}/u,
    );
    assert.match(live, /tableOver: live\.tableOver,\s*\}\);/u, 'the deal offer ignores who is left to play');
  });
});

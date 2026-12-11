import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import type { ReactElement } from 'react';
import { ruleValue } from '../../../packages/ui/test/support/css-math.ts';
import { importPage, markup } from './page-render.ts';

it('gives the large-text layout audit a finished hand with the review and next-hand buttons', async () => {
  const { default: PlayPage } = await importPage<{
    default: (props: { searchParams: Promise<{ state: string }> }) => Promise<ReactElement>;
  }>('../src/app/play/page.tsx');
  const html = markup(await PlayPage({ searchParams: Promise.resolve({ state: 'complete' }) }));
  const row = /class="prl-action-bar__idle-action"><div class="prl-btn-row">/u;
  const review = /<a class="[^"]*\bprl-play__band-review" href="\/review\/hand-0042">Review this hand<\/a>/u;
  const next = /<button[^>]* disabled[^>]*>[^<]*Deal the next hand<\/button>/u;
  assert.match(html, new RegExp(row.source + review.source + next.source, 'u'));
});

it('allows the next-hand button and its wrapper to fit the action bar', () => {
  const path = new URL('../../../packages/ui/src/styles/components.css', import.meta.url);
  const css = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
  assert.equal(ruleValue(css, '.prl-action-bar__idle-action', 'flex'), '0 1 auto');
  assert.equal(ruleValue(css, '.prl-action-bar__idle-action', 'min-inline-size'), '0');
  assert.equal(ruleValue(css, '.prl-action-bar__idle-action > .prl-btn', 'max-inline-size'), '100%');
});

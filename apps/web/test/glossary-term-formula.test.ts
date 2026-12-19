/**
 * The popover's formula takes the lesson's per-line markup and type. The panel sits inside lesson
 * paragraphs, so it must stay phrasing content, and it renders only while open.
 */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { GlossaryEntry } from '@prl/contracts';
import { createElement, type ReactElement } from 'react';
import { declarationsOf, ruleValue } from '../../../packages/ui/test/support/css-math.ts';
import { ClientHooks, importWithClientHooks } from './client-hooks.ts';
import { read, styles } from './learn-shell-r3-support.ts';
import { markup } from './page-render.ts';

const { GlossaryTerm } = await importWithClientHooks<{
  GlossaryTerm(props: { entry: GlossaryEntry }): ReactElement;
}>('../src/components/GlossaryTerm.tsx');

const entry: GlossaryEntry = {
  id: 'pot-odds',
  term: 'Pot odds',
  short: 'the price of a call compared here',
  definition: 'The price of a call.',
  aliases: [],
  topics: [],
  formula: 'price = call / (pot + call)\nbreak-even equity = price',
};

function openPanel(): string {
  const hooks = new ClientHooks();
  // The first hook slot is the `open` state; seeding it renders the panel a click would open.
  hooks.render(() => hooks.slot(() => ({ value: true })));
  const html = hooks.render(() => markup(createElement(GlossaryTerm, { entry })));
  assert.match(html, /class="prl-term__panel"/u, 'the panel did not render open');
  return html;
}

it('renders the open popover formula as phrasing content, one line span per written line', () => {
  const html = openPanel();
  assert.match(
    html,
    /<span class="prl-term__definition"><strong>the price of a call compared here<\/strong> The price of a call\.<\/span>/u,
  );
  assert.doesNotMatch(html, /<(?:pre|div)\b/u);
  const wrapper = '<span class="prl-formula__expression prl-term__formula">';
  const start = html.indexOf(wrapper);
  assert.ok(start >= 0, 'no popover formula');
  const expression = html.slice(
    start + wrapper.length,
    html.indexOf('</span><span class="prl-term__topics"'),
  );
  assert.equal(
    expression,
    '<span class="prl-formula__line"><code>price = call / (pot + call)\n</code></span>' +
      '<span class="prl-formula__line"><code>break-even equity = price</code></span>',
  );
});

it('falls back to the definition when an older payload omits the short meaning', () => {
  const legacy = { ...entry, short: undefined } as unknown as GlossaryEntry;
  const hooks = new ClientHooks();
  hooks.render(() => hooks.slot(() => ({ value: true })));
  const html = hooks.render(() => markup(createElement(GlossaryTerm, { entry: legacy })));
  assert.match(html, /<span class="prl-term__definition"><strong>The price of a call\.<\/strong><\/span>/u);
  assert.equal(html.split('The price of a call.').length - 1, 1);
});

it('leaves the popover formula the lesson formula’s size and leading', () => {
  const ui = read('../../../packages/ui/src/styles/components.css').replace(/\/\*[\s\S]*?\*\//gu, '');
  const learn = read('../src/styles/learn.css').replace(/\/\*[\s\S]*?\*\//gu, '');
  const lesson = declarationsOf(ui, '.prl-formula__expression');
  assert.equal(lesson.get('font-size'), 'var(--prl-type-body-sm)');
  assert.equal(lesson.get('line-height'), 'var(--prl-leading-snug)');
  const popoverRules = [...learn.matchAll(/([^{}]+)\{([^{}]*)\}/gu)].filter(([, selector = '']) =>
    selector.includes('prl-term__formula'),
  );
  assert.ok(popoverRules.length > 0, 'read no .prl-term__formula rule');
  for (const [, selector = '', body = ''] of popoverRules) {
    assert.doesNotMatch(
      body,
      /(?:^|;)\s*(?:font(?:-[a-z]+)?|line-height|white-space)\s*:/u,
      `${selector.trim()} overrides the lesson formula's type`,
    );
  }
  const code = declarationsOf(ui, '.prl-formula__expression code');
  assert.equal(code.get('padding'), '0');
  assert.equal(code.get('background'), 'none');
});

it('gives the popover and glossary formulas the same inset below 10em', () => {
  const tiny = styles('learn', '(width < 20em)', '(width < 10em)');
  assert.equal(ruleValue(tiny, '.prl-learn-glossary__formula', 'padding-inline'), '12px');
  assert.equal(ruleValue(tiny, '.prl-term__formula', 'padding-inline'), '12px');
});

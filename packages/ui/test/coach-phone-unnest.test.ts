import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { conditionalBlocks, declarationsOf } from './support/css-math.ts';

const css = readFileSync(new URL('../src/styles/components.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//gu,
  '',
);

const PHONE = '(20em <= width < 37.5em)';
const PANEL = '.prl-coach[data-unnest-on-phone]';
const SECTION = `${PANEL} .prl-coach__section`;
const phone = conditionalBlocks(css).find((block) => block.condition === PHONE && block.body.includes(PANEL));

describe('the opt-in Coach panel on a phone', () => {
  it('drops the outer box and keeps the sections boxed with a narrower inset', () => {
    assert.ok(phone, 'no Coach unnest rules in the phone media block');
    const panel = declarationsOf(phone.body, PANEL);
    assert.equal(panel.get('padding-inline'), '0');
    assert.equal(panel.get('border-inline'), '0');
    assert.equal(panel.get('border-radius'), '0');
    assert.equal(panel.get('background-color'), 'transparent');
    assert.equal(declarationsOf(phone.body, SECTION).get('padding-inline'), 'var(--prl-space-5)');
  });

  it('requires the opt-in on each Coach selector in the phone block', () => {
    assert.ok(phone);
    const selectors = [...phone.body.matchAll(/([^{}]+)\{[^{}]*\}/gu)]
      .flatMap(([, list = '']) => list.split(',').map((selector) => selector.trim()))
      .filter((selector) => /\.prl-coach\b|\.prl-coach__/u.test(selector));
    assert.deepEqual(selectors, [PANEL, SECTION]);
  });

  it('applies at no other width, including inside conditional rules', () => {
    assert.ok(phone);
    const outsidePhone = css.slice(0, phone.start) + css.slice(phone.end);
    assert.ok(
      !outsidePhone.includes('data-unnest-on-phone'),
      'found a Coach opt-in rule outside the phone block',
    );
  });
});

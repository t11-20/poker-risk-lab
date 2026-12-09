import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { atRuleBodies, ruleValue, withMedia } from './support/css-math.ts';

const PHONE = '(width < 20em)';
const NARROW = '(width < 10em)';
const sheet = (file: string) =>
  readFileSync(new URL(`../src/styles/${file}.css`, import.meta.url), 'utf8').replace(
    /\/\*[\s\S]*?\*\//gu,
    '',
  );

const rules = {
  components: [
    [
      ['.prl-btn', '.prl-btn--md', '.prl-btn--lg'],
      { display: 'block', 'padding-inline': '32px', 'text-align': 'center' },
    ],
    [['.prl-chip'], { 'padding-inline': '12px', display: 'inline-block' }],
    [['.prl-badge'], { 'white-space': 'normal' }],
    [['.prl-callout__marker'], { display: 'inline-block' }],
    [['.prl-chip__glyph'], { 'margin-inline-end': 'var(--prl-space-2)' }],
    [['.prl-callout__marker > [aria-hidden="true"]'], { 'margin-inline-end': 'var(--prl-space-3)' }],
    [
      [
        '.prl-panel',
        '.prl-callout',
        '.prl-formula',
        '.prl-assumptions',
        '.prl-empty',
        '.prl-coach',
        '.prl-coach__section',
        '.prl-suggestion',
        '.prl-uncertainty',
        '.prl-stat',
        '.prl-action-bar',
        '.prl-sizer',
      ],
      { 'padding-inline': '12px' },
    ],
    [
      ['.prl-coach__list', '.prl-suggestion__changes', '.prl-uncertainty__limitations'],
      { 'padding-inline-start': '24px' },
    ],
    [['.prl-table__field'], { '--prl-felt-inner': '64px' }],
    [['.prl-table__centre .prl-pot:has(.prl-pot__sides)'], { 'padding-inline': '32px' }],
    [['.prl-pot__side'], { 'grid-template-columns': 'minmax(0, 1fr)' }],
    [['.prl-pot__side-seats'], { 'grid-column': '1' }],
    [['.prl-pot__side-amount'], { 'white-space': 'normal' }],
    [['.prl-card--sm'], { '--prl-card-w': '64px' }],
    [
      ['.prl-hand-glance', '.prl-hand-glance__hand', '.prl-hand-glance__now', '.prl-hand-glance__cards'],
      { 'min-inline-size': '0' },
    ],
    [['.prl-metric__value'], { 'overflow-wrap': 'anywhere' }],
  ],
  'card-picker': [
    [['.prl-picker__card'], { 'grid-template-columns': 'minmax(0, 1fr)', 'padding-inline': '0' }],
    [['.prl-picker__card[aria-disabled="true"]'], { 'grid-template-areas': '"face" "used"' }],
    [['.prl-picker__card .prl-card'], { '--prl-card-w': '64px' }],
    [
      ['.prl-picker__used'],
      {
        'grid-area': 'used',
        'max-inline-size': '100%',
        'padding-inline': '0',
        'text-align': 'center',
        'white-space': 'normal',
        'overflow-wrap': 'anywhere',
      },
    ],
  ],
} as const;

for (const [file, expected] of Object.entries(rules)) {
  it(`applies the narrow large-text rules in ${file}.css`, () => {
    const css = sheet(file);
    const narrow = atRuleBodies(css, `@media ${NARROW}`);
    const phone = withMedia(css, '(width < 37.5em)', PHONE);
    const cascade = withMedia(css, '(width < 37.5em)', PHONE, NARROW);
    for (const [selectors, declarations] of expected) {
      for (const selector of selectors) {
        for (const [property, value] of Object.entries(declarations)) {
          if (property === 'overflow-wrap' && value === 'anywhere') {
            assert.notEqual(
              ruleValue(phone, selector, property),
              value,
              `${selector} must not break anywhere at 200%`,
            );
          }
          assert.equal(ruleValue(narrow, selector, property), value, `${selector} ${property} below 10em`);
          assert.equal(
            ruleValue(cascade, selector, property),
            value,
            `${selector} ${property} in the cascade`,
          );
        }
      }
    }
  });
}

it('wraps card runs at the 320px boundary at 200% text and keeps each card together', () => {
  const css = sheet('components');
  const run = '.prl-card-text';
  const card = '.prl-card-text__card';
  const phone = withMedia(css, '(width < 37.5em)', PHONE);
  const boundary = withMedia(css, '(width < 37.5em)', PHONE, '(width <= 10em)');
  assert.equal(ruleValue(phone, run, 'white-space'), 'nowrap');
  assert.equal(ruleValue(phone, '.prl-badge', 'white-space'), 'nowrap');
  assert.equal(ruleValue(boundary, run, 'white-space'), 'normal');
  assert.equal(ruleValue(boundary, card, 'white-space'), 'nowrap');
  assert.equal(ruleValue(boundary, '.prl-badge', 'white-space'), 'nowrap', 'badges wrap only below 10em');
});

it('keeps the four suit columns, the wider chip inset and the emergency word break at 200% text', () => {
  const deck = '.prl-picker__deck';
  const picker = withMedia(sheet('card-picker'), PHONE, NARROW);
  assert.equal(ruleValue(picker, deck, '--prl-picker-cols'), '4');
  assert.equal(ruleValue(picker, deck, 'grid-auto-flow'), 'column');
  assert.equal(ruleValue(picker, deck, 'grid-template-rows'), 'repeat(13, auto)');
  assert.equal(
    ruleValue(withMedia(sheet('components'), PHONE), '.prl-chip', 'padding-inline'),
    'var(--prl-space-3)',
  );
  assert.equal(ruleValue(withMedia(sheet('base'), PHONE), 'body', 'overflow-wrap'), 'break-word');
  assert.equal(ruleValue(sheet('base'), 'body', 'overflow-wrap'), undefined);
});

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { atRuleBodies, ruleValue } from '../../../packages/ui/test/support/css-math.ts';
import { NARROW, PHONE, read, styles } from './learn-shell-r3-support.ts';

const EXTREME = '(width < 10em)';
const rules = {
  learn: [
    [['.prl-learn-lesson'], { '--prl-learn-sheet-x': '12px' }],
    [
      [
        '.prl-learn-onboarding',
        '.prl-learn-glossary__entry',
        '.prl-learn-glossary__formula',
        '.prl-learn-scenario',
      ],
      { 'padding-inline': '12px' },
    ],
    [['.prl-learn-titled-btn'], { 'padding-inline': '16px' }],
    [
      ['.prl-learn-lesson__prereq a', '.prl-learn-glossary__related-btn', '.prl-term__related-link'],
      { 'min-width': '0', 'max-width': '100%', 'padding-inline': '12px', 'overflow-wrap': 'anywhere' },
    ],
    [['.prl-learn-words a', '.prl-learn-read__skip'], { 'max-width': '100%', 'overflow-wrap': 'anywhere' }],
  ],
  legends: [
    [['.prl-legend-contrast__group'], { 'padding-inline': '16px' }],
    [['.prl-legend-picker__option'], { 'overflow-wrap': 'anywhere' }],
  ],
  page: [
    [['.prl-source-note'], { 'padding-inline': '12px' }],
    // The layout gate loads /record with no API, so it never measures these links.
    [['.prl-record__next a'], { 'overflow-wrap': 'anywhere' }],
  ],
  play: [[['.prl-play__idle'], { 'padding-inline': '80px' }]],
  'spot-editor': [
    [['.prl-panel.prl-spot-editor__cards', '.prl-spot-editor__opponent'], { 'padding-inline': '12px' }],
    [['.prl-spot-editor__glance-figure'], { 'white-space': 'normal' }],
  ],
} as const;

for (const [file, expected] of Object.entries(rules)) {
  it(`applies the narrow large-text rules in ${file}.css`, () => {
    const css = read(`../src/styles/${file}.css`).replace(/\/\*[\s\S]*?\*\//gu, '');
    const narrow = atRuleBodies(css, `@media ${EXTREME}`);
    const phone = styles(file, PHONE, NARROW);
    const cascade = styles(file, PHONE, NARROW, EXTREME);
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
